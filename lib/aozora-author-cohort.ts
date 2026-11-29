import { createHash } from "node:crypto";
import criteriaDefinition from "../data/aozora-author-cohort-criteria-v1.json" with { type: "json" };
import aliasesDefinition from "../data/aozora-author-search-aliases-v1.json" with { type: "json" };
import { calculateAozoraRightsWorkFactsSha256 } from "./aozora-rights-policy.ts";
import { classifyAozoraCommercialRights } from "./aozora-commercial-rights.ts";
import { normalizeAozoraPersonId } from "./aozora-author-search.ts";
import { reviewAozoraAuthors } from "./aozora-author-rights-review.ts";
import { getAozoraClassificationRuntime, isCurrentAozoraClassificationRuntime, type AozoraClassificationRuntime } from "./aozora-classification-runtime.ts";
import type { AozoraRightsCatalogWork } from "./aozora-edition.ts";
import type { AozoraRightsPolicyBinding } from "./aozora-rights-policy.ts";

export type CohortReviewStatus = "candidate" | "under_review" | "approved" | "suspended" | "rejected";
export type CohortPublicationStatus = "unpublished" | "published" | "suspended";
export type CohortWorkDisposition = "candidate" | "hold" | "excluded";

export type AozoraAuthorCohortAssessment = {
  schema: "amuhon-aozora-author-cohort-assessment/v1";
  personId: string;
  officialName: string;
  aliases: string[];
  readings: string[];
  reviewStatus: "candidate";
  publicationStatus: "unpublished";
  approvedBy: null;
  approvedAt: null;
  legalReviewStatus: "unconfirmed";
  legalReviewedBy: null;
  legalReviewedAt: null;
  publishedBy: null;
  publishedAt: null;
  policy: AozoraRightsPolicyBinding;
  criteria: { version: string; sha256: string; definition: typeof criteriaDefinition };
  classificationRuntime: AozoraClassificationRuntime;
  catalog: { fetchedAt: string; sha256: string };
  counts: { works: number; candidate: number; hold: number; excluded: number };
  workAssessmentSha256: string;
  works: Array<{
    workId: string;
    classification: CohortWorkDisposition;
    reasonCodes: string[];
    factsSha256: string;
  }>;
};

export type AozoraAuthorCohortState = {
  personId: string;
  reviewStatus: CohortReviewStatus;
  publicationStatus: CohortPublicationStatus;
  policyId: string;
  policyVersion: string;
  policySha256: string;
  criteriaVersion: string;
  criteriaStatus: string;
  criteriaSha256: string;
  approvedBy: string | null;
  approvedAt: string | null;
  approvalBasis: string | null;
  legalReviewStatus: "unconfirmed" | "confirmed";
  legalReviewedBy: string | null;
  legalReviewedAt: string | null;
  legalReviewEvidence: string | null;
  publishedBy: string | null;
  publishedAt: string | null;
  automaticNewWorksApproved: boolean;
};

export type CohortWorkException = { personId: string; workId: string; disposition: "hold" | "excluded" | "stopped"; active: boolean };

const AUTHOR_ROLES = new Set(["著者", "作者", "原著者"]);

function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b));
    return `{${entries.map(([key, child]) => `${JSON.stringify(key)}:${stableJson(child)}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

export function calculateAozoraAuthorCohortCriteriaSha256(value: unknown = criteriaDefinition): string {
  return createHash("sha256").update(stableJson(value)).digest("hex");
}

export function calculateAozoraAuthorCohortWorkAssessmentSha256(
  works: AozoraAuthorCohortAssessment["works"],
  classificationRuntime: AozoraClassificationRuntime = getAozoraClassificationRuntime(),
): string {
  return createHash("sha256").update(stableJson({ classificationRuntime, works })).digest("hex");
}

