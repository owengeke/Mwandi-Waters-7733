# Hosted Database Migration (0003) — Turso Steps

**Prerequisites:**
- Turso CLI installed (`curl -sSfL https://get.tur.so/install.sh | bash`)
- Authenticated: `turso auth login`
- Database URL: `libsql://mwandi-waters-owengeke.aws-eu-central-1.turso.io`
- Token with full permissions (create new token, delete any exposed token)

---

## Step 0 — Create a copy of the hosted DB first (safety)

```bash
# Create a replica for safety; you can test against this first
turso db copy mwandi-waters mwandi-waters-migration-test
# Get its URL and token
turso db show mwandi-waters-migration-test --url
turso db tokens create mwandi-waters-migration-test
```

---

## Step 1 — Record baseline counts

```bash
# Connect to the hosted DB (or the test copy)
turso db shell mwandi-waters "SELECT COUNT(*) AS invoices FROM invoices;"
turso db shell mwandi-waters "SELECT COUNT(*) AS payments FROM payments;"
turso db shell mwandi-waters "SELECT invoice_number, client_id, billing_period_start FROM invoices WHERE invoice_number = 'INV-00002';"
```

**Expected (baseline):**
- invoices: 24
- payments: 21
- INV-00002: client_id = 1, billing_period_start = '2026-09-01'

---

## Step 2 — Run duplicate check

```bash
turso db shell mwandi-waters < docs/check-duplicates.sql
```

**Expected:** 0 rows returned. If rows returned, resolve duplicates before proceeding.

---

## Step 3 — Create payments_link_backup

```bash
turso db shell mwandi-waters "CREATE TABLE payments_link_backup AS SELECT id, invoice_id FROM payments;"
```

Verify:
```bash
turso db shell mwandi-waters "SELECT COUNT(*) FROM payments_link_backup;"
```
Expected: 21

---

## Step 4 — Run 0003 statements ONE AT A TIME in a single shell session

**CRITICAL:** Each statement must be its own call to `turso db shell`. Do NOT combine with semicolons. Do NOT wrap in BEGIN...COMMIT. The PRAGMA foreign_keys=OFF only works per-statement outside a transaction.

```bash
# 1. Disable FK checks
turso db shell mwandi-waters "PRAGMA foreign_keys=OFF;"

# 2. Verify it's off
turso db shell mwandi-waters "PRAGMA foreign_keys;"
# Expected output: 0

# 3. Create new invoices table
turso db shell mwandi-waters "CREATE TABLE __new_invoices (id integer PRIMARY KEY AUTOINCREMENT NOT NULL, client_id integer NOT NULL, invoice_number text NOT NULL, billing_period_start text NOT NULL, billing_period_end text NOT NULL, consumption_units numeric NOT NULL, rate_per_unit_kes numeric, issued_by text, issued_at integer, amount_due_kes numeric GENERATED ALWAYS AS (CASE WHEN rate_per_unit_kes IS NULL THEN round(consumption_units * 150, 2) ELSE round(consumption_units * rate_per_unit_kes, 2) END) STORED, amount_paid_kes numeric DEFAULT 0 NOT NULL, due_date text NOT NULL, status text DEFAULT 'UNPAID' NOT NULL, created_at integer NOT NULL, updated_at integer NOT NULL, FOREIGN KEY (client_id) REFERENCES clients (id) ON UPDATE no action ON DELETE restrict, CONSTRAINT invoices_status_chk CHECK (status IN ('UNPAID', 'PARTIALLY_PAID', 'PAID', 'OVERDUE')), CONSTRAINT invoices_units_chk CHECK (consumption_units >= 0), CONSTRAINT invoices_rate_chk CHECK (rate_per_unit_kes IS NULL OR rate_per_unit_kes > 0), CONSTRAINT invoices_paid_chk CHECK (amount_paid_kes >= 0), CONSTRAINT invoices_period_chk CHECK (billing_period_end >= billing_period_start));"

# 4. Copy data (rate_per_unit_kes, issued_by, issued_at start as NULL)
turso db shell mwandi-waters "INSERT INTO __new_invoices (id, client_id, invoice_number, billing_period_start, billing_period_end, consumption_units, rate_per_unit_kes, issued_by, issued_at, amount_paid_kes, due_date, status, created_at, updated_at) SELECT id, client_id, invoice_number, billing_period_start, billing_period_end, consumption_units, NULL, NULL, NULL, amount_paid_kes, due_date, status, created_at, updated_at FROM invoices;"

# 5. Drop old table (THIS IS WHERE FK ON DELETE SET NULL WOULD FIRE INSIDE A TX)
turso db shell mwandi-waters "DROP TABLE invoices;"

# 6. Rename new table
turso db shell mwandi-waters "ALTER TABLE __new_invoices RENAME TO invoices;"

# 7. Re-enable FK checks
turso db shell mwandi-waters "PRAGMA foreign_keys=ON;"

# 8. Verify FK is back on
turso db shell mwandi-waters "PRAGMA foreign_keys;"
# Expected output: 1

# 9. Recreate indexes
turso db shell mwandi-waters "CREATE UNIQUE INDEX invoices_invoice_number_unique ON invoices (invoice_number);"
turso db shell mwandi-waters "CREATE INDEX invoices_client_idx ON invoices (client_id);"
turso db shell mwandi-waters "CREATE INDEX invoices_status_idx ON invoices (status);"
turso db shell mwandi-waters "CREATE INDEX invoices_due_date_idx ON invoices (due_date);"
turso db shell mwandi-waters "CREATE UNIQUE INDEX invoices_client_period_idx ON invoices (client_id, billing_period_start);"
```

