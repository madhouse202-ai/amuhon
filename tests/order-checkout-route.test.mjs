import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import JSZip from "jszip";
import { POST as checkoutPost } from "../app/api/orders/[id]/checkout/route.ts";
import { GET as statusGet } from "../app/api/orders/[id]/status/route.ts";
import { callOrderRpc, getSupabaseServerConfig } from "../lib/order-checkout-server.ts";
import { AOZORA_ATTRIBUTION_NOTICE, createAozoraCommercialRightsSnapshot } from "../lib/aozora-commercial-rights.ts";

const ORDER_ID = "d9d71ea0-115c-4b26-8c1d-86bead2aecc4";
const TOKEN = "0123456789abcdefghijklmnopqrstuvwxyzABCDEFG";
const COOKIE = `amuhon_order_upload_${ORDER_ID}=${TOKEN}`;
const CHECKOUT_URL = "https://checkout.stripe.com/c/pay/cs_test_abc123";
const LEGACY_ORDER_WORK = {
  id: "000015", title: "旧スナップショット作品", author: "作者",
  cardUrl: "https://www.aozora.gr.jp/cards/000015/card000015.html",
  textUrl: "https://www.aozora.gr.jp/cards/000015/files/000015_0.txt",
  xhtmlUrl: "https://www.aozora.gr.jp/cards/000015/files/000015_0.html",
  sourceSha256: "a".repeat(64), contributors: [{ name: "作者", role: "著者" }],
  sourceMetadata: { firstPublication: "", baseText: "", basePublisher: "", inputter: "", proofreader: "" },
};
const OFFICIAL_XHTML_URL = "https://www.aozora.gr.jp/cards/000015/files/15_0.html";
const OFFICIAL_XHTML_BYTES = new TextEncoder().encode('<html><body><div class="main_text">本文</div></body></html>');
const OFFICIAL_WORK = {
  id: "000015", title: "公式作品", titleReading: "こうしきさくひん", sortReading: "こうしきさくひん", author: "作者 名",
  cardUrl: "https://www.aozora.gr.jp/cards/000015/card15.html",
  textUrl: "https://www.aozora.gr.jp/cards/000015/files/15_0.txt",
  xhtmlUrl: OFFICIAL_XHTML_URL,
  contributors: [{ name: "作者 名", role: "著者", reading: "さくしゃ めい", personIds: ["000015"], copyrightFlags: ["なし"], missingCopyrightFlagRows: 0 }],
  sourceMetadata: { firstPublication: "初出", baseText: "底本", basePublisher: "出版社", inputter: "入力者", proofreader: "校正者" },
  workCopyrightFlags: ["なし"], missingWorkCopyrightFlagRows: 0,
  catalogPersonCopyrightFlags: ["なし"], missingPersonCopyrightFlagRows: 0,
  incompleteContributorRows: 0, sourceMetadataConflicts: [], catalogIssues: [], catalogRowCount: 1,
};
const officialCatalogZip = await (async () => {
  const archive = new JSZip();
  const headers = ["作品ID", "作品名", "姓", "名", "役割フラグ", "姓読み", "名読み", "作品名読み", "ソート用読み",
    "図書カードURL", "テキストファイルURL", "XHTMLファイルURL", "初出", "底本名1", "底本出版社名1", "入力者", "校正者",
    "作品著作権フラグ", "人物ID", "人物著作権フラグ"];
  const values = ["000015", "公式作品", "作者", "名", "著者", "さくしゃ", "めい", "こうしきさくひん", "こうしきさくひん",
    OFFICIAL_WORK.cardUrl, OFFICIAL_WORK.textUrl, OFFICIAL_WORK.xhtmlUrl, "初出", "底本", "出版社", "入力者", "校正者", "なし", "000015", "なし"];
  const cell = (value) => `"${String(value).replaceAll('"', '""')}"`;
  archive.file("catalog.csv", [headers.map(cell).join(","), values.map(cell).join(",")].join("\n"));
  return archive.generateAsync({ type: "uint8array" });
})();
const originalEnv = { ...process.env };

function setTestEnv(stripeKey = "sk_test_server-only-key") {
  process.env.STRIPE_MODE = "test";
  process.env.SUPABASE_URL = "https://mock-project.supabase.co";
  process.env.SUPABASE_SECRET_KEY = "sb_secret_mock-only-not-a-real-key";
  process.env.STRIPE_SECRET_KEY = stripeKey;
  process.env.ORDER_APP_ORIGIN = "https://app.test";
}

test("checkout server RPC uses a new secret as apikey only", async () => {
  const originalFetch = globalThis.fetch;
  setTestEnv();
  process.env.SUPABASE_SECRET_KEY = "sb_secret_mock-only-not-a-real-key";
  let request;
  globalThis.fetch = async (input, init) => {
    request = { url: String(input), headers: new Headers(init.headers), redirect: init.redirect };
    return Response.json({ ok: true });
  };
  try {
    const config = getSupabaseServerConfig();
    assert.equal(config?.serviceCredential.source, "secret");
    const result = await callOrderRpc(config, "fixed_mock_rpc", {});
    assert.equal(result.ok, true);
    assert.match(request.url, /\/rpc\/fixed_mock_rpc$/);
    assert.equal(request.redirect, "error");
    assert.equal(request.headers.get("apikey"), "sb_secret_mock-only-not-a-real-key");
    assert.equal(request.headers.has("authorization"), false);
  } finally {
    globalThis.fetch = originalFetch;
    delete process.env.SUPABASE_SECRET_KEY;
  }
});

function request({ cookie = COOKIE, origin = "https://app.test" } = {}) {
  return new Request(`https://app.test/api/orders/${ORDER_ID}/checkout`, {
    method: "POST", headers: { Origin: origin, Cookie: cookie, "Content-Type": "application/json" }, body: "{}",
  });
}

