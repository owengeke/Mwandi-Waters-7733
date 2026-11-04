/**
 * Migration 0005 (client onboarding) for the hosted Turso database (libSQL).
 *
 * What it adds — all ADDITIVE, nothing existing is dropped or narrowed:
 *   - audit_log           (new table + 3 indexes)
 *   - onboarding_tokens   (new table + unique + 2 indexes)
 *   - clients             (rebuilt with + email, property_type, occupant_type,
 *                          estate, plot_or_house_no, landmark, landlord_phone,
 *                          created_via; status CHECK widened to allow DRAFT)
 *   - installation_requests (+ email, property_type, occupant_type, estate,
 *                          plot_or_house_no, landmark, landlord_phone,
 *                          whatsapp_consent_at, details_completed_at,
 *                          password_hash)
 *
 * The Better Auth tables (user / session / account / verification) are NOT
 * touched, so every existing login keeps working. The clients rebuild copies
 * every id, account number, meter number and balance unchanged, so invoices,
 * payments, meter readings and client logins stay linked.
 *
 * BACKWARD COMPATIBILITY: the old (pre-onboarding) code still runs against the
 * migrated schema, because no existing column is removed or made stricter and
 * the status CHECK only gains a value. Migrating first and deploying after is
 * therefore safe; the only blip is the few seconds while `clients` is dropped
 * and renamed inside the rebuild, so run it in a low-traffic window.
 *
 * SAFETY REQUIREMENTS:
 *   - CONFIRM_HOSTED_MIGRATION=yes must be set
 *   - DATABASE_URL must be set (refuses to run otherwise)
 *   - file: URLs additionally require ALLOW_LOCAL_FILE=true (dry runs only)
 *   - Aborts if onboarding_tokens (or audit_log) already exists — already migrated
 *   - Every statement is its own execute() call, because PRAGMA foreign_keys
 *     only applies per-statement outside a transaction
 *   - Prints row counts for clients, user, invoices, payments, meter_readings
 *     and installation_requests BEFORE and AFTER, and fails if any changed
 *
 * Usage (dry run against a COPY of the pre-0005 database):
 *   cd packages\web
 *   bun scripts/run-hosted.ts export-hosted-snapshot.ts SNAPSHOT_PATH=C:\temp\pre-0005.db
 *   $env:DATABASE_URL="file:C:\temp\pre-0005.db"
 *   $env:ALLOW_LOCAL_FILE="true"
 *   $env:CONFIRM_HOSTED_MIGRATION="yes"
 *   bun run db:migrate-hosted-0005
 *
 * Usage (hosted, via the run-hosted helper or explicit env):
 *   bun scripts/run-hosted.ts migrate-hosted-0005.ts CONFIRM_HOSTED_MIGRATION=yes
 */

import { createClient } from "@libsql/client";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const url = process.env.DATABASE_URL?.trim();
const authToken = process.env.DATABASE_AUTH_TOKEN?.trim();
const confirm = process.env.CONFIRM_HOSTED_MIGRATION?.trim();

if (!url) {
  console.error("ABORT: Set DATABASE_URL (libsql://... or file:... ).");
  process.exit(1);
}
if (confirm !== "yes") {
  console.error("ABORT: Set CONFIRM_HOSTED_MIGRATION=yes to proceed.");
  process.exit(1);
}
if (url.startsWith("file:")) {
  if (process.env.ALLOW_LOCAL_FILE?.trim() !== "true") {
    console.error("ABORT: file: URLs require ALLOW_LOCAL_FILE=true to be set explicitly.");
    process.exit(1);
  }
  console.warn("WARNING: Using local file: database. This is NOT for production use.");
} else if (!authToken) {
  console.error("ABORT: Set DATABASE_AUTH_TOKEN for a libsql:// URL.");
  process.exit(1);
}

const hostMatch = url.match(/libsql:\/\/([^/]+)/);
const hostDisplay = hostMatch ? hostMatch[1] : url;
console.log(`=== Migrating host: ${hostDisplay} ===\n`);

