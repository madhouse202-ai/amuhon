import { privateDemoOrigin } from "../../../../../lib/private-demo-order.ts";
import { getPrivateStagingOrderFlowStatus, isPrivateStagingOrderFlowEnabled } from "../../../../../lib/private-staging-order-flow.ts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  if (!isPrivateStagingOrderFlowEnabled() || !privateDemoOrigin(request, false)) {
    return Response.json({ error: "本人限定のstagingテスト環境でのみ利用できます。" }, { status: 404, headers: { "Cache-Control": "no-store" } });
  }
  const { id } = await context.params;
  try {
    const status = await getPrivateStagingOrderFlowStatus(id);
    if (!status) return Response.json({ error: "注文を確認できません。" }, { status: 404, headers: { "Cache-Control": "no-store" } });
    return Response.json(status, { headers: { "Cache-Control": "no-store" } });
  } catch {
    return Response.json({ error: "注文状況を取得できません。" }, { status: 503, headers: { "Cache-Control": "no-store" } });
  }
}
