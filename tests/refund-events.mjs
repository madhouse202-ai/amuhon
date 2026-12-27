import assert from "node:assert/strict";
import {makeSnapshot} from "./refund-check.mjs";

export async function refundEvents(fixture) {
  const {id,live,excess,query,child,admin,pay,ctx,origin,adminId,start}=fixture;
  const {POST}=await import("../app/api/admin/orders/[id]/refund-check/route.ts");
  const recover=(source=origin)=>POST(new Request(origin+"/api/admin/orders/"+id+"/refund-check",{
    method:"POST",headers:{origin:source},
  }),ctx);
  const intent=excess?"pi_second":"pi_first";
  const original=globalThis.fetch;
  let source=makeSnapshot(fixture,intent,[]),down=false,gets=0;
  const set=items=>{source=makeSnapshot(fixture,intent,items);};
  const event=(type,row=source.refunds.data[0])=>({type,data:{object:row}});
  globalThis.fetch=async(url,init)=>{
    if(!url.startsWith("https://api.stripe.com/v1/"))return original(url,init);
    assert.equal(init.method,"GET");
    gets++;
    const u=new URL(url);
    if(u.pathname==="/v1/account")return original(url,init);
    if(u.pathname==="/v1/refunds"){
      if(down)return new Response(null,{status:429});
      const rows=u.searchParams.get("payment_intent")===intent?source.refunds.data:[];
      const offset=u.searchParams.has("starting_after")?1:0;
      if(offset)assert.equal(u.searchParams.get("starting_after"),rows[0].id);
      return Response.json({object:"list",data:rows.slice(offset,offset+1),has_more:rows.length>offset+1});
    }
    if(u.pathname==="/v1/checkout/sessions/"+source.session.id)return Response.json(source.session);
    if(u.pathname==="/v1/payment_intents/"+intent)return Response.json(source.intent);
    if(u.pathname==="/v1/charges/"+source.charge.id)return Response.json(source.charge);
    throw Error("unexpected read");
  };
  const check=async(result,total,role)=>{
    const order=await admin("attention");
    assert.equal(order.paymentStatus,"paid");
    assert.equal(order.canDownloadAssets,false);
    const row=order.refundChecks.find(r=>r.intent===intent);
    assert.equal(row.result,result);
    assert.equal(row.total,total);
    assert.equal(row.role,role);
    assert.equal((await start()).alreadyPaid,true);
    assert.equal(await query("(select checkout_review_hold and stripe_payment_id='pi_first' from amuhon_orders)"),true);
    assert.equal(await query("(select bool_and(deletion_hold) from amuhon_checkout_attempts)"),true);
  };
  try{
    child.stdin.write("begin;\n");
    if(excess){
      set([["extra",1480]]);
      await pay("evt_extra",null,event("refund.created"));
      await check("full",1480,"excess");
      assert.equal((await admin("attention")).paymentState,"multiple");
      assert.equal(await query("(select count(*) from amuhon_refunds where payment_role='primary')"),0);
      console.log("PASS signed excess refund preserves canonical payment and multiple hold");
      return;
    }
    globalThis.fixtureAuth={allowed:false};
    assert.equal((await recover()).status,403);
    globalThis.fixtureAuth={allowed:true,userId:adminId};
    assert.equal((await recover("https://foreign.invalid")).status,403);
    assert.equal(gets,0);
    assert.equal((await recover()).status,200);
    assert.equal((await admin("paid")).canDownloadAssets,true);
    assert.equal(await query("has_function_privilege('authenticated','amuhon_refund_targets_for_check(uuid,text,boolean,jsonb)','execute')"),false);
    assert.equal(await query("has_table_privilege('anon','amuhon_refund_events','select')"),false);
    set([["one",500,"pending"]]);
    const early=event("refund.created");
    await pay("evt_early",null,early,400,"whsec_bad");
    await pay("evt_early",null,{...early,livemode:!live},400);
    await pay("evt_early",null,{...early,account:"acct_wrong"},400);
    assert.equal(await query("(select count(*) from amuhon_refund_events)"),0);
    await pay("evt_unknown",null,event("refund.created",{...source.refunds.data[0],payment_intent:"pi_missing"}),503);
    assert.equal(await query("(select count(*) from amuhon_refund_events where intent_id='pi_missing')"),1);
    assert.equal((await admin("paid")).canDownloadAssets,true);
    child.stdin.write("rollback; begin;\n");
    await pay("evt_early",null,early);
    await check("pending",0,"primary");
    set([["one",500]]);
    await pay("evt_success",null,event("refund.updated"));
    await pay("evt_early",null,early);
    await pay("evt_success",null,event("refund.updated"));
    await check("partial",500,"primary");
    assert.equal(await query("(select count(*) from amuhon_refund_events)"),2);
    assert.equal(await query("(select count(*) from amuhon_refunds)"),1);
    set([["one",500],["two",980]]);
    assert.equal((await recover()).status,200);
    await check("full",1480,"primary");
    assert.equal((await admin("attention")).refundChecks[0].items.length,2);
    await fixture.rpc("record_amuhon_payment_review",{p_event:"evt_prior",p_intent:intent,p_kind:"charge.refunded",
      p_yen:500,p_live:live,p_account_id:fixture.account});
    const prior=await query("(select to_jsonb(r) from amuhon_payment_reviews r)");
    down=true;
    await pay("evt_charge",null,event("charge.refunded",source.charge),503);
    await check("unknown",null,null);
    down=false;
    await pay("evt_charge",null,event("charge.refunded",source.charge));
    await check("full",1480,"primary");
    set([["one",500],["two",980,"failed"]]);
    await pay("evt_failure",null,event("refund.failed",source.refunds.data[1]));
    await check("failed",500,"primary");
    assert.deepEqual(await query("(select to_jsonb(r) from amuhon_payment_reviews r)"),prior);
    child.stdin.write(`do $$ declare s text; begin
      foreach s in array array['processing','submitted','shipped'] loop
        begin update amuhon_orders set printer_submission_status=s;
          raise exception 'unexpected fulfillment';
        exception when others then assert sqlerrm='PAYMENT_REVIEW_REQUIRED'; end;
      end loop;
    end $$;\n`);
    assert.equal(await query("(select printer_submission_status from amuhon_orders)"),"not_submitted");
    console.log("PASS signed partial, replay, out-of-order, missed full via admin, pagination, 429 recovery, failed and protected fulfillment");
  } finally {
    child.stdin.write("rollback;\n");
    globalThis.fetch=original;
  }
}
