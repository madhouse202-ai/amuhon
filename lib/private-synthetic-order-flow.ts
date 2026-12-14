import "server-only";

import { randomUUID } from "node:crypto";
import { lstat, mkdir, open, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { createClient } from "@supabase/supabase-js";

import { createCustomerOrderEmailPayload, createOrderPaidEmailPayload } from "./order-paid-notification.ts";
import { quoteOrderPrice, CURRENT_ORDER_PRICE_VERSION } from "./order-pricing.ts";
import { buildPrivateSyntheticOrderAssets } from "./private-synthetic-order-assets.ts";
import { PRIVATE_SYNTHETIC_WORKS, type PrivateSyntheticWorkId } from "./private-synthetic-order-fixtures.ts";
import { isPrivateStagingDemoEnabled, PRIVATE_STAGING_SUPABASE_ORIGIN } from "./private-staging-demo.ts";
import { createSupabaseServiceFetch, getSupabaseServiceCredential } from "./supabase-service-credential.ts";
import { isPrivateSyntheticOrderFlowWithinOwnerOnlyWindow, type PrivateSyntheticOrderInput } from "./private-synthetic-order-flow-contract.ts";
import type { CoverColor } from "./book.ts";
import type { OrderPaidEmailPayload } from "./order-paid-notification.ts";

const TABLE = "amuhon_private_synthetic_order_flow_tests";
const OUTPUT_ROOT = join(process.cwd(), "tmp", "private-synthetic-order-flow");
const MAILBOX_PATH = join(OUTPUT_ROOT, "inbox.jsonl");
const BUYER_SINK_ADDRESS = "buyer@amuhon-test.invalid";
const OPERATOR_SINK_ADDRESS = "operator@amuhon-test.invalid";
const EXPECTED_STRIPE_SANDBOX_NAME = "編む本サンドボックス";
const MAILBOX_HEADER = { schema: "amuhon-private-synthetic-mailbox/v1", purpose: "localhost-only-capture" } as const;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

type SyntheticWorkId = PrivateSyntheticWorkId;
type SyntheticOrderRow = {
  order_id: string;
  idempotency_key: string;
  status: "files_ready" | "checkout_created" | "paid" | "cancelled";
  fixture_version: "synthetic-work-set-v1";
  book_title: string;
  editor_label: string;
  work_ids: SyntheticWorkId[];
  work_snapshot: Array<{ id: SyntheticWorkId; title: string; author: string }>;
  body_pdf_page_count: number;
  cover_color: CoverColor;
  pricing_version: string;
  amount_yen: number;
  currency: "jpy";
  stripe_checkout_session_id: string | null;
  stripe_payment_intent_id: string | null;
  stripe_event_id: string | null;
  notification_capture_state: "pending" | "captured";
  created_at: string;
  paid_at: string | null;
};

type StripeSession = Record<string, unknown> & {
  id?: unknown; object?: unknown; livemode?: unknown; mode?: unknown; status?: unknown;
  payment_status?: unknown; currency?: unknown; amount_total?: unknown; client_reference_id?: unknown;
  url?: unknown; expires_at?: unknown; payment_intent?: unknown; metadata?: unknown;
};

export type PrivateSyntheticCapturedMail = {
  notificationType: "operator_paid" | "customer_order_confirmed";
  from: string;
  to: string[];
  subject: string;
  text: string;
  html: string;
  idempotencyKey: string;
  capturedAt: string;
};

const mailInbox = new Map<string, PrivateSyntheticCapturedMail>();
let mailInboxWriteQueue: Promise<void> = Promise.resolve();

export function isPrivateSyntheticOrderFlowEnabled(env: Record<string, string | undefined> = process.env, now = new Date()): boolean {
  return isPrivateStagingDemoEnabled(env) && isPrivateSyntheticOrderFlowWithinOwnerOnlyWindow(env, now);
}

function serviceClient() {
  if (!isPrivateSyntheticOrderFlowEnabled()) throw new Error("private_synthetic_flow_disabled");
  const credential = getSupabaseServiceCredential();
  if (!credential) throw new Error("private_synthetic_flow_config_unavailable");
  return createClient(PRIVATE_STAGING_SUPABASE_ORIGIN, credential.apiKey, {
    auth: { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false },
    global: { fetch: createSupabaseServiceFetch(credential) },
  });
}

async function renderSyntheticAssets(orderId: string, input: PrivateSyntheticOrderInput): Promise<void> {
  const root = await lstat(OUTPUT_ROOT).catch(() => null);
  if (root && (!root.isDirectory() || root.isSymbolicLink())) throw new Error("private_synthetic_output_root_invalid");
  if (!root) await mkdir(OUTPUT_ROOT, { recursive: true });
  const directory = join(OUTPUT_ROOT, orderId);
  await mkdir(directory, { recursive: false });
  const { bodyPdf, coverPng } = await buildPrivateSyntheticOrderAssets(input);
  await Promise.all([
    writeFile(join(directory, "body.pdf"), bodyPdf, { flag: "wx" }),
    writeFile(join(directory, "cover.png"), coverPng, { flag: "wx" }),
  ]);
}

export async function createPrivateSyntheticOrder(input: PrivateSyntheticOrderInput) {
  if (!isPrivateSyntheticOrderFlowEnabled()) throw new Error("private_synthetic_flow_disabled");
  const db = serviceClient();
  const existing = await db.from(TABLE).select("*").eq("idempotency_key", input.idempotencyKey).maybeSingle();
  if (existing.error) throw new Error("private_synthetic_order_read_failed");
  if (existing.data) {
    const row = existing.data as SyntheticOrderRow;
    if (row.book_title !== input.title || row.editor_label !== input.editor || row.body_pdf_page_count !== input.pageCount ||
        row.cover_color !== input.coverColor || row.work_ids.join("\u0000") !== input.workIds.join("\u0000")) {
      throw new Error("private_synthetic_idempotency_mismatch");
    }
    return { order: publicOrder(row), duplicate: true };
  }

  const quote = quoteOrderPrice(input.pageCount);
  if (!quote) throw new Error("private_synthetic_price_unavailable");
  const orderId = randomUUID();
  await renderSyntheticAssets(orderId, input);
  const workSnapshot = input.workIds.map((id) => {
    const work = PRIVATE_SYNTHETIC_WORKS.find((candidate) => candidate.id === id)!;
    return { id: work.id, title: work.title, author: work.author };
  });
  const inserted = await db.from(TABLE).insert({
    order_id: orderId,
    idempotency_key: input.idempotencyKey,
    status: "files_ready",
    fixture_version: "synthetic-work-set-v1",
    book_title: input.title,
    editor_label: input.editor,
    work_ids: input.workIds,
    work_snapshot: workSnapshot,
    body_pdf_page_count: input.pageCount,
    cover_color: input.coverColor,
    pricing_version: CURRENT_ORDER_PRICE_VERSION,
    amount_yen: quote.amountYen,
    currency: quote.currency.toLowerCase(),
    files_ready_at: new Date().toISOString(),
  }).select("*").single();
  if (inserted.error || !inserted.data) {
    const raced = await db.from(TABLE).select("*").eq("idempotency_key", input.idempotencyKey).maybeSingle();
    if (raced.error || !raced.data) throw new Error("private_synthetic_order_create_failed");
    const row = raced.data as SyntheticOrderRow;
    if (row.book_title !== input.title || row.editor_label !== input.editor || row.body_pdf_page_count !== input.pageCount ||
        row.cover_color !== input.coverColor || row.work_ids.join("\u0000") !== input.workIds.join("\u0000")) {
      throw new Error("private_synthetic_idempotency_mismatch");
    }
    return { order: publicOrder(row), duplicate: true };
  }
  return { order: publicOrder(inserted.data as SyntheticOrderRow), duplicate: false };
}

function publicOrder(row: SyntheticOrderRow) {
  return {
    orderId: row.order_id,
    status: row.status,
    title: row.book_title,
    editor: row.editor_label,
    workCount: row.work_ids.length,
    works: row.work_snapshot,
    pageCount: row.body_pdf_page_count,
    coverColor: row.cover_color,
    amountYen: row.amount_yen,
    currency: "JPY" as const,
    pricingVersion: row.pricing_version,
    checkoutReady: row.status === "files_ready" || row.status === "checkout_created",
    notificationCaptureState: row.notification_capture_state,
    createdAt: row.created_at,
    paidAt: row.paid_at,
  };
}

export async function getPrivateSyntheticOrder(orderId: string) {
  if (!isPrivateSyntheticOrderFlowEnabled() || !UUID.test(orderId)) return null;
  const { data, error } = await serviceClient().from(TABLE).select("*").eq("order_id", orderId).maybeSingle();
  if (error) throw new Error("private_synthetic_order_read_failed");
  return data ? publicOrder(data as SyntheticOrderRow) : null;
}

function stripeSecret(): string {
  const key = process.env.STRIPE_SECRET_KEY ?? "";
  if (!isPrivateSyntheticOrderFlowEnabled() || process.env.STRIPE_MODE !== "test" || !key.startsWith("sk_test_")) {
    throw new Error("private_synthetic_stripe_unavailable");
  }
  return key;
}

async function stripeRequest(path: string, form?: URLSearchParams, idempotencyKey?: string): Promise<StripeSession> {
  const response = await fetch(`https://api.stripe.com/v1/${path}`, {
    method: form ? "POST" : "GET",
    headers: {
      Authorization: `Bearer ${stripeSecret()}`,
      Accept: "application/json",
      ...(form ? { "Content-Type": "application/x-www-form-urlencoded" } : {}),
      ...(idempotencyKey ? { "Idempotency-Key": idempotencyKey } : {}),
    },
    ...(form ? { body: form.toString() } : {}),
    cache: "no-store",
    redirect: "error",
    signal: AbortSignal.timeout(20_000),
  });
  const payload = await response.json().catch(() => null) as Record<string, unknown> | null;
  if (!response.ok || !payload) throw new Error("private_synthetic_stripe_request_failed");
  return payload as StripeSession;
}

function validSession(session: StripeSession, row: SyntheticOrderRow, expectedId?: string): boolean {
  const metadata = session.metadata && typeof session.metadata === "object" ? session.metadata as Record<string, unknown> : null;
  return session.object === "checkout.session" && session.livemode === false && session.mode === "payment" &&
    typeof session.id === "string" && /^cs_test_[A-Za-z0-9]+$/.test(session.id) && (!expectedId || session.id === expectedId) &&
    session.currency === "jpy" && session.amount_total === row.amount_yen && session.client_reference_id === row.order_id &&
    metadata?.test_only === "true" && metadata.private_synthetic_test === "true" && metadata.order_id === row.order_id &&
    metadata.page_count === String(row.body_pdf_page_count) && metadata.pricing_version === row.pricing_version;
}

export async function createPrivateSyntheticCheckout(orderId: string, origin: string) {
  if (!isPrivateSyntheticOrderFlowEnabled()) throw new Error("private_synthetic_flow_disabled");
  const stripeAccount = await stripeRequest("account");
  const businessProfile = stripeAccount.business_profile && typeof stripeAccount.business_profile === "object"
    ? stripeAccount.business_profile as Record<string, unknown> : null;
  if (businessProfile?.name !== EXPECTED_STRIPE_SANDBOX_NAME) throw new Error("private_synthetic_stripe_account_mismatch");
  const db = serviceClient();
  const { data, error } = await db.from(TABLE).select("*").eq("order_id", orderId).maybeSingle();
  if (error || !data) throw new Error("private_synthetic_order_not_found");
  const row = data as SyntheticOrderRow;
  if (row.status === "paid") return { alreadyPaid: true as const };
  if (row.status === "checkout_created" && row.stripe_checkout_session_id) {
    const existing = await stripeRequest(`checkout/sessions/${encodeURIComponent(row.stripe_checkout_session_id)}`);
    if (!validSession(existing, row, row.stripe_checkout_session_id) || existing.status !== "open" || typeof existing.url !== "string") {
      throw new Error("private_synthetic_checkout_not_reusable");
    }
    return { checkoutUrl: existing.url, checkoutHost: new URL(existing.url).hostname.toLowerCase(), alreadyCreated: true as const };
  }
  if (row.status !== "files_ready") throw new Error("private_synthetic_order_not_ready");
  const session = await stripeRequest("checkout/sessions", new URLSearchParams({
    mode: "payment",
    locale: "ja",
    customer_email: BUYER_SINK_ADDRESS,
    client_reference_id: row.order_id,
    success_url: `${origin}/private-synthetic-test?order_id=${encodeURIComponent(row.order_id)}&session_id={CHECKOUT_SESSION_ID}`,
    cancel_url: `${origin}/private-synthetic-test?cancelled=1&order_id=${encodeURIComponent(row.order_id)}`,
    expires_at: String(Math.floor(Date.now() / 1000) + 30 * 60),
    integration_identifier: `amuhon_synthetic_${randomUUID().replace(/-/g, "").slice(0, 8)}`,
    "line_items[0][quantity]": "1",
    "line_items[0][price_data][currency]": "jpy",
    "line_items[0][price_data][unit_amount]": String(row.amount_yen),
    "line_items[0][price_data][product_data][name]": `合成データ試験・${row.body_pdf_page_count}ページ`,
    "line_items[0][price_data][product_data][description]": "架空作品のみ・staging・Stripe test・印刷発送なし・メールはlocalhost受信箱のみ",
    "metadata[test_only]": "true",
    "metadata[private_synthetic_test]": "true",
    "metadata[order_id]": row.order_id,
    "metadata[page_count]": String(row.body_pdf_page_count),
    "metadata[pricing_version]": row.pricing_version,
    "payment_intent_data[metadata][test_only]": "true",
    "payment_intent_data[metadata][private_synthetic_test]": "true",
    "payment_intent_data[metadata][order_id]": row.order_id,
  }), `amuhon-private-synthetic-${row.order_id}`);
  if (!validSession(session, row) || session.status !== "open" || typeof session.url !== "string" ||
      !session.url.startsWith("https://checkout.stripe.com/")) throw new Error("private_synthetic_checkout_invalid");
  const updated = await db.from(TABLE).update({
    status: "checkout_created",
    stripe_checkout_session_id: session.id,
    checkout_created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  }).eq("order_id", orderId).eq("status", "files_ready").is("stripe_checkout_session_id", null)
    .select("order_id").maybeSingle();
  if (updated.error || !updated.data) {
    const after = await db.from(TABLE).select("stripe_checkout_session_id").eq("order_id", orderId).maybeSingle();
    if (after.error || after.data?.stripe_checkout_session_id !== session.id) throw new Error("private_synthetic_checkout_record_failed");
  }
  return { checkoutUrl: session.url, checkoutHost: new URL(session.url).hostname.toLowerCase(), alreadyCreated: false as const };
}

export async function applyPrivateSyntheticPayment(event: Record<string, unknown>) {
  if (!isPrivateSyntheticOrderFlowEnabled()) throw new Error("private_synthetic_flow_disabled");
  const session = event.data && typeof event.data === "object" && !Array.isArray(event.data)
    ? (event.data as Record<string, unknown>).object as StripeSession : null;
  const metadata = session?.metadata && typeof session.metadata === "object" ? session.metadata as Record<string, unknown> : null;
  const orderId = metadata?.order_id;
  const eventId = event.id;
  const paymentIntent = session?.payment_intent;
  if (event.type !== "checkout.session.completed" || event.livemode !== false || !session || !metadata ||
      metadata.test_only !== "true" || metadata.private_synthetic_test !== "true" || typeof orderId !== "string" ||
      typeof eventId !== "string" || typeof paymentIntent !== "string" || session.status !== "complete" ||
      session.payment_status !== "paid" || !/^evt_[A-Za-z0-9]+$/.test(eventId)) {
    throw new Error("private_synthetic_event_invalid");
  }
  const { data, error } = await serviceClient().from(TABLE).select("*").eq("order_id", orderId).maybeSingle();
  if (error || !data) throw new Error("private_synthetic_order_not_found");
  const row = data as SyntheticOrderRow;
  if (!validSession(session, row, row.stripe_checkout_session_id ?? undefined) || session.status !== "complete" ||
      !UUID.test(orderId) || session.amount_total !== row.amount_yen) throw new Error("private_synthetic_payment_mismatch");
  const result = await serviceClient().rpc("apply_amuhon_private_synthetic_order_test_payment_v1", {
    p_order_id: orderId,
    p_session_id: session.id,
    p_event_id: eventId,
    p_payment_intent_id: paymentIntent,
    p_amount_yen: session.amount_total,
    p_livemode: false,
  });
  if (result.error || !["paid", "already_paid"].includes((result.data as { state?: string } | null)?.state ?? "")) {
    throw new Error("private_synthetic_payment_record_failed");
  }

  await capturePrivateSyntheticOrderEmails(row);
  const marked = await serviceClient().rpc("mark_private_synthetic_notice_capture_v1", {
    p_order_id: orderId, p_event_id: eventId,
  });
  if (marked.error || marked.data !== true) throw new Error("private_synthetic_notification_capture_failed");
  return { state: (result.data as { state: "paid" | "already_paid" }).state, notifications: "captured_in_local_inbox" as const };
}

function syntheticOrderNumber(row: SyntheticOrderRow): string {
  const date = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Tokyo", year: "numeric", month: "2-digit", day: "2-digit" })
    .format(new Date(row.created_at)).replace(/-/g, "");
  return `AMU-${date}-${row.order_id.replace(/-/g, "").slice(0, 8).toUpperCase()}`;
}

async function capturePrivateSyntheticOrderEmails(row: SyntheticOrderRow): Promise<void> {
  const base = { id: row.order_id, orderNumber: syntheticOrderNumber(row), title: row.book_title, amountYen: row.amount_yen };
  const operator = createOrderPaidEmailPayload({ ...base, pageCount: row.body_pdf_page_count }, { apiKey: "", appOrigin: null });
  const customer = createCustomerOrderEmailPayload("order_confirmed", { ...base, recipientEmail: BUYER_SINK_ADDRESS });
  const capture = (notificationType: PrivateSyntheticCapturedMail["notificationType"], payload: OrderPaidEmailPayload, to: string) => {
    const safePayload: PrivateSyntheticCapturedMail = {
      notificationType,
      from: "Amuhon Synthetic Test <sender@amuhon-test.invalid>",
      to: [to],
      subject: payload.subject,
      text: payload.text,
      html: payload.html,
      idempotencyKey: payload.idempotencyKey,
      capturedAt: new Date().toISOString(),
    };
    if (!mailInbox.has(safePayload.idempotencyKey)) mailInbox.set(safePayload.idempotencyKey, safePayload);
    return safePayload;
  };
  const newMessages = [
    capture("operator_paid", operator, OPERATOR_SINK_ADDRESS),
    capture("customer_order_confirmed", customer, BUYER_SINK_ADDRESS),
  ];
  const write = async () => {
    const root = await lstat(OUTPUT_ROOT).catch(() => null);
    if (root && (!root.isDirectory() || root.isSymbolicLink())) throw new Error("private_synthetic_mailbox_root_invalid");
    if (!root) await mkdir(OUTPUT_ROOT, { recursive: true });
    let file = await lstat(MAILBOX_PATH).catch(() => null);
    if (file && (!file.isFile() || file.isSymbolicLink() || file.size > 1_000_000)) throw new Error("private_synthetic_mailbox_invalid");
    if (!file) {
      try {
        const headerHandle = await open(MAILBOX_PATH, "wx", 0o600);
        try { await headerHandle.write(`${JSON.stringify(MAILBOX_HEADER)}\n`); await headerHandle.sync(); }
        finally { await headerHandle.close(); }
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      }
      file = await lstat(MAILBOX_PATH);
    }
    if (!file.isFile() || file.isSymbolicLink() || file.size > 1_000_000) throw new Error("private_synthetic_mailbox_invalid");
    const lines = (await readFile(MAILBOX_PATH, "utf8")).split("\n").filter(Boolean);
    if (!lines.length || JSON.stringify(JSON.parse(lines[0])) !== JSON.stringify(MAILBOX_HEADER)) {
      throw new Error("private_synthetic_mailbox_invalid");
    }
    const existingIds = new Set(lines.slice(1).flatMap((line) => {
      try {
        const item = JSON.parse(line) as { idempotencyKey?: unknown };
        return typeof item.idempotencyKey === "string" ? [item.idempotencyKey] : [];
      } catch { throw new Error("private_synthetic_mailbox_invalid"); }
    }));
    const pending = newMessages.filter((message) => !existingIds.has(message.idempotencyKey));
    if (pending.length === 0) return;
    const handle = await open(MAILBOX_PATH, "a", 0o600);
    try {
      for (const message of pending) await handle.write(`${JSON.stringify(message)}\n`);
      await handle.sync();
    } finally { await handle.close(); }
  };
  const operation = mailInboxWriteQueue.then(write, write);
  mailInboxWriteQueue = operation.catch(() => {});
  await operation;
}

export async function listPrivateSyntheticCapturedMail(): Promise<PrivateSyntheticCapturedMail[]> {
  if (!isPrivateSyntheticOrderFlowEnabled()) throw new Error("private_synthetic_flow_disabled");
  const file = await lstat(MAILBOX_PATH).catch(() => null);
  if (!file) return [...mailInbox.values()].map((item) => ({ ...item, to: [...item.to] }));
  if (!file.isFile() || file.isSymbolicLink() || file.size > 1_000_000) throw new Error("private_synthetic_mailbox_invalid");
  const lines = (await readFile(MAILBOX_PATH, "utf8")).split("\n").filter(Boolean);
  if (!lines.length || JSON.stringify(JSON.parse(lines[0])) !== JSON.stringify(MAILBOX_HEADER)) throw new Error("private_synthetic_mailbox_invalid");
  const messages: PrivateSyntheticCapturedMail[] = [];
  const seen = new Set<string>();
  for (const line of lines.slice(1)) {
    let value: unknown;
    try { value = JSON.parse(line); } catch { throw new Error("private_synthetic_mailbox_invalid"); }
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("private_synthetic_mailbox_invalid");
    const item = value as PrivateSyntheticCapturedMail;
    if (!Array.isArray(item.to) || item.to.length !== 1 ||
        ![BUYER_SINK_ADDRESS, OPERATOR_SINK_ADDRESS].includes(item.to[0]) || typeof item.idempotencyKey !== "string" ||
        !item.idempotencyKey.startsWith("amuhon/") || seen.has(item.idempotencyKey) ||
        typeof item.subject !== "string" || typeof item.text !== "string" || typeof item.html !== "string") {
      throw new Error("private_synthetic_mailbox_invalid");
    }
    seen.add(item.idempotencyKey);
    messages.push({ ...item, to: [...item.to] });
  }
  return messages;
}
