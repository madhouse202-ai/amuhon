import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {spawn} from "node:child_process";
import {POST} from "../app/api/orders/[id]/preprint/route.ts";

export async function replacement({rpc,query,child,request,ctx,read,id,draftArgs,session,container}){
  const digest="d".repeat(64);
  const args={p_order_id:id,p_token:draftArgs.p_upload_token_hash,p_next_digest:digest,p_snapshot:null,p_expired:null};
  const retire=opts=>rpc("retire_amuhon_preprint",{...args,...opts});
  assert.equal(await retire({p_token:"invalid"}),null);
  const {context}=await retire();
  const expired=[{session:session.id,expiredUnpaid:true,intent:null,canceledOrAbsent:true}];
  const proof={p_snapshot:context,p_expired:expired};
  assert.equal(await retire({...proof,p_expired:[]}),null);
  assert.equal(await retire({...proof,p_expired:[{...expired[0],canceledOrAbsent:false}]}),null);
  assert.equal(await retire({...proof,p_snapshot:{...context,amount:1}}),null);
  assert.equal(await query("has_function_privilege('authenticated','retire_amuhon_preprint(uuid,text,text,jsonb,jsonb)','execute')"),false);
  child.stdin.write("begin;\n");
  session.status="expired";
  const res=await POST(new Request(request(),{body:JSON.stringify({action:"retire",digest})}),ctx);
  assert.equal(res.status,200);
  const receipt=await res.json();
  const key=receipt.replacementKey;
  assert.ok(key);
  assert.deepEqual(await retire(),receipt);
  assert.equal(await retire({p_next_digest:"f".repeat(64)}),null);
  assert.equal((await read()).replacementKey,key);
  const next={...draftArgs,p_order_id:randomUUID(),p_idempotency_key:key,p_previous_id:id,
    p_previous_token:args.p_token,p_request_digest:digest,p_upload_token_hash:"f".repeat(64),
    p_book_snapshot:{...draftArgs.p_book_snapshot,title:"新版"}};
  const reject=changes=>{
    const params=Object.entries({...next,...changes}).map(([k,v])=>k+"=>"+
      (v===null?"null":"'"+(typeof v==="object"?JSON.stringify(v):v)+"'")).join(",");
    child.stdin.write("do $$ begin begin perform prepare_amuhon_preprint("+params+"); raise exception 'accepted'; "+
      "exception when others then assert sqlerrm='RETIREMENT_UNVERIFIED'; end; end $$;\n");
  };
  reject({p_previous_token:"foreign"});
  reject({p_previous_id:null,p_previous_token:null});
  reject({p_idempotency_key:randomUUID()});
  reject({p_request_digest:"e".repeat(64)});
  child.stdin.write("savepoint late; update amuhon_orders set checkout_review_hold=true;\n");
  reject({});
  child.stdin.write("rollback to late;\n");
  assert.equal((await rpc("prepare_amuhon_preprint",next)).created,true);
  const replay=await rpc("prepare_amuhon_preprint",{...next,p_order_id:randomUUID()});
  assert.equal(replay.id,next.p_order_id);
  assert.equal(replay.created,false);
  assert.equal(await query("(select count(*) from amuhon_orders)"),2);
  assert.equal(await query("(select count(*) from amuhon_preprint_jobs where sources is not null)"),2);
  assert.equal(await query("(select status from amuhon_orders where id='"+id+"')"),"cancelled");
  child.stdin.write("rollback;\n");
  console.log("PASS retirement, proof, ownership, replacement and replay");
  // A second connection has already obtained the Stripe evidence. The hold wins the lock.
  child.stdin.write("begin; update amuhon_orders set checkout_review_hold=true;\n");
  assert.equal(await retire(proof),null);
  const race=spawn("docker",["exec","-i",container,"psql","-h","/tmp","-U","postgres","-XAtq","-v","ON_ERROR_STOP=1"]);
  const done=new Promise(resolve=>race.once("close",resolve));
  let result="";
  race.stdout.on("data",b=>{result+=b;});
  race.stdin.end("select retire_amuhon_preprint('"+id+"','"+args.p_token+"','"+digest+"','"+
    JSON.stringify(context)+"','"+JSON.stringify(expired)+"') is null;\n");
  const deadline=Date.now()+10000;
  while(!await query("exists(select from pg_locks where not granted)")){
    assert.ok(Date.now()<deadline);
    await new Promise(resolve=>setTimeout(resolve,40));
  }
  child.stdin.write("commit;\n");
  await query("1");
  assert.equal(await done,0);
  assert.equal(result.trim(),"t");
  assert.equal(await query("(select status from amuhon_orders)"),"ready_for_payment");
  console.log("PASS concurrent hold blocks stale retirement");
}
