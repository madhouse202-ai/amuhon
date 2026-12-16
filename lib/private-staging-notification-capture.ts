import { createHash } from "node:crypto";

import {
  createOrderPaidEmailPayload,
  isValidOrderPaidNotificationOrder,
  type OrderPaidEmailPayload,
  type OrderPaidNotificationConfig,
  type OrderPaidNotificationOrder,
  type OrderPaidEmailSendResult,
} from "./order-paid-notification.ts";

const PRIVATE_CAPTURE_OPERATOR_RECIPIENT = "amuhon.jp@gmail.com";

export function createPrivateStagingNotificationCapture(
  config: OrderPaidNotificationConfig = { apiKey: "capture-only", appOrigin: null },
): (order: OrderPaidNotificationOrder) => Promise<OrderPaidEmailSendResult> {
  return async (order) => {
    if (!isValidOrderPaidNotificationOrder(order)) return { ok: false, errorCode: "resend_rejected" };
    const payload: OrderPaidEmailPayload = createOrderPaidEmailPayload(order, config);
    if (payload.to.length !== 1 || payload.to[0]?.trim().toLowerCase() !== PRIVATE_CAPTURE_OPERATOR_RECIPIENT) {
      return { ok: false, errorCode: "resend_rejected" };
    }
    const captureSha256 = createHash("sha256").update(JSON.stringify({
      from: payload.from,
      to: payload.to,
      subject: payload.subject,
      text: payload.text,
      html: payload.html,
      idempotencyKey: payload.idempotencyKey,
    })).digest("hex");
    // This value is an internal payload fingerprint, not a provider email ID.
    // The caller records only the fingerprint and never calls the mail API.
    return { ok: true, emailId: captureSha256 };
  };
}