async function invoke(mockFetch, options = {}) {
  const originalFetch = globalThis.fetch;
  const {
    trustedCheckoutHosts = ["checkout.stripe.com"],
    allowlistResponse = null,
    allowlistError = null,
    rightsResponse = { approved: true },
    rightsSnapshotResponse = { works: [LEGACY_ORDER_WORK] },
    ...requestOptions
  } = options;
  setTestEnv();
  globalThis.fetch = async (input, init) => {
    const url = String(input);
    if (url.endsWith("/rpc/check_amuhon_order_commercial_rights_v1")) {
      return Response.json(rightsResponse);
    }
    if (url.endsWith("/rpc/get_amuhon_order_rights_snapshot_v1")) {
      return Response.json(rightsSnapshotResponse);
    }
    if (url.endsWith("/rpc/get_amuhon_stripe_checkout_allowed_hosts_v1")) {
      if (allowlistError) throw allowlistError;
      if (allowlistResponse) return Response.json(allowlistResponse.data, { status: allowlistResponse.status ?? 200 });
      return Response.json({ hosts: trustedCheckoutHosts });
    }
    return mockFetch(input, init);
  };
  try { return await checkoutPost(request(requestOptions), { params: Promise.resolve({ id: ORDER_ID }) }); }
  finally { globalThis.fetch = originalFetch; }
}

async function invokeWithCapturedErrors(mockFetch, options = {}) {
  const originalError = console.error;
  const messages = [];
  console.error = (...parts) => messages.push(parts.map(String).join(" "));
  try {
    const response = await invoke(mockFetch, options);
    return { response, messages };
  } finally {
    console.error = originalError;
  }
}

function validSessionResponse(attemptId, expiresAt, overrides = {}) {
  return {
    id: "cs_test_abc123",
    url: CHECKOUT_URL,
    expires_at: expiresAt,
    object: "checkout.session",
    livemode: false,
    status: "open",
    mode: "payment",
    currency: "jpy",
    amount_total: 1980,
    client_reference_id: ORDER_ID,
    metadata: { order_id: ORDER_ID, checkout_attempt_id: attemptId },
    ...overrides,
  };
}

test("checkout rejects missing capability and wrong Origin before RPC or Stripe", async () => {
  let calls = 0;
  const mock = async () => { calls += 1; throw new Error("network must not be reached"); };
  assert.equal((await invoke(mock, { cookie: "" })).status, 403);
  assert.equal((await invoke(mock, { origin: "https://attacker.test" })).status, 403);
  assert.equal(calls, 0);
});

test("checkout refuses an order whose server-side rights check is not approved", async () => {
  const calls = [];
  const response = await invoke(async (input) => {
    calls.push(String(input));
    throw new Error("Stripe and checkout state must not be reached");
  }, { rightsResponse: { approved: false } });
  assert.equal(response.status, 409);
  assert.equal(calls.length, 0);
});

test("checkout stops when the selected official edition hash changed after order creation", async () => {
  const currentRights = createAozoraCommercialRightsSnapshot(OFFICIAL_WORK, {
    fetchedAt: "2026-11-21T00:00:00.000Z", sha256: "a".repeat(64),
  });
  const staleSnapshotWork = {
    ...OFFICIAL_WORK,
    contributors: OFFICIAL_WORK.contributors.map(({ name, role }) => ({ name, role })),
    sourceSha256: "b".repeat(64),
    rightsNotice: AOZORA_ATTRIBUTION_NOTICE,
    catalogRights: currentRights,
  };
  const upstreamCalls = [];
  let stripeCalls = 0;
  const response = await invoke(async (input) => {
    const url = String(input);
    upstreamCalls.push(url);
    if (url === "https://www.aozora.gr.jp/index_pages/list_person_all_extended_utf8.zip") return new Response(officialCatalogZip);
    if (url === OFFICIAL_XHTML_URL) return new Response(OFFICIAL_XHTML_BYTES, { headers: { "content-type": "application/xhtml+xml" } });
    if (url.startsWith("https://api.stripe.com/")) stripeCalls += 1;
    throw new Error("no checkout mutation expected");
  }, { rightsSnapshotResponse: { works: [staleSnapshotWork] } });
  assert.equal(response.status, 409);
  assert.equal(upstreamCalls.length, 2);
  assert.equal(stripeCalls, 0);
});

test("live Stripe keys are refused in explicit test mode before checkout state can be changed", async () => {
  const originalFetch = globalThis.fetch;
  setTestEnv("sk_live_never-allowed");
  let calls = 0;
  globalThis.fetch = async () => { calls += 1; throw new Error("unexpected fetch"); };
  try {
    const response = await checkoutPost(request(), { params: Promise.resolve({ id: ORDER_ID }) });
    assert.equal(response.status, 503);
    assert.equal(calls, 0);
  } finally { globalThis.fetch = originalFetch; }
});

test("missing mode or a key prefix inconsistent with the selected mode fails before any RPC or Stripe request", async () => {
  const originalFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => { calls += 1; throw new Error("unexpected fetch"); };
  try {
    setTestEnv();
    delete process.env.STRIPE_MODE;
    const missingMode = await checkoutPost(request(), { params: Promise.resolve({ id: ORDER_ID }) });
    assert.equal(missingMode.status, 503);

    setTestEnv("sk_live_wrong-mode-key");
    const mismatchedKey = await checkoutPost(request(), { params: Promise.resolve({ id: ORDER_ID }) });
    assert.equal(mismatchedKey.status, 503);
    assert.equal(calls, 0);
  } finally { globalThis.fetch = originalFetch; }
});

test("database mode mismatch and missing mode response stop before creating a Stripe session", async () => {
  const originalFetch = globalThis.fetch;
  setTestEnv();
  let calls = 0;
  globalThis.fetch = async (input) => {
    calls += 1;
    if (String(input).endsWith("/rpc/check_amuhon_order_commercial_rights_v1")) return Response.json({ approved: true });
    if (String(input).endsWith("/rpc/get_amuhon_order_rights_snapshot_v1")) return Response.json({ works: [LEGACY_ORDER_WORK] });
    if (String(input).endsWith("/rpc/get_amuhon_stripe_checkout_allowed_hosts_v1")) return Response.json({ hosts: ["checkout.stripe.com"] });
    return Response.json({ state: "create_session", livemode: true });
  };
  try {
    const response = await checkoutPost(request(), { params: Promise.resolve({ id: ORDER_ID }) });
    assert.equal(response.status, 409);
    assert.equal(calls, 5);
  } finally { globalThis.fetch = originalFetch; }
});

