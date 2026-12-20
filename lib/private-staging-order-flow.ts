import "server-only";

import { createHash, randomBytes, randomUUID } from "node:crypto";
import { lstat, mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { createClient } from "@supabase/supabase-js";
import { classifyAozoraCommercialRights, createAozoraCommercialRightsSnapshot } from "./aozora-commercial-rights.ts";
import { normalizeAozoraPersonId } from "./aozora-author-search.ts";
import { resolveAozoraRightsCatalog, resolveAozoraWorkEditionsWithCatalog, type AozoraRightsCatalogWork } from "./aozora-edition.ts";
import type { BookData, BookWork, CoverColor, CoverStyle } from "./book.ts";
import { CURRENT_ORDER_PRICE_VERSION, quoteOrderPrice } from "./order-pricing.ts";
import { MAX_ORDER_ASSET_BYTES, MAX_ORDER_UPLOAD_BODY_BYTES, assertDeclaredPdfPageCount, validateBodyPdf, validateCoverPng } from "./order-assets.ts";
import { calculateAozoraRightsWorkFactsSha256 } from "./aozora-rights-policy.ts";
import { calculateCoverLayout, CURRENT_BODY_LAYOUT_VERSION } from "./production.ts";
import { filterPrivateStagingACandidateCatalog, isPrivateDemoWorkBlocked } from "./private-demo-catalog.ts";
import { getPrivateStagingACandidateFacts } from "./private-staging-rights-candidates.ts";
import { getPrivateDemoScopeState } from "./private-demo-moderation.ts";
import { isPrivateStagingDemoEnabled, PRIVATE_STAGING_SUPABASE_ORIGIN } from "./private-staging-demo.ts";
import { createSupabaseServiceFetch, getSupabaseServiceCredential } from "./supabase-service-credential.ts";
import {
  classifyPrivateStagingOrderConflict,
  isSafePrivateStagingOrderKeyRotation,
  isPrivateStagingOrderFlowWithinOwnerOnlyWindow,
  type PrivateStagingOrderConflictState,
  type PrivateStagingOrderDraftInput,
} from "./private-staging-order-flow-contract.ts";
import { summarizeEditorNotes } from "./editor-notes-summary.ts";

export { parsePrivateStagingOrderDraft } from "./private-staging-order-flow-contract.ts";
export type { PrivateStagingOrderDraftInput } from "./private-staging-order-flow-contract.ts";

const TABLE = "amuhon_private_staging_order_flow_tests";
const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const ORDER_OUTPUT_ROOT = join(process.cwd(), "tmp", "private-staging-order-flow");
const TEST_EMAIL = "private-demo@example.invalid";

type PrivateFlowStatus = "draft" | "files_ready" | "checkout_created" | "paid" | "assets_ready" | "cancelled" | "failed";
type PrivateFlowRow = {
  order_id: string;
  idempotency_key: string;
  status: PrivateFlowStatus;
  book_title: string;
  editor_label: string;
  work_ids: string[];
  book_snapshot: BookData;
  body_pdf_page_count: number;
  cover_style: CoverStyle;
  cover_color: CoverColor;
  amount_yen: number | null;
  pricing_version: string | null;
  currency: "jpy";
  stripe_checkout_session_id: string | null;
  stripe_livemode: false;
  source_manifest: Record<string, unknown>;
  body_pdf_size_bytes: number | null;
  cover_png_size_bytes: number | null;
  files_ready_at: string | null;
  paid_at: string | null;
  assets_ready_at: string | null;
  worker_requested_at: string | null;
  worker_requested_by: string | null;
  pdf_worker_state: "not_requested" | "queued" | "rendering" | "succeeded" | "failed" | "rights_stopped";
  pdf_worker_body_object_key: string | null;
  pdf_worker_cover_object_key: string | null;
  pdf_worker_body_sha256: string | null;
  pdf_worker_cover_sha256: string | null;
  pdf_worker_page_count: number | null;
  pdf_worker_body_size_bytes: number | null;
  pdf_worker_cover_size_bytes: number | null;
  notification_capture_state: "not_requested" | "queued" | "sending" | "captured" | "failed";
  created_at: string;
};

type StripeSession = Record<string, unknown> & {
  id?: unknown;
  object?: unknown;
  livemode?: unknown;
  mode?: unknown;
  status?: unknown;
  payment_status?: unknown;
  currency?: unknown;
  amount_total?: unknown;
  client_reference_id?: unknown;
  url?: unknown;
  expires_at?: unknown;
  metadata?: unknown;
};

function record(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (record(value)) return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stableJson(value[key])}`).join(",")}}`;
  return JSON.stringify(value);
}

export function isPrivateStagingOrderFlowEnabled(env: Record<string, string | undefined> = process.env, now = new Date()): boolean {
  return isPrivateStagingDemoEnabled(env) && isPrivateStagingOrderFlowWithinOwnerOnlyWindow(env, now);
}

function serviceClient() {
  if (!isPrivateStagingOrderFlowEnabled()) throw new Error("private_staging_order_flow_disabled");
  const credential = getSupabaseServiceCredential();
  const isExactStagingUrl = (value: string | undefined) => {
    try { const url = new URL(value ?? ""); return url.origin === PRIVATE_STAGING_SUPABASE_ORIGIN && url.pathname === "/"; }
    catch { return false; }
  };
  if (!credential || !isExactStagingUrl(process.env.SUPABASE_URL) || !isExactStagingUrl(process.env.NEXT_PUBLIC_SUPABASE_URL)) {
    throw new Error("private_staging_order_flow_config_unavailable");
  }
  return createClient(PRIVATE_STAGING_SUPABASE_ORIGIN, credential.apiKey, {
    auth: { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false },
    global: { fetch: createSupabaseServiceFetch(credential) },
  });
}

async function selectOrder(orderId: string): Promise<PrivateFlowRow | null> {
  if (!UUID_V4.test(orderId)) return null;
  const { data, error } = await serviceClient().from(TABLE).select("*").eq("order_id", orderId).maybeSingle();
  if (error) throw new Error("private_staging_order_flow_read_failed");
  return data as PrivateFlowRow | null;
}

