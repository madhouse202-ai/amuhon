import { verifyStripeWebhookSignature } from "@/lib/stripe-webhook-signature";
import { applyPrivateSyntheticPayment, isPrivateSyntheticOrderFlowEnabled } from "@/lib/private-synthetic-order-flow";
import { privateDemoOrigin } from "@/lib/private-demo-order";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_EVENT_BYTES = 1_000_000;

async function readLimitedBody(request: Request): Promise<Uint8Array | null> {
  const declaredLength = Number(request.headers.get("content-length"));
  if (Number.isFinite(declaredLength) && declaredLength > MAX_EVENT_BYTES) return null;
  if (!request.body) return null;
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    while (true) {
      const item = await reader.read();
      if (item.done) break;
      length += item.value.byteLength;
      if (length > MAX_EVENT_BYTES) {
        await reader.cancel();
        return null;
      }
      chunks.push(item.value);
    }
  } finally { reader.releaseLock(); }
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  return bytes;
}

export async function POST(request: Request) {
  const secret = process.env.STRIPE_WEBHOOK_SECRET;
  if (!isPrivateSyntheticOrderFlowEnabled() || !privateDemoOrigin(request, false) || !secret?.startsWith("whsec_")) {
    return new Response(null, { status: 404, headers: { "Cache-Control": "no-store" } });
  }
  const raw = await readLimitedBody(request).catch(() => null);
  if (!raw || raw.byteLength === 0 || !verifyStripeWebhookSignature(raw, request.headers.get("stripe-signature"), secret)) {
    return new Response(null, { status: 400, headers: { "Cache-Control": "no-store" } });
  }
  let event: unknown;
  try { event = JSON.parse(new TextDecoder().decode(raw)); } catch {
    return new Response(null, { status: 400, headers: { "Cache-Control": "no-store" } });
  }
  if (!event || typeof event !== "object" || Array.isArray(event)) {
    return new Response(null, { status: 400, headers: { "Cache-Control": "no-store" } });
  }
  const record = event as Record<string, unknown>;
  if (record.livemode !== false || record.type !== "checkout.session.completed") {
    return new Response(null, { status: record.livemode === false ? 200 : 400, headers: { "Cache-Control": "no-store" } });
  }
  try {
    await applyPrivateSyntheticPayment(record);
    return new Response(null, { status: 200, headers: { "Cache-Control": "no-store" } });
  } catch {
    return new Response(null, { status: 500, headers: { "Cache-Control": "no-store" } });
  }
}
