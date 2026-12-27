import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { bookLayoutKey, defaultBookData } from "../lib/book.ts";
import { startOrResume, currentEdition, checkCurrentEdition } from "../lib/preprint-browser.ts";
import { POST } from "../app/api/orders/[id]/preprint/route.ts";
import { POST as resumeStatus } from "../app/api/orders/[id]/status/route.ts";
import { wakePreprint } from "../lib/preprint-wake.ts";
import { getSupabaseServerConfig } from "../lib/order-checkout-server.ts";

function storage() {
  const map = new Map();
  return {getItem:key=>map.get(key) ?? null,setItem:(key,value)=>map.set(key,value),removeItem:key=>map.delete(key)};
}
const origin="https://example.test";
const id=randomUUID();
function request(action, authenticated=true) {
  return new Request(origin+"/api/orders/"+id+"/preprint",{
    method:"POST",headers:{origin,"content-type":"application/json",
      ...(authenticated ? {cookie:"amuhon_order_upload_"+id+"="+"x".repeat(43)} : {})},
    body:JSON.stringify({action}),
  });
}
function config(t) {
  const values={AMUHON_PREPRINT:"1",NEXT_PUBLIC_AMUHON_PREPRINT:"1",STRIPE_MODE:"test",AMUHON_PRIVATE_DEMO:"0",
    SUPABASE_URL:"https://ahxnmkuvdpzctcwcyadl.supabase.co",SUPABASE_SECRET_KEY:"sb_secret_"+randomUUID(),
    STRIPE_CHECKOUT_ACCOUNT_ID:"acct_fixture",STRIPE_WEBHOOK_SECRET:"whsec_"+randomUUID(),STRIPE_SECRET_KEY:"sk_test_"+randomUUID(),ORDER_APP_ORIGIN:origin};
  for (const [key,value] of Object.entries(values)) {
    const old=process.env[key];
    t.after(()=>{if(old===undefined) delete process.env[key]; else process.env[key]=old;});
    process.env[key]=value;
  }
}

test("recover lost response, reload same edition, retire only on change",async t=>{
  for (const key of ["localStorage","sessionStorage"]) {
    const old=Object.getOwnPropertyDescriptor(globalThis,key);
    Object.defineProperty(globalThis,key,{value:storage(),configurable:true});
    t.after(()=>{if(old)Object.defineProperty(globalThis,key,old);else delete globalThis[key];});
  }
  const book={...defaultBookData,works:[{id:"1",title:"合成",author:"試験",cardUrl:"a",textUrl:"b",xhtmlUrl:"c"}]};
  const save=()=>{
    localStorage.setItem("amuhon-book",JSON.stringify(book));
    sessionStorage.setItem("amuhon-cover-page-count",JSON.stringify({worksKey:bookLayoutKey(book),
      coverKey:JSON.stringify([book.coverStyle,book.coverColor]),bodyPdfPageCount:24,sourceHashes:["a".repeat(64)]}));
  };
  save();
  const {digest}=await currentEdition();
  const attempts=[];
  let retired=0;
  t.mock.method(globalThis,"fetch",async (url,init)=>{
    if(url.endsWith("/status"))return Response.json({digest,canCheckout:true,filesVerified:true,deliveryConfirmed:true});
    if(url.endsWith("/preprint")){retired++;return Response.json({retired:true});}
    attempts.push(JSON.parse(init.body));
    if(attempts.length===1)throw Error("lost response");
    return Response.json({order:{id:retired ? randomUUID() : id}});
  });
  await assert.rejects(startOrResume(book));
  assert.equal((await startOrResume(book)).id,id);
  assert.deepEqual(attempts[0],attempts[1]);
  assert.equal((await startOrResume(book)).id,id);
  assert.equal(attempts.length,2);
  await checkCurrentEdition(id);
  sessionStorage.removeItem("amuhon-cover-page-count");
  assert.equal((await startOrResume(book)).id,id);
  await checkCurrentEdition(id);
  assert.equal(attempts.length,2);
  book.coverColor="green";
  await assert.rejects(startOrResume(book));
  save();
  await assert.rejects(checkCurrentEdition(id));
  assert.notEqual((await startOrResume(book)).id,id);
  assert.equal(retired,1);
});

