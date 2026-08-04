// ── CSV import: create a new source base from a user-provided file ──────────
// Parses the CSV in the browser, infers column types, and creates a table in
// the public schema with the skt_id / skt_created_at / skt_updated_at system
// columns every base needs, so the imported table can be used as an @base in
// documents right away.

import Papa from "papaparse"
import { getDb } from "./client"

export type CsvColumnType = "text" | "numeric" | "boolean" | "date" | "timestamptz"

export interface CsvColumn {
  name: string
  type: CsvColumnType
}

export interface CsvDraft {
  fileName: string
  tableName: string
  columns: CsvColumn[]
  rows: Record<string, unknown>[]
}

const SYSTEM_COL_NAMES = new Set(["skt_id", "skt_created_at", "skt_updated_at"])
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/
const TIMESTAMP_RE = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2})?(\.\d+)?(Z|[+-]\d{2}:?\d{2})?$/

/** Lowercase, non-identifier chars → _, must start with a letter/underscore. */
export function sanitizeIdentifier(raw: string): string {
  let id = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, "_")
    .replace(/_+/g, "_")
    .replace(/^_|_$/g, "")
  if (!id) id = "col"
  if (/^\d/.test(id)) id = `_${id}`
  return id
}

export function tableNameFromFile(fileName: string): string {
  return sanitizeIdentifier(fileName.replace(/\.csv$/i, ""))
}

function inferType(values: unknown[]): CsvColumnType {
  const present = values.filter((v) => v !== null && v !== undefined && v !== "")
  if (present.length === 0) return "text"
  if (present.every((v) => typeof v === "boolean")) return "boolean"
  if (present.every((v) => typeof v === "number" && Number.isFinite(v))) return "numeric"
  if (present.every((v) => typeof v === "string" && DATE_RE.test(v))) return "date"
  // papaparse's dynamicTyping turns ISO datetime strings into Date objects
  if (present.every((v) => v instanceof Date || (typeof v === "string" && TIMESTAMP_RE.test(v))))
    return "timestamptz"
  return "text"
}

/** Parse a CSV file into a draft: sanitized deduped columns + inferred types. */
export function parseCsvFile(file: File): Promise<CsvDraft> {
  return new Promise((resolve, reject) => {
    Papa.parse<Record<string, unknown>>(file, {
      header: true,
      dynamicTyping: true,
      skipEmptyLines: true,
      complete: (result) => {
        const rawFields = result.meta.fields ?? []
        if (rawFields.length === 0 || result.data.length === 0) {
          reject(new Error("The file has no header row or no data rows."))
          return
        }
        // Sanitize + dedupe column names; system-column collisions get a
        // _csv suffix because the import generates its own system columns.
        const seen = new Set<string>()
        const fields = rawFields.map((raw) => {
          let name = sanitizeIdentifier(raw)
          if (SYSTEM_COL_NAMES.has(name)) name = `${name}_csv`
          while (seen.has(name)) name = `${name}_2`
          seen.add(name)
          return { raw, name }
        })
        const rows = result.data.map((row) => {
          const out: Record<string, unknown> = {}
          for (const f of fields) out[f.name] = row[f.raw] === "" ? null : row[f.raw]
          return out
        })
        const columns: CsvColumn[] = fields.map((f) => ({
          name: f.name,
          type: inferType(rows.map((r) => r[f.name])),
        }))
        resolve({
          fileName: file.name,
          tableName: tableNameFromFile(file.name),
          columns,
          rows,
        })
      },
      error: (err) => reject(err),
    })
  })
}

const INSERT_BATCH = 200

/** Create the table in the public schema and insert every row. */
export async function createTableFromCsv(draft: CsvDraft): Promise<void> {
  const name = draft.tableName
  if (!/^[a-z_][a-z0-9_]*$/.test(name)) {
    throw new Error(`"${name}" is not a valid table name (lowercase letters, digits and _).`)
  }
  const db = await getDb()
  const exists = await db.query<{ n: string }>(
    `SELECT COUNT(*)::text AS n FROM information_schema.tables
     WHERE table_schema = 'public' AND table_name = $1`,
    [name],
  )
  if (Number(exists.rows[0]?.n ?? 0) > 0) {
    throw new Error(`Table "${name}" already exists — pick another name.`)
  }

  const colDefs = draft.columns.map((c) => `"${c.name}" ${c.type}`).join(",\n  ")
  await db.exec(`CREATE TABLE public."${name}" (
  skt_id uuid PRIMARY KEY,
  skt_created_at timestamptz NOT NULL,
  skt_updated_at timestamptz NOT NULL,
  ${colDefs}
);`)

  const colNames = draft.columns.map((c) => `"${c.name}"`).join(", ")
  const width = draft.columns.length + 3
  const now = new Date().toISOString()
  for (let at = 0; at < draft.rows.length; at += INSERT_BATCH) {
    const batch = draft.rows.slice(at, at + INSERT_BATCH)
    const params: unknown[] = []
    const tuples = batch.map((row, i) => {
      params.push(
        crypto.randomUUID(),
        now,
        now,
        ...draft.columns.map((c) => {
          const v = row[c.name] ?? null
          // serialize Dates ourselves so they also land cleanly in text columns
          return v instanceof Date ? v.toISOString() : v
        }),
      )
      const base = i * width
      return `(${Array.from({ length: width }, (_, j) => `$${base + j + 1}`).join(", ")})`
    })
    await db.query(
      `INSERT INTO public."${name}" (skt_id, skt_created_at, skt_updated_at, ${colNames})
       VALUES ${tuples.join(", ")}`,
      params,
    )
  }
}
