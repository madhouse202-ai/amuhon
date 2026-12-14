import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";

import {
  isPrivateSyntheticOrderFlowWithinOwnerOnlyWindow,
  parsePrivateSyntheticOrderInput,
  privateSyntheticPriceInvariant,
} from "../lib/private-synthetic-order-flow-contract.ts";
import { PRIVATE_SYNTHETIC_WORKS } from "../lib/private-synthetic-order-fixtures.ts";
import { CURRENT_ORDER_PRICE_VERSION, quoteOrderPrice } from "../lib/order-pricing.ts";
import { buildPrivateSyntheticOrderAssets } from "../lib/private-synthetic-order-assets.ts";
import { validateBodyPdf, validateCoverPng } from "../lib/order-assets.ts";
import { calculateCoverLayout } from "../lib/production.ts";

const validEnv = {
  NODE_ENV: "development",
  AMUHON_PRIVATE_DEMO: "1",
  AMUHON_PRIVATE_SYNTHETIC_FLOW: "1",
  STRIPE_MODE: "test",
  STRIPE_SECRET_KEY: "sk_test_synthetic_fixture",
  SUPABASE_SECRET_KEY: "sb_secret_synthetic_fixture",
  SUPABASE_URL: "https://ahxnmkuvdpzctcwcyadl.supabase.co",
  NEXT_PUBLIC_SUPABASE_URL: "https://ahxnmkuvdpzctcwcyadl.supabase.co",
  ORDER_APP_ORIGIN: "http://localhost:3000",
};

test("synthetic flow requires local development, exact staging, private opt-in, and Stripe test mode", () => {
  assert.equal(isPrivateSyntheticOrderFlowWithinOwnerOnlyWindow(validEnv, new Date("2026-12-14T00:00:00Z")), true);
  for (const change of [
    { NODE_ENV: "production" }, { AMUHON_PRIVATE_DEMO: "0" }, { AMUHON_PRIVATE_SYNTHETIC_FLOW: "0" },
    { STRIPE_MODE: "live", STRIPE_SECRET_KEY: "sk_live_example" }, { SUPABASE_URL: "https://production.supabase.co" },
    { NEXT_PUBLIC_SUPABASE_URL: "https://ahxnmkuvdpzctcwcyadl.supabase.co.evil.example" },
    { ORDER_APP_ORIGIN: "https://amuhon.jp" }, { SUPABASE_SECRET_KEY: "service_role_jwt" },
  ]) assert.equal(isPrivateSyntheticOrderFlowWithinOwnerOnlyWindow({ ...validEnv, ...change }, new Date("2026-12-14T00:00:00Z")), false);
  assert.equal(isPrivateSyntheticOrderFlowWithinOwnerOnlyWindow(validEnv, new Date("2026-12-26T00:00:00Z")), false);
});

test("synthetic input accepts only fixed fictional works and bounded order fields", () => {
  const base = {
    idempotencyKey: "123e4567-e89b-42d3-a456-426614174000",
    title: "Synthetic Test Book", editor: "Synthetic Operator", pageCount: 24, coverColor: "green",
    workIds: [PRIVATE_SYNTHETIC_WORKS[0].id],
  };
  assert.deepEqual(parsePrivateSyntheticOrderInput(base), base);
  assert.equal(parsePrivateSyntheticOrderInput({ ...base, workIds: ["123456"] }), null);
  assert.equal(parsePrivateSyntheticOrderInput({ ...base, pageCount: 23 }), null);
  assert.equal(parsePrivateSyntheticOrderInput({ ...base, pageCount: 501 }), null);
  assert.equal(parsePrivateSyntheticOrderInput({ ...base, pageCount: 25 }), null);
  assert.equal(parsePrivateSyntheticOrderInput({ ...base, recipientEmail: "someone@example.test" }), null);
  assert.equal(parsePrivateSyntheticOrderInput({ ...base, bodyText: "arbitrary text" }), null);
  assert.equal(parsePrivateSyntheticOrderInput({ ...base, workIds: [base.workIds[0], base.workIds[0]] }), null);
  assert.ok(PRIVATE_SYNTHETIC_WORKS.every((work) => work.author.includes("(fictional)")));
});

test("staging price version guard matches every current band and rejects legacy versions", () => {
  const ranges = [[24, 50, 1480], [51, 100, 1980], [101, 150, 2280], [151, 200, 2580], [201, 250, 2880],
    [251, 300, 3180], [301, 350, 3680], [351, 400, 4180], [401, 450, 4480], [451, 500, 4780]];
  for (const [min, max, amount] of ranges) {
    for (const pages of [min, max]) {
      assert.equal(quoteOrderPrice(pages)?.amountYen, amount);
      assert.equal(privateSyntheticPriceInvariant(pages, CURRENT_ORDER_PRICE_VERSION, amount), true);
      assert.equal(privateSyntheticPriceInvariant(pages, "legacy-v1", amount), false);
    }
  }
});

