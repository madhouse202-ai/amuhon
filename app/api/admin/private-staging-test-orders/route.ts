import { adminAuthFailureResponse, requireAdmin } from "../../../../lib/admin-auth.ts";
import { privateDemoOrigin } from "../../../../lib/private-demo-order.ts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function fail(status: number, message: string) {
  return Response.json({ error: message }, { status, headers: { "Cache-Control": "no-store" } });
}

export async function GET(request: Request) {
  if (!privateDemoOrigin(request, false)) return fail(404, "非公開のstagingテスト環境でのみ利用できます。");
  const auth = await requireAdmin();
  if (!auth.allowed) return adminAuthFailureResponse(auth);
  try {
    const db = await import("../../../../lib/private-staging-demo-db.ts");
    return Response.json({ orders: await db.listPrivateStagingTestOrders() }, { headers: { "Cache-Control": "no-store, private" } });
  } catch {
    return fail(503, "本人限定テスト注文を取得できませんでした。");
  }
}
