import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { createSupabasePdfRenderQueueAdapter } from "../lib/pdf-render-queue-supabase.ts";
import { createPrivateStagingNotificationCaptureQueue } from "../lib/private-staging-notification-capture-supabase.ts";
import { createPrivateStagingNotificationCapture } from "../lib/private-staging-notification-capture.ts";
import {
  createCustomerOrderEmailPayload,
  createOrderPaidEmailPayload,
  resolveCustomerOrderNotificationConfig,
  sendCustomerOrderEmail,
} from "../lib/order-paid-notification.ts";
import { runPaidNotificationWorkerOnce } from "../lib/order-paid-notification-worker.ts";

const ORDER_ID = "54f81d59-76a8-47a0-9f57-9d9a9c3d22b8";
const OTHER_ORDER_ID = "f3b09c42-1944-4d55-80fc-0f3e793f6157";
const LEASE_ID = "e27205c2-ff9a-4b45-a2e7-29c462af70e4";
const PROJECT_REF = "ahxnmkuvdpzctcwcyadl";
const SECRET_KEY = "sb_secret_test_only";
const bookSnapshot = {
  title: "合成注文の確認本",
  editor: "本人限定テスト",
  coverStyle: "botanical",
  coverColor: "green",
  productionLayoutVersion: "a6-perfect-binding-2-v2",
  editorNotes: { schemaVersion: 1, introduction: "前書き合成データ", closing: null },
  works: [{ id: "000015", title: "試験作品", author: "試験作家", sourceSha256: "a".repeat(64) }],
};
const claimedPdf = {
  orderId: ORDER_ID,
  leaseId: LEASE_ID,
  leaseExpiresAt: "2030-01-01T00:15:00.000Z",
  attemptCount: 1,
  expectedBodyPdfPageCount: 120,
  bookSnapshot,
};
const stagingWorkerEnv = () => ({
  NODE_ENV: "production",
  AMUHON_PRIVATE_STAGING_WORKER_ENABLED: "true",
  AMUHON_PRIVATE_STAGING_NOTIFICATION_CAPTURE_ONLY: "true",
  AMUHON_PDF_QUEUE_PROJECT_REF: PROJECT_REF,
  AMUHON_NOTIFICATION_QUEUE_PROJECT_REF: PROJECT_REF,
  SUPABASE_URL: `https://${PROJECT_REF}.supabase.co`,
  SUPABASE_SECRET_KEY: SECRET_KEY,
});

test("private PDF adapter is staging-pinned and requests only the explicit order", async () => {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url: String(url), init });
    if (String(url).includes("claim_amuhon_private_staging_order_pdf_render_job_v1")) return Response.json(claimedPdf);
    if (String(url).includes("complete_amuhon_private_staging_order_pdf_render_job_v1")) return Response.json({ state: "succeeded" });
    if (String(url).includes("fail_amuhon_private_staging_order_pdf_render_job_v1")) return Response.json(true);
    return new Response(null, { status: 200 });
  };
  const adapter = createSupabasePdfRenderQueueAdapter(stagingWorkerEnv(), fetchImpl, { privateStagingOrderId: ORDER_ID });
  assert.deepEqual(await adapter.claim(900), claimedPdf);
  await adapter.fail(ORDER_ID, LEASE_ID, "worker_unavailable");
  assert.equal(await adapter.complete({
    orderId: ORDER_ID,
    leaseId: LEASE_ID,
    bodyObjectKey: `${ORDER_ID}/${LEASE_ID}/body.pdf`,
    coverObjectKey: `${ORDER_ID}/${LEASE_ID}/cover.png`,
    bodyPdfPageCount: 120,
    bodyPdfSha256: "b".repeat(64),
    coverPngSha256: "c".repeat(64),
    bodyPdfSizeBytes: 1200,
    coverPngSizeBytes: 1300,
  }), "succeeded");
  await adapter.putIfAbsent({ key: `${ORDER_ID}/${LEASE_ID}/body.pdf`, bytes: Buffer.from("pdf"), contentType: "application/pdf" });
  await adapter.removeIfPresent({ key: `${ORDER_ID}/${LEASE_ID}/body.pdf` });

  const rpcCalls = calls.filter((call) => call.url.includes("/rest/v1/rpc/"));
  assert.deepEqual(rpcCalls.map((call) => new URL(call.url).pathname.split("/").at(-1)), [
    "claim_amuhon_private_staging_order_pdf_render_job_v1",
    "fail_amuhon_private_staging_order_pdf_render_job_v1",
    "complete_amuhon_private_staging_order_pdf_render_job_v1",
  ]);
  assert.equal(JSON.parse(rpcCalls[0].init.body).p_order_id, ORDER_ID);
  assert.equal(JSON.parse(rpcCalls[1].init.body).p_order_id, ORDER_ID);
  assert.equal(JSON.parse(rpcCalls[2].init.body).p_order_id, ORDER_ID);
  for (const call of calls) {
    assert.equal(new Headers(call.init.headers).get("apikey"), SECRET_KEY);
    assert.equal(new Headers(call.init.headers).has("authorization"), false);
  }
});

