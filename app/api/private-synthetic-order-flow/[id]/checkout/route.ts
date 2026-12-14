import { privateDemoOrigin } from "@/lib/private-demo-order";
import { createPrivateSyntheticCheckout, isPrivateSyntheticOrderFlowEnabled } from "@/lib/private-synthetic-order-flow";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function fail(status: number, error: string) {
  return Response.json({ error }, { status, headers: { "Cache-Control": "no-store" } });
}

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  if (!isPrivateSyntheticOrderFlowEnabled() || !privateDemoOrigin(request, true)) {
    return fail(404, "合成データ試験は本人限定のstaging test環境でのみ利用できます。");
  }
  const origin = privateDemoOrigin(request, true);
  if (!origin) return fail(403, "送信元を確認できません。");
  try {
    const { id } = await context.params;
    const result = await createPrivateSyntheticCheckout(id, origin);
    if (result.alreadyPaid) return Response.json({ alreadyPaid: true }, { headers: { "Cache-Control": "no-store" } });
    if (!result.checkoutUrl || result.checkoutHost !== "checkout.stripe.com") return fail(503, "Stripe test Checkoutを確認できません。");
    return Response.json(result, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    const code = error instanceof Error ? error.message : "";
    if (code === "private_synthetic_order_not_found") return fail(404, "試験注文が見つかりません。");
    if (code === "private_synthetic_order_not_ready") return fail(409, "合成ファイルと価格が確定していません。");
    if (code === "private_synthetic_checkout_not_reusable") return fail(409, "既存Checkoutを再利用できません。新規注文の前に状態確認が必要です。");
    if (code === "private_synthetic_flow_disabled") return fail(404, "合成データ試験は設定対象外です。");
    return fail(503, "Stripe test Checkoutを開始できませんでした。");
  }
}
