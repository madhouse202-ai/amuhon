import assert from "node:assert/strict";

export async function paymentSafety({child,pay,query,live,origin,id,ctx,read,admin}) {
  const {POST}=await import("../app/api/admin/orders/[id]/refund-check/route.ts");
  const scan=()=>POST(new Request(origin+"/api/admin/orders/"+id+"/refund-check",{method:"POST",headers:{origin}}),ctx);
  const early={type:"refund.created",data:{object:{object:"refund",id:"re_pre",charge:"ch_pre",payment_intent:"pi_first",amount:100,currency:"jpy"}}};
  child.stdin.write("begin;\n");
  await pay("evt_pre",null,early,503);
  await pay("evt_disputeearly",null,{type:"charge.dispute.created",data:{object:{payment_intent:"pi_first",livemode:live,currency:"jpy",amount:1480}}});
  await pay("evt_link","pi_first");
  assert.equal(await query("(select count(*) from amuhon_payment_reviews where event_id='evt_disputeearly')"),1);
  assert.equal(await query("(select status='paid' and checkout_review_hold from amuhon_orders)"),true);
  assert.equal((await admin("attention")).canDownloadAssets,false);
  assert.equal((await read()).review,true);
  child.stdin.write("rollback; begin;\n");
  await pay("evt_normal","pi_first");
  assert.equal((await read()).fulfillmentConfirmed,true);
  const original=globalThis.fetch;
  globalThis.fetch=async(url,init)=>url.endsWith("/account") || url.endsWith("/amuhon_resume_context")
    ? new Response(null,{status:503}):original(url,init);
  assert.equal((await scan()).status,503);
  const result=await read();
  assert.equal(result.status,"paid");
  assert.equal(result.fulfillmentConfirmed,false);
  const detail=await admin("attention");
  assert.equal(detail.refundScanPending,true);
  assert.equal(detail.canDownloadAssets,false);
  assert.equal(await query("(select checkout_review_hold from amuhon_orders)"),false);
  child.stdin.write(`do $$ declare s text; begin
    foreach s in array array['processing','submitted','shipped'] loop
      begin update amuhon_orders set printer_submission_status=s;
      raise exception 'unsafe';
      exception when others then assert sqlerrm='PAYMENT_REVIEW_REQUIRED'; end;
    end loop;
  end $$;\n`);
  globalThis.fetch=async(url,init)=>url.endsWith("/amuhon_order_receipt")?Promise.reject(Error("offline")):
    url.includes("/v1/refunds?")?Response.json({object:"list",data:[],has_more:false}):original(url,init);
  assert.equal((await scan()).status,200);
  assert.equal((await admin("paid")).refundScanPending,false);
  const missing=await read();
  assert.equal(missing.status,"paid");
  assert.equal(missing.fulfillmentConfirmed,false);
  globalThis.fetch=original;
  console.log("PASS early refund, temporary scan failure, fulfillment barrier, clean recovery, buyer uncertainty");

  child.stdin.write("rollback; begin;\n");
  const {getStripeServerConfig}=await import("../lib/stripe-mode.ts");
  const {paymentOperationEnabled}=await import("../lib/order-production-gate.ts");
  process.env.AMUHON_ORDER_INTAKE_ENABLED="0";
  assert.equal(paymentOperationEnabled("order"),false);
  assert.ok(getStripeServerConfig());
  process.env.AMUHON_CHECKOUT_ISSUANCE_ENABLED="0";
  assert.equal(getStripeServerConfig(),null);
  process.env.AMUHON_PREPRINT="0";
  process.env.AMUHON_LIVE_PAYMENTS_ENABLED="0";
  assert.equal(getStripeServerConfig(),null);
  assert.ok(getStripeServerConfig("reconcile"));
  await pay("evt_closed","pi_first",{},400,"whsec_wrong");
  await pay("evt_closed","pi_first",{livemode:!live},400);
  process.env.AMUHON_PAYMENT_WEBHOOK_ENABLED="0";
  await pay("evt_closed","pi_first",{},503);
  assert.ok(getStripeServerConfig("reconcile"));
  delete process.env.AMUHON_PAYMENT_WEBHOOK_ENABLED;
  await pay("evt_closed","pi_first");
  assert.equal((await read()).fulfillmentConfirmed,true);
  globalThis.fetch=async(url,init)=>url.includes("/v1/refunds?")?
    Response.json({object:"list",data:[],has_more:false}):original(url,init);
  assert.equal((await scan()).status,200);
  globalThis.fetch=original;
  process.env.AMUHON_PAYMENT_RECONCILIATION_ENABLED="0";
  assert.equal((await scan()).status,403);
  await pay("evt_disabled",null,{type:"charge.dispute.created",data:{object:{payment_intent:"pi_first",livemode:live,currency:"jpy",amount:1480}}});
  assert.equal(await query("(select count(*) from amuhon_payment_reviews)"),1);
  await pay("evt_closedrefund",null,early,503);
  assert.equal(await query("(select count(*) from amuhon_refund_events)"),1);
  assert.equal((await admin("attention")).canDownloadAssets,false);
  delete process.env.AMUHON_PAYMENT_RECONCILIATION_ENABLED;
  delete process.env.AMUHON_ORDER_INTAKE_ENABLED;
  delete process.env.AMUHON_CHECKOUT_ISSUANCE_ENABLED;
  process.env.AMUHON_PREPRINT="1";
  process.env.AMUHON_LIVE_PAYMENTS_ENABLED=live?"1":"0";
  child.stdin.write("rollback;\n");
  console.log("PASS independent intake, Checkout, signed payment/refund/dispute and reconciliation controls");
}