/** Produces a candidate-only review snapshot from the official server-side catalog. */
export function assessAozoraAuthorCohort(
  rawPersonId: string,
  catalogWorks: AozoraRightsCatalogWork[],
  catalog: { fetchedAt: string; sha256: string },
  policy: AozoraRightsPolicyBinding,
): AozoraAuthorCohortAssessment {
  const personId = normalizeAozoraPersonId(rawPersonId);
  if (!personId || !Array.isArray(catalogWorks) || !/^[a-f0-9]{64}$/.test(catalog.sha256) || !Number.isFinite(Date.parse(catalog.fetchedAt))) {
    throw new Error("author_cohort_input_invalid");
  }
  if (!/^[A-Z0-9][A-Z0-9_-]{2,99}$/.test(policy.policyId) || !/^\d+\.\d+\.\d+$/.test(policy.policyVersion) ||
      !/^[a-f0-9]{64}$/.test(policy.policySha256)) throw new Error("author_cohort_policy_binding_invalid");

  const identity = catalogWorks.flatMap((work) => work.contributors)
    .filter((person) => person.personIds.some((id) => normalizeAozoraPersonId(id) === personId));
  const authorNames = [...new Set(identity.filter((person) => AUTHOR_ROLES.has(person.role)).map((person) => person.name.trim()).filter(Boolean))];
  const officialNames = [...new Set(identity.map((person) => person.name.trim()).filter(Boolean))];
  const officialName = authorNames[0] ?? officialNames[0];
  if (!officialName || !identity.length) throw new Error("author_cohort_person_not_found");

  const reviewed = reviewAozoraAuthors([{ name: officialName, personId }], catalogWorks)[0];
  if (reviewed.resolution !== "resolved" || reviewed.personId !== personId) throw new Error("author_cohort_identity_unresolved");
  const aliasData = aliasesDefinition as { schema?: unknown; entries?: unknown };
  if (aliasData.schema !== "amuhon-aozora-author-search-aliases/v1" || !Array.isArray(aliasData.entries)) {
    throw new Error("author_cohort_alias_registry_invalid");
  }
  const aliasEntry = aliasData.entries.find((entry) => entry && typeof entry === "object" &&
    normalizeAozoraPersonId(String((entry as { personId?: unknown }).personId ?? "")) === personId) as { aliases?: unknown; readings?: unknown } | undefined;
  const aliases = Array.isArray(aliasEntry?.aliases) ? aliasEntry.aliases.filter((value): value is string => typeof value === "string") : [];
  const readings = [...new Set([
    ...reviewed.readings,
    ...(Array.isArray(aliasEntry?.readings) ? aliasEntry.readings.filter((value): value is string => typeof value === "string") : []),
  ])];

  const works = reviewed.works.map((entry) => ({
    workId: entry.work.id,
    classification: entry.classification,
    reasonCodes: [...entry.reasonCodes].sort(),
    factsSha256: calculateAozoraRightsWorkFactsSha256(entry.work),
  })).sort((left, right) => BigInt(left.workId) < BigInt(right.workId) ? -1 : BigInt(left.workId) > BigInt(right.workId) ? 1 : 0);
  if (new Set(works.map((work) => work.workId)).size !== works.length) throw new Error("author_cohort_duplicate_work_id");
  const counts = {
    works: works.length,
    candidate: works.filter((work) => work.classification === "candidate").length,
    hold: works.filter((work) => work.classification === "hold").length,
    excluded: works.filter((work) => work.classification === "excluded").length,
  };
  const criteriaSha256 = calculateAozoraAuthorCohortCriteriaSha256();
  const classificationRuntime = getAozoraClassificationRuntime();
  return {
    schema: "amuhon-aozora-author-cohort-assessment/v1",
    personId,
    officialName,
    aliases,
    readings,
    reviewStatus: "candidate",
    publicationStatus: "unpublished",
    approvedBy: null,
    approvedAt: null,
    legalReviewStatus: "unconfirmed",
    legalReviewedBy: null,
    legalReviewedAt: null,
    publishedBy: null,
    publishedAt: null,
    policy,
    criteria: { version: criteriaDefinition.version, sha256: criteriaSha256, definition: criteriaDefinition },
    classificationRuntime,
    catalog,
    counts,
    workAssessmentSha256: calculateAozoraAuthorCohortWorkAssessmentSha256(works, classificationRuntime),
    works,
  };
}

/**
 * A defensive predicate for a future cohort-backed sale path. Candidate records
 * never pass. This is not a replacement for the database's transactional
 * rights check and is intentionally unused as an authorization source by itself.
 */
export function isAozoraAuthorCohortWorkEligible(input: {
  work: AozoraRightsCatalogWork;
  cohort: AozoraAuthorCohortState;
  currentPolicy: AozoraRightsPolicyBinding;
  commonPolicyReady: boolean;
  automaticNewWorksApproved: boolean;
  classificationRuntime: unknown;
  exception?: CohortWorkException | null;
  authorStopped?: boolean;
}): boolean {
  const { work, cohort, currentPolicy } = input;
  const personId = normalizeAozoraPersonId(cohort.personId);
  if (!isCurrentAozoraClassificationRuntime(input.classificationRuntime) || !input.commonPolicyReady || !personId ||
      !input.automaticNewWorksApproved || !cohort.automaticNewWorksApproved ||
      cohort.reviewStatus !== "approved" || cohort.publicationStatus !== "published" ||
      cohort.policyId !== currentPolicy.policyId || cohort.policyVersion !== currentPolicy.policyVersion ||
      cohort.policySha256 !== currentPolicy.policySha256 || cohort.criteriaVersion !== criteriaDefinition.version ||
      cohort.criteriaStatus !== "active" || criteriaDefinition.status !== "active" ||
      cohort.criteriaSha256 !== calculateAozoraAuthorCohortCriteriaSha256() ||
      !cohort.approvedBy?.trim() || !cohort.approvedAt || !cohort.approvalBasis?.trim() || cohort.legalReviewStatus !== "confirmed" ||
      !cohort.legalReviewedBy?.trim() || !cohort.legalReviewedAt || !cohort.legalReviewEvidence?.trim() ||
      !cohort.publishedBy?.trim() || !cohort.publishedAt || input.authorStopped ||
      (input.exception?.active && input.exception.disposition)) return false;
  if (classifyAozoraCommercialRights(work).classification !== "A") return false;
  const authors = work.contributors.filter((person) => AUTHOR_ROLES.has(person.role));
  return work.contributors.length === 1 && authors.length === 1 && authors[0].personIds.length === 1 &&
    normalizeAozoraPersonId(authors[0].personIds[0]) === personId;
}
