import { checkRefundEvents, refundEvents, refundReference } from "../../../../lib/refund-events.ts";
import { paymentEvidence } from "../../../../lib/stripe-paid-evidence.ts";
import { paymentEnvironmentMatches } from "../../../../lib/order-checkout-server.ts";
import { readStripeObject } from "../../../../lib/order-resume-server.ts";
import { serverPaymentRecords } from "../../../../lib/order-production-gate.ts";
import { verifyStripeWebhookSignature } from "../../../../lib/stripe-webhook-signature.ts";
import { callOrderRpc, getSupabaseServerConfig } from "../../../../lib/order-checkout-server.ts";
import { getStripeServerConfig, paymentAccount, paymentSigningSecret, isCheckoutSessionIdForMode } from "../../../../lib/stripe-mode.ts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_WEBHOOK_BYTES = 1_000_000;

function fail(status: number) {
  return Response.json({ received: false }, { status, headers: { "Cache-Control": "no-store" } });
}

function logNotificationCode(code: string) {
  // Only fixed diagnostic codes are allowed here; never include RPC or provider details.
  console.error(`[stripe-webhook] ${code}`);
}

function received() {
  return Response.json({ received: true }, { headers: { "Cache-Control": "no-store" } });
}

async function readLimitedBody(request: Request): Promise<Uint8Array | null> {
  const length = request.headers.get("content-length");
  if (length !== null) {
    const value = Number(length);
    if (!Number.isSafeInteger(value) || value < 0 || value > MAX_WEBHOOK_BYTES) return null;
  }
  if (!request.body) return null;
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  let timedOut = false;
  const timeout = setTimeout(() => {
    timedOut = true;
    void reader.cancel();
  }, 10_000);
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (timedOut) return null;
      if (done) break;
      total += value.byteLength;
      if (total > MAX_WEBHOOK_BYTES) {
        void reader.cancel();
        return null;
      }
      chunks.push(value);
    }
  } finally {
    clearTimeout(timeout);
    reader.releaseLock();
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  return bytes;
}

function isUuid(value: unknown): value is string {
  return typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}