function publicDraft(row: PrivateFlowRow) {
  return { id: row.order_id, status: row.status, createdAt: row.created_at };
}

export type PrivateStagingOrderInputComparison = {
  sameTitle: boolean;
  sameEditor: boolean;
  samePageCount: boolean;
  sameCover: boolean;
  sameOrderedWorks: boolean;
  sameServerSnapshot: boolean;
};

export class PrivateStagingIdempotencyMismatch extends Error {
  readonly comparison: PrivateStagingOrderInputComparison;

  constructor(comparison: PrivateStagingOrderInputComparison) {
    super("private_staging_idempotency_mismatch");
    this.name = "PrivateStagingIdempotencyMismatch";
    this.comparison = comparison;
  }
}

function compareOrderInputs(row: PrivateFlowRow, input: PrivateStagingOrderDraftInput, book: BookData): PrivateStagingOrderInputComparison {
  return {
    sameTitle: row.book_title === input.book.title,
    sameEditor: row.editor_label === input.book.editor,
    samePageCount: row.body_pdf_page_count === input.pageCount,
    sameCover: row.cover_style === input.book.coverStyle && row.cover_color === input.book.coverColor,
    sameOrderedWorks: row.work_ids.join("\u0000") === input.book.workIds.join("\u0000"),
    sameServerSnapshot: stableJson(row.book_snapshot) === stableJson(book),
  };
}

function sameOrderInputs(row: PrivateFlowRow, input: PrivateStagingOrderDraftInput, book: BookData): boolean {
  return row.idempotency_key === input.idempotencyKey &&
    Object.values(compareOrderInputs(row, input, book)).every(Boolean);
}

export async function inspectPrivateStagingOrderConflict(idempotencyKey: string): Promise<{
  state: PrivateStagingOrderConflictState;
  canStartWithNewKey: boolean;
}> {
  if (!isPrivateStagingOrderFlowEnabled()) throw new Error("private_staging_order_flow_disabled");
  if (!UUID_V4.test(idempotencyKey)) return { state: "unknown", canStartWithNewKey: false };

  const { data, error } = await serviceClient().from(TABLE).select("*").eq("idempotency_key", idempotencyKey).maybeSingle();
  if (error) throw new Error("private_staging_order_flow_read_failed");
  if (!data) return { state: "unknown", canStartWithNewKey: false };
  const row = data as PrivateFlowRow;
  if (!row.stripe_checkout_session_id) {
    const state = classifyPrivateStagingOrderConflict({
      status: row.status,
      hasPaidAt: Boolean(row.paid_at),
      hasCheckoutSession: false,
    });
    return {
      state,
      canStartWithNewKey: isSafePrivateStagingOrderKeyRotation(state),
    };
  }

  const session = await stripeRequest(`checkout/sessions/${encodeURIComponent(row.stripe_checkout_session_id)}`);
  const valid = validStripeSession(session, row, row.stripe_checkout_session_id);
  const checkoutState = valid && session.status === "complete" && session.payment_status === "paid"
    ? "paid"
    : valid && session.status === "expired" && session.payment_status === "unpaid"
      ? "expired_unpaid"
      : valid && session.status === "open" && session.payment_status === "unpaid"
        ? "open_unpaid"
        : "unknown";
  const state = classifyPrivateStagingOrderConflict({
    status: row.status,
    hasPaidAt: Boolean(row.paid_at),
    hasCheckoutSession: true,
    checkoutState,
  });
  return { state, canStartWithNewKey: isSafePrivateStagingOrderKeyRotation(state) };
}

function currentAWorkMap(catalog: AozoraRightsCatalogWork[], candidateFacts: Awaited<ReturnType<typeof getPrivateStagingACandidateFacts>>) {
  return new Map(filterPrivateStagingACandidateCatalog(catalog, candidateFacts).map((work) => [work.id, work]));
}

function rowSnapshotMatchesCurrentRights(row: PrivateFlowRow, currentWorks: ReadonlyMap<string, AozoraRightsCatalogWork>): boolean {
  const snapshotWorks = row.book_snapshot.works;
  if (!Array.isArray(snapshotWorks) || snapshotWorks.length !== row.work_ids.length) return false;
  return row.work_ids.every((workId, index) => {
    const current = currentWorks.get(workId);
    const snapshot = snapshotWorks[index];
    return Boolean(current && snapshot?.id === workId &&
      snapshot.catalogRights?.workFactsSha256 === calculateAozoraRightsWorkFactsSha256(current));
  });
}

async function currentOrderCandidateMap(
  row: PrivateFlowRow,
  moderation: Awaited<ReturnType<typeof getPrivateDemoScopeState>>,
): Promise<Map<string, AozoraRightsCatalogWork>> {
  const [catalog, candidateFacts] = await Promise.all([
    resolveAozoraRightsCatalog(),
    getPrivateStagingACandidateFacts(row.work_ids),
  ]);
  const candidates = currentAWorkMap(catalog.works, candidateFacts);
  if (!rowSnapshotMatchesCurrentRights(row, candidates) ||
      row.work_ids.some((workId) => isPrivateDemoWorkBlocked(candidates.get(workId)!, moderation))) {
    return new Map();
  }
  return candidates;
}

