import { adminAuthFailureResponse, requireAdmin, validAdminMutationOrigin } from "../../../../lib/admin-auth.ts";
import { callOrderRpc, getSupabaseServerConfig } from "../../../../lib/order-checkout-server.ts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_BODY_BYTES = 16_384;
const CLASSIFICATIONS = new Set(["A", "B", "C"]);
const ACTIONS = new Set(["decision", "approval", "publication", "technical", "stop"]);

function errorResponse(status: number, error: string): Response {
  return Response.json({ error }, { status, headers: { "Cache-Control": "no-store" } });
}

function parseOptionalBoolean(value: string | null): boolean | null | undefined {
  if (value === null) return null;
  if (value === "true") return true;
  if (value === "false") return false;
  return undefined;
}

function text(input: Record<string, unknown>, key: string, max: number, required = true): string | null {
  const value = input[key];
  if (value === undefined && !required) return null;
  if (typeof value !== "string") return null;
  const normalized = value.trim();
  if (!required && normalized === "") return null;
  return normalized.length > 0 && normalized.length <= max ? normalized : null;
}

function optionalText(input: Record<string, unknown>, key: string, max: number): string | null | undefined {
  const value = input[key];
  if (value === undefined || value === null) return null;
  if (typeof value !== "string") return undefined;
  const normalized = value.trim();
  if (!normalized) return null;
  return normalized.length <= max ? normalized : undefined;
}

export async function GET(request: Request) {
  const auth = await requireAdmin();
  if (!auth.allowed) return adminAuthFailureResponse(auth);
  const config = getSupabaseServerConfig();
  if (!config) return errorResponse(503, "権利台帳を利用できません。");
  const query = new URL(request.url).searchParams;
  const classification = query.get("class");
  const initial30 = parseOptionalBoolean(query.get("initial30"));
  const translation = parseOptionalBoolean(query.get("translation"));
  const coauthored = parseOptionalBoolean(query.get("coauthored"));
  const rawLimit = query.get("limit") ?? "50";
  const rawOffset = query.get("offset") ?? "0";
  if ((classification !== null && !CLASSIFICATIONS.has(classification)) ||
      initial30 === undefined || translation === undefined || coauthored === undefined ||
      !/^\d{1,3}$/.test(rawLimit) || Number(rawLimit) < 1 || Number(rawLimit) > 100 ||
      !/^\d{1,7}$/.test(rawOffset) || Number(rawOffset) > 1_000_000) {
    return errorResponse(400, "検索条件を確認してください。");
  }
  const result = await callOrderRpc(config, "get_amuhon_admin_aozora_rights_ledger_v1", {
    p_query: (query.get("q") ?? "").slice(0, 120),
    p_classification: classification,
    p_initial30: initial30,
    p_translation: translation,
    p_coauthored: coauthored,
    p_limit: Number(rawLimit),
    p_offset: Number(rawOffset),
  });
  const data = result.data;
  const items = data?.items;
  if (!result.ok || !data || !Array.isArray(items) || !Number.isSafeInteger(data.total)) {
    return errorResponse(502, "権利台帳を取得できませんでした。");
  }
  return Response.json({ items, total: data.total, importId: data.importId ?? null }, {
    headers: { "Cache-Control": "no-store, private" },
  });
}

export async function POST(request: Request) {
  const auth = await requireAdmin();
  if (!auth.allowed) return adminAuthFailureResponse(auth);
  if (!validAdminMutationOrigin(request) ||
      !request.headers.get("content-type")?.toLowerCase().startsWith("application/json")) {
    return errorResponse(403, "権利台帳の操作要求を確認できませんでした。");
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
  if (!input || typeof input.action !== "string" || !ACTIONS.has(input.action) ||
      typeof input.workId !== "string" || !/^\d{1,12}$/.test(input.workId)) {
    return errorResponse(400, "操作内容の形式を確認してください。");
  }
  const workId = input.workId;
  const config = getSupabaseServerConfig();
  if (!config) return errorResponse(503, "権利台帳を利用できません。");

  let rpcName: string;
  let args: Record<string, unknown>;
  if (input.action === "decision") {
    const decision = text(input, "decision", 1);
    const reason = text(input, "reason", 2000);
    const evidenceReference = text(input, "evidenceReference", 2000);
    const licenseReference = optionalText(input, "licenseReference", 2000);
    if (!decision || !CLASSIFICATIONS.has(decision) || !reason || !evidenceReference ||
        licenseReference === undefined) return errorResponse(400, "個別判定と根拠を確認してください。");
    rpcName = "record_amuhon_aozora_rights_manual_decision_v1";
    args = { p_work_id: workId, p_decision: decision, p_reason: reason, p_evidence_reference: evidenceReference,
      p_license_reference: licenseReference, p_actor: auth.userId };
  } else if (input.action === "approval") {
    const action = text(input, "value", 10);
    const reason = text(input, "reason", 2000);
    const evidenceReference = text(input, "evidenceReference", 2000);
    const licenseReference = optionalText(input, "licenseReference", 2000);
    if (!action || !["approve", "suspend", "revoke"].includes(action) || !reason || !evidenceReference ||
        licenseReference === undefined) return errorResponse(400, "権利承認の操作と根拠を確認してください。");
    rpcName = "record_amuhon_aozora_rights_approval_v1";
    args = { p_work_id: workId, p_action: action, p_reason: reason, p_evidence_reference: evidenceReference,
      p_license_reference: licenseReference, p_actor: auth.userId };
  } else if (input.action === "publication") {
    const action = text(input, "value", 10);
    const reason = text(input, "reason", 2000);
    if (!action || !["publish", "unpublish", "suspend"].includes(action) || !reason) return errorResponse(400, "公開状態の操作理由を確認してください。");
    rpcName = "record_amuhon_aozora_rights_publication_v1";
    args = { p_work_id: workId, p_action: action, p_reason: reason, p_actor: auth.userId };
  } else if (input.action === "technical") {
    const status = text(input, "value", 10);
    const reason = text(input, "reason", 2000);
    const verifiedEditionSha256 = optionalText(input, "verifiedEditionSha256", 64);
    if (!status || !["製本可能", "要対応", "未確認"].includes(status) || !reason ||
        verifiedEditionSha256 === undefined ||
        (verifiedEditionSha256 !== null && !/^[a-f0-9]{64}$/.test(verifiedEditionSha256))) {
      return errorResponse(400, "技術状態と確認根拠を確認してください。");
    }
    rpcName = "record_amuhon_aozora_rights_technical_status_v1";
    args = { p_work_id: workId, p_status: status, p_reason: reason,
      p_verified_edition_sha256: verifiedEditionSha256, p_actor: auth.userId };
  } else {
    const action = text(input, "value", 10);
    const reason = text(input, "reason", 2000);
    if (!action || !["stop", "resume"].includes(action) || !reason) return errorResponse(400, "利用停止の操作理由を確認してください。");
    rpcName = "set_amuhon_aozora_rights_manual_stop_v1";
    args = { p_work_id: workId, p_action: action, p_reason: reason, p_actor: auth.userId };
  }

  try {
    const result = await callOrderRpc(config, rpcName, args);
    if (!result.ok || result.data?.saved !== true) return errorResponse(409, "操作を記録できませんでした。権利基準・根拠・対象状態を確認してください。");
    return Response.json({ saved: true }, { headers: { "Cache-Control": "no-store, private" } });
  } catch {
    return errorResponse(502, "権利台帳の操作に失敗しました。状態を再読み込みしてください。");
  }
}
