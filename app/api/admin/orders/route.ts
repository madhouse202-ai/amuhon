import { adminAuthFailureResponse, requireAdmin } from "../../../../lib/admin-auth.ts";
import { createAdminServiceClient } from "../../../../lib/admin-data.ts";
import { paymentStates } from "../../../../lib/admin-payment-labels.ts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const auth = await requireAdmin();
  if (!auth.allowed) return adminAuthFailureResponse(auth);
  const params = new URL(request.url).searchParams;
  const filter = params.get("filter") ?? "all";
  const offset = Number(params.get("offset") ?? 0);
  if (!["all","attention",...Object.keys(paymentStates)].includes(filter) ||
      !Number.isSafeInteger(offset) || offset < 0 || offset > 2147483647) {
    return Response.json({error:"絞り込み条件を確認してください。"},{status:400,headers:{"Cache-Control":"no-store"}});
  }
  const supabase = createAdminServiceClient();
  if (!supabase) return Response.json({ error: "注文管理サービスを利用できません。" }, { status: 503, headers: { "Cache-Control": "no-store" } });
  try {
    const { data, error } = await supabase.rpc("amuhon_admin_payment_list",{p_filter:filter,p_offset:offset});
    if (error || !data || typeof data !== "object" || Array.isArray(data) || !Array.isArray((data as Record<string, unknown>).orders)) {
      return Response.json({ error: "注文一覧を取得できませんでした。" }, { status: 502, headers: { "Cache-Control": "no-store" } });
    }
    const page = data as {orders:unknown[];total:number;attention:number};
    if (!Number.isSafeInteger(page.total) || !Number.isSafeInteger(page.attention)) throw Error();
    return Response.json({ orders:page.orders,total:page.total,attention:page.attention }, { headers: { "Cache-Control": "no-store, private" } });
  } catch {
    return Response.json({ error: "注文一覧を取得できませんでした。" }, { status: 502, headers: { "Cache-Control": "no-store" } });
  }
}
