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
 const upgrade=run(bootstrap+migrations(files.slice(0,-6))+seed+migrations(files.slice(-6))+compare+inspect);
 if(!/^[a-f0-9]{32}$/.test(fresh)||fresh!==upgrade)throw Error("schema mismatch");
 console.log("PASS",files.length,"fresh and upgrade");
}
