import { privateDemoOrigin } from "@/lib/private-demo-order";
import {
  createPrivateSyntheticOrder,
  isPrivateSyntheticOrderFlowEnabled,
} from "@/lib/private-synthetic-order-flow";
import { parsePrivateSyntheticOrderInput } from "@/lib/private-synthetic-order-flow-contract";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function fail(status: number, error: string) {
  return Response.json({ error }, { status, headers: { "Cache-Control": "no-store" } });
}

export async function POST(request: Request) {
  if (!isPrivateSyntheticOrderFlowEnabled() || !privateDemoOrigin(request, true)) {
    return fail(404, "合成データ試験は本人限定のstaging test環境でのみ利用できます。");
  }
  if (!request.headers.get("content-type")?.toLowerCase().startsWith("application/json")) {
    return fail(415, "試験注文を作成できません。");
  }
  const length = Number(request.headers.get("content-length"));
  if (Number.isFinite(length) && length > 20_000) return fail(413, "入力が上限を超えています。");
  let raw: unknown;
  try { raw = await request.json(); } catch { return fail(400, "試験注文の入力を読み取れません。"); }
  const input = parsePrivateSyntheticOrderInput(raw);
  if (!input) return fail(400, "合成作品、ページ数、表紙色を確認してください。");
  try {
    const result = await createPrivateSyntheticOrder(input);
    return Response.json(result, { headers: { "Cache-Control": "no-store" } });
  } catch {
    return fail(503, "合成テスト注文を準備できませんでした。");
  }
}
