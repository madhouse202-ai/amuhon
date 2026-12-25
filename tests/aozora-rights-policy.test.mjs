import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { filterAozoraWorksByApprovedScope } from "../lib/aozora-rights-scope.ts";
import { GET as worksGet } from "../app/api/works/route.ts";
import {
  CURRENT_AOZORA_RIGHTS_POLICY,
  calculateAozoraRightsPolicySha256,
  calculateAozoraRightsWorkFactsSha256,
  isAozoraRightsPolicyReady,
  isCurrentAozoraRightsPolicyReady,
  parseAozoraSellableWorkFacts,
} from "../lib/aozora-rights-policy.ts";

const ROOT = new URL("../", import.meta.url);

function work(id = "799", overrides = {}) {
  return {
    id, title: "夢十夜", titleReading: "ゆめじゅうや", sortReading: "ゆめじゅうや", author: "夏目 漱石",
    cardUrl: "https://www.aozora.gr.jp/cards/000148/card799.html",
    textUrl: "https://www.aozora.gr.jp/cards/000148/files/799_ruby_14972.zip",
    xhtmlUrl: "https://www.aozora.gr.jp/cards/000148/files/799_14972.html",
    contributors: [{ name: "夏目 漱石", role: "著者", reading: "なつめ そうせき", personIds: ["000148"], copyrightFlags: ["なし"], missingCopyrightFlagRows: 0 }],
    sourceMetadata: { firstPublication: "初出", baseText: "底本", basePublisher: "出版社", inputter: "入力者", proofreader: "校正者" },
    workCopyrightFlags: ["なし"], missingWorkCopyrightFlagRows: 0, catalogPersonCopyrightFlags: ["なし"],
    missingPersonCopyrightFlagRows: 0, incompleteContributorRows: 0, sourceMetadataConflicts: [], catalogIssues: [], catalogRowCount: 1,
    ...overrides,
  };
}

test("the checked-in policy remains draft/unconfirmed for formal review", () => {
  assert.equal(CURRENT_AOZORA_RIGHTS_POLICY.status, "draft");
  assert.equal(CURRENT_AOZORA_RIGHTS_POLICY.legalReviewStatus, "unconfirmed");
  assert.equal(isCurrentAozoraRightsPolicyReady(), false);
});

test("policy readiness requires complete common criteria and timestamped operator/legal records", () => {
  const original = structuredClone(CURRENT_AOZORA_RIGHTS_POLICY);
  try {
    Object.assign(CURRENT_AOZORA_RIGHTS_POLICY, {
      status: "active", legalReviewStatus: "confirmed", approvedBy: "合成テスト運営者",
      approvedAt: "2026-11-20T12:00:00+09:00", legalReviewedBy: "合成テスト確認者",
      legalReviewedAt: "2026-11-20T11:00:00+09:00", legalReviewEvidence: "合成データ上の確認記録",
    });
    assert.equal(isCurrentAozoraRightsPolicyReady(), true);
    const criteria = CURRENT_AOZORA_RIGHTS_POLICY.humanReviewRequirements;
    CURRENT_AOZORA_RIGHTS_POLICY.humanReviewRequirements = [];
    assert.equal(isCurrentAozoraRightsPolicyReady(), false);
    CURRENT_AOZORA_RIGHTS_POLICY.humanReviewRequirements = criteria;
    CURRENT_AOZORA_RIGHTS_POLICY.approvedAt = "not-a-time";
    assert.equal(isCurrentAozoraRightsPolicyReady(), false);
  } finally {
    Object.assign(CURRENT_AOZORA_RIGHTS_POLICY, original);
  }
});

test("a draft policy becomes ready only with both actual review records", () => {
  const draft = structuredClone(CURRENT_AOZORA_RIGHTS_POLICY);
  const reviewed = {
    ...draft,
    status: "active",
    legalReviewStatus: "confirmed",
    approvedBy: "synthetic-admin-id",
    approvedAt: "2026-11-20T12:00:00+09:00",
    legalReviewedBy: "synthetic-reviewer",
    legalReviewedAt: "2026-11-20T11:00:00+09:00",
    legalReviewEvidence: "synthetic evidence reference",
  };
  assert.equal(isAozoraRightsPolicyReady(reviewed), true);
  assert.equal(isAozoraRightsPolicyReady(draft), false);
  assert.equal(isAozoraRightsPolicyReady({ ...reviewed, legalReviewEvidence: " " }), false);
  assert.equal(isAozoraRightsPolicyReady({ ...reviewed, version: "2.0" }), false);
});

