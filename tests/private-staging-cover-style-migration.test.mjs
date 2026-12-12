import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const path = new URL("../supabase/migrations/20261212000500_private_order_flow_botanical_cover_style.sql", import.meta.url);

test("botanical migration replaces only the private rehearsal cover style constraint transactionally", async () => {
  const sql = await readFile(path, "utf8");
  assert.match(sql, /^\s*--[\s\S]*?begin;[\s\S]*?commit;\s*$/i);
  assert.match(sql, /alter table public\.amuhon_private_staging_order_flow_tests\s+drop constraint if exists amuhon_private_staging_order_flow_tests_cover_style_check;/i);
  assert.match(sql, /add constraint amuhon_private_staging_order_flow_tests_cover_style_check\s+check \(cover_style in \('classic', 'free', 'botanical'\)\);/i);
  assert.doesNotMatch(sql, /\b(update|delete|truncate|drop table|drop policy|grant|revoke)\b/i);
  assert.doesNotMatch(sql, /amuhon_private_staging_test_orders_120|orders\s+set/i);
});
