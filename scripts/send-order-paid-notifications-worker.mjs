import { createPaidNotificationQueueAdapter } from "../lib/order-paid-notification-queue-supabase.ts";
import { createPrivateStagingNotificationCaptureQueue } from "../lib/private-staging-notification-capture-supabase.ts";
import { createPrivateStagingNotificationCapture } from "../lib/private-staging-notification-capture.ts";
import {
  resolveCustomerOrderNotificationConfig,
  resolveOrderPaidNotificationConfig,
} from "../lib/order-paid-notification.ts";
import { runPaidNotificationWorkerOnce } from "../lib/order-paid-notification-worker.ts";

const normalQueueMode = process.argv.length === 3 && process.argv[2] === "--run-queue-once";
const privateOrderId = process.argv.length === 4 && process.argv[2] === "--capture-private-staging-order"
  ? process.argv[3]
  : null;
const privateCaptureMode = privateOrderId !== null;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{12}$/i;

if (!normalQueueMode && !privateCaptureMode) {
  console.error("PAID_NOTIFICATION_WORKER_INVALID_ARGUMENTS");
  process.exit(2);
}

if (process.env.NODE_ENV !== "production") {
  console.error("PAID_NOTIFICATION_WORKER_PRODUCTION_MODE_REQUIRED");
  process.exit(2);
}

let queue;
try {
  if (privateCaptureMode) {
    if (!privateOrderId || !UUID.test(privateOrderId) ||
        process.env.AMUHON_PRIVATE_STAGING_WORKER_ENABLED !== "true" ||
        process.env.AMUHON_PRIVATE_STAGING_NOTIFICATION_CAPTURE_ONLY !== "true") {
      throw new Error("private_staging_capture_disabled");
    }
    queue = createPrivateStagingNotificationCaptureQueue(privateOrderId);
  } else {
    queue = createPaidNotificationQueueAdapter();
  }
} catch {
  console.error("PAID_NOTIFICATION_WORKER_CONFIG_INVALID");
  process.exit(2);
}

const config = privateCaptureMode
  ? { apiKey: "capture-only", appOrigin: null }
  : resolveOrderPaidNotificationConfig();
if (!config) {
  console.error("PAID_NOTIFICATION_WORKER_CONFIG_INVALID");
  process.exit(2);
}

const customerConfig = privateCaptureMode ? null : resolveCustomerOrderNotificationConfig();
const result = await runPaidNotificationWorkerOnce({
  queue,
  config,
  customerConfig,
  ...(privateCaptureMode ? { send: createPrivateStagingNotificationCapture(config) } : {}),
});
switch (result.state) {
  case "sent":
    console.log(privateCaptureMode ? "PRIVATE_STAGING_NOTIFICATION_CAPTURED" : "PAID_NOTIFICATION_SENT");
    break;
  case "idle":
    console.log(privateCaptureMode ? "PRIVATE_STAGING_NOTIFICATION_CAPTURE_IDLE" : "PAID_NOTIFICATION_QUEUE_IDLE");
    break;
  case "disabled":
    console.log("PAID_NOTIFICATION_DISABLED");
    break;
  case "retry_queued":
    console.log("PAID_NOTIFICATION_RETRY_QUEUED");
    break;
  case "needs_review":
    console.error("PAID_NOTIFICATION_NEEDS_REVIEW");
    break;
  case "failure_recording_pending":
    console.error("PAID_NOTIFICATION_FAILURE_RECORDING_PENDING");
    process.exitCode = 1;
    break;
  case "completion_unknown":
    console.error("PAID_NOTIFICATION_COMPLETION_UNKNOWN");
    process.exitCode = 1;
    break;
  case "worker_failed":
    console.error("PAID_NOTIFICATION_WORKER_FAILED");
    process.exitCode = 1;
    break;
}
