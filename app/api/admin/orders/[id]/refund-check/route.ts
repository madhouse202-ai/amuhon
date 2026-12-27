import { adminAuthFailureResponse, requireAdmin, validAdminMutationOrigin } from "../../../../../../lib/admin-auth.ts";
import { isUuid } from "../../../../../../lib/admin-authorization.ts";
import { serverPaymentRecords, paymentOperationEnabled } from "../../../../../../lib/order-production-gate.ts";
import { checkRefundEvents } from "../../../../../../lib/refund-events.ts";

export async function POST(request:Request, context:{params:Promise<{id:string}>}) {
  const auth=await requireAdmin();
  if (!auth.allowed) return adminAuthFailureResponse(auth);
  const {id}=await context.params;
  if (!validAdminMutationOrigin(request) || !serverPaymentRecords() || !paymentOperationEnabled("reconcile") || !isUuid(id) || request.body!==null)
    return new Response(null,{status:403});
  try {
    const ok=await checkRefundEvents(id,null);
    return Response.json({ok},{status:ok?200:409,headers:{"Cache-Control":"private, no-store"}});
  } catch {return new Response(null,{status:503});}
}