test("explicit live mode creates and records only a matching live Checkout Session", async () => {
  const originalFetch = globalThis.fetch;
  process.env.STRIPE_MODE = "live";
  process.env.SUPABASE_URL = "https://mock-project.supabase.co";
  process.env.SUPABASE_SECRET_KEY = "sb_secret_mock-only-not-a-real-key";
  process.env.STRIPE_SECRET_KEY = "sk_live_server-only-mock-key";
  process.env.ORDER_APP_ORIGIN = "https://app.test";
  const attemptId = "5c8c89d2-1000-4f6e-8db2-2bda904b5710";
  const startedAt = new Date(Date.now() - 1000).toISOString();
  const liveUrl = "https://checkout.stripe.com/c/pay/cs_live_abc123";
  const calls = [];
  globalThis.fetch = async (input, init = {}) => {
    const url = String(input);
    calls.push(url);
    if (url.endsWith("/rpc/check_amuhon_order_commercial_rights_v1")) return Response.json({ approved: true });
    if (url.endsWith("/rpc/get_amuhon_order_rights_snapshot_v1")) return Response.json({ works: [LEGACY_ORDER_WORK] });
    if (url.endsWith("/rpc/begin_amuhon_order_checkout_v2")) {
      const args = JSON.parse(String(init.body));
      assert.equal(args.p_livemode, true);
      return Response.json({ state: "create_session", attemptId, pageCount: 64, amountYen: 1980, pricingVersion: "20261213-v1", currency: "JPY", attemptStartedAt: startedAt, livemode: true });
    }
    if (url.endsWith("/rpc/get_amuhon_stripe_checkout_allowed_hosts_v1")) return Response.json({ hosts: ["checkout.stripe.com"] });
    if (url === "https://api.stripe.com/v1/checkout/sessions") {
      assert.equal(init.headers.Authorization, "Bearer sk_live_server-only-mock-key");
      const form = new URLSearchParams(String(init.body));
      assert.equal(form.get("line_items[0][price_data][unit_amount]"), "1980");
      return Response.json({
        id: "cs_live_abc123", url: liveUrl, expires_at: Number(form.get("expires_at")),
        object: "checkout.session", livemode: true, status: "open", mode: "payment", currency: "jpy", amount_total: 1980,
        client_reference_id: ORDER_ID, metadata: { order_id: ORDER_ID, checkout_attempt_id: attemptId },
      });
    }
    if (url.endsWith("/rpc/record_amuhon_order_checkout_session_v2")) {
      const args = JSON.parse(String(init.body));
      assert.equal(args.p_session_id, "cs_live_abc123");
      assert.equal(args.p_livemode, true);
      return Response.json({ state: "recorded", livemode: true });
    }
    throw new Error("unexpected request target");
  };
  try {
    const response = await checkoutPost(request(), { params: Promise.resolve({ id: ORDER_ID }) });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { checkoutUrl: liveUrl, checkoutHost: "checkout.stripe.com" });
    assert.equal(calls.length, 7);
  } finally { globalThis.fetch = originalFetch; }
});

test("checkout charges only the database-authorized server amount and records an idempotent test session", async () => {
  const calls = [];
  const attemptId = "5c8c89d2-1000-4f6e-8db2-2bda904b5710";
  const startedAt = new Date(Date.now() - 1000).toISOString();
  const response = await invoke(async (input, init = {}) => {
    const url = String(input);
    calls.push({ url, init });
    if (url.endsWith("/rpc/begin_amuhon_order_checkout_v2")) {
      const args = JSON.parse(String(init.body));
      assert.equal(args.p_order_id, ORDER_ID);
      assert.equal(args.p_livemode, false);
      assert.match(args.p_upload_token_hash, /^[a-f0-9]{64}$/);
      return Response.json({ state: "create_session", attemptId, pageCount: 24, amountYen: 1480, pricingVersion: "20261213-v1", currency: "JPY", attemptStartedAt: startedAt, livemode: false });
    }
    if (url === "https://api.stripe.com/v1/checkout/sessions") {
      assert.equal(init.headers.Authorization, "Bearer sk_test_server-only-key");
      assert.equal(init.redirect, "error");
      assert.match(init.headers["Idempotency-Key"], new RegExp(`${ORDER_ID}-${attemptId}$`));
      const form = new URLSearchParams(String(init.body));
      assert.equal(form.get("line_items[0][price_data][unit_amount]"), "1480");
      assert.equal(form.get("line_items[0][price_data][currency]"), "jpy");
      assert.equal(form.get("payment_method_types[0]"), "card");
      assert.equal(form.get("metadata[order_id]"), ORDER_ID);
      assert.equal(form.get("metadata[checkout_attempt_id]"), attemptId);
      assert.match(form.get("success_url"), /session_id=%7BCHECKOUT_SESSION_ID%7D|session_id=\{CHECKOUT_SESSION_ID\}/);
      return Response.json({
        id: "cs_test_abc123", url: CHECKOUT_URL, expires_at: Number(form.get("expires_at")),
        object: "checkout.session", livemode: false, status: "open", mode: "payment", currency: "jpy", amount_total: 1480, client_reference_id: ORDER_ID,
        metadata: { order_id: ORDER_ID, checkout_attempt_id: attemptId },
      });
    }
    if (url.endsWith("/rpc/record_amuhon_order_checkout_session_v2")) {
      const args = JSON.parse(String(init.body));
      assert.equal(args.p_session_id, "cs_test_abc123");
      assert.equal(args.p_checkout_attempt_id, attemptId);
      assert.equal(args.p_upload_token_hash.length, 64);
      assert.equal(args.p_livemode, false);
      return Response.json({ state: "recorded" });
    }
    throw new Error("unexpected request target");
  });
  assert.equal(response.status, 200);
  const returned = await response.json();
  assert.deepEqual(returned, { checkoutUrl: CHECKOUT_URL, checkoutHost: "checkout.stripe.com" });
  assert.equal(calls.length, 3);
  assert.equal(JSON.stringify(returned).includes("sk_test_"), false);
});

test("500-page Checkout uses the database quote at the upper price boundary", async () => {
  const attemptId = "5c8c89d2-1000-4f6e-8db2-2bda904b5710";
  const startedAt = new Date(Date.now() - 1000).toISOString();
  let chargedYen;
  const response = await invoke(async (input, init = {}) => {
    const url = String(input);
    if (url.endsWith("/rpc/begin_amuhon_order_checkout_v2")) {
      return Response.json({ state: "create_session", attemptId, pageCount: 500, amountYen: 4780,
        pricingVersion: "20261213-v1", currency: "JPY", attemptStartedAt: startedAt, livemode: false });
    }
    if (url === "https://api.stripe.com/v1/checkout/sessions") {
      const form = new URLSearchParams(String(init.body));
      chargedYen = Number(form.get("line_items[0][price_data][unit_amount]"));
      return Response.json(validSessionResponse(attemptId, Number(form.get("expires_at")), { amount_total: 4780 }));
    }
    if (url.endsWith("/rpc/record_amuhon_order_checkout_session_v2")) return Response.json({ state: "recorded" });
    throw new Error("unexpected request target");
  });
  assert.equal(response.status, 200);
  assert.equal(chargedYen, 4780);
});

