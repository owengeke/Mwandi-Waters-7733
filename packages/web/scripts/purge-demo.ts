/**
 * Remove the seeded demo clients and demo logins from the hosted database
 * before go-live.
 *
 * The demo database was imported from the local seed, so it contains four demo
 * water accounts (ACC-0001..ACC-0004) with their invoices, payments, meter
 * readings and simulated M-Pesa rows, plus the demo operator logins
 * (super@ / admin@ / staff@mwandiwaters.co.ke) and the demo client login
 * (wanjiru@example.co.ke). None of that belongs in production.
 *
 * This script DELETES only the rows it can name. Anything not matching the
 * lists below is left untouched, so loading real client data first is safe.
 *
 * Behaviour:
 *   - Without CONFIRM_PURGE_DEMO=yes it prints the exact plan and exits (dry run).
 *   - With CONFIRM_PURGE_DEMO=yes it deletes in FK-safe order, then re-checks
 *     that no target account or login remains and that foreign_key_check is clean.
 *
 * SAFETY REQUIREMENTS:
 *   - A hosted URL (HOSTED_DATABASE_URL or DATABASE_URL); file: only with
 *     ALLOW_LOCAL_FILE=true for a dry run against a copy
 *   - CONFIRM_PURGE_DEMO=yes to actually delete (omit it for a dry run)
 *
 * Usage (plan only):
 *   cd packages\web
 *   bun run db:purge-demo
 *
 * Usage (execute, hosted):
 *   $env:CONFIRM_PURGE_DEMO = "yes"
 *   bun run db:purge-demo
 *
 * Overrides:
 *   PURGE_ACCOUNTS=ACC-0001,ACC-0002  (default: ACC-0001..ACC-0004)
 *   PURGE_EMAILS=a@x,b@y              (default: demo operator + client logins)
 */

import { createClient } from "@libsql/client";

const url = (process.env.HOSTED_DATABASE_URL || process.env.DATABASE_URL || "").trim();
const authToken = (process.env.HOSTED_DATABASE_AUTH_TOKEN || process.env.DATABASE_AUTH_TOKEN || "").trim();
const confirm = process.env.CONFIRM_PURGE_DEMO?.trim() === "yes";
const allowLocalFile = process.env.ALLOW_LOCAL_FILE?.trim() === "true";

const DEFAULT_ACCOUNTS = ["ACC-0001", "ACC-0002", "ACC-0003", "ACC-0004"];
const DEFAULT_EMAILS = [
  "super@mwandiwaters.co.ke",
  "admin@mwandiwaters.co.ke",
  "staff@mwandiwaters.co.ke",
  "wanjiru@example.co.ke",
  "acc-0001@clients.mwandiwaters.co.ke",
];

const csv = (v: string | undefined, fallback: string[]) =>
  v && v.trim()
    ? v.split(",").map((s) => s.trim()).filter(Boolean)
    : fallback;

const accountList = csv(process.env.PURGE_ACCOUNTS, DEFAULT_ACCOUNTS);
const emailList = csv(process.env.PURGE_EMAILS, DEFAULT_EMAILS).map((e) => e.toLowerCase());

function fail(message: string): never {
  console.error(`ABORT: ${message}`);
  process.exit(1);
}

if (!url) {
  fail("set HOSTED_DATABASE_URL (or DATABASE_URL). Run with: bun run db:purge-demo");
}
if (url.startsWith("file:")) {
  if (!allowLocalFile) fail("file: URLs require ALLOW_LOCAL_FILE=true (dry runs only).");
  console.warn("WARNING: using a local file: database. This is NOT production.\n");
} else if (!authToken) {
  fail("set HOSTED_DATABASE_AUTH_TOKEN (or DATABASE_AUTH_TOKEN) for a libsql:// URL.");
}

const hostDisplay = url.replace(/\/\/[^/]+/, "//***");
console.log(`=== Purging demo data on ${hostDisplay} ===\n`);

