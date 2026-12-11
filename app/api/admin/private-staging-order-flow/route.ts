import { adminAuthFailureResponse, requireAdmin } from "../../../../lib/admin-auth.ts";
import { privateDemoOrigin } from "../../../../lib/private-demo-order.ts";
import { isPrivateStagingOrderFlowEnabled, listPrivateStagingOrderFlowTests } from "../../../../lib/private-staging-order-flow.ts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function fail(status: number, error: string) {
  return Response.json({ error }, { status, headers: { "Cache-Control": "no-store, private" } });
}

export async function GET(request: Request) {
  if (!isPrivateStagingOrderFlowEnabled() || !privateDemoOrigin(request, false)) return fail(404, "本人限定のstagingテスト環境でのみ利用できます。");
  const auth = await requireAdmin();
  if (!auth.allowed) return adminAuthFailureResponse(auth);
  try {
    return Response.json({ orders: await listPrivateStagingOrderFlowTests() }, { headers: { "Cache-Control": "no-store, private" } });
  } catch {
    return fail(503, "本人限定テスト注文を取得できませんでした。");
  }
}
