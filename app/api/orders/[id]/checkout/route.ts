import { createHash, randomUUID } from "node:crypto";
import { inspectResume, readStripeObject } from "../../../../../lib/order-resume-server.ts";

import { readOrderUploadCookie } from "../../../../../lib/order-upload-cookie.ts";
import { hashOrderUploadToken } from "../../../../../lib/order-upload-token.ts";
import {
  CURRENT_ORDER_PRICE_VERSION,
  LEGACY_ORDER_PRICE_VERSION,
  quoteOrderPrice,
} from "../../../../../lib/order-pricing.ts";
import { callOrderRpc, getSupabaseServerConfig, isValidOrderId, expectedOrderOrigin, validOrderPostOrigin } from "../../../../../lib/order-checkout-server.ts";
import { getStripeServerConfig, paymentAccount, isCheckoutSessionIdForMode } from "../../../../../lib/stripe-mode.ts";
import { checkoutRecordExceptionCode, checkoutRecordFailureCode } from "../../../../../lib/order-checkout-diagnostics.ts";
import { isTrustedStripeCheckoutUrl, parseTrustedStripeCheckoutHosts, validateCheckoutSessionResponse } from "../../../../../lib/stripe-checkout-session-validation.ts";
import { isLegacyBuyerAssetFlowEnabled, preprintEnabled } from "../../../../../lib/order-production-gate.ts";
import { parseCommercialRightsDecision } from "../../../../../lib/commercial-rights.ts";
import { resolveAozoraWorkEditionsWithCatalog } from "../../../../../lib/aozora-edition.ts";
import { createAozoraCommercialRightsSnapshot, isAozoraSaleCandidate, sameAozoraRightsFacts } from "../../../../../lib/aozora-commercial-rights.ts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const CHECKOUT_TTL_SECONDS = 60 * 60;
const REQUEST_TIMEOUT_MS = 10_000;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function fail(message: string, status: number) {
  return Response.json({ error: message }, { status, headers: { "Cache-Control": "no-store" } });
}

function checkoutRedirectResponse(checkoutUrl: string) {
  const checkoutHost = new URL(checkoutUrl).hostname.toLowerCase();
  return Response.json({ checkoutUrl, checkoutHost }, { headers: { "Cache-Control": "no-store" } });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

function alreadyPaid() {
  return Response.json({alreadyPaid:true},{headers:{"Cache-Control":"no-store"}});
}

function matchesEdition(session: Record<string, unknown>, digest: string, price: string) {
  return session.payment_status === "unpaid" && isRecord(session.metadata) &&
    session.metadata.edition_digest === digest && session.metadata.pricing_version === price &&
    (session.payment_intent === null ||
      (typeof session.payment_intent === "string" && /^pi_[A-Za-z0-9]+$/.test(session.payment_intent)));
}

function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (isRecord(value)) return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stableJson(value[key])}`).join(",")}}`;
  return JSON.stringify(value);
}

function storedWorkMatchesCurrentCatalog(stored: Record<string, unknown>, current: {
  id: string; title: string; author: string; cardUrl: string; textUrl: string; xhtmlUrl: string;
  contributors: Array<{ name: string; role: string }>;
  sourceMetadata: Record<string, string>;
  sourceSha256: string;
  catalogRights: ReturnType<typeof createAozoraCommercialRightsSnapshot>;
}) {
  const storedRights = stored.catalogRights;
  if (!isRecord(storedRights) || storedRights.schema !== "amuhon-aozora-commercial-rights/v1" ||
      !isAozoraSaleCandidate(current.catalogRights.classification, current.catalogRights) ||
      storedRights.classification !== current.catalogRights.classification || stored.sourceSha256 !== current.sourceSha256) return false;
  return stored.id === current.id && stored.title === current.title && stored.author === current.author &&
    stored.cardUrl === current.cardUrl && stored.textUrl === current.textUrl && stored.xhtmlUrl === current.xhtmlUrl &&
    stableJson(stored.contributors) === stableJson(current.contributors) &&
    stableJson(stored.sourceMetadata) === stableJson(current.sourceMetadata) &&
    sameAozoraRightsFacts(storedRights as unknown as typeof current.catalogRights, current.catalogRights);
}

