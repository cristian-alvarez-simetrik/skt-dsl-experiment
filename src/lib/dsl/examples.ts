export interface Example {
  id: string
  title: string
  description: string
  source: string
}

export const EXAMPLES: Example[] = [
  {
    id: "exact-match",
    title: "01 · Exact one-to-one match",
    description:
      "Every confirmed sale must appear settled by the acquirer for the same amount. Compiles to pure SQL rank pairing.",
    source: `Language: en
Dataset: Sales matched to settlement
Version: 1
Catalogue: v1
Built from: @merchant_sales v1, @acquirer_settlement v1
Purpose: Verify that every confirmed sale appears settled by the acquirer
         for the same amount.


Trigger

  1. Every time @acquirer_settlement is updated.


Rules

  1. From @merchant_sales take the columns {#reference, #amount, #date, #status}.
     Call it @sales_base.

  2. On @sales_base apply ff(filter):
     where #status is "Confirmed".
     Call it @confirmed_sales.

  3. From @acquirer_settlement take the columns
     {#reference, #amount, #date}.
     Call it @credit_base.

  4. Apply ff(transaction_match) between @confirmed_sales and @credit_base
     where all of:
       a. @confirmed_sales.#reference equals @credit_base.#reference
       b. @confirmed_sales.#amount equals @credit_base.#amount
     cardinality: one to one
     each row of @confirmed_sales is used once
     each row of @credit_base is used once
     tie-break:
       a. the one with the earliest #date
       b. the one with the lowest row identifier
     Matched rows are tagged "Matched on reference and amount".

  5. With the residual of ff(transaction_match) from step 4 apply ff(classify):
       a. in any other case → "Unmatched".
`,
  },
  {
    id: "cascade",
    title: "03 · Cascade of matches",
    description:
      "Two match attempts, the second on what the first left unpaired — the DSL's version of sweep ordering. The second sweep has a tolerance, so the greedy driver decides consumption.",
    source: `Language: en
Dataset: Sales matched in two sweeps
Version: 1
Catalogue: v1
Built from: @sales_ledger v1, @bank_credits v1
Purpose: Match sales to bank credits first by identifier, then match what is
         left by authorisation code with an amount tolerance.


Trigger

  1. Every time @bank_credits is updated.


Rules

  1. From @sales_ledger take the columns
     {#identifier, #authorisation, #amount, #date}.
     Call it @sales_base.

  2. From @bank_credits take the columns {#reference, #auth, #value, #date}.
     Call it @credit_base.

  3. Apply ff(transaction_match) between @sales_base and @credit_base
     where all of:
       a. @sales_base.#identifier equals @credit_base.#reference
     cardinality: one to one
     each row of @sales_base is used once
     each row of @credit_base is used once
     tie-break:
       a. the one with the earliest #date
       b. the one with the lowest row identifier
     Matched rows are tagged "Matched on identifier".

  4. With the residual of ff(transaction_match) from step 3
     apply ff(transaction_match) between @sales_base and @credit_base
     where all of:
       a. @sales_base.#authorisation equals @credit_base.#auth
       b. @sales_base.#amount equals @credit_base.#value, tolerance 0.50
     cardinality: one to one
     each row of @sales_base is used once
     each row of @credit_base is used once
     tie-break:
       a. the one with the earliest #date
       b. the one with the lowest row identifier
     Matched rows are tagged "Matched on authorisation".

  5. With the residual of ff(transaction_match) from step 4 apply ff(classify):
       a. in any other case → "Unmatched".
`,
  },
  {
    id: "fee-validation",
    title: "08 · Fee validation",
    description:
      "The spec's flagship example: dedupe, filter, match with tolerance, compute a fee, fetch the agreed fee per merchant, tag differences, classify the residual.",
    source: `Language: en
Dataset: Transaction Cross
Version: 1
Catalogue: v1
Built from: @clean_transactions v1, @third_party_uni v1, @cost_matrix v1
Purpose: Cross the clean transactions against the third party's report and
         verify that the fee charged is the one agreed per merchant.


Trigger

  1. Every time @clean_transactions is updated.


Rules

  1. From @clean_transactions take the columns
     {#date, #month, #amount, #identifier, #merchant}.
     Call it @sales_base.

  2. From @third_party_uni take the columns {#date, #value}.
     Call it @third_party_base.

  3. On @sales_base apply ff(uniqueness_check)
     over the columns {#date, #identifier},
     keep the first ordered by arrival time,
     if tied, the one with the lowest row identifier.
     The column is #is_first, type: yes/no.

  4. With the result of step 3 apply ff(filter):
     where #is_first is yes.
     Call it @unique_sales.

  5. Apply ff(transaction_match) between @unique_sales and @third_party_base
     where all of:
       a. @unique_sales.#date equals @third_party_base.#date
       b. @unique_sales.#amount equals @third_party_base.#value, tolerance 10
     cardinality: one to one
     each row of @unique_sales is used once
     each row of @third_party_base is used once
     tie-break:
       a. the one with the earliest #date
       b. the one with the lowest row identifier
     Matched rows are tagged "Crossed".

  6. With the result of step 5 apply ff(compute):
     multiply #value by 1.20.
     The column is #computed_fee, type: number, decimals: 2, currency: same as #value.

  7. With the result of step 6 apply ff(fetch) from @cost_matrix
     the column #fee,
     when #merchant equals @cost_matrix.#merchant_id,
     if not found, it is left empty,
     if more than one is found, it is left empty and the row is tagged "Ambiguous cost".

  8. With the result of step 7 apply ff(tag):
     if #computed_fee differs from #fee, then "Difference"; otherwise "OK".
     The column is #fee_status, type: text.

  9. With the residual of ff(transaction_match) from step 5 apply ff(classify):
       a. if @unique_sales.#date is today → "In transit"
       b. in any other case → "Unmatched".
`,
  },
]