export async function createPrivateStagingOrderDraft(input: PrivateStagingOrderDraftInput): Promise<{
  order: { id: string; status: PrivateFlowStatus; createdAt: string };
  duplicate: boolean;
  priceStatus: "ready" | "pending";
}> {
  if (!isPrivateStagingOrderFlowEnabled()) throw new Error("private_staging_order_flow_disabled");
  const [catalog, moderation, candidateFacts] = await Promise.all([
    resolveAozoraRightsCatalog(),
    getPrivateDemoScopeState(),
    getPrivateStagingACandidateFacts(input.book.workIds),
  ]);
  const candidateWorks = filterPrivateStagingACandidateCatalog(catalog.works, candidateFacts);
  const candidateMap = new Map(candidateWorks.map((work) => [work.id, work]));
  const selectedCandidates = input.book.workIds.map((id) => candidateMap.get(id));
  if (selectedCandidates.some((work) => !work)) throw new Error("private_staging_candidate_not_allowed");
  if (selectedCandidates.some((work) => isPrivateDemoWorkBlocked(work!, moderation))) throw new Error("private_staging_candidate_ng");
  for (const [index, selected] of input.book.clientWorks.entries()) {
    const official = selectedCandidates[index]!;
    if (selected.id !== official.id || selected.title !== official.title || selected.author !== official.author ||
        selected.cardUrl !== official.cardUrl || selected.textUrl !== official.textUrl || selected.xhtmlUrl !== official.xhtmlUrl) {
      throw new Error("private_staging_candidate_snapshot_changed");
    }
  }
  const edition = await resolveAozoraWorkEditionsWithCatalog(input.book.workIds, fetch, true);
  if (edition.works.length !== input.book.workIds.length) throw new Error("private_staging_source_unavailable");
  const canonicalWorks: BookWork[] = edition.works.map((work, index) => {
    const candidate = selectedCandidates[index]!;
    if (work.id !== candidate.id || work.title !== candidate.title || work.author !== candidate.author ||
        work.cardUrl !== candidate.cardUrl || work.textUrl !== candidate.textUrl || work.xhtmlUrl !== candidate.xhtmlUrl ||
        calculateAozoraRightsWorkFactsSha256(work) !== calculateAozoraRightsWorkFactsSha256(candidate) ||
        !candidateMap.has(work.id)) throw new Error("private_staging_source_changed");
    return {
      id: work.id,
      title: work.title,
      author: work.author,
      cardUrl: work.cardUrl,
      textUrl: work.textUrl,
      xhtmlUrl: work.xhtmlUrl,
      contributors: work.contributors.map(({ name, role }) => ({ name, role })),
      sourceMetadata: work.sourceMetadata,
      sourceSha256: work.sourceSha256,
      catalogRights: createAozoraCommercialRightsSnapshot(work, { fetchedAt: edition.catalogFetchedAt, sha256: edition.catalogSha256 }),
    };
  });
  const book: BookData = {
    title: input.book.title,
    editor: input.book.editor,
    coverStyle: input.book.coverStyle,
    coverColor: input.book.coverColor,
    ...(input.book.editorNotes ? { editorNotes: input.book.editorNotes } : {}),
    productionLayoutVersion: CURRENT_BODY_LAYOUT_VERSION,
    works: canonicalWorks,
  };
  const price = quoteOrderPrice(input.pageCount);
  const amountYen = price?.amountYen ?? null;
  const orderId = randomUUID();
  const sources = edition.works.map((work) => ({
    id: work.id,
    title: work.title,
    author: work.author,
    privateTestEffectiveClass: "A",
    rightsFactsSha256: calculateAozoraRightsWorkFactsSha256(work),
    rightsClassificationFact: classifyAozoraCommercialRights(work).classification,
    rightsClassificationReasons: classifyAozoraCommercialRights(work).reasons,
    publicSaleDecision: "not_made",
    cardUrl: work.cardUrl,
    textUrl: work.textUrl,
    xhtmlUrl: work.xhtmlUrl,
    sourceSha256: work.sourceSha256,
    sourceMetadata: work.sourceMetadata,
  }));
  const sourceManifest: Record<string, unknown> = {
    schema: "amuhon-private-staging-order-flow/v1",
    purpose: "private_staging_test_only",
    privateTestScope: {
      candidateSetId: "aozora-rights-ledger-effective-a-current",
      candidateSetVersion: 1,
      privateOnly: true,
      commercialAuthorization: "none",
    },
    orderId,
    globalRightsPolicyChanged: false,
    legalReview: { status: "unconfirmed", approver: null, approvalDate: null },
    attorneyConsultation: {
      source: "user_reported",
      reportedOpinion: "青空文庫の方針に従えば著作権について問題ないとの見解",
      lawyerName: null,
      consultationDate: null,
      recordedAsFormalLegalApproval: false,
    },
    ownerDecision: { source: "user_instruction", scope: "owner_only_until_2026-12-25", publicRelease: false, livePayment: false },
    selectedOrder: input.book.workIds,
    bodyPdfPageCount: input.pageCount,
    priceSnapshot: { pricingVersion: CURRENT_ORDER_PRICE_VERSION, amountYen, currency: "jpy" },
    cover: { style: input.book.coverStyle, color: input.book.coverColor },
    catalogFetchedAt: edition.catalogFetchedAt,
    catalogSha256: edition.catalogSha256,
    sources,
    notifications: "suppressed",
    fulfillment: "disabled",
    authorRegistrationOrGlobalRightsApprovalChanged: false,
  };

  const db = serviceClient();
  const existing = await db.from(TABLE).select("*").eq("idempotency_key", input.idempotencyKey).maybeSingle();
  if (existing.error) throw new Error("private_staging_order_flow_read_failed");
  if (existing.data) {
    const row = existing.data as PrivateFlowRow;
    if (!sameOrderInputs(row, input, book)) {
      throw new PrivateStagingIdempotencyMismatch(compareOrderInputs(row, input, book));
    }
    const latestModeration = await getPrivateDemoScopeState();
    if (selectedCandidates.some((work) => isPrivateDemoWorkBlocked(work!, latestModeration))) {
      throw new Error("private_staging_candidate_ng");
    }
    return { order: publicDraft(row), duplicate: true, priceStatus: row.amount_yen === null ? "pending" : "ready" };
  }

  const latestModeration = await getPrivateDemoScopeState();
  if (selectedCandidates.some((work) => isPrivateDemoWorkBlocked(work!, latestModeration))) {
    throw new Error("private_staging_candidate_ng");
  }

  const inserted = await db.from(TABLE).insert({
    order_id: orderId,
    idempotency_key: input.idempotencyKey,
    status: "draft",
    book_title: book.title,
    editor_label: book.editor,
    work_ids: input.book.workIds,
    book_snapshot: book,
    body_pdf_page_count: input.pageCount,
    cover_style: book.coverStyle,
    cover_color: book.coverColor,
    amount_yen: amountYen,
    pricing_version: CURRENT_ORDER_PRICE_VERSION,
    currency: "jpy",
    stripe_livemode: false,
    source_manifest: sourceManifest,
  }).select("order_id, status, created_at").single();
  if (inserted.error || !inserted.data) {
    const raced = await db.from(TABLE).select("*").eq("idempotency_key", input.idempotencyKey).maybeSingle();
    if (!raced.data || raced.error) throw new Error("private_staging_order_flow_create_failed");
    const row = raced.data as PrivateFlowRow;
    if (!sameOrderInputs(row, input, book)) {
      throw new PrivateStagingIdempotencyMismatch(compareOrderInputs(row, input, book));
    }
    const latestModeration = await getPrivateDemoScopeState();
    if (selectedCandidates.some((work) => isPrivateDemoWorkBlocked(work!, latestModeration))) {
      throw new Error("private_staging_candidate_ng");
    }
    return { order: publicDraft(row), duplicate: true, priceStatus: row.amount_yen === null ? "pending" : "ready" };
  }
  const finalModeration = await getPrivateDemoScopeState();
  if (selectedCandidates.some((work) => isPrivateDemoWorkBlocked(work!, finalModeration))) {
    await db.from(TABLE).update({ status: "cancelled", updated_at: new Date().toISOString() })
      .eq("order_id", inserted.data.order_id).eq("status", "draft");
    throw new Error("private_staging_candidate_ng");
  }
  return {
    order: { id: inserted.data.order_id, status: inserted.data.status as PrivateFlowStatus, createdAt: inserted.data.created_at },
    duplicate: false,
    priceStatus: amountYen === null ? "pending" : "ready",
  };
}