test("private PDF adapter rejects non-staging configuration and cross-order objects before network access", async () => {
  let calls = 0;
  const fetchImpl = async () => { calls += 1; return Response.json(null); };
  for (const env of [
    { ...stagingWorkerEnv(), AMUHON_PRIVATE_STAGING_WORKER_ENABLED: "false" },
    { ...stagingWorkerEnv(), SUPABASE_URL: "https://other-project.supabase.co" },
    { ...stagingWorkerEnv(), NODE_ENV: "development" },
  ]) {
    assert.throws(() => createSupabasePdfRenderQueueAdapter(env, fetchImpl, { privateStagingOrderId: ORDER_ID }), /pdf_render_queue_adapter_error/);
  }
  const adapter = createSupabasePdfRenderQueueAdapter(stagingWorkerEnv(), fetchImpl, { privateStagingOrderId: ORDER_ID });
  await assert.rejects(adapter.removeIfPresent({ key: `${OTHER_ORDER_ID}/${LEASE_ID}/body.pdf` }), /pdf_render_queue_adapter_error/);
  await assert.rejects(adapter.fail(OTHER_ORDER_ID, LEASE_ID, "worker_unavailable"), /pdf_render_queue_adapter_error/);
  assert.equal(calls, 0);
});

test("private notification capture uses the normal operator template without making a network request", async () => {
  const capture = createPrivateStagingNotificationCapture();
  const order = {
    id: ORDER_ID,
    orderNumber: "AMU-20261217-54F81D59",
    title: "合成テスト本",
    pageCount: 120,
    amountYen: 2280,
  };
  const first = await capture(order);
  const second = await capture(order);
  assert.equal(first.ok, true);
  assert.equal(first.emailId, second.emailId);
  assert.match(first.emailId, /^[a-f0-9]{64}$/);
  const expectedPayload = createOrderPaidEmailPayload(order, { apiKey: "capture-only", appOrigin: null });
  assert.deepEqual(expectedPayload.to, ["amuhon.jp@gmail.com"]);
  assert.equal(first.emailId, createHash("sha256").update(JSON.stringify({
    from: expectedPayload.from,
    to: expectedPayload.to,
    subject: expectedPayload.subject,
    text: expectedPayload.text,
    html: expectedPayload.html,
    idempotencyKey: expectedPayload.idempotencyKey,
  })).digest("hex"));
});

