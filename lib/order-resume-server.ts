import {callOrderRpc, paymentEnvironmentMatches, type SupabaseServerConfig} from "./order-checkout-server.ts";
import {getStripeServerConfig, paymentAccount, isCheckoutSessionIdForMode} from "./stripe-mode.ts";
import {paymentEvidence} from "./stripe-paid-evidence.ts";

export async function readStripeObject(path: string, secretKey: string) {
  const response = await fetch("https://api.stripe.com/v1/" + path, {
    method: "GET", headers: { Authorization: "Bearer " + secretKey },
    cache: "no-store", redirect: "error", signal: AbortSignal.timeout(10000),
  });
  if (!response.ok) return null;
  const value: unknown = await response.json();
  return record(value) ? value : null;
}
function record(v:unknown):v is Record<string,unknown> {
  return !!v && typeof v==="object" && !Array.isArray(v);
}

type Owner={p_order_id:string;p_upload_token_hash:string};
type Result={state:"ready"|"open"|"legacy"|"retry"|"pending"|"paid"|"review"|"unknown";
  paid?:boolean; snapshot?:Record<string,unknown>; expired?:unknown[]};
const unknown:Result={state:"unknown"};

// Never send this server-only snapshot or Stripe identifiers to the browser.
export async function inspectResume(db:SupabaseServerConfig,owner:Owner,digest:string,allowReconcile:boolean,
  retirement?:Record<string,unknown>, beforeExpiry?:readonly (string|null)[]):Promise<Result> {
  const stripe=getStripeServerConfig("reconcile");
  const account=paymentAccount();
  if(!stripe || !await paymentEnvironmentMatches(db,account,stripe.livemode)) return unknown;
  const result=retirement ? {ok:true,data:retirement} : await callOrderRpc(db,"amuhon_resume_context",owner);
  const ctx=result.data;
  if(!result.ok || !ctx) return unknown;
  const state=ctx.state;
  if(state==="paid" || state==="review" || state==="ready" || state==="legacy")
    return {state,paid:ctx.paid===true};
  if(state!=="tracked" ||
     !account || !/^acct_[A-Za-z0-9]+$/.test(account) || ctx.orderId!==owner.p_order_id ||
     ctx.digest!==digest || typeof ctx.price!=="string" || !Number.isSafeInteger(ctx.amount) ||
     !Array.isArray(ctx.history) || !ctx.history.length) return unknown;
  const get=(path:string)=>readStripeObject(path,stripe.secretKey);
  const identity=await get("account");
  if(identity?.object!=="account" || identity.id!==account) return unknown;
  const expired=[];
  const observedIntents:(string|null)[]=[];
  const now=Date.now()/1000;
  for(const [index,a] of ctx.history.entries()) {
    const last=index===ctx.history.length-1;
    if(!a || a.account!==account || a.seq!==index+1 || typeof a.id!=="string" ||
       !Number.isSafeInteger(a.expiry) || (!last && a.state!=="closed")) return unknown;
    if(last && a.session===null && (a.state==="reserved" || a.state==="dispatching")) {
      if(a.busyUntil>now) return {state:"pending"};
      // Only the same idempotent reservation may be recovered here.
      return a.retryUntil>now && a.count<3 && !a.intent ? {state:"ready"} : unknown;
    }
    if(!isCheckoutSessionIdForMode(a.session,stripe.mode) || (last && a.state!=="session")) return unknown;
    const path="checkout/sessions/"+a.session;
    const s=await get(path);
    const matches=(m:unknown)=>record(m) && m.order_id===ctx.orderId && m.checkout_attempt_id===a.id &&
      m.edition_digest===digest && m.pricing_version===ctx.price;
    if(!s || s.id!==a.session || s.object!=="checkout.session" || s.mode!=="payment" || s.livemode!==stripe.livemode ||
       s.client_reference_id!==ctx.orderId || !matches(s.metadata) || s.expires_at!==a.expiry ||
       s.amount_total!==ctx.amount || s.currency!=="jpy" || (a.intent!==null && a.intent!==s.payment_intent) ||
       (s.payment_intent!==null && (typeof s.payment_intent!=="string" || !/^pi_[A-Za-z0-9]+$/.test(s.payment_intent))))
      return unknown;
    if(beforeExpiry && beforeExpiry[index]!==s.payment_intent) return unknown;
    observedIntents.push(s.payment_intent);
    if(s.payment_status==="paid" && s.status==="complete" && s.payment_intent) {
      if(!allowReconcile) return {state:"pending"};
      const applied=await callOrderRpc(db,"reconcile_amuhon_stripe_checkout_paid_v1",{
        ...owner,p_checkout_attempt_id:a.id,p_session_id:a.session,p_session_expires_at_epoch:a.expiry,
        p_amount_total:s.amount_total,p_currency:s.currency,p_payment_intent_id:s.payment_intent,p_livemode:stripe.livemode,
        ...await paymentEvidence(s,stripe.secretKey),
      });
      if(!applied.ok || applied.data?.orderId!==ctx.orderId) return unknown;
      if(applied.data?.state==="review_required") return {state:"review"};
      return last && ["paid","already_paid"].includes(String(applied.data?.state)) ? {state:"paid"} : unknown;
    }
    if(s.payment_status!=="unpaid") return unknown;
    if(s.status==="complete") return {state:"pending"};
    if(s.payment_intent!==null) {
      const p=await get("payment_intents/"+s.payment_intent);
      if(!p || p.object!=="payment_intent" || p.id!==s.payment_intent || p.livemode!==stripe.livemode ||
        p.amount!==ctx.amount || p.currency!=="jpy" || !matches(p.metadata)) return unknown;
      if(p.status==="processing" || p.status==="requires_capture" || p.status==="succeeded") return {state:"pending"};
      if(p.amount_received!==0 || (s.status==="expired" ? p.status!=="canceled" :
        !["requires_payment_method","requires_confirmation"].includes(String(p.status)))) return unknown;
    }
    if(last && s.status==="open" && a.expiry>now && typeof s.url==="string") {
      if(!retirement) return {state:"open"};
      if(beforeExpiry || s.recovered_from!=null || (s.after_expiration!=null &&
        (!record(s.after_expiration) || !record(s.after_expiration.recovery) || s.after_expiration.recovery.enabled!==false))) return unknown;
      // Only expire the verified last Session. Re-read the complete history once.
      const response=await fetch("https://api.stripe.com/v1/"+path+"/expire",{
        method:"POST",headers:{Authorization:"Bearer "+stripe.secretKey},cache:"no-store",
        redirect:"error",signal:AbortSignal.timeout(10000),
      });
      if(!response.ok) return unknown;
      const closed=await response.json();
      if(closed?.id!==a.session || closed.status!=="expired" || closed.payment_status!=="unpaid" ||
         closed.payment_intent!==s.payment_intent) return unknown;
      return inspectResume(db,owner,digest,false,retirement,observedIntents);
    }
    if(s.status!=="expired" || (!retirement && a.expiry>now) || s.recovered_from!=null ||
       (s.after_expiration!=null && (!record(s.after_expiration) || !record(s.after_expiration.recovery) ||
         s.after_expiration.recovery.enabled!==false))) return unknown;
    expired.push({session:a.session,expiredUnpaid:true,intent:s.payment_intent,canceledOrAbsent:true});
  }
  return {state:"retry",snapshot:ctx,expired};
}