function isUuid(value: string): boolean { return UUID_V4.test(value); }

async function orderDirectory(orderId: string, create: boolean): Promise<string | null> {
  if (!isUuid(orderId)) return null;
  await mkdir(ORDER_OUTPUT_ROOT, { recursive: true });
  const root = await lstat(ORDER_OUTPUT_ROOT);
  if (!root.isDirectory() || root.isSymbolicLink()) throw new Error("private_staging_order_output_root_invalid");
  const directory = join(ORDER_OUTPUT_ROOT, orderId);
  try {
    const existing = await lstat(directory);
    if (!existing.isDirectory() || existing.isSymbolicLink()) throw new Error("private_staging_order_output_invalid");
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT" && create) await mkdir(directory, { recursive: false });
    else if (error instanceof Error && "code" in error && error.code === "ENOENT") return null;
    else throw error;
  }
  return directory;
}

async function writeAssetOnce(path: string, bytes: Uint8Array): Promise<void> {
  const buffer = Buffer.from(bytes);
  try {
    await writeFile(path, buffer, { flag: "wx", mode: 0o600 });
  } catch (error) {
    if (!(error && typeof error === "object" && "code" in error && error.code === "EEXIST")) throw error;
    const existing = await readFile(path);
    if (!existing.equals(buffer)) throw new Error("private_staging_order_asset_conflict");
  }
}

export async function savePrivateStagingOrderFiles(orderId: string, formData: FormData): Promise<{ pageCount: number; duplicate: boolean }> {
  if (!isPrivateStagingOrderFlowEnabled()) throw new Error("private_staging_order_flow_disabled");
  const row = await selectOrder(orderId);
  if (!row || !["draft", "files_ready"].includes(row.status)) throw new Error("private_staging_order_not_uploadable");
  const moderation = await getPrivateDemoScopeState();
  const currentCandidates = await currentOrderCandidateMap(row, moderation);
  if (currentCandidates.size !== row.work_ids.length) throw new Error("private_staging_candidate_not_allowed");
  if (formData.getAll("bodyPdf").length !== 1 || formData.getAll("coverPng").length !== 1 ||
      [...formData.keys()].some((key) => key !== "bodyPdf" && key !== "coverPng")) throw new Error("private_staging_order_files_invalid");
  const body = formData.get("bodyPdf");
  const cover = formData.get("coverPng");
  if (!(body instanceof File) || !(cover instanceof File) || body.size < 8 || cover.size < 33 ||
      body.size > MAX_ORDER_ASSET_BYTES || cover.size > MAX_ORDER_ASSET_BYTES) throw new Error("private_staging_order_files_invalid");
  const bodyBytes = new Uint8Array(await body.arrayBuffer());
  const coverBytes = new Uint8Array(await cover.arrayBuffer());
  const bodyResult = await validateBodyPdf(bodyBytes);
  const coverResult = await validateCoverPng(coverBytes, bodyResult.pageCount);
  assertDeclaredPdfPageCount(bodyResult.pageCount, row.body_pdf_page_count);
  const coverLayout = calculateCoverLayout(row.body_pdf_page_count);
  if (!coverLayout || coverResult.width !== coverLayout.pixelWidth || coverResult.height !== coverLayout.pixelHeight) {
    throw new Error("private_staging_order_cover_mismatch");
  }
  const directory = await orderDirectory(orderId, row.status === "draft");
  if (!directory) throw new Error("private_staging_order_output_invalid");
  if (row.status === "files_ready") {
    const existingBody = await readFile(join(directory, "body.pdf")).catch(() => null);
    const existingCover = await readFile(join(directory, "cover.png")).catch(() => null);
    if (!existingBody?.equals(Buffer.from(bodyBytes)) || !existingCover?.equals(Buffer.from(coverBytes)) ||
        row.body_pdf_size_bytes !== bodyBytes.byteLength || row.cover_png_size_bytes !== coverBytes.byteLength) {
      throw new Error("private_staging_order_asset_conflict");
    }
    return { pageCount: bodyResult.pageCount, duplicate: true };
  }
  await writeAssetOnce(join(directory, "body.pdf"), bodyBytes);
  await writeAssetOnce(join(directory, "cover.png"), coverBytes);
  const updated = await serviceClient().from(TABLE).update({
    status: "files_ready",
    body_pdf_size_bytes: bodyBytes.byteLength,
    cover_png_size_bytes: coverBytes.byteLength,
    files_ready_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  }).eq("order_id", orderId).eq("status", "draft").select("order_id").maybeSingle();
  if (updated.error || !updated.data) {
    const after = await selectOrder(orderId);
    if (!after || after.status !== "files_ready") throw new Error("private_staging_order_files_record_failed");
    return { pageCount: bodyResult.pageCount, duplicate: true };
  }
  return { pageCount: bodyResult.pageCount, duplicate: false };
}

