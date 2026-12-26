// Server-side diagnostic only. No default credentials, network transport or write path.
import { readFileSync } from "node:fs";
import { isCheckoutSessionIdForMode } from "../lib/stripe-mode.ts";
import { validatePaidCheckoutSession } from "../lib/stripe-paid-session-validation.ts";

// Keep Stripe references in memory, separate from the operator-facing report.
export function paymentReviewSql() {
  const sql = readFileSync(new URL("../supabase/diagnostics/preprint_retention.sql",import.meta.url),"utf8").replaceAll("\r\n","\n");
  const start = sql.indexOf("with facts as");
  const end = sql.lastIndexOf(";\nrollback;");
  if (start<0 || end<=start) throw new Error("REPORT_SHAPE");
  return sql.slice(0,start) + `with inventory as (${sql.slice(start,end)})
    select jsonb_build_object(
      'id',r."注文ID",'status',o.status,'amount',o.amount_minor,'currency',o.currency,
      'attempt',o.stripe_checkout_attempt_id,'session',o.stripe_checkout_session_id,
      'intent',o.stripe_payment_id,'live',o.stripe_checkout_livemode,
      'expiry',floor(extract(epoch from o.stripe_checkout_expires_at)),
      'held',o.checkout_review_hold,
      'history',array(select jsonb_build_array(attempt_id,session_id,intent_id,kind) from (
        select attempt_id,session_id,intent_id,state as kind from public.amuhon_checkout_attempts where order_id=o.id
        union all select attempt_id,session_id,intent_id,reason from public.amuhon_checkout_payment_holds where order_id=o.id
        union all select c.attempt_id,c.session_id,c.intent_id,'conflict' from public.amuhon_checkout_conflicts c
          join public.amuhon_checkout_attempts a using(attempt_id) where a.order_id=o.id
      ) h order by 1),
      'events',array(select distinct e.checkout_session_id from public.amuhon_stripe_webhook_events e
        where e.order_id=r."注文ID" order by 1),
      'inventory',r
    ) from inventory r left join public.amuhon_orders o on o.id=r."注文ID"
    order by r."注文ID",r."対象",r."一時試行ID";
    rollback;`;
}

class ReviewError extends Error {}
const intentId = id => typeof id==="string" && /^pi_[A-Za-z0-9]+$/.test(id);
const sessionId = id => isCheckoutSessionIdForMode(id,"test");

async function getJson(transport,path,timeout) {
  const controller = new AbortController();
  let timer;
  try {
    return await Promise.race([
      new Promise((_,reject)=>{
        timer=setTimeout(()=>{
          reject(new ReviewError("STRIPE_TIMEOUT"));
          controller.abort();
        },timeout);
      }),
      (async()=>{
        const response=await transport("https://api.stripe.com/v1/"+path,{
          method:"GET",redirect:"error",cache:"no-store",signal:controller.signal,
        });
        if (response.status===429) throw new ReviewError("STRIPE_RATE_LIMIT");
        if (response.status!==200) throw new ReviewError("STRIPE_HTTP_ERROR");
        return response.json();
      })(),
    ]);
  } finally { clearTimeout(timer); }
}

async function collect(transport,timeout,kind,rows) {
  const sessions=kind==="checkout/sessions";
  let cursor="";
  for (let page=0;page<100;page++) {
    const batch=await getJson(transport,kind+"?limit=100"+(cursor?"&starting_after="+cursor:""),timeout);
    if (batch?.object!=="list" || !Array.isArray(batch.data) || typeof batch.has_more!=="boolean" ||
        batch.data.length>100 || (batch.has_more && !batch.data.length)) throw new ReviewError("STRIPE_PAGE_INVALID");
    for (const item of batch.data) {
      if (item?.livemode!==false || item.object!==(sessions?"checkout.session":"payment_intent") ||
          !(sessions?sessionId(item.id):intentId(item.id)) || rows.has(item.id)) throw new ReviewError("STRIPE_HISTORY_INVALID");
      const {id,object,livemode,status,currency,metadata}=item;
      const common={id,object,livemode,status,currency,metadata:{
        order_id:metadata?.order_id,checkout_attempt_id:metadata?.checkout_attempt_id,
      }};
      // Never retain Stripe customer, billing, URL or client secret fields.
      rows.set(id,sessions?{...common,mode:item.mode,client_reference_id:item.client_reference_id,
        payment_status:item.payment_status,payment_intent:item.payment_intent,expires_at:item.expires_at,
        amount_total:item.amount_total,recovered_from:item.recovered_from}:
        {...common,amount:item.amount,amount_received:item.amount_received});
      cursor=id;
    }
    if (!batch.has_more) return;
  }
  throw new ReviewError("STRIPE_HISTORY_TRUNCATED");
}

