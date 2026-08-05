import { tool } from "ai"
import { z } from "zod"
import { DOCS_MARKDOWN } from "@/lib/docs"
import type { AgentApiRef } from "./agent-api"

/**
 * PGlite returns Date objects for timestamp/date columns. Tool outputs go
 * into the chat history, and the AI SDK validates that history as plain JSON
 * on every subsequent model call — a Date instance fails the ModelMessage
 * schema and kills the conversation. Round-trip through JSON so Dates become
 * ISO strings before they ever enter a message.
 */
function toJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value ?? null)) as T
}

/**
 * Playground tools for the chat agent. Created once per panel mount; every
 * call goes through apiRef.current, which PlaygroundPage rebuilds each
 * render, so the tools always see the live editor/run state.
 */
export function createPlaygroundTools(apiRef: AgentApiRef) {
  const api = () => apiRef.current

  return {
    get_document: tool({
      description:
        "Read the Simetrik Language document currently in the editor. Call this before proposing or applying any change.",
      inputSchema: z.object({}),
      execute: async () => ({ source: api().getDocument() }),
    }),

    set_document: tool({
      description:
        "Replace the Simetrik Language document in the editor with new source. The user sees the change immediately. Always read the current document first and check get_compilation afterwards to confirm it compiles.",
      inputSchema: z.object({
        source: z.string().describe("The full new DSL document text"),
      }),
      execute: async ({ source }) => {
        api().setDocument(source)
        return { ok: true }
      },
    }),

    get_compilation: tool({
      description:
        "Get the live compilation of the editor document: whether it compiles, the list of problems (errors and warnings), and the generated SQL when it compiles.",
      inputSchema: z.object({}),
      execute: async () => toJson(api().getCompilation()),
    }),

    run_document: tool({
      description:
        "Compile and execute the current editor document against the in-browser database — same as the user pressing Run. Returns per-step output ports with row counts and truncated row previews. Fails if the document does not compile.",
      inputSchema: z.object({}),
      execute: async () => toJson(await api().runDocument()),
    }),

    get_run_results: tool({
      description:
        "Read the results of the last run (per-step output ports with row counts and truncated row previews), or null if nothing has been run yet.",
      inputSchema: z.object({}),
      execute: async () => toJson(api().getRunResults()),
    }),

    query_database: tool({
      description:
        "Run a SQL statement directly against the in-browser PGlite database, e.g. to inspect source tables or verify run outputs. Source bases live in the public schema; the last run's step outputs live in the run schema (run.s1, run.s2_matched, …). Results are capped at 50 rows.",
      inputSchema: z.object({ sql: z.string() }),
      execute: async ({ sql }) => toJson(await api().queryDatabase(sql)),
    }),

    list_tables: tool({
      description:
        "List every table in the database with its schema and row count. public = seeded source bases, run = outputs of the last run.",
      inputSchema: z.object({}),
      execute: async () => toJson({ tables: await api().listTables() }),
    }),

    read_documentation: tool({
      description:
        "Read the full Simetrik Language reference documentation (the same document shown on the Documentation page): anchors, document structure, all operations with their written forms and SQL mapping, conditions, validator rules and the playground tables.",
      inputSchema: z.object({}),
      execute: async () => ({ markdown: DOCS_MARKDOWN }),
    }),
  }
}

export type PlaygroundTools = ReturnType<typeof createPlaygroundTools>
