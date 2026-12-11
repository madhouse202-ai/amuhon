import { readFile } from "node:fs/promises";
import { join } from "node:path";

import { assertOrderAssetSize, validateBodyPdf, validateCoverPng } from "@/lib/order-assets";
import { calculateCoverLayout as calculateLayout } from "@/lib/production";
import {
  privateDemoOrigin,
  readPrivateDemoOrder,
  verifyPrivateDemoPaidSession,
  writeBytesOnce,
  writeJsonOnce,
} from "@/lib/private-demo-order";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function fail(status: number, message: string) {
  return Response.json({ error: message }, { status, headers: { "Cache-Control": "no-store" } });
}

export async function POST(request: Request) {
  if (!privateDemoOrigin(request)) return fail(404, "非公開のローカル検証環境でのみ利用できます。");
  const declaredLength = Number(request.headers.get("content-length"));
  if (Number.isFinite(declaredLength) && declaredLength > 42_000_000) return fail(413, "表紙画像の上限を超えています。");
  let form: FormData;
  try { form = await request.formData(); } catch { return fail(400, "表紙画像を読み取れませんでした。"); }
  const loaded = await readPrivateDemoOrder(String(form.get("orderId") ?? ""));
  if (!loaded) return fail(404, "非公開テスト注文を確認できません。");
  const file = form.get("coverPng");
  if (!(file instanceof File) || file.type !== "image/png") return fail(415, "表紙画像はPNG形式で送信してください。");
  if (file.size > 40_000_000) return fail(413, "表紙画像の上限を超えています。");
  try {
    const order = loaded.order;
    await verifyPrivateDemoPaidSession(order, form.get("sessionId"));
    const layout = calculateLayout(order.pageCount);
    if (!layout) return fail(422, "表紙寸法を計算できません。");
    const coverBytes = new Uint8Array(await file.arrayBuffer());
    assertOrderAssetSize(coverBytes.byteLength, "カバーPNG");
    const coverValidation = await validateCoverPng(coverBytes, order.pageCount);
    const bodyBytes = await readFile(join(loaded.directory, "body.pdf"));
    const bodyValidation = await validateBodyPdf(bodyBytes);
    if (bodyValidation.pageCount !== order.pageCount) return fail(409, "本文と表紙のページ数が一致しません。");
    const bodyRecord = JSON.parse(await readFile(join(loaded.directory, "body-verification.json"), "utf8")) as Record<string, unknown>;
    if (bodyRecord.orderId !== order.orderId || bodyRecord.pageCount !== order.pageCount) return fail(409, "本文検証記録と注文内容が一致しません。");
    const coverAsset = await writeBytesOnce(join(loaded.directory, "cover.png"), coverBytes);
    await writeJsonOnce(join(loaded.directory, "cover-verification.json"), {
      schema: "amuhon-private-demo-cover-verification/v1",
      orderId: order.orderId,
      coverPngSha256: coverAsset.sha256,
      byteLength: coverAsset.byteLength,
      pageCount: order.pageCount,
      style: "classic",
      color: "red",
      pixelWidth: coverValidation.width,
      pixelHeight: coverValidation.height,
      dpi: 350,
      bodyPdfSha256: bodyRecord.bodyPdfSha256,
      expectedPixelWidth: layout.pixelWidth,
      expectedPixelHeight: layout.pixelHeight,
    });
    await writeJsonOnce(join(loaded.directory, "print-readiness.json"), {
      schema: "amuhon-private-demo-print-readiness/v1",
      orderId: order.orderId,
      pageCount: bodyValidation.pageCount,
      bodyPdfValid: true,
      coverPngValid: true,
      sourceManifestPresent: true,
      printerUploadReady: true,
      destination: "製本直送.com 手動入稿用。アップロード自体は未実施。",
    });
    const stagingDb = await import("@/lib/private-staging-demo-db");
    await stagingDb.markPrivateStagingTestAssetsReady(order.orderId);
    return Response.json({
      ok: true,
      pageCount: bodyValidation.pageCount,
      outputDirectory: `tmp/private-demo-orders/${order.orderId}`,
      files: ["body.pdf", "cover.png", "source-manifest.json", "print-readiness.json"],
      coverPixelSize: `${coverValidation.width}x${coverValidation.height}`,
    }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    if (error instanceof Error && error.message === "private_demo_payment_not_verified") return fail(409, "Stripeテスト決済が確認できません。");
    if (error instanceof Error && error.message === "private_demo_existing_asset_conflict") return fail(409, "既存の出力と今回の内容が異なります。既存ファイルを保全して停止しました。");
    return fail(422, "表紙・本文の整合性を確認できませんでした。既存ファイルは上書きしていません。");
  }
}
