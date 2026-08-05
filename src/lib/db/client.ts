import { PGlite } from "@electric-sql/pglite"
import type { BaseSchemas, ColType } from "../dsl/types"
import { SEED_SQL } from "./seed"

let dbPromise: Promise<PGlite> | null = null

/** PGlite persisted in IndexedDB — imported tables and run outputs survive
 *  page reloads. The seed runs only when the database is empty (first visit
 *  or after resetDb). */
export function getDb(): Promise<PGlite> {
  if (!dbPromise) {
    dbPromise = (async () => {
      const db = new PGlite("idb://simetrik-playground", { relaxedDurability: true })
      const tables = await db.query<{ n: string }>(
        `SELECT COUNT(*)::text AS n FROM information_schema.tables
         WHERE table_schema = 'public' AND table_type = 'BASE TABLE'`,
      )
      if (Number(tables.rows[0]?.n ?? 0) === 0) await db.exec(SEED_SQL)
      return db
    })()
  }
  return dbPromise
}

/** Drop everything (source bases, imported tables, run outputs) and reseed. */
export async function resetDb(): Promise<void> {
  const db = await getDb()
  await db.exec(`
    DROP SCHEMA IF EXISTS run CASCADE;
    DROP SCHEMA public CASCADE;
    CREATE SCHEMA public;
  `)
  await db.exec(SEED_SQL)
}

function toColType(pgType: string): ColType {
  if (/^(numeric|int|bigint|smallint|double|real|decimal)/.test(pgType)) return "number"
  if (pgType === "date") return "date"
  if (/^timestamp/.test(pgType)) return "timestamp"
  if (pgType === "boolean") return "boolean"
  if (pgType === "uuid") return "uuid"
  if (/^(text|char|varchar|character)/.test(pgType)) return "text"
  return "unknown"
}

/** Introspect the public schema — these are the source bases the DSL can read. */
export async function getBaseSchemas(): Promise<BaseSchemas> {
  const db = await getDb()
  const res = await db.query<{ table_name: string; column_name: string; data_type: string }>(
    `SELECT table_name, column_name, data_type
     FROM information_schema.columns
     WHERE table_schema = 'public'
     ORDER BY table_name, ordinal_position`,
  )
  const out: BaseSchemas = {}
  for (const row of res.rows) {
    ;(out[row.table_name] ??= []).push({ column: row.column_name, type: toColType(row.data_type) })
  }
  return out
}

export interface TableInfo {
  schema: string
  name: string
  rowCount: number
}

export async function listTables(): Promise<TableInfo[]> {
  const db = await getDb()
  const res = await db.query<{ table_schema: string; table_name: string }>(
    `SELECT table_schema, table_name
     FROM information_schema.tables
     WHERE table_schema IN ('public', 'run') AND table_type = 'BASE TABLE'
     ORDER BY table_schema, table_name`,
  )
  const out: TableInfo[] = []
  for (const row of res.rows) {
    const c = await db.query<{ n: string }>(
      `SELECT COUNT(*)::text AS n FROM "${row.table_schema}"."${row.table_name}"`,
    )
    out.push({ schema: row.table_schema, name: row.table_name, rowCount: Number(c.rows[0]?.n ?? 0) })
  }
  return out
}

export interface QueryOutput {
  columns: string[]
  rows: Record<string, unknown>[]
  rowCount: number
}

export async function runQuery(sql: string): Promise<QueryOutput> {
  const db = await getDb()
  const res = await db.query<Record<string, unknown>>(sql)
  return {
    columns: res.fields.map((f) => f.name),
    rows: res.rows,
    rowCount: res.rows.length,
  }
}

export async function previewTable(schema: string, name: string, limit = 100): Promise<QueryOutput> {
  return runQuery(`SELECT * FROM "${schema}"."${name}" LIMIT ${limit}`)
}
