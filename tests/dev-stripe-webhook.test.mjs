import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import {
  classifyStripeCliIdentity,
  isLocalStripeTestConfiguration,
  LOCAL_SYNTHETIC_WEBHOOK_TARGET,
  LOCAL_WEBHOOK_TARGET,
  parseRunnerMode,
  parseWebhookSigningSecret,
  stripeListenArguments,
  verifyConfiguredStripeSandbox,
} from "../scripts/dev-stripe-webhook.mjs";

test("local webhook runner parses the Stripe CLI signing secret without printing or persisting it", () => {
  assert.equal(parseWebhookSigningSecret("Ready! Your webhook signing secret is whsec_testOnly123 (^C to quit)"), "whsec_testOnly123");
  assert.equal(parseWebhookSigningSecret("Stripe CLI is listening but no signing secret was supplied"), null);
});

test("local webhook runner has a fixed localhost target and only forwards the app's current card event", () => {
  assert.equal(LOCAL_WEBHOOK_TARGET, "http://localhost:3000/api/webhooks/stripe");
  assert.deepEqual(stripeListenArguments(), ["listen", "--forward-to", LOCAL_WEBHOOK_TARGET, "--events", "checkout.session.completed"]);
  assert.equal(LOCAL_SYNTHETIC_WEBHOOK_TARGET, "http://localhost:3000/api/private-synthetic-order-flow/webhook");
  assert.deepEqual(stripeListenArguments("private-synthetic"), ["listen", "--forward-to", LOCAL_SYNTHETIC_WEBHOOK_TARGET, "--events", "checkout.session.completed"]);
  assert.equal(parseRunnerMode([]), "standard");
  assert.equal(parseRunnerMode(["--private-synthetic"]), "private-synthetic");
  assert.equal(parseRunnerMode(["--private-synthetic", "--force"]), null);
});

test("local webhook runner refuses live mode, non-local app origins, and non-staging Supabase URLs", () => {
  const staging = {
    STRIPE_MODE: "test",
    STRIPE_SECRET_KEY: "sk_test_mock_only",
    ORDER_APP_ORIGIN: "http://localhost:3000",
    SUPABASE_URL: "https://ahxnmkuvdpzctcwcyadl.supabase.co",
  };
  assert.equal(isLocalStripeTestConfiguration(staging), true);
  assert.equal(isLocalStripeTestConfiguration({ ...staging, STRIPE_MODE: "live", STRIPE_SECRET_KEY: "sk_live_mock_only" }), false);
  assert.equal(isLocalStripeTestConfiguration({ ...staging, ORDER_APP_ORIGIN: "https://example.test" }), false);
  assert.equal(isLocalStripeTestConfiguration({ ...staging, SUPABASE_URL: "https://production-project.supabase.co" }), false);
  assert.equal(isLocalStripeTestConfiguration({ ...staging, SUPABASE_URL: "https://ahxnmkuvdpzctcwcyadl.supabase.co:8443" }), false);
  assert.equal(isLocalStripeTestConfiguration({ ...staging, SUPABASE_URL: "https://ahxnmkuvdpzctcwcyadl.supabase.co/proxy" }), false);
});

test("private synthetic runner additionally requires explicit private-only flags", () => {
  const staging = {
    NODE_ENV: "development", AMUHON_PRIVATE_DEMO: "1", AMUHON_PRIVATE_SYNTHETIC_FLOW: "1",
    STRIPE_MODE: "test", STRIPE_SECRET_KEY: "sk_test_mock_only",
    ORDER_APP_ORIGIN: "http://localhost:3000", SUPABASE_URL: "https://ahxnmkuvdpzctcwcyadl.supabase.co",
  };
  assert.equal(isLocalStripeTestConfiguration(staging, "private-synthetic"), true);
  assert.equal(isLocalStripeTestConfiguration({ ...staging, AMUHON_PRIVATE_SYNTHETIC_FLOW: "0" }, "private-synthetic"), false);
  assert.equal(isLocalStripeTestConfiguration({ ...staging, NODE_ENV: "production" }, "private-synthetic"), false);
});

