import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import {
  assessAozoraAuthorCohort,
  calculateAozoraAuthorCohortCriteriaSha256,
  isAozoraAuthorCohortWorkEligible,
} from "../lib/aozora-author-cohort.ts";
import { planAozoraAuthorCohortLifecycle } from "../lib/aozora-author-cohort-lifecycle.ts";
import { calculateAozoraRightsWorkFactsSha256 } from "../lib/aozora-rights-policy.ts";
import { getAozoraClassificationRuntime, isCurrentAozoraClassificationRuntime } from "../lib/aozora-classification-runtime.ts";

const ROOT = new URL("../", import.meta.url);
const read = (path) => readFile(new URL(path, ROOT), "utf8");
const policy = { policyId: "AMUHON-AOZORA-COMMERCIAL-USE", policyVersion: "1.0.0", policySha256: "a".repeat(64) };
const catalog = { fetchedAt: "2026-11-28T00:00:00.000Z", sha256: "b".repeat(64) };

function work(id, { personId = "000879", name = "芥川 竜之介", role = "著者", workFlags = ["なし"], personFlags = ["なし"], contributorCount = 1 } = {}) {
  const contributors = [{ name, role, reading: "あくたがわりゅうのすけ", personIds: [personId], copyrightFlags: personFlags, missingCopyrightFlagRows: 0 }];
  if (contributorCount > 1) contributors.push({ name: "別の関係者", role: "翻訳者", reading: "", personIds: ["000002"], copyrightFlags: ["なし"], missingCopyrightFlagRows: 0 });
  return {
    id: String(id), title: `作品${id}`, titleReading: "さくひん", sortReading: "さくひん", author: name,
    cardUrl: `https://www.aozora.gr.jp/cards/000879/card${id}.html`,
    textUrl: `https://www.aozora.gr.jp/cards/000879/files/${id}_ruby_1.zip`,
    xhtmlUrl: `https://www.aozora.gr.jp/cards/000879/files/${id}_1.html`,
    contributors, sourceMetadata: { firstPublication: "", baseText: "底本", basePublisher: "出版社", inputter: "入力者", proofreader: "校正者" },
    workCopyrightFlags: workFlags, missingWorkCopyrightFlagRows: 0,
    catalogPersonCopyrightFlags: personFlags, missingPersonCopyrightFlagRows: 0,
    incompleteContributorRows: 0, sourceMetadataConflicts: [], catalogIssues: [], catalogRowCount: 1,
  };
}

function publishedCohort(personId = "000879") {
  return {
    personId, reviewStatus: "approved", publicationStatus: "published",
    policyId: policy.policyId, policyVersion: policy.policyVersion, policySha256: policy.policySha256,
    criteriaVersion: "1.0.0", criteriaStatus: "active", criteriaSha256: calculateAozoraAuthorCohortCriteriaSha256(),
    approvedBy: "test-admin", approvedAt: "2026-11-28T00:00:00.000Z", approvalBasis: "synthetic fixture only",
    legalReviewStatus: "confirmed", legalReviewedBy: "test-legal", legalReviewedAt: "2026-11-28T00:00:00.000Z",
    legalReviewEvidence: "synthetic fixture only", publishedBy: "test-admin", publishedAt: "2026-11-28T00:00:00.000Z",
    automaticNewWorksApproved: true,
  };
}

test("person-ID candidate assessment is independent of aliases and always unapproved/unpublished", () => {
  const candidate = assessAozoraAuthorCohort("879", [work("100"), work("101", { role: "翻訳者" })], catalog, policy);
  assert.equal(candidate.personId, "000879");
  assert.equal(candidate.reviewStatus, "candidate");
  assert.equal(candidate.publicationStatus, "unpublished");
  assert.equal(candidate.approvedBy, null);
  assert.equal(candidate.approvedAt, null);
  assert.equal(candidate.legalReviewStatus, "unconfirmed");
  assert.equal(candidate.legalReviewedBy, null);
  assert.equal(candidate.publishedAt, null);
  assert.equal(candidate.counts.works, 2);
  assert.equal(candidate.counts.candidate, 1);
  assert.equal(candidate.counts.hold, 1);
  assert.equal(candidate.workAssessmentSha256.length, 64);
  assert.deepEqual(candidate.classificationRuntime, getAozoraClassificationRuntime());
  assert.equal(isCurrentAozoraClassificationRuntime(candidate.classificationRuntime), true);
  assert.equal(candidate.works[0].factsSha256, calculateAozoraRightsWorkFactsSha256(work("100")));
});

