import { adminAuthFailureResponse, requireAdmin } from "../../../../lib/admin-auth.ts";
import { resolveAozoraRightsCatalog } from "../../../../lib/aozora-edition.ts";
import { normalizeAozoraPersonId, normalizeAuthorSearchTerm } from "../../../../lib/aozora-author-search.ts";
import { getPrivateDemoCandidateCatalog, isPrivateDemoScopeSubject, privateDemoAuthorDirectory } from "../../../../lib/private-demo-catalog.ts";
import { parsePrivateDemoModerationInput } from "../../../../lib/private-demo-moderation-contract.ts";
import { getPrivateDemoScopeState, recordPrivateDemoScopeDecision } from "../../../../lib/private-demo-moderation.ts";
import { expireOpenPrivateStagingCheckoutsForScope } from "../../../../lib/private-staging-order-flow.ts";
import { expireOpenPrivateDemoCheckoutsForScope as expireFixedPrivateDemoCheckoutsForScope, privateDemoOrigin } from "../../../../lib/private-demo-order.ts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function fail(status: number, message: string) {
  return Response.json({ error: message }, { status, headers: { "Cache-Control": "no-store, private" } });
}

async function requirePrivateAdmin(request: Request, mutation: boolean) {
  if (!privateDemoOrigin(request, mutation)) return null;
  const auth = await requireAdmin();
  return auth;
}

function latestByTypeAndId(state: Awaited<ReturnType<typeof getPrivateDemoScopeState>>) {
  return new Map((state.currentDecisions ?? []).map((item) => [`${item.scopeType}:${item.subjectId}`, item]));
}

export async function GET(request: Request) {
  const auth = await requirePrivateAdmin(request, false);
  if (!auth) return fail(404, "本人限定の開発環境でのみ利用できます。");
  if (!auth.allowed) return adminAuthFailureResponse(auth);
  try {
    const url = new URL(request.url);
    const query = normalizeAuthorSearchTerm(url.searchParams.get("q")?.slice(0, 120) ?? "");
    const requestedOffset = url.searchParams.get("offset") ?? "0";
    if (!/^\d{1,7}$/u.test(requestedOffset)) return fail(400, "検索位置を確認してください。");
    const offset = Number(requestedOffset);
    const [catalog, state] = await Promise.all([resolveAozoraRightsCatalog(), getPrivateDemoScopeState()]);
    const candidates = getPrivateDemoCandidateCatalog(catalog.works, catalog.sha256);
    const decisions = latestByTypeAndId(state);
    const matching = query ? candidates.filter((work) =>
      normalizeAuthorSearchTerm(work.title).includes(query) ||
      normalizeAuthorSearchTerm(work.author).includes(query) || work.id.includes(query),
    ) : [];
    const page = matching.slice(offset, offset + 25);
    const works = page.map((work) => {
      const workDecision = decisions.get(`work:${work.id}`);
      const blockedAuthor = work.contributors
        .filter((contributor) => ["著者", "作者", "原著者"].includes(contributor.role))
        .flatMap((contributor) => contributor.personIds.map((personId) => normalizeAozoraPersonId(personId)))
        .find((personId) => personId && state.blockedAuthorIds.includes(personId));
      const authorDecision = blockedAuthor ? decisions.get(`author:${blockedAuthor}`) : null;
      const blockedByWork = workDecision?.decision === "ng";
      const blockedByAuthor = Boolean(blockedAuthor);
      return {
        id: work.id,
        title: work.title,
        author: work.author,
        cardUrl: work.cardUrl,
        blocked: blockedByWork || blockedByAuthor,
        blockedByWork,
        blockedByAuthor,
        blockedReason: blockedByWork ? workDecision?.reason ?? null : authorDecision?.reason ?? null,
      };
    });
    return Response.json({
      testOnly: true,
      authors: privateDemoAuthorDirectory(catalog.works, state, catalog.sha256),
      works,
      workTotal: matching.length,
      nextOffset: offset + page.length,
      hasMore: offset + page.length < matching.length,
      history: state.history.slice(0, 50),
    }, { headers: { "Cache-Control": "no-store, private" } });
  } catch {
    return fail(503, "本人限定の対象状態を取得できませんでした。");
  }
}

export async function POST(request: Request) {
  const auth = await requirePrivateAdmin(request, true);
  if (!auth) return fail(404, "本人限定の開発環境でのみ利用できます。");
  if (!auth.allowed) return adminAuthFailureResponse(auth);
  if (!request.headers.get("content-type")?.toLowerCase().startsWith("application/json")) return fail(415, "入力形式を確認してください。");
  const contentLength = Number(request.headers.get("content-length") ?? "0");
  if (Number.isFinite(contentLength) && contentLength > 8_000) return fail(413, "入力が上限を超えています。");
  let raw: unknown;
  try { raw = await request.json(); } catch { return fail(400, "入力を読み取れません。"); }
  const input = parsePrivateDemoModerationInput(raw);
  if (!input) return fail(400, "NG状態、対象、理由を確認してください。");
  try {
    const catalog = await resolveAozoraRightsCatalog();
    const subjectId = input.scopeType === "author" ? normalizeAozoraPersonId(input.subjectId) : input.subjectId;
    if (!subjectId || !isPrivateDemoScopeSubject(input.scopeType, subjectId, catalog.works, catalog.sha256)) {
      return fail(404, "対象が本人限定テスト範囲にありません。");
    }
    await recordPrivateDemoScopeDecision({ ...input, subjectId, actorId: auth.userId });
    let checkoutImpact = { expired: 0, alreadyPaid: 0, unresolved: 0 };
    if (input.decision === "ng") {
      const impacts = await Promise.all([
        expireOpenPrivateStagingCheckoutsForScope(input.scopeType, subjectId),
        expireFixedPrivateDemoCheckoutsForScope(input.scopeType, subjectId),
      ]);
      checkoutImpact = impacts.reduce((total, item) => ({
        expired: total.expired + item.expired,
        alreadyPaid: total.alreadyPaid + item.alreadyPaid,
        unresolved: total.unresolved + item.unresolved,
      }), checkoutImpact);
    }
    return Response.json({ saved: true, checkoutImpact }, { headers: { "Cache-Control": "no-store, private" } });
  } catch {
    return fail(503, "NG状態と操作履歴を保存できませんでした。");
  }
}