const client = createClient({ url, authToken });

async function rows(sql: string, args: (string | number)[] = []) {
  const result = await client.execute({ sql, args });
  return result.rows as Record<string, unknown>[];
}
async function run(sql: string, args: (string | number)[] = []) {
  return client.execute({ sql, args });
}
async function scalar(sql: string, args: (string | number)[] = []): Promise<number> {
  const r = await client.execute({ sql, args });
  return Number(Object.values((r.rows[0] ?? {}) as Record<string, unknown>)[0] ?? 0);
}
const placeholders = (n: number) => Array.from({ length: n }, () => "?").join(", ");

// ---- 1. resolve exactly what will be removed -------------------------------
const targetClients = (await rows(
  `SELECT id, account_number, full_name FROM clients WHERE account_number IN (${placeholders(accountList.length)}) ORDER BY id`,
  accountList,
)) as { id: number; account_number: string; full_name: string }[];

const clientIds = targetClients.map((c) => Number(c.id));

// Logins to remove: the named demo emails, plus any login attached to a demo
// client (belt and braces if an email was changed).
const namedUsers = (await rows(
  `SELECT id, email, role FROM user WHERE lower(email) IN (${placeholders(emailList.length)})`,
  emailList,
)) as { id: string; email: string; role: string }[];

const linkedUsers = clientIds.length
  ? ((await rows(
      `SELECT id, email, role FROM user WHERE client_id IN (${placeholders(clientIds.length)})`,
      clientIds,
    )) as { id: string; email: string; role: string }[])
  : [];

const userMap = new Map<string, { id: string; email: string; role: string }>();
for (const u of [...namedUsers, ...linkedUsers]) userMap.set(u.id, u);
const users = [...userMap.values()];
const userIds = users.map((u) => u.id);

// ---- 2. print the plan ------------------------------------------------------
console.log("Demo clients to remove:");
if (targetClients.length === 0) console.log("  (none)");
for (const c of targetClients) console.log(`  - ${c.account_number}  ${c.full_name}  (id ${c.id})`);

console.log("\nDemo logins to remove:");
if (users.length === 0) console.log("  (none)");
for (const u of users) console.log(`  - ${u.role.padEnd(11)} ${u.email}`);

const inClause = (n: number) => (n ? ` IN (${placeholders(n)})` : " IN (NULL)");
const counts = {
  mpesa_transactions: clientIds.length
    ? await scalar(`SELECT COUNT(*) FROM mpesa_transactions WHERE client_id${inClause(clientIds.length)}`, clientIds)
    : 0,
  payments: clientIds.length
    ? await scalar(`SELECT COUNT(*) FROM payments WHERE client_id${inClause(clientIds.length)}`, clientIds)
    : 0,
  meter_readings: clientIds.length
    ? await scalar(`SELECT COUNT(*) FROM meter_readings WHERE client_id${inClause(clientIds.length)}`, clientIds)
    : 0,
  invoices: clientIds.length
    ? await scalar(`SELECT COUNT(*) FROM invoices WHERE client_id${inClause(clientIds.length)}`, clientIds)
    : 0,
  onboarding_tokens: clientIds.length
    ? await scalar(`SELECT COUNT(*) FROM onboarding_tokens WHERE client_id${inClause(clientIds.length)}`, clientIds)
    : 0,
  sessions: userIds.length
    ? await scalar(`SELECT COUNT(*) FROM session WHERE user_id${inClause(userIds.length)}`, userIds)
    : 0,
  accounts: userIds.length
    ? await scalar(`SELECT COUNT(*) FROM account WHERE user_id${inClause(userIds.length)}`, userIds)
    : 0,
};
console.log("\nRows that will be deleted:");
console.log(`  clients:            ${clientIds.length}`);
console.log(`  invoices:           ${counts.invoices}`);
console.log(`  payments:           ${counts.payments}`);
console.log(`  meter_readings:     ${counts.meter_readings}`);
console.log(`  mpesa_transactions: ${counts.mpesa_transactions}`);
console.log(`  onboarding_tokens:  ${counts.onboarding_tokens}`);
console.log(`  user logins:        ${userIds.length}`);
console.log(`  accounts:           ${counts.accounts}`);
console.log(`  sessions:           ${counts.sessions}`);

