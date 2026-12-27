import { isUuid } from "./admin-authorization.ts";
import { getSupabaseServerConfig, callOrderRpc } from "./order-checkout-server.ts";
import { readStripeObject } from "./order-resume-server.ts";
import { getStripeServerConfig, paymentAccount, isCheckoutSessionIdForMode } from "./stripe-mode.ts";
import { reconcileRefunds } from "./refund-reconciliation.ts";

type Row = Record<string,unknown>;
export const refundEvents = ["refund.created","refund.updated","refund.failed","charge.refund.updated","charge.refunded"];

// The caller verifies the raw signature, event mode and account first.
// A Refund object does not necessarily carry livemode. Its Charge and Intent must.
export function refundReference(event:Row, live:boolean) {
  const obj=(event.data as {object?:Row})?.object;
  const charge=event.type==="charge.refunded";
  if (!obj || obj.object!==(charge?"charge":"refund") || obj.currency!=="jpy" ||
      ((charge || obj.livemode!==undefined) && obj.livemode!==live)) return null;
  const amount=charge?obj.amount_refunded:obj.amount;
  const id=charge?obj.id:obj.charge;
  if (typeof id!=="string" || !/^ch_[A-Za-z0-9]+$/.test(id) ||
      typeof obj.payment_intent!=="string" || !/^pi_[A-Za-z0-9]+$/.test(obj.payment_intent) ||
      (!charge && (typeof obj.id!=="string" || !/^re_[A-Za-z0-9]+$/.test(obj.id))) ||
      typeof amount!=="number" || !Number.isSafeInteger(amount) || amount<=0) return null;
  return {id:event.id,kind:event.type,intent:obj.payment_intent,charge:id,refund:charge?null:obj.id,amount};
}

export async function checkRefundEvents(order:string|null,event:Row|null) {
  const operation=event ? "webhook" : "reconcile";
  const stripe=getStripeServerConfig(operation), account=paymentAccount(), db=getSupabaseServerConfig();
  if (!stripe || !account || !db) throw Error("REFUND_CONFIG");
  const rpc=async(name:string,args:Row)=>{
    const result=await callOrderRpc(db,name,args);
    if (!result.ok || !result.data) throw Error("REFUND_RPC");
    return result.data;
  };
  const get=async(path:string)=>{
    const result=await readStripeObject(path,stripe.secretKey);
    if (!result) throw Error("REFUND_READ");
    return result;
  };
  const context=await rpc("amuhon_refund_targets_for_check",{
    p_order_id:order,p_account_id:account,p_live:stripe.livemode,p_event:event,
  });
  if (!isUuid(context.order) || (order && order!==context.order) || !Array.isArray(context.items) ||
      !context.items.length) return false;
  if (order && !isUuid(context.scan)) return false;
  const identity=await get("account");
  if (identity.object!=="account" || identity.id!==account) throw Error("REFUND_ACCOUNT");
  let verified=true;
  for (const item of context.items) {
    const pid=item.intent;
    if (typeof pid!=="string" || !/^pi_[A-Za-z0-9]+$/.test(pid)) return false;
    const list=async()=>{
      const data:Row[]=[];
      for(let page=0;page<10;page++){
        const cursor=data.at(-1)?.id;
        if (page && (typeof cursor!=="string" || !/^re_[A-Za-z0-9]+$/.test(cursor))) throw Error("REFUND_CURSOR");
        const part=await get("refunds?limit=100&payment_intent="+pid+(page?"&starting_after="+cursor:""));
        if(part.object!=="list" || !Array.isArray(part.data) || typeof part.has_more!=="boolean") throw Error("REFUND_PAGE");
        data.push(...part.data);
        if(!part.has_more) return data;
        if(!part.data.length) break;
      }
      throw Error("REFUND_INCOMPLETE");
    };
    // A clean admin scan must not freeze an unrelated, unrefunded payment.
    // Once evidence exists, begin the hold before re-reading authoritative state.
    if (!event && !item.known && !item.events.length) {
      const probe=await list();
      if (probe.length===0) continue;
    }
    const result=await reconcileRefunds(context.order,pid,rpc,async()=>{
      if (!isCheckoutSessionIdForMode(item.session,stripe.mode)) throw Error("REFUND_SESSION");
      const intent=await get("payment_intents/"+pid);
      if (typeof intent.latest_charge!=="string" || !/^ch_[A-Za-z0-9]+$/.test(intent.latest_charge)) throw Error("REFUND_CHARGE");
      const [session,charge,data]=await Promise.all([get("checkout/sessions/"+item.session),
        get("charges/"+intent.latest_charge),list()]);
      if (session.id!==item.session || item.events.some((ref:Row)=>ref.charge!==charge.id ||
          (ref.refund!==null && !data.some(row=>row.id===ref.refund && row.amount===ref.amount))))
        throw Error("REFUND_REFERENCE");
      return {account:identity,session,intent,charge,refunds:{complete:true,data}};
    },operation);
    if (!["partial","full","pending","failed"].includes(String(result.result))) verified=false;
  }
  if (order && verified) {
    const end=await rpc("finish_amuhon_refund_scan",{
      p_order_id:order,p_account_id:account,p_live:stripe.livemode,p_scan:context.scan,
    });
    return end.finished===true;
  }
  return verified;
}