test("sellable scope parser rejects malformed, duplicate, and unbounded entries", () => {
  assert.deepEqual(parseAozoraSellableWorkFacts([{ workId: "799", factsSha256: "a".repeat(64) }]), [
    { workId: "799", factsSha256: "a".repeat(64) },
  ]);
  assert.equal(parseAozoraSellableWorkFacts([{ workId: "799", factsSha256: "bad" }]), null);
  assert.equal(parseAozoraSellableWorkFacts([
    { workId: "799", factsSha256: "a".repeat(64) }, { workId: "799", factsSha256: "b".repeat(64) },
  ]), null);
});

test("catalog display requires an exact digest from the effective-A scope even for manual decisions", () => {
  const eligible = work();
  const protectedWork = work("800", { workCopyrightFlags: ["あり"] });
  const scope = [
    { workId: eligible.id, factsSha256: calculateAozoraRightsWorkFactsSha256(eligible) },
    { workId: protectedWork.id, factsSha256: calculateAozoraRightsWorkFactsSha256(protectedWork) },
    { workId: "801", factsSha256: "c".repeat(64) },
  ];
  assert.deepEqual(filterAozoraWorksByApprovedScope([eligible, protectedWork, work("801")], scope), [eligible]);
  for (const overrides of [
    { workCopyrightFlags: [] }, { catalogPersonCopyrightFlags: ["不明"] },
    { workCopyrightFlags: ["あり", "なし"] }, { sourceMetadataConflicts: ["baseText"] },
    { contributors: [...eligible.contributors, { ...eligible.contributors[0], role: "翻訳者", copyrightFlags: ["あり"] }] },
  ]) {
    const denied = work("802", overrides);
    assert.deepEqual(filterAozoraWorksByApprovedScope([denied], [
      { workId: denied.id, factsSha256: calculateAozoraRightsWorkFactsSha256(denied) },
    ]), []);
  }
  assert.deepEqual(filterAozoraWorksByApprovedScope([protectedWork], scope.slice(0, 1)), []);
  const changed = work("799", { sourceMetadata: { ...eligible.sourceMetadata, baseText: "差し替わった底本" } });
  assert.notEqual(calculateAozoraRightsWorkFactsSha256(changed), scope[0].factsSha256);
  assert.deepEqual(filterAozoraWorksByApprovedScope([changed], scope), []);
});

test("the full-work migration stores the revised common policy as draft and separates approval from publication", async () => {
  const migration = await readFile(new URL("supabase/migrations/20261212000100_aozora_full_rights_ledger.sql", ROOT), "utf8");
  const match = migration.match(/\$policy\$([\s\S]*?)\$policy\$::jsonb/);
  assert.ok(match, "seeded policy JSON must be inspectable");
  const seededPolicy = JSON.parse(match[1]);
  assert.deepEqual(seededPolicy, CURRENT_AOZORA_RIGHTS_POLICY);
  assert.match(migration, new RegExp(calculateAozoraRightsPolicySha256()));
  assert.match(migration, /'draft', 'unconfirmed'/);
  assert.match(migration, /policy_version = '2\.0\.0'/);
  assert.match(migration, /state text not null check \(state in \('loading', 'ready', 'current', 'superseded'\)\)/);
  assert.match(migration, /automatic_classification text not null check \(automatic_classification in \('A', 'B', 'C'\)\)/);
  assert.match(migration, /'canUse', active_policy and approval_status = '承認済み' and publication_status = '公開中'/);
  assert.match(migration, /effective_technical = '製本可能' and effective_edition_sha is not null/);
  assert.match(migration, /_amuhon_work_rights_manual_stop_active_v1\(target.work_id\)/);
  assert.match(migration, /RIGHTS_COMMON_POLICY_NOT_ACTIVE/);
  assert.match(migration, /RIGHTS_A_REQUIRES_PERMISSION_EVIDENCE/);
  assert.match(migration, /grant execute on function public\.get_amuhon_public_aozora_rights_work_ids_v1\(\) to service_role/i);
  for (const table of [
    "amuhon_aozora_rights_catalog_imports", "amuhon_aozora_rights_catalog_works",
    "amuhon_aozora_rights_catalog_parties", "amuhon_aozora_rights_manual_decision_events",
    "amuhon_aozora_rights_approval_events", "amuhon_aozora_rights_publication_events",
  ]) {
    assert.match(migration, new RegExp("alter table public\\." + table + " enable row level security", "i"));
  }
  assert.match(migration, /create or replace function public\._amuhon_aozora_rights_state_v1/i);
  assert.match(migration, /create or replace function public\._amuhon_book_works_rights_approved_v1/i);
  assert.match(migration, /amuhon_aozora_rights_manual_decision_events/i);
  assert.match(migration, /grant execute on function public\.check_amuhon_works_commercial_rights_v1\(jsonb\) to service_role/i);
  assert.match(migration, /create or replace function public\.get_amuhon_public_aozora_rights_work_ids_v1\(\)/i);
  assert.match(migration, /set search_path = pg_catalog, pg_temp/i);
  assert.doesNotMatch(migration, /set search_path = pg_catalog, public, pg_temp/i);
  assert.match(migration, /revoke all on public\.amuhon_aozora_rights_catalog_imports,[\s\S]*?public\.amuhon_aozora_rights_catalog_works[\s\S]*?from public, anon, authenticated, service_role/i);
  assert.match(migration, /notify pgrst, 'reload schema'/);
});