export async function getPrivateStagingOrderFlowStatus(orderId: string) {
  const row = await selectOrder(orderId);
  if (!row) return null;
  const price = row.amount_yen === null ? null : { amountYen: row.amount_yen, currency: "JPY" };
  const filesReady = Boolean(row.files_ready_at && row.body_pdf_size_bytes && row.cover_png_size_bytes);
  let rightsEligible = false;
  try {
    const moderation = await getPrivateDemoScopeState();
    rightsEligible = (await currentOrderCandidateMap(row, moderation)).size === row.work_ids.length;
  } catch {
    rightsEligible = false;
  }
  return {
    orderId: row.order_id,
    status: row.status,
    pageCount: row.body_pdf_page_count,
    filesVerified: filesReady,
    quotedAmountYen: price?.amountYen ?? null,
    currency: price?.currency ?? null,
    rightsEligible,
    canCheckout: rightsEligible && filesReady && price !== null && ["files_ready", "checkout_created"].includes(row.status),
    cover: { style: row.cover_style, color: row.cover_color },
    workCount: row.work_ids.length,
    title: row.book_title,
    createdAt: row.created_at,
  };
}

export async function createPrivateStagingOrderCheckout(orderId: string, origin: string): Promise<{
  checkoutUrl?: string;
  checkoutHost?: string;
  alreadyPaid?: boolean;
}> {
  if (!isPrivateStagingOrderFlowEnabled()) throw new Error("private_staging_order_flow_disabled");
  const row = await selectOrder(orderId);
  if (!row) throw new Error("private_staging_order_not_found");
  if (["paid", "assets_ready"].includes(row.status)) return { alreadyPaid: true };
  if (!row.files_ready_at || !row.amount_yen || row.status !== "files_ready" && row.status !== "checkout_created") {
    throw new Error("private_staging_order_not_ready");
  }
  const moderation = await getPrivateDemoScopeState();
  const currentCandidates = await currentOrderCandidateMap(row, moderation);
  if (currentCandidates.size !== row.work_ids.length) {
    if (row.stripe_checkout_session_id) await expireStripeTestSession(row, row.stripe_checkout_session_id);
    throw new Error("private_staging_candidate_not_allowed");
  }
  if (row.stripe_checkout_session_id) {
    const existing = await stripeRequest(`checkout/sessions/${encodeURIComponent(row.stripe_checkout_session_id)}`);
    if (!validStripeSession(existing, row, row.stripe_checkout_session_id)) throw new Error("private_staging_checkout_session_mismatch");
    if (existing.status === "complete" && existing.payment_status === "paid") return { alreadyPaid: true };
    if (existing.status !== "open" || typeof existing.url !== "string" || !existing.url.startsWith("https://checkout.stripe.com/")) {
      throw new Error("private_staging_checkout_not_reusable");
    }
    const [latestModeration, latestFacts] = await Promise.all([
      getPrivateDemoScopeState(),
      getPrivateStagingACandidateFacts(row.work_ids),
    ]);
    const latestCandidates = currentAWorkMap((await resolveAozoraRightsCatalog()).works, latestFacts);
    if (!rowSnapshotMatchesCurrentRights(row, latestCandidates) || row.work_ids.some((workId) => {
      const work = latestCandidates.get(workId);
      return !work || isPrivateDemoWorkBlocked(work, latestModeration);
    })) {
      await expireStripeTestSession(row, row.stripe_checkout_session_id);
      throw new Error("private_staging_candidate_not_allowed");
    }
    return { checkoutUrl: existing.url, checkoutHost: new URL(existing.url).hostname.toLowerCase() };
  }

  const integrationIdentifier = `amuhon_private_staging_${randomAlphabeticSuffix()}`;
  const form = new URLSearchParams({
    mode: "payment",
    locale: "ja",
    customer_email: TEST_EMAIL,
    client_reference_id: row.order_id,
    success_url: `${origin}/order/private-test-result?order_id=${encodeURIComponent(row.order_id)}&session_id={CHECKOUT_SESSION_ID}`,
    cancel_url: `${origin}/order/private-test-result?cancelled=1&order_id=${encodeURIComponent(row.order_id)}`,
    expires_at: String(Math.floor(Date.now() / 1000) + 30 * 60),
    integration_identifier: integrationIdentifier,
    "line_items[0][quantity]": "1",
    "line_items[0][price_data][currency]": "jpy",
    "line_items[0][price_data][unit_amount]": String(row.amount_yen),
    "line_items[0][price_data][product_data][name]": `編む本 本人限定テスト・${row.body_pdf_page_count}ページ`,
    "line_items[0][price_data][product_data][description]": `${row.book_title}／staging・test mode・発送なし・通知なし`,
    "metadata[test_only]": "true",
    "metadata[private_staging_order]": "true",
    "metadata[order_id]": row.order_id,
    "metadata[body_page_count]": String(row.body_pdf_page_count),
    "metadata[work_count]": String(row.work_ids.length),
    "payment_intent_data[metadata][test_only]": "true",
    "payment_intent_data[metadata][private_staging_order]": "true",
    "payment_intent_data[metadata][order_id]": row.order_id,
  });
  const session = await stripeRequest("checkout/sessions", form, `amuhon-private-staging-${row.order_id}`);
  if (!validStripeSession(session, row) || session.status !== "open" || typeof session.url !== "string" ||
      !session.url.startsWith("https://checkout.stripe.com/")) throw new Error("private_staging_checkout_response_invalid");
  const sessionId = session.id as string;
  const updated = await serviceClient().from(TABLE).update({
    status: "checkout_created",
    stripe_checkout_session_id: sessionId,
    updated_at: new Date().toISOString(),
  }).eq("order_id", row.order_id).eq("status", "files_ready").is("stripe_checkout_session_id", null)
    .select("order_id, stripe_checkout_session_id").maybeSingle();
  if (updated.error || !updated.data) {
    const current = await selectOrder(row.order_id);
    if (!current || current.stripe_checkout_session_id !== sessionId) throw new Error("private_staging_checkout_record_failed");
  }
  const [latestModeration, latestFacts] = await Promise.all([
    getPrivateDemoScopeState(),
    getPrivateStagingACandidateFacts(row.work_ids),
  ]);
  const latestCatalog = await resolveAozoraRightsCatalog();
  const latestCandidates = currentAWorkMap(latestCatalog.works, latestFacts);
  if (!rowSnapshotMatchesCurrentRights(row, latestCandidates) || row.work_ids.some((workId) => {
    const work = latestCandidates.get(workId);
    return !work || isPrivateDemoWorkBlocked(work, latestModeration);
  })) {
    const latestRow = await selectOrder(row.order_id);
    if (latestRow) await expireStripeTestSession(latestRow, sessionId);
    throw new Error("private_staging_candidate_not_allowed");
  }
  return { checkoutUrl: session.url, checkoutHost: new URL(session.url).hostname.toLowerCase() };
}

