import { privateDemoOrigin } from "@/lib/private-demo-order";
import { getPrivateSyntheticOrder, isPrivateSyntheticOrderFlowEnabled } from "@/lib/private-synthetic-order-flow";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  if (!isPrivateSyntheticOrderFlowEnabled() || !privateDemoOrigin(request, false)) {
    return Response.json({ error: "合成データ試験は本人限定です。" }, { status: 404, headers: { "Cache-Control": "no-store" } });
  }
  try {
    const { id } = await context.params;
    const order = await getPrivateSyntheticOrder(id);
    if (!order) return Response.json({ error: "試験注文が見つかりません。" }, { status: 404, headers: { "Cache-Control": "no-store" } });
    return Response.json({ order }, { headers: { "Cache-Control": "no-store" } });
  } catch {
    return Response.json({ error: "試験注文の状態を取得できません。" }, { status: 503, headers: { "Cache-Control": "no-store" } });
  }
}
