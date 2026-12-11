import { privateDemoOrigin } from "../../../../../lib/private-demo-order.ts";
import { isPrivateStagingOrderFlowEnabled, PRIVATE_STAGING_ORDER_FLOW_UPLOAD_LIMIT, savePrivateStagingOrderFiles } from "../../../../../lib/private-staging-order-flow.ts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 120;

function fail(status: number, error: string) {
  return Response.json({ error }, { status, headers: { "Cache-Control": "no-store" } });
}

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  if (!isPrivateStagingOrderFlowEnabled() || !privateDemoOrigin(request, true)) return fail(404, "本人限定のstagingテスト環境でのみ利用できます。");
  const { id } = await context.params;
  const rawLength = request.headers.get("content-length");
  if (rawLength !== null && (!/^\d+$/.test(rawLength) || Number(rawLength) > PRIVATE_STAGING_ORDER_FLOW_UPLOAD_LIMIT)) {
    return fail(413, "本文PDFと表紙PNGの合計サイズが上限を超えています。");
  }
  let formData: FormData;
  try { formData = await request.formData(); } catch { return fail(400, "本文PDFと表紙PNGを読み取れません。"); }
  try {
    const result = await savePrivateStagingOrderFiles(id, formData);
    return Response.json({ order: { id, status: "preparing", bodyPdfPageCount: result.pageCount }, duplicate: result.duplicate }, {
      headers: { "Cache-Control": "no-store" },
    });
  } catch (error) {
    const code = error instanceof Error ? error.message : "";
    if (code === "private_staging_order_not_uploadable") return fail(409, "この注文ではファイルを受け付けられません。");
    if (code === "private_staging_order_asset_conflict") return fail(409, "この注文には別のファイルが保存済みです。置き換えはできません。");
    if (code.includes("上限")) return fail(413, code);
    if (code === "private_staging_order_flow_disabled") return fail(404, "本人限定テスト期間外または設定対象外です。");
    return fail(400, "本文PDFまたは表紙PNGが注文内容と一致しません。");
  }
}