---

## Step 5 — Verify counts, links, and amounts

```bash
# Counts
turso db shell mwandi-waters "SELECT COUNT(*) AS invoices FROM invoices;"
turso db shell mwandi-waters "SELECT COUNT(*) AS payments FROM payments;"

# FK integrity
turso db shell mwandi-waters "PRAGMA foreign_key_check;"

# Payment links preserved
turso db shell mwandi-waters "SELECT COUNT(*) AS mismatches FROM payments p JOIN payments_link_backup b ON b.id = p.id WHERE p.invoice_id IS NOT b.invoice_id;"
# Expected: 0

# Amounts correct
turso db shell mwandi-waters "SELECT COUNT(*) AS bad FROM invoices WHERE ABS(CAST(amount_due_kes AS REAL) - CAST(consumption_units AS REAL) * 150) > 0.005;"
# Expected: 0

# Wanjiru INV-00002 outstanding = 1560
turso db shell mwandi-waters "SELECT i.invoice_number, i.consumption_units, i.amount_due_kes, i.amount_paid_kes, (i.amount_due_kes - i.amount_paid_kes) AS outstanding, i.status FROM invoices i JOIN clients cl ON cl.id = i.client_id WHERE cl.account_number = 'ACC-0001' AND i.invoice_number = 'INV-00002';"
# Expected: 18.4 units, 2760 due, 1200 paid, 1560 outstanding, OVERDUE
```

---

## Step 6 — Backfill rate_per_unit_kes = 150 (only after verification)

```bash
# Verify all invoices have billed = units * 150 before backfill
turso db shell mwandi-waters "SELECT COUNT(*) FROM invoices WHERE ABS(CAST(amount_due_kes AS REAL) - CAST(consumption_units AS REAL) * 150) > 0.005;"
# Must be 0

# Backfill
turso db shell mwandi-waters "UPDATE invoices SET rate_per_unit_kes = 150 WHERE rate_per_unit_kes IS NULL;"

# Verify backfill
turso db shell mwandi-waters "SELECT COUNT(*) AS null_rates FROM invoices WHERE rate_per_unit_kes IS NULL;"
# Expected: 0
```

---

## Step 7 — Drop backup table (LAST step)

```bash
turso db shell mwandi-waters "DROP TABLE payments_link_backup;"
```

---

## Step 8 — Final verification