async function expireStripeTestSession(row: PrivateFlowRow, sessionId: string): Promise<boolean> {
  try {
    const session = await stripeRequest(`checkout/sessions/${encodeURIComponent(sessionId)}`);
    if (!validStripeSession(session, row, sessionId)) return false;
    if (session.status === "expired") return true;
    if (session.status !== "open") return false;
    const expired = await stripeRequest(`checkout/sessions/${encodeURIComponent(sessionId)}/expire`, new URLSearchParams());
    return validStripeSession(expired, row, sessionId) && expired.status === "expired";
  } catch {
    return false;
  }
}

export async function expireOpenPrivateStagingCheckoutsForScope(
  scopeType: "author" | "work",
  subjectId: string,
): Promise<{ expired: number; alreadyPaid: number; unresolved: number }> {
  const result = { expired: 0, alreadyPaid: 0, unresolved: 0 };
  if (!isPrivateStagingOrderFlowEnabled()) return { ...result, unresolved: 1 };
  try {
    const catalog = await resolveAozoraRightsCatalog();
    const candidateFacts = await getPrivateStagingACandidateFacts();
    const candidates = filterPrivateStagingACandidateCatalog(catalog.works, candidateFacts);
    const targetWorkIds = new Set(candidates.filter((work) => scopeType === "work"
      ? work.id === subjectId
      : isPrivateDemoWorkBlocked(work, { revision: 0, blockedAuthorIds: [subjectId], blockedWorkIds: [] })).map((work) => work.id));
    if (targetWorkIds.size === 0) return result;

    const db = serviceClient();
    const rows: PrivateFlowRow[] = [];
    const pageSize = 250;
    for (let offset = 0; offset < 5_000; offset += pageSize) {
      const page = await db.from(TABLE).select("*").eq("status", "checkout_created")
        .not("stripe_checkout_session_id", "is", null)
        .order("created_at", { ascending: true }).range(offset, offset + pageSize - 1);
      if (page.error || !Array.isArray(page.data)) return { ...result, unresolved: result.unresolved + 1 };
      rows.push(...page.data as PrivateFlowRow[]);
      if (page.data.length < pageSize) break;
      if (offset + pageSize >= 5_000) result.unresolved += 1;
    }

    for (const row of rows) {
      if (!privateFlowRowMatchesScope(row, scopeType, subjectId, targetWorkIds) || !row.stripe_checkout_session_id) continue;
      try {
        const session = await stripeRequest(`checkout/sessions/${encodeURIComponent(row.stripe_checkout_session_id)}`);
        if (!validStripeSession(session, row, row.stripe_checkout_session_id)) {
          result.unresolved += 1;
        } else if (session.status === "complete" && session.payment_status === "paid") {
          result.alreadyPaid += 1;
        } else if (session.status === "expired") {
          // Already closed.
        } else if (session.status === "open") {
          const expired = await stripeRequest(`checkout/sessions/${encodeURIComponent(row.stripe_checkout_session_id)}/expire`, new URLSearchParams());
          if (validStripeSession(expired, row, row.stripe_checkout_session_id) && expired.status === "expired") result.expired += 1;
          else result.unresolved += 1;
        } else {
          result.unresolved += 1;
        }
      } catch {
        result.unresolved += 1;
      }
    }
  } catch {
    result.unresolved += 1;
  }
  return result;
}

function privateFlowRowMatchesScope(
  row: PrivateFlowRow,
  scopeType: "author" | "work",
  subjectId: string,
  targetWorkIds: ReadonlySet<string>,
): boolean {
  if (row.work_ids.some((workId) => targetWorkIds.has(workId))) return true;
  if (scopeType !== "author") return false;
  return (row.book_snapshot.works ?? []).some((work) =>
    work.catalogRights?.contributors.some((contributor) => ["著者", "作者", "原著者"].includes(contributor.role) &&
      contributor.personIds.some((personId) => normalizeAozoraPersonId(personId) === subjectId)) ?? false,
  );
}

function randomAlphabeticSuffix(): string {
  const letters = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ";
  const bytes = randomBytes(8);
  return [...bytes].map((value) => letters[value % letters.length]).join("");
}

