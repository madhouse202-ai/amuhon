import {
  createPrivateDemoCheckout,
  parsePrivateDemoOrderInput,
  PRIVATE_DEMO_120_PROFILE,
  privateDemoOrigin,
  privateDemoOriginFailureCode,
} from "@/lib/private-demo-order";
import { assertPrivateDemoProfileNotBlocked } from "@/lib/private-demo-moderation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const SAFE_FAILURE_CODES = new Set([
  "private_staging_demo_disabled", "private_demo_source_identity_mismatch", "private_demo_official_classification_not_a",
  "private_demo_candidate_ng", "private_demo_candidate_not_allowed", "private_demo_scope_unavailable", "private_demo_checkout_expiration_pending",
  "private_demo_official_page_unavailable", "private_demo_official_page_too_large", "private_demo_official_edition_changed",
  "private_demo_official_source_metadata_mismatch", "private_demo_test_stripe_unavailable", "private_demo_checkout_creation_failed",
  "private_demo_stripe_request_failed", "private_demo_checkout_response_invalid", "private_staging_test_record_write_failed",
  "catalog_fetch_failed", "catalog_redirect_rejected", "catalog_csv_missing", "catalog_work_missing", "catalog_too_large",
  "catalog_body_missing", "edition_fetch_failed", "edition_redirect_rejected", "edition_body_missing",
]);

function fail(status: number, message: string) {
  return Response.json({ error: message }, { status, headers: { "Cache-Control": "no-store" } });
}

export async function POST(request: Request) {
  const originFailure = privateDemoOriginFailureCode(request);
  if (originFailure) {
    const diagnostic = process.env.NODE_ENV === "development" && process.env.AMUHON_PRIVATE_DEMO === "1"
      ? ` (${originFailure})` : "";
    return fail(404, `非公開のローカル検証環境でのみ利用できます。${diagnostic}`);
  }
  const origin = privateDemoOrigin(request);
  if (!origin) return fail(404, "非公開のローカル検証環境でのみ利用できます。");
  if (!request.headers.get("content-type")?.toLowerCase().startsWith("application/json")) return fail(415, "注文内容を読み取れませんでした。");
  const declaredLength = Number(request.headers.get("content-length"));
  if (Number.isFinite(declaredLength) && declaredLength > 32_000) return fail(413, "注文内容の上限を超えています。");
  let raw: unknown;
  try { raw = await request.json(); } catch { return fail(400, "注文内容を読み取れませんでした。"); }
  const input = parsePrivateDemoOrderInput(raw, PRIVATE_DEMO_120_PROFILE);
  if (!input) return fail(400, "指定された3作品の順序、120ページ、書名、基本デザイン・緑を確認してください。");
  try {
    const result = await createPrivateDemoCheckout(input, origin, PRIVATE_DEMO_120_PROFILE, () => assertPrivateDemoProfileNotBlocked(PRIVATE_DEMO_120_PROFILE));
    return Response.json(result, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    const code = error instanceof Error && SAFE_FAILURE_CODES.has(error.message) ? error.message : "private_demo_unclassified_failure";
    const diagnostic = process.env.NODE_ENV === "development" && process.env.AMUHON_PRIVATE_DEMO === "1" ? ` (${code})` : "";
    if (code === "private_demo_candidate_ng" || code === "private_demo_candidate_not_allowed") return fail(409, `本人限定テストの対象が現在のテスト範囲外または管理者によりNG停止されています。${diagnostic}`);
    return fail(503, `公式出典またはテスト決済の検証を完了できませんでした。注文は開始されていません。${diagnostic}`);
  }
}