```bash
turso db shell mwandi-waters "SELECT COUNT(*) AS invoices FROM invoices;"
turso db shell mwandi-waters "SELECT COUNT(*) AS payments FROM payments;"
turso db shell mwandi-waters "PRAGMA foreign_key_check;"
turso db shell mwandi-waters "SELECT COUNT(*) FROM invoices WHERE rate_per_unit_kes IS NULL;"
turso db shell mwandi-waters "SELECT invoice_number, client_id, billing_period_start FROM invoices WHERE invoice_number = 'INV-00002';"
```

---

## ⚠️ What NOT to do

- **Never** run via `drizzle-kit migrate` or any `db:migrate` script
- **Never** wrap statements in `BEGIN...COMMIT`
- **Never** run multiple statements in one `turso db shell` call (use one call per statement)
- **Never** skip the `payments_link_backup` safety table
- **Never** backfill `rate_per_unit_kes` before verifying `amount_due_kes = units * 150` for all rows

---

## Emergency Repair (if links were nulled)

If Step 5 shows mismatches > 0:

```bash
turso db shell mwandi-waters "UPDATE payments SET invoice_id = (SELECT b.invoice_id FROM payments_link_backup b WHERE b.id = payments.id) WHERE invoice_id IS NULL;"
turso db shell mwandi-waters "SELECT COUNT(*) AS mismatches FROM payments p JOIN payments_link_backup b ON b.id = p.id WHERE p.invoice_id IS NOT b.invoice_id;"
# Must be 0 before dropping backup
```

---

## If It Fails Midway

**Do NOT re-run blindly.** The database will be in an intermediate state. Assess exactly which step failed:

| Failed at step | Database state | Recovery action |
|----------------|----------------|-----------------|
| Step 3 (PRAGMA) | Unchanged | Re-run from Step 3 |
| Step 4a (CREATE __new_invoices) | `__new_invoices` exists, `invoices` intact | `DROP TABLE __new_invoices;`, then re-run from Step 4a |
| Step 4b (INSERT) | `__new_invoices` has data, `invoices` intact | `DELETE FROM __new_invoices;`, re-run Step 4b |
| **Step 4c (DROP TABLE invoices)** | **`invoices` GONE, data in `__new_invoices`** | **Do NOT re-run DROP.** Run: `ALTER TABLE __new_invoices RENAME TO invoices;` then re-run from Step 4d |
| Step 4d (RENAME) | `__new_invoices` renamed to `invoices` (OK) | Continue from Step 4e |
| Step 4e (PRAGMA ON) | FK off | Run `PRAGMA foreign_keys=ON;` then continue |
| Step 4f+ (indexes) | Partial indexes | Re-run missing `CREATE INDEX` statements |
| Step 5+ (verification) | Migration complete | Run repair if needed, then continue |

**Critical: If DROP TABLE ran but RENAME did not**, you have no `invoices` table but all data is in `__new_invoices`. The fix is a single statement:
```bash
turso db shell mwandi-waters "ALTER TABLE __new_invoices RENAME TO invoices;"
```
Then continue with `PRAGMA foreign_keys=ON;` and the index creation steps.

**If you cannot determine the state:** Stop. Use the copy you made in Step 0:
```bash
# Delete the failed DB and re-copy from the original
turso db delete mwandi-waters-migration-failed
turso db copy mwandi-waters mwandi-waters-migration-test
```
Then start from Step 1 on the fresh copy.

**Never** run the migration script a second time on a database that already has `__new_invoices` or is missing `invoices` — it will abort with "table already exists" or corrupt data.

---

# Hosted Database Migration (0004) — Meter Readings

Migration 0004 replaces fixed billing cycles with physical meter readings. It is
**non-destructive**: it does not rebuild any table, so there is no
`__new_invoices`, no FK toggling and no backup table. Every statement runs as
its own `client.execute()` call so a failure points at exactly one line.

**What it does**

1. `CREATE TABLE meter_readings` (+ 4 indexes / checks).
2. `DROP INDEX invoices_client_period_idx` and recreate it **non-unique** — a
   client can now have more than one invoice in a day.