function stripeSecret(): string {
  const key = process.env.STRIPE_SECRET_KEY ?? "";
  if (!isPrivateStagingOrderFlowEnabled() || process.env.STRIPE_MODE !== "test" || !key.startsWith("sk_test_")) {
    throw new Error("private_staging_test_stripe_unavailable");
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
  if (!response.ok || !payload) throw new Error("private_staging_stripe_request_failed");
  return payload as StripeSession;
}

function isRecordValue(value: unknown): value is Record<string, unknown> { return record(value); }

function validStripeSession(session: StripeSession, row: PrivateFlowRow, expectedId?: string): boolean {
  const metadata = isRecordValue(session.metadata) ? session.metadata : null;
  return session.object === "checkout.session" && session.livemode === false && session.mode === "payment" &&
    typeof session.id === "string" && /^cs_test_[A-Za-z0-9]+$/u.test(session.id) &&
    (!expectedId || session.id === expectedId) && session.currency === "jpy" && session.amount_total === row.amount_yen &&
    session.client_reference_id === row.order_id && metadata?.test_only === "true" &&
    metadata.private_staging_order === "true" && metadata.order_id === row.order_id &&
    metadata.body_page_count === String(row.body_pdf_page_count) && metadata.work_count === String(row.work_ids.length);
}

export async function reconcilePrivateStagingOrderPayment(orderId: string, suppliedSessionId: unknown): Promise<{ state: "paid" | "already_paid" }> {
  if (!isPrivateStagingOrderFlowEnabled()) throw new Error("private_staging_order_flow_disabled");
  const row = await selectOrder(orderId);
  if (!row || !row.stripe_checkout_session_id || suppliedSessionId !== row.stripe_checkout_session_id ||
      typeof suppliedSessionId !== "string" || !/^cs_test_[A-Za-z0-9]+$/u.test(suppliedSessionId)) {
    throw new Error("private_staging_payment_session_mismatch");
  }
  const session = await stripeRequest(`checkout/sessions/${encodeURIComponent(suppliedSessionId)}`);
  if (!validStripeSession(session, row, suppliedSessionId)) throw new Error("private_staging_payment_not_verified");
  if (session.status !== "complete" || session.payment_status !== "paid") throw new Error("private_staging_payment_not_complete");
  if (row.status === "assets_ready") return { state: "already_paid" };
  const moderation = await getPrivateDemoScopeState();
  const currentCandidates = await currentOrderCandidateMap(row, moderation);
  if (currentCandidates.size !== row.work_ids.length) throw new Error("private_staging_candidate_not_allowed");

  const directory = await orderDirectory(orderId, false);
  if (!directory) throw new Error("private_staging_order_files_missing");
  const bodyPath = join(directory, "body.pdf");
  const coverPath = join(directory, "cover.png");
  const [bodyStat, coverStat, bodyBytes, coverBytes] = await Promise.all([
    lstat(bodyPath), lstat(coverPath), readFile(bodyPath), readFile(coverPath),
  ]);
  if (!bodyStat.isFile() || bodyStat.isSymbolicLink() || !coverStat.isFile() || coverStat.isSymbolicLink() ||
      bodyStat.size !== row.body_pdf_size_bytes || coverStat.size !== row.cover_png_size_bytes) {
    throw new Error("private_staging_order_files_missing");
  }
  const bodyCheck = await validateBodyPdf(bodyBytes);
  const coverCheck = await validateCoverPng(coverBytes, bodyCheck.pageCount);
  const expectedCover = calculateCoverLayout(row.body_pdf_page_count);
  if (bodyCheck.pageCount !== row.body_pdf_page_count || !expectedCover || coverCheck.width !== expectedCover.pixelWidth ||
      coverCheck.height !== expectedCover.pixelHeight) throw new Error("private_staging_order_files_mismatch");
  if (row.status === "checkout_created") {
    const update = await serviceClient().from(TABLE).update({ status: "paid", paid_at: new Date().toISOString(), updated_at: new Date().toISOString() })
      .eq("order_id", orderId).eq("status", "checkout_created").eq("stripe_checkout_session_id", suppliedSessionId)
      .select("status").maybeSingle();
    if (update.error) throw new Error("private_staging_payment_record_failed");
    if (!update.data) {
      const current = await selectOrder(orderId);
      if (!current || !["paid", "assets_ready"].includes(current.status)) throw new Error("private_staging_payment_record_failed");
    }
  }
  const finalized = await serviceClient().from(TABLE).update({ status: "assets_ready", assets_ready_at: new Date().toISOString(), updated_at: new Date().toISOString() })
    .eq("order_id", orderId).eq("status", "paid").select("status").maybeSingle();
  if (finalized.error) throw new Error("private_staging_asset_state_failed");
  if (!finalized.data) {
    const current = await selectOrder(orderId);
    if (!current || current.status !== "assets_ready") throw new Error("private_staging_asset_state_failed");
    return { state: "already_paid" };
  }
  return { state: "paid" };
}

export async function listPrivateStagingOrderFlowTests() {
  const { data, error } = await serviceClient().from(TABLE)
    .select("order_id, status, book_title, editor_label, work_ids, book_snapshot, body_pdf_page_count, cover_style, cover_color, amount_yen, pricing_version, source_manifest, currency, created_at, paid_at, assets_ready_at, worker_requested_at, pdf_worker_state, notification_capture_state, pdf_worker_page_count")
    .order("created_at", { ascending: false }).limit(30);
  if (error || !data) throw new Error("private_staging_order_flow_list_failed");
  return data.map((row) => {
    const sourceManifest = record(row.source_manifest) ? row.source_manifest : {};
    const priceSnapshot = record(sourceManifest.priceSnapshot) ? sourceManifest.priceSnapshot : {};
    const pricingVersion = typeof row.pricing_version === "string"
      ? row.pricing_version
      : typeof priceSnapshot.pricingVersion === "string" ? priceSnapshot.pricingVersion : null;
    return {
    orderId: row.order_id as string,
    status: row.status as PrivateFlowStatus,
    title: row.book_title as string,
    editor: row.editor_label as string,
    workCount: (row.work_ids as string[]).length,
    works: ((row.book_snapshot as BookData).works ?? []).map((work) => ({ id: work.id, title: work.title, author: work.author, cardUrl: work.cardUrl })),
    editorNotesSummary: summarizeEditorNotes((row.book_snapshot as BookData).editorNotes),
    pageCount: row.body_pdf_page_count as number,
    coverStyle: row.cover_style as CoverStyle,
    coverColor: row.cover_color as CoverColor,
    amountYen: row.amount_yen as number | null,
    pricingVersion,
    currency: row.currency as "jpy",
    createdAt: row.created_at as string,
    paidAt: row.paid_at as string | null,
    assetsReadyAt: row.assets_ready_at as string | null,
    workerRequestedAt: row.worker_requested_at as string | null,
    pdfWorkerState: row.pdf_worker_state as PrivateFlowRow["pdf_worker_state"],
    notificationCaptureState: row.notification_capture_state as PrivateFlowRow["notification_capture_state"],
    renderedPageCount: row.pdf_worker_page_count as number | null,
    testOnly: true as const,
  };
  });
}

export async function requestPrivateStagingOrderWorkerProcessing(orderId: string, actorId: string): Promise<{
  state: "queued" | "already_requested";
  pdfState: PrivateFlowRow["pdf_worker_state"];
  notificationState: PrivateFlowRow["notification_capture_state"];
}> {
  if (!isPrivateStagingOrderFlowEnabled() || !UUID_V4.test(orderId) || !UUID_V4.test(actorId)) {
    throw new Error("private_staging_worker_request_invalid");
  }
  const { data, error } = await serviceClient().rpc("request_amuhon_private_staging_worker_v1", {
    p_order_id: orderId,
    p_actor_id: actorId,
  });
  if (error || !data || typeof data !== "object" || Array.isArray(data)) {
    throw new Error("private_staging_worker_request_failed");
  }
  const result = data as Record<string, unknown>;
  if ((result.state !== "queued" && result.state !== "already_requested") ||
      typeof result.pdfState !== "string" ||
      !["not_requested", "queued", "rendering", "succeeded", "failed", "rights_stopped"].includes(result.pdfState) ||
      typeof result.notificationState !== "string" ||
      !["not_requested", "queued", "sending", "captured", "failed"].includes(result.notificationState)) {
    throw new Error("private_staging_worker_request_response_invalid");
  }
  return {
    state: result.state,
    pdfState: result.pdfState as PrivateFlowRow["pdf_worker_state"],
    notificationState: result.notificationState as PrivateFlowRow["notification_capture_state"],
  };
}

export async function getPrivateStagingOrderFlowForAdmin(orderId: string): Promise<PrivateFlowRow | null> {
  return selectOrder(orderId);
}

export async function readPrivateStagingOrderFlowAsset(orderId: string, asset: "body" | "cover"): Promise<{ bytes: Buffer; filename: string; contentType: string } | null> {
  const row = await selectOrder(orderId);
  if (!row || row.status !== "assets_ready") return null;
  const directory = await orderDirectory(orderId, false);
  if (!directory) return null;
  const filename = asset === "body" ? "body.pdf" : "cover.png";
  const path = join(directory, filename);
  try {
    const stat = await lstat(path);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > MAX_ORDER_ASSET_BYTES) return null;
    return { bytes: await readFile(path), filename: asset === "body" ? "amuhon-private-test-body.pdf" : "amuhon-private-test-cover.png", contentType: asset === "body" ? "application/pdf" : "image/png" };
  } catch {
    return null;
  }
}