if (!confirm) {
  console.log("\nDRY RUN — nothing deleted. Re-run with CONFIRM_PURGE_DEMO=yes to execute.");
  client.close();
  process.exit(0);
}

// ---- 3. delete in FK-safe order --------------------------------------------
console.log("\n=== Deleting ===");

async function del(label: string, sql: string, args: (string | number)[]) {
  if (args.length === 0) {
    console.log(`  - ${label}: nothing to do`);
    return 0;
  }
  const res = await run(sql, args);
  console.log(`  - ${label}: ${res.rowsAffected ?? 0} rows`);
  return res.rowsAffected ?? 0;
}

// Children of clients first (FKs: invoices/payments restrict, others cascade).
await del("mpesa_transactions", `DELETE FROM mpesa_transactions WHERE client_id IN (${placeholders(clientIds.length)})`, clientIds);
await del("payments", `DELETE FROM payments WHERE client_id IN (${placeholders(clientIds.length)})`, clientIds);
await del("meter_readings", `DELETE FROM meter_readings WHERE client_id IN (${placeholders(clientIds.length)})`, clientIds);
await del("invoices", `DELETE FROM invoices WHERE client_id IN (${placeholders(clientIds.length)})`, clientIds);
await del(
  "audit_log (client events)",
  `DELETE FROM audit_log WHERE entity_type = 'client' AND entity_id IN (${placeholders(clientIds.length)})`,
  clientIds,
);
// Unlink (do not delete) installation requests that produced these clients.
await del(
  "installation_requests unlinked",
  `UPDATE installation_requests SET client_id = NULL WHERE client_id IN (${placeholders(clientIds.length)})`,
  clientIds,
);
await del("clients", `DELETE FROM clients WHERE id IN (${placeholders(clientIds.length)})`, clientIds);

// Logins last.
await del("sessions", `DELETE FROM session WHERE user_id IN (${placeholders(userIds.length)})`, userIds);
await del("accounts", `DELETE FROM account WHERE user_id IN (${placeholders(userIds.length)})`, userIds);
await del("user logins", `DELETE FROM user WHERE id IN (${placeholders(userIds.length)})`, userIds);

// ---- 4. verify --------------------------------------------------------------
console.log("\n=== Verifying ===");
const leftoversClients = clientIds.length
  ? await scalar(`SELECT COUNT(*) FROM clients WHERE id IN (${placeholders(clientIds.length)})`, clientIds)
  : 0;
const leftoversUsers = userIds.length
  ? await scalar(`SELECT COUNT(*) FROM user WHERE id IN (${placeholders(userIds.length)})`, userIds)
  : 0;
const orphans = userIds.length
  ? await scalar(
      `SELECT COUNT(*) FROM account WHERE user_id IN (${placeholders(userIds.length)})`,
      userIds,
    )
  : 0;
const fk = await rows("PRAGMA foreign_key_check");

console.log(`  demo clients remaining: ${leftoversClients}`);
console.log(`  demo logins remaining:  ${leftoversUsers}`);
console.log(`  orphan accounts:        ${orphans}`);
console.log(`  FK violations:          ${fk.length}`);

client.close();

if (leftoversClients > 0 || leftoversUsers > 0 || orphans > 0 || fk.length > 0) {
  console.error("\nRESULT: FAIL — demo rows remain or the database is inconsistent.");
  process.exit(1);
}
console.log("\nRESULT: PASS — demo clients and demo logins removed.");