3. Backfill: one opening row per client with invoices (`reading_value = 0`,
   `units_consumed = 0`, dated the day before their first invoice), then one
   billed row per invoice carrying its `consumption_units` on a synthetic
   cumulative chain. Invoices are **never** modified.

**Status: applied to production `mwandi-waters-restored` on 2026-11-02 — PASS.**

## Recommended workflow

```bash
# Safety: read-only export of the hosted DB to a local file (includes indexes)
cd packages/web
bun scripts/run-hosted.ts export-hosted-snapshot.ts SNAPSHOT_PATH=C:\temp\pre-0004.db

# Rehearse against a copy of that snapshot (must not be a libsql:// URL)
bun scripts/run-hosted.ts migrate-hosted-0004.ts \
  DATABASE_URL=file:C:\temp\dry-run.db CONFIRM_HOSTED_MIGRATION=yes ALLOW_LOCAL_FILE=true

# Apply to production
bun scripts/run-hosted.ts migrate-hosted-0004.ts CONFIRM_HOSTED_MIGRATION=yes
```

`scripts/run-hosted.ts` is a local helper that loads `HOSTED_DATABASE_URL` /
`HOSTED_DATABASE_AUTH_TOKEN` from the root `.env` into `DATABASE_URL` /
`DATABASE_AUTH_TOKEN`. If you prefer the documented environment style:

```bash
DATABASE_URL=libsql://... DATABASE_AUTH_TOKEN=... CONFIRM_HOSTED_MIGRATION=yes \
  bun run db:migrate-hosted-0004
```

## Verification performed automatically

The script aborts unless all of these hold:

- `meter_readings` did not exist before the run (re-running is refused).
- Invoice and payment counts are unchanged.
- `meter_readings` billed rows == invoice count.
- Per-client reading units == sum of invoice `consumption_units`.
- Every client with invoices has exactly one opening row.
- The newest reading satisfies `previous + units = value`.
- `PRAGMA foreign_key_check` is empty.
- `invoices_client_period_idx` is non-unique afterwards.

## What could not be backfilled

- **Absolute meter numbers.** The real dial values were never stored, so the
  chain is synthesised with `opening = 0`. The first opening reading shown to a
  client is therefore 0, and their first historical invoice appears as "starting
  from 0".
- **Clients with no invoices** get no rows and must have an opening reading set
  manually on `/admin/usage`. The run reports them by account number.

## If it fails midway

There is no table rebuild, so recovery is limited to the failed statement:

| Failed at | State | Recovery |
|-----------|-------|----------|
| Index swap (`DROP`/`CREATE INDEX`) | `invoices` intact, period index possibly missing | Re-run the `CREATE INDEX invoices_client_period_idx ...` statement (non-unique) |
| Backfill `INSERT` | Tables and indexes complete | Re-run the two `INSERT OR IGNORE` statements; they are idempotent |
| `CREATE TABLE meter_readings` | Nothing changed | Re-run from the start |

Because the backfill uses `INSERT OR IGNORE` with a unique
`(client_id, reading_date, reading_value)` guard, re-running it is safe. If
`invoices_client_period_idx` is ever lost, recreate it with
`CREATE INDEX invoices_client_period_idx ON invoices (client_id, billing_period_start);`
(non-unique).

---

# Hosted Database Migration (0005) — Client Onboarding

Migration 0005 adds the client-onboarding schema. It is **additive and backward
compatible**: it only creates tables and adds nullable columns, so the old
(pre-onboarding) code keeps working against the migrated schema. You can migrate
first and deploy afterwards with no downtime beyond the few seconds the `clients`
table is dropped and renamed inside its rebuild — run it in a low-traffic window.

**Status: NOT yet applied to production. Apply it before deploying the onboarding code.**

**What it does**

1. `CREATE TABLE audit_log` (+ 3 indexes).
2. `CREATE TABLE onboarding_tokens` (+ a unique index and 2 indexes).
3. Rebuild `clients` with `email`, `property_type`, `occupant_type`, `estate`,
   `plot_or_house_no`, `landmark`, `landlord_phone`, `created_via`; the status
   CHECK is widened to allow `DRAFT`. Every id, account number, meter number and
   balance is copied unchanged, so invoices, payments, meter readings and client
   logins stay linked.
