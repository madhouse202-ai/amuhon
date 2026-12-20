import {
  adminAuthFailureResponse,
  requireAdmin,
  validAdminMutationOrigin,
} from "../../../../../../lib/admin-auth.ts";
import { privateDemoOrigin } from "../../../../../../lib/private-demo-order.ts";
import {
  isPrivateStagingOrderFlowEnabled,
  requestPrivateStagingOrderWorkerProcessing,
} from "../../../../../../lib/private-staging-order-flow.ts";
import { hasUnexpectedRequestBody } from "../../../../../../lib/admin-authorization.ts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function fail(status: number, error: string) {
  return Response.json({ error }, { status, headers: { "Cache-Control": "no-store, private" } });
}

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  if (!isPrivateStagingOrderFlowEnabled() || !privateDemoOrigin(request, true) || !validAdminMutationOrigin(request)) {
    return fail(404, "本人限定のstaging管理画面からのみ実行できます。");
  }
  const auth = await requireAdmin();
  if (!auth.allowed) return adminAuthFailureResponse(auth);
  const { id } = await context.params;
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id) ||
      await hasUnexpectedRequestBody(request)) {
    return fail(400, "指定注文を確認できません。");
  }
  try {
    const result = await requestPrivateStagingOrderWorkerProcessing(id, auth.userId);
    return Response.json(result, { headers: { "Cache-Control": "no-store, private" } });
  } catch (error) {
    const code = error instanceof Error ? error.message : "";
    if (code === "private_staging_worker_request_invalid") return fail(404, "指定注文を確認できません。");
    if (code === "private_staging_worker_request_failed") return fail(409, "決済済みの本人限定注文だけを処理依頼できます。");
    return fail(503, "Worker処理の依頼を記録できませんでした。");
  }
}
