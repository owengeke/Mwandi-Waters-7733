/**
 * Rotate the operator (admin / staff / super_admin) passwords on the hosted
 * database before go-live, and clear their existing sessions.
 *
 * Why this exists: the demo database ships with a published, well-known demo
 * password for `super@`, `admin@` and `staff@mwandiwaters.co.ke`. Anyone who can
 * reach the site and has read the public README can sign in as an operator until
 * those passwords are changed. Run this once against production before opening
 * the site to the public.
 *
 * How it works:
 *   - Finds every login whose role is super_admin / admin / staff (or only the
 *     addresses in ROTATE_EMAILS).
 *   - Generates a fresh Better Auth credential hash and writes it to the
 *     `account` row, creating one if the login has no credential yet.
 *   - Deletes that user's sessions so any stolen demo session stops working.
 *   - Re-reads each hash and verifies it against the new password.
 *
 * SAFETY REQUIREMENTS (all must hold):
 *   - CONFIRM_ROTATE_CREDENTIALS=yes
 *   - A hosted URL (HOSTED_DATABASE_URL or DATABASE_URL); file: only with
 *     ALLOW_LOCAL_FILE=true for a dry run against a copy
 *   - A new password via NEW_PASSWORD, or per-role
 *     NEW_SUPER_ADMIN_PASSWORD / NEW_ADMIN_PASSWORD / NEW_STAFF_PASSWORD
 *   - Password length >= 8 (Better Auth's minimum)
 *
 * Never print the password. Put it in the root `.env` (gitignored) for a single
 * run, then remove it:
 *   NEW_PASSWORD=<a-strong-password>
 *
 * Usage (hosted, reads HOSTED_* from the root .env):
 *   cd packages\web
 *   bun run db:rotate-credentials
 *
 * Dry run against a local copy:
 *   $env:HOSTED_DATABASE_URL="file:tmp-copy.db"
 *   $env:ALLOW_LOCAL_FILE="true"
 *   $env:CONFIRM_ROTATE_CREDENTIALS="yes"
 *   $env:NEW_PASSWORD="Test-Password-123"
 *   bun scripts/rotate-hosted-credentials.ts
 */

import { createClient } from "@libsql/client";
import { hashPassword, verifyPassword } from "better-auth/crypto";
import { randomUUID } from "node:crypto";

const url = (process.env.HOSTED_DATABASE_URL || process.env.DATABASE_URL || "").trim();
const authToken = (process.env.HOSTED_DATABASE_AUTH_TOKEN || process.env.DATABASE_AUTH_TOKEN || "").trim();
const confirm = process.env.CONFIRM_ROTATE_CREDENTIALS?.trim();
const allowLocalFile = process.env.ALLOW_LOCAL_FILE?.trim() === "true";

const ROLES = ["super_admin", "admin", "staff"] as const;

const rolePasswordEnv: Record<string, string | undefined> = {
  super_admin: process.env.NEW_SUPER_ADMIN_PASSWORD,
  admin: process.env.NEW_ADMIN_PASSWORD,
  staff: process.env.NEW_STAFF_PASSWORD,
};
const genericPassword = process.env.NEW_PASSWORD;

function fail(message: string): never {
  console.error(`ABORT: ${message}`);
  process.exit(1);
}

if (!url) {
  fail("set HOSTED_DATABASE_URL (or DATABASE_URL). Run with: bun run db:rotate-credentials");
}
if (confirm !== "yes") {
  fail("set CONFIRM_ROTATE_CREDENTIALS=yes to proceed.");
}
if (url.startsWith("file:")) {
  if (!allowLocalFile) fail("file: URLs require ALLOW_LOCAL_FILE=true (dry runs only).");
  console.warn("WARNING: using a local file: database. This is NOT production.\n");
} else if (!authToken) {
  fail("set HOSTED_DATABASE_AUTH_TOKEN (or DATABASE_AUTH_TOKEN) for a libsql:// URL.");
}

// Which logins to rotate: explicit ROTATE_EMAILS, else every operator role.
const rotateEmails = (process.env.ROTATE_EMAILS ?? "")
  .split(",")
  .map((e) => e.trim().toLowerCase())
  .filter(Boolean);