test("private synthetic runner uses PowerShell 7 for the Stripe PowerShell shim", async () => {
  const source = await readFile(new URL("../scripts/dev-stripe-webhook.mjs", import.meta.url), "utf8");
  assert.match(source, /spawn\("pwsh\.exe"/);
  assert.match(source, /spawnSync\("pwsh\.exe"/);
  assert.doesNotMatch(source, /powershell\.exe/);
});

test("Stripe CLI OAuth identity requires authorization, test mode, and an exact account match", () => {
  const expectedAccountId = "acct_synthetic_expected";
  assert.equal(classifyStripeCliIdentity({ authorized: true, mode: "test", account_id: expectedAccountId }, expectedAccountId), "verified");
  assert.equal(classifyStripeCliIdentity({ authorized: false, mode: "test", account_id: expectedAccountId }, expectedAccountId), "cli_not_authorized");
  assert.equal(classifyStripeCliIdentity({ authorized: null, mode: "test", account_id: expectedAccountId }, expectedAccountId), "authorization_unconfirmed");
  assert.equal(classifyStripeCliIdentity({ mode: "test", account_id: expectedAccountId }, expectedAccountId), "authorization_unconfirmed");
  assert.equal(classifyStripeCliIdentity({ authorized: true, account_id: expectedAccountId }, expectedAccountId), "mode_unconfirmed");
  assert.equal(classifyStripeCliIdentity({ authorized: true, mode: "live", account_id: expectedAccountId }, expectedAccountId), "cli_wrong_mode");
  assert.equal(classifyStripeCliIdentity({ authorized: true, mode: "test", account_id: "acct_synthetic_other" }, expectedAccountId), "account_mismatch");
});

test("Stripe CLI API-key identity remains supported and missing fields are unconfirmed, not false", () => {
  const expectedAccountId = "acct_synthetic_expected";
  assert.equal(classifyStripeCliIdentity({ authenticated: true, test_mode_key: { available: true }, account_id: expectedAccountId }, expectedAccountId), "verified");
  assert.equal(classifyStripeCliIdentity({ authenticated: false, test_mode_key: { available: false }, account_id: expectedAccountId }, expectedAccountId), "cli_not_authenticated");
  assert.equal(classifyStripeCliIdentity({ authenticated: true, test_mode_key: { available: false }, account_id: expectedAccountId }, expectedAccountId), "cli_test_key_unavailable");
  assert.equal(classifyStripeCliIdentity({ display_name: "編む本サンドボックス", account_id: expectedAccountId }, expectedAccountId), "identity_schema_unrecognized");
  assert.equal(classifyStripeCliIdentity({ authenticated: "true", test_mode_key: { available: true }, account_id: expectedAccountId }, expectedAccountId), "authentication_unconfirmed");
  assert.equal(classifyStripeCliIdentity({ authenticated: true, authorized: true, mode: "test", account_id: expectedAccountId }, expectedAccountId), "identity_schema_ambiguous");
});

test("Stripe account verification compares identities without exposing identifiers and reports DNS separately", async () => {
  const env = { STRIPE_MODE: "test", STRIPE_SECRET_KEY: "sk_test_mock_only" };
  const account = { id: "acct_synthetic_expected", business_profile: { name: "編む本サンドボックス" } };
  const response = { ok: true, json: async () => account };

  const oauthStatus = await verifyConfiguredStripeSandbox(env, {
    fetchImpl: async () => response,
    runWhoami: () => ({ status: 0, stdout: JSON.stringify({ authorized: true, mode: "test", account_id: account.id }) }),
  });
  assert.equal(oauthStatus, "verified");

  const legacyStatus = await verifyConfiguredStripeSandbox(env, {
    fetchImpl: async () => response,
    runWhoami: () => ({ status: 0, stdout: JSON.stringify({ authenticated: true, test_mode_key: { available: true }, account_id: account.id }) }),
  });
  assert.equal(legacyStatus, "verified");

  let cliInvoked = false;
  const dnsStatus = await verifyConfiguredStripeSandbox(env, {
    fetchImpl: async () => { throw Object.assign(new Error("network lookup failed"), { cause: { code: "ENOTFOUND" } }); },
    runWhoami: () => { cliInvoked = true; return { status: 0, stdout: "{}" }; },
  });
  assert.equal(dnsStatus, "stripe_dns_unavailable");
  assert.equal(cliInvoked, false);

  const mismatchStatus = await verifyConfiguredStripeSandbox(env, {
    fetchImpl: async () => response,
    runWhoami: () => ({ status: 0, stdout: JSON.stringify({ authorized: true, mode: "test", account_id: "acct_synthetic_other" }) }),
  });
  assert.equal(mismatchStatus, "account_mismatch");
});