test("unverified files, unsupported page counts, and SQL price mismatches never call Stripe", async () => {
  for (const beginResult of [
    { state: "error" },
    { state: "create_session", attemptId: "5c8c89d2-1000-4f6e-8db2-2bda904b5710", pageCount: 501, amountYen: 4780, pricingVersion: "20261213-v1", currency: "JPY", attemptStartedAt: new Date().toISOString(), livemode: false },
    { state: "create_session", attemptId: "5c8c89d2-1000-4f6e-8db2-2bda904b5710", pageCount: 24, amountYen: 1, pricingVersion: "20261213-v1", currency: "JPY", attemptStartedAt: new Date().toISOString(), livemode: false },
    { state: "create_session", attemptId: "5c8c89d2-1000-4f6e-8db2-2bda904b5710", pageCount: 24, amountYen: 1980, currency: "JPY", attemptStartedAt: new Date().toISOString(), livemode: false },
  ]) {
    let stripeCalls = 0;
    const response = await invoke(async (input) => {
      if (String(input).includes("begin_amuhon_order_checkout_v2")) return Response.json(beginResult, { status: beginResult.state === "error" ? 409 : 200 });
      if (String(input).startsWith("https://api.stripe.com/")) stripeCalls += 1;
      throw new Error("no further call expected");
    });
    assert.notEqual(response.status, 200);
    assert.equal(stripeCalls, 0);
  }
});

test("existing Stripe session URL is reused without creating another session", async () => {
  let stripeCalls = 0;
  const response = await invoke(async (input) => {
    const url = String(input);
    if (url.includes("begin_amuhon_order_checkout_v2")) return Response.json({ state: "session_available", sessionId: "cs_test_abc123", checkoutUrl: CHECKOUT_URL, livemode: false });
    stripeCalls += 1;
    throw new Error("new Stripe session must not be created");
  });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { checkoutUrl: CHECKOUT_URL, checkoutHost: "checkout.stripe.com" });
  assert.equal(stripeCalls, 0);
});

test("retrying an uncertain Stripe request reuses the exact idempotency key and request body", async () => {
  const attemptId = "5c8c89d2-1000-4f6e-8db2-2bda904b5710";
  const startedAt = new Date(Date.now() - 1000).toISOString();
  const stripeBodies = [];
  const idempotencyKeys = [];
  const mockFetch = async (input, init = {}) => {
    const url = String(input);
    if (url.includes("begin_amuhon_order_checkout_v2")) return Response.json({
      state: "create_session", attemptId, pageCount: 24, amountYen: 1980, pricingVersion: "legacy-v1", currency: "JPY", attemptStartedAt: startedAt, livemode: false,
    });
    if (url === "https://api.stripe.com/v1/checkout/sessions") {
      stripeBodies.push(String(init.body));
      idempotencyKeys.push(init.headers["Idempotency-Key"]);
      const form = new URLSearchParams(String(init.body));
      return Response.json({
        id: "cs_test_abc123", object: "checkout.session", url: CHECKOUT_URL,
        expires_at: Number(form.get("expires_at")), livemode: false, status: "open", mode: "payment",
        currency: "jpy", amount_total: 1980, client_reference_id: ORDER_ID,
        metadata: { order_id: ORDER_ID, checkout_attempt_id: attemptId },
      });
    }
    if (url.includes("record_amuhon_order_checkout_session_v2")) return Response.json({ state: "recorded" });
    throw new Error("unexpected request");
  };
  const first = await invoke(mockFetch);
  const second = await invoke(mockFetch);
  assert.equal(first.status, 200);
  assert.equal(second.status, 200);
  assert.equal(stripeBodies.length, 2);
  assert.equal(stripeBodies[0], stripeBodies[1]);
  assert.equal(idempotencyKeys[0], idempotencyKeys[1]);
});

test("trusted HTTPS Stripe Checkout URLs do not depend on an undocumented path and allow fragments", async () => {
  const attemptId = "5c8c89d2-1000-4f6e-8db2-2bda904b5710";
  const customUrl = "https://checkout.brand.example:443/checkout/session?state=opaque#stripe-fragment";
  let recordCalls = 0;
  const response = await invoke(async (input, init = {}) => {
    const url = String(input);
    if (url.includes("begin_amuhon_order_checkout_v2")) return Response.json({
      state: "create_session", attemptId, pageCount: 24, amountYen: 1980, pricingVersion: "legacy-v1", currency: "JPY", attemptStartedAt: new Date().toISOString(), livemode: false,
    });
    if (url === "https://api.stripe.com/v1/checkout/sessions") {
      const expiresAt = Number(new URLSearchParams(String(init.body)).get("expires_at"));
      return Response.json(validSessionResponse(attemptId, expiresAt, { url: customUrl }));
    }
    if (url.includes("record_amuhon_order_checkout_session_v2")) {
      recordCalls += 1;
      return Response.json({ state: "recorded" });
    }
    throw new Error("unexpected request");
  }, { trustedCheckoutHosts: ["checkout.brand.example", "checkout.stripe.com"] });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { checkoutUrl: customUrl, checkoutHost: "checkout.brand.example" });
  assert.equal(recordCalls, 1);
});