4. `ALTER TABLE installation_requests` to add `email`, `property_type`,
   `occupant_type`, `estate`, `plot_or_house_no`, `landmark`, `landlord_phone`,
   `whatsapp_consent_at`, `details_completed_at`, `password_hash`.

The Better Auth tables (`user`, `session`, `account`, `verification`) are **not**
touched, so every existing login keeps working.

## (i) Back up / copy the hosted database

Either clone the database in Turso, or export a read-only snapshot to a file:

```bash
# Option A — a full Turso copy you can migrate first
turso db copy mwandi-waters mwandi-waters-pre-0005
turso db show mwandi-waters-pre-0005 --url
turso db tokens create mwandi-waters-pre-0005
```

```powershell
# Option B — a read-only file snapshot (includes indexes)
cd packages\web
bun scripts/run-hosted.ts export-hosted-snapshot.ts SNAPSHOT_PATH=C:\temp\pre-0005.db
```

## (ii) Rehearse against the copy first

```powershell
# Against the file snapshot (must be a file: URL, never libsql://)
cd packages\web
$env:DATABASE_URL = "file:C:\temp\pre-0005.db"
$env:ALLOW_LOCAL_FILE = "true"
$env:CONFIRM_HOSTED_MIGRATION = "yes"
bun run db:migrate-hosted-0005
```

To rehearse against the Turso copy from Option A instead, run the helper with the
copy's URL/token (the helper loads them from `HOSTED_DATABASE_URL` /
`HOSTED_DATABASE_AUTH_TOKEN` in the root `.env`, or pass them explicitly).

**Expect `RESULT: PASS`.** The script prints the row counts before and after and
fails loudly if anything changed.

## (iii) Apply to production

```powershell
cd packages\web
bun scripts/run-hosted.ts migrate-hosted-0005.ts CONFIRM_HOSTED_MIGRATION=yes
```

Or with explicit environment variables:

```powershell
$env:DATABASE_URL = "libsql://mwandi-waters-...turso.io"
$env:DATABASE_AUTH_TOKEN = "<token>"
$env:CONFIRM_HOSTED_MIGRATION = "yes"
bun run db:migrate-hosted-0005
```

Then deploy the new code. Deploying first would fail, because the new code reads
`audit_log`, `onboarding_tokens` and the new columns.

## Verification performed automatically

The script aborts unless all of these hold (and refuses to run when
`DATABASE_URL` is unset, `CONFIRM_HOSTED_MIGRATION` is not `yes`, or 0005 looks
already applied):

- Row counts for `clients`, `user`, `invoices`, `payments`, `meter_readings` and
  `installation_requests` are **identical** before and after.
- Every `clients` row keeps its id, account number, meter number, phone, status
  and balance (a full fingerprint is compared).
- Every login (`user` id / role / `client_id`) is unchanged, and the credential
  row count is unchanged — i.e. existing logins keep working.
- No login points at a client id that no longer exists.
- `PRAGMA foreign_key_check` reports zero violations.
- `audit_log` and `onboarding_tokens` exist; `clients` has all expected columns,
  allows `DRAFT`, and has its four indexes; no `__new_clients` leftover.

## If it fails midway

Migration 0005 rebuilds `clients`, so the same guidance as 0003 applies:

| Failed at | State | Recovery |
|-----------|-------|----------|
| Before the rebuild (`CREATE`/`ALTER ADD`) | `clients` intact | Re-run from the start; the new tables/columns will already exist |
| `CREATE TABLE __new_clients` | `clients` intact, `__new_clients` exists | `DROP TABLE __new_clients;` then re-run |
| **`DROP TABLE clients`** | **`clients` gone, data in `__new_clients`** | **Do NOT re-run.** `ALTER TABLE __new_clients RENAME TO clients;` then re-create the four `clients` indexes |
| After the rebuild | Migration complete | Re-run the script; it aborts because 0005 is applied |

**If you cannot determine the state:** stop and restore from the copy you made in
step (i) before retrying.