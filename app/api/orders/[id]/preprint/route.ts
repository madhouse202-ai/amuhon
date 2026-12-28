import { fulfillmentEnvironment } from "../../../../../lib/stripe-mode.ts";
import { validateOrderCustomer } from "../../../../../lib/order.ts";
import { paymentEnvironmentMatches } from "../../../../../lib/order-checkout-server.ts";
import { inspectResume } from "../../../../../lib/order-resume-server.ts";
import { preprintEnabled } from "../../../../../lib/order-production-gate.ts";
import { callOrderRpc, getSupabaseServerConfig, isValidOrderId, validOrderPostOrigin } from "../../../../../lib/order-checkout-server.ts";
import { readOrderUploadCookie } from "../../../../../lib/order-upload-cookie.ts";
import { hashOrderUploadToken } from "../../../../../lib/order-upload-token.ts";
import { getStripeServerConfig, paymentAccount } from "../../../../../lib/stripe-mode.ts";
import { wakePreprint } from "../../../../../lib/preprint-wake.ts";

export async function POST(request: Request, context: {params:Promise<{id:string}>}) {
  const {id} = await context.params;
  const reply = (status: number, data: Record<string,unknown> = {}) =>
    Response.json(data,{status,headers:{"Cache-Control":"no-store"}});
  if (!preprintEnabled() || !isValidOrderId(id) || !validOrderPostOrigin(request)) return reply(403);
  const cookie = readOrderUploadCookie(request,id);
  if (!cookie) return reply(403);
  const config = getSupabaseServerConfig();
  if (!config) return reply(503);
  const args = {p_order_id:id,p_token:hashOrderUploadToken(cookie)};
  try {
    if (!request.headers.get("content-type")?.startsWith("application/json") ||
        Number(request.headers.get("content-length")) > 8192) return reply(400);
    const raw = await request.text();
    if (raw.length > 8192) return reply(413);
    const body = JSON.parse(raw);
    if (body?.action === "wake") {
      const started = await wakePreprint(request,config,id,args.p_token);
      return reply(200,{started});
    }
    if (body?.action === "retire") {
      const stripe = getStripeServerConfig();
      if (!stripe || !await paymentEnvironmentMatches(config,paymentAccount(),stripe.livemode)) return reply(503);
      if(typeof body.digest!=="string" || !/^[a-f0-9]{64}$/.test(body.digest)) return reply(400);
      const retire = (snapshot:unknown=null, expired:unknown=null) =>
        callOrderRpc(config,"retire_amuhon_preprint",{...args,p_next_digest:body.digest,p_snapshot:snapshot,p_expired:expired});
      let result = await retire();
      const ctx = result.data?.context;
      if(result.ok && ctx && typeof ctx==="object" && "digest" in ctx && typeof ctx.digest==="string") {
        const checked = await inspectResume(config,{p_order_id:id,p_upload_token_hash:args.p_token},
          ctx.digest,false,ctx);
        if(checked.state!=="retry" || !checked.expired || !checked.snapshot) return reply(409);
        result=await retire(checked.snapshot,checked.expired);
      }
      if(!result.ok) return reply(503);
      return result.data?.retired===true && typeof result.data.replacementKey==="string"
        ? reply(200,{retired:true,replacementKey:result.data.replacementKey}) : reply(409);
    }
    if (body?.action !== "confirm" || typeof body.digest !== "string" || !/^[a-f0-9]{64}$/.test(body.digest)) return reply(400);
    const {customer} = validateOrderCustomer(body.customer);
    if (!customer) return reply(400);
    const binding = fulfillmentEnvironment();
    if (!binding || !await paymentEnvironmentMatches(config,binding.p_account_id,binding.p_live)) return reply(503);
    const saved = await callOrderRpc(config,"confirm_amuhon_preprint_delivery",{
      ...binding,
      ...args,p_customer:customer,p_digest:body.digest,
    });
    return saved.ok && Object.is(saved.data,true) ? reply(200,{confirmed:true}) : reply(409);
  } catch { return reply(503); }
}
