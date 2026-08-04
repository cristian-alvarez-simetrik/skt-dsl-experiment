// ── Imperative surface the AI tools use to read and drive the playground ────
// Implemented inside PlaygroundPage and exposed through a ref that is
// rebuilt on every render, so tool closures never see stale state.

import type { Diagnostic } from "@/lib/dsl/types"

/** Truncated per-port view of a run, sized for a model context. */
export interface RunResultSummary {
  ms: number
  steps: {
    n: number
    op: string
    title: string
    ports: {
      name: string
      table: string
      rowCount: number
      columns: string[]
      rows: Record<string, unknown>[]
      truncated: boolean
    }[]
  }[]
}

export interface CompilationSummary {
  compiles: boolean
  diagnostics: Diagnostic[]
  /** Full SQL text of the compiled plan, when the document compiles. */
  sql: string | null
}

export interface AgentApi {
  /** Current DSL source in the editor. */
  getDocument(): string
  /** Replace the DSL source in the editor. */
  setDocument(source: string): void
  /** Live compilation of the editor contents: diagnostics + compiled SQL. */
  getCompilation(): CompilationSummary
  /** Result of the last run, or null if nothing has been run yet. */
  getRunResults(): RunResultSummary | null
  /** Compile and execute the current editor document (same as pressing Run). */
  runDocument(): Promise<RunResultSummary>
  /** Run arbitrary SQL against the in-browser PGlite database. */
  queryDatabase(sql: string): Promise<{
    columns: string[]
    rows: Record<string, unknown>[]
    rowCount: number
    truncated: boolean
  }>
  /** Tables in the public (source bases) and run (last run) schemas. */
  listTables(): Promise<{ schema: string; name: string; rowCount: number }[]>
}

export type AgentApiRef = { current: AgentApi }