export async function POST(request: Request) {
  if (!request.headers.get("content-type")?.toLowerCase().startsWith("application/json")) return fail(415);
  const stripe = getStripeServerConfig("webhook");
  const webhookSecret = paymentSigningSecret();
  if (!stripe || !webhookSecret || !webhookSecret.startsWith("whsec_")) return fail(503);
  const rawBody = await readLimitedBody(request);
  if (!rawBody || !verifyStripeWebhookSignature(rawBody, request.headers.get("stripe-signature"), webhookSecret)) return fail(400);

  let event: Record<string, unknown>;
  try {
    const parsed = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(rawBody)) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return fail(400);
    event = parsed as Record<string, unknown>;
  } catch {
    return fail(400);
  }
  if (typeof event.id !== "string" || !/^evt_[A-Za-z0-9]+$/.test(event.id) || event.livemode !== stripe.livemode) return fail(400);
  if (event.account !== undefined && (!paymentAccount() || event.account !== paymentAccount())) return fail(400);
  if (serverPaymentRecords()) {
    const config = getSupabaseServerConfig();
    if (!config || !await paymentEnvironmentMatches(config,paymentAccount(),stripe.livemode)) return fail(503);
  }
  if (typeof event.type==="string" && refundEvents.includes(event.type)) {
    if (!serverPaymentRecords()) return fail(503);
    const ref=refundReference(event,stripe.livemode);
    if (!ref) return fail(400);
    try {
      if (!await checkRefundEvents(null,ref)) return fail(503);
      return Response.json({received:true});
    } catch { return fail(503); }
  }
  if (serverPaymentRecords() && event.type === "charge.dispute.created") {
    const obj = (event.data as { object?: Record<string, unknown> })?.object;
    const yen = obj?.amount;
    if (!obj || obj.livemode !== stripe.livemode || obj.currency !== "jpy" ||
        typeof yen !== "number" || !Number.isSafeInteger(yen) || yen <= 0) return fail(400);
    const db = getSupabaseServerConfig();
    if (!db) return fail(503);
    const dispute = typeof obj.id === "string" && /^dp_[A-Za-z0-9]+$/.test(obj.id) ? obj.id : null;
    const intentId = (value: unknown) => typeof value === "string" && /^pi_[A-Za-z0-9]+$/.test(value) ? value : null;
    let intent = intentId(obj.payment_intent);
    const capture = (confirmed: boolean) => callOrderRpc(db, "amuhon_capture_dispute", {
      p_event: event.id, p_dispute: dispute, p_intent: intent, p_yen: yen,
      p_live: stripe.livemode, p_account_id: paymentAccount(), p_confirmed: confirmed,
    });
    try {
      // First commit a barrier even when the account or dispute lookup times out.
      const saved = await capture(false);
      if (!saved.ok || saved.data?.stored !== true) return fail(503);
      const identity = await readStripeObject("account",stripe.secretKey);
      if (identity?.object !== "account" || identity.id !== paymentAccount()) return fail(503);
      if (!intent && dispute) {
        const current = await readStripeObject("disputes/" + dispute, stripe.secretKey);
        if (current?.object !== "dispute" || current.id !== dispute || current.livemode !== stripe.livemode ||
            current.amount !== yen || current.currency !== "jpy") return fail(503);
        intent = intentId(current.payment_intent);
      }
      if (!intent) return fail(503);
      const result = await capture(true);
      if (!result.ok || result.data?.confirmed !== true) return fail(503);
      return Response.json({received:true});
    } catch { return fail(503); }
  }
  if (event.type !== "checkout.session.completed") {
    return Response.json({ received: true, ignored: true }, { headers: { "Cache-Control": "no-store" } });
  }
  const data = event.data && typeof event.data === "object" ? event.data as Record<string, unknown> : null;
  const session = data?.object && typeof data.object === "object" ? data.object as Record<string, unknown> : null;
  const metadata = session?.metadata && typeof session.metadata === "object" ? session.metadata as Record<string, unknown> : null;
  if (!session || !metadata || session.object !== "checkout.session" || session.livemode !== stripe.livemode || session.mode !== "payment" || session.payment_status !== "paid") return fail(400);
  const orderId = metadata.order_id;
  const attemptId = metadata.checkout_attempt_id;
  const sessionId = session.id;
  const paymentIntent = session.payment_intent;
  const amount = session.amount_total;
  const expiry = session.expires_at;
  if (!isUuid(orderId) || !isUuid(attemptId) || session.client_reference_id !== orderId ||
      !isCheckoutSessionIdForMode(sessionId, stripe.mode) ||
      typeof paymentIntent !== "string" || !/^pi_[A-Za-z0-9]+$/.test(paymentIntent) ||
      !Number.isSafeInteger(amount) || !Number.isSafeInteger(expiry) || session.currency !== "jpy") return fail(400);

  const supabase = getSupabaseServerConfig();
  if (!supabase) return fail(503);
  let paymentState: "paid" | "duplicate";
  try {
    const result = await callOrderRpc(supabase, "apply_amuhon_stripe_checkout_paid_v2", {
      ...await paymentEvidence(session, stripe.secretKey, event.account),
      p_event_id: event.id,
      p_event_type: event.type,
      p_order_id: orderId,
      p_checkout_attempt_id: attemptId,
      p_session_id: sessionId,
      p_session_expires_at_epoch: expiry,
      p_amount_total: amount,
      p_currency: session.currency,
      p_payment_intent_id: paymentIntent,
      p_livemode: stripe.livemode,
    });
    if (result.ok && result.data?.state === "review_required" && result.data.orderId === orderId) {
      return Response.json({ received: true }, { headers: { "Cache-Control": "no-store" } });
    }
    if (!result.ok || !result.data || !["paid", "duplicate"].includes(String(result.data.state))) return fail(500);
    paymentState = result.data.state as "paid" | "duplicate";
  } catch {
    return fail(500);
  }

  // The paid-state transition and outbox insert are atomic in Postgres. This
  // read-only check makes a missing trigger/migration visible to Stripe for a
  // safe webhook retry, while email delivery is handled by a separate worker.
  let notification: Awaited<ReturnType<typeof callOrderRpc>>;
  try {
    notification = await callOrderRpc(supabase, "get_amuhon_order_paid_notification_webhook_status_v1", {
      p_order_id: orderId,
    });
  } catch {
    logNotificationCode("NOTIFICATION_OUTBOX_VERIFY_FAILED");
    return fail(503);
  }
  if (!notification.ok || !notification.data || typeof notification.data.state !== "string") {
    logNotificationCode("NOTIFICATION_OUTBOX_VERIFY_FAILED");
    return fail(503);
  }
  const outboxState = notification.data.state;
  if (outboxState === "missing" && paymentState === "duplicate") return received();
  if (!["queued", "suppressed", "sending", "sent", "needs_review"].includes(outboxState)) {
    logNotificationCode("NOTIFICATION_OUTBOX_NOT_PERSISTED");
    return fail(503);
  }
  const customerState = notification.data.customerState;
  if (customerState === "missing" && paymentState === "duplicate") return received();
  if (typeof customerState !== "string" ||
      !["queued", "suppressed", "sending", "sent", "needs_review"].includes(customerState)) {
    logNotificationCode("CUSTOMER_NOTIFICATION_OUTBOX_NOT_PERSISTED");
    return fail(503);
  }
  return received();
}
