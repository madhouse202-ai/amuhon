// Called only by run-preprint-isolated --phase3. No API credentials, network or new prints.
import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import {createHash,createHmac,randomUUID} from "node:crypto";
import {createInterface} from "node:readline";
import {readFileSync,readdirSync} from "node:fs";
import {registerHooks} from "node:module";
import {PDFDocument} from "pdf-lib";
import {POST as checkout} from "../app/api/orders/[id]/checkout/route.ts";
import {POST as status} from "../app/api/orders/[id]/status/route.ts";
import {POST as webhook} from "../app/api/webhooks/stripe/route.ts";
import {defaultBookData,bookLayoutKey} from "../lib/book.ts";
import {startOrResume,currentEdition,checkCurrentEdition} from "../lib/preprint-browser.ts";
import {createSignedAdminAssetDownload,ADMIN_ASSET_BUCKET as bucket} from "../lib/admin-asset-download.ts";

const sha=value=>createHash("sha256").update(value).digest("hex");
const literal=v=>v===null?"null":"'"+(typeof v==="object"?JSON.stringify(v):String(v)).replaceAll("'","''")+"'";
const live=process.argv[2].endsWith("-live"), mode=live?"live":"test";
const ref="abcdefghijklmnopqrst";
const origin=live?"https://amuhon.jp":"https://example.test",db=live?"https://"+ref+".supabase.co":"https://local.invalid";
const account="acct_fixture"+mode;
const binding={p_account_id:account,p_live:live};
const suffix=","+literal(account)+","+literal(live);
async function assets(){
  const root="tmp/private-synthetic-order-flow";
  for(const file of readdirSync(root,{recursive:true})){
    if(!file.endsWith("body.pdf"))continue;
    const pdf=readFileSync(root+"/"+file);
    if((await PDFDocument.load(pdf)).getPageCount()!==24)continue;
    const png=readFileSync(root+"/"+file.replace(/body\.pdf$/,"cover.png"));
    assert.equal(png.toString("ascii",1,4),"PNG");
    return {"body.pdf":pdf,"cover.png":png};
  }
  throw Error("24-page synthetic fixture missing");
}

