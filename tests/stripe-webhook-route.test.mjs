import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import test from "node:test";
import { POST } from "../app/api/webhooks/stripe/route.ts";
import { verifyStripeWebhookSignature } from "../lib/stripe-webhook-signature.ts";

const SECRET = "whsec_test-webhook-secret-only";
const ORDER_ID = "d9d71ea0-115c-4b26-8c1d-86bead2aecc4";
const ATTEMPT_ID = "5c8c89d2-1000-4f6e-8db2-2bda904b5710";
const originalEnv = { ...process.env };

function signature(rawBody, timestamp = Math.floor(Date.now() / 1000), secret = SECRET) {
  const digest = createHmac("sha256", secret).update(`${timestamp}.`).update(rawBody).digest("hex");
  return `t=${timestamp},v1=${digest}`;
}

function paidEvent(overrides = {}) {
  return {
    id: "evt_testABC123", type: "checkout.session.completed", livemode: false,
    data: { object: {
      id: "cs_test_abc123", object: "checkout.session", mode: "payment", livemode: false, payment_status: "paid", currency: "jpy",
      amount_total: 1980, expires_at: Math.floor(Date.now() / 1000) + 1800,
      client_reference_id: ORDER_ID, payment_intent: "pi_testABC123",
      metadata: { order_id: ORDER_ID, checkout_attempt_id: ATTEMPT_ID },
      ...overrides,
    } },
  };
}

async function invoke(event, { signatureHeader, mockFetch, mode = "test", stripeKey, webhookSecret = SECRET } = {}) {
  const oldFetch = globalThis.fetch;
  process.env.STRIPE_MODE = mode;
  process.env.STRIPE_SECRET_KEY = stripeKey ?? (mode === "live" ? "sk_live_server-only-test-key" : "sk_test_server-only-test-key");
  process.env.STRIPE_WEBHOOK_SECRET = webhookSecret;
  process.env.SUPABASE_URL = "https://mock-project.supabase.co";
  process.env.SUPABASE_SECRET_KEY = "sb_secret_mock-only-not-a-real-key";
  const raw = Buffer.from(JSON.stringify(event));
  globalThis.fetch = mockFetch ?? (async () => { throw new Error("unexpected RPC"); });
  try {
    return await POST(new Request("https://app.test/api/webhooks/stripe", {
      method: "POST", headers: {
        "Content-Type": "application/json",
        "Stripe-Signature": signatureHeader ?? signature(raw, Math.floor(Date.now() / 1000), webhookSecret),
      }, body: raw,
    }));
  } finally { globalThis.fetch = oldFetch; }
}

test("v3 verifies account and intent before settlement, holds mismatched edition, retries unavailable reads", async t => {
  const account = "acct_fixture";
  const before = process.env.STRIPE_CHECKOUT_ACCOUNT_ID;
  process.env.STRIPE_CHECKOUT_ACCOUNT_ID = account;
  t.after(() => {
    if (before === undefined) delete process.env.STRIPE_CHECKOUT_ACCOUNT_ID;
    else process.env.STRIPE_CHECKOUT_ACCOUNT_ID = before;
  });
  const metadata = {...paidEvent().data.object.metadata, edition_digest:"a".repeat(64), pricing_version:"v1"};
  const event = paidEvent({metadata,status:"complete"});
  for (const scenario of ["ok","changed","unavailable"]) {
    let proof;
    const res = await invoke(event,{mockFetch:async (input,init)=>{
      const path = new URL(input).pathname;
      if (path === "/v1/account") return Response.json({id:account});
      if (path === "/v1/payment_intents/pi_testABC123") {
        if (scenario==="unavailable") return new Response(null,{status:429});
        return Response.json({object:"payment_intent",id:"pi_testABC123",status:"succeeded",
          amount:1980,amount_received:1980,currency:"jpy",livemode:false,
          metadata:scenario==="ok"?metadata:{...metadata,edition_digest:"changed"}});
      }
      if (path.endsWith("/apply_amuhon_stripe_checkout_paid_v2")) {
        proof=JSON.parse(init.body).p_evidence;
        return Response.json({state:proof.verified?"paid":"review_required",orderId:ORDER_ID});
      }
      if (scenario==="ok") return Response.json({state:"queued",customerState:"queued"});
      throw Error("unexpected outbox");
    }});
    assert.equal(res.status,scenario==="unavailable"?500:200);
    if (scenario==="unavailable") assert.equal(proof,undefined);
    else assert.deepEqual(proof,{account,edition:metadata.edition_digest,price:"v1",verified:scenario==="ok"});
  }
});

