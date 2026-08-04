// ── Simetrik Language parser ─────────────────────────────────────────────────
// Line-oriented: header block, optional Trigger block (captured, not executed),
// then numbered Rules. Each step is matched against the closed set of openers.

import type {
  Cardinality,
  ClassifyBranch,
  ColumnRef,
  Condition,
  Diagnostic,
  DslDocument,
  InputRef,
  Operand,
  Step,
  TieBreak,
} from "./types"

const KNOWN_OPS = [
  "transaction_match",
  "uniqueness_check",
  "fetch",
  "compute",
  "filter",
  "bring",
  "group",
  "join",
  "classify",
  "tag",
  "running_balance",
  "opening_balance",
]

const PLAYGROUND_OPS = [
  "transaction_match",
  "uniqueness_check",
  "fetch",
  "compute",
  "filter",
  "classify",
  "tag",
]

// `@base.#col`, bare `#col`, or a reader phrase for a system field
const REF_SRC = String.raw`(?:@([A-Za-z_][\w]*)\.)?#([A-Za-z_][\w]*)|(row identifier|arrival time|last update time)`
const NUM_SRC = String.raw`-?\d+(?:\.\d+)?`

function systemName(phrase: string): "skt_id" | "skt_created_at" | "skt_updated_at" {
  if (phrase === "row identifier") return "skt_id"
  if (phrase === "arrival time") return "skt_created_at"
  return "skt_updated_at"
}

/** Parse one column reference from the exact given text. */
function parseRef(text: string): ColumnRef | null {
  const m = new RegExp(`^(?:${REF_SRC})$`).exec(text.trim())
  if (!m) return null
  if (m[3]) return { column: systemName(m[3]) }
  return { base: m[1]?.toLowerCase(), column: m[2].toLowerCase() }
}

function parseOperand(text: string): Operand | null {
  const t = text.trim()
  const ref = parseRef(t)
  if (ref) return { kind: "col", ref }
  if (new RegExp(`^${NUM_SRC}$`).test(t)) return { kind: "num", value: t }
  const lit = /^"(.*)"$/.exec(t)
  if (lit) return { kind: "lit", value: lit[1] }
  return null
}

/** Parse a single condition. Returns null when the text matches no known form. */
export function parseCondition(text: string): Condition | null {
  const t = text.trim().replace(/\.$/, "")
  let m: RegExpExecArray | null

  m = /^outcome is "(.*)"$/.exec(t)
  if (m) return { kind: "outcomeIs", value: m[1] }

  m = new RegExp(`^(${REF_SRC}) is one of: (.+)$`).exec(t)
  if (m) {
    const left = parseRef(m[1])
    const values = [...m[5].matchAll(/"([^"]*)"/g)].map((x) => x[1])
    if (left && values.length > 0) return { kind: "isOneOf", left, values }
    return null
  }

  m = new RegExp(`^(${REF_SRC}) has a value$`).exec(t)
  if (m) {
    const left = parseRef(m[1])
    return left ? { kind: "hasValue", left } : null
  }
  m = new RegExp(`^(${REF_SRC}) is empty$`).exec(t)
  if (m) {
    const left = parseRef(m[1])
    return left ? { kind: "isEmpty", left } : null
  }
  m = new RegExp(`^(${REF_SRC}) is today$`).exec(t)
  if (m) {
    const left = parseRef(m[1])
    return left ? { kind: "isToday", left } : null
  }

  m = new RegExp(`^(${REF_SRC}) is between (${REF_SRC}) and (${NUM_SRC}) days (later|earlier)$`).exec(t)
  if (m) {
    const left = parseRef(m[1])
    const anchor = parseRef(m[5])
    if (left && anchor)
      return { kind: "window", left, anchor, days: m[9], direction: m[10] as "later" | "earlier" }
    return null
  }

  m = new RegExp(`^(${REF_SRC}) equals (.+?)(?:, tolerance (${NUM_SRC})( days)?)?$`).exec(t)
  if (m) {
    const left = parseRef(m[1])
    const right = parseOperand(m[5])
    if (left && right)
      return {
        kind: "eq",
        left,
        right,
        tolerance: m[6] || undefined,
        toleranceDays: Boolean(m[7]),
      }
    return null
  }

  m = new RegExp(`^(${REF_SRC}) differs from (${REF_SRC})$`).exec(t)
  if (m) {
    const left = parseRef(m[1])
    const right = parseRef(m[5])
    if (left && right) return { kind: "differs", left, right }
    return null
  }

  m = new RegExp(`^(${REF_SRC}) is (greater|less) than( or equal to)? (.+)$`).exec(t)
  if (m) {
    const left = parseRef(m[1])
    const right = parseOperand(m[7])
    if (left && right) {
      const gt = m[5] === "greater"
      const orEq = Boolean(m[6])
      const op = gt ? (orEq ? ">=" : ">") : orEq ? "<=" : "<"
      return { kind: "cmp", op, left, right }
    }
    return null
  }

  m = new RegExp(`^(${REF_SRC}) (contains|starts with|ends with) (.+)$`).exec(t)
  if (m) {
    const left = parseRef(m[1])
    const right = parseOperand(m[6])
    if (left && right && right.kind !== "num")
      return { kind: "text", op: m[5] as "contains" | "starts with" | "ends with", left, right }
    return null
  }

  m = new RegExp(`^(${REF_SRC}) is (yes|no|"(?:[^"]*)")$`).exec(t)
  if (m) {
    const left = parseRef(m[1])
    if (!left) return null
    if (m[5] === "yes" || m[5] === "no") return { kind: "is", left, value: { yesno: m[5] === "yes" } }
    return { kind: "is", left, value: { lit: m[5].slice(1, -1) } }
  }

  return null
}

