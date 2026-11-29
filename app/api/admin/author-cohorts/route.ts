import { adminAuthFailureResponse, requireAdmin, validAdminMutationOrigin } from "../../../../lib/admin-auth.ts";
import { assessAozoraAuthorCohort, calculateAozoraAuthorCohortCriteriaSha256 } from "../../../../lib/aozora-author-cohort.ts";
import { AOZORA_ATTRIBUTION_NOTICE } from "../../../../lib/aozora-commercial-rights.ts";
import { resolveAozoraRightsCatalog } from "../../../../lib/aozora-edition.ts";
import { CURRENT_AOZORA_RIGHTS_POLICY, getCurrentAozoraRightsPolicyBinding, isCurrentAozoraRightsPolicyReady } from "../../../../lib/aozora-rights-policy.ts";
import { callOrderRpc, getSupabaseServerConfig } from "../../../../lib/order-checkout-server.ts";
import { normalizeAozoraPersonId } from "../../../../lib/aozora-author-search.ts";
import { getAozoraClassificationRuntime, isCurrentAozoraClassificationRuntime } from "../../../../lib/aozora-classification-runtime.ts";
import { planAozoraAuthorCohortLifecycle, type AozoraAuthorCohortAction } from "../../../../lib/aozora-author-cohort-lifecycle.ts";
import criteriaDefinition from "../../../../data/aozora-author-cohort-criteria-v1.json" with { type: "json" };
import initialAuthorSet from "../../../../data/aozora-author-cohort-initial-30-ids-v1.json" with { type: "json" };

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_BODY_BYTES = 16_384;
const MAX_COHORTS_PER_IMPORT = 30;
const COHORT_ACTIONS = new Set<AozoraAuthorCohortAction>([
  "start_review", "approve", "publish", "suspend", "resume", "reject", "add_exception", "revoke_exception", "reassess",
]);

function errorResponse(status: number, error: string): Response {
  return Response.json({ error }, { status, headers: { "Cache-Control": "no-store" } });
}

export async function GET(request: Request) {
  const auth = await requireAdmin();
  if (!auth.allowed) return adminAuthFailureResponse(auth);
  const config = getSupabaseServerConfig();
  if (!config) return errorResponse(503, "作家コホート管理を利用できません。");
  try {
    const url = new URL(request.url);
    const personId = url.searchParams.get("personId");
    if (personId !== null) {
      const normalizedPersonId = normalizeAozoraPersonId(personId);
      const disposition = url.searchParams.get("disposition");
      const rawOffset = url.searchParams.get("offset") ?? "0";
      const rawLimit = url.searchParams.get("limit") ?? "100";
      if (!normalizedPersonId || (disposition !== null && !["candidate", "hold", "excluded"].includes(disposition)) ||
          !/^\d{1,6}$/.test(rawOffset) || !/^\d{1,3}$/.test(rawLimit) || Number(rawLimit) < 1 || Number(rawLimit) > 100) {
        return errorResponse(400, "審査一覧の指定が正しくありません。");
      }
      const assessment = await callOrderRpc(config, "get_amuhon_admin_aozora_author_cohort_assessments_v1", {
        p_person_id: normalizedPersonId,
        p_disposition: disposition,
        p_offset: Number(rawOffset),
        p_limit: Number(rawLimit),
      });
      if (!assessment.ok || assessment.data?.ready !== true || !Array.isArray(assessment.data.works)) {
        return errorResponse(404, "作家の審査記録を取得できませんでした。");
      }
      const audit = await callOrderRpc(config, "get_amuhon_admin_aozora_author_cohort_audit_v1", {
        p_person_id: normalizedPersonId,
      });
      const auditCohort = audit.data?.cohort;
      const latestSourceCriteriaSha256 = auditCohort && typeof auditCohort === "object" && !Array.isArray(auditCohort)
        ? (auditCohort as Record<string, unknown>).latestSourceCriteriaSha256
        : null;
      return Response.json({
        ...assessment.data,
        audit: audit.ok && audit.data?.ready === true ? audit.data : null,
        commonPolicyReady: isCurrentAozoraRightsPolicyReady(),
        classificationCurrent: isCurrentAozoraClassificationRuntime(assessment.data.classificationRuntime) &&
          audit.ok && audit.data?.ready === true &&
          latestSourceCriteriaSha256 === calculateAozoraAuthorCohortCriteriaSha256(),
      }, { headers: { "Cache-Control": "no-store, private" } });
    }
    const result = await callOrderRpc(config, "get_amuhon_admin_aozora_author_cohorts_v1", {});
    const cohorts = result.data?.cohorts;
    if (!result.ok || !Array.isArray(cohorts) || cohorts.length > 1000) {
      return errorResponse(502, "作家コホートを取得できませんでした。");
    }
    const versionedCohorts = cohorts.map((value: unknown) => {
      if (!value || typeof value !== "object" || Array.isArray(value)) return value;
      const cohort = value as Record<string, unknown>;
      const latest = cohort.latestAssessment;
      if (!latest || typeof latest !== "object" || Array.isArray(latest)) return cohort;
      const assessment = latest as Record<string, unknown>;
      return {
        ...cohort,
        latestAssessment: {
          ...assessment,
          classificationCurrent: isCurrentAozoraClassificationRuntime(assessment.classificationRuntime) &&
            assessment.sourceCriteriaSha256 === calculateAozoraAuthorCohortCriteriaSha256(),
        },
      };
    });
    return Response.json({ cohorts: versionedCohorts, commonPolicyReady: isCurrentAozoraRightsPolicyReady() }, { headers: { "Cache-Control": "no-store, private" } });
  } catch {
    console.error("[admin-author-cohorts] COHORT_LIST_FAILED");
    return errorResponse(502, "作家コホートを取得できませんでした。");
  }
}