test("signature verifier accepts the exact timestamped payload and rejects tampering or stale signatures", () => {
  const raw = Buffer.from("{\"event\":true}");
  const now = Math.floor(Date.now() / 1000);
  assert.equal(verifyStripeWebhookSignature(raw, signature(raw, now), SECRET, now), true);
  assert.equal(verifyStripeWebhookSignature(Buffer.from("{\"event\":false}"), signature(raw, now), SECRET, now), false);
  assert.equal(verifyStripeWebhookSignature(raw, signature(raw, now - 301), SECRET, now), false);
  assert.equal(verifyStripeWebhookSignature(raw, signature(raw, now, "sk_test_not-a-webhook-secret"), "sk_test_not-a-webhook-secret", now), false);
});

test("paid webhook atomically applies payment, verifies durable outbox, and never sends email inline", async () => {
  const event = paidEvent();
  const calls = [];
  let paymentArgs;
  const response = await invoke(event, { mockFetch: async (input, init) => {
    const url = String(input);
    const name = url.split("/rpc/").at(-1);
    calls.push(name);
    if (name === "apply_amuhon_stripe_checkout_paid_v2") {
      paymentArgs = JSON.parse(String(init.body));
      return Response.json({ state: "paid", orderId: ORDER_ID });
    }
    if (name === "get_amuhon_order_paid_notification_webhook_status_v1") {
      assert.deepEqual(JSON.parse(String(init.body)), { p_order_id: ORDER_ID });
      return Response.json({ state: "queued", customerState: "queued" });
    }
    assert.fail(`unexpected request target: ${url.startsWith("https://api.resend.com") ? "provider" : "RPC"}`);
  } });
  assert.equal(response.status, 200);
  assert.deepEqual(calls, ["apply_amuhon_stripe_checkout_paid_v2", "get_amuhon_order_paid_notification_webhook_status_v1"]);
  assert.equal(paymentArgs.p_event_id, event.id);
  assert.equal(paymentArgs.p_event_type, event.type);
  assert.equal(paymentArgs.p_order_id, ORDER_ID);
  assert.equal(paymentArgs.p_checkout_attempt_id, ATTEMPT_ID);
  assert.equal(paymentArgs.p_session_id, "cs_test_abc123");
  assert.equal(paymentArgs.p_amount_total, 1980);
  assert.equal(paymentArgs.p_currency, "jpy");
  assert.equal(paymentArgs.p_payment_intent_id, "pi_testABC123");
  assert.equal(paymentArgs.p_livemode, false);
  assert.doesNotMatch(await response.text(), /service-role-test-only|whsec_/);
});

test("live-mode paid webhook uses live-bound payment validation and verifies the outbox", async () => {
  const event = paidEvent({
    id: "cs_live_abc123",
    livemode: true,
    payment_intent: "pi_liveABC123",
  });
  event.livemode = true;
  const calls = [];
  let paymentArgs;
  const webhookSecret = "whsec_test_live-mode-only";
  const response = await invoke(event, {
    mode: "live",
    stripeKey: "sk_live_mock-only-key",
    webhookSecret,
    mockFetch: async (input, init) => {
      const name = String(input).split("/rpc/").at(-1);
      calls.push(name);
      if (name === "apply_amuhon_stripe_checkout_paid_v2") {
        paymentArgs = JSON.parse(String(init.body));
        return Response.json({ state: "paid", orderId: ORDER_ID, livemode: true });
      }
      if (name === "get_amuhon_order_paid_notification_webhook_status_v1") {
        return Response.json({ state: "suppressed", customerState: "suppressed" });
      }
      assert.fail(`unexpected RPC: ${name}`);
    },
  });

  assert.equal(response.status, 200);
  assert.deepEqual(calls, ["apply_amuhon_stripe_checkout_paid_v2", "get_amuhon_order_paid_notification_webhook_status_v1"]);
  assert.equal(paymentArgs.p_session_id, "cs_live_abc123");
  assert.equal(paymentArgs.p_payment_intent_id, "pi_liveABC123");
  assert.equal(paymentArgs.p_livemode, true);
});

test("future paid rows in enabled or disabled state are acknowledged after both outboxes verify", async () => {
  for (const state of ["queued", "suppressed", "sending", "sent", "needs_review"]) {
    const response = await invoke(paidEvent(), { mockFetch: async (input) =>
      String(input).endsWith("apply_amuhon_stripe_checkout_paid_v2")
        ? Response.json({ state: "paid" })
        : Response.json({ state, customerState: state }) });
    assert.equal(response.status, 200, `state ${state}`);
  }
});

