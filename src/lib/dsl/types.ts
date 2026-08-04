// ── Simetrik Language: AST, diagnostics and plan types ──────────────────────

export type Severity = "error" | "warning" | "info"

export interface Diagnostic {
  severity: Severity
  message: string
  step?: number
}

/** `@base.#column` — base and column names without their sigils.
 *  System fields use reserved names: skt_id, skt_created_at, skt_updated_at, outcome. */
export interface ColumnRef {
  base?: string
  column: string
}

export type Operand =
  | { kind: "col"; ref: ColumnRef }
  | { kind: "num"; value: string }
  | { kind: "lit"; value: string }

export type Condition =
  | { kind: "eq"; left: ColumnRef; right: Operand; tolerance?: string; toleranceDays?: boolean }
  | { kind: "window"; left: ColumnRef; anchor: ColumnRef; days: string; direction: "later" | "earlier" }
  | { kind: "differs"; left: ColumnRef; right: ColumnRef }
  | { kind: "cmp"; op: ">" | "<" | ">=" | "<="; left: ColumnRef; right: Operand }
  | { kind: "is"; left: ColumnRef; value: { lit: string } | { yesno: boolean } }
  | { kind: "isOneOf"; left: ColumnRef; values: string[] }
  | { kind: "hasValue"; left: ColumnRef }
  | { kind: "isEmpty"; left: ColumnRef }
  | { kind: "isToday"; left: ColumnRef }
  | { kind: "outcomeIs"; value: string }
  | { kind: "text"; op: "contains" | "starts with" | "ends with"; left: ColumnRef; right: Operand }

export type InputRef =
  | { kind: "name"; name: string } // an @alias or a source base
  | { kind: "step"; n: number } // With the result of step N

export interface TieBreak {
  /** earliest/lowest → ascending, latest/highest → descending */
  direction: "asc" | "desc"
  /** column name, or the reserved "skt_id" for `row identifier` */
  column: ColumnRef | "skt_id" | "skt_created_at" | "skt_updated_at"
}

export type Cardinality = "one to one" | "one to many" | "many to one" | "many to many"

export interface TakeStep {
  kind: "take"
  n: number
  source: string
  version?: number
  columns: string[]
  callIt: string
  raw: string
}

export interface FilterStep {
  kind: "filter"
  n: number
  input: InputRef
  conditions: Condition[]
  callIt?: string
  raw: string
}

export interface UniquenessStep {
  kind: "uniqueness"
  n: number
  input: InputRef
  over: string[]
  keep: "first" | "last"
  orderBy: ColumnRef | "skt_created_at" | "skt_updated_at"
  column: string
  columnType: string
  raw: string
}

export interface MatchStep {
  kind: "match"
  n: number
  /** when set, inputs are the residual ports of that match step (cascade) */
  residualOf?: number
  leftAlias: string
  rightAlias: string
  conditions: Condition[]
  cardinality: Cardinality
  leftOnce: boolean
  rightOnce: boolean
  tieBreak: TieBreak[]
  outcome: string
  raw: string
}

export interface ComputeStep {
  kind: "compute"
  n: number
  input: InputRef
  op: "multiply" | "divide" | "plus" | "minus"
  left: ColumnRef
  right: Operand
  column: string
  decimals: number
  currency?: string
  raw: string
}

export interface FetchStep {
  kind: "fetch"
  n: number
  input: InputRef
  from: string
  column: string
  leftKey: ColumnRef
  rightKey: ColumnRef
  multipleTag?: string
  raw: string
}

export interface TagStep {
  kind: "tag"
  n: number
  input: InputRef
  condition: Condition
  then: string
  otherwise: string
  column: string
  raw: string
}

export interface ClassifyBranch {
  condition?: Condition // undefined ⇒ catch-all ("in any other case")
  label: string
}

export interface ClassifyStep {
  kind: "classify"
  n: number
  residualOf: number
  branches: ClassifyBranch[]
  raw: string
}

export type Step =
  | TakeStep
  | FilterStep
  | UniquenessStep
  | MatchStep
  | ComputeStep
  | FetchStep
  | TagStep
  | ClassifyStep

export interface BuiltFrom {
  base: string
  version?: number
}

export interface DslDocument {
  language?: string
  dataset?: string
  version?: number
  catalogue?: string
  builtFrom: BuiltFrom[]
  purpose?: string
  triggers: string[]
  steps: Step[]
}

// ── Compilation output ───────────────────────────────────────────────────────

export type ColType = "text" | "number" | "date" | "timestamp" | "boolean" | "uuid" | "unknown"

export interface Col {
  /** the DSL-visible name (lowercased), e.g. "amount", "skt_id", "outcome" */
  name: string
  /** provenance alias, e.g. "sales_base"; null for engine-owned columns like outcome */
  base: string | null
  /** physical column name in the created table */
  phys: string
  type: ColType
}

export interface PortSchema {
  /** SQL-quotable qualified table, e.g. run.s4_matched */
  table: string
  cols: Col[]
}

export interface Port {
  name: string // "result" | "matched" | "left residual" | ...
  schema: PortSchema
}

export type PlanAction =
  | { type: "sql"; label: string; sql: string }
  | {
      type: "greedy"
      label: string
      /** ordered candidate pairs: left_id, right_id — traversal & tie-break order baked in */
      candidatesSql: string
      pairsTable: string
      leftOnce: boolean
      rightOnce: boolean
    }

export interface StepPlan {
  n: number
  op: string
  title: string
  actions: PlanAction[]
  ports: Port[]
}

export interface Plan {
  dataset: string
  steps: StepPlan[]
  /** full SQL script for display (greedy assignment shown as a comment block) */
  sqlText: string
}

export interface CompileResult {
  doc?: DslDocument
  diagnostics: Diagnostic[]
  plan?: Plan
}

/** Schemas of the source tables available in the database, keyed by table name. */
export type BaseSchemas = Record<string, { column: string; type: ColType }[]>

export const SYSTEM_COLS: { name: string; type: ColType }[] = [
  { name: "skt_id", type: "uuid" },
  { name: "skt_created_at", type: "timestamp" },
  { name: "skt_updated_at", type: "timestamp" },
]