export async function readPrivateStagingWorkerAsset(orderId: string, asset: "body" | "cover"): Promise<{ bytes: Buffer; filename: string; contentType: string } | null> {
  if (!UUID_V4.test(orderId)) return null;
  const row = await selectOrder(orderId);
  const objectKey = asset === "body" ? row?.pdf_worker_body_object_key : row?.pdf_worker_cover_object_key;
  const expectedHash = asset === "body" ? row?.pdf_worker_body_sha256 : row?.pdf_worker_cover_sha256;
  const expectedSize = asset === "body" ? row?.pdf_worker_body_size_bytes : row?.pdf_worker_cover_size_bytes;
  if (!row || row.status !== "assets_ready" || row.pdf_worker_state !== "succeeded" ||
      row.pdf_worker_page_count !== row.body_pdf_page_count || !objectKey || !expectedHash ||
      !/^[a-f0-9]{64}$/u.test(expectedHash) || !expectedSize || expectedSize < 1 || expectedSize > MAX_ORDER_ASSET_BYTES ||
      objectKey !== `${orderId}/${objectKey.split("/")[1]}/${asset === "body" ? "body.pdf" : "cover.png"}` ||
      !UUID_V4.test(objectKey.split("/")[1] ?? "")) return null;
  const { data, error } = await serviceClient().storage.from("amuhon-order-files").download(objectKey);
  if (error || !data || data.size !== expectedSize || data.size > MAX_ORDER_ASSET_BYTES) return null;
  const bytes = Buffer.from(await data.arrayBuffer());
  if (asset === "body") {
    const checked = await validateBodyPdf(bytes);
    if (checked.pageCount !== row.body_pdf_page_count || checked.sha256 !== expectedHash) return null;
    return { bytes, filename: "amuhon-private-test-worker-body.pdf", contentType: "application/pdf" };
  }
  const checked = await validateCoverPng(bytes, row.body_pdf_page_count);
  const expectedLayout = calculateCoverLayout(row.body_pdf_page_count);
  if (!expectedLayout || checked.width !== expectedLayout.pixelWidth || checked.height !== expectedLayout.pixelHeight ||
      createHash("sha256").update(bytes).digest("hex") !== expectedHash) return null;
  return { bytes, filename: "amuhon-private-test-worker-cover.png", contentType: "image/png" };
}

export const PRIVATE_STAGING_ORDER_FLOW_UPLOAD_LIMIT = MAX_ORDER_UPLOAD_BODY_BYTES;
