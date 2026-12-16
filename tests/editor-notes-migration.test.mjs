import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const migration = await readFile(new URL("../supabase/migrations/20261216000100_order_pdf_render_editor_notes.sql", import.meta.url), "utf8");
const priorPdfMigration = await readFile(new URL("../supabase/migrations/20261129000200_order_body_layout_v2.sql", import.meta.url), "utf8");
const priorAdminMigration = await readFile(new URL("../supabase/migrations/20261103000200_order_admin_fulfillment.sql", import.meta.url), "utf8");

function definition(source, name) {
  const start = source.toLowerCase().indexOf(`create or replace function public.${name}`.toLowerCase());
  assert.notEqual(start, -1, `${name} function exists`);
  const end = source.indexOf("$$;", start);
  assert.notEqual(end, -1, `${name} function ends`);
  return source.slice(start, end + 3);
}

function compact(sql) {
  return sql.replace(/\s+/gu, " ").trim();
}

test("worker claim migration preserves existing SQL except for strict note validation and projection", () => {
  const prior = definition(priorPdfMigration, "claim_amuhon_order_pdf_render_job");
  let updated = definition(migration, "claim_amuhon_order_pdf_render_job");
  updated = updated.replace(
    /\s+or\s+\(target_order\.book_snapshot \? 'editorNotes' and\s+jsonb_typeof\(target_order\.book_snapshot -> 'editorNotes'\) is distinct from 'object'\)/iu,
    "",
  );
  updated = updated.replace(
    /\s*\|\|\s*case\s+when target_order\.book_snapshot \? 'editorNotes'[\s\S]*?end/iu,
    "",
  );
  assert.equal(compact(updated), compact(prior));
  assert.match(definition(migration, "claim_amuhon_order_pdf_render_job"), /jsonb_typeof\(target_order\.book_snapshot -> 'editorNotes'\) is distinct from 'object'/iu);
  assert.match(definition(migration, "claim_amuhon_order_pdf_render_job"), /jsonb_build_object\('editorNotes', target_order\.book_snapshot -> 'editorNotes'\)/iu);
});

test("admin detail migration preserves existing fields and adds notes only to the service-role result", () => {
  const prior = definition(priorAdminMigration, "get_amuhon_admin_order_detail");
  let updated = definition(migration, "get_amuhon_admin_order_detail");
  updated = updated.replace(
    /\)\s*\|\|\s*case\s+when target\.book_snapshot \? 'editorNotes'[\s\S]*?end\s*;/iu,
    ");",
  );
  assert.equal(compact(updated), compact(prior));
  const end = migration.indexOf("$$;", migration.indexOf("create or replace function public.get_amuhon_admin_order_detail")) + 3;
  const grants = migration.slice(end, migration.indexOf("commit;", end));
  assert.match(grants, /revoke all on function public\.get_amuhon_admin_order_detail\(uuid\) from public, anon, authenticated, service_role/iu);
  assert.match(grants, /grant execute on function public\.get_amuhon_admin_order_detail\(uuid\) to service_role/iu);
  assert.match(definition(migration, "get_amuhon_admin_order_detail"), /security definer[\s\S]*set search_path = pg_catalog, pg_temp/iu);
});

test("migration is additive, transactional, and does not modify order rows or storage", () => {
  assert.match(migration, /^begin;/iu);
  assert.match(migration.trimEnd(), /commit;$/iu);
  assert.equal((migration.match(/create or replace function public\./giu) ?? []).length, 2);
  assert.doesNotMatch(migration, /\b(alter table|drop table|truncate|delete from public\.|update public\.amuhon_orders|insert into public\.amuhon_orders|storage\.objects|storage\.buckets)\b/iu);
});
