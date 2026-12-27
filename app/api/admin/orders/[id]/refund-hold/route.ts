import { isUuid } from "../../../../../../lib/admin-authorization.ts";
import { adminAuthFailureResponse, requireAdmin, validAdminMutationOrigin } from "../../../../../../lib/admin-auth.ts";
import { createAdminServiceClient } from "../../../../../../lib/admin-data.ts";
import { paymentAccount, getStripeServerConfig } from "../../../../../../lib/stripe-mode.ts";

export const runtime = "nodejs";
const reply = (status: number, data: Record<string, unknown> = {}) =>
  Response.json(data, {status, headers: {"Cache-Control":"no-store, private"}});

export async function POST(request: Request, context: {params: Promise<{id:string}>}) {
  const auth = await requireAdmin();
  if (!auth.allowed) return adminAuthFailureResponse(auth);
  if (!validAdminMutationOrigin(request)) return reply(403);
  const {id} = await context.params;
  if (!isUuid(id) || !/^application\/json(?:;|$)/i.test(request.headers.get("content-type") ?? "")) return reply(400);
  const input = await request.json().catch(() => null);
  if (!input || typeof input !== "object" || Array.isArray(input) ||
      Object.keys(input).some(k => !["operationId","reason","intent","yen"].includes(k)) ||
      !isUuid(input.operationId) || !["duplicate","cancel","production","delivery","unknown"].includes(input.reason) ||
      !(input.intent === null || (typeof input.intent === "string" && /^pi_[A-Za-z0-9]{1,128}$/.test(input.intent))) ||
      !(input.yen === null || (input.intent && Number.isSafeInteger(input.yen) && input.yen > 0))) return reply(400);

  const stripe = getStripeServerConfig("reconcile");
  const account = paymentAccount();
  const db = createAdminServiceClient();
  if (!db || !stripe || !account) return reply(503);
  try {
    const {data,error} = await db.rpc("start_amuhon_refund_hold", {
      p_order_id:id, p_admin_user_id:auth.userId, p_operation_id:input.operationId,
      p_reason:input.reason, p_intent:input.intent, p_yen:input.yen,
      p_account_id:account, p_live:stripe.livemode,
    });
    if (error) return reply(409);
    if (!data || data.held !== true || !isUuid(data.caseId)) return reply(502);
    return reply(200,{held:true,fulfillmentAtStart:data.fulfillmentAtStart});
  } catch { return reply(503); }
}
