import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { bookLayoutKey, defaultBookData } from "../lib/book.ts";
import { startOrResume, currentEdition, checkCurrentEdition } from "../lib/preprint-browser.ts";
import { POST } from "../app/api/orders/[id]/preprint/route.ts";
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
    STRIPE_SECRET_KEY:"sk_test_"+randomUUID(),ORDER_APP_ORIGIN:origin};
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
  book.coverColor="green";
  save();
  await assert.rejects(checkCurrentEdition(id));
  assert.notEqual((await startOrResume(book)).id,id);
  assert.equal(retired,1);
});

test("no retire without cookie, no expiry for a paid or mismatched Stripe session",async t=>{
  config(t);
  const session="cs_test_fixture";
  let mode="paid",expired=0,closed=0;
  t.mock.method(globalThis,"fetch",async (url,init)=>{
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