test("Stripe response validation emits only the fixed failure code and never records rejected sessions", async () => {
  const cases = [
    {
      name: "untrusted URL host",
      override: (attemptId, expiresAt) => validSessionResponse(attemptId, expiresAt, { url: "https://evil.example/pay" }),
      expectedCode: "SESSION_URL_HOST_NOT_TRUSTED",
    },
    {
      name: "wrong URL scheme",
      override: (attemptId, expiresAt) => validSessionResponse(attemptId, expiresAt, { url: "http://checkout.stripe.com/c/pay/cs_test_abc123" }),
      expectedCode: "SESSION_URL_SCHEME_NOT_HTTPS",
    },
    {
      name: "URL userinfo is rejected",
      override: (attemptId, expiresAt) => validSessionResponse(attemptId, expiresAt, { url: "https://attacker@checkout.stripe.com/pay" }),
      expectedCode: "SESSION_URL_AUTHORITY_INVALID",
    },
    {
      name: "non-default URL port is rejected",
      override: (attemptId, expiresAt) => validSessionResponse(attemptId, expiresAt, { url: "https://checkout.stripe.com:444/pay" }),
      expectedCode: "SESSION_URL_AUTHORITY_INVALID",
    },
    {
      name: "wrong amount",
      override: (attemptId, expiresAt) => validSessionResponse(attemptId, expiresAt, { amount_total: 1 }),
      expectedCode: "SESSION_AMOUNT_MISMATCH",
    },
    {
      name: "wrong currency",
      override: (attemptId, expiresAt) => validSessionResponse(attemptId, expiresAt, { currency: "usd" }),
      expectedCode: "SESSION_CURRENCY_MISMATCH",
    },
    {
      name: "wrong Checkout mode",
      override: (attemptId, expiresAt) => validSessionResponse(attemptId, expiresAt, { mode: "subscription" }),
      expectedCode: "SESSION_MODE_MISMATCH",
    },
    {
      name: "wrong client reference",
      override: (attemptId, expiresAt) => validSessionResponse(attemptId, expiresAt, { client_reference_id: "different-order" }),
      expectedCode: "SESSION_CLIENT_REFERENCE_MISMATCH",
    },
    {
      name: "wrong livemode",
      override: (attemptId, expiresAt) => validSessionResponse(attemptId, expiresAt, { livemode: true }),
      expectedCode: "SESSION_LIVEMODE_MISMATCH",
    },
    {
      name: "wrong order metadata",
      override: (attemptId, expiresAt) => validSessionResponse(attemptId, expiresAt, {
        metadata: { order_id: "other-order-value", checkout_attempt_id: attemptId },
      }),
      expectedCode: "SESSION_ORDER_METADATA_MISMATCH",
    },
    {
      name: "wrong attempt metadata",
      override: (attemptId, expiresAt) => validSessionResponse(attemptId, expiresAt, {
        metadata: { order_id: ORDER_ID, checkout_attempt_id: "other-attempt-value" },
      }),
      expectedCode: "SESSION_ATTEMPT_METADATA_MISMATCH",
    },
  ];

  for (const scenario of cases) {
    const attemptId = "5c8c89d2-1000-4f6e-8db2-2bda904b5710";
    let recordCalls = 0;
    const { response, messages } = await invokeWithCapturedErrors(async (input, init = {}) => {
      const url = String(input);
      if (url.includes("begin_amuhon_order_checkout_v2")) return Response.json({
        state: "create_session", attemptId, pageCount: 24, amountYen: 1980, pricingVersion: "legacy-v1", currency: "JPY", attemptStartedAt: new Date().toISOString(), livemode: false,
      });
      if (url === "https://api.stripe.com/v1/checkout/sessions") {
        const expiresAt = Number(new URLSearchParams(String(init.body)).get("expires_at"));
        return Response.json(scenario.override(attemptId, expiresAt));
      }
      if (url.includes("record_amuhon_order_checkout_session_v2")) recordCalls += 1;
      throw new Error("unexpected request");
    });

    assert.equal(response.status, 502, scenario.name);
    assert.equal(recordCalls, 0, scenario.name);
    assert.equal(messages.length, 1, scenario.name);
    assert.match(messages[0], new RegExp(`^\\[checkout\\] STRIPE_SESSION_RESPONSE_REJECTED ${scenario.expectedCode}$`), scenario.name);
    assert.doesNotMatch(messages.join(" "), /https?:|cs_test_|order-value|checkout_attempt|sk_test_|0123456789/, scenario.name);
    assert.equal(await response.text(), JSON.stringify({ error: "決済サービスの応答を安全に確認できませんでした。注文状況を確認してください。" }), scenario.name);
  }
});

test("Stripe response with a mismatched livemode is not recorded or returned", async () => {
  const attemptId = "5c8c89d2-1000-4f6e-8db2-2bda904b5710";
  let recordCalls = 0;
  const { response, messages } = await invokeWithCapturedErrors(async (input, init = {}) => {
    const url = String(input);
    if (url.includes("begin_amuhon_order_checkout_v2")) return Response.json({
      state: "create_session", attemptId, pageCount: 24, amountYen: 1980, pricingVersion: "legacy-v1", currency: "JPY", attemptStartedAt: new Date().toISOString(), livemode: false,
    });
    if (url === "https://api.stripe.com/v1/checkout/sessions") return Response.json({
      id: "cs_test_abc123", url: CHECKOUT_URL, expires_at: Number(new URLSearchParams(String(init.body)).get("expires_at")),
      object: "checkout.session", livemode: true, status: "open", mode: "payment", currency: "jpy", amount_total: 1980,
      client_reference_id: ORDER_ID, metadata: { order_id: ORDER_ID, checkout_attempt_id: attemptId },
    });
    if (url.includes("record_amuhon_order_checkout_session_v2")) recordCalls += 1;
    throw new Error("unexpected request");
  });
  assert.equal(response.status, 502);
  assert.equal(recordCalls, 0);
  assert.equal(messages.length, 1);
  assert.match(messages[0], /^\[checkout\] STRIPE_SESSION_RESPONSE_REJECTED SESSION_LIVEMODE_MISMATCH$/);
});

test("trusted host allowlist failure stops before creating a Stripe Session", async () => {
  let beginCalls = 0;
  let stripeCalls = 0;
  let recordCalls = 0;
  const { response, messages } = await invokeWithCapturedErrors(async (input) => {
    const url = String(input);
    if (url.includes("begin_amuhon_order_checkout_v2")) beginCalls += 1;
    if (url.includes("api.stripe.com")) stripeCalls += 1;
    if (url.includes("record_amuhon_order_checkout_session_v2")) recordCalls += 1;
    throw new Error("unexpected request");
  }, { allowlistResponse: { data: { hosts: ["*"] }, status: 200 } });
  assert.equal(response.status, 503);
  assert.equal(beginCalls, 0);
  assert.equal(stripeCalls, 0);
  assert.equal(recordCalls, 0);
  assert.deepEqual(messages, ["[checkout] CHECKOUT_HOST_ALLOWLIST_FAILED CHECKOUT_HOST_ALLOWLIST_RESPONSE_INVALID"]);
});