test("resume status authenticates owner, reconciles older payments and never offers a second payment",async t=>{
  config(t);
  const account="acct_fixture",digest="a".repeat(64),price="20261213-v1";
  const prior=process.env.STRIPE_CHECKOUT_ACCOUNT_ID;
  process.env.STRIPE_CHECKOUT_ACCOUNT_ID=account;
  t.after(()=>{if(prior===undefined) delete process.env.STRIPE_CHECKOUT_ACCOUNT_ID;else process.env.STRIPE_CHECKOUT_ACCOUNT_ID=prior;});
  const old={id:randomUUID(),seq:1,session:"cs_test_old",intent:null,state:"closed",expiry:123,account};
  const current={id:randomUUID(),seq:2,session:"cs_test_now",intent:null,state:"session",expiry:456,account};
  const history=[old,current];
  let scenario="late";
  const applied=[];
  const meta=a=>({order_id:id,checkout_attempt_id:a.id,edition_digest:digest,pricing_version:price});
  t.mock.method(globalThis,"fetch",async (url,init)=>{
    if(url.endsWith("/amuhon_preprint_status"))return Response.json({state:scenario==="stale"?"expired":"ready",digest,deliveryConfirmed:true});
    if(url.endsWith("/get_amuhon_order_checkout_status"))return Response.json({orderId:id,status:"ready_for_payment",
      checkoutState:"expired_review_required",filesVerified:true,priceConsistent:true,canCheckout:false});
    if(url.endsWith("/amuhon_order_receipt"))return Response.json({review:false});
    if(url.endsWith("/amuhon_check_payment_environment"))return Response.json({matched:true});
    if(url.endsWith("/amuhon_resume_context"))return Response.json({state:"tracked",orderId:id,history,digest,price,amount:1480});
    if(url.endsWith("/reconcile_amuhon_stripe_checkout_paid_v1")){
      const args=JSON.parse(init.body);
      applied.push(args);
      return Response.json({orderId:id,state:args.p_checkout_attempt_id===old.id?"review_required":"paid"});
    }
    assert.equal(init.method,"GET");
    if(url.endsWith("/account"))return Response.json({object:"account",id:account});
    const a=url.endsWith("old")?old:current;
    if(url.includes("/payment_intents/"))return Response.json({object:"payment_intent",id:"pi_"+a.session.slice(8),
      livemode:false,amount:1480,amount_received:1480,status:"succeeded",currency:"jpy",metadata:meta(a)});
    if(scenario==="unavailable")return new Response(null,{status:503});
    const paid=scenario==="late" ? a===old : scenario==="current" && a===current;
    return Response.json({object:"checkout.session",id:a.session,status:paid || scenario==="pending"?"complete":"expired",
      payment_status:paid?"paid":"unpaid",mode:"payment",livemode:false,currency:"jpy",
      client_reference_id:id,amount_total:1480,metadata:meta(a),expires_at:a.expiry,
      payment_intent:paid?"pi_"+a.session.slice(8):null});
  });
  const call=auth=>resumeStatus(request("status",auth),{params:Promise.resolve({id})});
  assert.equal((await call(false)).status,403);
  scenario="stale";
  assert.equal((await call(true)).status,409);
  for(const [name,expected] of Object.entries({late:"review",current:"paid",pending:"pending",unavailable:"unknown",expired:"retry"})){
    scenario=name;
    const result=await (await call(true)).json();
    assert.equal(result.resumeState,expected);
    assert.equal(result.canCheckout,name==="expired");
    assert.equal(result.status==="paid",name==="current");
    assert.doesNotMatch(JSON.stringify(result),/cs_test_|pi_old|acct_fixture/);
  }
  assert.deepEqual(applied.map(r=>r.p_checkout_attempt_id),[old.id,current.id]);
  assert.ok(applied.every(r=>r.p_evidence.verified));
});

