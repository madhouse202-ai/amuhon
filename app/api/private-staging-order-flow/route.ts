import { createPrivateStagingOrderDraft, isPrivateStagingOrderFlowEnabled, parsePrivateStagingOrderDraft } from "../../../lib/private-staging-order-flow.ts";
import { privateDemoOrigin } from "../../../lib/private-demo-order.ts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function fail(status: number, error: string) {
  return Response.json({ error }, { status, headers: { "Cache-Control": "no-store" } });
}

export async function POST(request: Request) {
  if (!isPrivateStagingOrderFlowEnabled() || !privateDemoOrigin(request, true)) return fail(404, "本人限定のstagingテスト環境でのみ利用できます。");
  if (!request.headers.get("content-type")?.toLowerCase().startsWith("application/json")) return fail(415, "注文内容の形式を確認できません。");
  const contentLength = Number(request.headers.get("content-length") ?? "0");
  if (Number.isFinite(contentLength) && contentLength > 512_000) return fail(413, "注文内容が上限を超えています。");
  let raw: unknown;
  try { raw = await request.json(); } catch { return fail(400, "注文内容を読み取れません。"); }
  const input = parsePrivateStagingOrderDraft(raw);
  if (!input) return fail(400, "作品・ページ数・表紙の内容を確認してください。");
  try {
    const result = await createPrivateStagingOrderDraft(input);
    return Response.json(result, { status: result.duplicate ? 200 : 201, headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    const code = error instanceof Error ? error.message : "";
    if (code === "private_staging_idempotency_mismatch") return fail(409, "同じ送信キーに別の注文内容が割り当てられています。新しい注文内容で開始してください。");
    if (code.startsWith("private_staging_candidate") || code === "private_staging_source_changed") return fail(409, "選択した作品は初期30作家の本人限定テスト対象外、または管理者によりNG停止されています。");
    if (code === "private_staging_order_flow_disabled") return fail(404, "本人限定テスト期間外または設定対象外です。");
    return fail(503, "本人限定の注文記録を作成できませんでした。");
  }
}
