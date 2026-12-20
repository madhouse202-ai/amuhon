import {
  createPrivateStagingOrderDraft,
  inspectPrivateStagingOrderConflict,
  isPrivateStagingOrderFlowEnabled,
  parsePrivateStagingOrderDraft,
  PrivateStagingIdempotencyMismatch,
} from "../../../lib/private-staging-order-flow.ts";
import { privateDemoOrigin } from "../../../lib/private-demo-order.ts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function fail(status: number, error: string) {
  return Response.json({ error }, { status, headers: { "Cache-Control": "no-store" } });
}

export async function POST(request: Request) {
  if (!isPrivateStagingOrderFlowEnabled() || !privateDemoOrigin(request, true)) return fail(404, "本人限定のstagingテスト環境でのみ利用できます。");
  if (!request.headers.get("content-type")?.toLowerCase().startsWith("application/json")) return fail(415, "注文内容の形式を確認できません。");
  const contentLength = Number(request.headers.get("content-length") ?? "0");
  if (Number.isFinite(contentLength) && contentLength > 512_000) return fail(413, "注文内容が上限を超えています。");
  let raw: unknown;
  try { raw = await request.json(); } catch { return fail(400, "注文内容を読み取れません。"); }
  const input = parsePrivateStagingOrderDraft(raw);
  if (!input) return fail(400, "作品・ページ数・表紙の内容を確認してください。");
  try {
    const result = await createPrivateStagingOrderDraft(input);
    return Response.json(result, { status: result.duplicate ? 200 : 201, headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    const code = error instanceof Error ? error.message : "";
    if (error instanceof PrivateStagingIdempotencyMismatch) {
      let conflict: Awaited<ReturnType<typeof inspectPrivateStagingOrderConflict>> | null = null;
      try {
        conflict = await inspectPrivateStagingOrderConflict(input.idempotencyKey);
      } catch {
        // Unknown payment state must fail closed. Never rotate the key based on a failed read.
      }
      const canStartWithNewKey = conflict?.canStartWithNewKey === true;
      const message = canStartWithNewKey
        ? "前の注文内容と異なります。前の未決済記録は保全し、現在の内容で新しい注文を開始します。"
        : conflict?.state === "paid"
          ? "前の注文は決済済みです。二重注文を避けるため、新しい注文は開始していません。前の注文を開いてください。"
          : conflict?.state === "open_checkout"
            ? "前の注文のStripeテスト決済画面が有効です。二重決済を避けるため、新しい注文は開始していません。前の注文を再開してください。"
            : "前の注文の支払い状態を安全に確認できませんでした。二重注文を避けるため、注文は開始していません。";
      return Response.json({
        error: message,
        canStartWithNewKey,
        conflictState: conflict?.state ?? "unknown",
        comparison: error.comparison,
      }, { status: 409, headers: { "Cache-Control": "no-store" } });
    }
    if (code.startsWith("private_staging_candidate") || code === "private_staging_source_changed") return fail(409, "選択した作品は現行権利台帳のA候補ではないか、権利情報の変更または利用停止があります。");
    if (code === "private_staging_order_flow_disabled") return fail(404, "本人限定テスト期間外または設定対象外です。");
    return fail(503, "本人限定の注文記録を作成できませんでした。");
  }
}