function isConfiguredLegalReviewer(userId: string): boolean {
  const configured = process.env.AMUHON_LEGAL_REVIEWER_USER_IDS ?? "";
  return configured.split(/[\s,;]+/u).filter(Boolean).includes(userId);
}

async function readAdminCohortState(config: NonNullable<ReturnType<typeof getSupabaseServerConfig>>, personId: string) {
  const result = await callOrderRpc(config, "get_amuhon_admin_aozora_author_cohort_audit_v1", { p_person_id: personId });
  if (!result.ok || result.data?.ready !== true || !result.data.cohort || typeof result.data.cohort !== "object") return null;
  return result.data as {
    cohort: Record<string, unknown>;
    exceptions?: Array<Record<string, unknown>>;
    events?: unknown[];
  };
}

export async function PATCH(request: Request) {
  const auth = await requireAdmin();
  if (!auth.allowed) return adminAuthFailureResponse(auth);
  if (!validAdminMutationOrigin(request) ||
      !request.headers.get("content-type")?.toLowerCase().startsWith("application/json")) {
    return errorResponse(403, "作家コホートの操作要求を確認できませんでした。");
  }
  let body: unknown;
  try {
    const text = await request.text();
    if (new TextEncoder().encode(text).byteLength > MAX_BODY_BYTES) return errorResponse(413, "操作内容が上限を超えています。");
    body = JSON.parse(text);
  } catch {
    return errorResponse(400, "操作内容の形式を確認してください。");
  }
  const input = body && typeof body === "object" && !Array.isArray(body) ? body as Record<string, unknown> : null;
  if (!input || typeof input.personId !== "string" || !COHORT_ACTIONS.has(input.action as AozoraAuthorCohortAction)) {
    return errorResponse(400, "操作内容の形式を確認してください。");
  }
  const personId = normalizeAozoraPersonId(input.personId);
  if (!personId) return errorResponse(400, "人物IDの形式を確認してください。");
  const action = input.action as AozoraAuthorCohortAction;
  const config = getSupabaseServerConfig();
  if (!config) return errorResponse(503, "作家コホート管理を利用できません。");

  try {
    const current = await readAdminCohortState(config, personId);
    if (!current) return errorResponse(404, "作家コホートを取得できませんでした。");
    if (action === "reassess") {
      const catalog = await resolveAozoraRightsCatalog(fetch, true);
      const assessment = assessAozoraAuthorCohort(personId, catalog.works, {
        fetchedAt: catalog.fetchedAt,
        sha256: catalog.sha256,
      }, getCurrentAozoraRightsPolicyBinding());
      const result = await callOrderRpc(config, "record_amuhon_admin_aozora_author_cohort_assessment_v1", {
        p_person_id: personId,
        p_actor_user_id: auth.userId,
        p_assessment: assessment,
      });
      if (!result.ok || result.data?.ok !== true) return errorResponse(409, "再調査を記録できませんでした。現在の状態を確認してください。");
      return Response.json({ result: result.data }, { headers: { "Cache-Control": "no-store, private" } });
    }

    const cohort = current.cohort;
    const latestRuntime = cohort.classificationRuntime;
    const currentRuntime = isCurrentAozoraClassificationRuntime(latestRuntime) &&
      cohort.latestSourceCriteriaSha256 === calculateAozoraAuthorCohortCriteriaSha256();
    const candidateWorkCount = Number.isInteger(cohort.candidateCount) ? Number(cohort.candidateCount) : 0;
    const storedEligibleCount = Number(cohort.eligibleCandidateCount);
    const eligibleCount = cohort.reviewStatus === "approved" &&
      (cohort.publicationStatus === "published" || cohort.publicationStatus === "unpublished") &&
      isCurrentAozoraRightsPolicyReady() && criteriaDefinition.status === "active" && currentRuntime &&
      Number.isSafeInteger(storedEligibleCount) && storedEligibleCount >= 0
      ? storedEligibleCount
      : 0;
    const plan = planAozoraAuthorCohortLifecycle({
      cohort: {
        personId,
        reviewStatus: String(cohort.reviewStatus) as "candidate" | "under_review" | "approved" | "suspended" | "rejected",
        publicationStatus: String(cohort.publicationStatus) as "unpublished" | "published" | "suspended",
        policyId: String(cohort.policyId ?? ""), policyVersion: String(cohort.policyVersion ?? ""), policySha256: String(cohort.policySha256 ?? ""),
        criteriaVersion: String(cohort.criteriaVersion ?? ""), criteriaStatus: String((cohort.criteriaDefinition as Record<string, unknown> | undefined)?.status ?? "draft"),
        criteriaSha256: String(cohort.criteriaSha256 ?? ""), approvedBy: typeof cohort.approvedBy === "string" ? cohort.approvedBy : null,
        approvedAt: typeof cohort.approvedAt === "string" ? cohort.approvedAt : null,
        approvalBasis: typeof cohort.approvalBasis === "string" ? cohort.approvalBasis : null,
        legalReviewStatus: cohort.legalReviewStatus === "confirmed" ? "confirmed" : "unconfirmed",
        legalReviewedBy: typeof cohort.legalReviewedBy === "string" ? cohort.legalReviewedBy : null,
        legalReviewedAt: typeof cohort.legalReviewedAt === "string" ? cohort.legalReviewedAt : null,
        legalReviewEvidence: typeof cohort.legalReviewEvidence === "string" ? cohort.legalReviewEvidence : null,
        publishedBy: typeof cohort.publishedBy === "string" ? cohort.publishedBy : null,
        publishedAt: typeof cohort.publishedAt === "string" ? cohort.publishedAt : null,
        automaticNewWorksApproved: cohort.automaticNewWorksApproved === true,
      },
      action,
      commonPolicyReady: isCurrentAozoraRightsPolicyReady(),
      criteriaActive: criteriaDefinition.status === "active",
      automaticNewWorksAllowed: criteriaDefinition.machineRules.automaticNewWorks === true,
      legalReviewerAuthorized: isConfiguredLegalReviewer(auth.userId),
      approvalBasis: typeof input.approvalBasis === "string" ? input.approvalBasis : undefined,
      legalReviewEvidence: typeof input.legalReviewEvidence === "string" ? input.legalReviewEvidence : undefined,
      reason: typeof input.reason === "string" ? input.reason : undefined,
      automaticNewWorksApproved: input.automaticNewWorksApproved === true,
      latestAssessmentCurrent: currentRuntime,
      currentEligibleWorkCount: eligibleCount,
      candidateWorkCount: action === "publish" ? eligibleCount : candidateWorkCount,
    });
    if (!plan.ok) {
      const status = plan.code === "legal_reviewer_not_authorized" ? 403 : 409;
      return Response.json({ error: plan.code, eligibleWorkCountBefore: plan.eligibleWorkCountBefore,
        eligibleWorkCountAfter: plan.eligibleWorkCountAfter }, { status, headers: { "Cache-Control": "no-store" } });
    }

    const result = await callOrderRpc(config, "set_amuhon_admin_aozora_author_cohort_lifecycle_v1", {
      p_person_id: personId,
      p_action: action,
      p_actor_user_id: auth.userId,
      p_reason: typeof input.reason === "string" ? input.reason.trim() : null,
      p_approval_basis: typeof input.approvalBasis === "string" ? input.approvalBasis.trim() : null,
      p_legal_review_evidence: typeof input.legalReviewEvidence === "string" ? input.legalReviewEvidence.trim() : null,
      p_automatic_new_works_approved: input.automaticNewWorksApproved === true,
      p_criteria_definition: action === "approve" ? criteriaDefinition : null,
      p_criteria_sha256: action === "approve" ? calculateAozoraAuthorCohortCriteriaSha256() : null,
      p_classification_runtime: action === "approve" ? getAozoraClassificationRuntime() : null,
      p_policy_id: action === "approve" ? CURRENT_AOZORA_RIGHTS_POLICY.policyId : null,
      p_policy_version: action === "approve" ? CURRENT_AOZORA_RIGHTS_POLICY.version : null,
      p_policy_sha256: action === "approve" ? getCurrentAozoraRightsPolicyBinding().policySha256 : null,
      p_permission_conditions: action === "approve" ? AOZORA_ATTRIBUTION_NOTICE : null,
      p_work_id: typeof input.workId === "string" ? input.workId : null,
      p_disposition: typeof input.disposition === "string" ? input.disposition : null,
      p_exception_id: typeof input.exceptionId === "string" ? input.exceptionId : null,
    });
    if (!result.ok || result.data?.ok !== true) return errorResponse(409, "作家コホートの状態を変更できませんでした。現在の状態を再読み込みしてください。");
    return Response.json({ result: result.data, eligibleWorkCountBefore: plan.eligibleWorkCountBefore,
      eligibleWorkCountAfter: plan.eligibleWorkCountAfter }, { headers: { "Cache-Control": "no-store, private" } });
  } catch {
    console.error("[admin-author-cohorts] LIFECYCLE_ACTION_FAILED");
    return errorResponse(502, "作家コホートの操作に失敗しました。");
  }
}

