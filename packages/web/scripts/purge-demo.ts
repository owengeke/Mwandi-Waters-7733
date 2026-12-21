/**
 * Remove the seeded demo clients and demo logins from the hosted database
 * before go-live.
 *
 * WHAT COUNTS AS "DEMO" — and why a real customer can never match
 * ---------------------------------------------------------------
 * This script does NOT treat "account number starts with ACC-000" or "name looks
 * like a demo name" as demo. It carries a fixed roster of the four seeded demo
 * clients, identified by the full tuple `(id, account_number, full_name,
 * phone_number, meter_number)`, and the exact list of seeded demo login emails.
 *
 * For a client to be deleted, the row found by its account number must match
 * ALL of that tuple. If the account number exists but any field differs (for
 * example a real customer was imported as ACC-0001 with a different name or
 * phone), the script ABORTS and deletes nothing. A real customer therefore
 * cannot be matched by accident.
 *
 * The seeded demo roster:
 *   id 1  ACC-0001  Wanjiru Kamau     +254712345678  MTR-0001
 *   id 2  ACC-0002  Otieno Ochieng    +254722113344  MTR-0002
 *   id 3  ACC-0003  Amina Hassan      +254733998877  MTR-0003
 *   id 4  ACC-0004  Kipchoge Rotich   +254798456123  MTR-0004
 * Demo logins:
 *   super@ / admin@ / staff@mwandiwaters.co.ke  (operators)
 *   wanjiru@example.co.ke                        (client 1)
 *   acc-0002@ / acc-0003@ / acc-0004@clients.mwandiwaters.co.ke
 *
 * Behaviour:
 *   - Always prints a readable plan first.
 *   - Without CONFIRM_PURGE_DEMO=yes it stops after the plan (dry run).
 *   - With CONFIRM_PURGE_DEMO=yes it deletes in FK-safe order, then re-checks
 *     that no target account or login remains and foreign_key_check is clean.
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
 */

import { createClient } from "@libsql/client";

/** The only client rows this script will ever consider deleting. */
const DEMO_CLIENTS = [
  { id: 1, account: "ACC-0001", name: "Wanjiru Kamau", phone: "+254712345678", meter: "MTR-0001" },
  { id: 2, account: "ACC-0002", name: "Otieno Ochieng", phone: "+254722113344", meter: "MTR-0002" },
  { id: 3, account: "ACC-0003", name: "Amina Hassan", phone: "+254733998877", meter: "MTR-0003" },
  { id: 4, account: "ACC-0004", name: "Kipchoge Rotich", phone: "+254798456123", meter: "MTR-0004" },
] as const;

/** The only login rows this script will ever consider deleting. */
const DEMO_LOGIN_EMAILS = [
  "super@mwandiwaters.co.ke",
  "admin@mwandiwaters.co.ke",
  "staff@mwandiwaters.co.ke",
  "wanjiru@example.co.ke",
  "acc-0002@clients.mwandiwaters.co.ke",
  "acc-0003@clients.mwandiwaters.co.ke",
  "acc-0004@clients.mwandiwaters.co.ke",
] as const;

const url = (process.env.HOSTED_DATABASE_URL || process.env.DATABASE_URL || "").trim();
const authToken = (process.env.HOSTED_DATABASE_AUTH_TOKEN || process.env.DATABASE_AUTH_TOKEN || "").trim();
const confirm = process.env.CONFIRM_PURGE_DEMO?.trim() === "yes";
const allowLocalFile = process.env.ALLOW_LOCAL_FILE?.trim() === "true";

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

// Optional explicit assertion. If set, it must be exactly the built-in roster,
// so nobody can point this script at a hand-picked set of "demo" ids.
if (process.env.PURGE_DEMO_IDS?.trim()) {
  const requested = process.env.PURGE_DEMO_IDS.split(",").map((s) => Number(s.trim())).filter((n) => !Number.isNaN(n));
  const expected = DEMO_CLIENTS.map((c) => c.id);
  const same = requested.length === expected.length && expected.every((id) => requested.includes(id));
  if (!same) fail(`PURGE_DEMO_IDS=${process.env.PURGE_DEMO_IDS} is not the built-in roster ${expected.join(",")}.`);
}

