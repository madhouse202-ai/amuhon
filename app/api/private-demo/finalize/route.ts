import { access, readFile } from "node:fs/promises";
import { join } from "node:path";

import { renderLocalFinalBodyPdf } from "@/lib/local-final-pdf";
import { assertOrderAssetSize, assertDeclaredPdfPageCount, validateBodyPdf } from "@/lib/order-assets";
import {
  privateDemoOrigin,
  readPrivateDemoOrder,
  resolveOrderSourceText,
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
  const origin = privateDemoOrigin(request);
  if (!origin) return fail(404, "非公開のローカル検証環境でのみ利用できます。");
  let input: Record<string, unknown>;
  try { input = await request.json() as Record<string, unknown>; } catch { return fail(400, "支払い確認情報を読み取れませんでした。"); }
  const loaded = await readPrivateDemoOrder(String(input.orderId ?? ""));
  if (!loaded) return fail(404, "非公開テスト注文を確認できません。");
  try {
    const payment = await verifyPrivateDemoPaidSession(loaded.order, input.sessionId);
    const order = loaded.order;
    const orderDirectory = loaded.directory;
    const stagingDb = await import("@/lib/private-staging-demo-db");
    await stagingDb.markPrivateStagingTestPaid(order.orderId, order.stripeCheckoutSessionId);
    await writeJsonOnce(join(orderDirectory, "payment-verification.json"), {
      schema: "amuhon-private-demo-payment-verification/v1",
      orderId: order.orderId,
      stripeCheckoutSessionId: order.stripeCheckoutSessionId,
      livemode: false,
      paymentStatus: "paid",
      currency: "jpy",
      amountYen: order.amountYen,
      createdAt: new Date(payment.created * 1000).toISOString(),
      paymentIntentPresent: payment.paymentIntentPresent,
      externalNotificationsSent: false,
      stagingDatabaseUsed: true,
    });
    const texts = await resolveOrderSourceText(order, origin);
    try {
      await access(join(orderDirectory, "body.pdf"));
      const bodyBytes = await readFile(join(orderDirectory, "body.pdf"));
      const bodyRecord = JSON.parse(await readFile(join(orderDirectory, "body-verification.json"), "utf8")) as Record<string, unknown>;
      const existingValidation = await validateBodyPdf(bodyBytes);
      if (bodyRecord.orderId !== order.orderId || bodyRecord.pageCount !== existingValidation.pageCount ||
          existingValidation.pageCount !== order.pageCount || bodyRecord.bodyPdfSha256 !== existingValidation.sha256 ||
          JSON.stringify(bodyRecord.sourceSha256ByWork) !== JSON.stringify(order.sources.map((source) => ({ workId: source.id, sourceSha256: source.sourceSha256 })))) {
        return fail(409, "既存の本文と検証記録が一致しません。既存ファイルを保全して停止しました。");
      }
      return Response.json({
        ok: true,
        orderId: order.orderId,
        book: order.book,
        pageCount: existingValidation.pageCount,
        outputDirectory: `tmp/private-demo-orders/${order.orderId}`,
      }, { headers: { "Cache-Control": "no-store" } });
    } catch (error) {
      if (!(error && typeof error === "object" && "code" in error && error.code === "ENOENT")) throw error;
    }
    const result = await renderLocalFinalBodyPdf(order.book, order.pageCount, {
      developmentRenderUrl: `${origin}/final`,
      preloadedWorks: texts,
      blockExternalRequests: true,
      requireRubyNodes: true,
    });
    assertOrderAssetSize(result.pdfBytes.byteLength, "本文PDF");
    assertDeclaredPdfPageCount(result.pageCount, order.pageCount);
    const validation = await validateBodyPdf(result.pdfBytes);
    if (validation.pageCount !== 28) return fail(422, "本文PDFのページ数が指定の28ページと一致しません。");
    const bodyAsset = await writeBytesOnce(join(orderDirectory, "body.pdf"), result.pdfBytes);
    await writeJsonOnce(join(orderDirectory, "body-verification.json"), {
      schema: "amuhon-private-demo-body-verification/v1",
      orderId: order.orderId,
      sourceSha256ByWork: order.sources.map((source) => ({ workId: source.id, sourceSha256: source.sourceSha256 })),
      bodyPdfSha256: bodyAsset.sha256,
      byteLength: bodyAsset.byteLength,
      pageCount: validation.pageCount,
      pageSize: "A6 portrait",
      sourceOrder: order.sources.map((source) => source.title),
      externallyFetchedAtRender: false,
    });
    return Response.json({
      ok: true,
      orderId: order.orderId,
      book: order.book,
      pageCount: validation.pageCount,
      outputDirectory: `tmp/private-demo-orders/${order.orderId}`,
    }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    if (error instanceof Error && error.message === "private_demo_payment_not_verified") return fail(409, "Stripeテスト決済が完了していません。");
    if (error instanceof Error && error.message === "private_demo_existing_asset_conflict") return fail(409, "既存の出力と今回の内容が異なります。既存ファイルを保全して停止しました。");
    return fail(502, "本文PDFまたは出典照合を完了できませんでした。既存出力は上書きしていません。");
  }
}