test("newly paid order without durable outbox returns retryable failure, while historical duplicate is not backfilled", async () => {
  const callNames = [];
  const mockFetch = async (input) => {
    const name = String(input).split("/rpc/").at(-1);
    callNames.push(name);
    return name === "apply_amuhon_stripe_checkout_paid_v2"
      ? Response.json({ state: "paid" })
      : Response.json({ state: "missing", customerState: "missing" });
  };
  assert.equal((await invoke(paidEvent(), { mockFetch })).status, 503);
  assert.deepEqual(callNames, ["apply_amuhon_stripe_checkout_paid_v2", "get_amuhon_order_paid_notification_webhook_status_v1"]);

  callNames.length = 0;
  const duplicateFetch = async (input) => {
    const name = String(input).split("/rpc/").at(-1);
    callNames.push(name);
    return name === "apply_amuhon_stripe_checkout_paid_v2"
      ? Response.json({ state: "duplicate" })
      : Response.json({ state: "missing", customerState: "missing" });
  };
  assert.equal((await invoke(paidEvent(), { mockFetch: duplicateFetch })).status, 200);
  assert.deepEqual(callNames, ["apply_amuhon_stripe_checkout_paid_v2", "get_amuhon_order_paid_notification_webhook_status_v1"]);
});

test("newly paid order requires its customer receipt row while historical duplicate without it is not backfilled", async () => {
  const response = await invoke(paidEvent(), { mockFetch: async (input) =>
    String(input).endsWith("apply_amuhon_stripe_checkout_paid_v2")
      ? Response.json({ state: "paid" })
      : Response.json({ state: "queued", customerState: "missing" }) });
  assert.equal(response.status, 503);

  const duplicate = await invoke(paidEvent(), { mockFetch: async (input) =>
    String(input).endsWith("apply_amuhon_stripe_checkout_paid_v2")
      ? Response.json({ state: "duplicate" })
      : Response.json({ state: "queued", customerState: "missing" }) });
  assert.equal(duplicate.status, 200);
});

test("outbox verification errors remain opaque and return a retryable webhook status", async () => {
  const oldConsoleError = console.error;
  const lines = [];
  console.error = (...args) => lines.push(args.join(" "));
  try {
    const response = await invoke(paidEvent(), { mockFetch: async (input) =>
      String(input).endsWith("apply_amuhon_stripe_checkout_paid_v2")
        ? Response.json({ state: "paid" })
        : Response.json({ detail: "private database response" }, { status: 503 }) });
    assert.equal(response.status, 503);
    assert.doesNotMatch(await response.text(), /private database response/);
    assert.deepEqual(lines, ["[stripe-webhook] NOTIFICATION_OUTBOX_VERIFY_FAILED"]);
  } finally { console.error = oldConsoleError; }
});

test("invalid signatures, live-mode events, and unpaid sessions never reach the database", async () => {
  let calls = 0;
  const mockFetch = async () => { calls += 1; throw new Error("RPC must not be called"); };
  const event = paidEvent();
  const raw = Buffer.from(JSON.stringify(event));
  assert.equal((await invoke(event, { signatureHeader: "t=1,v1=bad", mockFetch })).status, 400);
  assert.equal((await invoke(paidEvent({ livemode: true }), { mockFetch })).status, 400);
  assert.equal((await invoke(paidEvent({ payment_status: "unpaid" }), { mockFetch })).status, 400);
  assert.equal(calls, 0);
  assert.ok(signature(raw));
});

test("mode/key mismatch and session/event livemode mismatch never reach the database", async () => {
  let calls = 0;
  const mockFetch = async () => { calls += 1; throw new Error("RPC must not be called"); };
  const responseWithModeMismatch = await invoke(paidEvent(), {
    mode: "live", stripeKey: "sk_test_wrong-mode-key", mockFetch,
  });
  assert.equal(responseWithModeMismatch.status, 503);

  const responseWithSessionMismatch = await invoke(paidEvent({ livemode: true }), { mockFetch });
  assert.equal(responseWithSessionMismatch.status, 400);
  assert.equal(calls, 0);
});

test("unhandled signed event types are acknowledged without payment mutation", async () => {
  const response = await invoke({ id: "evt_testABC123", type: "customer.created", livemode: false, data: { object: {} } });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { received: true, ignored: true });
});

test("test-only environment is restored", () => {
  for (const key of Object.keys(process.env)) if (!(key in originalEnv)) delete process.env[key];
  for (const [key, value] of Object.entries(originalEnv)) if (value === undefined) delete process.env[key]; else process.env[key] = value;
});

test("signed sandbox adjustment events request review without altering payment", async t => {
  for (const key of ["AMUHON_PREPRINT","NEXT_PUBLIC_AMUHON_PREPRINT"]) {
    const old = process.env[key];
    process.env[key] = "1";
    t.after(() => { if (old === undefined) delete process.env[key]; else process.env[key] = old; });
  }
  for (const type of ["charge.refunded","refund.failed","charge.dispute.created"]) {
    const event = { ...paidEvent({amount_refunded: 400, amount: 500}), type };
    let calls = 0;
    const response = await invoke(event, {mockFetch: async (url, init) => {
      assert.ok(String(url).endsWith("/rpc/record_amuhon_payment_review"));
      assert.equal(JSON.parse(init.body).p_yen, type === "charge.refunded" ? 400 : 500);
      calls++;
      return Response.json({held:true});
    }});
    assert.equal(response.status, 200);
    assert.equal(calls,1);
  }
});
