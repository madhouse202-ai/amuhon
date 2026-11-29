import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import {
  describeAozoraAuthorAssessmentReason,
  displayAuthorCohortAuditValue,
  formatAuthorCohortAuditTimestamp,
  getAozoraAuthorAssessmentDispositionLabel,
  getAozoraAuthorCohortReadinessNotes,
  getAozoraAuthorLegalReviewStatusLabel,
  getAozoraAuthorPublicationStatusLabel,
  getAozoraAuthorReviewStatusLabel,
} from "../lib/author-cohort-admin-presentation.ts";

const ROOT = new URL("../", import.meta.url);
const read = (path) => readFile(new URL(path, ROOT), "utf8");

test("known rights assessment reasons render as Japanese explanations with next steps", () => {
  const knownCodes = [
    "official_flags_none_single_author_scope",
    "work_copyright_flag_present",
    "person_copyright_flag_present",
    "work_copyright_flag_unknown_missing_or_conflicting",
    "person_copyright_flag_unknown_missing_or_conflicting",
    "catalog_identity_incomplete_or_conflicting",
    "initial_single_author_scope_not_met",
    "source_metadata_conflict",
    "official_source_url_invalid",
    "target_person_not_cataloged_as_author",
    "not_a_single_exclusive_author_record",
  ];
  for (const code of knownCodes) {
    const item = describeAozoraAuthorAssessmentReason(code);
    assert.notEqual(item.label, "未分類の確認事項", code);
    assert.ok(item.nextStep.length > 0, code);
    assert.equal(item.originalCode, null, code);
  }

  const present = describeAozoraAuthorAssessmentReason("person_copyright_flag_present");
  assert.equal(present.label, "関係者の著作権フラグが「あり」です");
  assert.match(present.nextStep, /許諾状況/);
  assert.equal(present.originalCode, null);

  const held = describeAozoraAuthorAssessmentReason("official_source_url_invalid");
  assert.equal(held.label, "公式図書カード・本文配布先・XHTMLのURLを確認できません");
  assert.match(held.nextStep, /作品ID/);
});

test("unknown assessment reason remains identifiable without presenting the code as its explanation", () => {
  const reason = describeAozoraAuthorAssessmentReason("future_classifier_reason_01");
  assert.equal(reason.label, "未分類の確認事項");
  assert.match(reason.nextStep, /内容を確認/);
  assert.equal(reason.originalCode, "future_classifier_reason_01");
});

test("missing approval and review metadata is explicitly labeled unconfirmed", () => {
  assert.equal(displayAuthorCohortAuditValue(null), "未確認");
  assert.equal(displayAuthorCohortAuditValue("  "), "未確認");
  assert.equal(formatAuthorCohortAuditTimestamp(null), "未確認");
  assert.equal(formatAuthorCohortAuditTimestamp("not-a-date"), "未確認");
  assert.equal(getAozoraAuthorLegalReviewStatusLabel("unconfirmed"), "未確認");
  assert.equal(getAozoraAuthorLegalReviewStatusLabel(null), "未確認");
  assert.equal(getAozoraAuthorReviewStatusLabel("candidate"), "候補・未審査");
  assert.equal(getAozoraAuthorPublicationStatusLabel("unpublished"), "販売未公開");
  assert.equal(getAozoraAuthorAssessmentDispositionLabel("hold"), "保留");
});

test("readiness details explain the current blockers without authorizing a draft policy", () => {
  const notes = getAozoraAuthorCohortReadinessNotes({
    reviewStatus: "candidate",
    publicationStatus: "unpublished",
    commonPolicyReady: false,
    hasAssessment: true,
    classificationCurrent: false,
  });
  assert.ok(notes.some((note) => /共通権利基準/.test(note)));
  assert.ok(notes.some((note) => /分類ルール/.test(note)));
  assert.ok(notes.some((note) => /候補状態/.test(note)));
});

test("admin page renders legal evidence and audit actors only behind the admin route boundary", async () => {
  const [client, page, route] = await Promise.all([
    read("app/admin/author-cohorts/cohorts-client.tsx"),
    read("app/admin/author-cohorts/page.tsx"),
    read("app/api/admin/author-cohorts/route.ts"),
  ]);
  for (const field of ["legalReviewEvidence", "legalReviewedBy", "legalReviewedAt", "approvedBy", "approvedAt", "publishedBy", "publishedAt", "criteriaVersion", "suspensionReason"]) {
    assert.match(client, new RegExp(`audit\\.cohort\\.${field}`), `${field} must be shown in the management view`);
  }
  assert.match(client, /法務確認の根拠/);
  assert.match(client, /未確認/);
  assert.ok(page.indexOf("await requireAdmin()") >= 0);
  assert.ok(route.indexOf("await requireAdmin()") < route.indexOf("get_amuhon_admin_aozora_author_cohort_audit_v1"));
  assert.match(route, /legalReviewEvidence/);
});
