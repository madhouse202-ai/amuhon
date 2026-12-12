import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parseEnv } from "node:util";
import { createClient } from "@supabase/supabase-js";
import { readTerminalLine } from "./staging-admin-password-input.mjs";

const EXPECTED_PROJECT_REF = "ahxnmkuvdpzctcwcyadl";
const EXPECTED_ORIGIN = `https://${EXPECTED_PROJECT_REF}.supabase.co`;
const CONFIRMATION_TEXT = "RESET-STAGING-ADMIN-PASSWORD";
const REQUIRED_ENV_NAMES = ["SUPABASE_URL", "SUPABASE_SECRET_KEY", "AMUHON_ADMIN_USER_ID"];

function fail(code) {
  process.stderr.write(`${code}\n`);
  process.exitCode = 1;
}

function readSettings() {
  const envPath = resolve(process.cwd(), ".env.local");
  const source = readFileSync(envPath, "utf8");
  const seen = new Set();

  for (const line of source.split(/\r?\n/u)) {
    const match = line.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=/u);
    if (!match || !REQUIRED_ENV_NAMES.includes(match[1])) continue;
    if (seen.has(match[1])) throw new Error("duplicate_setting");
    seen.add(match[1]);
  }

  const parsed = parseEnv(source);
  for (const name of REQUIRED_ENV_NAMES) {
    if (!seen.has(name) || !parsed[name]) throw new Error("required_setting_missing");
  }

  const url = new URL(parsed.SUPABASE_URL);
  if (url.origin !== EXPECTED_ORIGIN || url.pathname !== "/" || url.search || url.hash || url.username || url.password) {
    throw new Error("unexpected_project");
  }
  if (!/^sb_secret_[A-Za-z0-9_-]+$/u.test(parsed.SUPABASE_SECRET_KEY)) {
    throw new Error("invalid_server_credential");
  }
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu.test(parsed.AMUHON_ADMIN_USER_ID)) {
    throw new Error("invalid_admin_target");
  }

  return {
    url: EXPECTED_ORIGIN,
    key: parsed.SUPABASE_SECRET_KEY,
    adminId: parsed.AMUHON_ADMIN_USER_ID,
  };
}

function stableValue(value) {
  if (Array.isArray(value)) return value.map(stableValue);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.keys(value).sort().map((key) => [key, stableValue(value[key])]));
  }
  return value;
}

function unchangedAdminIdentity(before, after, expectedId) {
  if (!after || after.id !== expectedId || before.id !== expectedId) return false;
  const protectedFields = ["id", "email", "phone", "app_metadata", "user_metadata"];
  return protectedFields.every((field) =>
    JSON.stringify(stableValue(before[field])) === JSON.stringify(stableValue(after[field]))
  );
}

function createAuthAdminClient(settings) {
  return createClient(settings.url, settings.key, {
    auth: {
      autoRefreshToken: false,
      persistSession: false,
      detectSessionInUrl: false,
    },
  });
}

async function main() {
  const mode = process.argv.slice(2);
  const checkOnly = mode.length === 1 && mode[0] === "--check-only";
  const execute = mode.length === 1 && mode[0] === "--execute";
  if (!checkOnly && !execute) {
    fail("Usage: node scripts/reset-staging-admin-password.mjs --check-only | --execute");
    return;
  }

  let settings;
  try {
    settings = readSettings();
  } catch {
    fail("STOP:STAGING_CONFIGURATION_INVALID");
    return;
  }

  let client;
  try {
    client = createAuthAdminClient(settings);
  } catch {
    settings.key = "";
    fail("STOP:STAGING_AUTH_ADMIN_CLIENT_UNAVAILABLE");
    return;
  }

  let currentUser;
  try {
    const { data, error } = await client.auth.admin.getUserById(settings.adminId);
    if (error) {
      settings.key = "";
      fail(error.status === 0 ? "STOP:STAGING_AUTH_NETWORK_UNAVAILABLE" : "STOP:STAGING_AUTH_ADMIN_LOOKUP_FAILED");
      return;
    }
    if (!data?.user || data.user.id !== settings.adminId) {
      settings.key = "";
      fail("STOP:STAGING_ADMIN_ACCOUNT_NOT_VERIFIED");
      return;
    }
    currentUser = data.user;
  } catch {
    settings.key = "";
    fail("STOP:STAGING_ADMIN_LOOKUP_FAILED");
    return;
  }

  if (checkOnly) {
    settings.key = "";
    process.stdout.write("PASS: staging Auth Admin API reached the configured admin account. No changes made.\n");
    return;
  }

  process.stdout.write("Target environment: amuhon-staging\n");
  process.stdout.write("Target: the admin account configured for this local staging app.\n");
  let confirmation = "";
  try {
    confirmation = (await readTerminalLine({
      input: process.stdin,
      output: process.stdout,
      prompt: `Type ${CONFIRMATION_TEXT} to continue: `,
      echo: true,
    })).trim();
  } catch {
    settings.key = "";
    fail("STOP:CANCELLED_BEFORE_PASSWORD_UPDATE");
    return;
  }
  if (confirmation !== CONFIRMATION_TEXT) {
    settings.key = "";
    fail("STOP:CONFIRMATION_DID_NOT_MATCH");
    return;
  }

  let password = "";
  let passwordAgain = "";
  try {
    password = await readTerminalLine({
      input: process.stdin,
      output: process.stdout,
      prompt: "New password (input is hidden): ",
    });
    passwordAgain = await readTerminalLine({
      input: process.stdin,
      output: process.stdout,
      prompt: "Enter the new password again (input is hidden): ",
    });
  } catch {
    password = "";
    passwordAgain = "";
    settings.key = "";
    fail("STOP:CANCELLED_BEFORE_PASSWORD_UPDATE");
    return;
  }

  if (password.length < 12 || password.length > 128 || password !== passwordAgain) {
    password = "";
    passwordAgain = "";
    settings.key = "";
    fail("STOP:PASSWORD_INPUT_INVALID_OR_MISMATCHED");
    return;
  }
  passwordAgain = "";

  let updatedUser;
  try {
    const { data, error } = await client.auth.admin.updateUserById(settings.adminId, { password });
    password = "";
    if (error || !data?.user || data.user.id !== settings.adminId) {
      settings.key = "";
      fail("STOP:STAGING_PASSWORD_UPDATE_FAILED");
      return;
    }
    updatedUser = data.user;
  } catch {
    password = "";
    settings.key = "";
    fail("STOP:STAGING_PASSWORD_UPDATE_OUTCOME_UNKNOWN_DO_NOT_RETRY");
    return;
  }

  try {
    const { data, error } = await client.auth.admin.getUserById(settings.adminId);
    settings.key = "";
    if (error || !unchangedAdminIdentity(currentUser, updatedUser, settings.adminId) ||
        !unchangedAdminIdentity(currentUser, data?.user, settings.adminId)) {
      fail("STOP:PASSWORD_UPDATED_BUT_IDENTITY_POSTCHECK_FAILED_DO_NOT_RETRY");
      return;
    }
    process.stdout.write("PASS: staging admin password updated; user ID and authorization metadata are unchanged.\n");
  } catch {
    settings.key = "";
    fail("STOP:PASSWORD_UPDATED_BUT_POSTCHECK_FAILED_DO_NOT_RETRY");
  }
}

await main().catch(() => {
  fail("STOP:UNEXPECTED_LOCAL_FAILURE");
});