/** Split `all of: a. X b. Y c. Z` (or a single condition) into parts. */
function splitLettered(text: string): string[] {
  const t = text.trim().replace(/^all of:\s*/, "")
  if (!/^a\.\s/.test(t)) return [t]
  return t
    .split(/\s+(?=[a-z]\.\s)/)
    .map((p) => p.replace(/^[a-z]\.\s+/, "").trim())
    .filter(Boolean)
}

function parseConditionList(
  text: string,
  errors: string[],
): Condition[] {
  const out: Condition[] = []
  for (const part of splitLettered(text)) {
    const c = parseCondition(part)
    if (c) out.push(c)
    else errors.push(`Unrecognised condition: "${part}"`)
  }
  return out
}

function parseColumnsSet(text: string): string[] {
  return [...text.matchAll(/#([A-Za-z_][\w]*)/g)].map((m) => m[1].toLowerCase())
}

function inputFrom(aliasName: string | undefined, stepN: string | undefined): InputRef {
  if (stepN) return { kind: "step", n: Number(stepN) }
  return { kind: "name", name: (aliasName ?? "").toLowerCase() }
}

// One step's text arrives normalized to single spaces.
function parseStep(n: number, text: string, errors: Diagnostic[]): Step | null {
  const err = (message: string) => errors.push({ severity: "error", message, step: n })
  let m: RegExpExecArray | null

  // take
  m = /^From @([\w]+)(?: v(\d+))? take the columns \{(.+?)\}\. Call it @([\w]+)\.?$/.exec(text)
  if (m) {
    return {
      kind: "take",
      n,
      source: m[1].toLowerCase(),
      version: m[2] ? Number(m[2]) : undefined,
      columns: parseColumnsSet(m[3]),
      callIt: m[4].toLowerCase(),
      raw: text,
    }
  }

  // filter
  m = /^(?:On @([\w]+)|With the result of step (\d+)) apply ff\(filter\):? where (.+?)(?:\. Call it @([\w]+))?\.?$/.exec(
    text,
  )
  if (m) {
    const condErrors: string[] = []
    const conditions = parseConditionList(m[3], condErrors)
    condErrors.forEach(err)
    if (condErrors.length > 0) return null
    return {
      kind: "filter",
      n,
      input: inputFrom(m[1], m[2]),
      conditions,
      callIt: m[4]?.toLowerCase(),
      raw: text,
    }
  }

  // uniqueness_check
  m = /^(?:On @([\w]+)|With the result of step (\d+)) apply ff\(uniqueness_check\) over the columns \{(.+?)\},? keep the (first|last) ordered by (.+?),? if tied, the one with the lowest row identifier\. The column is #([\w]+), type: (yes\/no|text|number)\.?$/.exec(
    text,
  )
  if (m) {
    const ordText = m[5].trim()
    let orderBy: ColumnRef | "skt_created_at" | "skt_updated_at"
    if (ordText === "arrival time") orderBy = "skt_created_at"
    else if (ordText === "last update time") orderBy = "skt_updated_at"
    else {
      const ref = parseRef(ordText)
      if (!ref) {
        err(`Unrecognised ordering in ff(uniqueness_check): "${ordText}"`)
        return null
      }
      orderBy = ref
    }
    return {
      kind: "uniqueness",
      n,
      input: inputFrom(m[1], m[2]),
      over: parseColumnsSet(m[3]),
      keep: m[4] as "first" | "last",
      orderBy,
      column: m[6].toLowerCase(),
      columnType: m[7],
      raw: text,
    }
  }

  // transaction_match (with optional cascade opener)
  m = /^(?:With the residual of ff\(transaction_match\) from step (\d+) )?[Aa]pply ff\(transaction_match\) between @([\w]+) and @([\w]+) where all of: (.+?) cardinality: (one to one|one to many|many to one|many to many) (.+?) tie-break: (.+?) Matched rows are tagged "(.+?)"\.?$/.exec(
    text,
  )
  if (m) {
    const condErrors: string[] = []
    const conditions = parseConditionList(m[4], condErrors)
    condErrors.forEach(err)

    // consumption lines
    const consumption = m[6]
    const leftAlias = m[2].toLowerCase()
    const rightAlias = m[3].toLowerCase()
    const readConsumption = (alias: string): boolean | null => {
      const cm = new RegExp(
        `each row of @${alias} (is used once|may be used several times)`,
      ).exec(consumption)
      if (!cm) return null
      return cm[1] === "is used once"
    }
    const leftOnce = readConsumption(leftAlias)
    const rightOnce = readConsumption(rightAlias)
    if (leftOnce === null) err(`Consumption is not written for @${leftAlias} — say "each row of @${leftAlias} is used once" or "may be used several times".`)
    if (rightOnce === null) err(`Consumption is not written for @${rightAlias}.`)

    // tie-break entries
    const tieBreak: TieBreak[] = []
    for (const part of splitLettered(m[7])) {
      const p = part.replace(/\.$/, "").trim()
      const tm = /^the one with the (earliest|latest|lowest|highest) (.+)$/.exec(p)
      if (!tm) {
        err(`Unrecognised tie-break: "${p}"`)
        continue
      }
      const direction: TieBreak["direction"] =
        tm[1] === "earliest" || tm[1] === "lowest" ? "asc" : "desc"
      const target = tm[2].trim()
      if (target === "row identifier") tieBreak.push({ direction, column: "skt_id" })
      else if (target === "arrival time") tieBreak.push({ direction, column: "skt_created_at" })
      else if (target === "last update time") tieBreak.push({ direction, column: "skt_updated_at" })
      else {
        const ref = parseRef(target)
        if (!ref) {
          err(`Unrecognised tie-break column: "${target}"`)
          continue
        }
        tieBreak.push({ direction, column: ref })
      }
    }

    if (leftOnce === null || rightOnce === null || condErrors.length > 0) return null
    return {
      kind: "match",
      n,
      residualOf: m[1] ? Number(m[1]) : undefined,
      leftAlias,
      rightAlias,
      conditions,
      cardinality: m[5] as Cardinality,
      leftOnce,
      rightOnce,
      tieBreak,
      outcome: m[8],
      raw: text,
    }
  }

  // compute
  m = /^With the result of step (\d+) apply ff\(compute\): (.+?)\. The column is #([\w]+), type: number, decimals: (\d+)(?:, currency: (.+?))?\.?$/.exec(
    text,
  )
  if (m) {
    const expr = m[2].trim()
    let op: "multiply" | "divide" | "plus" | "minus" | null = null
    let left: ColumnRef | null = null
    let right: Operand | null = null
    let em: RegExpExecArray | null
    em = new RegExp(`^(multiply|divide) (${REF_SRC}) by (.+)$`).exec(expr)
    if (em) {
      op = em[1] as "multiply" | "divide"
      left = parseRef(em[2])
      right = parseOperand(em[6])
    } else {
      em = new RegExp(`^(${REF_SRC}) (plus|minus) (.+)$`).exec(expr)
      if (em) {
        op = em[5] as "plus" | "minus"
        left = parseRef(em[1])
        right = parseOperand(em[6])
      }
    }
    if (!op || !left || !right) {
      err(`Unrecognised ff(compute) expression: "${expr}". Supported: "multiply #x by <n>", "divide #x by <n>", "#x plus #y", "#x minus #y".`)
      return null
    }
    return {
      kind: "compute",
      n,
      input: { kind: "step", n: Number(m[1]) },
      op,
      left,
      right,
      column: m[3].toLowerCase(),
      decimals: Number(m[4]),
      currency: m[5]?.trim(),
      raw: text,
    }
  }

  // fetch
  m = new RegExp(
    `^With the result of step (\\d+) apply ff\\(fetch\\) from @([\\w]+) the column #([\\w]+), when (${REF_SRC}) equals (${REF_SRC}), if not found, it is left empty,? (?:and )?if more than one is found, it is left empty(?: and the row is tagged "(.+?)")?\\.?$`,
  ).exec(text)
  if (m) {
    const leftKey = parseRef(m[4])
    const rightKey = parseRef(m[8])
    if (!leftKey || !rightKey) {
      err("Unrecognised ff(fetch) keys.")
      return null
    }
    return {
      kind: "fetch",
      n,
      input: { kind: "step", n: Number(m[1]) },
      from: m[2].toLowerCase(),
      column: m[3].toLowerCase(),
      leftKey,
      rightKey,
      multipleTag: m[12],
      raw: text,
    }
  }

  // tag
  m = /^With the result of step (\d+) apply ff\(tag\): if (.+?), then "(.+?)"; otherwise "(.+?)"\. The column is #([\w]+), type: text\.?$/.exec(
    text,
  )
  if (m) {
    const cond = parseCondition(m[2])
    if (!cond) {
      err(`Unrecognised ff(tag) condition: "${m[2]}"`)
      return null
    }
    return {
      kind: "tag",
      n,
      input: { kind: "step", n: Number(m[1]) },
      condition: cond,
      then: m[3],
      otherwise: m[4],
      column: m[5].toLowerCase(),
      raw: text,
    }
  }

  // classify (on a match residual)
  m = /^With the residual of ff\(transaction_match\) from step (\d+) apply ff\(classify\):? (.+)$/.exec(
    text,
  )
  if (m) {
    const branches: ClassifyBranch[] = []
    for (const part of splitLettered(m[2])) {
      const p = part.replace(/\.$/, "").trim()
      let bm = /^in any other case (?:→|->) "(.+?)"$/.exec(p)
      if (bm) {
        branches.push({ label: bm[1] })
        continue
      }
      bm = /^if (.+?) (?:→|->) "(.+?)"$/.exec(p)
      if (bm) {
        const cond = parseCondition(bm[1])
        if (!cond) {
          err(`Unrecognised ff(classify) condition: "${bm[1]}"`)
          continue
        }
        branches.push({ condition: cond, label: bm[2] })
        continue
      }
      err(`Unrecognised ff(classify) branch: "${p}"`)
    }
    if (branches.length === 0) return null
    return { kind: "classify", n, residualOf: Number(m[1]), branches, raw: text }
  }

  // Something with a known ff() the playground doesn't support, an unknown ff(),
  // or a phrase outside the grammar.
  const ffm = /ff\(([\w]+)\)/.exec(text)
  if (ffm) {
    const name = ffm[1]
    if (!KNOWN_OPS.includes(name)) {
      err(`ff(${name}) is not in the catalogue. I cannot do that. What I can do is: ${KNOWN_OPS.map((o) => `ff(${o})`).join(", ")}.`)
    } else if (!PLAYGROUND_OPS.includes(name)) {
      err(`ff(${name}) is in the catalogue but not implemented in this playground yet. Implemented: ${PLAYGROUND_OPS.map((o) => `ff(${o})`).join(", ")}.`)
    } else {
      err(`Step ${n} uses ff(${name}) but its phrasing was not recognised. Check the Documentation page for the exact written form.`)
    }
  } else {
    err(`Step ${n} is not a phrase in the grammar: "${text.slice(0, 100)}${text.length > 100 ? "…" : ""}"`)
  }
  return null
}

