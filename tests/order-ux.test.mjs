import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const source = (path) => readFile(new URL(path, import.meta.url), "utf8");

test("the final review presents composition and order action without buyer-facing print exports", async () => {
  const finalPage = await source("../app/final/page.tsx");

  assert.match(finalPage, /本の完成を確認/);
  assert.match(finalPage, /submissionPageCount/);
  assert.match(finalPage, /仕上がりページ数/);
  assert.match(finalPage, /収録作品（この順番）/);
  assert.match(finalPage, /表紙を確認・変更/);
  assert.match(finalPage, /注文内容を確認する/);
  assert.match(finalPage, /<CoverFrontPreview/);
  assert.match(finalPage, /onClick=\{openOrder\}/);
  assert.doesNotMatch(finalPage, /window\.print\(|本のデータを手元で確認・用意する|本文データを保存|表紙データを保存|開発者向け：/);
  assert.doesNotMatch(finalPage, /印刷用データを保存（任意）/);
  assert.match(finalPage, /次の画面で価格/);
  assert.doesNotMatch(finalPage, /欧文の実測|目標1em/);
  assert.match(finalPage, /data-latin-spacing-max-gap-error-px/);
  assert.equal(finalPage.match(/onClick=\{openOrder\}/g)?.length, 1);
});

test("order review returns to final and shows server-confirmed price without persisting customer fields", async () => {
  const [orderPage, createPage, coverPage] = await Promise.all([
    source("../app/order/page.tsx"),
    source("../app/create/page.tsx"),
    source("../app/cover/page.tsx"),
  ]);

  assert.match(orderPage, /href="\/final"[^>]*>完成した本の確認に戻る/);
  assert.match(orderPage, /ORDER_FLOW_STEPS = \["本の確認", "配送先", "価格確定", "決済"\]/);
  assert.match(orderPage, /価格：\{priceLabel\}/);
  assert.match(orderPage, /checkoutSummary\?\.filesVerified && Number\.isSafeInteger\(checkoutSummary\.quotedAmountYen\)/);
  assert.match(orderPage, /確認中（本の内容を確認後に確定）/);
  assert.match(orderPage, /<details[\s\S]{0,180}開発者向け診断情報/);
  assert.doesNotMatch(orderPage, /注文ID：|checkoutState|TUSで一時アップロード中/);
  assert.match(orderPage, /checkoutSummary\?\.canCheckout/);
  assert.doesNotMatch(orderPage, /入稿ファイルの準備方法|保存したファイルを選ぶ/);
  assert.doesNotMatch(orderPage, /すでに作成した本のデータを使う|本文PDFと見開きカバーを自動生成|本を生成して確認/);
  assert.match(orderPage, /仕上がりと価格を確認する/);
  assert.match(orderPage, /checked=\{accepted\}/);
  assert.match(coverPage, /worksKey === bookLayoutKey\(book\)/);
  assert.match(orderPage, /open=\{!AUTO_FILE_GENERATION_ENABLED\}/);
  assert.match(orderPage, /本文のデータ（PDF）/);
  assert.match(orderPage, /api\/orders\/\$\{encodeURIComponent\(draft\.id\)\}\/checkout/);
  assert.doesNotMatch(orderPage, /localStorage\.(?:setItem|getItem)\([^)]*customer/i);
  assert.match(orderPage, /入力中の配送先情報はブラウザーへ保存しません/);
  assert.match(createPage, /if \(!flushDraft\(\{ \.\.\.draft, works: selectedWorks \}\)\) return;\s*router\.push\("\/cover"\)/);
  assert.match(coverPage, /if \(!flushDraft\(normalizedDraft\)\) return false/);
  assert.match(coverPage, /function handleSave\(\) \{\s*if \(!saveCoverSettings\(\)\) return;[\s\S]*?router\.push\("\/final"\)/);
  assert.match(coverPage, /<CoverSpreadPreview/);
  assert.match(coverPage, /rendererInternalMode && <button/);
  assert.match(orderPage, /if \(!AUTO_FILE_GENERATION_ENABLED && !SERVER_PREPRINT\)/);
  assert.match(orderPage, /オンライン注文を準備しています/);
  assert.doesNotMatch(orderPage, /保存したファイルを選ぶ/);
  assert.match(orderPage, /currentBook = loadBookData\(\);[\s\S]*?setBook\(currentBook\)/);
});

test("the review and order steps remain usable on narrow screens", async () => {
  const [finalPage, orderPage] = await Promise.all([
    source("../app/final/page.tsx"),
    source("../app/order/page.tsx"),
  ]);

  assert.match(finalPage, /w-full break-words rounded-xl[\s\S]*注文内容を確認する/);
  assert.match(finalPage, /sm:grid-cols-\[minmax\(0,1fr\)_auto\]/);
  assert.match(orderPage, /grid grid-cols-4 gap-1\.5[\s\S]*sm:text-sm/);
  assert.match(orderPage, /min-h-12 w-full[\s\S]*sm:w-auto/);
  assert.match(orderPage, /break-words/);
});
