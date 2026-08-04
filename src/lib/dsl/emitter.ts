// ── Simetrik Language → SQL emitter ─────────────────────────────────────────
// Walks the validated AST in document order, tracks each step's output schema,
// and emits one CREATE TABLE per port into the `run` schema.
//
// ff(transaction_match) has two compilation strategies:
//   Case A — every condition is a plain cross-side equality: pure SQL
//            rank-pairing (ROW_NUMBER per side inside the equality partition),
//            provably equivalent to the catalogue's greedy traversal.
//   Case B — tolerances / windows / anything else: the compiler emits a
//            candidates query (ordered by traversal + tie-break) and the
//            runtime driver performs the greedy consumption, inserting the
//            chosen pairs into a pairs table the rest of the SQL joins.

import type {
  BaseSchemas,
  Col,
  ColType,
  ColumnRef,
  Condition,
  Diagnostic,
  DslDocument,
  InputRef,
  MatchStep,
  Operand,
  Plan,
  PlanAction,
  Port,
  PortSchema,
  StepPlan,
  TieBreak,
} from "./types"
import { SYSTEM_COLS } from "./types"

const q = (ident: string) => `"${ident.replaceAll('"', '""')}"`
const lit = (s: string) => `'${s.replaceAll("'", "''")}'`

class EmitError extends Error {
  step: number
  constructor(message: string, step: number) {
    super(message)
    this.step = step
  }
}

interface MatchPorts {
  matched: PortSchema
  residualLeft: PortSchema
  residualRight: PortSchema
  leftAlias: string
  rightAlias: string
}

interface Env {
  aliases: Map<string, PortSchema>
  stepResult: Map<number, PortSchema>
  matches: Map<number, MatchPorts>
  baseSchemas: BaseSchemas
  builtFrom: Set<string>
  diagnostics: Diagnostic[]
}

function baseAsPort(env: Env, name: string): PortSchema | null {
  const schema = env.baseSchemas[name]
  if (!schema) return null
  const cols: Col[] = schema.map((c) => ({ name: c.column, base: name, phys: c.column, type: c.type }))
  return { table: q(name), cols }
}

function resolveInput(env: Env, input: InputRef, stepN: number): PortSchema {
  if (input.kind === "step") {
    const port = env.stepResult.get(input.n)
    if (!port) {
      if (env.matches.has(input.n))
        throw new EmitError(
          `Step ${input.n} is a ff(transaction_match); its result port is "matched" — reference it with \`With the result of step ${input.n}\` only after the match, or use \`With the residual of ff(transaction_match) from step ${input.n}\`.`,
          stepN,
        )
      throw new EmitError(`Step ${stepN} uses the result of step ${input.n}, which does not exist before it.`, stepN)
    }
    return port
  }
  const alias = env.aliases.get(input.name)
  if (alias) return alias
  const base = baseAsPort(env, input.name)
  if (base) {
    if (!env.builtFrom.has(input.name))
      env.diagnostics.push({
        severity: "warning",
        message: `@${input.name} is read but not declared in \`Built from:\`.`,
        step: stepN,
      })
    return base
  }
  throw new EmitError(`@${input.name} is not declared: it is not in \`Built from:\` and no prior step produces it.`, stepN)
}