test("policy activation migration records only verified common review and keeps per-work states separate", async () => {
  const migration = await readFile(new URL("supabase/migrations/20261212000200_aozora_rights_policy_activation.sql", ROOT), "utf8");
  assert.match(migration, /create table if not exists public\.amuhon_aozora_rights_policy_events/i);
  assert.match(migration, /enable row level security/i);
  assert.match(migration, /append_only[\s\S]*?before update or delete/i);
  assert.match(migration, /create or replace function public\.activate_amuhon_aozora_rights_policy_v1/i);
  assert.match(migration, /p_policy_definition ->> 'approvedBy' is distinct from p_actor/i);
  assert.match(migration, /legalReviewStatus' is distinct from 'confirmed'/i);
  assert.match(migration, /legal_review_evidence/);
  assert.match(migration, /grant execute on function public\.activate_amuhon_aozora_rights_policy_v1\(text, text, jsonb, text\) to service_role/i);
  assert.match(migration, /create or replace function public\.get_admin_amuhon_aozora_rights_policy_v1/i);
  assert.match(migration, /grant execute on function public\.get_admin_amuhon_aozora_rights_policy_v1\(\) to service_role/i);
  assert.match(migration, /active_policy and effective_class = 'A' and not \(found and[\s\S]*?action in \('suspend', 'revoke'\)/i);
  assert.match(migration, /RIGHTS_POLICY_VERSION_BUMP_REQUIRED/);
  assert.match(migration, /RIGHTS_POLICY_VERSION_MUST_INCREASE/);
  assert.match(migration, /notify pgrst, 'reload schema'/);
});

test("policy lifecycle exposes a count preflight, append-only activation history, and reversible suspension", async () => {
  const migration = await readFile(new URL("supabase/migrations/20261212000300_aozora_rights_policy_lifecycle_and_counts.sql", ROOT), "utf8");
  assert.match(migration, /'automaticClassCounts'[\s\S]*?count\(\*\) filter \(where automatic_classification = 'A'\)[\s\S]*?automatic_classification = 'B'[\s\S]*?automatic_classification = 'C'/i);
  assert.match(migration, /'aApprovalTargetCount', count\(\*\) filter \(where auto_approval_eligible\)/i);
  assert.match(migration, /p_expected_work_count integer/i);
  assert.match(migration, /if target_count <> p_expected_work_count then raise exception 'RIGHTS_POLICY_PREVIEW_COUNT_CHANGED'/i);
  assert.match(migration, /action in \('activated', 'deactivated'\)/i);
  assert.match(migration, /amuhon_aozora_rights_policy_events_reason_check/i);
  assert.match(migration, /function public\.deactivate_amuhon_aozora_rights_policy_v1/i);
  assert.match(migration, /function public\.reactivate_amuhon_aozora_rights_policy_v1/i);
  assert.match(migration, /function public\._suspend_prior_amuhon_aozora_policy_v1/i);
  assert.match(migration, /policy_status = 'suspended'[\s\S]*?jsonb_set\(policy_definition, '\{status\}', '"suspended"'::jsonb/i);
  assert.match(migration, /RIGHTS_POLICY_ANOTHER_VERSION_ACTIVE/i);
  assert.match(migration, /perform public\._suspend_prior_amuhon_aozora_policy_v1\([\s\S]*?p_policy_version, p_actor/i);
  assert.match(migration, /order by \(registry\.policy_status = 'active' and registry\.legal_review_status = 'confirmed'\) desc/i);
  assert.match(migration, /where event\.policy_id = registry\.policy_id/i);
  assert.match(migration, /'policyVersions'/i);
  assert.match(migration, /'activePolicyVersion', active_policy\.policy_version/i);
  assert.match(migration, /latest_policy_action = 'activated'/i);
  assert.match(migration, /effective_technical = '製本可能'/i);
  assert.match(migration, /publication_status = '公開中'/i);
  assert.match(migration, /grant execute on function public\.get_admin_amuhon_aozora_rights_summary_v1\(\) to service_role/i);
  assert.match(migration, /grant execute on function public\.deactivate_amuhon_aozora_rights_policy_v1\(text, text, text\) to service_role/i);
  assert.match(migration, /grant execute on function public\.reactivate_amuhon_aozora_rights_policy_v1\(text, text\) to service_role/i);
});

test("admin policy API requires authenticated admin origin and does not accept a client-supplied policy definition", async () => {
  const route = await readFile(new URL("app/api/admin/rights-ledger/policy/route.ts", ROOT), "utf8");
  assert.match(route, /requireAdmin\(\)/);
  assert.match(route, /validAdminMutationOrigin\(request\)/);
  assert.match(route, /confirmActualReview !== true/);
  assert.match(route, /CURRENT_AOZORA_RIGHTS_POLICY\.status !== "draft"/);
  assert.match(route, /p_policy_definition: policyDefinition/);
  assert.match(route, /p_actor: auth\.userId/);
  assert.match(route, /confirmTargetCount !== true/);
  assert.match(route, /input\.action === "deactivate"/);
  assert.match(route, /input\.action === "reactivate"/);
  assert.match(route, /activePolicyVersion: policy\.activePolicyVersion/);
  assert.match(route, /get_admin_amuhon_aozora_rights_summary_v1/);
  assert.doesNotMatch(route, /input\.policyDefinition/);
});

test("rights-ledger admin page renders the summary preflight and full policy history without activating it", async () => {
  const page = await readFile(new URL("app/admin/rights-ledger/page.tsx", ROOT), "utf8");
  const client = await readFile(new URL("app/admin/rights-ledger/rights-ledger-client.tsx", ROOT), "utf8");
  assert.match(page, /get_admin_amuhon_aozora_rights_summary_v1/);
  assert.match(page, /effectiveActive === true/);
  assert.match(client, /自動判定 A \/ B \/ C/);
  assert.match(client, /有効化時のA承認対象/);
  assert.match(client, /基準版の履歴/);
  assert.match(client, /有効化・無効化履歴/);
  assert.match(client, /policyVersion: policy\.activePolicyVersion/);
  assert.match(client, /共通基準を正式に有効化/);
});

test("rights-ledger Excel export pins every page to one catalog import and rejects duplicate work rows", async () => {
  const route = await readFile(new URL("app/api/admin/rights-ledger/export/route.ts", ROOT), "utf8");
  assert.match(route, /const snapshotImportId = first\.data\?\.importId/);
  assert.match(route, /typeof snapshotImportId !== "string"/);
  assert.match(route, /result\.data\?\.importId !== snapshotImportId/);
  assert.match(route, /const workIds = new Set\(items\.map\(\(item\) => asString\(item\.workId\)\)\)/);
  assert.match(route, /workIds\.size !== total \|\| workIds\.has\(""\)/);
  assert.match(route, /automaticClass === "A"/);
  assert.match(route, /automaticClass === "B"/);
  assert.match(route, /automaticClass === "C"/);
});

test("work catalog API reads only current effective-A ledger facts", async () => {
  const route = await readFile(new URL("app/api/works/route.ts", ROOT), "utf8");
  assert.match(route, /get_amuhon_public_aozora_rights_work_ids_v1/);
  assert.match(route, /filterAozoraWorksByApprovedScope\(catalog\.works, scope\)/);
  assert.doesNotMatch(route, /get_amuhon_aozora_author_cohort_sellable_work_facts_v1/);
  assert.match(route, /contributors: work\.contributors\.map\(\(\{ name, role, reading \}\)/);
  assert.doesNotMatch(route, /workCopyrightFlags:\s*work\./);
});

test("missing server configuration fails the public browse, search, and index endpoints closed", async () => {
  const originalFetch = globalThis.fetch;
  let fetchCalls = 0;
  globalThis.fetch = async () => { fetchCalls += 1; throw new Error("catalog or Supabase access is not expected"); };
  try {
    for (const query of ["browse=discover", "browse=authors", "browse=works", "browse=author&personId=000879", "q=漱石"]) {
      const response = await worksGet(new Request(`https://app.test/api/works?${query}`));
      assert.equal(response.status, 503, query);
      assert.equal("works" in await response.json(), false, query);
    }
    assert.equal(fetchCalls, 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

