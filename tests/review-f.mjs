import {spawnSync} from "node:child_process";
import {readdirSync, readFileSync} from "node:fs";
const dir="supabase/migrations/";
const files=readdirSync(dir).filter(f=>f.endsWith(".sql")).sort();
const read=f=>readFileSync(dir+f,"utf8");
const bootstrap=`
create role anon; create role authenticated; create role service_role bypassrls;
create schema storage;
create table storage.buckets(id text primary key,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]);
create table storage.objects(bucket_id text);
alter table storage.objects enable row level security;
`;
const docker=["run","--pull","never","--rm","-i","--network","none","--user","postgres","--entrypoint","bash","postgres:17","-ec",
 'export PGDATA=/tmp/pg; initdb -A trust --no-locale -E UTF8 >/dev/null; pg_ctl -o "-k /tmp -h localhost" -l /tmp/db.log -w start >/dev/null; psql -h /tmp -XAt -q -v ON_ERROR_STOP=1 -v VERBOSITY=terse'];
const migrations=fs=>fs.map(f=>"\\echo "+f+"\n"+read(f)+"\n").join("\n");
const run=input=>{
 const r=spawnSync("docker",docker,{input:"set client_min_messages=warning;\n"+input,encoding:"utf8",maxBuffer:8000000});
 console.log(r.stdout?.trim().split("\n").slice(-5).join("\n"));
 if(r.status!==0)throw Error(r.stderr?.slice(-500)||String(r.error));
 return r.stdout.trim().split("\n").at(-1);
};
const rights=readFileSync("tests/sql/official-rights-gate.sql","utf8").split("original_orders as table public.amuhon_orders;")[1].split("do $$")[0];
const seed=rights+`
insert into amuhon_orders(id,idempotency_key,status,customer,book_snapshot,body_pdf_page_count,
 body_pdf_storage_path,cover_png_storage_path,body_pdf_sha256,cover_png_sha256,files_validated_at,
 amount_minor,currency,stripe_payment_id,stripe_checkout_livemode,stripe_checkout_session_id,stripe_checkout_expires_at)
values(gen_random_uuid(),gen_random_uuid(),'paid','{}','{}',24,'body.pdf','cover.png',repeat('a',64),
 repeat('b',64),now(),1480,'JPY','pi_fixture',false,'cs_test_fixture',now());
create temp table saved_orders as table amuhon_orders;
create temp table saved_rights as table amuhon_aozora_rights_catalog_works;
`;
const compare=`
do $$
begin
 if exists(table saved_orders except all table amuhon_orders) or exists(table amuhon_orders except all table saved_orders)
 or exists(table saved_rights except all table amuhon_aozora_rights_catalog_works)
 or exists(table amuhon_aozora_rights_catalog_works except all table saved_rights)
 then raise exception 'fixture changed'; end if;
end $$;
`;
const inspect=`
do $$
begin
 if current_setting('server_version_num')::int/10000<>17
 or has_function_privilege('service_role','purge_expired_amuhon_order_drafts()','execute')
 or has_function_privilege('anon','get_amuhon_admin_order_detail(uuid,text,boolean)','execute')
 or not has_function_privilege('service_role','get_amuhon_admin_order_detail(uuid,text,boolean)','execute')
 or exists(select from amuhon_payment_environment)
 then raise exception 'guard'; end if;
end $$;
select md5(string_agg(x,E'\\n' order by x)) from (
 select pg_get_functiondef(oid)||coalesce(proacl::text,'') x from pg_proc where pronamespace='public'::regnamespace and prokind='f'
 union all select conrelid::regclass::text||conname::text||pg_get_constraintdef(oid) from pg_constraint where connamespace='public'::regnamespace
 union all select relname::text||relrowsecurity::text||coalesce(relacl::text,'') from pg_class where relnamespace='public'::regnamespace
 union all select attrelid::regclass::text||attname::text||format_type(atttypid,atttypmod)||attnotnull::text from pg_attribute join pg_class on attrelid=oid where relnamespace='public'::regnamespace and attnum>0
) q;
`;
if(!process.argv[2]){
 const fresh=run(bootstrap+migrations(files)+inspect);
 const firstReview=files.findIndex(f=>f.startsWith("20261227000100"));
 const upgrade=run(bootstrap+migrations(files.slice(0,firstReview))+seed+migrations(files.slice(firstReview))+compare+inspect);
 if(!/^[a-f0-9]{32}$/.test(fresh)||fresh!==upgrade)throw Error("schema mismatch");
 console.log("PASS",files.length,"fresh and upgrade");
 } else if(process.argv[2]==="--historical"){
 // Same numbers with their original contents, as if already applied.
 const old=files.map(f=>{
   const ref=f.startsWith("20261221000100")?"a5c8aa3":f.startsWith("20261221000400")?"5ba0fc2":null;
   if(!ref)return read(f);
   const result=spawnSync("git",["show",ref+":"+dir+f],{encoding:"utf8"});
   if(result.status!==0)throw Error("Historical SQL unavailable");
   return result.stdout;
 });
 run(bootstrap+old.map((body,i)=>"\\echo "+files[i]+"\n"+body+"\n").join("\n")+inspect);
} else {
 const {integration}=await import("./phase3-integration.mjs");
 const {default:JSZip}=await import("jszip");
 const {PRIVATE_SYNTHETIC_WORKS:[story]}=await import("../lib/private-synthetic-order-fixtures.ts");
 const {buildPrivateSyntheticOrderAssets}=await import("../lib/private-synthetic-order-assets.ts");
 const {resolveAozoraWorkEditionsWithCatalog}=await import("../lib/aozora-edition.ts");
 const {freezeEdition}=await import("../lib/preprint-source.ts");
 const {createAozoraCommercialRightsSnapshot}=await import("../lib/aozora-commercial-rights.ts");
 const root="https://www.aozora.gr.jp/cards/000001/";
 const zip=new JSZip();
 zip.file("catalog.csv",[
 "作品ID,作品名,姓,名,役割フラグ,姓読み,名読み,作品名読み,ソート用読み,図書カードURL,テキストファイルURL,XHTMLファイルURL,初出,底本名1,底本出版社名1,入力者,校正者,作品著作権フラグ,人物ID,人物著作権フラグ",
 ["1",story.title,story.author,"","著者","みな","","てすと","てすと",root+"card1.html",root+"files/1_1.txt",root+"files/1_1.html","試験","底本","出版社","入力","校正","なし","1","なし"].join(",")].join("\n"));
 const csv=await zip.generateAsync({type:"nodebuffer"});
 const fetchCatalog=async url=>String(url).endsWith(".zip")?new Response(csv):
   new Response('<html><body><div class="main_text">'+story.text+'</div></body></html>',{headers:{"Content-Type":"text/html;charset=utf-8"}});
 let source;
 const resolved=await resolveAozoraWorkEditionsWithCatalog(["1"],fetchCatalog,true,(bytes,type)=>{source=freezeEdition(bytes,type);});
 const w=resolved.works[0];
 const work={id:w.id,title:w.title,author:w.author,cardUrl:w.cardUrl,textUrl:w.textUrl,xhtmlUrl:w.xhtmlUrl,
   contributors:w.contributors.map(({name,role})=>({name,role})),sourceMetadata:w.sourceMetadata,sourceSha256:w.sourceSha256,
   catalogRights:createAozoraCommercialRightsSnapshot(w,{fetchedAt:resolved.catalogFetchedAt,sha256:resolved.catalogSha256})};
 const val=x=>"'"+(typeof x==="string"?x:JSON.stringify(x)).replaceAll("'","''")+"'";
 const catalog=rights.replace("n::text,'試作','甲'",()=> "n::text,"+val(w.title)+","+val(w.author))
  .replace("'{}','card','txt','html'",()=>[w.sourceMetadata,w.cardUrl,w.textUrl,w.xhtmlUrl].map(val).join(","))
  .replace("repeat('b',64)",val(w.sourceSha256)).replace("repeat('a',64)",val(work.catalogRights.workFactsSha256))
  .replaceAll("甲",w.author);
 const render=async(book,[body],pages)=>{
   if(pages!==24)throw Error("page count");
   if(body.text.trim()!==story.text||body.title!==story.title||body.author!==story.author)throw Error("edition");
   const {bodyPdf,coverPng}=await buildPrivateSyntheticOrderAssets({...book,workIds:[story.id],pageCount:24});
   return {"body.pdf":bodyPdf,"cover.png":coverPng};
 };
 await integration(docker,"set client_min_messages=warning;\n"+bootstrap+files.map(read).join("\n")+catalog,
    {work,source,fetchCatalog,render});
}
