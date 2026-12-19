import { privateDemoOrigin } from "../../../../../lib/private-demo-order.ts";
import { isPrivateStagingOrderFlowEnabled, reconcilePrivateStagingOrderPayment } from "../../../../../lib/private-staging-order-flow.ts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function fail(status: number, error: string) {
  return Response.json({ error }, { status, headers: { "Cache-Control": "no-store" } });
}

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  if (!isPrivateStagingOrderFlowEnabled() || !privateDemoOrigin(request, true)) return fail(404, "本人限定のstagingテスト環境でのみ利用できます。");
  let body: unknown;
  try { body = await request.json(); } catch { return fail(400, "Stripeの照合情報を読み取れません。"); }
  const sessionId = body && typeof body === "object" && !Array.isArray(body)
    ? (body as Record<string, unknown>).sessionId : null;
  try {
    const { id } = await context.params;
    const result = await reconcilePrivateStagingOrderPayment(id, sessionId);
    return Response.json(result, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    const code = error instanceof Error ? error.message : "";
    if (code === "private_staging_payment_not_complete") return fail(409, "Stripeテスト決済はまだ完了していません。");
    if (code.startsWith("private_staging_candidate")) return fail(409, "権利候補または利用停止状態が変わったため、注文の確定を停止しました。");
    if (code === "private_staging_order_files_missing") return fail(409, "印刷ファイルを確認できません。運営者へお知らせください。");
    if (code === "private_staging_order_flow_disabled") return fail(404, "本人限定テスト期間外または設定対象外です。");
    return fail(503, "Stripeとの注文照合を完了できませんでした。");
  }
}