const hostDisplay = url.replace(/\/\/[^/]+/, "//***");
console.log(`=== Purge demo data — ${hostDisplay} ===\n`);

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

// ---- 1. match clients by their full fingerprint ----------------------------
type Verified = { id: number; account: string; name: string };
const verified: Verified[] = [];
const alreadyGone: string[] = [];
const conflicts: string[] = [];

for (const demo of DEMO_CLIENTS) {
  const found = (await rows(
    "SELECT id, account_number, full_name, phone_number, meter_number FROM clients WHERE account_number = ?",
    [demo.account],
  )) as { id: number; account_number: string; full_name: string; phone_number: string; meter_number: string }[];

  if (found.length === 0) {
    alreadyGone.push(demo.account);
    continue;
  }
  const row = found[0];
  const matches =
    Number(row.id) === demo.id &&
    row.account_number === demo.account &&
    row.full_name === demo.name &&
    row.phone_number === demo.phone &&
    row.meter_number === demo.meter;

  if (matches) {
    verified.push({ id: demo.id, account: demo.account, name: demo.name });
  } else {
    conflicts.push(
      `${demo.account}: expected id=${demo.id} "${demo.name}" ${demo.phone} ${demo.meter}, ` +
        `found id=${row.id} "${row.full_name}" ${row.phone_number} ${row.meter_number}`,
    );
  }
}

if (conflicts.length > 0) {
  console.error("These demo account numbers exist but do NOT match the seeded demo records:");
  for (const c of conflicts) console.error(`  - ${c}`);
  fail(
    "a demo account number now belongs to a different client (real data?). Nothing was deleted. " +
      "If this is genuinely the demo data, reconcile the roster in purge-demo.ts first.",
  );
}

const clientIds = verified.map((c) => c.id);
const goneSet = new Set(alreadyGone);

// ---- 2. resolve demo logins (email list + client links) --------------------
const namedUsers = (await rows(
  `SELECT id, email, role, client_id FROM user WHERE lower(email) IN (${placeholders(DEMO_LOGIN_EMAILS.length)})`,
  [...DEMO_LOGIN_EMAILS],
)) as { id: string; email: string; role: string; client_id: number | null }[];

const linkedUsers = clientIds.length
  ? ((await rows(
      `SELECT id, email, role, client_id FROM user WHERE client_id IN (${placeholders(clientIds.length)})`,
      clientIds,
    )) as { id: string; email: string; role: string; client_id: number | null }[])
  : [];

const userMap = new Map<string, { id: string; email: string; role: string; client_id: number | null }>();
for (const u of [...namedUsers, ...linkedUsers]) userMap.set(u.id, u);
const users = [...userMap.values()];
const userIds = users.map((u) => u.id);

// ---- 3. readable plan -------------------------------------------------------
console.log("DEMO CLIENTS TO DELETE");
if (verified.length === 0) {
  console.log("  (none — already purged)");
} else {
  console.log("  id  account    name               phone           meter");
  for (const c of verified) {
    const demo = DEMO_CLIENTS.find((d) => d.id === c.id)!;
    console.log(
      `  ${String(c.id).padEnd(3)} ${c.account.padEnd(10)} ${c.name.padEnd(18)} ${demo.phone.padEnd(15)} ${demo.meter}`,
    );
  }
}
if (goneSet.size > 0) console.log(`  already gone: ${[...goneSet].join(", ")}`);

console.log("\nDEMO LOGINS TO DELETE");
if (users.length === 0) {
  console.log("  (none)");
} else {
  for (const u of users) {
    const link = u.client_id == null ? "operator" : `client ${u.client_id}`;
    console.log(`  ${u.role.padEnd(11)} ${u.email.padEnd(42)} (${link})`);
  }
}

