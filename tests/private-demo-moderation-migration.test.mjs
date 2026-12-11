import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const migrationUrl = new URL("../supabase/migrations/20261211000200_private_demo_scope_moderation.sql", import.meta.url);

test("private demo moderation history is append-only and service-role controlled", async () => {
  const sql = await readFile(migrationUrl, "utf8");
  assert.match(sql, /create table public\.amuhon_private_demo_scope_decision_log/u);
  assert.match(sql, /enable row level security/u);
  assert.match(sql, /revoke all on public\.amuhon_private_demo_scope_decision_log from public, anon, authenticated, service_role/u);
  assert.match(sql, /grant select on public\.amuhon_private_demo_scope_decision_log to service_role/u);
  assert.doesNotMatch(sql, /grant\s+(?:insert|update|delete|truncate|all).*amuhon_private_demo_scope_decision_log\s+to\s+service_role/isu);
  assert.match(sql, /security definer\s+set search_path = pg_catalog, public/iu);
  assert.match(sql, /revoke all on function public\.record_private_demo_scope_decision/u);
  assert.match(sql, /grant execute on function public\.record_private_demo_scope_decision[^;]+to service_role/u);
  assert.match(sql, /p_scope_type is null/u);
  assert.match(sql, /p_subject_id is null/u);
  assert.match(sql, /p_decision is null/u);
  assert.doesNotMatch(sql, /\b(?:delete from|truncate|drop table)\b/iu);
});
