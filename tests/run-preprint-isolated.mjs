// Disposable DB only. No credentials, network, volumes or remote image pulls.
import { readFileSync, readdirSync } from "node:fs";
import { spawnSync } from "node:child_process";
const directory = "supabase/migrations/";
function sql(prefix, start = "", stop = "") {
  const files = readdirSync(directory).filter(file => file.startsWith(prefix));
  if (files.length !== 1) throw Error(prefix);
  const src = readFileSync(directory + files[0], "utf8");
  const a = src.indexOf(start);
  const b = stop ? src.indexOf(stop, a) : src.length;
  if (a < 0 || b <= a) throw Error(prefix);
  return src.slice(a, b);
}
const payments = process.argv[2] === "--payment-review";
const review = payments ? await import("../scripts/preprint-payment-review.mjs") : null;
function retentionFixture() {
  const report = readFileSync("supabase/diagnostics/preprint_retention.sql","utf8");
  const query = report.slice(report.indexOf("with facts as"),report.lastIndexOf("rollback;"));
  return [
    sql("20261103000100","alter table public.amuhon_orders","do $$"),
    sql("20261103000100","create table if not exists public.amuhon_stripe_webhook_events","alter table public.amuhon_stripe_webhook_events"),
    sql("20261118000200","create table if not exists public.amuhon_order_fulfillment_events","create index"),
    sql("20261020000300","create table if not exists public.amuhon_order_temp_upload_attempts","create index"),
    sql("20261021000100","create table if not exists public.amuhon_order_validation_jobs","create index"),
    payments ? "" : "create temp view retention_report as " + query,
    // Run the actual script with synthetic fixtures and assert within the same read-only snapshot.
    payments ? readFileSync("tests/preprint-retention.sql","utf8").split("\\o /dev/null")[0] +
      "\n\\pset format unaligned\n\\pset tuples_only on\n" + review.paymentReviewSql() :
      readFileSync("tests/preprint-retention.sql","utf8").replace("-- REPORT HERE", () =>
        report.replace("rollback;", "")),
  ].join("\n");
}
const attempts=process.argv[2]==="--checkout-attempts";
const resume=process.argv[2]==="--resume";
const phase3=["--replace","--replace-live","--phase3","--phase3-live","--refund-check","--refund-check-live","--refund-events","--refund-events-live"].includes(process.argv[2]);
const admin=phase3 || process.argv[2]==="--admin-payments";
const link=admin || resume || process.argv[2]==="--payment-link";
const inventory=payments || process.argv[2]==="--retention";
const checkout=attempts || link || inventory;
function paymentFixture() {
  const helpers=readFileSync("tests/checkout-attempts.sql","utf8");
  return [
    phase3 ? "" : link ? helpers.split("-- APPLY HISTORY")[0] : "",
    sql("20261226000300"),sql("20261226000400"),
    link ? (phase3?"":helpers.slice(helpers.indexOf("create function dispatch"),helpers.indexOf("create table claims")))+
      (admin ? [sql("20261216000100","create or replace function public.get_amuhon_admin_order_detail","commit;"),
        sql("20261226000500"),sql("20261226000600"),phase3?[sql("20261226000700"),sql("20261226000800"),sql("20261226000900"),sql("20261226001000"),sql("20261227000200"),sql("20261227000300"),sql("20261227000400"),sql("20261227000500"),sql("20261227000700"),sql("20261227000800"),sql("20261227000900")].join("\n"):readFileSync("tests/admin-payments.sql","utf8")].join("\n") :
       resume ? sql("20261226000500")+"\n"+readFileSync("tests/checkout-resume.sql","utf8") :
        readFileSync("tests/payment-link.sql","utf8")) : retentionFixture(),
  ].join("\n");
}
function checkoutFixture() {
  return [
    sql("20261103000100","alter table public.amuhon_orders","do $$"),
    sql("20261103000100","create table if not exists public.amuhon_stripe_webhook_events","alter table public.amuhon_stripe_webhook_events"),
    phase3 ? sql("20261111000100","alter table public.amuhon_stripe_webhook_events","do $$") : "alter table amuhon_stripe_webhook_events add column livemode boolean;",
    ...(phase3?[sql("20261123000100"),sql("20261125000100")]:["create table amuhon_order_paid_notifications(order_id uuid);"]),
    sql("20261115000100","","create or replace function public.get_amuhon_stripe_checkout_allowed_hosts_v1"),
    sql("20261129000200","create or replace function public.claim_amuhon_order_paid_notification_v1","notify pgrst"),
    sql("20261111000100","create or replace function public.apply_amuhon_stripe_checkout_paid_v2","revoke all on function public.apply_amuhon_stripe_checkout_paid("),
    sql("20261117000100"),sql("20261213025352"),
  ];
}
const fixture = [
  "create role anon; create role authenticated; create role service_role;",
  sql("20261017000100","","-- The bucket is private"), sql("20261020000100"),
  ...(checkout?[]:[sql("20261213025352","alter table public.amuhon_orders","-- Patch only")]),
  sql("20261129000200","create or replace function public._amuhon_valid_body_pdf_page_count_v1","to service_role;")+"to service_role;",
  `alter table amuhon_orders add column body_pdf_size_bytes integer, add column cover_png_size_bytes integer,
    add column stripe_checkout_attempt_id uuid, add column stripe_checkout_session_id text,
    add column stripe_checkout_livemode boolean, add column printer_submission_status text default 'not_submitted',
    add column printer_order_number text, add column printer_submitted_at timestamptz;
   create table amuhon_order_pdf_render_jobs(order_id uuid primary key, state text default 'queued');
   create function _amuhon_book_works_rights_approved_v1(jsonb,boolean) returns boolean language sql as
   $$select $1->0->>'id'='1' and current_setting('test.stopped',true) is distinct from 'yes'$$;`,
  sql("20261129000200","create or replace function public._amuhon_order_print_assets_ready_v1","create or replace function public.claim_amuhon_order_paid_notification"),
  sql("20261118000200","create or replace function public.get_amuhon_admin_order_asset","grant execute on function public.get_amuhon_admin_order_asset")+"grant execute on function public.get_amuhon_admin_order_asset(uuid,text) to service_role;",
  ...(checkout?checkoutFixture():[]),
  ...(phase3?["alter table amuhon_orders add column printer_submitted_by uuid;",
    sql("20261118000200","create table if not exists public.amuhon_order_fulfillment_events","create index"),
    sql("20261118000200","create or replace function public.get_amuhon_admin_order_fulfillment_audit_v1","-- Disable")]:[]),
  sql("20261221000400"), sql("20261221000500"), sql("20261226000100"), sql("20261226000200"),
  "create trigger enqueue_paid after update of status on amuhon_orders for each row execute function enqueue_amuhon_order_pdf_render_after_paid();",
  attempts ? readFileSync("tests/checkout-attempts.sql","utf8").replace("-- APPLY HISTORY",()=>sql("20261226000300")) :
  link || inventory ? paymentFixture() :
    readFileSync(process.argv[2] === "--recovery" ? "tests/preprint-recovery.sql" : "tests/preprint-isolated.sql","utf8"),
];
const dockerArgs=["run","--pull","never","--rm","-i","--network","none","--user","postgres","--entrypoint","bash","postgres:17","-ec",
  'export PGDATA=/tmp/pg; initdb -A trust --no-locale -E UTF8 >/dev/null; pg_ctl -o "-k /tmp -h localhost" -l /tmp/db.log -w start >/dev/null; psql -h /tmp -X -q -v ON_ERROR_STOP=1 -v VERBOSITY=terse'];
