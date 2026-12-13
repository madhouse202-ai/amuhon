import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const migration = await readFile(new URL("../supabase/migrations/20261213025352_order_price_versioned_tiers.sql", import.meta.url), "utf8");

test("pricing schedule migration pins existing orders to legacy without rewriting saved charges", () => {
  assert.match(migration, /^-- Pin[\s\S]*?\bbegin;/i);
  assert.match(migration, /commit;\s*$/i);
  assert.match(migration, /add column pricing_version text not null default 'legacy-v1'/i);
  assert.match(migration, /alter column pricing_version set default '20261213-v1'/i);
  assert.match(migration, /check \(pricing_version in \('legacy-v1', '20261213-v1'\)\)/i);
  assert.match(migration, /ORDER_PRICING_VERSION_IMMUTABLE/);
  assert.doesNotMatch(migration, /update\s+public\.amuhon_orders\s+set\s+(?:[^;]*,\s*)?amount_minor\s*=/i);
  assert.doesNotMatch(migration, /set\s+amount_minor\s*=/i);
  assert.doesNotMatch(migration, /set\s+status\s*=\s*'paid'/i);
});

test("both exact price schedules are defined and unsupported versions fail closed", () => {
  for (const [min, max, amount] of [
    [24, 50, 1480], [51, 100, 1980], [101, 150, 2280], [151, 200, 2580],
    [201, 250, 2880], [251, 300, 3180], [301, 350, 3680], [351, 400, 4180],
    [401, 450, 4480], [451, 500, 4780],
  ]) {
    assert.match(migration, new RegExp(`when p_page_count between ${min} and ${max} then ${amount}`));
  }
  for (const [min, max, amount] of [[24, 100, 1980], [101, 150, 2280], [151, 200, 2580], [201, 250, 2880], [251, 300, 3180]]) {
    assert.match(migration, new RegExp(`when p_page_count between ${min} and ${max} then ${amount}`));
  }
  assert.match(migration, /else null\s+end\s+else null\s+end/is);
});

test("checkout, webhook, reconciliation, and paid-notification RPCs use one version-aware quote", () => {
  const expectedSignatures = [
    "public.get_amuhon_order_checkout_status(uuid,text)",
    "public.begin_amuhon_order_checkout_v2(uuid,text,uuid,boolean)",
    "public.record_amuhon_order_checkout_session_v2(uuid,text,uuid,text,text,bigint,boolean)",
    "public.apply_amuhon_stripe_checkout_paid_v2(text,text,uuid,uuid,text,bigint,bigint,text,text,boolean)",
    "public.get_amuhon_order_payment_reconciliation_v1(uuid,text)",
    "public.reconcile_amuhon_stripe_checkout_paid_v1(uuid,text,uuid,text,bigint,bigint,text,text,boolean)",
    "public.claim_amuhon_order_paid_notification_v1(uuid,integer)",
  ];
  for (const signature of expectedSignatures) assert.ok(migration.includes(`'${signature}'::regprocedure`), signature);
  assert.equal((migration.match(/create or replace function public\._amuhon_order_price_for_version_v1\(/gi) ?? []).length, 1);
  assert.match(migration, /revoke all on function public\._amuhon_order_price_for_version_v1\(integer, text\)/i);
  assert.match(migration, /occurrence_count <> 1[\s\S]*?PRICE_MIGRATION_FUNCTION_SHAPE_MISMATCH/);
  assert.match(migration, /target_proc\.prosrc[\s\S]*?pg_catalog\.pg_get_functiondef\(target_proc\.oid\)/);
  assert.match(migration, /''pricingVersion'', target\.pricing_version/);
  assert.match(migration, /revoke all on function public\.apply_amuhon_stripe_checkout_paid_v2[\s\S]*?grant execute on function public\.apply_amuhon_stripe_checkout_paid_v2[\s\S]*?to service_role/i);
});

test("price CASE replacement preserves the original statement terminator", () => {
  const match = migration.match(/\$old_price\$([\s\S]*?)\$old_price\$/);
  assert.ok(match);
  const pattern = match[1].trim();
  assert.match(pattern, /end$/);
  assert.doesNotMatch(pattern, /end\[;\]/);
  const jsPattern = pattern.replaceAll("[[:space:]]", "\\s");
  const existing = `expected_amount := case\n  when target.body_pdf_page_count between 24 and 100 then 1980\n  when target.body_pdf_page_count between 101 and 150 then 2280\n  when target.body_pdf_page_count between 151 and 200 then 2580\n  when target.body_pdf_page_count between 201 and 250 then 2880\n  when target.body_pdf_page_count between 251 and 300 then 3180\n  else null\nend;\nnext_statement := 1;`;
  const replaced = existing.replace(new RegExp(jsPattern, "gi"), "public.price_fn(target.body_pdf_page_count, target.pricing_version)");
  assert.match(replaced, /^expected_amount := public\.price_fn\(target\.body_pdf_page_count, target\.pricing_version\);\nnext_statement := 1;$/);
});
