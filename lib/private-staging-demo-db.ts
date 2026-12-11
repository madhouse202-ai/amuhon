import "server-only";

import { createClient } from "@supabase/supabase-js";
import { createSupabaseServiceFetch, getSupabaseServiceCredential } from "./supabase-service-credential.ts";
import { isPrivateStagingDemoEnabled, PRIVATE_STAGING_SUPABASE_ORIGIN } from "./private-staging-demo.ts";

const TABLE = "amuhon_private_staging_test_orders";
const TABLE_120 = "amuhon_private_staging_test_orders_120";

function client() {
  if (!isPrivateStagingDemoEnabled()) throw new Error("private_staging_demo_disabled");
  const credential = getSupabaseServiceCredential();
  if (!credential) throw new Error("private_staging_demo_credential_unavailable");
  return createClient(PRIVATE_STAGING_SUPABASE_ORIGIN, credential.apiKey, {
    auth: { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false },
    global: { fetch: createSupabaseServiceFetch(credential) },
  });
}

export async function recordPrivateStagingTestCheckout(input: {
  orderId: string;
  title: string;
  amountYen: number;
  stripeSessionId: string;
  catalogFetchedAt: string;
  sourceManifest: Record<string, unknown>;
}): Promise<void> {
  if (!/^cs_test_[A-Za-z0-9]+$/.test(input.stripeSessionId) || !Number.isSafeInteger(input.amountYen) ||
      !Number.isFinite(Date.parse(input.catalogFetchedAt))) throw new Error("private_staging_demo_record_invalid");
  const { error } = await client().from(TABLE).insert({
    order_id: input.orderId,
    status: "checkout_created",
    book_title: input.title,
    work_ids: ["16", "4872"],
    body_pdf_page_count: 28,
    cover_style: "classic",
    cover_color: "red",
    amount_yen: input.amountYen,
    currency: "jpy",
    stripe_checkout_session_id: input.stripeSessionId,
    stripe_livemode: false,
    catalog_fetched_at: input.catalogFetchedAt,
    source_manifest: input.sourceManifest,
  });
  if (error) throw new Error("private_staging_demo_record_write_failed");
}

export async function recordPrivateStaging120TestCheckout(input: {
  orderId: string;
  title: string;
  amountYen: number;
  stripeSessionId: string;
  catalogFetchedAt: string;
  sourceManifest: Record<string, unknown>;
}): Promise<void> {
  if (input.title !== "ぼくのはじめてつくった本" ||
      !/^cs_test_[A-Za-z0-9]+$/.test(input.stripeSessionId) || !Number.isSafeInteger(input.amountYen) ||
      !Number.isFinite(Date.parse(input.catalogFetchedAt))) throw new Error("private_staging_demo_record_invalid");
  const { error } = await client().from(TABLE_120).insert({
    order_id: input.orderId,
    status: "checkout_created",
    book_title: input.title,
    work_ids: ["68", "866", "4563"],
    body_pdf_page_count: 120,
    cover_style: "classic",
    cover_color: "green",
    amount_yen: input.amountYen,
    currency: "jpy",
    stripe_checkout_session_id: input.stripeSessionId,
    stripe_livemode: false,
    catalog_fetched_at: input.catalogFetchedAt,
    source_manifest: input.sourceManifest,
  });
  if (error) throw new Error("private_staging_test_record_write_failed");
}

export async function markPrivateStagingTestPaid(orderId: string, sessionId: string): Promise<void> {
  const db = client();
  const update = await db.from(TABLE).update({ status: "paid", paid_at: new Date().toISOString() })
    .eq("order_id", orderId).eq("stripe_checkout_session_id", sessionId).eq("status", "checkout_created")
    .select("status").maybeSingle();
  if (update.error) throw new Error("private_staging_demo_payment_record_failed");
  if (update.data?.status === "paid") return;
  const existing = await db.from(TABLE).select("status, stripe_checkout_session_id")
    .eq("order_id", orderId).maybeSingle();
  if (existing.error || existing.data?.stripe_checkout_session_id !== sessionId ||
      !["paid", "assets_ready"].includes(String(existing.data.status))) {
    throw new Error("private_staging_demo_payment_record_missing");
  }
}

