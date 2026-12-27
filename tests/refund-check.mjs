// Invoked only with a disposable PG17 fixture and mocked sessions.
import assert from "node:assert/strict";
import { reconcileRefunds } from "../lib/refund-reconciliation.ts";

const first="pi_first",second="pi_second";
export function makeSnapshot({account,live,primary,excess},intent,items) {
    const s=intent===first?primary:excess;
    const charge=intent===first?"ch_first":"ch_second";
    return {
      account:{object:"account",id:account},
      session:{...s,status:"complete",payment_status:"paid",payment_intent:intent},
      intent:{object:"payment_intent",id:intent,latest_charge:charge,amount:1480,amount_received:1480,
        currency:"jpy",livemode:live,metadata:s.metadata,status:"succeeded"},
      charge:{object:"charge",id:charge,payment_intent:intent,amount:1480,amount_captured:1480,
        paid:true,captured:true,disputed:false,currency:"jpy",livemode:live,status:"succeeded",
        amount_refunded:items.reduce((n,[,amount,status="succeeded"])=>n+(status==="succeeded"?amount:0),0)},
      refunds:{complete:true,data:items.map(([key,amount,status="succeeded"])=>({
        object:"refund",id:"re_"+key,charge,payment_intent:intent,amount,currency:"jpy",status,created:1700000000,
      }))},
    };
}

export async function checkPrimary(fixture) {
  const {id,account,live,query,rpc,child,admin}=fixture;
  assert.equal((await admin("paid")).canDownloadAssets,true);
  child.stdin.write("begin; set local role service_role;\n");
  const data=makeSnapshot(fixture,first,[["only",1480]]);
  const result=await reconcileRefunds(id,first,rpc,async()=>data);
  assert.deepEqual(result,{held:true,result:"full",role:"primary",succeededYen:1480});
  child.stdin.write("reset role;\n");
  const order=await admin("attention");
  assert.equal(order.paymentStatus,"paid");
  assert.equal(order.paymentState,"review");
  assert.equal(order.canDownloadAssets,false);
  child.stdin.write("rollback; begin;\n");
  await rpc("record_amuhon_payment_review",{p_event:"evt_history",p_intent:first,p_kind:"charge.refunded",
    p_yen:1480,p_live:live,p_account_id:account});
  const before=await query("(select to_jsonb(r) from amuhon_payment_reviews r)");
  await reconcileRefunds(id,first,rpc,async()=>data);
  assert.deepEqual(await query("(select to_jsonb(r) from amuhon_payment_reviews r)"),before);
  child.stdin.write("rollback;\n");
  console.log("PASS primary refund alone holds fulfillment and preserves earlier review");
}

export async function exerciseRefunds(fixture) {
  const {id,account,live,query,rpc,child,admin}=fixture;
  const run=(intent,items,change=()=>{})=>reconcileRefunds(id,intent,rpc,async()=>{
    const s=makeSnapshot(fixture,intent,items);
    change(s);
    return s;
  });
  const count=()=>query("(select count(*) from amuhon_refunds)");
  const checkHeld=async()=>{
    assert.equal(await query("(select checkout_review_hold and status='paid' and stripe_payment_id='pi_first' from amuhon_orders)"),true);
    assert.equal((await admin("attention")).canDownloadAssets,false);
  };
  for(const role of ["authenticated","anon"]){
    for(const fn of ["begin_amuhon_refund_check(uuid,text,text,boolean)","finish_amuhon_refund_check(uuid,uuid,text,boolean,jsonb)"]){
      assert.equal(await query("has_function_privilege('"+role+"','"+fn+"','execute')"),false);
    }
    assert.equal(await query("has_table_privilege('"+role+"','amuhon_refunds','select')"),false);
  }
  child.stdin.write(`do $$ begin
    begin perform begin_amuhon_refund_check('${id}','pi_first','${account}',${!live});
      raise exception 'wrong mode accepted'; exception when others then assert sqlerrm='PAYMENT_ENVIRONMENT_MISMATCH'; end;
    begin perform begin_amuhon_refund_check('${id}','pi_first','acct_foreign',${live});
      raise exception 'wrong account accepted'; exception when others then assert sqlerrm='PAYMENT_ENVIRONMENT_MISMATCH'; end;
  end $$;\n`);
  const full=[["extra",1480]];
  for(const change of [
    s=>{s.account.id="acct_foreign";},s=>{s.session.livemode=!live;},
    s=>{s.refunds.data[0].payment_intent=first;},s=>{s.refunds.data[0].charge="ch_first";},
    s=>{s.refunds.data[0].currency="usd";},s=>{s.refunds.complete=false;},
    s=>{s.charge.disputed=true;},s=>{s.intent.metadata={};},
    ()=>{throw Error("mock timeout");},
  ]) assert.equal((await run(second,full,change)).result,"unknown");
  assert.equal((await run("pi_other",full)).role,null);
  assert.equal(await count(),0);
  await checkHeld();
  const done=await run(second,full);
  assert.deepEqual(done,{held:true,role:"excess",succeededYen:1480,result:"full"});
  assert.deepEqual(await run(second,full),done);
  assert.equal(await count(),1);
  assert.equal(await query("(select case_id is not null from amuhon_refund_checks where result='full' limit 1)"),true);
  await checkHeld();
  console.log("PASS protected environment, unmatched evidence, excess-only refund and replay");

  const part=[["a",500]],more=[...part,["b",300]];
  assert.equal((await run(first,[["extra",1480]])).result,"mismatch");
  assert.equal((await run(first,[...part,...part])).result,"mismatch");
  assert.equal((await run(first,[...part,["b",1000,"pending"]])).result,"mismatch");
  assert.equal((await run(first,part,s=>{s.charge.amount_refunded=600;})).result,"mismatch");
  assert.equal(await count(),1);
  const result=await run(first,part);
  assert.deepEqual(result,{held:true,role:"primary",succeededYen:500,result:"partial"});
  assert.equal((await run(first,[["a",200]])).result,"mismatch");
  assert.equal((await run(first,more)).succeededYen,800);
  assert.equal((await run(first,part)).result,"mismatch");
  assert.equal((await run(first,[...more,["c",680,"pending"]])).result,"pending");
  assert.equal((await run(first,[...more,["c",680,"requires_action"]])).result,"pending");
  assert.equal((await run(first,[...more,["c",680]])).result,"full");
  assert.equal(await count(),4);
  assert.equal((await run(first,[...more,["c",680,"failed"]])).result,"failed");
  assert.equal(await query("(select sum(amount_yen) from amuhon_refunds where payment_role='primary' and status='succeeded')"),800);
  assert.equal((await run(first,[...more,["c",680]])).result,"mismatch");
  await checkHeld();
  console.log("PASS refund identity, cumulative amounts, partial/full, late failure and hold");

  const args={p_order_id:id,p_account_id:account,p_live:live};
  const {ticket}=await rpc("begin_amuhon_refund_check",{...args,p_intent:second});
  await run(second,full);
  assert.equal((await rpc("finish_amuhon_refund_check",{...args,p_ticket:ticket,p_snapshot:null})).result,"stale");
  assert.equal(await count(),4);
  assert.equal(await query("(select count(*) from amuhon_payment_reviews)"),0);
  console.log("PASS stale response rejected and historical review stream unchanged");
}
