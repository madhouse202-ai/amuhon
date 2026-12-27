import { isCheckoutSessionIdForMode, paymentAccount, getStripeServerConfig } from "./stripe-mode.ts";
import { isUuid } from "./admin-authorization.ts";

type Row = Record<string, unknown>;
type Snapshot = {
  account: Row;
  session: Row;
  intent: Row;
  charge: Row;
  // The trusted reader must collect every page for this charge, without status filters.
  refunds: {complete:boolean; data:Row[]};
};
type Rpc = (name:string, args:Row) => Promise<Row>;
const amount = (n:unknown): n is number => typeof n==="number" && Number.isSafeInteger(n) && n>0;

// Server-only boundary. No Stripe writes, raw API payload storage or client-supplied evidence.
function project(snapshot: Snapshot, account:string, live:boolean, order:string, intentId:string) {
  const {session:s,intent:p,charge:c,refunds}=snapshot;
  const meta=s.metadata as Row;
  const intentMeta=p.metadata as Row;
  if (snapshot.account.object!=="account" || snapshot.account.id!==account ||
      !isCheckoutSessionIdForMode(s.id,live?"live":"test") || s.object!=="checkout.session" ||
      s.livemode!==live || s.mode!=="payment" || s.status!=="complete" || s.payment_status!=="paid" ||
      s.payment_intent!==intentId || s.client_reference_id!==order || meta.order_id!==order ||
      !["order_id","checkout_attempt_id","edition_digest","pricing_version"].every(
        key=>typeof meta[key]==="string" && meta[key]===intentMeta[key]) ||
      p.object!=="payment_intent" || p.id!==intentId || p.status!=="succeeded" || p.livemode!==live ||
      !amount(p.amount) || p.amount!==p.amount_received || p.amount!==s.amount_total ||
      c.object!=="charge" || typeof c.id!=="string" || !/^ch_[A-Za-z0-9]+$/.test(c.id) ||
      c.id!==p.latest_charge || c.payment_intent!==intentId || c.livemode!==live ||
      c.status!=="succeeded" || c.paid!==true || c.captured!==true || c.disputed!==false ||
      c.amount!==p.amount || c.amount_captured!==p.amount || typeof c.amount_refunded!=="number" ||
      !Number.isSafeInteger(c.amount_refunded) || c.amount_refunded<0 || c.amount_refunded>p.amount ||
      [s,p,c].some(row=>row.currency!=="jpy") || refunds.complete!==true ||
      !Array.isArray(refunds.data) || !refunds.data.length || refunds.data.length>1000) return null;

  const rows=[];
  for (const r of refunds.data) {
    if (r.object!=="refund" || r.charge!==c.id || r.payment_intent!==intentId || r.currency!=="jpy" ||
        (r.livemode!==undefined && r.livemode!==live) || typeof r.id!=="string" ||
        !/^re_[A-Za-z0-9]+$/.test(r.id) || !amount(r.amount) || !amount(r.created) ||
        typeof r.status!=="string" || !["pending","requires_action","succeeded","failed","canceled"].includes(r.status)) return null;
    rows.push({id:r.id,amount:r.amount,created:r.created,status:r.status});
  }
  return {account,live,order,intent:intentId,session:s.id,attempt:meta.checkout_attempt_id,
    edition:meta.edition_digest,price:meta.pricing_version,expires:s.expires_at,amount:p.amount,
    currency:"jpy",charge:c.id,refunded:c.amount_refunded,refunds:rows};
}

// Call begin and finish in separate committed RPCs. A failed finish leaves the hold in place.
export async function reconcileRefunds(order:string,intent:string,rpc:Rpc,read:()=>Promise<Snapshot>,
  operation:"webhook"|"reconcile"="reconcile") {
  const account=paymentAccount();
  const stripe=getStripeServerConfig(operation);
  if (!stripe || !account || !isUuid(order) || !/^pi_[A-Za-z0-9]+$/.test(intent)) throw Error("REFUND_CONFIG_INVALID");
  const base={p_order_id:order,p_account_id:account,p_live:stripe.livemode};
  const {ticket}=await rpc("begin_amuhon_refund_check",{...base,p_intent:intent});
  if (!isUuid(ticket)) throw Error("REFUND_HOLD_UNCONFIRMED");
  let snapshot=null;
  try { snapshot=project(await read(),account,stripe.livemode,order,intent); }
  catch { /* incomplete or unavailable evidence stays on hold */ }
  const result=await rpc("finish_amuhon_refund_check",{...base,p_ticket:ticket,p_snapshot:snapshot});
  if (result.held!==true) throw Error("REFUND_CHECK_UNCONFIRMED");
  return result;
}
