export const DOCS_MARKDOWN = `
# The Simetrik Language

A readable-but-executable document format for financial reconciliations, based on
**Simetrik Language v0.2**. It is built on one unusual premise: **no human ever
types it** — an agent writes the document from a conversation, and a finance
person *reads* it, argues with it and approves it. What the person reads is
exactly what the engine executes: no model at run time, no hidden configuration.

This playground implements a working subset of the language as a **compiler to
SQL**, executed against a real Postgres running in your browser (PGlite).
Each numbered step compiles to one or more \`CREATE TABLE\` statements in a
\`run\` schema you can inspect afterwards in the **Database** tab.

---

## Anchors

Anchors tell the reader what kind of thing every word is. They cost the reader
nothing and remove every "is that a table or a column?" question.

| Anchor | Is | Example |
|---|---|---|
| \`@name vN\` | a base and its pinned definition version | \`@clean_transactions v4\` |
| \`#name\` | a column | \`#amount\` |
| \`{ }\` | a set of columns | \`{#date, #amount}\` |
| \`ff(name)\` | an operation from the closed catalogue | \`ff(transaction_match)\` |
| \`"text"\` | a literal value or a label | \`"Confirmed"\` |
| \`<n>\` | a number — dot decimal, no thousands separators | \`1.20\` |
| \`row identifier\` | the engine-owned \`SKT_ID\` UUID, the total order key | \`the lowest row identifier\` |
| \`arrival time\` | engine-owned \`SKT_CREATED_AT\` | \`the earliest arrival time\` |
| \`last update time\` | engine-owned \`SKT_UPDATED_AT\` | \`the latest last update time\` |
| \`outcome\` | engine-owned match/classification result | \`where outcome is "Crossed"\` |

Nothing is reserved inside \`#\`: whatever follows a \`#\` names a column in the
customer's data, always.

---

## The document

\`\`\`
Language: en
Dataset: Sales matched to settlement
Version: 1
Catalogue: v1
Built from: @merchant_sales v1, @acquirer_settlement v1
Purpose: Verify that every confirmed sale appears settled by the acquirer.


Trigger

  1. Every time @acquirer_settlement is updated.


Rules

  1. From @merchant_sales take the columns {#reference, #amount, #date, #status}.
     Call it @sales_base.

  ...
\`\`\`

| Block | Meaning | Required |
|---|---|---|
| \`Language:\` | the surface this was authored in (\`en\`) | warning if missing |
| \`Dataset:\` | the name of what this builds | yes |
| \`Version:\` | integer, monotonic | — |
| \`Catalogue:\` | which catalogue version the \`ff()\` mean | warning if missing |
| \`Built from:\` | the bases and definition versions the document reads | yes |
| \`Purpose:\` | what it is for, in the user's own words (non-normative) | — |
| \`Trigger\` | one or more trigger sentences | parsed, **not executed** here |
| \`Rules\` | the numbered arrangement | yes |

> **Playground note.** Triggers are part of the language but are not executed in
> the playground — you press **Run** instead. Version pins are checked as
> warnings, not errors, because the playground database has a single version of
> every base.

---

## Arrangement — how steps relate

The first words of each step *are* the arrangement. An auditor reads the first
four words of every line and knows the shape of the process.

| Opening phrase | Arrangement | Meaning |
|---|---|---|
| \`From @x take …\` / \`On @x apply …\` / \`Apply ff(…) between @a and @b …\` | independent | order does not matter |
| \`With the result of step N …\` | dependency | consumes that step's result port |
| \`With the residual of ff(transaction_match) from step N …\` | cascade | runs on what the match left unpaired — order **is** meaning |

A match produces **typed ports**: \`matched\`, \`left residual\`, \`right residual\`.
The residual bundle never flattens the two schemas — the left residual keeps the
left base's columns and the right keeps the right's.

---

## The operations

The catalogue has twelve operations. The playground implements seven; the other
five parse to a clear "not implemented here" message.

### 1 · ff(transaction_match) — match

One attempt to pair rows of one base against rows of another.

\`\`\`
4. Apply ff(transaction_match) between @confirmed_sales and @credit_base
   where all of:
     a. @confirmed_sales.#reference equals @credit_base.#reference
     b. @confirmed_sales.#amount equals @credit_base.#amount, tolerance 0.50
   cardinality: one to one
   each row of @confirmed_sales is used once
   each row of @credit_base is used once
   tie-break:
     a. the one with the earliest #date
     b. the one with the lowest row identifier
   Matched rows are tagged "Matched".
\`\`\`

Everything you see is **required**: the conditions, the cardinality, one
consumption line per side, a tie-break whose last line is
\`the one with the lowest row identifier\` (so it can never end in a tie), and
the outcome label.

**How it compiles.** Rows of the first base are traversed by ascending row
identifier; each takes its best available counterparty by the tie-break;
consumed rows become unavailable.

- When every condition is a plain cross-side equality, this greedy process is
  provably equivalent to **rank pairing** and compiles to a single SQL
  statement: \`ROW_NUMBER()\` per side inside the equality partition, joined on
  equal ranks.
- When a condition carries a \`tolerance\` or a date window, candidate sets
  overlap between rows and consumption genuinely matters. The compiler then
  emits an ordered *candidates query*, and the runtime driver performs the
  greedy assignment before the rest of the SQL joins the chosen pairs.

*Playground limits: \`cardinality: one to one\` only; both sides must be
\`is used once\`.*

**Conditions** (the closed set implemented here):

| Written as | Compiles to |
|---|---|
| \`@a.#x equals @b.#y\` | \`x = y\` |
| \`@a.#x equals @b.#y, tolerance 10\` | \`ABS(x − y) <= 10\` |
| \`@a.#x equals @b.#y, tolerance 2 days\` | \`ABS(x::date − y::date) <= 2\` |
| \`@b.#y is between @a.#x and 3 days later\` | \`y BETWEEN x AND x + 3\` |
| \`@a.#x differs from @b.#y\` | false if either side is empty |
| \`@a.#x is "literal"\` · \`is one of: "a", "b"\` | literal / membership |
| \`@a.#x has a value\` · \`is empty\` | presence — the *only* way to test empties |
| \`@a.#x is greater than @b.#y\` (or equal to, less…) | ordering |
| \`@a.#x contains / starts with / ends with …\` | substring / prefix / suffix |
| \`@a.#date is today\` | equals the run date |
| \`outcome is "Crossed"\` | the engine-owned outcome |

All comparisons are **false when an operand is empty** — a missing amount is
never a financial difference; it is a missing amount.

### 2 · ff(uniqueness_check) — dedupe

Marks which copy of a repeated row is the one that counts. It **marks, never
removes** — removing is a filter, and separating them lets the reader see both.

\`\`\`
3. On @sales_base apply ff(uniqueness_check)
   over the columns {#date, #identifier},
   keep the first ordered by arrival time,
   if tied, the one with the lowest row identifier.
   The column is #is_first, type: yes/no.
\`\`\`

Compiles to \`ROW_NUMBER() OVER (PARTITION BY … ORDER BY … NULLS LAST, skt_id) = 1\`.

### 3 · ff(fetch) — lookup

Brings one column from another base. Both failure branches are **mandatory**:

\`\`\`
7. With the result of step 6 apply ff(fetch) from @cost_matrix
   the column #fee,
   when #merchant equals @cost_matrix.#merchant_id,
   if not found, it is left empty,
   if more than one is found, it is left empty and the row is tagged "Ambiguous cost".
\`\`\`

Compiles to a \`LEFT JOIN\` against a pre-aggregated lookup with a \`COUNT(*)\`
guard — found-once takes the value, not-found and found-many take \`NULL\`, and
found-many overwrites the outcome with the declared tag.

### 4 · ff(compute) — derive

\`\`\`
6. With the result of step 5 apply ff(compute):
   multiply #value by 1.20.
   The column is #computed_fee, type: number, decimals: 2, currency: same as #value.
\`\`\`

A produced number **must** declare its decimals — no silent defaults on
financial quantities. Arithmetic is exact \`numeric\`, never floating point.
Supported expressions: \`multiply #x by <n>\`, \`divide #x by <n>\`,
\`#x plus #y\`, \`#x minus #y\`.

### 5 · ff(filter)

\`\`\`
2. On @sales_base apply ff(filter):
   where #status is "Confirmed".
   Call it @confirmed_sales.
\`\`\`

Compiles to \`WHERE\`. An empty value satisfies no comparison, so filters drop it
unless you ask with \`is empty\`.

### 6 · ff(tag)

\`\`\`
8. With the result of step 7 apply ff(tag):
   if #computed_fee differs from #fee, then "Difference"; otherwise "OK".
   The column is #fee_status, type: text.
\`\`\`

Compiles to \`CASE WHEN … THEN … ELSE … END\`.

### 7 · ff(classify) — name the residual

Every terminal match residual must be classified; the last line must always
apply.

\`\`\`
9. With the residual of ff(transaction_match) from step 5 apply ff(classify):
     a. if @unique_sales.#date is today → "In transit"
     b. in any other case → "Unmatched".
\`\`\`

It runs once per residual side. A condition qualified with the *other* side's
base can never hold on this side and compiles to \`FALSE\`.

### Not implemented in the playground

\`ff(bring)\`, \`ff(group)\`, \`ff(join)\`, \`ff(running_balance)\`,
\`ff(opening_balance)\` — plus grouped cardinalities (\`one to many\`,
\`many to one\`, \`many to many\`) and reusable consumption. They parse to an
explicit message rather than an approximation, because **the agent may not
invent an operation** — and neither may the compiler.

---

## What the validator rejects

The playground validator enforces the spec's core guarantees:

- a \`ff(transaction_match)\` with no \`tie-break\` — *this rule can find several counterparties and does not say which to choose*;
- a tie-break not ending in \`the one with the lowest row identifier\` — *it can still end in a tie*;
- a \`ff(classify)\` with no catch-all — *the last line must always apply*;
- a \`ff(fetch)\` missing the not-found / found-many branches;
- a \`#column\` used before any step produces it, with the list of what *is* available;
- an ambiguous \`#column\` that exists on both sides of a match — qualify it;
- a \`@base\` that is neither in \`Built from:\` nor produced by a step;
- a produced number without \`decimals:\`;
- two steps with the same number; a step referencing a later step;
- any phrase outside the grammar — with the honest answer: *I cannot do that. What I can do is…*

A terminal match residual with no \`ff(classify)\` is a **warning** here (the
spec makes it a publication error) so you can still explore mid-draft.

---

## System columns and determinism

Every seeded table carries the three engine-owned fields:

| Field | Reader phrase | Role |
|---|---|---|
| \`skt_id\` | \`row identifier\` | immutable UUID identity and **total order key** |
| \`skt_created_at\` | \`arrival time\` | when the row arrived |
| \`skt_updated_at\` | \`last update time\` | last stored change |

The seed uses fixed UUIDs, so every run of the same document over the same data
produces byte-identical results — including tie-breaks that fall through to
\`the lowest row identifier\`. That property — *two engines, same inputs, same
reconciliation* — is the entire reason the language exists.

---

## The playground database

The **Database** tab lists the seeded source bases (schema \`public\`) and the
tables the last run created (schema \`run\`). You can also run raw SQL against
either, import a CSV as a new source base, and reset the database back to the
seed data. The database persists in your browser (IndexedDB), so imported
tables and run outputs survive page reloads.

| Base | Used by |
|---|---|
| \`merchant_sales\`, \`acquirer_settlement\` | example 01 — exact one-to-one match |
| \`sales_ledger\`, \`bank_credits\` | example 03 — cascade of matches |
| \`clean_transactions\`, \`third_party_uni\`, \`cost_matrix\` | example 08 — fee validation |
`