async function readTrustedCheckoutHosts(supabase: NonNullable<ReturnType<typeof getSupabaseServerConfig>>) {
  try {
    const result = await callOrderRpc(supabase, "get_amuhon_stripe_checkout_allowed_hosts_v1", {});
    if (!result.ok) return { hosts: null, diagnostic: result.status === 401 ? "CHECKOUT_HOST_ALLOWLIST_AUTH_FAILURE" :
      result.status === 403 ? "CHECKOUT_HOST_ALLOWLIST_PERMISSION_FAILURE" :
      result.status === 404 ? "CHECKOUT_HOST_ALLOWLIST_RPC_UNAVAILABLE" : "CHECKOUT_HOST_ALLOWLIST_RPC_FAILURE" };
    const hosts = result.data ? parseTrustedStripeCheckoutHosts(result.data) : null;
    return hosts ? { hosts, diagnostic: null } : { hosts: null, diagnostic: "CHECKOUT_HOST_ALLOWLIST_RESPONSE_INVALID" };
  } catch (error) {
    const timedOut = typeof error === "object" && error !== null && "name" in error &&
      ((error as { name?: unknown }).name === "TimeoutError" || (error as { name?: unknown }).name === "AbortError");
    return { hosts: null, diagnostic: timedOut ? "CHECKOUT_HOST_ALLOWLIST_TIMEOUT" : "CHECKOUT_HOST_ALLOWLIST_TRANSPORT_FAILURE" };
  }
}

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  if (process.env.AMUHON_PRIVATE_DEMO === "1") return fail("非公開の本棚確認中です。決済はまだ利用できません。", 503);
  if (!isLegacyBuyerAssetFlowEnabled() && !preprintEnabled()) return fail("印刷データのサーバー生成を準備中のため、現在は注文を開始できません。", 503);
  if (!validOrderPostOrigin(request)) return fail("送信元を確認できませんでした。画面を再読み込みしてください。", 403);
  const { id: orderId } = await context.params;
  if (!isValidOrderId(orderId)) return fail("注文情報を確認できません。", 404);
  const token = readOrderUploadCookie(request, orderId);
  if (!token) return fail("決済を開始する権限がありません。", 403);
  const stripe = getStripeServerConfig();
  const supabase = getSupabaseServerConfig();
  if (!stripe || !supabase) return fail("決済サービスの設定を確認できません。", 503);

  const tokenHash = hashOrderUploadToken(token);
  const preprint = preprintEnabled();
  const account = paymentAccount();
  const owner = { p_order_id: orderId, p_upload_token_hash: tokenHash };
  let digest = "";
  const readProof = async () => {
    const proof = await callOrderRpc(supabase, "amuhon_checkout_preflight", {
      ...owner, p_account_id: account, p_live: stripe.livemode,
    }).catch(() => null);
    const row = proof?.data;
    if (!proof?.ok || row?.orderId !== orderId || row.livemode !== stripe.livemode ||
        row.state !== "ready" || row.deliveryConfirmed !== true || typeof row.paid !== "boolean" ||
        typeof row.digest !== "string" || !/^[a-f0-9]{64}$/.test(row.digest) ||
        (digest && digest !== row.digest)) return null;
    return { digest: row.digest, paid: row.paid };
  };
  const paymentChanged = () => fail("入金状況を確認できません。再決済せず、注文状況をご確認ください。", 409);
  const confirmPaid = async () => !preprint || (await readProof())?.paid ? alreadyPaid() : paymentChanged();
  try {
    if (preprint) {
      if (!account || !/^acct_[A-Za-z0-9]+$/.test(account)) return paymentChanged();
      const proof = await readProof();
      if (!proof) return paymentChanged();
      digest = proof.digest;
      // Only redirect to the authenticated status screen. No fulfillment decision here.
      if (proof.paid) return alreadyPaid();
    }
    const rights = await callOrderRpc(supabase, "check_amuhon_order_commercial_rights_v1", {
      p_order_id: orderId,
      p_upload_token_hash: tokenHash,
    });
    const approved = parseCommercialRightsDecision(rights.data);
    if (!rights.ok || approved === null) return fail("作品の利用条件を確認できません。決済は開始していません。", 503);
    if (!approved) return fail("この注文の作品は販売用の利用確認が完了していません。決済は開始していません。", 409);

    const storedRightsSnapshot = await callOrderRpc(supabase, "get_amuhon_order_rights_snapshot_v1", {
      p_order_id: orderId,
      p_upload_token_hash: tokenHash,
    });
    const snapshotWorks = storedRightsSnapshot.data?.works;
    if (!storedRightsSnapshot.ok || !Array.isArray(snapshotWorks) || snapshotWorks.length < 1 || snapshotWorks.length > 100 ||
        !snapshotWorks.every(isRecord)) {
      // Payment may have committed between preflight and the unpaid-only snapshot.
      if (preprint && (await readProof())?.paid) return alreadyPaid();
      return fail("注文の作品情報を確認できません。決済は開始していません。", 503);
    }
    const hasOfficialSnapshots = snapshotWorks.some((work) => "catalogRights" in work);
    if (hasOfficialSnapshots) {
      if (!snapshotWorks.every((work) => isRecord(work.catalogRights) && typeof work.id === "string")) {
        return fail("作品の利用条件を確認できません。決済は開始していません。", 409);
      }
      const ids = snapshotWorks.map((work) => work.id as string);
      const currentCatalog = await resolveAozoraWorkEditionsWithCatalog(ids, fetch, true);
      if (currentCatalog.works.length !== snapshotWorks.length || currentCatalog.works.some((current, index) => {
        const stored = snapshotWorks[index];
        return !storedWorkMatchesCurrentCatalog(stored, {
          id: current.id,
          title: current.title,
          author: current.author,
          cardUrl: current.cardUrl,
          textUrl: current.textUrl,
          xhtmlUrl: current.xhtmlUrl,
          contributors: current.contributors.map(({ name, role }) => ({ name, role })),
          sourceMetadata: current.sourceMetadata,
          sourceSha256: current.sourceSha256,
          catalogRights: createAozoraCommercialRightsSnapshot(current, {
            fetchedAt: currentCatalog.catalogFetchedAt,
            sha256: currentCatalog.catalogSha256,
          }),
        });
      })) {
        return fail("作品の公式情報または本文版が注文時から変わったため、決済を停止しました。注文内容を確認してください。", 409);
      }
    }
  } catch {
    return fail("作品の利用条件を確認できません。決済は開始していません。", 503);
  }

  // Load the database-owned allowlist before reserving an attempt, which may
  // move a verified order into ready_for_payment. A missing allowlist must not strand it.
  const allowlist = await readTrustedCheckoutHosts(supabase);
  if (allowlist.diagnostic || !allowlist.hosts) {
    console.error("[checkout] CHECKOUT_HOST_ALLOWLIST_FAILED", allowlist.diagnostic ?? "CHECKOUT_HOST_ALLOWLIST_RESPONSE_INVALID");
    return fail("決済サービスの接続先を確認できませんでした。時間をおいて再試行してください。", 503);
  }
  const trustedHosts = allowlist.hosts;

  let begin: Awaited<ReturnType<typeof callOrderRpc>>;
  const start = { ...owner, p_checkout_attempt_id: randomUUID(), p_livemode: stripe.livemode };
  const redirectIfCurrent = async (url: string, sessionId: string) => {
    if (preprint) {
      const check = await callOrderRpc(supabase,"amuhon_checkout_redirect_allowed",{
        ...owner,p_session_id:sessionId,
      }).catch(()=>null);
      if (!check?.ok || check.data?.allowed !== true) return fail("注文状況を確認中です。再決済せず、注文状況をご確認ください。",409);
    }
    return checkoutRedirectResponse(url);
  };
  let legacyResume = false;
  try {
    if (preprint) {
      if (!account || !/^acct_[A-Za-z0-9]+$/.test(account)) return fail("決済先の設定を確認できません。", 503);
      const resume=await inspectResume(supabase,owner,digest,true);
      if (resume.state==="paid" || resume.paid) return confirmPaid();
      if (resume.state==="review") return fail("運営者が入金記録を確認します。再決済は不要です。",409);
      if (resume.state==="unknown" || resume.state==="pending")
        return fail("お支払いを確認中です。再決済せず、注文状況をご確認ください。",409);
      begin = resume.state==="retry"
        ? await callOrderRpc(supabase,"amuhon_renew_checkout",{...owner,p_account_id:account,
            p_checkout_attempt_id:start.p_checkout_attempt_id,p_snapshot:resume.snapshot,p_expired:resume.expired})
        : await callOrderRpc(supabase,"begin_amuhon_order_checkout_v3",{...start,p_account_id:account});
      // Only reopen a previously recorded v2 session. Never downgrade a failed v3 creation.
      if (resume.state==="legacy" && !begin.ok && (begin.data?.message === "CHECKOUT_HISTORY_UNKNOWN" || begin.data?.message === "CHECKOUT_BINDING_MISMATCH")) {
        const prior = await callOrderRpc(supabase,"get_amuhon_order_payment_reconciliation_v1",owner);
        const old = prior.data;
        if (!prior.ok || !old || old.status !== "ready_for_payment" || old.orderId !== orderId ||
            stripe.livemode || old.livemode !== false || old.filesVerified !== true || old.priceConsistent !== true ||
            !isCheckoutSessionIdForMode(old.sessionId,"test") || typeof old.attemptId !== "string" ||
            !UUID_PATTERN.test(old.attemptId) || typeof old.sessionExpiresAtEpoch !== "number" ||
            old.sessionExpiresAtEpoch <= Date.now()/1000) return fail("以前の決済状況を確認してください。",409);
        begin = await callOrderRpc(supabase,"begin_amuhon_order_checkout_v2",{...start,p_checkout_attempt_id:old.attemptId});
        if (!begin.ok || begin.data?.state !== "session_available" || begin.data.sessionId !== old.sessionId ||
            begin.data.attemptId !== old.attemptId || begin.data.amountYen !== old.amountYen)
          return fail("以前の決済画面を確認できません。",409);
        begin.data.expiresAtEpoch = old.sessionExpiresAtEpoch;
        legacyResume = true;
      }
    } else {
      begin = await callOrderRpc(supabase, "begin_amuhon_order_checkout_v2", start);
    }
  } catch {
    return fail("注文の決済条件を確認できませんでした。時間をおいて再試行してください。", 502);
  }
  if (!begin.ok || !begin.data) return fail("この注文は決済を開始できません。ファイル検証・ページ数・価格を確認してください。", 409);
  if (begin.data.state === "paid" && begin.data.orderId===orderId && begin.data.livemode===stripe.livemode) return confirmPaid();
  try {
    const rightsAfterBegin = await callOrderRpc(supabase, "check_amuhon_order_commercial_rights_v1", {
      p_order_id: orderId,
      p_upload_token_hash: tokenHash,
    });
    const approvedAfterBegin = parseCommercialRightsDecision(rightsAfterBegin.data);
    if (!rightsAfterBegin.ok || approvedAfterBegin === null) return fail("作品の利用条件を確認できません。決済は開始していません。", 503);
    if (!approvedAfterBegin) return fail("この注文の作品は販売対象外になりました。決済は開始していません。", 409);
  } catch {
    return fail("作品の利用条件を確認できません。決済は開始していません。", 503);
  }
  if (preprint) {
    const b = begin.data;
    const price = b.pricingVersion;
    if (b.orderId !== orderId || b.livemode !== stripe.livemode || b.currency !== "JPY" ||
        typeof b.attemptId !== "string" || !UUID_PATTERN.test(b.attemptId) ||
        typeof b.pageCount !== "number" || !Number.isSafeInteger(b.amountYen) ||
        (price !== CURRENT_ORDER_PRICE_VERSION && price !== LEGACY_ORDER_PRICE_VERSION) ||
        quoteOrderPrice(b.pageCount,price)?.amountYen !== b.amountYen ||
        (!legacyResume && (b.requestVersion !== 3 || b.editionDigest !== digest)) ||
        !Number.isSafeInteger(b.expiresAtEpoch) || Number(b.expiresAtEpoch) <= Date.now()/1000)
      return fail("注文版・価格・決済期限を確認できません。",409);
    try {
      const identity = await readStripeObject("account",stripe.secretKey);
      if (identity?.object !== "account" || identity.id !== account) return fail("決済先が一致しません。",503);
      if (b.state === "session_available") {
        if (!isCheckoutSessionIdForMode(b.sessionId,stripe.mode)) return fail("決済状況を確認してください。",409);
        const current = await readStripeObject("checkout/sessions/"+b.sessionId,stripe.secretKey);
        if (!current || current.id !== b.sessionId || current.url !== b.checkoutUrl ||
            current.expires_at !== b.expiresAtEpoch || current.payment_status !== "unpaid" ||
            (!legacyResume && !matchesEdition(current,digest,price)) ||
            validateCheckoutSessionResponse(current,{mode:stripe.mode,livemode:stripe.livemode,orderId,
              attemptId:b.attemptId,amountYen:Number(b.amountYen),expiresAt:Number(b.expiresAtEpoch),
              nowEpochSeconds:Math.floor(Date.now()/1000)},trustedHosts).length)
          return fail("決済画面の状態が変わりました。注文状況を確認してください。",409);
      }
    } catch {
      return fail("決済状況を取得できません。時間をおいて再確認してください。",502);
    }
  }
  if (begin.data.state === "session_available") {
    if (typeof begin.data.sessionId === "string" &&
        isCheckoutSessionIdForMode(begin.data.sessionId, stripe.mode) && begin.data.livemode === stripe.livemode &&
        isTrustedStripeCheckoutUrl(begin.data.checkoutUrl, trustedHosts)) {
      return redirectIfCurrent(begin.data.checkoutUrl as string,begin.data.sessionId);
    }
    return fail("既存の決済画面を安全に確認できませんでした。注文状況を確認してください。", 409);
  }
  const attemptId = begin.data.attemptId;
  const pageCount = begin.data.pageCount;
  const amountYen = begin.data.amountYen;
  const attemptStartedAt = typeof begin.data.attemptStartedAt === "string" ? Date.parse(begin.data.attemptStartedAt) : Number.NaN;
  if (begin.data.state !== (preprint ? "reserved" : "create_session") || begin.data.livemode !== stripe.livemode ||
      typeof attemptId !== "string" || !UUID_PATTERN.test(attemptId) ||
      !Number.isSafeInteger(pageCount) || !Number.isSafeInteger(amountYen) || begin.data.currency !== "JPY" ||
      !Number.isFinite(attemptStartedAt) || attemptStartedAt > Date.now() + 60_000 || attemptStartedAt < Date.now() - 45 * 60_000) {
    return fail("決済情報を安全に確認できませんでした。注文状況を確認してください。", 409);
  }
  const pricingVersion = begin.data.pricingVersion;
  if (pricingVersion !== LEGACY_ORDER_PRICE_VERSION && pricingVersion !== CURRENT_ORDER_PRICE_VERSION) {
    return fail("注文時の価格条件を確認できませんでした。決済を停止しました。", 409);
  }
  const quote = quoteOrderPrice(pageCount as number, pricingVersion);
  if (!quote || quote.amountYen !== amountYen) return fail("サーバーの価格条件が一致しません。決済を停止しました。", 409);

  const origin = process.env.ORDER_APP_ORIGIN && expectedOrderOrigin(request);
  if (!origin) return fail("決済画面の戻り先設定を確認してください。", 503);
  let appOrigin: string;
  try {
    appOrigin = new URL(origin).origin;
    if (appOrigin !== origin.replace(/\/$/, "")) return fail("決済画面の戻り先設定を確認してください。", 503);
  } catch {
    return fail("決済画面の戻り先設定を確認してください。", 503);
  }
  // The DB-issued attempt timestamp keeps the Stripe idempotency request body identical on retries.
  const expiresAt = Math.floor(attemptStartedAt / 1000) + CHECKOUT_TTL_SECONDS;
  if (expiresAt <= Math.floor(Date.now() / 1000) + 30 * 60 || (preprint && expiresAt !== begin.data.expiresAtEpoch)) {
    return fail("決済作成の有効時間が過ぎました。注文状況を確認してください。", 409);
  }
  const params = new URLSearchParams();
  params.set("mode", "payment");
  params.set("payment_method_types[0]", "card");
  params.set("line_items[0][price_data][currency]", "jpy");
  params.set("line_items[0][price_data][unit_amount]", String(quote.amountYen));
  params.set("line_items[0][price_data][product_data][name]", `編む本 製本（本文${quote.pageCount}ページ）`);
  params.set("line_items[0][price_data][product_data][description]", "税込・送料込み");
  params.set("line_items[0][quantity]", "1");
  params.set("client_reference_id", orderId);
  params.set("metadata[order_id]", orderId);
  params.set("metadata[checkout_attempt_id]", attemptId);
  params.set("success_url", `${appOrigin}/order/success?order_id=${encodeURIComponent(orderId)}&session_id={CHECKOUT_SESSION_ID}`);
  params.set("cancel_url", `${appOrigin}/order/cancel?order_id=${encodeURIComponent(orderId)}`);
  params.set("expires_at", String(expiresAt));

  const expectedKey = `amuhon-order-${stripe.mode}-${orderId}-${attemptId}`;
  let idempotencyKey = expectedKey;
  let replay = false;
  if (preprint) {
    for (const [key,value] of Object.entries({order_id:orderId,checkout_attempt_id:attemptId,
      edition_digest:digest,pricing_version:pricingVersion})) {
      params.set(`metadata[${key}]`,value);
      params.set(`payment_intent_data[metadata][${key}]`,value);
    }
    try {
      const claim = await callOrderRpc(supabase,"claim_amuhon_checkout_dispatch",{
        ...start,p_checkout_attempt_id:attemptId,p_account_id:account,
        p_params_hash:createHash("sha256").update(params.toString()).digest("hex"),
      });
      const grant = claim.data;
      const until = typeof grant?.dispatchUntil === "string" ? Date.parse(grant.dispatchUntil) : NaN;
      const now = Date.now();
      if (!claim.ok || !grant || grant.state !== "create_session" || grant.idempotencyKey !== expectedKey ||
          grant.orderId !== orderId || grant.attemptId !== attemptId || grant.livemode !== stripe.livemode ||
          grant.editionDigest !== digest || grant.requestVersion !== 3 || grant.pricingVersion !== pricingVersion ||
          grant.amountYen !== amountYen || grant.currency !== "JPY" || grant.pageCount !== pageCount ||
          grant.expiresAtEpoch !== expiresAt || grant.attemptStartedAt !== begin.data.attemptStartedAt ||
          ![1,2,3].includes(grant.generation as number) || !Number.isFinite(until) || until <= now ||
          now >= attemptStartedAt + 30*60_000 || expiresAt <= Math.floor(now/1000)+1800)
        return fail("決済の処理状況を確認してください。重複を防ぐため新しい決済は開始していません。",409);
      idempotencyKey = grant.idempotencyKey;
      replay = grant.generation !== 1;
    } catch {
      return fail("決済の開始を確認できません。時間をおいて再確認してください。",503);
    }
  }

  let stripeSession: Record<string, unknown> | null = null;
  try {
    const stripeResponse = await fetch("https://api.stripe.com/v1/checkout/sessions", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${stripe.secretKey}`,
        "Content-Type": "application/x-www-form-urlencoded",
        "Idempotency-Key": idempotencyKey,
      },
      body: params,
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (!stripeResponse.ok) return fail("決済画面を作成できませんでした。時間をおいて注文状況を確認してください。", 502);
    stripeSession = await stripeResponse.json() as Record<string, unknown>;
    // Stripe may replay the original open response after the session was paid.
    if (replay) {
      const id = stripeSession?.id;
      if (!isCheckoutSessionIdForMode(id,stripe.mode)) return fail("決済情報を確認できません。",502);
      const current = await readStripeObject("checkout/sessions/"+id,stripe.secretKey);
      if (!current || current.id !== id) return fail("決済状況を確認できません。",502);
      stripeSession = current;
    }
  } catch {
    return fail("決済画面への接続を確認できませんでした。注文状況を確認してから再試行してください。", 502);
  }

  const validationFailures = validateCheckoutSessionResponse(stripeSession, {
    mode: stripe.mode,
    livemode: stripe.livemode,
    amountYen: quote.amountYen,
    orderId,
    attemptId,
    expiresAt,
    nowEpochSeconds: Math.floor(Date.now() / 1000),
  }, trustedHosts);
  if (validationFailures.length > 0) {
    // Log only a fixed allowlisted diagnostic code list. Never include response values or request data.
    console.error("[checkout] STRIPE_SESSION_RESPONSE_REJECTED", validationFailures.join(","));
    return fail("決済サービスの応答を安全に確認できませんでした。注文状況を確認してください。", 502);
  }

  const sessionId = stripeSession.id as string;
  if (preprint && (!matchesEdition(stripeSession,digest,pricingVersion) || stripeSession.expires_at !== expiresAt))
    return fail("決済情報と注文版が一致しません。注文状況を確認してください。",409);
  const checkoutUrl = stripeSession.url as string;
  const stripeExpiry = stripeSession.expires_at as number;

  try {
    const recorded = await callOrderRpc(supabase, preprint ? "record_amuhon_order_checkout_session_v3" : "record_amuhon_order_checkout_session_v2", {
      ...(preprint ? {p_account_id:account,p_intent_id:stripeSession.payment_intent} : {}),
      p_order_id: orderId,
      p_upload_token_hash: tokenHash,
      p_checkout_attempt_id: attemptId,
      p_session_id: sessionId,
      p_session_url: checkoutUrl,
      p_expires_at_epoch: stripeExpiry,
      p_livemode: stripe.livemode,
    });
    const recordFailureCode = checkoutRecordFailureCode(recorded);
    if (recordFailureCode) {
      console.error("[checkout] CHECKOUT_SESSION_RECORD_FAILED", recordFailureCode);
      return fail("決済画面は作成されましたが、注文への記録を確認できませんでした。注文状況を確認してください。", 503);
    }
    if (recorded.data?.state === "paid") {
      return confirmPaid();
    }
    if (preprint && (recorded.data?.sessionId !== sessionId || recorded.data.checkoutUrl !== checkoutUrl ||
        recorded.data.livemode !== stripe.livemode)) return fail("注文への決済記録を確認できません。",503);
  } catch (error) {
    console.error("[checkout] CHECKOUT_SESSION_RECORD_FAILED", checkoutRecordExceptionCode(error));
    return fail("決済画面は作成されましたが、注文への記録を確認できませんでした。注文状況を確認してください。", 503);
  }

  return redirectIfCurrent(checkoutUrl,sessionId);
}
