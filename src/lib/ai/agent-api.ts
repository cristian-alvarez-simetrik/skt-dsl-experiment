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

/** Which document the editor is showing. */
export interface DocumentInfo {
  id: string | null
  name: string
  kind: "saved" | "example" | "scratch"
}

export interface DocumentList {
  active: DocumentInfo
  saved: { id: string; name: string }[]
  examples: { id: string; title: string; description: string }[]
}

export interface AgentApi {
  /** Current DSL source in the editor. */
  getDocument(): string
  /** Replace the DSL source in the editor. */
  setDocument(source: string): void
  /** Which document (saved / example / scratch) is open in the editor. */
  getActiveDocument(): DocumentInfo
  /** Saved documents + built-in examples, and which one is active. */
  listDocuments(): DocumentList
  /** Create a new saved document (optionally named / with source) and open it. */
  createDocument(opts: { name?: string; source?: string }): DocumentInfo
  /** Open a saved document or example by id or name. */
  openDocument(ref: string): DocumentInfo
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
