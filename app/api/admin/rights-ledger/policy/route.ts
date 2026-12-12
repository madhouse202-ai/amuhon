import { createHash } from "node:crypto";
import { CURRENT_AOZORA_RIGHTS_POLICY, isAozoraRightsPolicyReady } from "../../../../../lib/aozora-rights-policy.ts";
import { adminAuthFailureResponse, requireAdmin, validAdminMutationOrigin } from "../../../../../lib/admin-auth.ts";
import { callOrderRpc, getSupabaseServerConfig } from "../../../../../lib/order-checkout-server.ts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_BODY_BYTES = 8_192;

function errorResponse(status: number, error: string): Response {
  return Response.json({ error }, { status, headers: { "Cache-Control": "no-store" } });
}

function isIsoTimestamp(value: unknown): value is string {
  return typeof value === "string" &&
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(value) &&
    Number.isFinite(Date.parse(value));
}

export async function GET() {
  const auth = await requireAdmin();
  if (!auth.allowed) return adminAuthFailureResponse(auth);
  const config = getSupabaseServerConfig();
  if (!config) return errorResponse(503, "共通判定基準を取得できません。");
  try {
    const [result, summaryResult] = await Promise.all([
      callOrderRpc(config, "get_admin_amuhon_aozora_rights_policy_v1", {}),
      callOrderRpc(config, "get_admin_amuhon_aozora_rights_summary_v1", {}),
    ]);
    if (!result.ok || !result.data || typeof result.data.status !== "string" ||
        !summaryResult.ok || !summaryResult.data || !Number.isSafeInteger(summaryResult.data.totalWorks)) {
      return errorResponse(502, "共通判定基準を取得できません。");
    }
    const policy = result.data;
    return Response.json({
      policyId: policy.policyId,
      policyVersion: policy.policyVersion,
      activePolicyVersion: policy.activePolicyVersion ?? null,
      status: policy.status,
      legalReviewStatus: policy.legalReviewStatus,
      approvedBy: policy.approvedBy,
      approvedAt: policy.approvedAt,
      legalReviewedBy: policy.legalReviewedBy,
      legalReviewedAt: policy.legalReviewedAt,
      legalReviewEvidence: policy.legalReviewEvidence,
      activationEvents: Array.isArray(policy.activationEvents) ? policy.activationEvents : [],
      policyVersions: Array.isArray(policy.policyVersions) ? policy.policyVersions : [],
      ready: policy.effectiveActive === true,
      summary: summaryResult.data,
    }, { headers: { "Cache-Control": "no-store, private" } });
  } catch {
    return errorResponse(502, "共通判定基準を取得できません。");
  }
}