const hostDisplay = url.replace(/\/\/[^/]+/, "//***");
console.log(`=== Rotating operator credentials on ${hostDisplay} ===\n`);

const client = createClient({ url, authToken });

async function rows(sql: string, args: (string | number)[] = []) {
  const result = await client.execute({ sql, args });
  return result.rows as Record<string, unknown>[];
}

async function run(sql: string, args: (string | number)[] = []) {
  return client.execute({ sql, args });
}

// ---- 1. pick targets -------------------------------------------------------
const users = rotateEmails.length
  ? ((await rows(
      `SELECT id, email, role FROM user WHERE lower(email) IN (${rotateEmails.map(() => "?").join(", ")})`,
      rotateEmails,
    )) as { id: string; email: string; role: string }[])
  : ((await rows(
      `SELECT id, email, role FROM user WHERE role IN (${ROLES.map(() => "?").join(", ")}) ORDER BY role, email`,
      [...ROLES],
    )) as { id: string; email: string; role: string }[]);

if (users.length === 0) {
  console.log("No matching operator logins found. Nothing to do.");
  client.close();
  process.exit(0);
}

console.log(`Targets (${users.length}):`);
for (const u of users) console.log(`  - ${u.role.padEnd(11)} ${u.email}`);

// ---- 2. resolve a password for each target ---------------------------------
const passwords = new Map<string, string>();
for (const u of users) {
  const pw = (rolePasswordEnv[u.role] ?? genericPassword ?? "").trim();
  if (!pw) {
    fail(
      `no password for role "${u.role}". Set NEW_PASSWORD, or NEW_${u.role.toUpperCase()}_PASSWORD.`,
    );
  }
  if (pw.length < 8) fail(`the new password for "${u.email}" is shorter than 8 characters.`);
  passwords.set(u.id, pw);
}
console.log("");

// ---- 3. write new hashes, clear sessions -----------------------------------
const now = Date.now();
let sessionsCleared = 0;

for (const u of users) {
  const passwordHash = await hashPassword(passwords.get(u.id)!);

  const existing = await rows(
    "SELECT id FROM account WHERE user_id = ? AND provider_id = 'credential'",
    [u.id],
  );

  if (existing.length > 0) {
    await run("UPDATE account SET password = ?, updated_at = ? WHERE id = ?", [
      passwordHash,
      now,
      String(existing[0].id),
    ]);
  } else {
    await run(
      `INSERT INTO account (id, account_id, provider_id, user_id, password, created_at, updated_at)
       VALUES (?, ?, 'credential', ?, ?, ?, ?)`,
      [randomUUID(), u.id, u.id, passwordHash, now, now],
    );
  }

  const cleared = await run("DELETE FROM session WHERE user_id = ?", [u.id]);
  sessionsCleared += cleared.rowsAffected ?? 0;
  console.log(`  rotated ${u.role.padEnd(11)} ${u.email}  (sessions cleared: ${cleared.rowsAffected ?? 0})`);
}
console.log("");

// ---- 4. verify every new hash round-trips ----------------------------------
console.log("=== Verifying new hashes ===");
let failed = 0;
for (const u of users) {
  const [row] = await rows(
    "SELECT password FROM account WHERE user_id = ? AND provider_id = 'credential'",
    [u.id],
  );
  const ok = row ? await verifyPassword({ hash: String(row.password), password: passwords.get(u.id)! }) : false;
  console.log(`  ${ok ? "OK  " : "FAIL"} ${u.role.padEnd(11)} ${u.email}`);
  if (!ok) failed++;
}

// ---- 5. summary ------------------------------------------------------------
console.log("\n=== Summary ===");
console.log(`  Rotated:          ${users.length}`);
console.log(`  Sessions cleared: ${sessionsCleared}`);
console.log(`  Verify failures:  ${failed}`);

client.close();

if (failed > 0) {
  console.error("\nRESULT: FAIL — one or more passwords did not verify. Do not go live.");
  process.exit(1);
}
console.log("\nRESULT: PASS — operator passwords rotated. Remove NEW_PASSWORD from .env now.");
