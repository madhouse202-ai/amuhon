import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import { paymentEventLabel, paymentLabel } from "../lib/admin-payment-labels.ts";

test("admin payment states and hold reasons remain distinct and unknown values are not echoed",()=>{
  const states=["paid","pending","review","multiple","mismatch","unknown","unpaid"];
  assert.equal(new Set(states.map(paymentLabel)).size,states.length);
  assert.match(paymentEventLabel("LATE_PAYMENT"),/遅延入金/);
  assert.match(paymentEventLabel("MULTIPLE_PAYMENTS"),/重複/);
  assert.doesNotMatch(paymentEventLabel("unexpected-value"),/unexpected/);
});

test("admin routes reject other subjects before DB access and separate paginated summaries from evidence",async t=>{
  const calls=[];
  const id="00000000-0000-4000-8000-000000000001";
  const mock={
    status:401,
    async rpc(name,args){
      calls.push([name,args]);
      if(name==="amuhon_admin_payment_list")return {data:{total:201,attention:201,orders:[{id,paymentState:"review"}]}};
      if(name==="get_amuhon_admin_order_detail")return {data:{id,paymentState:"review",canDownloadAssets:true,
        paymentHistory:[{kind:"LATE_PAYMENT",intent:"pi_fixture"}]}};
      return {error:true};
    },
  };
  globalThis.adminPaymentFixture=mock;
  const hooks=registerHooks({load(url,context,next){
    if(url.endsWith("/lib/admin-auth.ts"))return {format:"module",shortCircuit:true,source:`
      export const requireAdmin=async()=>({allowed:globalThis.adminPaymentFixture.status===200,status:globalThis.adminPaymentFixture.status});
      export const adminAuthFailureResponse=({status})=>new Response(null,{status});`};
    if(url.endsWith("/lib/admin-data.ts"))return {format:"module",shortCircuit:true,source:
      "export const createAdminServiceClient=()=>globalThis.adminPaymentFixture;"};
    return next(url,context);
  }});
  t.after(()=>{hooks.deregister();delete globalThis.adminPaymentFixture;});
  const list=await import("../app/api/admin/orders/route.ts");
  const detail=await import("../app/api/admin/orders/[id]/route.ts");
  const request=new Request("https://example.test/api/admin/orders?filter=attention&offset=200");
  const context={params:Promise.resolve({id})};
  for(const status of [401,403]){
    mock.status=status;
    assert.equal((await list.GET(request)).status,status);
    assert.equal((await detail.GET(request,context)).status,status);
  }
  mock.status=200;
  assert.equal((await list.GET(new Request("https://example.test/?filter=invalid"))).status,400);
  assert.equal(calls.length,0);
  const page=await list.GET(request);
  assert.match(page.headers.get("cache-control"),/no-store/);
  assert.deepEqual(calls[0],["amuhon_admin_payment_list",{p_filter:"attention",p_offset:200}]);
  assert.doesNotMatch(await page.text(),/pi_fixture/);
  const result=await detail.GET(request,context);
  assert.match(result.headers.get("cache-control"),/no-store/);
  const {order}=await result.json();
  assert.equal(order.canDownloadAssets,false);
  assert.equal(order.paymentHistory[0].kind,"LATE_PAYMENT");
});