function compare(db,sessions,intents,failure) {
  const reasons=new Set(["HISTORY_NOT_PROVEN"]);
  if (failure) reasons.add(failure);
  const events=new Set(db.events);
  const refs=new Set(events);
  const attempts=new Set();
  const payments=new Set();
  if (db.held) reasons.add("PAYMENT_REVIEW_REQUIRED");
  for (const [attempt,session,intent,kind] of db.history??[]) {
    attempts.add(attempt);
    if (session) refs.add(session);
    else reasons.add("DB_HISTORY_INCOMPLETE");
    if (intent) payments.add(intent);
    if (kind==="MULTIPLE_PAYMENTS") reasons.add(kind);
  }
  if (db.session) refs.add(db.session);
  if (db.attempt) attempts.add(db.attempt);
  if (db.intent) payments.add(db.intent);
  if (db.live!==false || !db.attempt || !db.session || !Number.isSafeInteger(db.expiry) ||
      db.currency!=="JPY" || !Number.isSafeInteger(db.amount) || db.amount<=0) reasons.add("DB_HISTORY_INCOMPLETE");
  // Follow links in either direction, including recovered sessions and orphaned DB references.
  const linked=x=>x.metadata.order_id===db.id || attempts.has(x.metadata.checkout_attempt_id);
  let size;
  do {
    size=refs.size+attempts.size+payments.size;
    for (const s of sessions.values()) {
      if (linked(s) || s.client_reference_id===db.id || refs.has(s.id) || refs.has(s.recovered_from) || payments.has(s.payment_intent)) {
        refs.add(s.id);
        if (sessionId(s.recovered_from)) refs.add(s.recovered_from);
        if (s.metadata.checkout_attempt_id) attempts.add(s.metadata.checkout_attempt_id);
        if (intentId(s.payment_intent)) payments.add(s.payment_intent);
      }
    }
    for (const p of intents.values()) if (linked(p) || payments.has(p.id)) {
      payments.add(p.id);
      if (p.metadata.checkout_attempt_id) attempts.add(p.metadata.checkout_attempt_id);
    }
  } while (size!==refs.size+attempts.size+payments.size);

  const paid=new Set();
  const referenced=new Map();
  let sawPaid=false;
  for (const id of refs) {
    const s=sessions.get(id);
    if (!s) { reasons.add("SESSION_MISSING"); continue; }
    if (id!==db.session || s.metadata.checkout_attempt_id!==db.attempt) reasons.add("OTHER_ATTEMPT");
    if (s.client_reference_id!==db.id || s.metadata.order_id!==db.id || !s.metadata.checkout_attempt_id ||
        s.mode!=="payment" || s.amount_total!==db.amount || s.currency!=="jpy" ||
        !Number.isSafeInteger(s.expires_at) || (id===db.session && s.expires_at!==db.expiry))
      reasons.add("SESSION_MISMATCH");
    if (intentId(s.payment_intent)) {
      if (referenced.has(s.payment_intent)) reasons.add("INTENT_SHARED");
      referenced.set(s.payment_intent,s);
    }
    else if (s.payment_intent!==null) reasons.add("INTENT_LINK_UNKNOWN");
    if (s.payment_status==="paid") {
      sawPaid=true;
      if (!events.has(id)) reasons.add("WEBHOOK_PENDING");
      if (db.status!=="paid" || db.intent!==s.payment_intent || id!==db.session) reasons.add("DB_PAYMENT_MISMATCH");
      if (validatePaidCheckoutSession(s,{mode:"test",livemode:false,orderId:db.id,
        attemptId:db.attempt,sessionId:db.session,amountYen:db.amount,currency:"JPY",expiresAtEpoch:db.expiry}).length)
        reasons.add("PAID_SESSION_MISMATCH");
    } else {
      if (events.has(id)) reasons.add("WEBHOOK_MISMATCH");
      if (s.status==="open") reasons.add("SESSION_OPEN");
      if (s.status!=="expired" || s.payment_status!=="unpaid") reasons.add("EXPIRY_UNCONFIRMED");
    }
  }
  for (const id of payments) {
    const p=intents.get(id);
    if (!p) { reasons.add("INTENT_MISSING"); continue; }
    if (!referenced.has(id) || p.amount!==db.amount || p.currency!=="jpy" ||
        (p.metadata.checkout_attempt_id && p.metadata.checkout_attempt_id!==referenced.get(id)?.metadata.checkout_attempt_id) ||
        (p.metadata.order_id && p.metadata.order_id!==db.id)) reasons.add("INTENT_MISMATCH");
    if (p.status==="succeeded" || p.amount_received>0) {
      paid.add(id);
      if (p.status!=="succeeded" || p.amount_received!==db.amount || db.status!=="paid" ||
          db.intent!==id || sessions.get(db.session)?.payment_intent!==id ||
          sessions.get(db.session)?.payment_status!=="paid") reasons.add("DB_PAYMENT_MISMATCH");
    } else if (p.status!=="canceled" || p.amount_received!==0) reasons.add("INTENT_NOT_FINAL");
  }
  if (paid.size>1) reasons.add("MULTIPLE_PAYMENTS");
  if ((db.status==="paid" || db.intent || sawPaid || events.size) &&
      (!sawPaid || !paid.has(db.intent) || db.status!=="paid")) reasons.add("DB_PAYMENT_MISMATCH");
  const intentState=id=>{
    if (!id) return "なし";
    const p=intents.get(id);
    if (!p) return "未取得";
    if (p.status==="succeeded") return "成功";
    if (p.status==="canceled" && p.amount_received===0) return "取消済み";
    if (p.amount_received>0) return "入金兆候";
    return p.status==="processing"?"処理中":"未確定";
  };
  const history=[...refs].map(id=>{
    const s=sessions.get(id);
    return {
      参照:id===db.session?"DB現行":"その他",
      Checkout:s?.status==="expired"?"失効":s?.status==="open"?"有効":s?.status==="complete"?"完了":"不明",
      支払:s?.payment_status==="paid"?"入金":s?.payment_status==="unpaid"?"未払い":"不明",
      PaymentIntent:s && (s.payment_intent===null || intentId(s.payment_intent))?intentState(s.payment_intent):"不明",
      Webhook:events.has(id)?"記録あり":"未確認",
    };
  });
  for (const id of payments) if (!referenced.has(id)) {
    history.push({参照:"Sessionとの関連未確認",PaymentIntent:intentState(id)});
  }
  return {
    history,
    sessions:refs.size,intents:payments.size,confirmedExpired:[...refs].filter(id=>
      sessions.get(id)?.status==="expired" && sessions.get(id)?.payment_status==="unpaid").length,
    paymentSignal:Boolean(db.held || sawPaid || paid.size || db.intent || events.size || db.status==="paid"),
    paidCount:paid.size,
    reasons:[...reasons],
  };
}

