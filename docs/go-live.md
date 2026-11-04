# Go-live checklist — Mwandi Waters

One page, top to bottom. Each step says what to run and what "good" looks like.
Do not skip ahead; if a step fails, use **Rollback** at the bottom before retrying.

Prerequisites: Turso CLI (or dashboard) access, the repo on `main`, and the root
`.env` with `HOSTED_DATABASE_URL` / `HOSTED_DATABASE_AUTH_TOKEN`.

---

## 1. Back up Turso

```bash
# Full copy you can migrate and restore from
turso db copy mwandi-waters mwandi-waters-pre-0005
turso db show mwandi-waters-pre-0005 --url
turso db tokens create mwandi-waters-pre-0005
```

```powershell
# Or a read-only file snapshot (includes indexes)
cd packages\web
bun scripts/run-hosted.ts export-hosted-snapshot.ts SNAPSHOT_PATH=C:\temp\pre-0005.db
```

**Good:** the copy exists and you have its URL + token. Note the current row
counts (clients, user, invoices, payments, meter_readings, installation_requests)
so you can compare later.

## 2. Rehearse migration 0005 on the copy

```powershell
cd packages\web
$env:DATABASE_URL = "file:C:\temp\pre-0005.db"   # never libsql:// here
$env:ALLOW_LOCAL_FILE = "true"
$env:CONFIRM_HOSTED_MIGRATION = "yes"
bun run db:migrate-hosted-0005
```

To rehearse against the Turso copy instead, point `run-hosted.ts` at the copy's
URL/token.

**Good:** the script prints `RESULT: PASS`, the six row counts are unchanged,
`FK violations: 0`, `Orphan logins: 0`. (See `docs/hosted-migration.md` for the
per-table detail and the failure-recovery table.)

## 3. Run it on production

```powershell
cd packages\web
bun scripts/run-hosted.ts migrate-hosted-0005.ts CONFIRM_HOSTED_MIGRATION=yes
```

Run it in a **low-traffic window**: the `clients` table is dropped and renamed
inside its rebuild, so it is briefly unavailable.

**Good:** `RESULT: PASS` again, with the same counts as step 1.

### 3b. Rotate operator passwords and remove demo data (before the site is public)

> **Order note:** this step **does not depend on migration 0005** — it only touches
> the `user`, `account`, `session` and `clients`/`installation_requests` tables,
> all of which exist before 0005. You can (and should) run the rotation **before**
> step 3 if you prefer, or even before step 2 against the pre-0005 copy. It just
> needs `HOSTED_DATABASE_URL` / `HOSTED_DATABASE_AUTH_TOKEN` and
> `CONFIRM_ROTATE_CREDENTIALS=yes`.

```powershell
cd packages\web
# Add NEW_PASSWORD=<strong-password> to the root .env, then:
$env:CONFIRM_ROTATE_CREDENTIALS = "yes"
bun run db:rotate-credentials        # super_admin / admin / staff; clears their sessions
# Remove NEW_PASSWORD from .env.

bun run db:purge-demo                # dry run: prints exactly what will be removed
$env:CONFIRM_PURGE_DEMO = "yes"
bun run db:purge-demo                # removes the 4 demo clients + demo logins
```

**Good:** rotation prints `RESULT: PASS` (every new hash verifies); purge prints
`RESULT: PASS` with `demo clients remaining: 0`, `demo logins remaining: 0`,
`FK violations: 0`. The published demo password no longer works.

> Loading real client data first? Run `db:purge-demo` **before** the import —
> it only touches the named demo accounts and leaves everything else alone.

## 4. Push

```powershell
git status          # working tree clean
git push origin main
```

**Good:** `origin/main` advances; Vercel starts a deployment of `packages/web`.

## 5. Verify the live site

Run through all six on `https://mwandi-waters-7733-4n4j.vercel.app`:

1. **Home page** — `https://…/` loads, hero and tank render, no console errors.
2. **Admin sign-in** — sign in as an operator. `/admin` (or `/staff`) loads; a
   nested page such as `/admin/payments` **refreshes** without a 404.
3. **Client sign-in** — sign in as a client. `/dashboard` loads with the correct
   balance.
4. **One reading** — record a meter reading for a client; the stored value and
   derived units are correct and appear in history.
5. **One payment** — pay one invoice. In demo mode it settles immediately and the
   balance updates; with Daraja configured, the STK prompt arrives and the
   callback posts exactly one payment. Open the receipt PDF.
6. **Onboarding link** — create/trigger a "complete your details" link, open it,
   and finish the flow; the client and login are created.

Also check `https://…/api/health` returns `{"status":"ok"}`.

**Good:** all six pass. If any fails, use Rollback.

---

## Rollback

Order matters: roll back the database **and** the deployment together.

**Deploy-level (fastest, no data loss):** in Vercel, promote the previous
deployment (Deployments → previous → **Promote to Production**). Migration 0005
is additive and backward compatible, so the old code keeps working on the new
schema — this alone restores service.

**Database-level (only if 0005 corrupted data):**

1. Stop writes — promote a maintenance page or roll back the deployment.
2. Restore the production database from the step-1 copy:
   - `turso db create mwandi-waters-restored --from-db mwandi-waters-pre-0005`
     (or upload the file snapshot), then point `DATABASE_URL` at it and redeploy.
   - If you prefer to keep the same database name, `turso db shell` the bad one
     and re-import, or delete and recreate from the copy.
3. Re-verify: `/api/health` is green and the step-5 checks pass again.

**If migration 0005 failed *midway* on production:** do **not** re-run it. The
`clients` rebuild recovery table is in `docs/hosted-migration.md`:
- `__new_clients` exists but `clients` is gone → `ALTER TABLE __new_clients RENAME TO clients;` then re-create the four `clients` indexes.
- Any other unclear state → restore from the step-1 copy.

**If credentials/demo data is wrong:** re-run `bun run db:rotate-credentials`
(new password) and `bun run db:purge-demo`; both are idempotent.

**Never** run `bun run db:seed` against production — it refuses a non-`file:` URL,
and refuses `NODE_ENV=production`/`VERCEL`.