test("a 31st author can be assessed by a new official person ID without changing a fixed author list", () => {
  const candidate = assessAozoraAuthorCohort("000501", [work("900", { personId: "000501", name: "新規 作家" })], catalog, policy);
  assert.equal(candidate.personId, "000501");
  assert.equal(candidate.officialName, "新規 作家");
  assert.equal(candidate.counts.candidate, 1);
});

test("numeric person-ID formatting is normalized for internal identity while official facts remain in the snapshot", () => {
  const source = work("901", { personId: "879" });
  const candidate = assessAozoraAuthorCohort("000879", [source], catalog, policy);
  assert.equal(candidate.personId, "000879");
  assert.equal(candidate.counts.works, 1);
  assert.equal(candidate.counts.candidate, 1);
  assert.equal(candidate.works[0].factsSha256, calculateAozoraRightsWorkFactsSha256(source));
});

test("the initial cohort import set contains exactly 30 unique person IDs and is only a data manifest", async () => {
  const seed = JSON.parse(await read("data/aozora-author-cohort-initial-30-ids-v1.json"));
  assert.equal(seed.schema, "amuhon-aozora-author-cohort-initial-person-ids/v1");
  assert.equal(seed.personIds.length, 30);
  assert.equal(new Set(seed.personIds).size, 30);
  assert.ok(seed.personIds.every((id) => /^\d{6}$/.test(id)));
  assert.equal(seed.personIds.includes("000879"), true);
});

test("a repeated person ID is not confused by alias spelling and duplicate work IDs are deduplicated by the catalog review", () => {
  const candidate = assessAozoraAuthorCohort("879", [work("100"), work("100")], catalog, policy);
  assert.equal(candidate.personId, "000879");
  assert.equal(candidate.counts.works, 1);
});

test("official flags and scope exceptions classify conservatively", () => {
  const candidate = assessAozoraAuthorCohort("000879", [
    work("1", { workFlags: ["あり"] }),
    work("2", { personFlags: ["あり"] }),
    work("3", { role: "翻訳者" }),
    work("4", { contributorCount: 2 }),
    work("5", { workFlags: ["不明"] }),
  ], catalog, policy);
  assert.deepEqual(candidate.works.map((item) => item.classification), ["excluded", "excluded", "hold", "hold", "hold"]);
});

test("cohort decision fails closed until policy, approval, publication, exact criteria, and auto-add scope are all valid", () => {
  const input = { work: work("100"), cohort: { ...publishedCohort(), reviewStatus: "candidate", approvedBy: null }, currentPolicy: policy, commonPolicyReady: true, automaticNewWorksApproved: true, classificationRuntime: getAozoraClassificationRuntime() };
  assert.equal(isAozoraAuthorCohortWorkEligible(input), false);
  assert.equal(isAozoraAuthorCohortWorkEligible({ ...input, cohort: publishedCohort(), commonPolicyReady: false }), false);
  assert.equal(isAozoraAuthorCohortWorkEligible({ ...input, cohort: { ...publishedCohort(), publicationStatus: "unpublished" } }), false);
  assert.equal(isAozoraAuthorCohortWorkEligible({ ...input, cohort: { ...publishedCohort(), criteriaSha256: "c".repeat(64) } }), false);
  assert.equal(isAozoraAuthorCohortWorkEligible({ ...input, cohort: { ...publishedCohort(), criteriaStatus: "draft" } }), false);
  assert.equal(isAozoraAuthorCohortWorkEligible({ ...input, cohort: { ...publishedCohort(), automaticNewWorksApproved: false } }), false);
  assert.equal(isAozoraAuthorCohortWorkEligible({ ...input, cohort: publishedCohort(), exception: { personId: "000879", workId: "100", disposition: "stopped", active: true } }), false);
  assert.equal(isAozoraAuthorCohortWorkEligible({ ...input, cohort: publishedCohort(), authorStopped: true }), false);
  assert.equal(isAozoraAuthorCohortWorkEligible({ ...input, cohort: publishedCohort(), currentPolicy: { ...policy, policySha256: "d".repeat(64) } }), false);
  assert.equal(isAozoraAuthorCohortWorkEligible({ ...input, cohort: publishedCohort(), classificationRuntime: { ...getAozoraClassificationRuntime(), urlValidationVersion: "1.0.0" } }), false);
  assert.equal(isAozoraAuthorCohortWorkEligible({ ...input, cohort: publishedCohort(), classificationRuntime: null }), false);
});