const client = createClient({ url, authToken });

async function exec(sql: string, label: string) {
  console.log(`  -> ${label}`);
  try {
    const result = await client.execute(sql);
    console.log(`     OK (${result.rowsAffected ?? 0} rows affected)`);
    return result;
  } catch (e: any) {
    console.error(`     FAILED: ${e.message}`);
    throw e;
  }
}

async function scalar(sql: string): Promise<number> {
  const result = await client.execute(sql);
  return Number(Object.values(result.rows[0] ?? {})[0] ?? 0);
}

async function rows(sql: string) {
  const result = await client.execute(sql);
  return result.rows as any[];
}

/** Row counts for the tables whose totals must not change. */
const TRACKED_TABLES = [
  "clients",
  "user",
  "invoices",
  "payments",
  "meter_readings",
  "installation_requests",
] as const;

async function tableCounts(): Promise<Record<string, number>> {
  const out: Record<string, number> = {};
  for (const t of TRACKED_TABLES) {
    out[t] = await scalar(`SELECT COUNT(*) FROM \`${t}\``);
  }
  return out;
}

function printCounts(label: string, c: Record<string, number>) {
  console.log(`  ${label}`);
  for (const t of TRACKED_TABLES) console.log(`    ${t}: ${c[t]}`);
}

/** Stable fingerprint of every client id + its identifying fields + balance. */
async function clientFingerprint(): Promise<string> {
  const r = await rows(
    "SELECT id, account_number, meter_number, phone_number, status, printf('%.2f', current_balance_kes) AS bal FROM clients ORDER BY id",
  );
  return r.map((x) => `${x.id}|${x.account_number}|${x.meter_number}|${x.phone_number}|${x.status}|${x.bal}`).join("\n");
}

/** Stable fingerprint of every login and the client it is attached to. */
async function loginFingerprint(): Promise<string> {
  const r = await rows(
    "SELECT id, role, COALESCE(client_id, -1) AS cid FROM user ORDER BY id",
  );
  return r.map((x) => `${x.id}|${x.role}|${x.cid}`).join("\n");
}

async function tableExists(name: string): Promise<boolean> {
  const r = await rows(
    `SELECT name FROM sqlite_master WHERE type='table' AND name='${name.replace(/'/g, "''")}'`,
  );
  return r.length > 0;
}

async function columnNames(table: string): Promise<string[]> {
  const r = await rows(`PRAGMA table_info(${table})`);
  return r.map((x) => String(x.name));
}

// ============================================================
// STEP 1: baseline counts + already-applied / half-done guards
// ============================================================
console.log("=== STEP 1: Baseline counts & guards ===");
const beforeCounts = await tableCounts();
printCounts("Before migration:", beforeCounts);
const beforeClients = await clientFingerprint();
const beforeLogins = await loginFingerprint();
const beforeCredentials = await scalar("SELECT COUNT(*) FROM account WHERE provider_id = 'credential'");
console.log(`  credential logins: ${beforeCredentials}`);

if (await tableExists("onboarding_tokens")) {
  console.error("\nABORT: onboarding_tokens already exists — 0005 looks already applied.");
  process.exit(1);
}
if (await tableExists("audit_log")) {
  console.error("\nABORT: audit_log already exists — 0005 looks already applied.");
  process.exit(1);
}
if (await tableExists("__new_clients")) {
  console.error("\nABORT: __new_clients exists — a previous 0005 run was interrupted. Resolve it first.");
  process.exit(1);
}
if ((await columnNames("clients")).includes("email")) {
  console.error("\nABORT: clients.email already exists — 0005 looks already applied.");
  process.exit(1);
}
console.log("  Already-applied checks: PASS (new tables and clients.email absent)\n");

