import { timingSafeEqual } from "node:crypto";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

function response(message: string, status: number) {
  return Response.json({ error: message }, { status, headers: { "Cache-Control": "no-store" } });
}

function sameSecret(expected: string, supplied: string): boolean {
  const expectedBytes = Buffer.from(expected, "utf8");
  const suppliedBytes = Buffer.from(supplied, "utf8");
  return expectedBytes.length === suppliedBytes.length && timingSafeEqual(expectedBytes, suppliedBytes);
}

export async function POST(request: Request) {
  if (process.env.ORDER_TEMP_UPLOAD_CLEANUP_ENABLED !== "true") return response("一時ファイル清掃は無効です。", 404);
  const cleanupSecret = process.env.ORDER_UPLOAD_CLEANUP_SECRET;
  const authorization = request.headers.get("authorization") ?? "";
  const suppliedSecret = authorization.startsWith("Bearer ") ? authorization.slice(7) : "";
  if (!cleanupSecret || cleanupSecret.length < 32 || !sameSecret(cleanupSecret, suppliedSecret)) return response("認証できません。", 401);

  return response("自動削除は停止中です。", 410);
}