/** Resolve a column reference against a port schema. */
function resolveCol(schema: PortSchema, ref: ColumnRef, stepN: number): Col {
  const name = ref.column.toLowerCase()
  const candidates = schema.cols.filter(
    (c) => c.name === name && (ref.base ? c.base === ref.base : true),
  )
  if (candidates.length === 1) return candidates[0]
  if (candidates.length === 0) {
    const where = ref.base ? `@${ref.base}.#${ref.column}` : `#${ref.column}`
    throw new EmitError(`${where} does not exist yet at step ${stepN}. Available: ${schema.cols.map((c) => (c.base ? `@${c.base}.#${c.name}` : `#${c.name}`)).join(", ")}`, stepN)
  }
  throw new EmitError(
    `#${ref.column} is ambiguous at step ${stepN} — qualify it: ${candidates.map((c) => `@${c.base}.#${c.name}`).join(" or ")}.`,
    stepN,
  )
}

function operandSql(schema: PortSchema, op: Operand, stepN: number, alias?: string): { sql: string; type: ColType } {
  if (op.kind === "num") return { sql: op.value, type: "number" }
  if (op.kind === "lit") return { sql: lit(op.value), type: "text" }
  const col = resolveCol(schema, op.ref, stepN)
  return { sql: alias ? `${alias}.${q(col.phys)}` : q(col.phys), type: col.type }
}

/** SQL for a condition evaluated over a single port. */
function condSql(schema: PortSchema, cond: Condition, stepN: number, alias?: string): string {
  const colSql = (ref: ColumnRef) => {
    const col = resolveCol(schema, ref, stepN)
    return { sql: alias ? `${alias}.${q(col.phys)}` : q(col.phys), type: col.type }
  }
  switch (cond.kind) {
    case "eq": {
      const l = colSql(cond.left)
      const r = operandSql(schema, cond.right, stepN, alias)
      if (cond.tolerance !== undefined) {
        if (cond.toleranceDays) return `ABS(${l.sql}::date - ${r.sql}::date) <= ${cond.tolerance}`
        return `ABS(${l.sql} - ${r.sql}) <= ${cond.tolerance}`
      }
      return `${l.sql} = ${r.sql}`
    }
    case "window": {
      const l = colSql(cond.left)
      const a = colSql(cond.anchor)
      return cond.direction === "later"
        ? `${l.sql} BETWEEN ${a.sql} AND (${a.sql} + ${cond.days})`
        : `${l.sql} BETWEEN (${a.sql} - ${cond.days}) AND ${a.sql}`
    }
    case "differs": {
      const l = colSql(cond.left)
      const r = colSql(cond.right)
      return `(${l.sql} IS NOT NULL AND ${r.sql} IS NOT NULL AND ${l.sql} <> ${r.sql})`
    }
    case "cmp": {
      const l = colSql(cond.left)
      const r = operandSql(schema, cond.right, stepN, alias)
      return `${l.sql} ${cond.op} ${r.sql}`
    }
    case "is": {
      const l = colSql(cond.left)
      if ("yesno" in cond.value) {
        if (l.type === "boolean") return `${l.sql} IS ${cond.value.yesno ? "TRUE" : "FALSE"}`
        return `${l.sql} = ${lit(cond.value.yesno ? "yes" : "no")}`
      }
      return `${l.sql} = ${lit(cond.value.lit)}`
    }
    case "isOneOf": {
      const l = colSql(cond.left)
      return `${l.sql} IN (${cond.values.map(lit).join(", ")})`
    }
    case "hasValue":
      return `${colSql(cond.left).sql} IS NOT NULL`
    case "isEmpty":
      return `${colSql(cond.left).sql} IS NULL`
    case "isToday":
      return `${colSql(cond.left).sql}::date = CURRENT_DATE`
    case "outcomeIs": {
      const col = schema.cols.find((c) => c.name === "outcome")
      if (!col) throw new EmitError(`\`outcome\` does not exist yet at step ${stepN} — no prior match or classify produced it.`, stepN)
      return `${alias ? `${alias}.` : ""}${q(col.phys)} = ${lit(cond.value)}`
    }
    case "text": {
      const l = colSql(cond.left)
      const r = operandSql(schema, cond.right, stepN, alias)
      if (cond.op === "contains") return `${l.sql} LIKE '%' || ${r.sql} || '%'`
      if (cond.op === "starts with") return `${l.sql} LIKE ${r.sql} || '%'`
      return `${l.sql} LIKE '%' || ${r.sql}`
    }
  }
}

/** Explicit select list for a port (used when adding/replacing columns). */
function selectList(schema: PortSchema, alias?: string): string {
  return schema.cols.map((c) => `${alias ? `${alias}.` : ""}${q(c.phys)}`).join(", ")
}

function stepTable(n: number, suffix?: string): string {
  return `run.s${n}${suffix ? `_${suffix}` : ""}`
}

// ── match helpers ────────────────────────────────────────────────────────────

interface SidedCond {
  cond: Condition
  /** which side each cross-side ref resolved to */
  sql: string
  isPlainEquality: boolean
  leftPhys?: string
  rightPhys?: string
}

function matchCondSql(
  leftSchema: PortSchema,
  rightSchema: PortSchema,
  leftAlias: string,
  rightAlias: string,
  cond: Condition,
  stepN: number,
): SidedCond {
  // Resolve any ColumnRef to l.<phys> or r.<phys>
  const side = (ref: ColumnRef): { sql: string; phys: string; side: "l" | "r"; type: ColType } => {
    const wantsLeft = ref.base === leftAlias
    const wantsRight = ref.base === rightAlias
    if (ref.base && !wantsLeft && !wantsRight)
      throw new EmitError(`@${ref.base} is not a side of this match (sides: @${leftAlias}, @${rightAlias}).`, stepN)
    if (wantsLeft) {
      const c = resolveCol(leftSchema, { column: ref.column }, stepN)
      return { sql: `l.${q(c.phys)}`, phys: c.phys, side: "l", type: c.type }
    }
    if (wantsRight) {
      const c = resolveCol(rightSchema, { column: ref.column }, stepN)
      return { sql: `r.${q(c.phys)}`, phys: c.phys, side: "r", type: c.type }
    }
    // unqualified: try both sides, must be unique
    const inLeft = leftSchema.cols.filter((c) => c.name === ref.column)
    const inRight = rightSchema.cols.filter((c) => c.name === ref.column)
    if (inLeft.length + inRight.length === 0)
      throw new EmitError(`#${ref.column} does not exist on either side of the match at step ${stepN}.`, stepN)
    if (inLeft.length + inRight.length > 1)
      throw new EmitError(`#${ref.column} is ambiguous at step ${stepN} — qualify it with @${leftAlias} or @${rightAlias}.`, stepN)
    if (inLeft.length === 1) return { sql: `l.${q(inLeft[0].phys)}`, phys: inLeft[0].phys, side: "l", type: inLeft[0].type }
    return { sql: `r.${q(inRight[0].phys)}`, phys: inRight[0].phys, side: "r", type: inRight[0].type }
  }

  switch (cond.kind) {
    case "eq": {
      const l = side(cond.left)
      if (cond.right.kind === "col") {
        const r = side(cond.right.ref)
        const [ls, rs] = l.side === "l" ? [l, r] : [r, l]
        if (l.side === r.side) {
          // same-side equality: an ordinary predicate
          const sql =
            cond.tolerance !== undefined
              ? `ABS(${l.sql} - ${r.sql}) <= ${cond.tolerance}`
              : `${l.sql} = ${r.sql}`
          return { cond, sql, isPlainEquality: false }
        }
        if (cond.tolerance !== undefined) {
          const sql = cond.toleranceDays
            ? `ABS(${ls.sql}::date - ${rs.sql}::date) <= ${cond.tolerance}`
            : `ABS(${ls.sql} - ${rs.sql}) <= ${cond.tolerance}`
          return { cond, sql, isPlainEquality: false, leftPhys: ls.phys, rightPhys: rs.phys }
        }
        return {
          cond,
          sql: `${ls.sql} = ${rs.sql}`,
          isPlainEquality: true,
          leftPhys: ls.phys,
          rightPhys: rs.phys,
        }
      }
      const r = cond.right.kind === "num" ? cond.right.value : lit(cond.right.value)
      const sql = cond.tolerance !== undefined ? `ABS(${l.sql} - ${r}) <= ${cond.tolerance}` : `${l.sql} = ${r}`
      return { cond, sql, isPlainEquality: false }
    }
    case "window": {
      const l = side(cond.left)
      const a = side(cond.anchor)
      const sql =
        cond.direction === "later"
          ? `${l.sql} BETWEEN ${a.sql} AND (${a.sql} + ${cond.days})`
          : `${l.sql} BETWEEN (${a.sql} - ${cond.days}) AND ${a.sql}`
      return { cond, sql, isPlainEquality: false }
    }
    case "differs": {
      const l = side(cond.left)
      const r = side(cond.right)
      return {
        cond,
        sql: `(${l.sql} IS NOT NULL AND ${r.sql} IS NOT NULL AND ${l.sql} <> ${r.sql})`,
        isPlainEquality: false,
      }
    }
    case "cmp": {
      const l = side(cond.left)
      const r =
        cond.right.kind === "col"
          ? side(cond.right.ref).sql
          : cond.right.kind === "num"
            ? cond.right.value
            : lit(cond.right.value)
      return { cond, sql: `${l.sql} ${cond.op} ${r}`, isPlainEquality: false }
    }
    case "is": {
      const l = side(cond.left)
      const v = "yesno" in cond.value ? ("boolean" === l.type ? (cond.value.yesno ? "TRUE" : "FALSE") : lit(cond.value.yesno ? "yes" : "no")) : lit(cond.value.lit)
      const sql = "yesno" in cond.value && l.type === "boolean" ? `${l.sql} IS ${v}` : `${l.sql} = ${v}`
      return { cond, sql, isPlainEquality: false }
    }
    case "isOneOf": {
      const l = side(cond.left)
      return { cond, sql: `${l.sql} IN (${cond.values.map(lit).join(", ")})`, isPlainEquality: false }
    }
    case "hasValue":
      return { cond, sql: `${side(cond.left).sql} IS NOT NULL`, isPlainEquality: false }
    case "isEmpty":
      return { cond, sql: `${side(cond.left).sql} IS NULL`, isPlainEquality: false }
    case "isToday":
      return { cond, sql: `${side(cond.left).sql}::date = CURRENT_DATE`, isPlainEquality: false }
    case "text": {
      const l = side(cond.left)
      const r = cond.right.kind === "col" ? side(cond.right.ref).sql : lit((cond.right as { kind: "lit"; value: string }).value)
      if (cond.op === "contains") return { cond, sql: `${l.sql} LIKE '%' || ${r} || '%'`, isPlainEquality: false }
      if (cond.op === "starts with") return { cond, sql: `${l.sql} LIKE ${r} || '%'`, isPlainEquality: false }
      return { cond, sql: `${l.sql} LIKE '%' || ${r}`, isPlainEquality: false }
    }
    case "outcomeIs": {
      const col = leftSchema.cols.find((c) => c.name === "outcome") ?? rightSchema.cols.find((c) => c.name === "outcome")
      if (!col) throw new EmitError(`\`outcome\` does not exist on either side at step ${stepN}.`, stepN)
      const aliasSide = leftSchema.cols.includes(col) ? "l" : "r"
      return { cond, sql: `${aliasSide}.${q(col.phys)} = ${lit(cond.value)}`, isPlainEquality: false }
    }
  }
}

function tieBreakOrder(rightSchema: PortSchema, tieBreak: TieBreak[], stepN: number, alias?: string): string {
  const parts: string[] = []
  for (const tb of tieBreak) {
    let phys: string
    if (typeof tb.column === "string") phys = tb.column
    else phys = resolveCol(rightSchema, tb.column, stepN).phys
    parts.push(`${alias ? `${alias}.` : ""}${q(phys)} ${tb.direction.toUpperCase()} NULLS LAST`)
  }
  return parts.join(", ")
}

// ── the emitter ──────────────────────────────────────────────────────────────

export function emit(doc: DslDocument, baseSchemas: BaseSchemas): { plan?: Plan; diagnostics: Diagnostic[] } {
  const diagnostics: Diagnostic[] = []
  const env: Env = {
    aliases: new Map(),
    stepResult: new Map(),
    matches: new Map(),
    baseSchemas,
    builtFrom: new Set(doc.builtFrom.map((b) => b.base)),
    diagnostics,
  }

  const steps: StepPlan[] = []
  const matchesNeedingClassify = new Map<number, MatchStep>()

  const sysCols = (base: string | null): Col[] =>
    SYSTEM_COLS.map((s) => ({ name: s.name, base, phys: s.name, type: s.type }))

  try {
    for (const step of doc.steps) {
      const actions: PlanAction[] = []
      const ports: Port[] = []

      switch (step.kind) {
        case "take": {
          const basePort = baseAsPort(env, step.source)
          if (!basePort)
            throw new EmitError(`@${step.source} is not a table in the database. Available: ${Object.keys(baseSchemas).join(", ")}.`, step.n)
          if (!env.builtFrom.has(step.source))
            diagnostics.push({ severity: "warning", message: `@${step.source} is read but not declared in \`Built from:\`.`, step: step.n })
          const cols: Col[] = []
          for (const c of step.columns) {
            const col = basePort.cols.find((x) => x.name === c)
            if (!col) throw new EmitError(`@${step.source} has no column #${c}. Its columns: ${basePort.cols.filter((x) => !x.name.startsWith("skt_")).map((x) => `#${x.name}`).join(", ")}.`, step.n)
            cols.push({ ...col, base: step.callIt })
          }
          const outCols = [...cols, ...sysCols(step.callIt)]
          const table = stepTable(step.n)
          actions.push({
            type: "sql",
            label: `step ${step.n} · take → @${step.callIt}`,
            sql: `CREATE TABLE ${table} AS\nSELECT ${outCols.map((c) => q(c.phys)).join(", ")}\nFROM ${q(step.source)};`,
          })
          const schema: PortSchema = { table, cols: outCols }
          env.aliases.set(step.callIt, schema)
          env.stepResult.set(step.n, schema)
          ports.push({ name: `@${step.callIt}`, schema })
          break
        }

        case "filter": {
          const input = resolveInput(env, step.input, step.n)
          const where = step.conditions.map((c) => condSql(input, c, step.n)).join("\n  AND ")
          const table = stepTable(step.n)
          actions.push({
            type: "sql",
            label: `step ${step.n} · filter${step.callIt ? ` → @${step.callIt}` : ""}`,
            sql: `CREATE TABLE ${table} AS\nSELECT *\nFROM ${input.table}\nWHERE ${where};`,
          })
          const cols = step.callIt ? input.cols.map((c) => ({ ...c, base: step.callIt ?? c.base })) : input.cols
          const schema: PortSchema = { table, cols }
          if (step.callIt) env.aliases.set(step.callIt, schema)
          env.stepResult.set(step.n, schema)
          ports.push({ name: step.callIt ? `@${step.callIt}` : "result", schema })
          break
        }

        case "uniqueness": {
          const input = resolveInput(env, step.input, step.n)
          if (input.cols.some((c) => c.name === step.column))
            throw new EmitError(`#${step.column} already exists at step ${step.n} — ff(uniqueness_check) must create a new column.`, step.n)
          const partition = step.over.map((c) => q(resolveCol(input, { column: c }, step.n).phys)).join(", ")
          const ordPhys = typeof step.orderBy === "string" ? step.orderBy : resolveCol(input, step.orderBy, step.n).phys
          const dir = step.keep === "first" ? "ASC" : "DESC"
          const table = stepTable(step.n)
          const isBool = step.columnType === "yes/no"
          actions.push({
            type: "sql",
            label: `step ${step.n} · uniqueness_check → #${step.column}`,
            sql: `CREATE TABLE ${table} AS\nSELECT *,\n  (ROW_NUMBER() OVER (\n     PARTITION BY ${partition}\n     ORDER BY ${q(ordPhys)} ${dir} NULLS LAST, ${q("skt_id")} ASC\n   ) = 1)${isBool ? "" : "::text"} AS ${q(step.column)}\nFROM ${input.table};`,
          })
          const schema: PortSchema = {
            table,
            cols: [...input.cols, { name: step.column, base: null, phys: step.column, type: isBool ? "boolean" : "text" }],
          }
          env.stepResult.set(step.n, schema)
          ports.push({ name: "result", schema })
          break
        }

        case "match": {
          emitMatch(env, step, actions, ports, doc)
          matchesNeedingClassify.set(step.n, step)
          // a cascade consumes the previous match's residual — it is no longer terminal
          if (step.residualOf !== undefined) matchesNeedingClassify.delete(step.residualOf)
          break
        }

        case "compute": {
          const input = resolveInput(env, step.input, step.n)
          if (input.cols.some((c) => c.name === step.column))
            throw new EmitError(`#${step.column} already exists at step ${step.n}.`, step.n)
          const l = resolveCol(input, step.left, step.n)
          const r = operandSql(input, step.right, step.n)
          const opSql = { multiply: "*", divide: "/", plus: "+", minus: "-" }[step.op]
          const expr = `ROUND((${q(l.phys)}::numeric ${opSql} ${r.sql}::numeric), ${step.decimals})`
          const table = stepTable(step.n)
          actions.push({
            type: "sql",
            label: `step ${step.n} · compute → #${step.column}`,
            sql: `CREATE TABLE ${table} AS\nSELECT ${selectList(input)},\n  ${expr} AS ${q(step.column)}\nFROM ${input.table};`,
          })
          const schema: PortSchema = {
            table,
            cols: [...input.cols, { name: step.column, base: null, phys: step.column, type: "number" }],
          }
          env.stepResult.set(step.n, schema)
          ports.push({ name: "result", schema })
          break
        }

        case "fetch": {
          const input = resolveInput(env, step.input, step.n)
          const lookup = baseAsPort(env, step.from) ?? env.aliases.get(step.from)
          if (!lookup) throw new EmitError(`@${step.from} is not declared: not a table and no prior step produces it.`, step.n)
          if (baseAsPort(env, step.from) && !env.builtFrom.has(step.from))
            diagnostics.push({ severity: "warning", message: `@${step.from} is read but not declared in \`Built from:\`.`, step: step.n })
          if (input.cols.some((c) => c.name === step.column))
            throw new EmitError(`#${step.column} already exists at step ${step.n} — the fetched column needs a fresh name.`, step.n)
          const fetched = resolveCol(lookup, { column: step.column }, step.n)
          const leftKey = resolveCol(input, step.leftKey, step.n)
          // right key must belong to the lookup
          const rightKey = resolveCol(lookup, { column: step.rightKey.column }, step.n)
          const table = stepTable(step.n)
          const outcomeCol = input.cols.find((c) => c.name === "outcome")
          const baseSelect = input.cols
            .filter((c) => !(step.multipleTag && outcomeCol && c === outcomeCol))
            .map((c) => `i.${q(c.phys)}`)
            .join(", ")
          const outcomeSelect =
            step.multipleTag && outcomeCol
              ? `,\n  CASE WHEN lk.__cnt > 1 THEN ${lit(step.multipleTag)} ELSE i.${q(outcomeCol.phys)} END AS ${q(outcomeCol.phys)}`
              : step.multipleTag
                ? `,\n  CASE WHEN lk.__cnt > 1 THEN ${lit(step.multipleTag)} END AS "outcome"`
                : ""
          actions.push({
            type: "sql",
            label: `step ${step.n} · fetch #${step.column} from @${step.from}`,
            sql: `CREATE TABLE ${table} AS\nSELECT ${baseSelect},\n  CASE WHEN lk.__cnt = 1 THEN lk.__val END AS ${q(step.column)}${outcomeSelect}\nFROM ${input.table} i\nLEFT JOIN (\n  SELECT ${q(rightKey.phys)} AS __k, COUNT(*) AS __cnt, MIN(${q(fetched.phys)}) AS __val\n  FROM ${lookup.table}\n  GROUP BY ${q(rightKey.phys)}\n) lk ON i.${q(leftKey.phys)} = lk.__k;`,
          })
          const cols: Col[] = [
            ...input.cols,
            { name: step.column, base: null, phys: step.column, type: fetched.type },
          ]
          if (step.multipleTag && !outcomeCol) cols.push({ name: "outcome", base: null, phys: "outcome", type: "text" })
          const schema: PortSchema = { table, cols }
          env.stepResult.set(step.n, schema)
          ports.push({ name: "result", schema })
          break
        }

        case "tag": {
          const input = resolveInput(env, step.input, step.n)
          if (input.cols.some((c) => c.name === step.column))
            throw new EmitError(`#${step.column} already exists at step ${step.n}.`, step.n)
          const cond = condSql(input, step.condition, step.n)
          const table = stepTable(step.n)
          actions.push({
            type: "sql",
            label: `step ${step.n} · tag → #${step.column}`,
            sql: `CREATE TABLE ${table} AS\nSELECT ${selectList(input)},\n  CASE WHEN ${cond} THEN ${lit(step.then)} ELSE ${lit(step.otherwise)} END AS ${q(step.column)}\nFROM ${input.table};`,
          })
          const schema: PortSchema = {
            table,
            cols: [...input.cols, { name: step.column, base: null, phys: step.column, type: "text" }],
          }
          env.stepResult.set(step.n, schema)
          ports.push({ name: "result", schema })
          break
        }

        case "classify": {
          const match = env.matches.get(step.residualOf)
          if (!match)
            throw new EmitError(`Step ${step.residualOf} is not a ff(transaction_match) before step ${step.n}, so it has no residual.`, step.n)
          if (!step.branches.some((b) => !b.condition))
            throw new EmitError(`The ff(classify) at step ${step.n} has no catch-all — the last line must always apply: \`in any other case → "…"\`.`, step.n)
          matchesNeedingClassify.delete(step.residualOf)

          for (const [sideName, sideSchema, sideAlias] of [
            ["left", match.residualLeft, match.leftAlias],
            ["right", match.residualRight, match.rightAlias],
          ] as const) {
            const whenParts: string[] = []
            let elseLabel = ""
            for (const b of step.branches) {
              if (!b.condition) {
                elseLabel = b.label
                continue
              }
              // A condition qualified with the *other* side's alias can never
              // hold on this residual side — it is compiled to FALSE.
              const refBase = "left" in b.condition ? (b.condition as { left?: ColumnRef }).left?.base : undefined
              if (refBase && refBase !== sideAlias) {
                whenParts.push(`WHEN FALSE THEN ${lit(b.label)}`)
                continue
              }
              whenParts.push(`WHEN ${condSql(sideSchema, b.condition, step.n)} THEN ${lit(b.label)}`)
            }
            const outcomeExpr =
              whenParts.length > 0
                ? `CASE ${whenParts.join("\n       ")}\n       ELSE ${lit(elseLabel)}\n  END`
                : lit(elseLabel)
            const table = stepTable(step.n, `${sideName}`)
            const baseCols = sideSchema.cols.filter((c) => c.name !== "outcome")
            actions.push({
              type: "sql",
              label: `step ${step.n} · classify residual (${sideName}: @${sideAlias})`,
              sql: `CREATE TABLE ${table} AS\nSELECT ${baseCols.map((c) => q(c.phys)).join(", ")},\n  ${outcomeExpr} AS "outcome"\nFROM ${sideSchema.table};`,
            })
            const schema: PortSchema = {
              table,
              cols: [...baseCols, { name: "outcome", base: null, phys: "outcome", type: "text" }],
            }
            ports.push({ name: `${sideName} residual · @${sideAlias}`, schema })
            if (sideName === "left") env.stepResult.set(step.n, schema)
          }
          break
        }
      }

      steps.push({
        n: step.n,
        op: step.kind === "take" ? "take" : `ff(${step.kind === "match" ? "transaction_match" : step.kind === "uniqueness" ? "uniqueness_check" : step.kind})`,
        title: step.raw.length > 110 ? `${step.raw.slice(0, 110)}…` : step.raw,
        actions,
        ports,
      })
    }
  } catch (e) {
    if (e instanceof EmitError) {
      diagnostics.push({ severity: "error", message: e.message, step: e.step })
      return { diagnostics }
    }
    throw e
  }

  for (const [n] of matchesNeedingClassify) {
    diagnostics.push({
      severity: "warning",
      message: `The residual of the ff(transaction_match) at step ${n} is never classified — some rows would be left without a name. Add \`With the residual of ff(transaction_match) from step ${n} apply ff(classify): …\`. (The spec makes this an error; the playground runs anyway.)`,
      step: n,
    })
  }

  const sqlText = buildSqlText(steps)
  return {
    plan: { dataset: doc.dataset ?? "Untitled", steps, sqlText },
    diagnostics,
  }
}

function emitMatch(env: Env, step: MatchStep, actions: PlanAction[], ports: Port[], doc: DslDocument) {
  if (step.cardinality !== "one to one")
    throw new EmitError(
      `cardinality: ${step.cardinality} is not implemented in this playground yet — only \`one to one\`.`,
      step.n,
    )
  if (!step.leftOnce || !step.rightOnce)
    throw new EmitError(
      `With cardinality one to one, both sides must be \`is used once\` (reusable rows are a grouped-cardinality feature, not implemented here).`,
      step.n,
    )
  if (step.tieBreak.length === 0)
    throw new EmitError(`This rule can find several counterparties and does not say which to choose — add \`tie-break:\`.`, step.n)
  const last = step.tieBreak[step.tieBreak.length - 1]
  if (!(last.column === "skt_id" && last.direction === "asc"))
    throw new EmitError(`This tie-break can still end in a tie — its last line must be \`the one with the lowest row identifier\`.`, step.n)

  // Resolve the two inputs
  let leftSchema: PortSchema
  let rightSchema: PortSchema
  if (step.residualOf !== undefined) {
    const prev = env.matches.get(step.residualOf)
    if (!prev)
      throw new EmitError(`Step ${step.residualOf} is not a ff(transaction_match) before step ${step.n}, so it has no residual.`, step.n)
    if (prev.leftAlias !== step.leftAlias || prev.rightAlias !== step.rightAlias)
      throw new EmitError(
        `The cascade at step ${step.n} names @${step.leftAlias} / @${step.rightAlias}, but step ${step.residualOf} matched @${prev.leftAlias} against @${prev.rightAlias}.`,
        step.n,
      )
    leftSchema = prev.residualLeft
    rightSchema = prev.residualRight
  } else {
    leftSchema = resolveInput(env, { kind: "name", name: step.leftAlias }, step.n)
    rightSchema = resolveInput(env, { kind: "name", name: step.rightAlias }, step.n)
  }
  void doc

  const sided = step.conditions.map((c) =>
    matchCondSql(leftSchema, rightSchema, step.leftAlias, step.rightAlias, c, step.n),
  )
  const pureEquality = sided.every((s) => s.isPlainEquality)

  const mTable = stepTable(step.n, "matched")
  const rlTable = stepTable(step.n, "residual_left")
  const rrTable = stepTable(step.n, "residual_right")

  // matched-port select list: a_/b_ prefixes keep both schemas apart
  const aCols = leftSchema.cols.map((c) => ({ ...c, phys: `a_${c.phys.replace(/^a_|^b_/, "")}`, srcPhys: c.phys }))
  const bCols = rightSchema.cols.map((c) => ({ ...c, phys: `b_${c.phys.replace(/^a_|^b_/, "")}`, srcPhys: c.phys }))
  const matchedSelect = [
    `md5(l."skt_id"::text || r."skt_id"::text)::uuid AS "match_set_id"`,
    `${lit(step.outcome)} AS "outcome"`,
    ...aCols.map((c) => `l.${q(c.srcPhys)} AS ${q(c.phys)}`),
    ...bCols.map((c) => `r.${q(c.srcPhys)} AS ${q(c.phys)}`),
  ].join(",\n  ")

  if (pureEquality) {
    const tieOrder = tieBreakOrder(rightSchema, step.tieBreak, step.n)
    // Case A — rank pairing. Within an equality partition every traversal row
    // sees the same candidates, so greedy-with-consumption ≡ pairing the i-th
    // left row (by SKT_ID) with the i-th right row (by tie-break order).
    const lKeys = sided.map((s) => q(s.leftPhys as string)).join(", ")
    const rKeys = sided.map((s) => q(s.rightPhys as string)).join(", ")
    const joinOn = sided.map((s) => s.sql).join(" AND ")
    actions.push({
      type: "sql",
      label: `step ${step.n} · transaction_match (pure-SQL rank pairing) → "${step.outcome}"`,
      sql: `CREATE TABLE ${mTable} AS\nWITH l AS (\n  SELECT *, ROW_NUMBER() OVER (PARTITION BY ${lKeys} ORDER BY "skt_id" ASC) AS __rk\n  FROM ${leftSchema.table}\n), r AS (\n  SELECT *, ROW_NUMBER() OVER (PARTITION BY ${rKeys} ORDER BY ${tieOrder}, "skt_id" ASC) AS __rk\n  FROM ${rightSchema.table}\n)\nSELECT ${matchedSelect}\nFROM l\nJOIN r ON ${joinOn} AND l.__rk = r.__rk;`,
    })
  } else {
    // Case B — tolerance/window conditions: candidate sets overlap between
    // traversal rows, so consumption is decided by the greedy runtime driver.
    const tieOrder = tieBreakOrder(rightSchema, step.tieBreak, step.n, "r")
    const onSql = sided.map((s) => s.sql).join("\n  AND ")
    const pairsTable = stepTable(step.n, "pairs")
    actions.push({
      type: "sql",
      label: `step ${step.n} · pairs table`,
      sql: `CREATE TABLE ${pairsTable} ("left_id" uuid, "right_id" uuid);`,
    })
    actions.push({
      type: "greedy",
      label: `step ${step.n} · transaction_match (greedy assignment by the runtime driver) → "${step.outcome}"`,
      candidatesSql: `SELECT l."skt_id" AS left_id, r."skt_id" AS right_id\nFROM ${leftSchema.table} l\nJOIN ${rightSchema.table} r ON ${onSql}\nORDER BY l."skt_id" ASC, ${tieOrder}, r."skt_id" ASC;`,
      pairsTable,
      leftOnce: step.leftOnce,
      rightOnce: step.rightOnce,
    })
    actions.push({
      type: "sql",
      label: `step ${step.n} · matched port`,
      sql: `CREATE TABLE ${mTable} AS\nSELECT ${matchedSelect}\nFROM ${pairsTable} p\nJOIN ${leftSchema.table} l ON l."skt_id" = p."left_id"\nJOIN ${rightSchema.table} r ON r."skt_id" = p."right_id";`,
    })
  }

  actions.push({
    type: "sql",
    label: `step ${step.n} · left residual`,
    sql: `CREATE TABLE ${rlTable} AS\nSELECT *\nFROM ${leftSchema.table} t\nWHERE NOT EXISTS (SELECT 1 FROM ${mTable} m WHERE m."a_skt_id" = t."skt_id");`,
  })
  actions.push({
    type: "sql",
    label: `step ${step.n} · right residual`,
    sql: `CREATE TABLE ${rrTable} AS\nSELECT *\nFROM ${rightSchema.table} t\nWHERE NOT EXISTS (SELECT 1 FROM ${mTable} m WHERE m."b_skt_id" = t."skt_id");`,
  })

  const matchedSchema: PortSchema = {
    table: mTable,
    cols: [
      { name: "match_set_id", base: null, phys: "match_set_id", type: "uuid" },
      { name: "outcome", base: null, phys: "outcome", type: "text" },
      ...leftSchema.cols.map((c) => ({ ...c, phys: `a_${c.phys.replace(/^a_|^b_/, "")}` })),
      ...rightSchema.cols.map((c) => ({ ...c, phys: `b_${c.phys.replace(/^a_|^b_/, "")}` })),
    ],
  }
  const residualLeft: PortSchema = { table: rlTable, cols: leftSchema.cols }
  const residualRight: PortSchema = { table: rrTable, cols: rightSchema.cols }

  env.matches.set(step.n, {
    matched: matchedSchema,
    residualLeft,
    residualRight,
    leftAlias: step.leftAlias,
    rightAlias: step.rightAlias,
  })
  env.stepResult.set(step.n, matchedSchema)

  ports.push({ name: "matched", schema: matchedSchema })
  ports.push({ name: `left residual · @${step.leftAlias}`, schema: residualLeft })
  ports.push({ name: `right residual · @${step.rightAlias}`, schema: residualRight })
}

function buildSqlText(steps: StepPlan[]): string {
  const parts: string[] = [
    "-- Compiled by the Simetrik Language playground",
    "DROP SCHEMA IF EXISTS run CASCADE;",
    "CREATE SCHEMA run;",
    "",
  ]
  for (const s of steps) {
    parts.push(`-- ─── Step ${s.n} · ${s.op} ${"─".repeat(Math.max(4, 60 - String(s.n).length - s.op.length))}`)
    for (const a of s.actions) {
      if (a.type === "sql") {
        parts.push(a.sql, "")
      } else {
        parts.push(
          `-- ${a.label}`,
          `-- The driver runs the candidates query below (traversal order = ascending`,
          `-- row identifier; ties broken by the written tie-break), walks it greedily`,
          `-- honouring consumption, and INSERTs the chosen pairs into ${a.pairsTable}.`,
          a.candidatesSql
            .split("\n")
            .map((l) => `-- ${l}`)
            .join("\n"),
          "",
        )
      }
    }
  }
  return parts.join("\n")
}
