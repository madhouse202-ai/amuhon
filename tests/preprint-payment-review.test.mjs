import test from "node:test";
import assert from "node:assert/strict";
import { reviewPayments } from "../scripts/preprint-payment-review.mjs";

const account="acct_fixture";
const db={id:"order",status:"ready_for_payment",live:false,amount:1480,currency:"JPY",
  session:"cs_test_latest",attempt:"latest",intent:null,expiry:100,events:[],
  inventory:{確認区分:"入金照合候補",保留理由:["既存保留"],保護区分:"入金状況未確定"}};
const expired={object:"checkout.session",livemode:false,id:db.session,mode:"payment",
  client_reference_id:db.id,metadata:{order_id:db.id,checkout_attempt_id:db.attempt},
  amount_total:1480,currency:"jpy",payment_status:"unpaid",status:"expired",expires_at:100,
  payment_intent:null,client_secret:"never-log"};
const paid={...expired,payment_intent:"pi_settled",payment_status:"paid",status:"complete"};
const pi={object:"payment_intent",id:paid.payment_intent,status:"succeeded",amount:1480,
  amount_received:1480,currency:"jpy",livemode:false};
const old={...paid,id:"cs_test_old",metadata:{order_id:db.id,checkout_attempt_id:"previous"}};
const paidDb={...db,status:"paid",intent:pi.id,events:[paid.id,paid.id]};
async function inspect({order=db,after=order,sessions=[expired],intents=[],intercept}={}) {
  let reads=0;
  const calls=[];
  const [r]=await reviewPayments({account,timeout:1000,readSnapshot:async sql=>{
    assert.match(sql,/repeatable read read only/);
    return [reads++?after:order];
  },transport:async(url,options)=>{
    const {pathname,searchParams}=new URL(url);
    calls.push([options.method,pathname]);
    if (intercept) {
      const response=await intercept(pathname,calls.length);
      if (response) return response;
    }
    if (pathname==="/v1/account") return Response.json({id:account});
    const items=pathname==="/v1/checkout/sessions"?sessions:intents;
    const start=items.findIndex(item=>item.id===searchParams.get("starting_after"))+1;
    return Response.json({object:"list",data:items.slice(start,start+1),has_more:start+1<items.length});
  }});
  assert.equal(reads,2);
  assert.ok(calls.every(([method,path])=>method==="GET" &&
    ["/v1/account","/v1/checkout/sessions","/v1/payment_intents"].includes(path)));
  assert.equal(r.削除判定,"保留");
  assert.ok(r.保留理由.includes("既存保留") && r.保留理由.includes("HISTORY_NOT_PROVEN"));
  assert.doesNotMatch(JSON.stringify(r),/never-log|pi_settled|cs_test_|acct_fixture/);
  return r;
}
test("held historical payment survives an empty remote snapshot",async()=>{
  const r=await inspect({order:{...db,held:true,history:[["prior","cs_test_old","pi_settled","MULTIPLE_PAYMENTS"]]}});
  assert.equal(r.入金兆候,true);
  assert.equal(r.Session参照数,2);
  assert.ok(r.保留理由.includes("PAYMENT_REVIEW_REQUIRED") && r.保留理由.includes("MULTIPLE_PAYMENTS"));
});
test("paid earlier page survives latest expiry and missing webhook",async()=>{
  const r=await inspect({sessions:[expired,old],intents:[pi]});
  assert.equal(r.Session参照数,2);
  assert.equal(r.失効かつ未払いSession数,1);
  assert.deepEqual(r.試行明細.map(x=>[x.Checkout,x.PaymentIntent]),[["失効","なし"],["完了","成功"]]);
  assert.equal(r.入金兆候,true);
  assert.ok(r.保留理由.includes("DB_PAYMENT_MISMATCH") && r.保留理由.includes("WEBHOOK_PENDING"));
});
test("duplicate webhooks count once, missing webhook stays pending",async()=>{
  const setup={order:paidDb,sessions:[paid],intents:[pi]};
  const r=await inspect(setup);
  assert.equal(r.照合結果,"入金一致");
  assert.equal(r.入金検出Intent数,1);
  const pending=await inspect({...setup,order:{...paidDb,events:[]}});
  assert.ok(pending.保留理由.includes("WEBHOOK_PENDING"));
});
test("two paid attempts on different pages and recovered session",async()=>{
  const r=await inspect({order:paidDb,sessions:[paid,{...old,recovered_from:paid.id,
    metadata:{},client_reference_id:null,payment_intent:"pi_prior"}],intents:[pi,{...pi,id:"pi_prior"}]});
  assert.equal(r.入金検出Intent数,2);
  assert.ok(r.保留理由.includes("MULTIPLE_PAYMENTS"));
});
test("orphan intent linked only by historical attempt metadata",async()=>{
  const r=await inspect({sessions:[expired,{...old,payment_intent:null}],intents:[
    {...pi,metadata:{checkout_attempt_id:"previous"}}]});
  assert.equal(r.入金兆候,true);
  assert.ok(r.保留理由.includes("INTENT_MISMATCH"));
});
test("expired only, open past timestamp, processing, missing, conflicting amount and snapshot race",async()=>{
  assert.equal((await inspect()).照合結果,"確認範囲は失効・未払い");
  for(const [input,reason] of [
    [{sessions:[{...expired,status:"open"}]},"SESSION_OPEN"],
    [{sessions:[{...expired,payment_intent:pi.id}],intents:[{...pi,status:"processing",amount_received:0}]},"INTENT_NOT_FINAL"],
    [{sessions:[],order:paidDb},"SESSION_MISSING"],
    [{sessions:[paid]},"INTENT_MISSING"],
    [{sessions:[{...paid,amount_total:1}],order:paidDb,intents:[pi]},"PAID_SESSION_MISMATCH"],
    [{order:{...db,session:null,attempt:null},sessions:[]},"DB_HISTORY_INCOMPLETE"],
  ]) assert.ok((await inspect(input)).保留理由.includes(reason),reason);
});
test("DB payment arriving during pagination is protected on the original report",async()=>{
  const r=await inspect({after:paidDb});
  assert.ok(r.保留理由.includes("SNAPSHOT_CHANGED") && r.入金兆候);
  assert.equal(r.保護区分,"入金の可能性あり");
});
test("partial failures retain paid evidence, stop pagination and suppress raw errors",async()=>{
  for(const [failure,reason] of [
    [()=>new Response(null,{status:429}),"STRIPE_RATE_LIMIT"],
    [()=>new Response(null,{status:503}),"STRIPE_HTTP_ERROR"],
    [()=>{throw Error("never-log");},"STRIPE_UNAVAILABLE"],
    [()=>new Promise(()=>{}),"STRIPE_TIMEOUT"],
    [()=>Response.json({object:"list",data:[],has_more:true}),"STRIPE_PAGE_INVALID"],
    [()=>Response.json({object:"list",data:[paid],has_more:false}),"STRIPE_HISTORY_INVALID"],
  ]) {
    const r=await inspect({sessions:[paid,old],intercept:(_,n)=>n===3?failure():null});
    assert.ok(r.入金兆候 && r.保留理由.includes(reason),reason);
  }
});
test("wrong account or live object never passes",async()=>{
  assert.ok((await inspect({intercept:()=>Response.json({id:"acct_other"})})).保留理由.includes("ACCOUNT_UNCONFIRMED"));
  assert.ok((await inspect({sessions:[{...expired,livemode:true}]})).保留理由.includes("STRIPE_HISTORY_INVALID"));
});