test("fictional body PDF and color cover validate at the short and 500-page bounds", async () => {
  for (const pageCount of [24, 500]) {
    const input = {
      idempotencyKey: "123e4567-e89b-42d3-a456-426614174000",
      title: "Synthetic Test Book", editor: "Synthetic Operator", pageCount, coverColor: "green",
      workIds: [PRIVATE_SYNTHETIC_WORKS[0].id, PRIVATE_SYNTHETIC_WORKS[1].id],
    };
    const assets = await buildPrivateSyntheticOrderAssets(input);
    const [pdf, cover] = await Promise.all([validateBodyPdf(assets.bodyPdf), validateCoverPng(assets.coverPng, pageCount)]);
    const expectedCover = calculateCoverLayout(pageCount);
    assert.equal(pdf.pageCount, pageCount);
    assert.equal(cover.width, expectedCover?.pixelWidth);
    assert.equal(cover.height, expectedCover?.pixelHeight);
    assert.ok(assets.bodyPdf.byteLength > 100);
  }
});

test("synthetic migration is RLS-private and cannot reach commercial orders or notification outboxes", async () => {
  const sql = await readFile(new URL("../supabase/migrations/20261213233443_private_synthetic_order_flow_tests.sql", import.meta.url), "utf8");
  assert.match(sql, /alter table public\.amuhon_private_synthetic_order_flow_tests enable row level security/i);
  assert.match(sql, /revoke all on public\.amuhon_private_synthetic_order_flow_tests from public, anon, authenticated, service_role/i);
  assert.match(sql, /grant select, insert, update on public\.amuhon_private_synthetic_order_flow_tests to service_role/i);
  assert.match(sql, /grant execute on function public\.apply_amuhon_private_synthetic_order_test_payment_v1[^;]+to service_role/i);
  assert.match(sql, /grant execute on function public\.mark_private_synthetic_notice_capture_v1[^;]+to service_role/i);
  assert.doesNotMatch(sql, /public\.amuhon_orders|public\.amuhon_(customer_order_notifications|order_paid_notifications)|supabase_storage/i);
  assert.match(sql, /p_livemode is distinct from false/i);
  assert.match(sql, /price_version|pricing_version/i);
});

test("webhook capture uses a local non-deliverable inbox and never calls an external mail provider", async () => {
  const implementation = await readFile(new URL("../lib/private-synthetic-order-flow.ts", import.meta.url), "utf8");
  const route = await readFile(new URL("../app/api/private-synthetic-order-flow/webhook/route.ts", import.meta.url), "utf8");
  assert.match(implementation, /buyer@amuhon-test\.invalid/);
  assert.match(implementation, /operator@amuhon-test\.invalid/);
  assert.match(implementation, /createOrderPaidEmailPayload/);
  assert.match(implementation, /createCustomerOrderEmailPayload/);
  assert.match(implementation, /mailInbox\.set/);
  assert.match(implementation, /EXPECTED_STRIPE_SANDBOX_NAME = "編む本サンドボックス"/);
  assert.match(implementation, /stripeAccount = await stripeRequest\("account"\)/);
  assert.doesNotMatch(implementation, /api\.resend\.com|runPaidNotificationWorkerOnce|amuhon_order_paid_notifications|amuhon_customer_order_notifications/);
  assert.match(route, /verifyStripeWebhookSignature/);
  assert.match(route, /privateDemoOrigin\(request, false\)/);
});

test("only the private-synthetic webhook runner points to the isolated receiver", async () => {
  const source = await readFile(new URL("../scripts/dev-stripe-webhook.mjs", import.meta.url), "utf8");
  assert.match(source, /LOCAL_SYNTHETIC_WEBHOOK_TARGET = "http:\/\/localhost:3000\/api\/private-synthetic-order-flow\/webhook"/);
  assert.match(source, /--private-synthetic/);
  assert.match(source, /classifyStripeCliIdentity\(whoami, account\.id\)/);
  assert.match(source, /accountId === expectedAccountId/);
});

test("Checkout returns to the implemented synthetic order screen and restores the same order", async () => {
  const implementation = await readFile(new URL("../lib/private-synthetic-order-flow.ts", import.meta.url), "utf8");
  const page = await readFile(new URL("../app/private-synthetic-test/page.tsx", import.meta.url), "utf8");
  const client = await readFile(new URL("../app/private-synthetic-test/client.tsx", import.meta.url), "utf8");
  assert.match(implementation, /success_url: `\$\{origin\}\/private-synthetic-test\?order_id=/);
  assert.doesNotMatch(implementation, /\/private-synthetic-test\/result/);
  assert.match(page, /PrivateSyntheticTestClient/);
  assert.match(client, /get\("order_id"\)/);
});

test("paid screen serializes inbox refresh and derives the count and rows from one snapshot", async () => {
  const client = await readFile(new URL("../app/private-synthetic-test/client.tsx", import.meta.url), "utf8");
  assert.match(client, /if \(refreshInFlight\.current\) return;/);
  assert.match(client, /await refresh\(orderId\)/);
  assert.doesNotMatch(client, /setInterval\(/);
  assert.match(client, /messages\.length < current\.messages\.length/);
  assert.equal((client.match(/AbortSignal\.timeout\(10_000\)/g) ?? []).length, 2);
  assert.match(client, /timer = window\.setTimeout\(\(\) => void poll\(\), 2500\)/);
  assert.match(client, /通知受信箱：\$\{inbox\.messages\.length\}件/);
  assert.match(client, /inbox\.messages\.map\(/);
  assert.match(client, /確認中（現在表示 \$\{inbox\.messages\.length\}件）/);
});