test("checkout record RPC failure classes are fixed and never expose response bodies", async () => {
  const recordFailures = [
    {
      name: "RPC timeout/transport exception",
      execute: async () => { throw new Error("private connection detail with cs_test_secret and https://private.invalid"); },
      expected: "RECORD_RPC_TRANSPORT_FAILURE",
    },
    {
      name: "RPC timeout",
      execute: async () => { const error = new Error("private timeout details"); error.name = "TimeoutError"; throw error; },
      expected: "RECORD_RPC_TIMEOUT",
    },
    {
      name: "permission denied",
      execute: async () => Response.json({ message: "secret body must not be logged" }, { status: 403 }),
      expected: "RECORD_RPC_PERMISSION_FAILURE",
    },
    {
      name: "generic HTTP failure",
      execute: async () => Response.json({ message: "private gateway body" }, { status: 503 }),
      expected: "RECORD_RPC_HTTP_FAILURE",
    },
    {
      name: "database URL rejection",
      execute: async () => Response.json({ code: "P0001", message: "INVALID_CHECKOUT_SESSION", detail: "raw database detail" }, { status: 500 }),
      expected: "RECORD_SQL_INVALID_SESSION",
    },
    {
      name: "database generic failure",
      execute: async () => Response.json({ code: "P0001", message: "private database text" }, { status: 500 }),
      expected: "RECORD_RPC_DATABASE_FAILURE",
    },
    {
      name: "SQLSTATE is distinguished from HTTP gateway failure",
      execute: async () => Response.json({ code: "23505", message: "private constraint detail" }, { status: 400 }),
      expected: "RECORD_RPC_DATABASE_FAILURE",
    },
    {
      name: "non-error property names cannot become log diagnostics",
      execute: async () => Response.json({ code: "P0001", message: "toString" }, { status: 500 }),
      expected: "RECORD_RPC_DATABASE_FAILURE",
    },
    {
      name: "empty successful response",
      execute: async () => Response.json(null),
      expected: "RECORD_RPC_EMPTY_RESPONSE",
    },
    {
      name: "unexpected successful state",
      execute: async () => Response.json({ state: "secret-unexpected-state" }),
      expected: "RECORD_RPC_UNEXPECTED_STATE",
    },
  ];

  for (const failure of recordFailures) {
    const attemptId = "5c8c89d2-1000-4f6e-8db2-2bda904b5710";
    const { response, messages } = await invokeWithCapturedErrors(async (input, init = {}) => {
      const url = String(input);
      if (url.includes("begin_amuhon_order_checkout_v2")) return Response.json({
        state: "create_session", attemptId, pageCount: 24, amountYen: 1980, pricingVersion: "legacy-v1", currency: "JPY", attemptStartedAt: new Date().toISOString(), livemode: false,
      });
      if (url === "https://api.stripe.com/v1/checkout/sessions") {
        const expiresAt = Number(new URLSearchParams(String(init.body)).get("expires_at"));
        return Response.json(validSessionResponse(attemptId, expiresAt));
      }
      if (url.includes("record_amuhon_order_checkout_session_v2")) return failure.execute();
      throw new Error("unexpected request");
    });
    assert.equal(response.status, 503, failure.name);
    assert.deepEqual(messages, [`[checkout] CHECKOUT_SESSION_RECORD_FAILED ${failure.expected}`], failure.name);
    assert.doesNotMatch(messages.join(" "), /https?:|cs_test_|private|secret|database|0123456789|d9d71ea0/, failure.name);
  }
});

test("a record failure retry reuses the same Stripe idempotency request and Session", async () => {
  const attemptId = "5c8c89d2-1000-4f6e-8db2-2bda904b5710";
  const startedAt = new Date(Date.now() - 1000).toISOString();
  const requestBodies = [];
  const idempotencyKeys = [];
  let recordCalls = 0;
  const mockFetch = async (input, init = {}) => {
    const url = String(input);
    if (url.includes("begin_amuhon_order_checkout_v2")) return Response.json({
      state: "create_session", attemptId, pageCount: 24, amountYen: 1980, pricingVersion: "legacy-v1", currency: "JPY", attemptStartedAt: startedAt, livemode: false,
    });
    if (url === "https://api.stripe.com/v1/checkout/sessions") {
      requestBodies.push(String(init.body));
      idempotencyKeys.push(init.headers["Idempotency-Key"]);
      const expiresAt = Number(new URLSearchParams(String(init.body)).get("expires_at"));
      return Response.json(validSessionResponse(attemptId, expiresAt));
    }
    if (url.includes("record_amuhon_order_checkout_session_v2")) {
      recordCalls += 1;
      if (recordCalls === 1) return Response.json({ code: "P0001", message: "private database detail" }, { status: 500 });
      return Response.json({ state: "recorded" });
    }
    throw new Error("unexpected request");
  };

  const first = await invokeWithCapturedErrors(mockFetch);
  const second = await invokeWithCapturedErrors(mockFetch);
  assert.equal(first.response.status, 503);
  assert.deepEqual(first.messages, ["[checkout] CHECKOUT_SESSION_RECORD_FAILED RECORD_RPC_DATABASE_FAILURE"]);
  assert.equal(second.response.status, 200);
  assert.deepEqual(await second.response.json(), { checkoutUrl: CHECKOUT_URL, checkoutHost: "checkout.stripe.com" });
  assert.equal(recordCalls, 2);
  assert.equal(requestBodies.length, 2);
  assert.equal(requestBodies[0], requestBodies[1]);
  assert.equal(idempotencyKeys[0], idempotencyKeys[1]);
  assert.doesNotMatch(first.messages.join(" "), /private|cs_test_|https?:|d9d71ea0/);
});

test("a webhook payment committed before record RPC returns alreadyPaid without redirecting", async () => {
  const attemptId = "5c8c89d2-1000-4f6e-8db2-2bda904b5710";
  const response = await invoke(async (input, init = {}) => {
    const url = String(input);
    if (url.includes("begin_amuhon_order_checkout_v2")) return Response.json({
      state: "create_session", attemptId, pageCount: 24, amountYen: 1980, pricingVersion: "legacy-v1", currency: "JPY", attemptStartedAt: new Date(Date.now() - 1000).toISOString(), livemode: false,
    });
    if (url === "https://api.stripe.com/v1/checkout/sessions") {
      const expiresAt = Number(new URLSearchParams(String(init.body)).get("expires_at"));
      return Response.json(validSessionResponse(attemptId, expiresAt));
    }
    if (url.includes("record_amuhon_order_checkout_session_v2")) return Response.json({ state: "paid" });
    throw new Error("unexpected request");
  });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { alreadyPaid: true });
});

