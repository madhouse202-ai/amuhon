import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { isLegacyBuyerAssetFlowEnabled } from "../lib/order-production-gate.ts";

const read = (path) => readFile(new URL(path, import.meta.url), "utf8");

test("buyer screens do not expose print downloads and production checkout remains closed", async () => {
  const [finalPage, coverPage, orderPage, orderRoute, checkoutRoute] = await Promise.all([
    read("../app/final/page.tsx"),
    read("../app/cover/page.tsx"),
    read("../app/order/page.tsx"),
    read("../app/api/orders/route.ts"),
    read("../app/api/orders/[id]/checkout/route.ts"),
  ]);

  assert.doesNotMatch(finalPage, /window\.print\(|本文データを保存|表紙データを保存|開発者向け：/);
  assert.match(finalPage, /process\.env\.NODE_ENV === "development" && process\.env\.NEXT_PUBLIC_AMUHON_PRIVATE_TEST_MODE === "true"/);
  assert.match(finalPage, /\/api\/dev\/final-preview-pdf/);
  assert.match(coverPage, /rendererInternalMode && <button/);
  const closed = orderPage.indexOf("if (!AUTO_FILE_GENERATION_ENABLED && !SERVER_PREPRINT)");
  const end = orderPage.indexOf("function updateCustomer",closed);
  assert.ok(closed >= 0 && end > closed);
  assert.doesNotMatch(orderPage.slice(closed,end), /type="file"/);
  assert.equal(isLegacyBuyerAssetFlowEnabled({ NODE_ENV: "production" }), false);
  assert.equal(isLegacyBuyerAssetFlowEnabled({ NODE_ENV: "development" }), true);
  assert.match(orderRoute, /if \(!paymentOperationEnabled\("order"\) \|\| \(!isLegacyBuyerAssetFlowEnabled\(\) && !preprintEnabled\(\)\)\)[\s\S]{0,80}return errorResponse/);
  assert.match(checkoutRoute, /if \(!isLegacyBuyerAssetFlowEnabled\(\) && !preprintEnabled\(\)\) return fail/);
});

test("local Chromium PDF APIs require the development localhost origin", async () => {
  const [bodyPdf, previewPdf, font] = await Promise.all([
    read("../app/api/dev/order-pdf/route.ts"),
    read("../app/api/dev/final-preview-pdf/route.ts"),
    read("../app/api/dev/final-typography-font/route.ts"),
  ]);
  assert.match(bodyPdf, /process\.env\.NODE_ENV !== "development"/);
  assert.match(bodyPdf, /inspectLocalDevelopmentOrigin\(request, "\/api\/dev\/order-pdf"\)/);
  assert.match(bodyPdf, /localRequest\.failureCode !== null/);
  assert.match(previewPdf, /isDevelopmentLoopbackSameOriginRequest\(request\)/);
  assert.doesNotMatch(previewPdf, /http:\/\/localhost:3000/u);
  assert.match(font, /isDevelopmentLoopbackSameOriginRequest\(request\)/);
});