console.log("\nCASCADE (rows owned by those clients)");
const inClause = (n: number) => (n ? ` IN (${placeholders(n)})` : " IN (NULL)");
const childCounts = {
  invoices: clientIds.length
    ? await scalar(`SELECT COUNT(*) FROM invoices WHERE client_id${inClause(clientIds.length)}`, clientIds)
    : 0,
  payments: clientIds.length
    ? await scalar(`SELECT COUNT(*) FROM payments WHERE client_id${inClause(clientIds.length)}`, clientIds)
    : 0,
  meter_readings: clientIds.length
    ? await scalar(`SELECT COUNT(*) FROM meter_readings WHERE client_id${inClause(clientIds.length)}`, clientIds)
    : 0,
  mpesa_transactions: clientIds.length
    ? await scalar(`SELECT COUNT(*) FROM mpesa_transactions WHERE client_id${inClause(clientIds.length)}`, clientIds)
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
console.log(`  clients: ${clientIds.length}  invoices: ${childCounts.invoices}  payments: ${childCounts.payments}`);
console.log(
  `  meter_readings: ${childCounts.meter_readings}  mpesa_transactions: ${childCounts.mpesa_transactions}  onboarding_tokens: ${childCounts.onboarding_tokens}`,
);
console.log(`  user logins: ${userIds.length}  accounts: ${childCounts.accounts}  sessions: ${childCounts.sessions}`);

if (!confirm) {
  console.log("\nDRY RUN — nothing deleted. Re-run with CONFIRM_PURGE_DEMO=yes to execute.");
  client.close();
  process.exit(0);
}

// ---- 4. delete in FK-safe order --------------------------------------------
console.log("\n=== Deleting ===");

async function del(label: string, sql: string, args: (string | number)[]) {
  if (args.length === 0) {
    console.log(`  - ${label}: nothing to do`);
    return;
  }
  const res = await run(sql, args);
  console.log(`  - ${label}: ${res.rowsAffected ?? 0} rows`);
}

await del("mpesa_transactions", `DELETE FROM mpesa_transactions WHERE client_id IN (${placeholders(clientIds.length)})`, clientIds);
await del("payments", `DELETE FROM payments WHERE client_id IN (${placeholders(clientIds.length)})`, clientIds);
await del("meter_readings", `DELETE FROM meter_readings WHERE client_id IN (${placeholders(clientIds.length)})`, clientIds);
await del("invoices", `DELETE FROM invoices WHERE client_id IN (${placeholders(clientIds.length)})`, clientIds);
await del(
  "audit_log (client events)",
  `DELETE FROM audit_log WHERE entity_type = 'client' AND entity_id IN (${placeholders(clientIds.length)})`,
  clientIds,
);
await del(
  "installation_requests unlinked",
  `UPDATE installation_requests SET client_id = NULL WHERE client_id IN (${placeholders(clientIds.length)})`,
  clientIds,
);
await del("clients", `DELETE FROM clients WHERE id IN (${placeholders(clientIds.length)})`, clientIds);
await del("sessions", `DELETE FROM session WHERE user_id IN (${placeholders(userIds.length)})`, userIds);
await del("accounts", `DELETE FROM account WHERE user_id IN (${placeholders(userIds.length)})`, userIds);
await del("user logins", `DELETE FROM user WHERE id IN (${placeholders(userIds.length)})`, userIds);

// ---- 5. verify --------------------------------------------------------------
console.log("\n=== Verifying ===");
const leftoverClients = clientIds.length
  ? await scalar(`SELECT COUNT(*) FROM clients WHERE id IN (${placeholders(clientIds.length)})`, clientIds)
  : 0;
const leftoverUsers = userIds.length
  ? await scalar(`SELECT COUNT(*) FROM user WHERE id IN (${placeholders(userIds.length)})`, userIds)
  : 0;
const orphanAccounts = userIds.length
  ? await scalar(`SELECT COUNT(*) FROM account WHERE user_id IN (${placeholders(userIds.length)})`, userIds)
  : 0;
const fk = await rows("PRAGMA foreign_key_check");

console.log(`  demo clients remaining: ${leftoverClients}`);
console.log(`  demo logins remaining:  ${leftoverUsers}`);
console.log(`  orphan accounts:        ${orphanAccounts}`);
console.log(`  FK violations:          ${fk.length}`);

client.close();

if (leftoverClients > 0 || leftoverUsers > 0 || orphanAccounts > 0 || fk.length > 0) {
  console.error("\nRESULT: FAIL — demo rows remain or the database is inconsistent.");
  process.exit(1);
}
console.log("\nRESULT: PASS — demo clients and demo logins removed.");