test("uncertain or expired checkout attempts stop before creating a replacement Session", async () => {
  for (const message of ["CHECKOUT_SESSION_UNCERTAIN_REVIEW_REQUIRED", "CHECKOUT_SESSION_EXPIRED_REVIEW_REQUIRED"]) {
    let stripeCalls = 0;
    const response = await invoke(async (input) => {
      if (String(input).includes("begin_amuhon_order_checkout_v2")) return Response.json({ message }, { status: 409 });
      if (String(input).startsWith("https://api.stripe.com/")) stripeCalls += 1;
      throw new Error("replacement must not be created");
    });
    assert.equal(response.status, 409, message);
    assert.equal(stripeCalls, 0, message);
  }
});

test("status endpoint requires the order capability and returns only payment-safe fields", async () => {
  const originalFetch = globalThis.fetch;
  setTestEnv();
  let rpcArgs;
  globalThis.fetch = async (input, init) => {
    assert.match(String(input), /get_amuhon_order_checkout_status$/);
    rpcArgs = JSON.parse(String(init.body));
    return Response.json({ orderId: ORDER_ID, status: "ready_for_payment", pageCount: 24, pricingVersion: "legacy-v1", filesVerified: true,
      quotedAmountYen: 1980, amountYen: 1980, currency: "JPY", priceConsistent: true, canCheckout: true, checkoutState: "not_started",
      livemode: false,
      customer: { email: "must-not-escape@example.test" } });
  };
  try {
    const response = await statusGet(new Request(`https://app.test/api/orders/${ORDER_ID}/status`, { headers: { Cookie: COOKIE } }), {
      params: Promise.resolve({ id: ORDER_ID }),
    });
    const result = await response.json();
    assert.equal(response.status, 200);
    assert.equal(rpcArgs.p_order_id, ORDER_ID);
    assert.match(rpcArgs.p_upload_token_hash, /^[a-f0-9]{64}$/);
    assert.equal(result.quotedAmountYen, 1980);
    assert.equal(result.pricingVersion, "legacy-v1");
    assert.equal(result.livemode, false);
    assert.equal("customer" in result, false);
  } finally { globalThis.fetch = originalFetch; }
});

function preprintCheckout(t, options={}) {
  setTestEnv();
  const account="acct_fixture";
  Object.assign(process.env,{AMUHON_PREPRINT:"1",NEXT_PUBLIC_AMUHON_PREPRINT:"1",
    AMUHON_PRIVATE_DEMO:"0",STRIPE_CHECKOUT_ACCOUNT_ID:account});
  const attemptId="35232975-19ff-4d57-81a5-129244168af3";
  const digest="d".repeat(64);
  const start=Date.now()-(options.age??1000);
  const expiresAtEpoch=Math.floor(start/1000)+3600;
  const base={orderId:ORDER_ID,attemptId,attemptStartedAt:new Date(start).toISOString(),
    pageCount:24,amountYen:1480,pricingVersion:"20261213-v1",currency:"JPY",livemode:false,
    requestVersion:3,editionDigest:digest,expiresAtEpoch};
  const session=validSessionResponse(attemptId,expiresAtEpoch,{amount_total:1480,
    payment_status:"unpaid",payment_intent:options.noIntent?null:"pi_fixture",
    metadata:{order_id:ORDER_ID,checkout_attempt_id:attemptId,edition_digest:digest,pricing_version:base.pricingVersion}});
  const state={posts:[],records:[],claims:[],begins:[],reads:0,unexpected:[],stored:false,busy:false};
  t.mock.method(globalThis,"fetch",async(input,init)=>{
    const url=String(input);
    if(url.startsWith("https://mock-project.supabase.co/rest/v1/rpc/")){
      const args=JSON.parse(init.body);
      switch(url.split("/").at(-1)){
        case "amuhon_preprint_status":return Response.json({state:options.proof??"ready",deliveryConfirmed:true,digest});
        case "amuhon_resume_context":
          if(options.resume) return Response.json({state:options.resume});
          if(options.legacy) return Response.json({state:"legacy"});
          if(state.stored || options.expired) return Response.json({
            state:"tracked",orderId:ORDER_ID,price:base.pricingVersion,digest,amount:1480,
            history:[{id:attemptId,session:options.expired?"cs_test_old":session.id,seq:1,
              account,state:"session",expiry:options.expired?expiresAtEpoch-7200:expiresAtEpoch,
              intent:options.expired?null:session.payment_intent}]});
          return Response.json({state:"ready"});
        case "amuhon_renew_checkout":
          state.renew=args;
          return Response.json({...base,state:"reserved"});
        case "check_amuhon_order_commercial_rights_v1":return Response.json({approved:!options.stopped});
        case "get_amuhon_order_rights_snapshot_v1":return Response.json({works:[LEGACY_ORDER_WORK]});
        case "get_amuhon_stripe_checkout_allowed_hosts_v1":return Response.json({hosts:["checkout.stripe.com"]});
        case "begin_amuhon_order_checkout_v3":
          state.begins.push(args);
          if(options.unauthorized) return Response.json({message:"ORDER_NOT_AUTHORIZED"},{status:403});
          if(options.legacy) return Response.json({message:"CHECKOUT_HISTORY_UNKNOWN"},{status:400});
          if(options.paid) return Response.json({state:"paid"});
          return Response.json(state.stored?{...base,state:"session_available",sessionId:session.id,checkoutUrl:session.url}:
            {...base,state:"reserved",...options.begin});
        case "get_amuhon_order_payment_reconciliation_v1":
          return Response.json({...base,status:"ready_for_payment",priceConsistent:true,filesVerified:true,
            sessionId:session.id,sessionExpiresAtEpoch:expiresAtEpoch});
        case "begin_amuhon_order_checkout_v2":
          if(!options.legacy) state.unexpected.push("downgrade");
          return Response.json({...base,state:"session_available",sessionId:session.id,checkoutUrl:session.url});
        case "claim_amuhon_checkout_dispatch": {
          state.claims.push(args);
          if(state.busy) return Response.json({state:"busy"});
          state.busy=true;
          return Response.json({...base,state:"create_session",generation:state.claims.length,
            dispatchUntil:new Date(Date.now()+60000).toISOString(),
            idempotencyKey:`amuhon-order-test-${ORDER_ID}-${attemptId}`,...options.grant});
        }
        case "record_amuhon_order_checkout_session_v3":
          state.records.push(args);
          if(options.failRecord && state.records.length===1) throw Error("mock offline");
          state.stored=true;
          if(options.lostCommit) throw Error("mock lost acknowledgement");
          return Response.json({state:"recorded",sessionId:session.id,checkoutUrl:session.url,livemode:false});
      }
    }
    if(url==="https://api.stripe.com/v1/account" && init.method==="GET")
      return Response.json({object:"account",id:options.account??account});
    if(url==="https://api.stripe.com/v1/checkout/sessions" && init.method==="POST"){
      state.posts.push({key:init.headers["Idempotency-Key"],body:init.body.toString()});
      if(options.lost && state.posts.length===1) throw Error("mock lost response");
      return Response.json({...session,...options.response});
    }
      if(url==="https://api.stripe.com/v1/checkout/sessions/cs_test_old" && init.method==="GET")
        return Response.json({...session,id:"cs_test_old",status:"expired",expires_at:expiresAtEpoch-7200,
          payment_intent:null,...options.current});
      if(url==="https://api.stripe.com/v1/payment_intents/pi_fixture" && init.method==="GET")
        return Response.json({id:"pi_fixture",object:"payment_intent",livemode:false,status:"requires_payment_method",
          currency:"jpy",amount:1480,amount_received:0,metadata:session.metadata});
      if(url==="https://api.stripe.com/v1/checkout/sessions/"+session.id && init.method==="GET"){
      state.reads++;
      return Response.json({...session,...options.current});
    }
    state.unexpected.push("unexpected call");
    throw Error("unexpected mock request");
  });
  t.after(()=>assert.deepEqual(state.unexpected,[]));
  return {...{attemptId,account,digest},state,send:(opts)=>checkoutPost(request(opts),{params:Promise.resolve({id:ORDER_ID})})};
}