export async function POST(request: Request) {
  const auth = await requireAdmin();
  if (!auth.allowed) return adminAuthFailureResponse(auth);
  if (!validAdminMutationOrigin(request) ||
      !request.headers.get("content-type")?.toLowerCase().startsWith("application/json")) {
    return errorResponse(403, "作家コホートの登録要求を確認できませんでした。");
  }
  const contentLength = Number(request.headers.get("content-length") ?? "0");
  if (Number.isFinite(contentLength) && contentLength > MAX_BODY_BYTES) return errorResponse(413, "登録件数が上限を超えています。");

  let body: unknown;
  try {
    const text = await request.text();
    if (new TextEncoder().encode(text).byteLength > MAX_BODY_BYTES) return errorResponse(413, "登録件数が上限を超えています。");
    body = JSON.parse(text);
  } catch {
    return errorResponse(400, "登録要求の形式を確認してください。");
  }
  const requestBody = body && typeof body === "object" && !Array.isArray(body)
    ? body as Record<string, unknown>
    : null;
  if (!requestBody || Object.keys(requestBody).length !== 1) return errorResponse(400, "登録要求の形式を確認してください。");
  const useInitialSet = requestBody.initialSet === "initial-30-20261128";
  const rawIds = useInitialSet ? initialAuthorSet.personIds : requestBody.personIds;
  if (!Array.isArray(rawIds) || rawIds.length < 1 || rawIds.length > MAX_COHORTS_PER_IMPORT ||
      !rawIds.every((id) => typeof id === "string" && /^\d{1,12}$/.test(id)) ||
      (requestBody.initialSet !== undefined && !useInitialSet)) {
    return errorResponse(400, "人物IDは1〜30件の数字で指定してください。");
  }
  const personIds = rawIds.map((id) => normalizeAozoraPersonId(id as string));
  if (personIds.some((id) => !id) || new Set(personIds).size !== personIds.length) {
    return errorResponse(400, "人物IDが重複しているか、形式が正しくありません。");
  }
  const config = getSupabaseServerConfig();
  if (!config) return errorResponse(503, "作家コホート管理を利用できません。");

  try {
    const catalog = await resolveAozoraRightsCatalog(fetch, true);
    const policy = getCurrentAozoraRightsPolicyBinding();
    const candidates = personIds.map((personId) => assessAozoraAuthorCohort(personId!, catalog.works, {
      fetchedAt: catalog.fetchedAt,
      sha256: catalog.sha256,
    }, policy));
    const result = await callOrderRpc(config, "register_amuhon_aozora_author_cohort_candidates_v1", {
      p_actor_user_id: auth.userId,
      p_candidates: candidates,
    });
    if (!result.ok || !result.data || !Array.isArray(result.data.registered)) {
      const status = result.status === 409 ? 409 : result.status === 400 ? 400 : 502;
      return errorResponse(status, status === 409
        ? "登録済みの作家が含まれています。状態を確認してください。"
        : "候補コホートを登録できませんでした。状態を確認してください。");
    }
    return Response.json({ registered: result.data.registered }, { status: 201, headers: { "Cache-Control": "no-store, private" } });
  } catch {
    console.error("[admin-author-cohorts] CANDIDATE_REGISTRATION_FAILED");
    return errorResponse(502, "候補調査に失敗しました。時間をおいて再試行してください。");
  }
}
