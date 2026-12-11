import { adminAuthFailureResponse, requireAdmin } from "../../../../../../../lib/admin-auth.ts";
import { privateDemoOrigin } from "../../../../../../../lib/private-demo-order.ts";
import { isPrivateStagingOrderFlowEnabled, readPrivateStagingOrderFlowAsset } from "../../../../../../../lib/private-staging-order-flow.ts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function fail(status: number, error: string) {
  return Response.json({ error }, { status, headers: { "Cache-Control": "no-store, private" } });
}

export async function GET(request: Request, context: { params: Promise<{ id: string; asset: string }> }) {
  if (!isPrivateStagingOrderFlowEnabled() || !privateDemoOrigin(request, false)) return fail(404, "本人限定のstagingテスト環境でのみ利用できます。");
  const auth = await requireAdmin();
  if (!auth.allowed) return adminAuthFailureResponse(auth);
  const { id, asset: rawAsset } = await context.params;
  if (rawAsset !== "body" && rawAsset !== "cover") return fail(404, "印刷データを確認できません。");
  try {
    const file = await readPrivateStagingOrderFlowAsset(id, rawAsset);
    if (!file) return fail(404, "決済済みの印刷データを確認できません。");
    return new Response(new Uint8Array(file.bytes), {
      headers: {
        "Content-Type": file.contentType,
        "Content-Length": String(file.bytes.byteLength),
        "Content-Disposition": `attachment; filename="${file.filename}"`,
        "Cache-Control": "no-store, private",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch {
    return fail(503, "印刷データを取得できませんでした。");
  }
}
