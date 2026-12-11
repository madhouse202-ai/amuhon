import { lstat, readFile } from "node:fs/promises";
import { join } from "node:path";

import { adminAuthFailureResponse, requireAdmin } from "../../../../../../../lib/admin-auth.ts";
import { privateDemoOrigin, readPrivateDemo120Order, readPrivateDemoOrder } from "../../../../../../../lib/private-demo-order.ts";
import { validateBodyPdf, validateCoverPng } from "../../../../../../../lib/order-assets.ts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function fail(status: number, message: string) {
  return Response.json({ error: message }, { status, headers: { "Cache-Control": "no-store" } });
}

export async function GET(request: Request, context: { params: Promise<{ id: string; asset: string }> }) {
  if (!privateDemoOrigin(request, false)) return fail(404, "非公開のstagingテスト環境でのみ利用できます。");
  const auth = await requireAdmin();
  if (!auth.allowed) return adminAuthFailureResponse(auth);
  const { id, asset } = await context.params;
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id) ||
      (asset !== "body" && asset !== "cover" && asset !== "body-revised-preview")) return fail(404, "テスト注文ファイルがありません。");
  try {
    const db = await import("../../../../../../../lib/private-staging-demo-db.ts");
    const row = await db.getPrivateStagingTestOrder(id);
    if (!row) return fail(404, "テスト注文がありません。");
    if (row.status !== "assets_ready") return fail(409, "印刷データはまだ検証されていません。");
    const loaded = row.profileId === "private-demo-120" ? await readPrivateDemo120Order(id) : await readPrivateDemoOrder(id);
    if (!loaded || loaded.order.pageCount !== row.body_pdf_page_count ||
        (row.profileId === "private-demo-120" ? loaded.order.book.coverColor !== "green" : loaded.order.book.coverColor !== "red")) {
      return fail(404, "テスト注文ファイルがありません。");
    }
    if (asset === "body-revised-preview" && (row.profileId !== "private-demo-120" || loaded.order.pageCount !== 120)) {
      return fail(404, "テスト注文ファイルがありません。");
    }
    const revisionDirectory = asset === "body-revised-preview" ? join(loaded.directory, "body-revision-title-toc-v1") : null;
    if (revisionDirectory) {
      const directoryInfo = await lstat(revisionDirectory);
      if (!directoryInfo.isDirectory() || directoryInfo.isSymbolicLink()) return fail(404, "テスト注文ファイルがありません。");
    }
    const filePath = revisionDirectory
      ? join(revisionDirectory, "body.pdf")
      : join(loaded.directory, asset === "body" ? "body.pdf" : "cover.png");
    const fileInfo = await lstat(filePath);
    if (!fileInfo.isFile() || fileInfo.isSymbolicLink() || fileInfo.size < 1) return fail(404, "テスト注文ファイルがありません。");
    const bytes = await readFile(filePath);
    if (asset === "body" || asset === "body-revised-preview") {
      const result = await validateBodyPdf(bytes);
      if (result.pageCount !== loaded.order.pageCount) return fail(409, "本文PDFの検証に失敗しました。");
      if (asset === "body-revised-preview") {
        const verificationPath = join(revisionDirectory!, "verification.json");
        const verificationInfo = await lstat(verificationPath);
        if (!verificationInfo.isFile() || verificationInfo.isSymbolicLink() || verificationInfo.size > 16_384) {
          return fail(404, "テスト注文ファイルがありません。");
        }
        const verification = JSON.parse(await readFile(verificationPath, "utf8")) as Record<string, unknown>;
        const sourceOrder = loaded.order.book.works.map((work) => work.id);
        if (verification.schema !== "amuhon-private-test-body-revision/v1" ||
            verification.revision !== "title-toc-font-v1" || verification.pageCount !== 120 ||
            verification.byteLength !== bytes.byteLength || verification.bodyPdfSha256 !== result.sha256 ||
            !Array.isArray(verification.sourceOrder) || verification.sourceOrder.length !== sourceOrder.length ||
            verification.sourceOrder.some((workId, index) => workId !== sourceOrder[index]) ||
            verification.reviewStatus !== "user_visual_approved") {
          return fail(409, "修正版本文PDFの認定記録と一致しません。");
        }
      }
    } else {
      await validateCoverPng(bytes, loaded.order.pageCount);
    }
    const downloadName = asset === "body-revised-preview"
      ? "amuhon-private-test-body-revised-preview.pdf"
      : asset === "body" ? "amuhon-private-test-body.pdf" : "amuhon-private-test-cover.png";
    return new Response(bytes, {
      headers: {
        "Content-Type": asset === "cover" ? "image/png" : "application/pdf",
        "Content-Disposition": `attachment; filename="${downloadName}"`,
        "Cache-Control": "no-store, private",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch {
    return fail(503, "テスト注文ファイルを検証できませんでした。");
  }
}
