
import { NextResponse } from "next/server";
import { timingSafeEqual } from "node:crypto";
import { estimateBodyPageCount } from "@/lib/book-layout";
import { resolveAozoraEditionByXhtmlUrl } from "@/lib/aozora-edition.ts";
import { createAozoraCommercialRightsSnapshot } from "@/lib/aozora-commercial-rights.ts";
import { editionEncoding, extractEditionText } from "@/lib/aozora-body.ts";

type TextPart = {
  type: "text";
  text: string;
};

type ContentPart = TextPart;
const AOZORA_FETCH_TIMEOUT_MS = 20_000;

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
      return NextResponse.json({ pageCount: estimateBodyPageCount(text), sourceUrl, sourceSha256: edition.work.sourceSha256 });
    }

    const catalogRights = includeInternalRights ? createAozoraCommercialRightsSnapshot(edition.work, {
      fetchedAt: edition.catalogFetchedAt,
      sha256: edition.catalogSha256,
    }) : undefined;

    return NextResponse.json({
      text,
      content: makeContent(text),
      sourceUrl: edition.work.xhtmlUrl,
      sourceSha256: edition.work.sourceSha256,
      ...(catalogRights ? { catalogRights } : {}),
    }, includeInternalRights ? { headers: { "Cache-Control": "no-store, private" } } : undefined);
  } catch {
    console.error("[aozora] AOZORA_TEXT_RESOLUTION_FAILURE");

    return NextResponse.json(
      { error: "本文の取得中にエラーが発生しました。" },
      { status: 500 }
    );
  }
}
