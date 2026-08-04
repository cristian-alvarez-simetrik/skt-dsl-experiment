// ── Seed: the source bases available in the playground database ─────────────
// Fixed SKT_IDs so runs are reproducible: tie-breaks that fall back to
// "the lowest row identifier" always resolve the same way.

const u = (n: number) => `'00000000-0000-4000-8000-${String(n).padStart(12, "0")}'::uuid`
const ts = (s: string) => `'${s}'::timestamptz`

export const SEED_SQL = `
-- Example 01 · exact one-to-one match ---------------------------------------
CREATE TABLE merchant_sales (
  skt_id uuid PRIMARY KEY,
  skt_created_at timestamptz NOT NULL,
  skt_updated_at timestamptz NOT NULL,
  reference text,
  amount numeric(18,2),
  date date,
  status text
);
INSERT INTO merchant_sales VALUES
  (${u(101)}, ${ts("2026-08-01T10:03:00Z")}, ${ts("2026-08-01T10:03:00Z")}, 'PAY-1024', 150000.00, '2026-08-01', 'Confirmed'),
  (${u(102)}, ${ts("2026-08-01T10:04:00Z")}, ${ts("2026-08-01T10:04:00Z")}, 'PAY-1025',  90000.00, '2026-08-01', 'Confirmed'),
  (${u(103)}, ${ts("2026-08-02T09:00:00Z")}, ${ts("2026-08-02T09:00:00Z")}, 'PAY-1026',  55000.50, '2026-08-02', 'Confirmed'),
  (${u(104)}, ${ts("2026-08-02T09:01:00Z")}, ${ts("2026-08-02T09:01:00Z")}, 'PAY-1099',  12000.00, '2026-08-02', 'Cancelled'),
  (${u(105)}, ${ts("2026-08-02T09:02:00Z")}, ${ts("2026-08-02T09:02:00Z")}, 'PAY-2001',  20000.00, '2026-08-02', 'Confirmed'),
  (${u(106)}, ${ts("2026-08-02T09:03:00Z")}, ${ts("2026-08-02T09:03:00Z")}, 'PAY-2001',  20000.00, '2026-08-02', 'Confirmed'),
  (${u(107)}, ${ts("2026-08-03T09:00:00Z")}, ${ts("2026-08-03T09:00:00Z")}, NULL,         5000.00, '2026-08-03', 'Confirmed');

CREATE TABLE acquirer_settlement (
  skt_id uuid PRIMARY KEY,
  skt_created_at timestamptz NOT NULL,
  skt_updated_at timestamptz NOT NULL,
  reference text,
  amount numeric(18,2),
  date date
);
INSERT INTO acquirer_settlement VALUES
  (${u(201)}, ${ts("2026-08-02T06:11:00Z")}, ${ts("2026-08-02T06:11:00Z")}, 'PAY-1024', 150000.00, '2026-08-02'),
  (${u(202)}, ${ts("2026-08-03T06:11:00Z")}, ${ts("2026-08-03T06:11:00Z")}, 'PAY-1026',  55000.50, '2026-08-03'),
  (${u(203)}, ${ts("2026-08-03T06:12:00Z")}, ${ts("2026-08-03T06:12:00Z")}, 'PAY-2000',  44000.00, '2026-08-03'),
  (${u(204)}, ${ts("2026-08-03T06:13:00Z")}, ${ts("2026-08-03T06:13:00Z")}, 'PAY-2001',  20000.00, '2026-08-03'),
  (${u(205)}, ${ts("2026-08-02T06:14:00Z")}, ${ts("2026-08-02T06:14:00Z")}, 'PAY-2001',  20000.00, '2026-08-02');

-- Example 03 · cascade of matches --------------------------------------------
CREATE TABLE sales_ledger (
  skt_id uuid PRIMARY KEY,
  skt_created_at timestamptz NOT NULL,
  skt_updated_at timestamptz NOT NULL,
  identifier text,
  authorisation text,
  amount numeric(18,2),
  date date
);
INSERT INTO sales_ledger VALUES
  (${u(301)}, ${ts("2026-08-01T08:00:00Z")}, ${ts("2026-08-01T08:00:00Z")}, 'ID-100', 'AUTH-9',  500.00, '2026-08-01'),
  (${u(302)}, ${ts("2026-08-01T08:01:00Z")}, ${ts("2026-08-01T08:01:00Z")}, 'ID-200', 'AUTH-22', 250.00, '2026-08-01'),
  (${u(303)}, ${ts("2026-08-01T08:02:00Z")}, ${ts("2026-08-01T08:02:00Z")}, 'ID-300', 'AUTH-33', 700.00, '2026-08-02');

CREATE TABLE bank_credits (
  skt_id uuid PRIMARY KEY,
  skt_created_at timestamptz NOT NULL,
  skt_updated_at timestamptz NOT NULL,
  reference text,
  auth text,
  value numeric(18,2),
  date date
);
INSERT INTO bank_credits VALUES
  (${u(401)}, ${ts("2026-08-02T07:00:00Z")}, ${ts("2026-08-02T07:00:00Z")}, 'ID-100', 'AUTH-X',  500.00, '2026-08-02'),
  (${u(402)}, ${ts("2026-08-02T07:01:00Z")}, ${ts("2026-08-02T07:01:00Z")}, 'ID-999', 'AUTH-22', 250.30, '2026-08-02'),
  (${u(403)}, ${ts("2026-08-02T07:02:00Z")}, ${ts("2026-08-02T07:02:00Z")}, 'ID-777', 'AUTH-77', 100.00, '2026-08-02');

-- Example 08 · fee validation -------------------------------------------------
CREATE TABLE clean_transactions (
  skt_id uuid PRIMARY KEY,
  skt_created_at timestamptz NOT NULL,
  skt_updated_at timestamptz NOT NULL,
  date date,
  month text,
  amount numeric(18,2),
  identifier text,
  merchant text
);
INSERT INTO clean_transactions VALUES
  (${u(501)}, ${ts("2026-08-01T10:00:00Z")}, ${ts("2026-08-01T10:00:00Z")}, '2026-08-01', '2026-08', 150000.00, 'ID-1', 'M1'),
  (${u(502)}, ${ts("2026-08-01T10:05:00Z")}, ${ts("2026-08-01T10:05:00Z")}, '2026-08-01', '2026-08', 150000.00, 'ID-1', 'M1'), -- duplicate: uniqueness drops it
  (${u(503)}, ${ts("2026-08-01T11:00:00Z")}, ${ts("2026-08-01T11:00:00Z")}, '2026-08-01', '2026-08',  90000.00, 'ID-2', 'M2'),
  (${u(504)}, ${ts("2026-08-02T09:00:00Z")}, ${ts("2026-08-02T09:00:00Z")}, '2026-08-02', '2026-08',  55000.00, 'ID-3', 'M3'),
  (${u(505)}, ${ts("2026-08-03T09:00:00Z")}, ${ts("2026-08-03T09:00:00Z")}, CURRENT_DATE, '2026-08',  70000.00, 'ID-4', 'M1'), -- today: classifies "In transit"
  (${u(506)}, ${ts("2026-08-03T09:30:00Z")}, ${ts("2026-08-03T09:30:00Z")}, '2026-08-03', '2026-08',  30000.00, 'ID-5', 'M2');

CREATE TABLE third_party_uni (
  skt_id uuid PRIMARY KEY,
  skt_created_at timestamptz NOT NULL,
  skt_updated_at timestamptz NOT NULL,
  date date,
  value numeric(18,2)
);
INSERT INTO third_party_uni VALUES
  (${u(601)}, ${ts("2026-08-02T06:00:00Z")}, ${ts("2026-08-02T06:00:00Z")}, '2026-08-01', 150006.00), -- within tolerance 10 of 150000
  (${u(602)}, ${ts("2026-08-02T06:01:00Z")}, ${ts("2026-08-02T06:01:00Z")}, '2026-08-01',  90003.00),
  (${u(603)}, ${ts("2026-08-03T06:00:00Z")}, ${ts("2026-08-03T06:00:00Z")}, '2026-08-02',  55000.00),
  (${u(604)}, ${ts("2026-08-05T06:00:00Z")}, ${ts("2026-08-05T06:00:00Z")}, '2026-08-05', 999999.00); -- no counterparty

CREATE TABLE cost_matrix (
  skt_id uuid PRIMARY KEY,
  skt_created_at timestamptz NOT NULL,
  skt_updated_at timestamptz NOT NULL,
  merchant_id text,
  fee numeric(18,2)
);
INSERT INTO cost_matrix VALUES
  (${u(701)}, ${ts("2026-07-01T00:00:00Z")}, ${ts("2026-07-01T00:00:00Z")}, 'M1', 180007.20),
  (${u(702)}, ${ts("2026-07-01T00:00:00Z")}, ${ts("2026-07-01T00:00:00Z")}, 'M2', 105000.00),
  (${u(703)}, ${ts("2026-07-01T00:00:00Z")}, ${ts("2026-07-01T00:00:00Z")}, 'M3',  66000.00),
  (${u(704)}, ${ts("2026-07-15T00:00:00Z")}, ${ts("2026-07-15T00:00:00Z")}, 'M3',  66600.00); -- duplicate merchant: fetch is ambiguous
`
