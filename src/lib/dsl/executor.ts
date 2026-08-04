// ── Plan executor ────────────────────────────────────────────────────────────
// Runs a compiled plan against PGlite. Pure-SQL actions execute directly;
// "greedy" actions run the candidates query and perform the catalogue's
// greedy consumption (traversal by ascending row identifier, best available
// counterparty by tie-break) before inserting the chosen pairs.

import type { PGlite } from "@electric-sql/pglite"
import type { Plan } from "./types"

export interface PortResult {
  name: string
  table: string
  rowCount: number
  columns: string[]
  rows: Record<string, unknown>[]
}

export interface StepResult {
  n: number
  op: string
  title: string
  ports: PortResult[]
}

export interface RunResult {
  steps: StepResult[]
  ms: number
}

const PREVIEW_LIMIT = 200

export async function executePlan(db: PGlite, plan: Plan): Promise<RunResult> {
  const t0 = performance.now()
  await db.exec("DROP SCHEMA IF EXISTS run CASCADE; CREATE SCHEMA run;")

  for (const step of plan.steps) {
    for (const action of step.actions) {
      if (action.type === "sql") {
        try {
          await db.exec(action.sql)
        } catch (e) {
          throw new Error(`${action.label}: ${(e as Error).message}`)
        }
        continue
      }

      // greedy match assignment
      let candidates: { left_id: string; right_id: string }[]
      try {
        const res = await db.query<{ left_id: string; right_id: string }>(action.candidatesSql)
        candidates = res.rows
      } catch (e) {
        throw new Error(`${action.label}: ${(e as Error).message}`)
      }
      const usedLeft = new Set<string>()
      const usedRight = new Set<string>()
      const pairs: [string, string][] = []
      for (const c of candidates) {
        if (action.leftOnce && usedLeft.has(c.left_id)) continue
        if (action.rightOnce && usedRight.has(c.right_id)) continue
        pairs.push([c.left_id, c.right_id])
        usedLeft.add(c.left_id)
        usedRight.add(c.right_id)
      }
      // batched parameterized insert
      const BATCH = 200
      for (let i = 0; i < pairs.length; i += BATCH) {
        const chunk = pairs.slice(i, i + BATCH)
        const values = chunk.map((_, j) => `($${j * 2 + 1}::uuid, $${j * 2 + 2}::uuid)`).join(", ")
        await db.query(`INSERT INTO ${action.pairsTable} VALUES ${values}`, chunk.flat())
      }
    }
  }

  // collect results per port
  const steps: StepResult[] = []
  for (const step of plan.steps) {
    const ports = []
    for (const port of step.ports) {
      const countRes = await db.query<{ n: string }>(`SELECT COUNT(*)::text AS n FROM ${port.schema.table}`)
      const preview = await db.query<Record<string, unknown>>(
        `SELECT * FROM ${port.schema.table} LIMIT ${PREVIEW_LIMIT}`,
      )
      ports.push({
        name: port.name,
        table: port.schema.table,
        rowCount: Number(countRes.rows[0]?.n ?? 0),
        columns: preview.fields.map((f) => f.name),
        rows: preview.rows,
      })
    }
    steps.push({ n: step.n, op: step.op, title: step.title, ports })
  }

  return { steps, ms: performance.now() - t0 }
}
