
import { NextResponse } from "next/server.js";
import { timingSafeEqual } from "node:crypto";
import { hasUnresolvedAozoraText, splitAozoraTextIntoPages } from "../../../lib/book-layout.ts";
import { resolveAozoraEditionByXhtmlUrl } from "../../../lib/aozora-edition.ts";
import { AOZORA_ATTRIBUTION_NOTICE, createAozoraCommercialRightsSnapshot, isAozoraSaleCandidate } from "../../../lib/aozora-commercial-rights.ts";
import { editionEncoding, extractEditionText } from "../../../lib/aozora-body.ts";
import { callOrderRpc, getSupabaseServerConfig } from "../../../lib/order-checkout-server.ts";
import { parseCommercialRightsApproval } from "../../../lib/commercial-rights.ts";

type TextPart = {
  type: "text";
  text: string;
};

type ContentPart = TextPart;
const AOZORA_FETCH_TIMEOUT_MS = 20_000;
const headers = { "Cache-Control": "no-store, private" };

function isTrustedRendererRequest(request: Request): boolean {
  const configured = process.env.AMUHON_PDF_WORKER_SECRET;
  const supplied = request.headers.get("x-amuhon-pdf-worker-secret");
  if (!configured || configured.length < 32 || !supplied) return false;
  const hostname = new URL(request.url).hostname;
  if (!new Set(["localhost", "127.0.0.1", "::1"]).has(hostname)) return false;
  const expectedBytes = Buffer.from(configured, "utf8");
  const suppliedBytes = Buffer.from(supplied, "utf8");
  return expectedBytes.length === suppliedBytes.length && timingSafeEqual(expectedBytes, suppliedBytes);
}

function makeContent(text: string): ContentPart[] {
  return text ? [{ type: "text", text }] : [];
}

/**
 * 青空文庫のURLだけ許可する
 */
function isAllowedAozoraUrl(value: string): boolean {
  try {
    const url = new URL(value);

    return (
      url.protocol === "https:" &&
      (url.hostname === "aozora.gr.jp" ||
        url.hostname === "www.aozora.gr.jp")
    );
  } catch {
    return false;
  }
}

export async function GET(request: Request) {
  try {
    const requestUrl = new URL(request.url);
    const { searchParams } = requestUrl;
    const includeInternalRights = isTrustedRendererRequest(request);
    const sourceUrl = searchParams.get("url");

    if (!sourceUrl || !isAllowedAozoraUrl(sourceUrl)) {
      return NextResponse.json(
        { error: "有効な青空文庫のURLを指定してください。" },
        { status: 400 }
      );
    }

    const upstreamSignal = AbortSignal.timeout(AOZORA_FETCH_TIMEOUT_MS);
    let edition: Awaited<ReturnType<typeof resolveAozoraEditionByXhtmlUrl>>;
    try {
      edition = await resolveAozoraEditionByXhtmlUrl(sourceUrl, async (input, init) => {
        return fetch(input, { ...init, signal: upstreamSignal });
      });
    } catch {
      if (upstreamSignal.aborted) {
        return NextResponse.json(
          { error: "青空文庫からの応答がタイムアウトしました。再試行してください。" },
          { status: 504 },
        );
      }
      return NextResponse.json(
        { error: "青空文庫から本文を取得できませんでした。" },
        { status: 502 }
      );
    }
    // A saved URL and a renderer credential never substitute for current rights.
    const { work } = edition;
    const catalogRights = createAozoraCommercialRightsSnapshot(work, {
      fetchedAt: edition.catalogFetchedAt, sha256: edition.catalogSha256,
    });
    const denied = () => NextResponse.json({ error: "現在利用できない作品です。" }, { status: 403, headers });
    const unavailable = () => NextResponse.json({ error: "作品の利用条件を確認できません。" }, { status: 503, headers });
    if (!catalogRights || !isAozoraSaleCandidate(catalogRights.classification, catalogRights)) return denied();
    const config = getSupabaseServerConfig();
    if (!config) return unavailable();
    const result = await callOrderRpc(config, "check_amuhon_works_commercial_rights_v1", {
      p_works: [{
        id: work.id, title: work.title, author: work.author, cardUrl: work.cardUrl,
        textUrl: work.textUrl, xhtmlUrl: work.xhtmlUrl, sourceMetadata: work.sourceMetadata,
        contributors: work.contributors.map(({ name, role }) => ({ name, role })),
        sourceSha256: work.sourceSha256, catalogRights,
      }],
    }).catch(() => null);
    const approval = result?.ok && result.status === 200 ? parseCommercialRightsApproval(result.data) : null;
    if (!approval) return unavailable();
    if (!approval.approved) return denied();
    const [notice] = approval.notices;
    if (approval.notices.length !== 1 || notice.workId !== work.id ||
        notice.sourceSha256 !== work.sourceSha256 || notice.conditions !== AOZORA_ATTRIBUTION_NOTICE) return unavailable();

    const bytes = edition.bytes;
    const contentType = edition.contentType;

    const includeRuby = new URL(request.url).searchParams.get("ruby") === "1";
    const text = extractEditionText(bytes, editionEncoding(bytes, contentType), includeRuby);
    if (!text) {
      return NextResponse.json(
        { error: "本文を抽出できませんでした。" },
        { status: 422 }
      );
    }

    if (new URL(request.url).searchParams.get("estimate") === "1") {
      const pages = splitAozoraTextIntoPages(text, 1);
      const readiness = hasUnresolvedAozoraText(pages) ? "preparing" :
        /〔画像|［＃|\uFFFD/u.test(text) ? "review" : "checked";
      return NextResponse.json({ pageCount: pages.length, readiness, sourceUrl, sourceSha256: edition.work.sourceSha256 }, { headers });
    }

    return NextResponse.json({
      text,
      content: makeContent(text),
      sourceUrl: edition.work.xhtmlUrl,
      sourceSha256: edition.work.sourceSha256,
      ...(includeInternalRights ? { catalogRights } : {}),
    }, { headers });
  } catch {
    console.error("[aozora] AOZORA_TEXT_RESOLUTION_FAILURE");

    return NextResponse.json(
      { error: "本文の取得中にエラーが発生しました。" },
      { status: 500 }
    );
  }
}