// Inject a trusted read-only DB reader and a test-account GET transport. No live defaults.
export async function reviewPayments({readSnapshot,transport,account,timeout=8000}) {
  const sql=paymentReviewSql();
  const rows=await readSnapshot(sql);
  const sessions=new Map(), intents=new Map();
  let failure;
  try {
    if (typeof account!=="string" || !/^acct_[a-zA-Z0-9]+$/.test(account) || (await getJson(transport,"account",timeout))?.id!==account)
      throw new ReviewError("ACCOUNT_UNCONFIRMED");
    await collect(transport,timeout,"checkout/sessions",sessions);
    await collect(transport,timeout,"payment_intents",intents);
  } catch (error) {
    failure=error instanceof ReviewError?error.message:"STRIPE_UNAVAILABLE";
  }
  const snapshotKey=records=>JSON.stringify(records,(key,value)=>key==="観測時刻"?undefined:value);
  let changed=true;
  const latePayments=new Set();
  try {
    const latest=await readSnapshot(sql);
    for (const r of latest) {
      if (r.held || r.status==="paid" || r.intent || r.events.length) latePayments.add(r.id);
    }
    changed=snapshotKey(rows)!==snapshotKey(latest);
  } catch { /* hold */ }
  const cache=new Map();
  return rows.map(row=>{
    if (!cache.has(row.id)) cache.set(row.id,compare(row,sessions,intents,failure));
    const result=cache.get(row.id);
    const reasons=changed?[...result.reasons,"SNAPSHOT_CHANGED"]:result.reasons;
    const outcome=reasons.length>1?"要確認":result.paidCount===1?"入金一致":
      result.sessions>0 && result.confirmedExpired===result.sessions?"確認範囲は失効・未払い":"履歴不足";
    const protectedPayment=result.paymentSignal || latePayments.has(row.id);
    return {...row.inventory,"確認区分":"個別保留","削除判定":"保留","試行明細":result.history,
      "照合結果":outcome,"入金検出Intent数":result.paidCount,
      "保護区分":protectedPayment && row.status!=="paid"?"入金の可能性あり":row.inventory.保護区分,
      "保留理由":[...row.inventory.保留理由,...reasons],
      "照合前区分":row.inventory.確認区分,"Session参照数":result.sessions,
      "PaymentIntent参照数":result.intents,"失効かつ未払いSession数":result.confirmedExpired,
      "入金兆候":protectedPayment};
  });
}
