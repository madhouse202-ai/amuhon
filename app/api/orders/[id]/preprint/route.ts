import { validateOrderCustomer } from "../../../../../lib/order.ts";
import { paymentEnvironmentMatches } from "../../../../../lib/order-checkout-server.ts";
import { readStripeObject } from "../../../../../lib/order-resume-server.ts";
import { preprintEnabled } from "../../../../../lib/order-production-gate.ts";
import { callOrderRpc, getSupabaseServerConfig, isValidOrderId, validOrderPostOrigin } from "../../../../../lib/order-checkout-server.ts";
import { readOrderUploadCookie } from "../../../../../lib/order-upload-cookie.ts";
import { hashOrderUploadToken } from "../../../../../lib/order-upload-token.ts";
import { getStripeServerConfig, paymentAccount, isCheckoutSessionIdForMode } from "../../../../../lib/stripe-mode.ts";
import { wakePreprint } from "../../../../../lib/preprint-wake.ts";

async function expireUnpaid(id: string, session: string) {
  const stripe = getStripeServerConfig();
  if (!stripe || !isCheckoutSessionIdForMode(session,stripe.mode)) return false;
  const identity = await readStripeObject("account", stripe.secretKey);
  if (identity?.object !== "account" || identity.id !== paymentAccount()) return false;
  const url = "https://api.stripe.com/v1/checkout/sessions/" + encodeURIComponent(session);
  for (const method of ["GET","POST"]) {
    const response = await fetch(url + (method === "POST" ? "/expire" : ""), {
      method, headers: {Authorization: "Bearer " + stripe.secretKey}, cache:"no-store",
      redirect:"error", signal:AbortSignal.timeout(10000),
    });
    if (!response.ok) return false;
    const s = await response.json();
    if (s.id !== session || s.livemode !== stripe.livemode || s.mode !== "payment" || s.payment_status !== "unpaid" ||
        s.client_reference_id !== id || s.metadata?.order_id !== id) return false;
    if (s.status === "expired") return true;
    if (s.status !== "open") return false;
  }
  return false;
}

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
      const retire = (session: string | null) => callOrderRpc(config,"retire_amuhon_preprint",{...args,p_expired_session:session});
      let result = await retire(null);
      if (!result.ok) return reply(503);
      const session = result.data?.session;
      if (typeof session === "string" && await expireUnpaid(id,session)) result = await retire(session);
      if (result.ok && result.data?.paid === true) return reply(200,{paid:true});
      return result.ok && result.data?.retired === true ? reply(200,{retired:true}) : reply(409);
    }
    if (body?.action !== "confirm" || typeof body.digest !== "string" || !/^[a-f0-9]{64}$/.test(body.digest)) return reply(400);
    const {customer} = validateOrderCustomer(body.customer);
    if (!customer) return reply(400);
    const saved = await callOrderRpc(config,"confirm_amuhon_preprint_delivery",{
      ...args,p_customer:customer,p_digest:body.digest,
    });
    return saved.ok && Object.is(saved.data,true) ? reply(200,{confirmed:true}) : reply(409);
  } catch { return reply(503); }
}