test("the current draft cohort criteria block even synthetic approval-shaped data", () => {
  const eligible = { work: work("100"), cohort: publishedCohort(), currentPolicy: policy, commonPolicyReady: true, automaticNewWorksApproved: true };
  assert.equal(isAozoraAuthorCohortWorkEligible(eligible), false, "the checked-in cohort criteria remain draft and cannot authorize sales");
  assert.equal(isAozoraAuthorCohortWorkEligible({ ...eligible, work: work("101", { workFlags: ["あり"] }) }), false);
  assert.equal(isAozoraAuthorCohortWorkEligible({ ...eligible, work: work("102", { personId: "000002" }) }), false);
  assert.equal(isAozoraAuthorCohortWorkEligible({ ...eligible, work: work("103", { role: "翻訳者" }) }), false);
});

test("synthetic 31st author lifecycle separates review approval, publication, suspension, and re-review", () => {
  const candidate = {
    personId: "000501", reviewStatus: "candidate", publicationStatus: "unpublished",
    policyId: policy.policyId, policyVersion: policy.policyVersion, policySha256: policy.policySha256,
    criteriaVersion: "1.0.0", criteriaStatus: "active", criteriaSha256: calculateAozoraAuthorCohortCriteriaSha256(),
    approvedBy: null, approvedAt: null, approvalBasis: null, legalReviewStatus: "unconfirmed",
    legalReviewedBy: null, legalReviewedAt: null, legalReviewEvidence: null,
    publishedBy: null, publishedAt: null, automaticNewWorksApproved: false,
  };
  const shared = {
    cohort: candidate, commonPolicyReady: true, criteriaActive: true, legalReviewerAuthorized: true,
    latestAssessmentCurrent: true, candidateWorkCount: 1, currentEligibleWorkCount: 0,
  };
  const started = planAozoraAuthorCohortLifecycle({ ...shared, action: "start_review" });
  assert.equal(started.ok, true);
  assert.equal(started.nextReviewStatus, "under_review");
  assert.equal(started.nextPublicationStatus, "unpublished");

  const underReview = { ...candidate, reviewStatus: "under_review" };
  const approvalInput = { ...shared, cohort: underReview, action: "approve", approvalBasis: "synthetic fixture", legalReviewEvidence: "synthetic fixture" };
  const approved = planAozoraAuthorCohortLifecycle(approvalInput);
  assert.equal(approved.ok, true);
  assert.equal(approved.nextReviewStatus, "approved");
  assert.equal(approved.nextPublicationStatus, "unpublished", "approval alone must not publish works");
  assert.equal(approved.eligibleWorkCountAfter, 0);
  assert.equal(planAozoraAuthorCohortLifecycle({ ...approvalInput, legalReviewerAuthorized: false }).code, "legal_reviewer_not_authorized");
  assert.equal(planAozoraAuthorCohortLifecycle({ ...approvalInput, commonPolicyReady: false }).code, "common_policy_not_approved");
  assert.equal(planAozoraAuthorCohortLifecycle({ ...approvalInput, latestAssessmentCurrent: false }).code, "assessment_stale_or_missing");

  const approvedState = { ...underReview, reviewStatus: "approved" };
  const published = planAozoraAuthorCohortLifecycle({ ...shared, cohort: approvedState, action: "publish", candidateWorkCount: 1 });
  assert.equal(published.ok, true);
  assert.equal(published.nextPublicationStatus, "published");
  assert.equal(published.eligibleWorkCountAfter, 1);
  assert.equal(planAozoraAuthorCohortLifecycle({
    ...shared, cohort: approvedState, action: "publish", automaticNewWorksApproved: true,
  }).code, "automatic_scope_not_approved", "the checked-in criteria do not allow automatic inclusion of future works");
  assert.equal(planAozoraAuthorCohortLifecycle({
    ...shared, cohort: approvedState, action: "publish", automaticNewWorksApproved: true, automaticNewWorksAllowed: true,
  }).ok, true);

  const suspended = planAozoraAuthorCohortLifecycle({
    ...shared, cohort: { ...approvedState, publicationStatus: "published" }, action: "suspend", reason: "synthetic suspension",
  });
  assert.equal(suspended.nextReviewStatus, "suspended");
  assert.equal(suspended.nextPublicationStatus, "suspended");
  assert.equal(suspended.eligibleWorkCountAfter, 0);
  const resumed = planAozoraAuthorCohortLifecycle({
    ...shared, cohort: { ...approvedState, reviewStatus: "suspended", publicationStatus: "suspended", automaticNewWorksApproved: true },
    action: "resume", reason: "synthetic reassessment",
  });
  assert.equal(resumed.nextReviewStatus, "under_review");
  assert.equal(resumed.nextPublicationStatus, "unpublished");
  assert.equal(resumed.nextAutomaticNewWorksApproved, false);
});