export async function integration(dockerArgs,fixture,full){
  let files=full?null:await assets();
  const container="amuhon-hold-"+randomUUID();
  dockerArgs.splice(1,0,"--name",container);
  const child=spawn("docker",dockerArgs,{stdio:["pipe","pipe","inherit"]});
  const lines=createInterface({input:child.stdout})[Symbol.asyncIterator]();
  const done=new Promise(resolve=>child.once("close",resolve));
  let chain=Promise.resolve();
  function query(expr,service=false){
    const task=chain.then(async()=>{
      if(service)child.stdin.write("set role service_role;\n");
      child.stdin.write("select coalesce(to_jsonb(("+expr+"))::text,'null');\n");
      if(service)child.stdin.write("reset role;\n");
      const line=await lines.next();
      if(line.done)throw Error("isolated SQL stopped");
      return JSON.parse(line.value);
    });
    chain=task;
    return task;
  }
  async function rpc(name,args){
    assert.match(name,/^[a-z0-9_]+$/);
    const params=Object.entries(args).map(([k,v])=>{
      assert.match(k,/^p_[a-z0-9_]+$/);
      return k+"=>"+literal(v);
    });
    return query("public."+name+"("+params.join(",")+")",!!full);
  }
  const originalFetch=globalThis.fetch;
  const token="a".repeat(43),secret="whsec_"+randomUUID();
  Object.assign(process.env,{AMUHON_PREPRINT:"1",NEXT_PUBLIC_AMUHON_PREPRINT:"1",
    AMUHON_PRIVATE_DEMO:"0",STRIPE_MODE:mode,STRIPE_CHECKOUT_ACCOUNT_ID:live?"acct_other":account,
    NODE_ENV:"production",VERCEL_ENV:live?"production":"preview",AMUHON_LIVE_PAYMENTS_ENABLED:live?"1":"0",
    AMUHON_LIVE_PROJECT_REF:ref,STRIPE_LIVE_ACCOUNT_ID:live?account:"acct_other",
    STRIPE_LIVE_SECRET_KEY:"sk_live_"+randomUUID(),STRIPE_LIVE_WEBHOOK_SECRET:live?secret:"whsec_"+randomUUID(),
    STRIPE_SECRET_KEY:"sk_test_"+randomUUID(),STRIPE_WEBHOOK_SECRET:live?"whsec_"+randomUUID():secret,ORDER_APP_ORIGIN:origin,
    SUPABASE_URL:db,SUPABASE_SECRET_KEY:"sb_secret_"+randomUUID()});
  const id=randomUUID(),ctx={params:Promise.resolve({id})};
  const owner={p_order_id:id,p_upload_token_hash:sha(token)};
  const request=()=>new Request(origin+"/api/orders/"+id+"/status",{method:"POST",
    headers:{origin,cookie:"amuhon_order_upload_"+id+"="+token,"content-type":"application/json"},body:"{}"});
  const read=async()=> (await status(request(),ctx)).json();
  let snapshots=0;
  let session,posts=0,identity=account;
  globalThis.fetch=async(url,init)=>{
    if(full && String(url).startsWith("https://www.aozora.gr.jp/"))return full.fetchCatalog(url);
    if(url==="/api/orders/"+id+"/status")return status(request(),ctx);
    if(url.startsWith(db+"/rest/v1/rpc/")){
      const name=url.split("/").at(-1);
      if(name==="get_amuhon_order_rights_snapshot_v1"||name==="check_amuhon_order_commercial_rights_v1")snapshots++;
      if(!full && name==="check_amuhon_order_commercial_rights_v1")return Response.json({approved:true});
      if(!full && name==="get_amuhon_order_rights_snapshot_v1")return Response.json({works:[{id:"1"}]});
      if(!full && name==="get_amuhon_stripe_checkout_allowed_hosts_v1")return Response.json({hosts:["checkout.stripe.com"]});
      return Response.json(await rpc(name,JSON.parse(init.body)));
    }
    if(url==="https://api.stripe.com/v1/account")return Response.json({id:identity,object:"account"});
    if(url==="https://api.stripe.com/v1/checkout/sessions" && init.method==="POST"){
      const form=new URLSearchParams(init.body);
      const metadata=Object.fromEntries(["order_id","checkout_attempt_id","edition_digest","pricing_version"]
        .map(k=>[k,form.get("metadata["+k+"]")]));
      posts++;
      session={id:"cs_"+mode+"_trial"+posts,object:"checkout.session",metadata,mode:"payment",livemode:live,
        status:"open",payment_status:"unpaid",payment_intent:null,url:"https://checkout.stripe.com/c/pay/fixture"+posts,
        client_reference_id:form.get("client_reference_id"),expires_at:Number(form.get("expires_at")),
        amount_total:Number(form.get("line_items[0][price_data][unit_amount]")),currency:"jpy"};
      return Response.json(session);
    }
    if(session && url==="https://api.stripe.com/v1/checkout/sessions/"+session.id)return Response.json(session);
    if(url.startsWith("https://api.stripe.com/v1/payment_intents/"))return Response.json({
      id:url.split("/").at(-1),object:"payment_intent",status:"succeeded",livemode:live,
      amount:1480,amount_received:1480,currency:"jpy",metadata:session.metadata});
    throw Error("unexpected transport");
  };
  globalThis.phase3Client={rpc:async(name,args)=>{
    if(!full && name.endsWith("_pdf_render_status"))return {error:true};
    return {data:await rpc(name,args)};
  }};
  const hooks=registerHooks({load(url,context,next){
    if(url.endsWith("/lib/admin-auth.ts"))return {format:"module",shortCircuit:true,source:
      "export const requireAdmin=async()=>globalThis.fixtureAuth??{allowed:true}; export const validAdminMutationOrigin=r=>r.headers.get('origin')===new URL(r.url).origin; export function adminAuthFailureResponse(){return new Response(null,{status:403})}"};
    if(url.endsWith("/lib/admin-data.ts"))return {format:"module",shortCircuit:true,source:
      "export const createAdminServiceClient=()=>globalThis.phase3Client;"};
    return next(url,context);
  }});
  try{
    child.stdin.write(fixture+"\n\\pset format unaligned\n\\pset tuples_only on\n"+
      "update amuhon_order_paid_notification_settings set enabled=true; update amuhon_customer_order_notification_settings set enabled=true;\n");
    assert.equal(await query("current_setting('server_version_num')::int/10000"),17);
    const matches=(acct,m)=>query("_amuhon_payment_matches("+literal(acct)+","+m+")");
    assert.equal(await matches(account,live),false);
    child.stdin.write("insert into amuhon_payment_environment(account_id,livemode) values("+literal(account)+","+live+");\n");
    assert.equal(await matches(account,live),true);
    assert.equal(await matches(account,!live),false);
    assert.equal(await matches("acct_other",live),false);
    const list=await import("../app/api/admin/orders/route.ts");
    const detail=await import("../app/api/admin/orders/[id]/route.ts");
    const admin=async filter=>{
      const page=await (await list.GET(new Request(origin+"/api/admin/orders?filter="+filter))).json();
      const entry=page.orders.find(row=>row.id===id);
      const {order}=await (await detail.GET(request(),ctx)).json();
      assert.equal(entry.paymentState,order.paymentState);
      assert.equal(order.amountYen,1480);
      return order;
    };
    const book={...defaultBookData,title:"合成注文",works:[{id:"1",author:"試験",title:"合成",cardUrl:"a",textUrl:"b",xhtmlUrl:"fixture"}]};
    if(full)Object.assign(book,{title:"Test Book",editor:"Editor",coverColor:"red",coverStyle:"classic",works:[full.work]});
    for(const k of ["localStorage","sessionStorage"]){
      const m=new Map();
      Object.defineProperty(globalThis,k,{configurable:true,value:{getItem:key=>m.get(key)??null,setItem:(k,v)=>m.set(k,v),removeItem:k=>m.delete(k)}});
    }
    localStorage.setItem("amuhon-book",JSON.stringify(book));
    localStorage.setItem("amuhon-preprint-id",id);
    const hash=full?.source.sha256??sha("synthetic");
    sessionStorage.setItem("amuhon-cover-page-count",JSON.stringify({worksKey:bookLayoutKey(book),
      coverKey:JSON.stringify([book.coverStyle,book.coverColor]),sourceHashes:[hash],bodyPdfPageCount:24}));
    const {digest}=await currentEdition();
    const snapshot={...book,productionLayoutVersion:"a6-perfect-binding-2-v2",works:[{...book.works[0],sourceSha256:hash}]};
    if(full){
      const {parseCommercialRightsApproval}=await import("../lib/commercial-rights.ts");
      const approval=parseCommercialRightsApproval(await rpc("check_amuhon_works_commercial_rights_v1",{p_works:snapshot.works}));
      assert.equal(approval?.approved,true);
      assert.equal(approval.notices[0].sourceSha256,hash);
      snapshot.works[0].rightsNotice=approval.notices[0].conditions;
    }
    const draftArgs={...owner,p_idempotency_key:randomUUID(),p_customer:{},
      p_book_snapshot:snapshot,p_declared_body_pdf_page_count:24,p_rate_limit_key_hash:sha(id),p_draft_retention_days:2,
      p_sources:[full?.source??{sha256:hash,gzip:"fixture",encoding:"utf-8"}],p_request_digest:digest};
    await rpc("prepare_amuhon_preprint",draftArgs);
    if(process.argv[2].startsWith("--replace")){
      child.stdin.write("begin;\n");
      const retired=await rpc("retire_amuhon_preprint",{p_order_id:id,p_token:owner.p_upload_token_hash,
        p_next_digest:digest,p_snapshot:null,p_expired:null});
      assert.equal(retired.retired,true);
      assert.equal((await read()).replacementKey,retired.replacementKey);
      child.stdin.write("rollback;\n");
    }
    let prefix;
    if(full){
      const frozen=await query("(select jsonb_build_array(edition,sources) from amuhon_preprint_jobs where order_id="+literal(id)+")");
      assert.deepEqual(frozen,JSON.parse(JSON.stringify([snapshot,draftArgs.p_sources])));
      const {createSupabasePdfRenderQueueAdapter}=await import("../lib/pdf-render-queue-supabase.ts");
      const {createPdfRenderQueueWorker}=await import("../lib/pdf-render-queue-worker.ts");
      const {frozenWorkTexts}=await import("../lib/preprint-source.ts");
      files={};
      const adapter=createSupabasePdfRenderQueueAdapter({SUPABASE_URL:"https://"+ref+".supabase.co",
        SUPABASE_SECRET_KEY:process.env.SUPABASE_SECRET_KEY,AMUHON_PDF_QUEUE_PROJECT_REF:ref,
        AMUHON_PDF_QUEUE:"preprint-v1"},async(url,init)=>{
        const path=new URL(url).pathname;
        if(path.startsWith("/rest/v1/rpc/"))return Response.json(await rpc(path.split("/").at(-1),JSON.parse(init.body)));
        const file=path.split("/").at(-1);
        assert.equal(path,"/storage/v1/object/"+bucket+"/"+prefix+file);
        if(init.method==="POST"){
          assert.equal(files[file],undefined);
          files[file]=Buffer.from(init.body);
          return new Response(null);
        }
        return new Response(files[file],{headers:{"Content-Type":file==="body.pdf"?"application/pdf":"image/png"}});
      });
      let job;
      const worker=createPdfRenderQueueWorker({preprint:true,
        rpc:{...adapter,claim:async seconds=>{
          job=await adapter.claim(seconds);
          assert.equal(job.orderId,id);
          prefix=id+"/"+job.leaseId+"/";
          return job;
        }},storage:adapter,
        loadWorkTexts:async book=>frozenWorkTexts(book,await adapter.readSources(id,job.leaseId)),
        render:async({book,works,expectedPageCount})=>{
          const {"body.pdf":pdf,"cover.png":png}=await full.render(book,works,expectedPageCount);
          return {bodyPdfBytes:pdf,coverPngBytes:png,bodyPdfPageCount:24,bodyPdfSha256:sha(pdf),coverPngSha256:sha(png)};
        }
      });
      assert.deepEqual(await worker.runOnce(),{status:"succeeded"});
      console.log("PASS real rights SQL, frozen edition, queue, synthetic PDF and PNG validation, storage readback");
    }else{
      const {leaseId}=await query("claim_amuhon_preprint(600,1)");
      prefix=id+"/"+leaseId+"/";
      await query("complete_amuhon_preprint("+[id,leaseId,prefix+"body.pdf",prefix+"cover.png",24,
        sha(files["body.pdf"]),sha(files["cover.png"]),files["body.pdf"].length,files["cover.png"].length].map(literal).join(",")+")");
    }
    child.stdin.write("begin; update amuhon_payment_environment set livemode=not livemode;\n");
    assert.equal(await query("confirm_amuhon_preprint_delivery("+[id,sha(token),{test:1},digest,account,live].map(literal).join(",")+")"),false);
    child.stdin.write("rollback;\n");
    assert.equal(await query("confirm_amuhon_preprint_delivery("+[id,sha(token),{test:1},digest,account,live].map(literal).join(",")+")"),true);
    assert.equal((await startOrResume(book)).id,id);
    const state=await read();
    assert.equal(state.quotedAmountYen,1480);
    assert.equal(state.pageCount,24);
    assert.equal(state.canCheckout,true);
    const start=async()=>{const res=await checkout(request(),ctx);assert.equal(res.status,200);return res.json();};
    let checked=false;
    const checkPaidRetry=async()=>{
      const before=[posts,snapshots];
      const fingerprint=()=>query("md5((select row_to_json(o)::text from amuhon_orders o where id="+literal(id)+") || (select json_agg(a order by seq)::text from amuhon_checkout_attempts a where order_id="+literal(id)+"))");
      const saved=await fingerprint();
      if(!checked){
        const other=request();
        other.headers.set("cookie","amuhon_order_upload_"+id+"="+"b".repeat(43));
        assert.equal((await checkout(other,ctx)).status,409);
        assert.equal(await rpc("amuhon_checkout_preflight",{...owner,...binding,p_live:!live}),null);
        assert.equal(await rpc("amuhon_checkout_preflight",{...owner,...binding,p_account_id:"acct_other"}),null);
        assert.equal(await query("has_function_privilege('authenticated','amuhon_checkout_preflight(uuid,text,text,boolean)','execute')"),false);
        const [a,b]=await Promise.all([start(),start()]);
        assert.deepEqual(a,{alreadyPaid:true});
        assert.deepEqual(b,a);
        checked=true;
      }
      assert.deepEqual(await start(),{alreadyPaid:true});
      assert.deepEqual([posts,snapshots],before);
      assert.equal(await fingerprint(),saved);
    };
    for(const [key,value] of [["VERCEL_ENV",live?"preview":"production"],
      [live?"STRIPE_LIVE_WEBHOOK_SECRET":"STRIPE_WEBHOOK_SECRET",""],
      [live?"STRIPE_LIVE_SECRET_KEY":"STRIPE_SECRET_KEY",live?"sk_test_invalidkey":"sk_live_invalidkey"],
      ["AMUHON_LIVE_PAYMENTS_ENABLED",live?"0":"1"]]){
      const old=process.env[key];process.env[key]=value;
      assert.equal((await checkout(request(),ctx)).status,503,key);
      process.env[key]=old;
    }
    identity="acct_wrong";
    assert.equal((await checkout(request(),ctx)).status,503);
    assert.equal(posts,0);
    identity=account;
    child.stdin.write("begin; update amuhon_payment_environment set livemode=not livemode;\n");
    assert.equal((await checkout(request(),ctx)).status,409);
    assert.equal(posts,0);
    child.stdin.write("rollback;\n");
    const first=await start();
    assert.ok(first.checkoutUrl);
    assert.equal(session.amount_total,1480);
    assert.equal(session.metadata.edition_digest,digest);
    assert.equal(session.metadata.pricing_version,state.pricingVersion);
    if(process.argv[2].startsWith("--replace")){
      const {replacement}=await import("./preprint-replacement.mjs");
      await replacement({rpc,query,child,request,ctx,read,id,draftArgs,session,container});
      return;
    }
    sessionStorage.removeItem("amuhon-cover-page-count");
    assert.equal((await startOrResume(book)).id,id);
    await checkCurrentEdition(id);
    assert.equal((await start()).checkoutUrl,first.checkoutUrl);
    assert.equal(posts,1);
    assert.equal((await admin("pending")).canDownloadAssets,false);
    console.log("PASS frozen edition, price, single Checkout, tab recovery, pending admin");

    // Branch the same frozen order. Only the synthetic DB clock and mock Stripe object change.
    const {POST:hold}=await import("../app/api/admin/orders/[id]/refund-hold/route.ts");
    const adminId=randomUUID();
    const operationId=randomUUID();
    const invokeHold=(fields={},source=origin)=>hold(new Request(origin+"/api/admin/orders/"+id+"/refund-hold",{
      method:"POST",headers:{origin:source,"content-type":"application/json"},
      body:JSON.stringify({operationId,reason:"unknown",intent:null,yen:null,...fields}),
    }),ctx);
    globalThis.fixtureAuth={allowed:false};
    assert.equal((await invokeHold()).status,403);
    globalThis.fixtureAuth={allowed:true,userId:adminId};
    assert.equal((await invokeHold({},"https://foreign.invalid")).status,403);
    assert.equal((await invokeHold({adminId})).status,400);
    assert.equal((await invokeHold({yen:10})).status,400);
    assert.equal(await query("(select count(*) from amuhon_refund_cases)"),0);
    child.stdin.write("begin;\n");
    assert.equal((await invokeHold()).status,200);
    assert.equal((await checkout(request(),ctx)).status,409);
    assert.equal((await read()).canCheckout,false);
    assert.equal(posts,1);
    child.stdin.write("rollback;\n");
    const originalSession=session;
    child.stdin.write("begin;\n");
    session={...originalSession,status:"complete",payment_status:"paid",payment_intent:"pi_reconcile"};
    assert.equal((await read()).status,"paid");
    await checkPaidRetry();
    assert.equal(posts,1);
    child.stdin.write(`rollback; begin;
      update amuhon_checkout_attempts set started_at=started_at-interval '2 hours',expires_epoch=expires_epoch-7200,
        retry_before=retry_before-interval '2 hours';
      update amuhon_orders o set stripe_checkout_started_at=a.started_at,stripe_checkout_expires_at=to_timestamp(a.expires_epoch)
        from amuhon_checkout_attempts a where a.order_id=o.id;
    \n`);
    session={...originalSession,status:"expired",expires_at:originalSession.expires_at-7200};
    assert.notEqual((await start()).checkoutUrl,first.checkoutUrl);
    assert.equal(posts,2);
    assert.equal(await query("(select count(*) from amuhon_checkout_attempts where livemode="+live+")"),2);
    if (process.argv[2].startsWith("--refund-")) {
      child.stdin.write("commit;\n");
      const primary=session;
      if(process.argv[2].startsWith("--refund-events")) {
        const {paymentSafety}=await import("./payment-safety.mjs");
        await paymentSafety({child,pay,query,live,origin,id,ctx,read,admin});
      }
      await pay("evt_primary","pi_first");
      const {exerciseRefunds,checkPrimary}=await import("./refund-check.mjs");
      const events=process.argv[2].startsWith("--refund-events");
      if (!events) await checkPrimary({id,account,live,primary,query,rpc,child,admin});
      else {
        const {refundEvents}=await import("./refund-events.mjs");
        await refundEvents({id,account,live,primary,query,child,admin,pay,ctx,origin,adminId,checkPaidRetry,rpc});
      }
      session={...originalSession,expires_at:originalSession.expires_at-7200};
      await pay("evt_lateextra","pi_second");
      const excess=session;
      session=primary;
      assert.equal((await admin("attention")).paymentState,"multiple");
      assert.equal((await invokeHold({reason:"duplicate",intent:"pi_second",yen:1480})).status,200);
      if (events) {
        const {refundEvents}=await import("./refund-events.mjs");
        await refundEvents({id,account,live,primary,excess,query,child,admin,pay,ctx,origin,adminId,checkPaidRetry,rpc});
      } else await exerciseRefunds({id,account,live,primary,excess,query,rpc,child,admin});
      return;
    }
    child.stdin.write("rollback;\n");
    session=originalSession;
    posts=1;
    console.log("PASS reconciliation without webhook, payment lock and expired session renewal");

    async function pay(event,pi,extra={},expected=200,signing=secret){
      const body=JSON.stringify({id:event,type:"checkout.session.completed",livemode:live,
        data:{object:{...session,status:"complete",payment_status:"paid",payment_intent:pi}},...extra});
      const t=Math.floor(Date.now()/1000);
      const sig=createHmac("sha256",signing).update(t+"."+body).digest("hex");
      const res=await webhook(new Request(origin+"/api/webhooks/stripe",{method:"POST",body,
        headers:{"stripe-signature":"t="+t+",v1="+sig,"content-type":"application/json"}}));
      assert.equal(res.status,expected);
    }
    await pay("evt_wrong","pi_wrong",{livemode:!live},400);
    await pay("evt_wrong","pi_wrong",{account:"acct_wrong"},400);
    await pay("evt_wrong","pi_wrong",{},400,"whsec_other");
    assert.equal((await read()).canCheckout,true);
    // Branch from this same synthetic order, undoing only the in-container test fixtures.
    child.stdin.write("begin; update amuhon_orders set checkout_attempt_seq=2;\n");
    assert.equal((await read()).resumeState,"unknown");
    assert.equal((await admin("attention")).paymentState,"unknown");
    assert.equal((await checkout(request(),ctx)).status,409);
    child.stdin.write("rollback; begin; update amuhon_checkout_attempts set state='closed';\n");
    await pay("evt_late","pi_late");
    const late=await read();
    assert.ok(late.review && !late.canCheckout);
    const review=await admin("attention");
    assert.ok(review.paymentHistory.some(item=>item.kind==="LATE_PAYMENT"));
    assert.equal((await checkout(request(),ctx)).status,409);
    assert.equal(posts,1);
    child.stdin.write("rollback;\n");
    console.log("PASS incomplete history and late payment across buyer and admin");
    const dispute={type:"charge.dispute.created",data:{object:{id:"dp_fixture",payment_intent:"pi_first",livemode:live,currency:"jpy",amount:1480}}};
    child.stdin.write("begin;\n");
    await pay("evt_early",null,dispute);
    await pay("evt_early",null,dispute);
    await pay("evt_first","pi_first");
    assert.ok((await read()).review);
    assert.equal((await admin("attention")).canDownloadAssets,false);
    assert.equal(await query("(select count(*) from amuhon_payment_reviews)"),1);
    await checkPaidRetry();
    child.stdin.write("rollback;\n");
    console.log("PASS early dispute, replay, payment and hold");
    // Hold the actual payment transaction open while a second session captures a dispute.
    await race(()=>pay("evt_first","pi_first"),
      `amuhon_capture_dispute('evt_race',${literal(account)},${live},'dp_race','pi_first',1480,true)`,"dispute");
    await pay("evt_first","pi_first");
    assert.equal((await read()).status,"paid");
    await checkPaidRetry();
    if(full){
      const {refundEvents}=await import("./refund-events.mjs");
      await refundEvents({id,account,live,primary:session,query,child,admin,pay,ctx,origin,adminId,checkPaidRetry,rpc});
    }
    const reviewEvent={type:"charge.dispute.created",data:{object:{payment_intent:"pi_first",livemode:live,currency:"jpy",amount:1480}}};
    child.stdin.write("begin;\n");
    await pay("evt_refund",null,{...reviewEvent,account:"acct_other"},400);
    await pay("evt_refund",null,{...reviewEvent,data:{object:{...reviewEvent.data.object,livemode:!live}}},400);
    identity="acct_wrong";
    await pay("evt_refund",null,reviewEvent,503);
    identity=account;
    assert.equal((await admin("attention")).canDownloadAssets,false);
    assert.equal(await query("(select count(*) from amuhon_payment_reviews)"),0);
    await pay("evt_refund",null,reviewEvent);
    await pay("evt_refund",null,reviewEvent);
    assert.equal(await query("(select count(*) from amuhon_payment_reviews)"),1);
    assert.equal((await admin("attention")).canDownloadAssets,false);
    child.stdin.write("rollback;\n");
    console.log("PASS "+mode+" mock environment, signature, account, dispute hold and duplicate");
    child.stdin.write("begin;\n");
    const missing={...dispute,data:{object:{...dispute.data.object,payment_intent:null}}};
    const mock=globalThis.fetch;
    globalThis.fetch=(url,init)=>url.endsWith("/disputes/dp_fixture")?new Response(null,{status:503}):mock(url,init);
    await pay("evt_missing",null,missing,503);
    assert.equal(await query("has_function_privilege('authenticated','amuhon_capture_dispute(text,text,boolean,text,text,bigint,boolean)','execute')"),false);
    assert.equal(await query("(select count(*) from amuhon_dispute_events where intent_id is null)"),1);
    assert.equal((await admin("attention")).canDownloadAssets,false);
    globalThis.fetch=(url,init)=>url.endsWith("/disputes/dp_fixture")?Response.json({...dispute.data.object,object:"dispute"}):mock(url,init);
    await pay("evt_missing",null,missing);
    globalThis.fetch=mock;
    await pay("evt_closeddispute",null,{...dispute,type:"charge.dispute.closed"});
    assert.equal(await query("(select count(*) from amuhon_payment_reviews)"),1);
    assert.equal((await read()).fulfillmentConfirmed,false);
    child.stdin.write("rollback;\n");
    const paid=await admin("paid");
    child.stdin.write("begin; update amuhon_payment_environment set livemode=not livemode;\n");
    assert.deepEqual(await query("jsonb_build_array(get_amuhon_admin_order_detail("+literal(id)+suffix+")->'customer' is not null,get_amuhon_admin_order_asset("+literal(id)+",'body_pdf'"+suffix+") is not null)"),[false,false]);
    child.stdin.write("rollback;\n");
    assert.equal(paid.canDownloadAssets,true);
    assert.equal(paid.paidNotification.state,"queued");
    assert.equal(paid.customerNotifications.orderConfirmed.state,"queued");
    assert.equal(await query("(select count(*) from amuhon_order_pdf_render_jobs)"),0);
    assert.equal(await query("(select count(*) from amuhon_customer_order_notifications)"),1);
    assert.equal(await query("(select count(*) from amuhon_order_paid_notifications)"),1);
    console.log("PASS signed webhook, replay, receipt, admin and two outboxes");
    const verified={};
    const {verifyStoredPrint}=await import("../lib/admin-asset-download.ts");
    const {verifiedPrintBlob}=await import("../lib/print-asset-bytes.ts");
    for(const [kind,file] of [["body_pdf","body.pdf"],["cover_png","cover.png"]]){
      const download=await createSignedAdminAssetDownload({
        getBucket:async()=>({data:{id:bucket,public:false}}),
        getFinalizedAsset:async()=>({data:await query("get_amuhon_admin_order_asset("+literal(id)+","+literal(kind)+suffix+")")}),
        getObjectInfo:async path=>({data:{bucketId:bucket,name:path,contentType:kind==="body_pdf"?"application/pdf":"image/png",size:files[file].length}}),
        createSignedUrl:async(path,ttl,name)=>{
          assert.equal(ttl,60);
          return {data:{signedUrl:db+"/storage/v1/object/sign/"+bucket+"/"+path+"?token=mock&download="+name}};
        },
      },db,id,kind);
      const key=new URL(download.signedUrl).pathname.split(bucket+"/")[1];
      assert.equal(key,prefix+file);
      const mock=globalThis.fetch;
      globalThis.fetch=async url=>{
        assert.equal(url,download.signedUrl);
        return new Response(files[file],{headers:{"Content-Type":download.identity.contentType}});
      };
      try {
        verified[kind]=await verifyStoredPrint(download);
        const blob=await verifiedPrintBlob(download);
        assert.deepEqual(Buffer.from(await blob.arrayBuffer()),files[file]);
      } finally { globalThis.fetch=mock; }
      assert.equal(sha(files[key.split("/").at(-1)]),await query("(select "+(kind==="body_pdf"?"body_pdf_sha256":"cover_png_sha256")+" from amuhon_orders where id="+literal(id)+")"));
    }
    assert.equal(await query("has_function_privilege('service_role','mark_amuhon_order_printer_submitted_v2(uuid,uuid,text,text,boolean)','execute')"),false);
    assert.equal(await query("has_function_privilege('authenticated','mark_amuhon_order_printer_submitted_v3(uuid,uuid,text,text,boolean,jsonb)','execute')"),false);
    child.stdin.write("begin;\n");
    const move=next=>rpc("mark_amuhon_order_printer_submitted_v3",{...binding,p_verified_assets:verified,p_order_id:id,p_admin_user_id:adminId,
      p_next_status:next,p_printer_order_number:null,p_vendor_order_confirmed:false});
    assert.equal((await move("on_hold")).fulfillmentStatus,"on_hold");
    const manual=await read();
    assert.equal(manual.status,"paid");
    assert.equal(manual.review,false);
    assert.equal(manual.fulfillmentConfirmed,false);
    assert.equal(manual.canCheckout,false);
    assert.equal((await move("processing")).fulfillmentStatus,"processing");
    assert.equal((await read()).fulfillmentConfirmed,true);
    console.log("PASS paid manual hold and resumption");
    child.stdin.write("rollback;\n");
    for(const step of ["processing","submitted","shipped"]){
      child.stdin.write("begin;\n");
      if(step!=="processing") await move("processing");
      if(step==="shipped") await rpc("mark_amuhon_order_printer_submitted_v3",{...binding,p_verified_assets:verified,p_order_id:id,
        p_admin_user_id:adminId,p_next_status:"submitted",p_printer_order_number:"MOCK-ONLY",p_vendor_order_confirmed:true});
      const before=await query("(select printer_submission_status from amuhon_orders)");
      await pay("evt_fulfill",null,dispute);
      child.stdin.write(`do $$ begin
        perform mark_amuhon_order_printer_submitted_v3('${id}','${adminId}','${step}',${step==="processing"?"null":"'MOCK-ONLY'"},true,${literal(verified)}${suffix});
        raise exception 'unexpected fulfillment';
        exception when others then assert sqlerrm in ('PRINT_IDENTITY_MISMATCH','PAYMENT_REVIEW_REQUIRED'); end $$;\n`);
      assert.equal(await query("(select printer_submission_status from amuhon_orders)"),before);
      child.stdin.write("rollback;\n");
    }
    console.log("PASS dispute blocks processing, submission and shipping");
    const stale=structuredClone(verified);
    stale.body_pdf.size++;
    child.stdin.write(`do $$ begin
      perform mark_amuhon_order_printer_submitted_v3('${id}','${adminId}','processing',null,false,${literal(stale)}${suffix});
      raise exception 'unsafe';
      exception when others then assert sqlerrm='PRINT_IDENTITY_MISMATCH'; end $$;\n`);
    assert.equal(await query("(select printer_submission_status from amuhon_orders)"),"not_submitted");
    console.log("PASS mock storage PDF and PNG bytes, stale manifest rejection and RPC privileges");

    child.stdin.write("begin; update amuhon_order_paid_notifications set status='needs_review',last_error_code='resend_rejected';"+
      "update amuhon_customer_order_notifications set status='needs_review',last_error_code='resend_rejected';\n");
    const failed=await admin("paid");
    for(const row of [failed.paidNotification,failed.customerNotifications.orderConfirmed]){
      assert.equal(row.state,"needs_review");
      assert.equal(row.errorCode,"resend_rejected");
    }
    const actor=randomUUID();
    for(const next of ["processing","submitted","shipped"]){
      const result=await rpc("mark_amuhon_order_printer_submitted_v3",{...binding,p_verified_assets:verified,p_order_id:id,p_admin_user_id:actor,
        p_next_status:next,p_printer_order_number:next==="processing"?null:"MOCK-ONLY",p_vendor_order_confirmed:true});
      assert.equal(result.fulfillmentStatus,next);
    }
    const shipped=await admin("paid");
    assert.equal(shipped.fulfillmentStatus,"shipped");
    assert.equal(shipped.fulfillmentAudit.length,3);
    assert.equal(shipped.customerNotifications.orderShipped.state,"queued");
    child.stdin.write("rollback;\n");
    console.log("PASS simulated notification failures, local submission/shipping audit and shipping outbox");
    child.stdin.write("begin;\n");
    await pay("evt_second","pi_second");
    await pay("evt_overlapping",null,dispute);
    const held=await read();
    assert.ok(held.review && held.status==="paid" && !held.canCheckout);
    const anomaly=await admin("attention");
    assert.equal(anomaly.paymentState,"multiple");
    assert.equal(anomaly.canDownloadAssets,false);
    await checkPaidRetry();
    assert.equal(posts,1);
    assert.equal(await query("(select bool_and(deletion_hold) from amuhon_checkout_attempts)"),true);
    assert.equal(await query("get_amuhon_admin_order_asset("+literal(id)+",'body_pdf'"+suffix+")"),null);
    child.stdin.write(`do $$ declare dummy text; begin
      foreach dummy in array array['submitted','shipped'] loop
        begin
          update amuhon_orders set printer_submission_status=dummy;
          raise exception 'unexpected fulfillment';
        exception when others then assert sqlerrm='PAYMENT_REVIEW_REQUIRED'; end;
      end loop;
    end $$;\n`);
    assert.equal(await query("(select printer_submission_status from amuhon_orders)"),"not_submitted");
    assert.equal((await invokeHold({reason:"duplicate",intent:"pi_second",yen:1480})).status,200);
    assert.equal((await admin("attention")).paymentState,"multiple");
    child.stdin.write("rollback;\n");
    console.log("PASS multiple payment hold on both sides, no retry, no deletion");
    const target={reason:"cancel",intent:"pi_first",yen:1480};
    child.stdin.write("begin;\n");
    const initial=await invokeHold(target);
    assert.equal(initial.status,200);
    assert.deepEqual(await initial.json(),await (await invokeHold(target)).json());
    assert.equal(await query("(select count(*) from amuhon_refund_cases where admin_user_id="+literal(adminId)+")"),1);
    assert.equal(await query("get_amuhon_admin_order_asset("+literal(id)+",'body_pdf'"+suffix+")"),null);
    assert.equal((await admin("attention")).refundHold.plannedYen,1480);
    assert.equal((await read()).review,true);
    await checkPaidRetry();
    const args=[id,adminId,operationId,"cancel","pi_first",1480,account,live];
    const holdSql=(params=args)=>"start_amuhon_refund_hold("+params.map(literal).join(",")+")";
    const reject=(statement,code)=>child.stdin.write(`do $$ begin
      begin perform ${statement}; raise exception 'unexpected acceptance';
      exception when others then assert sqlerrm='${code}'; end;
    end $$;\n`);
    reject(holdSql(args.with(5,500)),"REFUND_HOLD_CONFLICT");
    reject(holdSql(args.with(2,randomUUID())),"REFUND_HOLD_CONFLICT");
    child.stdin.write("rollback;\n");
    reject(holdSql(args.with(7,!live)),"REFUND_HOLD_INVALID");
    reject(holdSql(args.with(4,"pi_foreign")),"REFUND_TARGET_INVALID");
    assert.equal(await query("(select count(*) from amuhon_refund_cases)"),0);
    assert.equal(await query("has_function_privilege('authenticated','start_amuhon_refund_hold(uuid,uuid,uuid,text,text,bigint,text,boolean)','execute')"),false);
    assert.equal(await query("has_table_privilege('service_role','amuhon_refund_cases','delete')"),false);
    console.log("PASS admin, origin, replay, rollback, target, mode, prior holds and protected assets");

    // Force a real row lock wait, not a timing-based simultaneous start.
    const mark=status=>"mark_amuhon_order_printer_submitted_v3("+[id,adminId,status,"MOCK-ONLY",true,verified,account,live].map(literal).join(",")+")";
    async function race(first,second,expected){
      child.stdin.write("begin;\n");
      if(typeof first==="function") await first();
      else await query(first);
      const other=spawn("docker",["exec","-i",container,"psql","-h","/tmp","-U","postgres","-XAtq","-v","ON_ERROR_STOP=1"]);
      let out="",err="";
      other.stdout.on("data",b=>{out+=b;});
      other.stderr.on("data",b=>{err+=b;});
      const finished=new Promise(resolve=>other.once("close",resolve));
      other.stdin.end("set lock_timeout='12s'; "+(expected==="dispute"?
        "begin; select "+second+"; select count(*) from amuhon_payment_reviews where event_id='evt_race'; rollback;":
        "select "+second+";"));
      const deadline=Date.now()+9000;
      try {
        while(!await query("exists(select from pg_locks where not granted and pg_backend_pid()=any(pg_blocking_pids(pid)))")){
          assert.ok(other.exitCode===null && Date.now()<deadline,"second session did not block: "+err.slice(0,180));
          await new Promise(resolve=>setTimeout(resolve,50));
        }
      } finally {child.stdin.write("commit;\n");}
      const code=await finished;
      if(expected==="dispute"){
        assert.equal(code,0,err);
        assert.equal(out.trim().split("\n").at(-1),"1");
        console.log("PASS concurrent paid/dispute delivery across two DB sessions");
      } else if(expected==="blocked"){
        assert.notEqual(code,0);
        assert.match(err,/PRINT_IDENTITY_MISMATCH|PAYMENT_REVIEW_REQUIRED/);
      } else {
        assert.equal(code,0);
        assert.equal(JSON.parse(out).fulfillmentAtStart,expected);
      }
    }
    reject(mark("shipped").replace(literal(account),"'acct_wrong'"),"FULFILLMENT_ENVIRONMENT_MISMATCH");
    assert.equal(await rpc("get_amuhon_admin_order_detail",{...binding,p_order_id:id,p_live:!live}),null);
    assert.equal(await query("has_function_privilege('service_role','get_amuhon_admin_order_detail(uuid)','execute')"),false);
    assert.equal(await query("has_function_privilege('authenticated','confirm_amuhon_preprint_delivery(uuid,text,jsonb,text,text,boolean)','execute')"),false);
    reject(mark("submitted"),"FULFILLMENT_PROCESSING_REQUIRED");
    await rpc("mark_amuhon_order_printer_submitted_v3",{...binding,p_verified_assets:verified,p_order_id:id,p_admin_user_id:adminId,
      p_next_status:"processing",p_printer_order_number:null,p_vendor_order_confirmed:false});
    if(live){
      await query(mark("submitted"));
      await race(holdSql(),mark("shipped"),"blocked");
    }else{
      await race(mark("submitted"),holdSql(),"submitted");
      reject(mark("shipped"),"PRINT_IDENTITY_MISMATCH");
    }
    const finalOrder=await admin("attention");
    assert.equal(finalOrder.fulfillmentStatus,"submitted");
    assert.equal(finalOrder.refundHold.fulfillmentAtStart,"submitted");
    assert.equal(finalOrder.canDownloadAssets,false);
    assert.equal(await query("(select count(*) from amuhon_refund_cases)"),1);
    child.stdin.write(`do $$ begin
      begin update amuhon_orders set checkout_review_hold=false;
        raise exception 'hold cleared';
      exception when others then assert sqlerrm='REFUND_HOLD_ACTIVE'; end;
      begin delete from amuhon_orders;
        raise exception 'order deleted';
      exception when foreign_key_violation then null; end;
    end $$;\n`);
    assert.equal(await query("(select checkout_review_hold from amuhon_orders)"),true);
    console.log("PASS two sessions: "+(live?"hold before shipping":"submission before hold"));
  } finally {
    hooks.deregister();
    globalThis.fetch=originalFetch;
    child.stdin.end();
    await done;
  }
}