test("preprint reserves, claims and records the same edition and intent, reload reuses it",async t=>{
  const {state,send,account,attemptId,digest}=preprintCheckout(t);
  assert.equal((await send()).status,200);
  assert.equal((await send()).status,200);
  assert.equal(state.posts.length,1);
  assert.equal(state.reads,2);
  const [{body,key}]=state.posts;
  assert.equal(key,`amuhon-order-test-${ORDER_ID}-${attemptId}`);
  assert.equal(state.begins[0].p_account_id,account);
  assert.equal(state.claims[0].p_params_hash,createHash("sha256").update(body).digest("hex"));
  assert.equal(state.claims[0].p_checkout_attempt_id,attemptId);
  const params=new URLSearchParams(body);
  for(const prefix of ["metadata","payment_intent_data[metadata]"]){
    assert.equal(params.get(prefix+"[edition_digest]"),digest);
    assert.equal(params.get(prefix+"[checkout_attempt_id]"),attemptId);
  }
  assert.equal(state.records[0].p_intent_id,"pi_fixture");
  assert.equal(state.records[0].p_session_id,"cs_test_abc123");
  assert.equal(state.records[0].p_account_id,account);
});
test("preprint renews only after checking the expired session",async t=>{
  const {state,send}=preprintCheckout(t,{expired:true});
  assert.equal((await send()).status,200);
  assert.equal(state.posts.length,1);
  assert.deepEqual(state.renew.p_expired,[{session:"cs_test_old",intent:null,expiredUnpaid:true,canceledOrAbsent:true}]);
});
for(const opts of [{resume:"review"},{resume:"unknown"},{resume:"paid"},
  {expired:true,current:{status:"complete"}},{expired:true,current:{metadata:{}}}]){
  test("resume prevents a second charge "+JSON.stringify(opts),async t=>{
    const {state,send}=preprintCheckout(t,opts);
    const response=await send();
    if(opts.resume==="paid") assert.equal((await response.json()).alreadyPaid,true);
    else assert.equal(response.status,409);
    assert.equal(state.renew,undefined);
    assert.equal(state.posts.length+state.claims.length,0);
  });
}
test("preprint concurrent requests send once",async t=>{
  const {state,send}=preprintCheckout(t);
  assert.deepEqual((await Promise.all([send(),send()])).map(r=>r.status).sort(),[200,409]);
  assert.equal(state.posts.length,1);
});
for(const scenario of ["lost","failRecord","lostCommit"]){
  test("preprint safely recovers "+scenario,async t=>{
    const {state,send}=preprintCheckout(t,{[scenario]:true,noIntent:true});
    assert.equal((await send()).status,scenario==="lost"?502:503);
    state.busy=false; // mock lease elapsed
    assert.equal((await send()).status,200);
    assert.equal(state.posts.length,scenario==="lostCommit"?1:2);
    assert.deepEqual(state.posts[0],state.posts.at(-1));
    assert.equal(state.reads,scenario==="lostCommit"?2:1); // persisted history + final redirect check
    assert.equal(state.records.at(-1).p_intent_id,null);
  });
}
test("preprint never redirects to a cached open response after payment",async t=>{
  const {state,send}=preprintCheckout(t,{lost:true,current:{payment_status:"paid",status:"complete"}});
  assert.equal((await send()).status,502);
  state.busy=false;
  assert.notEqual((await send()).status,200);
  assert.equal(state.records.length,0);
});
test("preprint existing legacy session can reopen without dispatch",async t=>{
  const {state,send}=preprintCheckout(t,{legacy:true});
  assert.equal((await send()).status,200);
  assert.equal(state.posts.length+state.claims.length,0);
});
for(const [label,opts] of Object.entries({
  paid:{paid:true},blocked:{stopped:true},unverified:{proof:"failed"},wrongOwner:{unauthorized:true},
  wrongAccount:{account:"acct_wrong"},expired:{age:86400000},late:{age:1800000},
  edition:{begin:{editionDigest:"e".repeat(64)}},price:{begin:{pricingVersion:"legacy-v1"}},
  changedGrant:{grant:{pageCount:500}},changedKey:{grant:{idempotencyKey:"wrong"}},
  expiredGrant:{grant:{dispatchUntil:new Date(0).toISOString()}},review:{grant:{state:"review_required"}},
})){
  test("preprint refuses before Stripe creation: "+label,async t=>{
    const {send,state}=preprintCheckout(t,opts);
    assert.ok((await send()).status>=400);
    assert.equal(state.posts.length+state.records.length,0);
  });
}

test("test-only environment is restored", () => {
  for (const key of Object.keys(process.env)) if (!(key in originalEnv)) delete process.env[key];
  for (const [key, value] of Object.entries(originalEnv)) if (value === undefined) delete process.env[key]; else process.env[key] = value;
});
