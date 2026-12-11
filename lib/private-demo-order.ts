import { createHash, randomUUID } from "node:crypto";
import { lstat, mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { join, relative, sep } from "node:path";

import { classifyAozoraCommercialRights } from "./aozora-commercial-rights.ts";
import { resolveAozoraEditionByXhtmlUrl, resolveAozoraWorkEditionsWithCatalog, type VerifiedAozoraWork } from "./aozora-edition.ts";
import type { BookData, BookWork, CatalogSourceMetadata } from "./book.ts";
import { quoteOrderPrice } from "./order-pricing.ts";
import { calculateCoverLayout, CURRENT_BODY_LAYOUT_VERSION, isSubmissionPageCount } from "./production.ts";
import { PRIVATE_DEMO_120_WORKS, PRIVATE_DEMO_SELECTED_WORKS, type PrivateDemoWorkDefinition } from "./private-demo-works.ts";
import { isPrivateStagingDemoEnabled } from "./private-staging-demo.ts";

const ORDER_SCHEMA = "amuhon-private-demo-order/v1";
const SOURCE_SCHEMA = "amuhon-private-demo-source-manifest/v1";
const SELECTED_PAGE_COUNT = 28;
const TEST_EMAIL = "private-demo@example.invalid";

export type PrivateDemoProfile = {
  id: "private-demo-28" | "private-demo-120";
  pageCount: number;
  coverStyle: "classic";
  coverColor: "red" | "green";
  works: readonly PrivateDemoWorkDefinition[];
  title?: string;
  route: string;
  orderDirectory: string;
  orderSchema: string;
  sourceSchema: string;
};

export const PRIVATE_DEMO_28_PROFILE: PrivateDemoProfile = {
  id: "private-demo-28",
  pageCount: SELECTED_PAGE_COUNT,
  coverStyle: "classic",
  coverColor: "red",
  works: PRIVATE_DEMO_SELECTED_WORKS,
  route: "/private-demo",
  orderDirectory: "private-demo-orders",
  orderSchema: ORDER_SCHEMA,
  sourceSchema: SOURCE_SCHEMA,
};

export const PRIVATE_DEMO_120_PROFILE: PrivateDemoProfile = {
  id: "private-demo-120",
  pageCount: 120,
  coverStyle: "classic",
  coverColor: "green",
  works: PRIVATE_DEMO_120_WORKS,
  title: "ぼくのはじめてつくった本",
  route: "/private-demo/120",
  orderDirectory: "private-demo-orders-120",
  orderSchema: "amuhon-private-demo-order-120/v1",
  sourceSchema: "amuhon-private-demo-source-manifest-120/v1",
};

export type PrivateDemoOrderInput = {
  title: string;
  editor: string;
  workIds: string[];
};

export type PrivateDemoSourceEntry = {
  id: string;
  title: string;
  author: string;
  classification: "A";
  classificationBasis: "official_aozora_copyright_flags";
  classificationReasons: string[];
  textVersion: string;
  cardUrl: string;
  textUrl: string;
  xhtmlUrl: string;
  sourceSha256: string;
  cardMetadata: CatalogSourceMetadata;
  selectedFileMetadata: CatalogSourceMetadata;
  cardFileBaseEditionMismatch: boolean;
};

export type PrivateDemoOrderRecord = {
  schema: string;
  profileId?: PrivateDemoProfile["id"];
  orderId: string;
  createdAt: string;
  stripeCheckoutSessionId: string;
  pageCount: number;
  amountYen: number;
  book: BookData;
  sources: PrivateDemoSourceEntry[];
};

type StripeSession = Record<string, unknown> & {
  id?: unknown;
  url?: unknown;
  object?: unknown;
  livemode?: unknown;
  status?: unknown;
  payment_status?: unknown;
  mode?: unknown;
  currency?: unknown;
  amount_total?: unknown;
  client_reference_id?: unknown;
  metadata?: unknown;
  created?: unknown;
};

function asCatalogMetadata(value: CatalogSourceMetadata): CatalogSourceMetadata {
  return { ...value };
}

async function readOfficialPageBytes(url: string, fetcher: typeof fetch, limit: number): Promise<{ bytes: Uint8Array; contentType: string }> {
  const response = await fetcher(url, {
    redirect: "error",
    cache: "no-store",
    headers: { "User-Agent": "Amuhon/1.0" },
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok || (response.url && response.url !== url) || !response.body) throw new Error("private_demo_official_page_unavailable");
  const chunks: Uint8Array[] = [];
  let length = 0;
  const reader = response.body.getReader();
  try {
    while (true) {
      const item = await reader.read();
      if (item.done) break;
      length += item.value.byteLength;
      if (length > limit) {
        await reader.cancel();
        throw new Error("private_demo_official_page_too_large");
      }
      chunks.push(item.value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { bytes, contentType: response.headers.get("content-type") ?? "" };
}

function decodeOfficialHtml(bytes: Uint8Array, contentType: string): string {
  const head = new TextDecoder("ascii").decode(bytes.subarray(0, Math.min(bytes.length, 2048)));
  const charset = `${contentType} ${head.match(/charset\s*=\s*["']?([^\s"';>]+)/i)?.[1] ?? ""}`;
  if (/shift[_-]?jis|sjis/i.test(charset)) return new TextDecoder("shift_jis").decode(bytes);
  try { return new TextDecoder("utf-8", { fatal: true }).decode(bytes); }
  catch { return new TextDecoder("shift_jis").decode(bytes); }
}

function normalizedOfficialText(html: string): string {
  return html
    .replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, " ")
    .replace(/<[^>]*>/g, " ")
    .replace(/&nbsp;|&#160;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#(\d+);/g, (_match, decimal: string) => String.fromCodePoint(Number(decimal)))
    .replace(/&#x([0-9a-f]+);/gi, (_match, hex: string) => String.fromCodePoint(parseInt(hex, 16)))
    .normalize("NFKC")
    .replace(/[\s\u3000「」『』“”]/gu, "");
}

function hasOfficialText(text: string, value: string): boolean {
  return text.includes(normalizedOfficialText(value));
}

async function verifyOfficialSourceDetails(
  work: VerifiedAozoraWork,
  expected: PrivateDemoWorkDefinition,
  fetcher: typeof fetch,
): Promise<void> {
  const [edition, card] = await Promise.all([
    resolveAozoraEditionByXhtmlUrl(expected.xhtmlUrl, fetcher),
    readOfficialPageBytes(expected.cardUrl, fetcher, 2_000_000),
  ]);
  if (edition.work.sourceSha256 !== work.sourceSha256 || edition.work.id !== expected.catalogId) {
    throw new Error("private_demo_official_edition_changed");
  }
  const editionText = normalizedOfficialText(decodeOfficialHtml(edition.bytes, edition.contentType));
  const cardText = normalizedOfficialText(decodeOfficialHtml(card.bytes, card.contentType));
  if (!hasOfficialText(cardText, expected.title) || !hasOfficialText(cardText, expected.textVersion) ||
      (expected.cardMetadata.firstPublication !== "" && !hasOfficialText(cardText, expected.cardMetadata.firstPublication)) ||
      !hasOfficialText(cardText, expected.cardMetadata.baseText) || !hasOfficialText(cardText, expected.cardMetadata.basePublisher) ||
      !hasOfficialText(editionText, expected.fileMetadata.baseText) ||
      !hasOfficialText(editionText, expected.fileMetadata.basePublisher) ||
      !hasOfficialText(editionText, expected.fileMetadata.inputter) ||
      !hasOfficialText(editionText, expected.fileMetadata.proofreader)) {
    throw new Error("private_demo_official_source_metadata_mismatch");
  }
}

function isLoopbackHost(hostname: string): boolean {
  return hostname === "localhost" || hostname === "127.0.0.1" || hostname === "[::1]";
}

export function privateDemoOrigin(
  request: Request,
  requireSameOrigin = true,
  env: Record<string, string | undefined> = process.env,
): string | null {
  if (privateDemoOriginFailureCode(request, requireSameOrigin, env) !== null) return null;
  const url = new URL(request.url);
  const host = request.headers.get("host")!;
  return requireSameOrigin ? new URL(request.headers.get("origin")!).origin : new URL(`${url.protocol}//${host}`).origin;
}

export function privateDemoOriginFailureCode(
  request: Request,
  requireSameOrigin = true,
  env: Record<string, string | undefined> = process.env,
): string | null {
  const url = new URL(request.url);
  const host = request.headers.get("host")?.trim();
  let hostUrl: URL | null = null;
  try { if (host) hostUrl = new URL(`${url.protocol}//${host}`); } catch { return "host_invalid"; }
  const forwardedHost = request.headers.get("x-forwarded-host");
  const forwardedProto = request.headers.get("x-forwarded-proto");
  if (!isPrivateStagingDemoEnabled(env)) return "environment";
  if (url.protocol !== "http:") return "protocol";
  if (!isLoopbackHost(url.hostname)) return "host_not_loopback";
  if (!hostUrl || hostUrl.protocol !== url.protocol || !isLoopbackHost(hostUrl.hostname) ||
      hostUrl.port !== url.port || hostUrl.pathname !== "/" || hostUrl.search || hostUrl.hash || hostUrl.username || hostUrl.password) {
    return "host_mismatch";
  }
  if (request.headers.has("forwarded")) return "forwarded_header";
  if (forwardedHost !== null && forwardedHost.toLowerCase() !== host!.toLowerCase()) return "forwarded_host_mismatch";
  if (forwardedProto !== null && forwardedProto.toLowerCase() !== url.protocol.slice(0, -1)) return "forwarded_protocol_mismatch";
  const forwardedFor = request.headers.get("x-forwarded-for");
  if (forwardedFor && !["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(forwardedFor.trim())) return "forwarded_client_not_loopback";
  if (requireSameOrigin) {
    const origin = request.headers.get("origin");
    if (!origin) return "origin_missing";
    try {
      const originUrl = new URL(origin);
      if (originUrl.protocol !== url.protocol || !isLoopbackHost(originUrl.hostname) ||
          originUrl.origin !== new URL(`${url.protocol}//${host}`).origin || originUrl.port !== url.port) return "origin_mismatch";
    } catch { return "origin_invalid"; }
  }
  return null;
}

export function parsePrivateDemoOrderInput(value: unknown, profile: PrivateDemoProfile = PRIVATE_DEMO_28_PROFILE): PrivateDemoOrderInput | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const raw = value as Record<string, unknown>;
  if (!raw.book || typeof raw.book !== "object" || Array.isArray(raw.book) || raw.bodyPdfPageCount !== profile.pageCount) return null;
  const book = raw.book as Record<string, unknown>;
  if (book.coverStyle !== profile.coverStyle || book.coverColor !== profile.coverColor || !Array.isArray(book.works) ||
      book.works.length !== profile.works.length ||
      !book.works.every((id, index) => id === profile.works[index]?.id)) return null;
  const title = typeof book.title === "string" ? book.title.trim() : "";
  const editor = typeof book.editor === "string" ? book.editor.trim() : "";
  if (!title || title.length > 200 || (profile.title && title !== profile.title) || /[\u0000-\u001f]/u.test(title) ||
      !editor || editor.length > 100 || /[\u0000-\u001f]/u.test(editor)) return null;
  return { title, editor, workIds: [...profile.works.map((work) => work.id)] };
}

function canonicalWork(work: VerifiedAozoraWork, expected: PrivateDemoWorkDefinition): {
  bookWork: BookWork;
  source: PrivateDemoSourceEntry;
} {
  if (work.id !== expected.catalogId || work.title !== expected.title || work.author !== expected.author ||
      work.cardUrl !== expected.cardUrl || work.xhtmlUrl !== expected.xhtmlUrl ||
      !/^[a-f0-9]{64}$/u.test(work.sourceSha256)) throw new Error("private_demo_source_identity_mismatch");
  const classification = classifyAozoraCommercialRights(work);
  if (classification.classification !== "A") throw new Error("private_demo_official_classification_not_a");
  const sourceMetadata = asCatalogMetadata(expected.fileMetadata);
  return {
    bookWork: {
      id: expected.id,
      title: work.title,
      author: work.author,
      cardUrl: work.cardUrl,
      textUrl: work.textUrl,
      xhtmlUrl: work.xhtmlUrl,
      contributors: work.contributors.map((item) => ({ name: item.name, role: item.role })),
      sourceMetadata,
      sourceSha256: work.sourceSha256,
    },
    source: {
      id: expected.id,
      title: work.title,
      author: work.author,
      classification: "A",
      classificationBasis: "official_aozora_copyright_flags",
      classificationReasons: classification.reasons,
      textVersion: expected.textVersion,
      cardUrl: work.cardUrl,
      textUrl: work.textUrl,
      xhtmlUrl: work.xhtmlUrl,
      sourceSha256: work.sourceSha256,
      cardMetadata: asCatalogMetadata(expected.cardMetadata),
      selectedFileMetadata: sourceMetadata,
      cardFileBaseEditionMismatch: expected.cardMetadata.baseText !== expected.fileMetadata.baseText,
    },
  };
}

export async function resolvePrivateDemoBook(input: PrivateDemoOrderInput, fetcher: typeof fetch = fetch, profile: PrivateDemoProfile = PRIVATE_DEMO_28_PROFILE): Promise<{
  book: BookData;
  sources: PrivateDemoSourceEntry[];
  catalogFetchedAt: string;
  catalogSha256: string;
}> {
  if (input.workIds.length !== profile.works.length ||
      input.workIds.some((id, index) => id !== profile.works[index]?.id)) {
    throw new Error("private_demo_source_identity_mismatch");
  }
  const resolved = await resolveAozoraWorkEditionsWithCatalog(
    profile.works.map((work) => work.catalogId), fetcher, true,
  );
  await Promise.all(resolved.works.map((work, index) => verifyOfficialSourceDetails(work, profile.works[index]!, fetcher)));
  const entries = resolved.works.map((work, index) => canonicalWork(work, profile.works[index]!));
  const price = quoteOrderPrice(profile.pageCount);
  if (!price || !isSubmissionPageCount(profile.pageCount, CURRENT_BODY_LAYOUT_VERSION) ||
      calculateCoverLayout(profile.pageCount) === null) throw new Error("private_demo_print_spec_invalid");
  return {
    book: {
      works: entries.map((entry) => entry.bookWork),
      title: input.title,
      editor: input.editor,
      coverStyle: profile.coverStyle,
      coverColor: profile.coverColor,
      productionLayoutVersion: CURRENT_BODY_LAYOUT_VERSION,
    },
    sources: entries.map((entry) => entry.source),
    catalogFetchedAt: resolved.catalogFetchedAt,
    catalogSha256: resolved.catalogSha256,
  };
}

export function privateDemoStripeReady(env: Record<string, string | undefined> = process.env): boolean {
  const key = env.STRIPE_SECRET_KEY ?? "";
  return env.NODE_ENV === "development" && env.AMUHON_PRIVATE_DEMO === "1" &&
    env.STRIPE_MODE === "test" && key.startsWith("sk_test_");
}

function stripeSecret(): string {
  const key = process.env.STRIPE_SECRET_KEY ?? "";
  if (!privateDemoStripeReady()) {
    throw new Error("private_demo_test_stripe_unavailable");
  }
  return key;
}

async function stripeRequest(path: string, secret: string, form?: URLSearchParams): Promise<StripeSession> {
  const response = await fetch(`https://api.stripe.com/v1/${path}`, {
    method: form ? "POST" : "GET",
    headers: {
      Authorization: `Bearer ${secret}`,
      Accept: "application/json",
      ...(form ? { "Content-Type": "application/x-www-form-urlencoded" } : {}),
    },
    ...(form ? { body: form.toString() } : {}),
    cache: "no-store",
    signal: AbortSignal.timeout(20_000),
  });
  const payload = await response.json().catch(() => null) as Record<string, unknown> | null;
  if (!response.ok || !payload) throw new Error("private_demo_stripe_request_failed");
  return payload as StripeSession;
}

export async function createPrivateDemoCheckout(
  input: PrivateDemoOrderInput,
  origin: string,
  profile: PrivateDemoProfile = PRIVATE_DEMO_28_PROFILE,
  assertScopeAllowed?: () => Promise<void>,
): Promise<{
  orderId: string;
  checkoutUrl: string;
  outputDirectory: string;
}> {
  if (!isPrivateStagingDemoEnabled()) throw new Error("private_staging_demo_disabled");
  const secret = stripeSecret();
  const resolved = await resolvePrivateDemoBook(input, fetch, profile);
  await assertScopeAllowed?.();
  const amount = quoteOrderPrice(profile.pageCount)!.amountYen;
  const orderId = randomUUID();
  const createdAt = new Date().toISOString();
  const orderDirectory = await createOrderDirectory(orderId, profile);
  const sessionForm = new URLSearchParams({
    mode: "payment",
    locale: "ja",
    customer_email: TEST_EMAIL,
    client_reference_id: orderId,
    success_url: `${origin}${profile.route}?orderId=${orderId}&session_id={CHECKOUT_SESSION_ID}`,
    cancel_url: `${origin}${profile.route}?cancelled=1`,
    expires_at: String(Math.floor(Date.now() / 1000) + 30 * 60),
    "line_items[0][quantity]": "1",
    "line_items[0][price_data][currency]": "jpy",
    "line_items[0][price_data][unit_amount]": String(amount),
    "line_items[0][price_data][product_data][name]": `編む本 非公開テスト注文・${profile.pageCount}ページ`,
    "line_items[0][price_data][product_data][description]": `${input.title}／本人限定・test mode・発送なし`,
    "metadata[private_demo_only]": "true",
    "metadata[order_id]": orderId,
    "metadata[body_page_count]": String(profile.pageCount),
    "metadata[private_demo_profile]": profile.id,
    "payment_intent_data[metadata][private_demo_only]": "true",
    "payment_intent_data[metadata][order_id]": orderId,
    "payment_intent_data[metadata][private_demo_profile]": profile.id,
  });
  let session: StripeSession;
  try {
    session = await stripeRequest("checkout/sessions", secret, sessionForm);
  } catch {
    throw new Error("private_demo_checkout_creation_failed");
  }
  const sessionId = session.id;
  const checkoutUrl = session.url;
  const metadata = session.metadata && typeof session.metadata === "object" ? session.metadata as Record<string, unknown> : null;
  if (typeof sessionId !== "string" || !/^cs_test_[A-Za-z0-9]+$/u.test(sessionId) ||
      session.object !== "checkout.session" || session.livemode !== false || session.mode !== "payment" ||
      session.status !== "open" || session.currency !== "jpy" || session.amount_total !== amount ||
      session.client_reference_id !== orderId || metadata?.order_id !== orderId || metadata?.private_demo_only !== "true" ||
      metadata?.body_page_count !== String(profile.pageCount) || metadata?.private_demo_profile !== profile.id ||
      typeof checkoutUrl !== "string" || !checkoutUrl.startsWith("https://checkout.stripe.com/")) {
    throw new Error("private_demo_checkout_response_invalid");
  }
  if (assertScopeAllowed) {
    try {
      await assertScopeAllowed();
    } catch (error) {
      const expired = await stripeRequest(`checkout/sessions/${encodeURIComponent(sessionId)}/expire`, secret, new URLSearchParams()).catch(() => null);
      if (!expired || expired.id !== sessionId || expired.livemode !== false || expired.status !== "expired") {
        throw new Error("private_demo_checkout_expiration_pending");
      }
      throw error;
    }
  }
  const order: PrivateDemoOrderRecord = {
    schema: profile.orderSchema,
    profileId: profile.id,
    orderId,
    createdAt,
    stripeCheckoutSessionId: sessionId,
    pageCount: profile.pageCount,
    amountYen: amount,
    book: resolved.book,
    sources: resolved.sources,
  };
  const sourceManifest = {
    schema: profile.sourceSchema,
    purpose: "private_staging_test_only",
    orderId,
    createdAt,
    privateScope: "owner-only local app connected to the staging test ledger; no commercial order, fulfillment, notification, shipment, or global rights approval",
    globalRightsPolicyChanged: false,
    legalReview: { status: "not_recorded", approver: null, approvalDate: null },
    attorneyConsultation: {
      source: "user_reported",
      reportedOpinion: "青空文庫の方針に従えば著作権について問題ないとの見解",
      lawyerName: null,
      consultationDate: null,
      recordedAsFormalLegalApproval: false,
    },
    catalogFetchedAt: resolved.catalogFetchedAt,
    catalogSha256: resolved.catalogSha256,
    selectedOrder: profile.works.map((work) => work.id),
    bodyPdfPageCount: profile.pageCount,
    cover: { style: profile.coverStyle, color: profile.coverColor },
    sources: resolved.sources,
  };
  try {
    await writeJsonOnce(join(orderDirectory, "order.json"), order);
    await writeJsonOnce(join(orderDirectory, "source-manifest.json"), sourceManifest);
    const stagingDb = await import("./private-staging-demo-db.ts");
    if (profile.id === "private-demo-120") {
      await stagingDb.recordPrivateStaging120TestCheckout({
        orderId,
        title: order.book.title,
        amountYen: amount,
        stripeSessionId: sessionId,
        catalogFetchedAt: resolved.catalogFetchedAt,
        sourceManifest,
      });
    } else {
      await stagingDb.recordPrivateStagingTestCheckout({
        orderId,
        title: order.book.title,
        amountYen: amount,
        stripeSessionId: sessionId,
        catalogFetchedAt: resolved.catalogFetchedAt,
        sourceManifest,
      });
    }
  } catch {
    await stripeRequest(`checkout/sessions/${encodeURIComponent(sessionId)}/expire`, secret, new URLSearchParams()).catch(() => undefined);
    throw new Error("private_staging_test_record_write_failed");
  }
  if (assertScopeAllowed) {
    try {
      await assertScopeAllowed();
    } catch (error) {
      const expired = await stripeRequest(`checkout/sessions/${encodeURIComponent(sessionId)}/expire`, secret, new URLSearchParams()).catch(() => null);
      if (!expired || expired.id !== sessionId || expired.livemode !== false || expired.status !== "expired") {
        throw new Error("private_demo_checkout_expiration_pending");
      }
      throw error;
    }
  }
  return {
    orderId,
    checkoutUrl,
    outputDirectory: relative(process.cwd(), orderDirectory).split(sep).join("/"),
  };
}

async function createOrderDirectory(orderId: string, profile: PrivateDemoProfile): Promise<string> {
  const orderRoot = join(process.cwd(), "tmp", profile.orderDirectory);
  await mkdir(orderRoot, { recursive: true });
  const rootStat = await lstat(orderRoot);
  if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) throw new Error("private_demo_output_root_invalid");
  const directory = join(orderRoot, orderId);
  await mkdir(directory, { recursive: false });
  return directory;
}

export function isPrivateDemoOrderId(value: unknown): value is string {
  return typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu.test(value);
}

async function readOrderForProfile(orderId: string, profile: PrivateDemoProfile): Promise<{ directory: string; order: PrivateDemoOrderRecord } | null> {
  if (!isPrivateDemoOrderId(orderId)) return null;
  try {
    const orderRoot = join(process.cwd(), "tmp", profile.orderDirectory);
    const rootStat = await lstat(orderRoot);
    const directory = join(orderRoot, orderId);
    const dirStat = await lstat(directory);
    if (!rootStat.isDirectory() || rootStat.isSymbolicLink() || !dirStat.isDirectory() || dirStat.isSymbolicLink()) return null;
    const raw = JSON.parse(await readFile(join(directory, "order.json"), "utf8")) as Partial<PrivateDemoOrderRecord>;
    if (raw.schema !== profile.orderSchema || (raw.profileId !== undefined && raw.profileId !== profile.id) || raw.orderId !== orderId ||
        raw.stripeCheckoutSessionId === undefined || raw.pageCount !== profile.pageCount || !raw.book ||
        !Array.isArray(raw.sources) || raw.sources.length !== profile.works.length ||
        !Array.isArray(raw.book.works) || raw.book.works.map((work) => work.id).join(",") !== profile.works.map((work) => work.id).join(",") ||
        raw.book.coverStyle !== profile.coverStyle || raw.book.coverColor !== profile.coverColor ||
        (profile.title !== undefined && raw.book.title !== profile.title)) return null;
    return { directory, order: raw as PrivateDemoOrderRecord };
  } catch {
    return null;
  }
}

export const readPrivateDemoOrder = (orderId: string) => readOrderForProfile(orderId, PRIVATE_DEMO_28_PROFILE);
export const readPrivateDemo120Order = (orderId: string) => readOrderForProfile(orderId, PRIVATE_DEMO_120_PROFILE);

function staticPrivateDemoProfileMatchesScope(profile: PrivateDemoProfile, scopeType: "author" | "work", subjectId: string): boolean {
  return profile.works.some((work) => {
    if (scopeType === "work") return work.catalogId === subjectId;
    const match = /\/cards\/(\d+)\//u.exec(work.cardUrl);
    return match?.[1] === subjectId;
  });
}

function validStaticPrivateDemoSession(session: StripeSession, order: PrivateDemoOrderRecord, profile: PrivateDemoProfile): boolean {
  const metadata = session.metadata && typeof session.metadata === "object" ? session.metadata as Record<string, unknown> : null;
  return session.id === order.stripeCheckoutSessionId && session.object === "checkout.session" && session.livemode === false &&
    session.mode === "payment" && session.currency === "jpy" && session.amount_total === order.amountYen &&
    session.client_reference_id === order.orderId && metadata?.private_demo_only === "true" &&
    metadata.order_id === order.orderId && metadata.body_page_count === String(order.pageCount) &&
    metadata.private_demo_profile === profile.id;
}

export async function expireOpenPrivateDemoCheckoutsForScope(
  scopeType: "author" | "work",
  subjectId: string,
): Promise<{ expired: number; alreadyPaid: number; unresolved: number }> {
  const result = { expired: 0, alreadyPaid: 0, unresolved: 0 };
  const profiles = [PRIVATE_DEMO_28_PROFILE, PRIVATE_DEMO_120_PROFILE];
  const matchingProfiles = profiles.filter((profile) => staticPrivateDemoProfileMatchesScope(profile, scopeType, subjectId));
  if (matchingProfiles.length === 0) return result;
  if (!privateDemoStripeReady()) return { ...result, unresolved: 1 };
  const secret = stripeSecret();
  for (const profile of matchingProfiles) {
    const root = join(process.cwd(), "tmp", profile.orderDirectory);
    let entries;
    try {
      const stat = await lstat(root);
      if (!stat.isDirectory() || stat.isSymbolicLink()) { result.unresolved += 1; continue; }
      entries = await readdir(root, { withFileTypes: true });
    } catch (error) {
      if (error && typeof error === "object" && "code" in error && error.code === "ENOENT") continue;
      result.unresolved += 1;
      continue;
    }
    for (const entry of entries) {
      if (!entry.isDirectory() || !isPrivateDemoOrderId(entry.name)) continue;
      const saved = await readOrderForProfile(entry.name, profile);
      if (!saved) { result.unresolved += 1; continue; }
      if (!saved.order.sources.some((source) => profile.works.some((work) => work.id === source.id)) ||
          !profile.works.some((work) => scopeType === "work" ? work.catalogId === subjectId : /\/cards\/(\d+)\//u.exec(work.cardUrl)?.[1] === subjectId)) continue;
      try {
        const session = await stripeRequest(`checkout/sessions/${encodeURIComponent(saved.order.stripeCheckoutSessionId)}`, secret);
        if (!validStaticPrivateDemoSession(session, saved.order, profile)) result.unresolved += 1;
        else if (session.status === "complete" && session.payment_status === "paid") result.alreadyPaid += 1;
        else if (session.status === "expired") { /* already closed */ }
        else if (session.status === "open") {
          const expired = await stripeRequest(`checkout/sessions/${encodeURIComponent(saved.order.stripeCheckoutSessionId)}/expire`, secret, new URLSearchParams());
          if (validStaticPrivateDemoSession(expired, saved.order, profile) && expired.status === "expired") result.expired += 1;
          else result.unresolved += 1;
        } else result.unresolved += 1;
      } catch {
        result.unresolved += 1;
      }
    }
  }
  return result;
}

export async function verifyPrivateDemoPaidSession(order: PrivateDemoOrderRecord, suppliedSessionId: unknown): Promise<{
  created: number;
  paymentIntentPresent: boolean;
}> {
  if (suppliedSessionId !== order.stripeCheckoutSessionId || !/^cs_test_[A-Za-z0-9]+$/u.test(String(suppliedSessionId))) {
    throw new Error("private_demo_session_mismatch");
  }
  const session = await stripeRequest(`checkout/sessions/${encodeURIComponent(String(suppliedSessionId))}`, stripeSecret());
  const metadata = session.metadata && typeof session.metadata === "object" ? session.metadata as Record<string, unknown> : null;
  if (session.id !== suppliedSessionId || session.object !== "checkout.session" || session.livemode !== false ||
      session.status !== "complete" || session.payment_status !== "paid" || session.mode !== "payment" ||
      session.currency !== "jpy" || session.amount_total !== order.amountYen || session.client_reference_id !== order.orderId ||
      metadata?.private_demo_only !== "true" || metadata?.order_id !== order.orderId ||
      metadata?.body_page_count !== String(order.pageCount) ||
      (order.profileId !== undefined && metadata?.private_demo_profile !== order.profileId) || !Number.isSafeInteger(session.created)) {
    throw new Error("private_demo_payment_not_verified");
  }
  return { created: session.created as number, paymentIntentPresent: typeof session.payment_intent === "string" };
}

export async function resolveOrderSourceText(
  order: PrivateDemoOrderRecord,
  origin: string,
): Promise<Array<{ id: string; title: string; author: string; text: string }>> {
  const profile = order.profileId === PRIVATE_DEMO_120_PROFILE.id ? PRIVATE_DEMO_120_PROFILE : PRIVATE_DEMO_28_PROFILE;
  const current = await resolveAozoraWorkEditionsWithCatalog(profile.works.map((work) => work.catalogId), fetch, true);
  if (current.works.length !== order.sources.length) throw new Error("private_demo_source_count_changed");
  const result = [];
  for (const [index, work] of current.works.entries()) {
    const savedWork = order.book.works[index];
    const source = order.sources[index];
    const expected = profile.works[index];
    if (!savedWork || !source || !expected || work.id !== expected.catalogId || source.id !== expected.id ||
        savedWork.id !== expected.id || work.title !== source.title || work.title !== savedWork.title ||
        work.author !== source.author || work.author !== savedWork.author ||
        work.cardUrl !== source.cardUrl || work.cardUrl !== savedWork.cardUrl ||
        work.xhtmlUrl !== source.xhtmlUrl || work.xhtmlUrl !== savedWork.xhtmlUrl ||
        work.sourceSha256 !== source.sourceSha256 || work.sourceSha256 !== savedWork.sourceSha256 ||
        classifyAozoraCommercialRights(work).classification !== "A") throw new Error("private_demo_source_changed");
    await verifyOfficialSourceDetails(work, expected, fetch);
    const url = new URL("/api/aozora", origin);
    url.searchParams.set("url", work.xhtmlUrl);
    url.searchParams.set("ruby", "1");
    const response = await fetch(url, { cache: "no-store", signal: AbortSignal.timeout(30_000) });
    const payload = await response.json().catch(() => null) as Record<string, unknown> | null;
    if (!response.ok || !payload || payload.sourceUrl !== work.xhtmlUrl || payload.sourceSha256 !== work.sourceSha256 ||
        typeof payload.text !== "string" || !payload.text.trim()) throw new Error("private_demo_source_text_mismatch");
    result.push({ id: expected.id, title: work.title, author: work.author, text: payload.text });
  }
  return result;
}

export async function writeBytesOnce(path: string, bytes: Uint8Array): Promise<{ sha256: string; byteLength: number }> {
  const hash = createHash("sha256").update(bytes).digest("hex");
  try {
    await writeFile(path, bytes, { flag: "wx", mode: 0o600 });
  } catch (error) {
    if (!(error && typeof error === "object" && "code" in error && error.code === "EEXIST")) throw error;
    const existing = await readFile(path);
    const existingHash = createHash("sha256").update(existing).digest("hex");
    if (existingHash !== hash) throw new Error("private_demo_existing_asset_conflict");
  }
  return { sha256: hash, byteLength: bytes.byteLength };
}

export async function writeJsonOnce(path: string, value: unknown): Promise<void> {
  const bytes = Buffer.from(`${JSON.stringify(value, null, 2)}\n`, "utf8");
  try {
    await writeFile(path, bytes, { flag: "wx", mode: 0o600 });
  } catch (error) {
    if (!(error && typeof error === "object" && "code" in error && error.code === "EEXIST")) throw error;
    const existing = await readFile(path);
    if (!existing.equals(bytes)) throw new Error("private_demo_existing_record_conflict");
  }
}