test("no retire without cookie, no expiry for a paid or mismatched Stripe session",async t=>{
  config(t);
  const session="cs_test_fixture";
  let mode="paid",expired=0,closed=0;
  t.mock.method(globalThis,"fetch",async (url,init)=>{
    if(url.endsWith("/amuhon_check_payment_environment"))return Response.json({matched:true});
    if(url.endsWith("/account"))return Response.json({object:"account",id:"acct_fixture"});
    if(url.endsWith("/retire_amuhon_preprint")){
      if(JSON.parse(init.body).p_expired_session===session){closed++;return Response.json({retired:true});}
      return Response.json({session});
    }
    if(init.method==="POST")expired++;
    return Response.json({id:session,mode:"payment",payment_status:mode==="paid"?"paid":"unpaid",
      client_reference_id:mode==="other"?"other":id,metadata:{order_id:id},livemode:false,
      status:init.method==="POST"?"expired":"open"});
  });
  const invoke=async auth=>(await POST(request("retire",auth),{params:Promise.resolve({id})})).status;
  assert.equal(await invoke(false),403);
  assert.equal(await invoke(true),409);
  mode="other";
  assert.equal(await invoke(true),409);
  assert.equal(expired+closed,0);
  mode="open";
  assert.equal(await invoke(true),200);
  assert.equal(expired,1);
  assert.equal(closed,1);
});

test("only the dedicated preprint job is requested under a staging wake lease",async t=>{
  config(t);
  Object.assign(process.env,{VERCEL:"1",VERCEL_ENV:"preview",AMUHON_PREPRINT_WIF_AUDIENCE:
    "//iam.googleapis.com/projects/123/locations/global/workloadIdentityPools/fixture/providers/test"});
  const req=request("wake");
  req.headers.set("x-vercel-oidc-token","fixture");
  const calls=[];
  t.mock.method(globalThis,"fetch",async(url,init)=>{
    calls.push(new URL(url).hostname);
    if(url.endsWith("/request_amuhon_preprint_wake")) return Response.json(true);
    if(url.includes("sts.googleapis.com"))return Response.json({access_token:"fixture"});
    assert.ok(url.endsWith("/amuhon-preprint:run"));
    assert.equal(init.body,"{}");
    return Response.json({});
  });
  assert.equal(await wakePreprint(req,getSupabaseServerConfig(),id,"fixture"),true);
  assert.equal(calls.length,3);
  const warnings=[];
  t.mock.method(console,"warn",(...args)=>warnings.push(args));
  for (const failure of ["throttled","transport","run"]) {
    const targets=[];
    const mock=t.mock.method(globalThis,"fetch",async url=>{
      targets.push(new URL(url).hostname);
      if(url.endsWith("/request_amuhon_preprint_wake")) return Response.json(failure!=="throttled");
      if(failure==="transport") throw new Error("sensitive detail");
      if(url.includes("sts.googleapis.com")) return Response.json({access_token:"fixture"});
      return new Response("sensitive detail",{status:503});
    });
    assert.equal(await wakePreprint(req,getSupabaseServerConfig(),id,"fixture"),false);
    assert.equal(targets.length,{throttled:1,transport:2,run:3}[failure]);
    mock.mock.restore();
  }
  assert.deepEqual(warnings,[["PREPRINT_WAKE_TRANSPORT_FAILED"],["PREPRINT_WAKE_RUN_FAILED",503]]);
  process.env.VERCEL_ENV="production";
  assert.equal(await wakePreprint(req,getSupabaseServerConfig(),id,"fixture"),false);
  assert.equal(calls.length,3);
});