test("migration keeps candidate-only records separate, protected, auditable, and unable to replace the existing scope gate", async () => {
  const sql = await read("supabase/migrations/20261128000300_aozora_author_cohorts.sql");
  assert.match(sql, /review_status text not null default 'candidate'/i);
  assert.match(sql, /publication_status text not null default 'unpublished'/i);
  assert.match(sql, /automatic_new_works_approved boolean not null default false/i);
  assert.match(sql, /constraint amuhon_author_cohort_candidate_has_no_approval check/i);
  assert.match(sql, /person_id text not null unique/i);
  assert.match(sql, /exception when unique_violation[\s\S]*raise exception using errcode = '23505'/i);
  assert.ok(sql.trimStart().startsWith("begin;"));
  assert.ok(sql.trimEnd().endsWith("commit;"));
  assert.match(sql, /register_amuhon_aozora_author_cohort_candidates_v1/);
  assert.match(sql, /classification_runtime jsonb not null/i);
  assert.match(sql, /item -> 'classificationRuntime'/);
  assert.match(sql, /'classificationRuntime', run\.classification_runtime/);
  assert.match(sql, /get_amuhon_admin_aozora_author_cohorts_v1/);
  assert.match(sql, /grant execute on function public\.register_amuhon_aozora_author_cohort_candidates_v1\(uuid, jsonb\) to service_role/i);
  assert.match(sql, /alter table public\.amuhon_aozora_author_cohorts enable row level security/i);
  assert.match(sql, /revoke all on public\.amuhon_aozora_author_cohorts from public, anon, authenticated, service_role/i);
  assert.match(sql, /amuhon_author_cohort_events_immutable/);
  assert.match(sql, /amuhon_author_cohort_assessments_immutable/);
  assert.doesNotMatch(sql, /create or replace function public\._amuhon_book_works_rights_approved_v1/i);
  assert.doesNotMatch(sql, /status\s*=\s*'A'/i);
});

test("admin cohort route authenticates before actions and takes approval actor only from the session", async () => {
  const [route, page, client] = await Promise.all([
    read("app/api/admin/author-cohorts/route.ts"),
    read("app/admin/author-cohorts/page.tsx"),
    read("app/admin/author-cohorts/cohorts-client.tsx"),
  ]);
  assert.ok(route.indexOf("await requireAdmin()") < route.indexOf("await resolveAozoraRightsCatalog"));
  assert.ok(route.indexOf("await requireAdmin()") < route.indexOf("await callOrderRpc"));
  assert.match(route, /validAdminMutationOrigin\(request\)/);
  assert.match(route, /MAX_COHORTS_PER_IMPORT = 30/);
  assert.match(route, /new Set\(personIds\)\.size !== personIds\.length/);
  assert.match(route, /rawIds\.every/);
  assert.match(route, /register_amuhon_aozora_author_cohort_candidates_v1/);
  assert.match(route, /isCurrentAozoraClassificationRuntime/);
  assert.match(route, /latestSourceCriteriaSha256 === calculateAozoraAuthorCohortCriteriaSha256/);
  assert.match(route, /isConfiguredLegalReviewer\(auth\.userId\)/);
  assert.match(route, /automaticNewWorksAllowed: criteriaDefinition\.machineRules\.automaticNewWorks === true/);
  assert.match(route, /p_actor_user_id: auth\.userId/);
  assert.match(route, /set_amuhon_admin_aozora_author_cohort_lifecycle_v1/);
  assert.doesNotMatch(route, /input\.approvedBy|input\.legalReviewedBy|input\.publishedBy/);
  assert.match(page, /requireAdmin\(\)/);
  assert.match(page, /審査承認と販売公開は別操作/);
  assert.match(page, /sourceCriteriaSha256 === calculateAozoraAuthorCohortCriteriaSha256/);
  assert.doesNotMatch(page, /承認と公開の操作はまだ提供していません/);
  assert.match(client, /公式情報を調査して候補登録/);
  assert.match(client, /販売状態は変更されていません/);
  assert.match(client, /審査承認/);
  assert.match(client, /販売公開/);
  assert.match(client, /販売停止・再審査/);
  assert.match(client, /適用条件・根拠・権利表示条件を見る/);
  assert.match(client, /審査対象: \$\{cohort\.officialName\}/);
  assert.match(client, /公開前 0件 → 公開後の候補見込み/);
  assert.match(client, /initialAutomaticNewWorksAllowed && window\.confirm/);
  assert.match(client, /保存済みの最新審査: 候補/);
  assert.match(client, /これは販売許可件数ではありません/);
});