if (process.argv[2]==="--cleanup") {
  const input=readFileSync("tests/legacy-cleanup-disabled.sql","utf8")
    .replace(/-- original (\d+) (\w+)/g,(_,version,name)=>
      sql(version,"create or replace function public."+name+"(","$;")+"$;")
    .replace("-- apply block",()=>sql("20261227000600"));
  const result=spawnSync("docker",dockerArgs,{input,stdio:["pipe","inherit","inherit"]});
  if(result.status!==0) process.exit(1);
  console.log("PASS PG17 legacy cleanup paths disabled");
} else if (phase3) {
  const {integration}=await import("./phase3-integration.mjs");
  await integration(dockerArgs,fixture.join("\n"));
} else {
const run = spawnSync("docker",dockerArgs,
  {input:fixture.join("\n"),stdio:["pipe",payments?"pipe":"inherit","inherit"]});
if (run.status !== 0) process.exit(1);
if (payments) {
  const rows=run.stdout.toString().trim().split(/\r?\n/).map(line=>JSON.parse(line));
  const result=await review.reviewPayments({
    readSnapshot:async()=>rows, account:"acct_fixture",
    transport:async url=>Response.json(url.endsWith("/account")?{id:"acct_fixture"}:{object:"list",data:[],has_more:false}),
  });
  if (result.length!==19 || result.some(r=>r.削除判定!=="保留") ||
      !result.some(r=>r.Session参照数===2 && r.入金兆候 && r.保留理由.includes("SESSION_MISSING")
        && r.試行明細.length===2 && r.試行明細.some(s=>s.参照==="その他" && s.Webhook==="記録あり")))
    throw Error("PAYMENT_REPORT_INVALID");
}
console.log("PASS preprint PG17");
}