export function parseDocument(text: string): { doc: DslDocument; diagnostics: Diagnostic[] } {
  const diagnostics: Diagnostic[] = []
  const doc: DslDocument = { builtFrom: [], triggers: [], steps: [] }

  const lines = text.split("\n")
  let section: "header" | "trigger" | "rules" = "header"
  let lastHeaderKey: string | null = null

  // Collect steps as { n, text-parts }
  const rawSteps: { n: number; parts: string[] }[] = []
  const triggerParts: string[] = []

  for (const rawLine of lines) {
    const line = rawLine.replace(/\t/g, " ")
    const trimmed = line.trim()
    if (trimmed === "") continue

    if (/^Trigger\b/.test(trimmed) && section !== "rules") {
      section = "trigger"
      continue
    }
    if (/^Rules\b/.test(trimmed)) {
      section = "rules"
      continue
    }
    if (/^Ruleset\s*:/.test(trimmed)) continue

    if (section === "header") {
      const hm = /^(Language|Dataset|Version|Catalogue|Built from|Purpose)\s*:\s*(.*)$/.exec(trimmed)
      if (hm) {
        lastHeaderKey = hm[1]
        const value = hm[2].trim()
        switch (hm[1]) {
          case "Language":
            doc.language = value
            break
          case "Dataset":
            doc.dataset = value
            break
          case "Version":
            doc.version = Number(value)
            break
          case "Catalogue":
            doc.catalogue = value
            break
          case "Built from":
            for (const bm of value.matchAll(/@([\w]+)(?:\s+v(\d+))?/g)) {
              doc.builtFrom.push({ base: bm[1].toLowerCase(), version: bm[2] ? Number(bm[2]) : undefined })
            }
            break
          case "Purpose":
            doc.purpose = value
            break
        }
      } else if (lastHeaderKey === "Purpose") {
        doc.purpose = `${doc.purpose ?? ""} ${trimmed}`.trim()
      } else if (lastHeaderKey === "Built from") {
        for (const bm of trimmed.matchAll(/@([\w]+)(?:\s+v(\d+))?/g)) {
          doc.builtFrom.push({ base: bm[1].toLowerCase(), version: bm[2] ? Number(bm[2]) : undefined })
        }
      } else {
        diagnostics.push({ severity: "error", message: `Unrecognised header line: "${trimmed}"` })
      }
      continue
    }

    if (section === "trigger") {
      const sm = /^(\d+)\.\s+(.*)$/.exec(trimmed)
      if (sm) triggerParts.push(sm[2])
      else if (triggerParts.length > 0) triggerParts[triggerParts.length - 1] += ` ${trimmed}`
      else triggerParts.push(trimmed)
      continue
    }

    // rules
    const sm = /^(\d+)\.\s+(.*)$/.exec(trimmed)
    if (sm) {
      rawSteps.push({ n: Number(sm[1]), parts: [sm[2]] })
    } else if (rawSteps.length > 0) {
      rawSteps[rawSteps.length - 1].parts.push(trimmed)
    } else {
      diagnostics.push({ severity: "error", message: `Text before the first numbered step: "${trimmed}"` })
    }
  }

  doc.triggers = triggerParts

  // Header requirements (playground: warnings for pins, errors for the essentials)
  if (!doc.dataset) diagnostics.push({ severity: "error", message: "Missing header line: `Dataset:` — the name of what this builds." })
  if (!doc.catalogue) diagnostics.push({ severity: "warning", message: "Missing `Catalogue:` — the document should pin the catalogue version it means." })
  if (!doc.language) diagnostics.push({ severity: "warning", message: "Missing `Language:` — declare the surface (en)." })
  if (doc.builtFrom.length === 0) diagnostics.push({ severity: "error", message: "Missing `Built from:` — the version-pinned list of bases this document reads." })
  for (const bf of doc.builtFrom) {
    if (bf.version === undefined)
      diagnostics.push({ severity: "warning", message: `@${bf.base} does not say which definition version it means — write \`@${bf.base} v1\`.` })
  }
  if (doc.triggers.length === 0 && doc.steps)
    diagnostics.push({ severity: "warning", message: "Zero triggers — a ruleset nothing can start is unreachable. (Triggers are not executed in the playground.)" })

  // duplicate step numbers
  const seen = new Set<number>()
  for (const rs of rawSteps) {
    if (seen.has(rs.n)) diagnostics.push({ severity: "error", message: `There are two steps numbered ${rs.n}.`, step: rs.n })
    seen.add(rs.n)
  }

  for (const rs of rawSteps) {
    const textNorm = rs.parts.join(" ").replace(/\s+/g, " ").trim()
    const step = parseStep(rs.n, textNorm, diagnostics)
    if (step) doc.steps.push(step)
  }

  if (rawSteps.length === 0) diagnostics.push({ severity: "error", message: "No Rules found — a document needs a `Rules` block with numbered steps." })

  return { doc, diagnostics }
}
