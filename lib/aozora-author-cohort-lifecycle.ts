import type { AozoraAuthorCohortState } from "./aozora-author-cohort.ts";

export type AozoraAuthorCohortAction =
  | "start_review" | "approve" | "publish" | "suspend" | "resume" | "reject"
  | "add_exception" | "revoke_exception" | "reassess";

export type AozoraAuthorCohortLifecycleInput = {
  cohort: AozoraAuthorCohortState;
  action: AozoraAuthorCohortAction;
  commonPolicyReady: boolean;
  criteriaActive: boolean;
  automaticNewWorksAllowed?: boolean;
  legalReviewerAuthorized: boolean;
  approvalBasis?: string;
  legalReviewEvidence?: string;
  reason?: string;
  automaticNewWorksApproved?: boolean;
  latestAssessmentCurrent?: boolean;
  currentEligibleWorkCount?: number;
  candidateWorkCount?: number;
};

export type AozoraAuthorCohortLifecyclePlan = {
  ok: boolean;
  code?: string;
  nextReviewStatus?: AozoraAuthorCohortState["reviewStatus"];
  nextPublicationStatus?: AozoraAuthorCohortState["publicationStatus"];
  nextAutomaticNewWorksApproved?: boolean;
  eligibleWorkCountBefore: number;
  eligibleWorkCountAfter: number;
};

/**
 * Shared, fail-closed preview of cohort lifecycle actions. The database RPC
 * repeats every transition check under row locks; this function is for the
 * admin UI and deterministic tests, never the final authorization decision.
 */
export function planAozoraAuthorCohortLifecycle(input: AozoraAuthorCohortLifecycleInput): AozoraAuthorCohortLifecyclePlan {
  const { cohort, action } = input;
  const currentPublished = cohort.reviewStatus === "approved" && cohort.publicationStatus === "published";
  const before = currentPublished && input.commonPolicyReady && input.criteriaActive && input.latestAssessmentCurrent
    ? Math.max(0, input.currentEligibleWorkCount ?? 0)
    : 0;
  const result = (values: Partial<AozoraAuthorCohortLifecyclePlan> = {}): AozoraAuthorCohortLifecyclePlan => ({
    ok: true,
    eligibleWorkCountBefore: before,
    eligibleWorkCountAfter: 0,
    ...values,
  });
  const reject = (code: string): AozoraAuthorCohortLifecyclePlan => ({
    ok: false, code, eligibleWorkCountBefore: before, eligibleWorkCountAfter: before,
  });

  if (action === "start_review") {
    if (cohort.reviewStatus !== "candidate") return reject("cohort_transition_invalid");
    return result({ nextReviewStatus: "under_review", nextPublicationStatus: "unpublished" });
  }
  if (action === "approve") {
    if (cohort.reviewStatus !== "under_review") return reject("cohort_transition_invalid");
    if (!input.commonPolicyReady) return reject("common_policy_not_approved");
    if (!input.criteriaActive) return reject("cohort_criteria_not_approved");
    if (!input.legalReviewerAuthorized) return reject("legal_reviewer_not_authorized");
    if (!input.latestAssessmentCurrent) return reject("assessment_stale_or_missing");
    if (!input.approvalBasis?.trim() || !input.legalReviewEvidence?.trim()) return reject("approval_evidence_required");
    return result({ nextReviewStatus: "approved", nextPublicationStatus: "unpublished", nextAutomaticNewWorksApproved: false });
  }
  if (action === "publish") {
    if (cohort.reviewStatus !== "approved") return reject("cohort_not_approved");
    if (cohort.publicationStatus !== "unpublished") return reject("cohort_transition_invalid");
    if (!input.commonPolicyReady || !input.criteriaActive) return reject("publication_basis_not_ready");
    if (!input.latestAssessmentCurrent) return reject("assessment_stale_or_missing");
    if (input.automaticNewWorksApproved && (!input.criteriaActive || input.automaticNewWorksAllowed !== true)) {
      return reject("automatic_scope_not_approved");
    }
    return result({
      nextReviewStatus: "approved", nextPublicationStatus: "published",
      nextAutomaticNewWorksApproved: Boolean(input.automaticNewWorksApproved),
      eligibleWorkCountAfter: Math.max(0, input.candidateWorkCount ?? 0),
    });
  }
  if (action === "suspend") {
    if (cohort.reviewStatus === "rejected" || cohort.reviewStatus === "suspended") return reject("cohort_transition_invalid");
    if (!input.reason?.trim()) return reject("suspension_reason_required");
    return result({ nextReviewStatus: "suspended", nextPublicationStatus: "suspended", nextAutomaticNewWorksApproved: false });
  }
  if (action === "resume") {
    if (cohort.reviewStatus !== "suspended" && cohort.publicationStatus !== "suspended") return reject("cohort_not_suspended");
    if (!input.reason?.trim()) return reject("resume_reason_required");
    // Resumption always returns to review. Publishing remains a separate action.
    return result({ nextReviewStatus: "under_review", nextPublicationStatus: "unpublished", nextAutomaticNewWorksApproved: false });
  }
  if (action === "reject") {
    if (cohort.reviewStatus !== "candidate" && cohort.reviewStatus !== "under_review") return reject("cohort_transition_invalid");
    if (!input.reason?.trim()) return reject("rejection_reason_required");
    return result({ nextReviewStatus: "rejected", nextPublicationStatus: "unpublished", nextAutomaticNewWorksApproved: false });
  }
  if (action === "add_exception" || action === "revoke_exception") {
    if (!input.reason?.trim()) return reject("exception_reason_required");
    if (cohort.reviewStatus === "rejected") return reject("cohort_transition_invalid");
    return result({
      nextReviewStatus: cohort.reviewStatus,
      nextPublicationStatus: cohort.publicationStatus,
      nextAutomaticNewWorksApproved: cohort.automaticNewWorksApproved,
    });
  }
  if (action === "reassess") {
    if (cohort.reviewStatus === "rejected") return reject("cohort_transition_invalid");
    return result({
      nextReviewStatus: input.latestAssessmentCurrent ? cohort.reviewStatus : "under_review",
      nextPublicationStatus: input.latestAssessmentCurrent ? cohort.publicationStatus : "suspended",
      nextAutomaticNewWorksApproved: input.latestAssessmentCurrent ? cohort.automaticNewWorksApproved : false,
    });
  }
  return reject("cohort_action_invalid");
}