test("private notification worker captures one template and does not repeat after completion", async () => {
  let captured = false;
  let sendCount = 0;
  const order = {
    id: ORDER_ID,
    orderNumber: "AMU-20261217-54F81D59",
    title: "合成テスト本",
    pageCount: 120,
    amountYen: 2280,
  };
  const queue = {
    async claimNext() {
      return captured ? { state: "idle" } : { state: "claimed", notificationType: "operator_paid", order, leaseId: LEASE_ID };
    },
    async complete() { captured = true; return true; },
    async fail() { return "lease_lost"; },
  };
  const capture = createPrivateStagingNotificationCapture();
  const send = async (target) => { sendCount += 1; return capture(target); };
  const input = { queue, config: { apiKey: "capture-only", appOrigin: null }, customerConfig: null, send };
  assert.deepEqual(await runPaidNotificationWorkerOnce(input), { state: "sent" });
  assert.deepEqual(await runPaidNotificationWorkerOnce(input), { state: "idle" });
  assert.equal(sendCount, 1);
});

test("staging customer-notification allowlist blocks unapproved recipients before sending", async () => {
  const config = resolveCustomerOrderNotificationConfig({
    RESEND_API_KEY: "re_test_only_mock_key_12345678",
    AMUHON_CUSTOMER_NOTIFICATION_MODE: "staging",
    AMUHON_STAGING_CUSTOMER_EMAIL_ALLOWLIST: "owner@example.test",
    SUPABASE_URL: `https://${PROJECT_REF}.supabase.co`,
  });
  assert.ok(config);
  const order = {
    id: ORDER_ID,
    orderNumber: "AMU-20261217-54F81D59",
    title: "合成テスト本",
    amountYen: 2280,
    recipientEmail: "other@example.test",
  };
  let requests = 0;
  const sentRequests = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (_url, init) => {
    requests += 1;
    sentRequests.push(init);
    return Response.json({ id: "mock-email-id" });
  };
  try {
    const blocked = await sendCustomerOrderEmail("order_confirmed", order, config);
    assert.deepEqual(blocked, { ok: false, errorCode: "customer_recipient_not_allowlisted" });
    assert.equal(requests, 0);

    const allowedOrder = { ...order, recipientEmail: "owner@example.test" };
    const allowed = await sendCustomerOrderEmail("order_confirmed", allowedOrder, config);
    assert.deepEqual(allowed, { ok: true, emailId: "mock-email-id" });
    assert.equal(requests, 1);
    assert.equal(new Headers(sentRequests[0].headers).get("Idempotency-Key"),
      createCustomerOrderEmailPayload("order_confirmed", allowedOrder).idempotencyKey);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("private notification capture queue is pinned to one paid test order and persists only the fingerprint", async () => {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url: String(url), init });
    if (String(url).includes("claim_amuhon_private_staging_notification_capture_v1")) {
      return Response.json({
        state: "claimed", notificationType: "operator_paid", leaseId: LEASE_ID,
        orderId: ORDER_ID, orderNumber: "AMU-20261217-54F81D59", title: "合成テスト本", pageCount: 120, amountYen: 2280,
      });
    }
    if (String(url).includes("complete_amuhon_private_staging_notification_capture_v1")) return Response.json({ state: "captured" });
    return Response.json({ state: "idle" });
  };
  const queue = createPrivateStagingNotificationCaptureQueue(ORDER_ID, stagingWorkerEnv(), fetchImpl);
  const claim = await queue.claimNext(90);
  assert.equal(claim.state, "claimed");
  assert.equal(claim.order.id, ORDER_ID);
  assert.equal(await queue.complete(ORDER_ID, LEASE_ID, "d".repeat(64), "operator_paid"), true);
  const claimRpc = calls.find((call) => call.url.includes("claim_amuhon_private"));
  const completeRpc = calls.find((call) => call.url.includes("complete_amuhon_private"));
  assert.equal(JSON.parse(claimRpc.init.body).p_order_id, ORDER_ID);
  assert.equal(JSON.parse(completeRpc.init.body).p_order_id, ORDER_ID);
  assert.equal(JSON.parse(completeRpc.init.body).p_payload_sha256, "d".repeat(64));
  assert.doesNotMatch(JSON.stringify(completeRpc.init.body), /合成テスト本|owner@example/);
});