export async function POST(request: Request) {
  const auth = await requireAdmin();
  if (!auth.allowed) return adminAuthFailureResponse(auth);
  if (!validAdminMutationOrigin(request) ||
      !request.headers.get("content-type")?.toLowerCase().startsWith("application/json")) {
    return errorResponse(403, "共通基準の操作要求を確認できませんでした。");
  }

  let body: unknown;
  try {
    const value = await request.text();
    if (new TextEncoder().encode(value).byteLength > MAX_BODY_BYTES) return errorResponse(413, "操作内容が上限を超えています。");
    body = JSON.parse(value);
  } catch {
    return errorResponse(400, "操作内容の形式を確認してください。");
  }
  const input = body && typeof body === "object" && !Array.isArray(body) ? body as Record<string, unknown> : null;
  if (!input || typeof input.action !== "string" ||
      !["activate", "deactivate", "reactivate"].includes(input.action)) return errorResponse(400, "共通基準の操作を確認してください。");

  const config = getSupabaseServerConfig();
  if (!config) return errorResponse(503, "共通基準を更新できません。");

  if (input.action === "deactivate") {
    const reason = typeof input.reason === "string" ? input.reason.trim() : "";
    const policyVersion = typeof input.policyVersion === "string" ? input.policyVersion : "";
    if (input.confirmDeactivation !== true || !/^\d+\.\d+\.\d+$/.test(policyVersion) || reason.length < 1 || reason.length > 2000) {
      return errorResponse(400, "基準を無効化する理由と確認を入力してください。");
    }
    try {
      const result = await callOrderRpc(config, "deactivate_amuhon_aozora_rights_policy_v1", {
        p_policy_version: policyVersion, p_reason: reason, p_actor: auth.userId,
      });
      if (!result.ok || result.data?.deactivated !== true) return errorResponse(409, "共通基準を無効化できません。状態を再確認してください。");
      return Response.json({ saved: true, action: "deactivated", affectedWorkCount: result.data.affectedWorkCount ?? 0 }, {
        headers: { "Cache-Control": "no-store, private" },
      });
    } catch { return errorResponse(502, "共通基準の無効化に失敗しました。状態を再読み込みしてください。"); }
  }

  if (input.action === "reactivate") {
    const policyVersion = typeof input.policyVersion === "string" ? input.policyVersion : "";
    if (input.confirmReactivation !== true || !/^\d+\.\d+\.\d+$/.test(policyVersion)) {
      return errorResponse(400, "基準の再有効化確認がありません。");
    }
    try {
      const result = await callOrderRpc(config, "reactivate_amuhon_aozora_rights_policy_v1", {
        p_policy_version: policyVersion, p_actor: auth.userId,
      });
      if (!result.ok || result.data?.activated !== true) return errorResponse(409, "共通基準を再有効化できません。法務確認状態を再確認してください。");
      return Response.json({ saved: true, action: "activated", policyVersion, affectedWorkCount: result.data.affectedWorkCount ?? 0 }, {
        headers: { "Cache-Control": "no-store, private" },
      });
    } catch { return errorResponse(502, "共通基準の再有効化に失敗しました。状態を再読み込みしてください。"); }
  }

  if (input.confirmActualReview !== true || input.confirmTargetCount !== true ||
      typeof input.legalReviewedBy !== "string" || input.legalReviewedBy.trim().length < 1 ||
      input.legalReviewedBy.trim().length > 200 || !isIsoTimestamp(input.legalReviewedAt) ||
      typeof input.legalReviewEvidence !== "string" || input.legalReviewEvidence.trim().length < 1 ||
      input.legalReviewEvidence.trim().length > 1000 ||
      !Number.isSafeInteger(input.expectedWorkCount) || (input.expectedWorkCount as number) < 0) {
    return errorResponse(400, "実際の法務確認記録と対象件数の確認をすべて入力してください。");
  }

  // This endpoint only activates the checked-in draft. A policy change requires
  // a reviewed version update rather than an editable client-supplied definition.
  if (CURRENT_AOZORA_RIGHTS_POLICY.status !== "draft" ||
      CURRENT_AOZORA_RIGHTS_POLICY.legalReviewStatus !== "unconfirmed") {
    return errorResponse(409, "現在の基準はこの画面から有効化できません。基準の版と状態を確認してください。");
  }
  const legalReviewedAt = new Date(input.legalReviewedAt).toISOString();
  if (Date.parse(legalReviewedAt) > Date.now()) return errorResponse(400, "法務確認日時は未来にできません。");

  const policyDefinition = {
    ...CURRENT_AOZORA_RIGHTS_POLICY,
    status: "active" as const,
    legalReviewStatus: "confirmed" as const,
    approvedBy: auth.userId,
    approvedAt: new Date().toISOString(),
    legalReviewedBy: input.legalReviewedBy.trim(),
    legalReviewedAt,
    legalReviewEvidence: input.legalReviewEvidence.trim(),
  };
  if (!isAozoraRightsPolicyReady(policyDefinition)) return errorResponse(400, "共通基準の記録内容が不完全です。");

  const preflight = await callOrderRpc(config, "get_admin_amuhon_aozora_rights_summary_v1", {});
  if (!preflight.ok || !preflight.data || preflight.data.aApprovalTargetCount !== input.expectedWorkCount) {
    return errorResponse(409, "承認対象件数が事前確認時から変わりました。画面を再読み込みしてください。");
  }
  const definitionSha256 = createHash("sha256").update(JSON.stringify(policyDefinition)).digest("hex");
  try {
    const result = await callOrderRpc(config, "activate_amuhon_aozora_rights_policy_v1", {
      p_policy_version: CURRENT_AOZORA_RIGHTS_POLICY.version,
      p_definition_sha256: definitionSha256,
      p_policy_definition: policyDefinition,
      p_actor: auth.userId,
      p_expected_work_count: input.expectedWorkCount,
    });
    if (!result.ok || result.data?.activated !== true) {
      return errorResponse(409, "共通基準を有効化できません。既存版、根拠、状態を確認してください。");
    }
    return Response.json({ saved: true, action: "activated", policyVersion: result.data.policyVersion,
      affectedWorkCount: result.data.affectedWorkCount ?? input.expectedWorkCount }, {
      headers: { "Cache-Control": "no-store, private" },
    });
  } catch {
    return errorResponse(502, "共通基準の有効化に失敗しました。状態を再読み込みしてください。");
  }
}
