import { privateDemoOrigin } from "../../../../../lib/private-demo-order.ts";
import { createPrivateStagingOrderCheckout, isPrivateStagingOrderFlowEnabled } from "../../../../../lib/private-staging-order-flow.ts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function fail(status: number, error: string) {
  return Response.json({ error }, { status, headers: { "Cache-Control": "no-store" } });
}

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  if (!isPrivateStagingOrderFlowEnabled() || !privateDemoOrigin(request, true)) return fail(404, "本人限定のstagingテスト環境でのみ利用できます。");
  const { id } = await context.params;
  const origin = privateDemoOrigin(request, true);
  if (!origin) return fail(403, "送信元を確認できません。");
  try {
    const result = await createPrivateStagingOrderCheckout(id, origin);
    if (result.alreadyPaid) return Response.json({ alreadyPaid: true }, { headers: { "Cache-Control": "no-store" } });
    if (!result.checkoutUrl || !result.checkoutHost) return fail(503, "Stripeテスト決済を開始できません。");
    return Response.json(result, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    const code = error instanceof Error ? error.message : "";
    if (code === "private_staging_order_not_found") return fail(404, "注文を確認できません。");
    if (code === "private_staging_order_not_ready") return fail(409, "印刷データとテスト価格の確認が終わっていません。");
    if (code.startsWith("private_staging_candidate")) return fail(409, "選択した作品は現行権利台帳のA候補ではないか、権利情報の変更または利用停止があります。決済画面は開始していません。");
    if (code === "private_staging_checkout_not_reusable") return fail(409, "以前のCheckoutは再利用できません。新しい注文を作る前に運営者へ確認してください。");
    if (code === "private_staging_order_flow_disabled") return fail(404, "本人限定テスト期間外または設定対象外です。");
    return fail(503, "StripeのテストCheckoutを確認できません。");
  }
}
