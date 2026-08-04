# Simetrik Language · Playground

A **client-only** React app that compiles the Simetrik Language v0.2 — the reconciliation DSL from
the `simetrik-language-research` investigation — **to SQL**, and executes it against a real Postgres
running **in your browser** (PGlite). No backend.

```bash
npm install
npm run dev        # → http://localhost:5173
```

## Pages

- **Playground** — write a DSL document on the left; on the right see the compiled SQL, per-step
  results (every port of every rule), validation problems, and a database browser with a raw SQL
  console. Three examples ship built-in (exact match, cascade, fee validation).
- **Documentation** — the language reference: anchors, document blocks, the operations, arrangement
  phrases, what the validator rejects, and the playground's limits.

## How it works

```
DSL text ──parser──▶ AST ──validator/emitter──▶ SQL plan ──executor──▶ PGlite (run schema)
                       src/lib/dsl/*                          src/lib/db/*
```

- Each numbered step compiles to `CREATE TABLE run.sN… AS SELECT …`. A match produces three tables:
  `matched`, `residual_left`, `residual_right`.
- `ff(transaction_match)` with **pure equality** conditions compiles to a single SQL statement
  (rank pairing — provably equivalent to the catalogue's greedy traversal). With **tolerances or
  date windows**, the compiler emits an ordered candidates query and a small runtime driver performs
  the greedy consumption before the rest of the SQL joins the chosen pairs.
- Seeded tables use fixed `SKT_ID`s, so every run is byte-identical — including tie-breaks that fall
  through to `the one with the lowest row identifier`.

## Implemented subset

`take`, `ff(filter)`, `ff(uniqueness_check)`, `ff(transaction_match)` (one-to-one, both sides used
once), `ff(compute)`, `ff(fetch)`, `ff(tag)`, `ff(classify)` — plus cascades
(`With the residual of … from step N`). The other catalogue operations parse to an explicit
"not implemented here" message, never an approximation.

## Verify the compiler headlessly

```bash
npx tsx scripts/test-compiler.ts
```

Seeds PGlite in Node, compiles all bundled examples, runs them and prints per-port row counts.

## Stack

React 19 · Vite · Tailwind 4 + shadcn/ui · TanStack Query · react-router · PGlite · react-markdown
