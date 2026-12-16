import { adminAuthFailureResponse, requireAdmin } from "../../../../../../../lib/admin-auth.ts";
import { privateDemoOrigin } from "../../../../../../../lib/private-demo-order.ts";
import { isPrivateStagingOrderFlowEnabled, readPrivateStagingWorkerAsset } from "../../../../../../../lib/private-staging-order-flow.ts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function fail(status: number, error: string) {
  return Response.json({ error }, { status, headers: { "Cache-Control": "no-store, private" } });
}

export async function GET(request: Request, context: { params: Promise<{ id: string; asset: string }> }) {
  if (!isPrivateStagingOrderFlowEnabled() || !privateDemoOrigin(request, false)) {
    return fail(404, "本人限定のstaging管理画面からのみ取得できます。");
  }
  const auth = await requireAdmin();
  if (!auth.allowed) return adminAuthFailureResponse(auth);
  const { id, asset } = await context.params;
  if (asset !== "body" && asset !== "cover") return fail(404, "Worker生成ファイルがありません。");
  try {
    const file = await readPrivateStagingWorkerAsset(id, asset);
    if (!file) return fail(404, "検証済みWorker生成ファイルがありません。");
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
    return fail(503, "Worker生成ファイルを取得できませんでした。");
  }
}