test("lifecycle migration blocks the draft policy, checks current cohort assessment, and uses one lock order for exceptions", async () => {
  const sql = await read("supabase/migrations/20261129000100_aozora_author_cohort_lifecycle.sql");
  const claimSql = await read("supabase/migrations/20261121000100_aozora_official_rights_status.sql");
  const completionSql = await read("supabase/migrations/20261128000200_pdf_render_rights_finalize_recheck.sql");
  const policyDefinition = JSON.parse(await read("data/aozora-rights-policy-v1.json"));
  const criteriaDefinition = JSON.parse(await read("data/aozora-author-cohort-criteria-v1.json"));
  assert.equal(policyDefinition.status, "draft");
  assert.equal(policyDefinition.legalReviewStatus, "unconfirmed");
  assert.equal(criteriaDefinition.status, "draft");

  const lifecycle = sql.slice(sql.indexOf("create or replace function public.set_amuhon_admin_aozora_author_cohort_lifecycle_v1"));
  const approvedScope = sql.slice(sql.indexOf("create or replace function public._amuhon_aozora_work_in_approved_scope_v1"), sql.indexOf("create or replace function public.record_amuhon_aozora_author_cohort_work_facts_v1"));
  assert.ok(approvedScope.indexOf("pg_advisory_xact_lock") < approvedScope.indexOf("_amuhon_work_rights_manual_stop_active_v1"));
  assert.ok(approvedScope.indexOf("_amuhon_work_rights_manual_stop_active_v1") < approvedScope.indexOf("select member.disposition"));
  assert.match(approvedScope, /exception\.work_id = p_work_id and exception\.active/);
  assert.match(approvedScope, /cohort\.review_status = 'suspended' or cohort\.publication_status = 'suspended'/);
  assert.match(approvedScope, /for share of cohort/);
  const exceptionAddLock = lifecycle.indexOf("pg_advisory_xact_lock(pg_catalog.hashtextextended(p_work_id, 0))");
  const cohortRowLock = lifecycle.indexOf("for update", exceptionAddLock);
  assert.ok(exceptionAddLock >= 0 && cohortRowLock > exceptionAddLock, "work lock precedes cohort row lock");
  const revokeBranch = lifecycle.slice(lifecycle.indexOf("elsif p_action = 'revoke_exception'"));
  assert.ok(revokeBranch.indexOf("select exception.work_id") < revokeBranch.indexOf("for update"));
  assert.ok(revokeBranch.indexOf("pg_advisory_xact_lock") < revokeBranch.indexOf("for update"));
  assert.match(sql, /latest_run\.source_criteria_sha256 = cohort\.criteria_sha256/);
  assert.match(sql, /p_criteria_sha256 is distinct from \([\s\S]*?run\.source_criteria_sha256/);
  assert.match(sql, /'sourceCriteriaSha256', run\.source_criteria_sha256/);
  assert.match(sql, /'latestSourceCriteriaSha256',run\.source_criteria_sha256/);
  assert.match(sql, /latest_work\.disposition = 'candidate' and latest_work\.facts_sha256 = p_facts_sha256/);
  assert.match(sql, /'eligibleCandidateCount',case when cohort\.review_status = 'approved'/);
  assert.match(sql, /where exception\.cohort_id = cohort\.cohort_id and exception\.work_id = work\.work_id and exception\.active/);
  assert.match(sql, /not public\._amuhon_work_rights_manual_stop_active_v1\(work\.work_id\)/);
  assert.match(sql, /not exists \(select 1 from public\.amuhon_aozora_author_cohort_work_assessments as seen_work[\s\S]*?seen_work\.assessment_id = cohort\.approved_assessment_id/);
  assert.match(sql, /delete from public\.amuhon_aozora_author_cohort_work_rights_cache[\s\S]*?where work_id = item ->> 'id'/);
  assert.match(sql, /order by value ->> 'id' loop/);
  assert.match(sql, /grant execute on function public\.set_amuhon_admin_aozora_author_cohort_lifecycle_v1[\s\S]*?to service_role/i);
  assert.match(sql, /alter table public\.amuhon_aozora_author_cohort_work_rights_cache enable row level security/i);
  assert.match(sql, /revoke all on public\.amuhon_aozora_author_cohort_work_rights_cache from public, anon, authenticated, service_role/i);
  assert.match(claimSql, /claim_amuhon_order_pdf_render_job[\s\S]*?_amuhon_book_works_rights_approved_v1\(target_order\.book_snapshot -> 'works', true\)/);
  assert.match(completionSql, /complete_amuhon_order_pdf_render_job[\s\S]*?_amuhon_book_works_rights_approved_v1\(target_order\.book_snapshot -> 'works', true\)/);
});