// ============================================================
// STEP 2: PRAGMA foreign_keys=OFF (clients is rebuilt)
// ============================================================
console.log("=== STEP 2: PRAGMA foreign_keys=OFF ===");
await exec("PRAGMA foreign_keys=OFF", "Disable FK checks");
const fkAfterOff = await scalar("PRAGMA foreign_keys");
console.log(`  PRAGMA foreign_keys value: ${fkAfterOff}`);
if (fkAfterOff !== 0) {
  console.error("ABORT: PRAGMA foreign_keys did not return 0 after OFF");
  process.exit(1);
}
console.log("  FK checks disabled: PASS\n");

// ============================================================
// STEP 3: apply the 0005 statements one at a time
// ============================================================
console.log("=== STEP 3: Apply 0005 statements ===");
const scriptDir = decodeURIComponent(new URL(".", import.meta.url).pathname);
const normalizedScriptDir = scriptDir.startsWith("/") ? scriptDir.slice(1) : scriptDir;
const migrationPath = join(normalizedScriptDir, "..", "drizzle", "0005_ordinary_dagger.sql");
if (!existsSync(migrationPath)) {
  console.error(`ABORT: Migration file not found at ${migrationPath}`);
  process.exit(1);
}
console.log(`  Using migration file: ${migrationPath}`);

