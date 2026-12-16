import {
  createSupabaseServiceHeaders,
  getSupabaseServiceCredential,
} from "./supabase-service-credential.ts";
import {
  isValidOrderPaidNotificationOrder,
  type OrderPaidNotificationOrder,
} from "./order-paid-notification.ts";
import type {
  PaidNotificationClaim,
  PaidNotificationQueue,
  PaidNotificationType,
} from "./order-paid-notification-queue-supabase.ts";

const PROJECT_REF = "ahxnmkuvdpzctcwcyadl";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SHA256 = /^[a-f0-9]{64}$/;
const ORDER_NUMBER = /^AMU-\d{8}-[0-9A-F]{8}$/;

type Environment = Record<string, string | undefined>;

export class PrivateStagingNotificationCaptureError extends Error {
  constructor() {
    super("private_staging_notification_capture_error");
    this.name = "PrivateStagingNotificationCaptureError";
  }
}

function parseConfig(env: Environment) {
  const credential = getSupabaseServiceCredential(env);
  if (!credential || env.NODE_ENV !== "production" || env.AMUHON_PRIVATE_STAGING_WORKER_ENABLED !== "true" ||
      env.AMUHON_PRIVATE_STAGING_NOTIFICATION_CAPTURE_ONLY !== "true" ||
      env.AMUHON_NOTIFICATION_QUEUE_PROJECT_REF !== PROJECT_REF ||
      env.SUPABASE_URL !== `https://${PROJECT_REF}.supabase.co`) return null;
  return { origin: `https://${PROJECT_REF}.supabase.co`, credential };
}

export function isPrivateStagingNotificationCaptureEnabled(env: Environment = process.env): boolean {
  return parseConfig(env) !== null;
}

async function readJson(response: Response): Promise<unknown> {
  const length = response.headers.get("content-length");
  if (length && (!/^\d+$/.test(length) || Number(length) > 32_768)) {
    await response.body?.cancel().catch(() => undefined);
    throw new PrivateStagingNotificationCaptureError();
  }
  if (!response.body) throw new PrivateStagingNotificationCaptureError();
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > 32_768) {
        await reader.cancel().catch(() => undefined);
        throw new PrivateStagingNotificationCaptureError();
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  try {
    return JSON.parse(Buffer.concat(chunks.map((chunk) => Buffer.from(chunk)), total).toString("utf8")) as unknown;
  } catch {
    throw new PrivateStagingNotificationCaptureError();
  }
}

export function createPrivateStagingNotificationCaptureQueue(
  orderId: string,
  env: Environment = process.env,
  fetchImpl: typeof fetch = fetch,
): PaidNotificationQueue {
  const parsedConfig = parseConfig(env);
  if (!parsedConfig || !UUID.test(orderId)) throw new PrivateStagingNotificationCaptureError();
  const origin = parsedConfig.origin;
  const credential = parsedConfig.credential;

  async function rpc(name: string, args: Record<string, unknown>): Promise<unknown> {
    let response: Response;
    try {
      response = await fetchImpl(`${origin}/rest/v1/rpc/${name}`, {
        method: "POST",
        headers: createSupabaseServiceHeaders(credential, {
          "content-type": "application/json",
          accept: "application/json",
        }),
        body: JSON.stringify(args),
        cache: "no-store",
        redirect: "error",
        signal: AbortSignal.timeout(15_000),
      });
    } catch {
      throw new PrivateStagingNotificationCaptureError();
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      throw new PrivateStagingNotificationCaptureError();
    }
    return readJson(response);
  }

  return {
    async claimNext(leaseSeconds): Promise<PaidNotificationClaim> {
      if (!Number.isInteger(leaseSeconds) || leaseSeconds < 30 || leaseSeconds > 300) {
        throw new PrivateStagingNotificationCaptureError();
      }
      const value = await rpc("claim_amuhon_private_staging_notification_capture_v1", {
        p_order_id: orderId,
        p_lease_seconds: leaseSeconds,
      });
      if (!value || typeof value !== "object" || Array.isArray(value)) throw new PrivateStagingNotificationCaptureError();
      const row = value as Record<string, unknown>;
      if (row.state === "idle") return { state: "idle" };
      if (row.state !== "claimed" || row.notificationType !== "operator_paid" || row.orderId !== orderId ||
          typeof row.leaseId !== "string" || !UUID.test(row.leaseId) ||
          typeof row.orderNumber !== "string" || !ORDER_NUMBER.test(row.orderNumber)) {
        throw new PrivateStagingNotificationCaptureError();
      }
      const order: OrderPaidNotificationOrder = {
        id: orderId,
        orderNumber: row.orderNumber,
        title: row.title as string,
        pageCount: row.pageCount as number,
        amountYen: row.amountYen as number,
      };
      if (!isValidOrderPaidNotificationOrder(order)) throw new PrivateStagingNotificationCaptureError();
      return { state: "claimed", notificationType: "operator_paid", order, leaseId: row.leaseId };
    },
    async complete(targetOrderId, leaseId, payloadSha256, notificationType: PaidNotificationType): Promise<boolean> {
      if (targetOrderId !== orderId || !UUID.test(leaseId) || !SHA256.test(payloadSha256) ||
          notificationType !== "operator_paid") throw new PrivateStagingNotificationCaptureError();
      const value = await rpc("complete_amuhon_private_staging_notification_capture_v1", {
        p_order_id: orderId,
        p_lease_id: leaseId,
        p_payload_sha256: payloadSha256,
      });
      if (!value || typeof value !== "object" || Array.isArray(value) ||
          (value as Record<string, unknown>).state !== "captured") throw new PrivateStagingNotificationCaptureError();
      return true;
    },
    async fail(targetOrderId, leaseId, errorCode, notificationType): Promise<"queued" | "needs_review" | "lease_lost"> {
      if (targetOrderId !== orderId || !UUID.test(leaseId) || notificationType !== "operator_paid" ||
          !["template_invalid", "capture_failed"].includes(errorCode)) throw new PrivateStagingNotificationCaptureError();
      const value = await rpc("fail_amuhon_private_staging_notification_capture_v1", {
        p_order_id: orderId,
        p_lease_id: leaseId,
        p_error_code: errorCode,
      });
      if (!value || typeof value !== "object" || Array.isArray(value)) throw new PrivateStagingNotificationCaptureError();
      const state = (value as Record<string, unknown>).state;
      if (state !== "queued" && state !== "needs_review" && state !== "lease_lost") {
        throw new PrivateStagingNotificationCaptureError();
      }
      return state;
    },
  };
}