test("private-worker migration extends only the existing private table and restricts RPC execution", async () => {
  const sql = await readFile(new URL("../supabase/migrations/20261217000100_private_staging_order_worker_bridge.sql", import.meta.url), "utf8");
  assert.match(sql, /alter table public\.amuhon_private_staging_order_flow_tests/i);
  assert.doesNotMatch(sql, /create\s+table/i);
  assert.doesNotMatch(sql, /public\.amuhon_orders|public\.amuhon_order_pdf_render_jobs|public\.amuhon_order_paid_notifications/i);
  assert.match(sql, /status <> 'assets_ready' or target\.paid_at is null/i);
  assert.match(sql, /stripe_checkout_session_id !~ '\^cs_test_/i);
  assert.match(sql, /stripe_livemode is distinct from false/i);
  assert.match(sql, /worker_snapshot_sha256 <> public\._amuhon_private_staging_worker_snapshot_sha256_v1/i);
  assert.match(sql, /_amuhon_private_staging_worker_scope_blocked_v1/i);
  assert.match(sql, /source_manifest ->> 'notifications' <> 'suppressed'/i);
  assert.match(sql, /privateTestScope' ->> 'privateOnly' is distinct from 'true'/i);
  assert.match(sql, /privateTestScope' ->> 'commercialAuthorization' is distinct from 'none'/i);
  assert.match(sql, /create trigger amuhon_private_staging_worker_snapshot_immutable/i);
  assert.match(sql, /raise exception 'PRIVATE_WORKER_SNAPSHOT_IMMUTABLE'/i);
  assert.match(sql, /worker_snapshot_sha256 is not null and worker_snapshot_sha256 ~/i);
  assert.match(sql, /pdf_worker_body_size_bytes is not null and pdf_worker_body_size_bytes between/i);
  assert.match(sql, /from public, anon, authenticated, service_role/i);
  assert.match(sql, /grant execute on function public\.request_amuhon_private_staging_worker_v1[\s\S]*?to service_role/i);
  assert.doesNotMatch(sql, /resend|api\.stripe\.com|stripe_secret_key/i);
});

test("full-A private staging scope reads effective ledger candidates and rechecks worker snapshots", async () => {
  const sql = await readFile(new URL("../supabase/migrations/20261217074307_private_staging_full_a_candidate_scope.sql", import.meta.url), "utf8");
  assert.match(sql, /create or replace function public\.get_amuhon_private_staging_a_rights_candidates_v1\(\s*p_work_ids text\[\] default null/i);
  assert.match(sql, /security definer[\s\S]*?set search_path = ''/i);
  assert.match(sql, /manual\.import_id = work\.import_id and manual\.rights_facts_sha256 = work\.rights_facts_sha256[\s\S]*?then manual\.decision else work\.automatic_classification/i);
  assert.match(sql, /work\.effective_class = 'A'/i);
  assert.match(sql, /approval\.action in \('suspend', 'revoke'\)/i);
  assert.match(sql, /publication\.action = 'suspend'/i);
  assert.match(sql, /stop\.action = 'stop'/i);
  assert.match(sql, /get_private_demo_scope_current_decisions\(\)/i);
  assert.match(sql, /grant execute on function public\.get_amuhon_private_staging_a_rights_candidates_v1\(text\[\]\) to service_role/i);
  assert.match(sql, /create or replace function public\._amuhon_private_staging_worker_scope_blocked_v1\(p_book_snapshot jsonb\)/i);
  assert.match(sql, /workFactsSha256/i);
  assert.match(sql, /candidate_pairs := public\.get_amuhon_private_staging_a_rights_candidates_v1\(snapshot_ids\)/i);
  assert.match(sql, /candidate\.value ->> 1 = snapshot\.value -> 'catalogRights' ->> 'workFactsSha256'/i);
  assert.doesNotMatch(sql, /insert\s+into\s+public\.amuhon_aozora_rights_(?:approval|publication)_events/i);
  assert.doesNotMatch(sql, /create\s+table|alter\s+table/i);
  assert.doesNotMatch(sql, /policy_status\s*=\s*'active'|legal_review_status\s*=\s*'confirmed'/i);
});