const sql = readFileSync(migrationPath, "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
const statements = sql
  .split("--> statement-breakpoint")
  .map((s) => s.trim())
  .filter((s) => s.length > 0)
  .filter((s) => /^(PRAGMA|CREATE|INSERT|DROP|ALTER)\b/i.test(s));

console.log(`  Found ${statements.length} statements:`);
for (let i = 0; i < statements.length; i++) {
  const label = statements[i].slice(0, 80).replace(/\s+/g, " ");
  await exec(statements[i], `Statement ${i + 1}/${statements.length}: ${label}`);
}
console.log("  All statements applied\n");

// ============================================================
// STEP 4: re-enable FK and verify it is back on
// ============================================================
console.log("=== STEP 4: PRAGMA foreign_keys=ON ===");
await exec("PRAGMA foreign_keys=ON", "Re-enable FK checks");
const fkAfterOn = await scalar("PRAGMA foreign_keys");
console.log(`  PRAGMA foreign_keys value: ${fkAfterOn}`);
if (fkAfterOn !== 1) {
  console.error("ABORT: PRAGMA foreign_keys did not return 1 after ON");
  process.exit(1);
}
console.log("  FK checks enabled: PASS\n");

// ============================================================
// STEP 5: row counts must be identical
// ============================================================
console.log("=== STEP 5: Row counts after migration ===");
const afterCounts = await tableCounts();
printCounts("After migration:", afterCounts);
const countMismatches = TRACKED_TABLES.filter((t) => beforeCounts[t] !== afterCounts[t]);
if (countMismatches.length > 0) {
  console.error("\nABORT: These table counts changed during the migration:");
  for (const t of countMismatches) console.error(`  ${t}: ${beforeCounts[t]} -> ${afterCounts[t]}`);
  process.exit(1);
}
console.log("  All tracked counts unchanged: PASS\n");

// ============================================================
// STEP 6: clients ids / balances / relationships + logins intact
// ============================================================
console.log("=== STEP 6: Clients and logins intact ===");

const afterClients = await clientFingerprint();
if (afterClients !== beforeClients) {
  console.error("ABORT: Rebuilt clients rows differ from the original (id / balance / account changed).");
  const before = beforeClients.split("\n");
  const after = afterClients.split("\n");
  for (let i = 0; i < Math.max(before.length, after.length); i++) {
    if (before[i] !== after[i]) console.error(`  was: ${before[i] ?? "(missing)"}\n  now: ${after[i] ?? "(missing)"}`);
  }
  process.exit(1);
}
console.log(`  Clients preserved (${beforeCounts.clients} rows, every id, account, meter and balance): PASS`);

const afterLogins = await loginFingerprint();
if (afterLogins !== beforeLogins) {
  console.error("ABORT: Logins changed during the migration (a user or its client link was lost or altered).");
  process.exit(1);
}
const afterCredentials = await scalar("SELECT COUNT(*) FROM account WHERE provider_id = 'credential'");
if (afterCredentials !== beforeCredentials) {
  console.error(`ABORT: Credential logins changed: ${beforeCredentials} -> ${afterCredentials}`);
  process.exit(1);
}
console.log(`  Logins preserved (${beforeLogins.split("\n").filter(Boolean).length} users, ${afterCredentials} credentials): PASS`);

// Every client-linked login must still point at a real client.
const orphanLogins = await rows(`
  SELECT u.id, u.client_id FROM user u
  WHERE u.client_id IS NOT NULL
    AND NOT EXISTS (SELECT 1 FROM clients c WHERE c.id = u.client_id)
`);
console.log(`  Logins pointing at a missing client: ${orphanLogins.length}`);
if (orphanLogins.length > 0) {
  console.error(JSON.stringify(orphanLogins, null, 2));
  console.error("ABORT: Some logins reference a client id that no longer exists.");
  process.exit(1);
}

// Relationship integrity across the whole database.
const fk = await rows("PRAGMA foreign_key_check");
console.log(`  FK violations: ${fk.length}`);
if (fk.length > 0) {
  console.error(JSON.stringify(fk, null, 2));
  console.error("ABORT: foreign_key_check reported violations.");
  process.exit(1);
}

// ============================================================
// STEP 7: the new schema objects exist and none of the old ones vanished
// ============================================================
console.log("\n=== STEP 7: Schema shape ===");
for (const t of ["audit_log", "onboarding_tokens"]) {
  const ok = await tableExists(t);
  console.log(`  table ${t}: ${ok ? "present" : "MISSING"}`);
  if (!ok) {
    console.error(`ABORT: expected new table ${t} is missing.`);
    process.exit(1);
  }
}

const clientCols = await columnNames("clients");
const requiredClientCols = [
  "id",
  "account_number",
  "full_name",
  "phone_number",
  "email",
  "meter_number",
  "current_balance_kes",
  "status",
  "property_type",
  "occupant_type",
  "estate",
  "plot_or_house_no",
  "landmark",
  "landlord_phone",
  "created_via",
  "created_at",
  "updated_at",
];
const missingClientCols = requiredClientCols.filter((c) => !clientCols.includes(c));
console.log(`  clients columns missing: ${missingClientCols.join(", ") || "none"}`);
if (missingClientCols.length > 0) {
  console.error("ABORT: the rebuilt clients table is missing columns.");
  process.exit(1);
}

const clientsSql = (await rows("SELECT sql FROM sqlite_master WHERE type='table' AND name='clients'"))[0]?.sql ?? "";
const draftAllowed = /DRAFT/.test(String(clientsSql));
console.log(`  clients status CHECK allows DRAFT: ${draftAllowed ? "yes" : "NO"}`);
if (!draftAllowed) {
  console.error("ABORT: clients status CHECK does not allow DRAFT.");
  process.exit(1);
}

const idx = (await rows("PRAGMA index_list(clients)")).map((r) => r.name).sort();
console.log(`  clients indexes: ${idx.join(", ")}`);
for (const name of ["clients_account_number_unique", "clients_meter_number_unique", "clients_status_idx", "clients_phone_idx"]) {
  if (!idx.includes(name)) {
    console.error(`ABORT: expected clients index ${name} is missing.`);
    process.exit(1);
  }
}

if (await tableExists("__new_clients")) {
  console.error("ABORT: __new_clients leftover after migration.");
  process.exit(1);
}
console.log("  No __new_clients leftover: PASS");

// ============================================================
// STEP 8: summary
// ============================================================
console.log("\n=== MIGRATION SUMMARY ===");
console.log(`  Host: ${hostDisplay}`);
for (const t of TRACKED_TABLES) console.log(`  ${t}: ${afterCounts[t]}`);
console.log(`  Credential logins: ${afterCredentials}`);
console.log(`  FK violations: ${fk.length}`);
console.log(`  Orphan logins: ${orphanLogins.length}`);

console.log("\nRESULT: PASS");
process.exit(0);
