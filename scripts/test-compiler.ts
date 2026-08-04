// End-to-end harness: seeds PGlite in Node, compiles every example, runs the
// plan, and prints port row-counts. `npx tsx scripts/test-compiler.ts`
import { PGlite } from "@electric-sql/pglite"
import { SEED_SQL } from "../src/lib/db/seed"
import { compile } from "../src/lib/dsl/compile"
import { EXAMPLES } from "../src/lib/dsl/examples"
import { executePlan } from "../src/lib/dsl/executor"
import type { BaseSchemas, ColType } from "../src/lib/dsl/types"

function toColType(pgType: string): ColType {
  if (/^(numeric|int|bigint|smallint|double|real|decimal)/.test(pgType)) return "number"
  if (pgType === "date") return "date"
  if (/^timestamp/.test(pgType)) return "timestamp"
  if (pgType === "boolean") return "boolean"
  if (pgType === "uuid") return "uuid"
  return "text"
}

async function main() {
  const db = new PGlite()
  await db.exec(SEED_SQL)
  const res = await db.query<{ table_name: string; column_name: string; data_type: string }>(
    `SELECT table_name, column_name, data_type FROM information_schema.columns
     WHERE table_schema = 'public' ORDER BY table_name, ordinal_position`,
  )
  const schemas: BaseSchemas = {}
  for (const row of res.rows) {
    ;(schemas[row.table_name] ??= []).push({ column: row.column_name, type: toColType(row.data_type) })
  }

  let failed = false
  for (const ex of EXAMPLES) {
    console.log(`\n━━━ ${ex.title} ━━━`)
    const result = compile(ex.source, schemas)
    for (const d of result.diagnostics) {
      console.log(`  [${d.severity}]${d.step ? ` step ${d.step}` : ""} ${d.message}`)
    }
    if (!result.plan) {
      console.log("  ✗ NO PLAN")
      failed = true
      continue
    }
    try {
      const run = await executePlan(db, result.plan)
      for (const step of run.steps) {
        for (const port of step.ports) {
          console.log(`  step ${step.n} · ${port.name.padEnd(36)} ${port.rowCount} rows`)
        }
      }
      console.log(`  ✓ ran in ${run.ms.toFixed(0)}ms`)
      // show final outcomes for a sanity check
      const last = run.steps[run.steps.length - 1]
      for (const port of last.ports) {
        const sample = port.rows.slice(0, 5).map((r) => JSON.stringify(r).slice(0, 140))
        sample.forEach((s) => console.log(`     ${s}`))
      }
    } catch (e) {
      console.log(`  ✗ EXECUTION FAILED: ${(e as Error).message}`)
      failed = true
    }
  }
  process.exit(failed ? 1 : 0)
}

main()