export async function markPrivateStagingTestAssetsReady(orderId: string): Promise<void> {
  const db = client();
  const update = await db.from(TABLE).update({ status: "assets_ready", assets_ready_at: new Date().toISOString() })
    .eq("order_id", orderId).eq("status", "paid").select("status").maybeSingle();
  if (update.error) throw new Error("private_staging_demo_asset_record_failed");
  if (update.data?.status === "assets_ready") return;
  const existing = await db.from(TABLE).select("status").eq("order_id", orderId).maybeSingle();
  if (existing.error || existing.data?.status !== "assets_ready") throw new Error("private_staging_demo_asset_record_missing");
}

export async function markPrivateStaging120TestPaid(orderId: string, sessionId: string): Promise<void> {
  const db = client();
  const update = await db.from(TABLE_120).update({ status: "paid", paid_at: new Date().toISOString() })
    .eq("order_id", orderId).eq("stripe_checkout_session_id", sessionId).eq("status", "checkout_created")
    .select("status").maybeSingle();
  if (update.error) throw new Error("private_staging_demo_payment_record_failed");
  if (update.data?.status === "paid") return;
  const existing = await db.from(TABLE_120).select("status, stripe_checkout_session_id")
    .eq("order_id", orderId).maybeSingle();
  if (existing.error || existing.data?.stripe_checkout_session_id !== sessionId ||
      !["paid", "assets_ready"].includes(String(existing.data.status))) {
    throw new Error("private_staging_demo_payment_record_missing");
  }
}

export async function markPrivateStaging120TestAssetsReady(orderId: string): Promise<void> {
  const db = client();
  const update = await db.from(TABLE_120).update({ status: "assets_ready", assets_ready_at: new Date().toISOString() })
    .eq("order_id", orderId).eq("status", "paid").select("status").maybeSingle();
  if (update.error) throw new Error("private_staging_demo_asset_record_failed");
  if (update.data?.status === "assets_ready") return;
  const existing = await db.from(TABLE_120).select("status").eq("order_id", orderId).maybeSingle();
  if (existing.error || existing.data?.status !== "assets_ready") throw new Error("private_staging_demo_asset_record_missing");
}

export async function listPrivateStagingTestOrders() {
  const db = client();
  const [legacy, current] = await Promise.all([
    db.from(TABLE)
    .select("order_id, status, book_title, body_pdf_page_count, amount_yen, currency, created_at, paid_at, assets_ready_at")
      .order("created_at", { ascending: false }).limit(20),
    db.from(TABLE_120)
      .select("order_id, status, book_title, body_pdf_page_count, amount_yen, currency, created_at, paid_at, assets_ready_at")
      .order("created_at", { ascending: false }).limit(20),
  ]);
  if (legacy.error || !legacy.data || current.error || !current.data) throw new Error("private_staging_demo_list_unavailable");
  return [...legacy.data.map((row) => ({ row, profileId: "private-demo-28" as const })),
    ...current.data.map((row) => ({ row, profileId: "private-demo-120" as const }))]
    .sort((a, b) => Date.parse(b.row.created_at) - Date.parse(a.row.created_at)).slice(0, 20).map(({ row, profileId }) => ({
    orderId: row.order_id,
    profileId,
    status: row.status,
    title: row.book_title,
    pageCount: row.body_pdf_page_count,
    amountYen: row.amount_yen,
    currency: row.currency,
    createdAt: row.created_at,
    paidAt: row.paid_at,
    assetsReadyAt: row.assets_ready_at,
    testOnly: true as const,
  }));
}

export async function getPrivateStagingTestOrder(orderId: string) {
  const db = client();
  const [legacy, current] = await Promise.all([
    db.from(TABLE).select("order_id, status, stripe_checkout_session_id, body_pdf_page_count, cover_color").eq("order_id", orderId).maybeSingle(),
    db.from(TABLE_120).select("order_id, status, stripe_checkout_session_id, body_pdf_page_count, cover_color").eq("order_id", orderId).maybeSingle(),
  ]);
  if (legacy.error || current.error || (legacy.data && current.data)) throw new Error("private_staging_demo_order_unavailable");
  const data = legacy.data ?? current.data;
  return data ? { ...data, profileId: legacy.data ? "private-demo-28" as const : "private-demo-120" as const } : null;
}
