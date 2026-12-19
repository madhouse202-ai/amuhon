import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import {
  FINAL_PRELOADED_WORKS_SESSION_KEY,
  FINAL_TYPOGRAPHY_SESSION_KEY,
  NOTO_SERIF_JP_FONT_FAMILY,
  NOTO_SERIF_JP_UNAVAILABLE_MESSAGE,
  isFinalBodyTypography,
  parseFinalPreviewWorkTexts,
  parseFinalTypographyPreviewRequest,
} from "../lib/final-typography-preview.ts";
import { isNotoSerifJpFontFamily, isNotoSerifJpRenderedFont } from "../lib/noto-serif-jp-preview.ts";
import { isDevelopmentLoopbackSameOriginRequest } from "../lib/local-dev-same-origin.ts";
import {
  LOCAL_FINAL_PDF_NOTO_INSPECTION_KINDS,
  LOCAL_FINAL_PDF_DIAGNOSTIC_CODES,
  classifyNotoFontUsageFailure,
  collectNotoSourceTextNodeTargets,
  createNotoFallbackTextNodeSample,
  hasNotoInspectionGlyphText,
  runLocalFinalPdfDiagnosticStage,
} from "../lib/local-final-pdf.ts";

const book = {
  works: [{
    id: "work-1",
    title: "蜜柑",
    author: "芥川龍之介",
    cardUrl: "https://www.aozora.gr.jp/cards/000879/card430.html",
    textUrl: "https://www.aozora.gr.jp/cards/000879/files/430_ruby_173.zip",
    xhtmlUrl: "https://www.aozora.gr.jp/cards/000879/files/430_19793.html",
  }],
  title: "試作本",
  editor: "編者",
  coverStyle: "classic",
  coverColor: "red",
};

test("preview request accepts only the two fixed modes and exact selected-work text", () => {
  assert.equal(isFinalBodyTypography("serif"), true);
  assert.equal(isFinalBodyTypography("noto-serif-jp"), true);
  assert.equal(isFinalBodyTypography("https://example.com"), false);
  assert.equal(isFinalBodyTypography("custom-css"), false);

  const works = [{ id: "work-1", title: "蜜柑", author: "芥川龍之介", text: "不思議な｜文字《もじ》" }];
  assert.deepEqual(parseFinalPreviewWorkTexts(works, book), works);
  assert.equal(parseFinalPreviewWorkTexts([{ ...works[0], id: "another-work" }], book), null);
  assert.equal(parseFinalPreviewWorkTexts([{ ...works[0], title: "別の作品" }], book), null);
  assert.equal(parseFinalPreviewWorkTexts([{ ...works[0], text: " " }], book), null);
  assert.equal(parseFinalPreviewWorkTexts([{ ...works[0], text: "あ".repeat(4_000_001) }], book), null);

  const request = parseFinalTypographyPreviewRequest({
    book,
    bodyPdfPageCount: 24,
    bodyTypography: "noto-serif-jp",
    works,
  });
  assert.equal(request?.bodyTypography, "noto-serif-jp");
  assert.equal(request?.works[0].text, works[0].text);
  assert.equal(parseFinalTypographyPreviewRequest({ book, bodyPdfPageCount: 24, bodyTypography: "noto-serif-jp", works: [] }), null);
  assert.equal(parseFinalTypographyPreviewRequest({ book, bodyPdfPageCount: 24, bodyTypography: "custom-css", works }), null);
});

test("Noto Serif JP family matching accepts Chromium's quoted FontFace.family value only", () => {
  assert.equal(isNotoSerifJpFontFamily("Noto Serif JP"), true);
  assert.equal(isNotoSerifJpFontFamily('"Noto Serif JP"'), true);
  assert.equal(isNotoSerifJpFontFamily("'Noto Serif JP'"), true);
  assert.equal(isNotoSerifJpFontFamily('"Noto Serif CJK JP"'), true);
  assert.equal(isNotoSerifJpFontFamily('"Noto Serif JP Other"'), false);
  assert.equal(isNotoSerifJpFontFamily("Noto Serif CJK SC"), false);
  assert.equal(isNotoSerifJpFontFamily("serif"), false);
});

test("rendered-font allowlist accepts only the custom JP CJK font aliases", () => {
  assert.equal(isNotoSerifJpRenderedFont({ familyName: "Noto Serif CJK JP", isCustomFont: true }), true);
  assert.equal(isNotoSerifJpRenderedFont({ postScriptName: "NotoSerifCJKjp-Regular", isCustomFont: true }), true);
  assert.equal(isNotoSerifJpRenderedFont({ familyName: "Noto Serif JP", isCustomFont: true }), false);
  assert.equal(isNotoSerifJpRenderedFont({ familyName: "Noto Serif CJK SC", isCustomFont: true }), false);
  assert.equal(isNotoSerifJpRenderedFont({ postScriptName: "NotoSerifCJKjp-RegularAlt", isCustomFont: true }), false);
  assert.equal(isNotoSerifJpRenderedFont({ postScriptName: "NotoSerifJP-Regular", isCustomFont: true }), false);
  assert.equal(isNotoSerifJpRenderedFont({ familyName: "Noto Serif CJK JP", isCustomFont: false }), false);
});

test("Noto usage inspection reports readiness, empty targets, empty CDP reports, and fallback separately", () => {
  const counts = {
    glyphTextColumnCount: 1,
    inspectedNodeCount: 1,
    emptyFontReportCount: 0,
    fallbackFontNodeCount: 0,
  };
  assert.equal(
    classifyNotoFontUsageFailure(false, counts),
    "NOTO_FONT_READINESS_FAILURE",
  );
  assert.equal(
    classifyNotoFontUsageFailure(true, { ...counts, glyphTextColumnCount: 0 }),
    "NOTO_BODY_COLUMNS_EMPTY_FAILURE",
  );
  assert.equal(
    classifyNotoFontUsageFailure(true, { ...counts, emptyFontReportCount: 1 }),
    "NOTO_CDP_FONTS_EMPTY_FAILURE",
  );
  assert.equal(
    classifyNotoFontUsageFailure(true, { ...counts, fallbackFontNodeCount: 1 }),
    "NOTO_FALLBACK_FONT_FAILURE",
  );
  assert.equal(classifyNotoFontUsageFailure(true, counts), null);
});

test("empty text is excluded, but a missing report for inspected glyph text remains fatal", async () => {
  assert.equal(hasNotoInspectionGlyphText(" \u200b\ufeff\n"), false);
  assert.equal(hasNotoInspectionGlyphText("出典一覧"), true);
  assert.deepEqual(LOCAL_FINAL_PDF_NOTO_INSPECTION_KINDS, [
    "column", "body-cell", "ruby", "title", "toc", "colophon", "page-number", "sources", "editor-note-heading",
  ]);

  const renderer = await readFile(new URL("../lib/local-final-pdf.ts", import.meta.url), "utf8");
  assert.match(renderer, /\.filter\(\(target\) => target\.kind !== "sources" && hasGlyphText\(target\.text\)\)/);
  assert.match(renderer, /emptyFontReportCountByKind\[target\.kind\] \+= 1/);
  assert.match(renderer, /DOM\.scrollIntoViewIfNeeded/);
  assert.match(renderer, /await page\.emulateMedia\(\{ media: "print" \}\)/);
  assert.match(renderer, /requestAnimationFrame\(\(\) => requestAnimationFrame\(\(\) => resolve\(\)\)\)/);

  const reportableGlyphCounts = {
    glyphTextColumnCount: 1,
    inspectedNodeCount: 1,
    emptyFontReportCount: 0,
    fallbackFontNodeCount: 0,
  };
  assert.equal(classifyNotoFontUsageFailure(true, reportableGlyphCounts), null);
  assert.equal(classifyNotoFontUsageFailure(true, { ...reportableGlyphCounts, emptyFontReportCount: 1 }),
    "NOTO_CDP_FONTS_EMPTY_FAILURE");
});

test("Noto fallback samples expose bounded code points and safe font metadata, never source text", () => {
  const privateLookingText = "注文者@example.test 不思議な𠮷｜文字《もじ》";
  const sample = createNotoFallbackTextNodeSample({
    kind: "ruby",
    columnIndex: 17,
    text: privateLookingText,
    computedFontFamily: '"Noto Serif JP", serif',
    fallbackFonts: [
      { familyName: "Fallback Font", glyphCount: 2 },
      { familyName: "C:\\private\\font.ttf", glyphCount: 0 },
    ],
    observedBy: [
      { kind: "column", index: 17, columnIndex: 17 },
      { kind: "ruby", index: 5, columnIndex: 17 },
    ],
  });

  assert.equal(sample.kind, "ruby");
  assert.equal(sample.columnIndex, 17);
  assert.deepEqual(sample.categories, ["kanji", "other", "hiragana"]);
  assert.equal(sample.cssFamilyIncludesNoto, true);
  assert.equal(sample.computedFontFamily.includes("C:"), false);
  assert.deepEqual(sample.fallbackFonts, [{ family: "Fallback Font", glyphCount: 2 }]);
  assert.deepEqual(sample.codePoints.slice(0, 3), ["U+6CE8", "U+6587", "U+8005"]);
  assert.equal(JSON.stringify(sample).includes(privateLookingText), false);
  assert.equal(JSON.stringify(sample).includes("@example.test"), false);

  const longSample = createNotoFallbackTextNodeSample({
    kind: "body-cell",
    columnIndex: 0,
    text: "漢".repeat(20),
    computedFontFamily: null,
    fallbackFonts: [{ familyName: "Other".repeat(20), glyphCount: 4 }],
    observedBy: [],
  });
  assert.equal(longSample.codePoints.length, 12);
  assert.equal(longSample.codePointCount, 20);
  assert.equal(longSample.truncated, true);
  assert.equal(longSample.cssFamilyIncludesNoto, null);
  assert.ok(longSample.computedFontFamily.length <= 64);
  assert.ok(longSample.fallbackFonts[0].family.length <= 64);
});

test("local PDF diagnostic stages emit only fixed start, success, and failure codes", async () => {
  const events = [];
  const codes = {
    start: LOCAL_FINAL_PDF_DIAGNOSTIC_CODES.chromiumStart,
    success: LOCAL_FINAL_PDF_DIAGNOSTIC_CODES.chromiumSuccess,
    failure: LOCAL_FINAL_PDF_DIAGNOSTIC_CODES.chromiumFailure,
  };

  assert.equal(await runLocalFinalPdfDiagnosticStage((code) => events.push(code), codes, async () => "ok"), "ok");
  assert.deepEqual(events, [codes.start, codes.success]);
  assert.equal(await runLocalFinalPdfDiagnosticStage(() => { throw new Error("diagnostic_callback_failed"); }, codes, async () => "unchanged"), "unchanged");

  events.length = 0;
  await assert.rejects(
    runLocalFinalPdfDiagnosticStage((code) => events.push(code), codes, async () => {
      throw new Error("do-not-log-this-detail");
    }),
    /do-not-log-this-detail/,
  );
  assert.deepEqual(events, [codes.start, codes.failure]);
  assert.equal(Object.values(LOCAL_FINAL_PDF_DIAGNOSTIC_CODES).some((code) => code.includes("do-not-log-this-detail")), false);

  const expectedStages = [
    "REQUEST_VALIDATION_START", "REQUEST_VALIDATION_SUCCESS", "REQUEST_VALIDATION_FAILURE",
    "CHROMIUM_START", "CHROMIUM_SUCCESS", "CHROMIUM_FAILURE",
    "PAGE_NAVIGATION_START", "PAGE_NAVIGATION_SUCCESS", "PAGE_NAVIGATION_FAILURE",
    "BODY_HANDOFF_SETUP_START", "BODY_HANDOFF_SETUP_SUCCESS", "BODY_HANDOFF_SETUP_FAILURE",
    "BODY_HANDOFF_VERIFY_START", "BODY_HANDOFF_VERIFY_SUCCESS", "BODY_HANDOFF_VERIFY_FAILURE",
    "LAYOUT_WAIT_START", "LAYOUT_WAIT_SUCCESS", "LAYOUT_WAIT_FAILURE",
    "LAYOUT_WAIT_TIMEOUT_FAILURE", "LAYOUT_NOTO_ALERT_FAILURE",
    "LAYOUT_WORK_TEXT_ALERT_FAILURE", "LAYOUT_SNAPSHOT_ALERT_FAILURE",
    "LAYOUT_EMPTY_BOOK_ALERT_FAILURE", "LAYOUT_PAGE_COUNT_RANGE_ALERT_FAILURE",
    "LAYOUT_MAIN_SCREEN_ALERT_FAILURE", "LAYOUT_TYPOGRAPHY_CONTROL_ALERT_FAILURE",
    "LAYOUT_OTHER_SCREEN_ALERT_FAILURE",
    "LAYOUT_PAGE_COUNT_FAILURE", "LAYOUT_SHEET_COUNT_FAILURE",
    "LAYOUT_RUBY_FAILURE", "LAYOUT_BODY_LAYOUT_FAILURE",
    "LAYOUT_BODY_COLUMN_COUNT_FAILURE", "LAYOUT_BODY_ADVANCE_FAILURE",
    "LAYOUT_BODY_WRITING_MODE_FAILURE", "LAYOUT_BODY_TEXT_ORIENTATION_FAILURE",
    "LAYOUT_BODY_TYPOGRAPHY_FAILURE",
    "AOZORA_REQUEST_OBSERVED", "AOZORA_REQUEST_FAILED_OBSERVED", "AOZORA_HTTP_ERROR_OBSERVED",
    "BROWSER_PAGE_ERROR_OBSERVED", "BROWSER_CONSOLE_ERROR_OBSERVED",
    "NOTO_USAGE_CHECK_START", "NOTO_USAGE_CHECK_SUCCESS", "NOTO_USAGE_CHECK_FAILURE",
    "NOTO_FONT_READINESS_SUCCESS", "NOTO_FONT_READINESS_FAILURE",
    "NOTO_BODY_COLUMNS_EMPTY_FAILURE", "NOTO_CDP_FONTS_EMPTY_FAILURE",
    "NOTO_FALLBACK_FONT_FAILURE", "NOTO_CHECK_EXCEPTION_FAILURE", "PDF_RENDER_DEADLINE_FAILURE",
    "PDF_GENERATION_START", "PDF_GENERATION_SUCCESS", "PDF_GENERATION_FAILURE",
    "A6_PAGE_COUNT_VALIDATION_START", "A6_PAGE_COUNT_VALIDATION_SUCCESS", "A6_PAGE_COUNT_VALIDATION_FAILURE",
  ];
  const route = await readFile(new URL("../app/api/dev/final-preview-pdf/route.ts", import.meta.url), "utf8");
  const renderer = await readFile(new URL("../lib/local-final-pdf.ts", import.meta.url), "utf8");
  for (const stage of expectedStages) {
    assert.ok(route.includes(stage) || renderer.includes(stage), `missing fixed diagnostic code: ${stage}`);
  }
  assert.match(route, /console\.info\(`\[final-preview-pdf\] \$\{code\}`\)/);
  assert.match(route, /diagnosticCode/);
  assert.match(route, /const body = \{\s*error: message,\s*diagnosticCode,/s);
  assert.match(route, /diagnosticCounts: safeNotoDiagnosticCounts\(diagnosticCounts\)/);
  assert.match(route, /rendererFailureCode === null/);
  assert.doesNotMatch(route, /NOTO_SERIF_JP_UNAVAILABLE_MESSAGE,\s*503/);
  assert.doesNotMatch(route, /JSON\.stringify\(error\)|error\.stack|\$\{error\.message\}/);
  assert.match(renderer, /page\.on\("pageerror",/);
  assert.match(renderer, /page\.on\("console",/);
  assert.match(renderer, /page\.on\("request",/);
  assert.match(renderer, /page\.on\("requestfailed",/);
  assert.match(renderer, /page\.on\("response",/);
  assert.match(renderer, /new URL\(request\.url\(\)\)\.pathname/);
  assert.match(renderer, /page\.evaluate\(\(\) => \[\.\.\.document\.querySelectorAll\('\[role="alert"\]'\)\]/);
  assert.doesNotMatch(renderer, /page\.locator\('\[role="alert"\]'\)/);
  assert.doesNotMatch(renderer, /console\.(?:log|info|error)\([^\n]*(?:message\.text|request\.url|error\.message)/);
  assert.match(renderer, /selector: "\.body-content > div"/);
  assert.match(renderer, /selector: "\[data-noto-inspection-kind\]"/);
  assert.match(renderer, /fallbackLayoutTextRootCount/);
  assert.match(renderer, /const targets = await page\.evaluate/);
  assert.match(renderer, /CSS\.getPlatformFontsForNode/);
  assert.match(renderer, /representativeCellIndexes:\s*\[\.\.\.new Set\(Object\.values\(categoryIndexes\)/);
  assert.match(renderer, /DOM\.getDocument", \{ depth: -1, pierce: true \}/);
  assert.match(renderer, /node\.nodeType === 3/);
  assert.match(renderer, /uniqueFallbackTextNodeCount/);
  assert.match(renderer, /textNodesObservedByMultipleRoots/);
  assert.match(renderer, /createNotoFallbackTextNodeSample\(/);
  assert.match(renderer, /cssFamilyIncludesNoto/);
  assert.match(renderer, /NOTO_DIAGNOSTIC_DETAIL_LIMIT = 24/);
  assert.match(renderer, /maxLeafScan = 4096/);
  assert.match(renderer, /observedBy: next\.roots\.map/);
  assert.match(renderer, /fallbackFontNodeCount \+= 1/);
  assert.match(renderer, /inspectionTargetCountByKind\[target\.kind\] \+= 1/);
  assert.match(renderer, /await document\.fonts\.ready/);
  assert.match(renderer, /document\.fonts\.load\(/);
  assert.match(renderer, /document\.fonts\.check\(/);
  assert.match(renderer, /classifyNotoFontUsageFailure\(true, counts\)/);
  assert.match(renderer, /\.filter\(\(node\) => node\.nodeType === Node\.TEXT_NODE\)/);
  assert.match(renderer, /nonEmptyRubyIndexes/);
  assert.match(renderer, /representativeCellIndexes/);
  assert.match(renderer, /representativeRubyIndex/);
  assert.match(renderer, /notoInspectionExceptionFailure/);
  assert.match(renderer, /onNotoDiagnosticCounts/);
  assert.match(renderer, /onNotoDiagnosticDetails/);
  assert.match(route, /NOTO_DIAGNOSTIC_COUNTS/);
  assert.match(route, /diagnosticCounts/);
  assert.match(route, /diagnosticDetails: safeNotoDiagnosticDetails\(diagnosticDetails\)/);
  assert.match(route, /codePoints: sample\.codePoints\.slice\(0, 12\)\.filter/);
  assert.match(route, /rendererNotoDiagnosticDetails/);
  assert.doesNotMatch(route, /console\.(?:info|log|error)\([^\n]*(?:diagnosticDetails|fallbackTextNodes|codePoints|computedFontFamily)/);
  assert.doesNotMatch(route, /console\.(?:info|log|error)\([^\n]*(?:textContent|familyName|postScriptName|error\.message|request\.url)/);
  assert.match(renderer, /page\.pdf\(\{\s*preferCSSPageSize: true,\s*printBackground: true,\s*displayHeaderFooter: false,/s);
});

test("source-page text is accepted as a Noto usage inspection target", async () => {
  const [page, renderer, worker] = await Promise.all([
    readFile(new URL("../app/final/page.tsx", import.meta.url), "utf8"),
    readFile(new URL("../lib/local-final-pdf.ts", import.meta.url), "utf8"),
    readFile(new URL("../scripts/render-order-assets-worker.mjs", import.meta.url), "utf8"),
  ]);

  assert.match(page, /<section className="print-page print-sources-page relative"[^\n]*data-noto-inspection-kind=\{bodyTypography === "noto-serif-jp" \? "sources" : undefined\}/);
  assert.match(page, /<h2[^>]*>収録作品と出典<\/h2>/);
  assert.match(page, /<p[^>]*>本文・書誌情報：青空文庫公開カタログおよび各図書カード。<\/p>/);
  assert.match(renderer, /collectNotoSourceTextNodeTargets\(root as LocalFinalPdfCdpNode, sheetNodeIds\)/);
  assert.match(renderer, /sourceTextNodeTargets\.length !== targets\.sourceVisibleTextNodeCount/);
  assert.match(renderer, /kind: "sources"/);
  assert.match(worker, /sources_target_type=TEXT_NODE/);
  assert.match(renderer, /LocalFinalPdfNotoInspectionKind = [^;]*\| "sources"/);
  assert.match(renderer, /LOCAL_FINAL_PDF_NOTO_INSPECTION_KINDS\.includes\(kind\)/);
  assert.doesNotMatch(page, /<ol[^>]*data-noto-inspection-kind=\{bodyTypography === "noto-serif-jp" \? "sources"/);
});

test("source-page CDP inspection targets every non-empty descendant text node without returning text", () => {
  const tree = {
    nodeType: 9,
    children: [{
      nodeId: 10,
      nodeType: 1,
      attributes: ["class", "print-sheet"],
      children: [{
        nodeId: 11,
        nodeType: 1,
        attributes: ["data-noto-inspection-kind", "sources"],
        children: [
          { nodeId: 12, nodeType: 3, nodeValue: "収録作品と出典" },
          { nodeId: 13, nodeType: 3, nodeValue: "  \n" },
          { nodeId: 14, nodeType: 1, attributes: ["class", "source-item"], children: [
            { nodeId: 15, nodeType: 3, nodeValue: "著者：夏目漱石" },
            { nodeId: 16, nodeType: 1, attributes: ["data-noto-inspection-kind", "page-number"], children: [
              { nodeId: 17, nodeType: 3, nodeValue: "12" },
            ] },
          ] },
        ],
      }],
    }],
  };

  const targets = collectNotoSourceTextNodeTargets(tree, [10]);
  assert.deepEqual(targets.map(({ nodeId, index, sheetIndex, categories }) => ({ nodeId, index, sheetIndex, categories })), [
    { nodeId: 12, index: 0, sheetIndex: 0, categories: ["kanji", "hiragana"] },
    { nodeId: 15, index: 1, sheetIndex: 0, categories: ["kanji", "punctuation"] },
    { nodeId: 17, index: 2, sheetIndex: 0, categories: ["other"] },
  ]);
  assert.equal(JSON.stringify(targets).includes("夏目漱石"), false);
  assert.equal(LOCAL_FINAL_PDF_DIAGNOSTIC_CODES.notoSourcesTextTargetFailure, "NOTO_SOURCES_TEXT_TARGET_FAILURE");
  assert.equal(classifyNotoFontUsageFailure(true, {
    glyphTextColumnCount: 1,
    inspectedNodeCount: targets.length,
    emptyFontReportCount: 1,
    fallbackFontNodeCount: 0,
  }), "NOTO_CDP_FONTS_EMPTY_FAILURE");
  assert.equal(classifyNotoFontUsageFailure(true, {
    glyphTextColumnCount: 1,
    inspectedNodeCount: targets.length,
    emptyFontReportCount: 0,
    fallbackFontNodeCount: 1,
  }), "NOTO_FALLBACK_FONT_FAILURE");
});

test("buyer final screen omits developer typography controls while internal rendering keeps the serif default and strict checks", async () => {
  const [page, renderer, orderPage, oldOrderRoute] = await Promise.all([
    readFile(new URL("../app/final/page.tsx", import.meta.url), "utf8"),
    readFile(new URL("../lib/local-final-pdf.ts", import.meta.url), "utf8"),
    readFile(new URL("../app/order/page.tsx", import.meta.url), "utf8"),
    readFile(new URL("../app/api/dev/order-pdf/route.ts", import.meta.url), "utf8"),
  ]);
  assert.match(page, /useState<FinalBodyTypography>\("serif"\)/);
  assert.doesNotMatch(page, /開発用・本文書体検証|D版 Noto Serif JP|selectBodyTypography|saveTypographyPreviewPdf/);
  assert.match(page, /function isIsolatedPdfRenderer\(\): boolean[\s\S]*?__AMUHON_PDF_RENDERER_V1__/);
  assert.match(page, /const allowRendererSnapshot = process\.env\.NODE_ENV === "development" \|\| isIsolatedPdfRenderer\(\);[\s\S]*?if \(allowRendererSnapshot && previewSessionSnapshot === null\)[\s\S]*?sessionStorage\.removeItem\(FINAL_TYPOGRAPHY_SESSION_KEY\)/);
  assert.match(page, /if \(typographyRequest === "noto-serif-jp"\)/);
  assert.match(page, /bodyTypography === "noto-serif-jp" \? '\"Noto Serif JP\", serif' : "serif"/);
  assert.match(page, /function printFontFamily\(bodyTypography: FinalBodyTypography\)/);
  assert.match(page, /className="print-title-page__content"[\s\S]*?<div\s+data-noto-inspection-kind=\{bodyTypography === "noto-serif-jp" \? "title"/);
  assert.match(page, /data-noto-inspection-kind=\{bodyTypography === "noto-serif-jp" \? "editor-note-heading" : undefined\}/);
  assert.match(page, /<span data-noto-inspection-kind=\{bodyTypography === "noto-serif-jp" \? "toc" : undefined\}>[\s\S]*?\{work\.title\}/);
  assert.match(page, /<span\s+data-noto-inspection-kind=\{bodyTypography === "noto-serif-jp" \? "page-number" : undefined\}[\s\S]*?\{pageNumber\}/);
  assert.match(page, /className="print-colophon-page__content"[\s\S]*?<div data-noto-inspection-kind=\{bodyTypography === "noto-serif-jp" \? "colophon" : undefined\}>/);
  assert.match(page, /className="print-page__number"\s+data-noto-inspection-kind=\{bodyTypography === "noto-serif-jp" \? "page-number"/);
  assert.doesNotMatch(page, /className="print-toc-page__content"\s+data-noto-inspection-kind/);
  assert.doesNotMatch(page, /className="print-colophon-page__content"\s+data-noto-inspection-kind/);
  assert.match(page, /textCombineUpright: "all"/);
  assert.match(page, /bodyTypography=\{bodyTypography\}/);
  assert.match(page, /works\.map\(\(\{ id, title, author, text \}\)/);
  assert.match(page, /canPrint && process\.env\.NODE_ENV === "development" && process\.env\.NEXT_PUBLIC_AMUHON_PRIVATE_TEST_MODE === "true"[\s\S]*?<section[\s\S]*?ローカル確認PDFを生成（開発専用）/);
  assert.match(page, /fetch\("\/api\/dev\/final-preview-pdf", \{[\s\S]*?mode: "same-origin"[\s\S]*?credentials: "omit"/);
  assert.match(page, /mode: "same-origin"[\s\S]*?credentials: "omit"[\s\S]*?bodyPdfPageCount: submissionPageCount/);
  assert.match(page, /X-Body-Pdf-Page-Count[\s\S]*?pdf\.type !== "application\/pdf"/);
  assert.match(page, /diagnosticCode === "string" && \/\^\[A-Z0-9_\]\{1,64\}\$\/u\.test\(body\.diagnosticCode\)/);
  assert.doesNotMatch(page, /console\.log\(body\)|JSON\.stringify\(body\)/);
  assert.match(renderer, /bodyTypography = options\.bodyTypography \?\? "serif"/);
  assert.match(renderer, /CSS\.getPlatformFontsForNode/);
  assert.match(renderer, /columnCount !== 16/);
  assert.match(renderer, /advanceEm > 40 \+ 1e-8/);
  assert.match(renderer, /writingMode !== "vertical-rl"/);
  assert.match(orderPage, /fetch\("\/api\/dev\/order-pdf"/);
  assert.doesNotMatch(orderPage, /noto-serif-jp|FINAL_TYPOGRAPHY/);
  assert.match(oldOrderRoute, /renderLocalFinalBodyPdf\(input\.book, input\.bodyPdfPageCount, \{/);
});

test("font and PDF preview endpoints are fixed to local development and do not touch order services", async () => {
  const [fontRoute, previewRoute, fontClient, config, packageJson] = await Promise.all([
    readFile(new URL("../app/api/dev/final-typography-font/route.ts", import.meta.url), "utf8"),
    readFile(new URL("../app/api/dev/final-preview-pdf/route.ts", import.meta.url), "utf8"),
    readFile(new URL("../lib/noto-serif-jp-preview.ts", import.meta.url), "utf8"),
    readFile(new URL("../lib/final-typography-preview.ts", import.meta.url), "utf8"),
    readFile(new URL("../package.json", import.meta.url), "utf8"),
  ]);

  assert.match(fontRoute, /isDevelopmentLoopbackSameOriginRequest\(request\)/);
  assert.match(fontRoute, /"\.local-assets", "fonts", "NotoSerifCJKjp-Regular\.otf"/);
  assert.match(fontRoute, /createHash\("sha256"\)/);
  assert.match(fontRoute, /NOTO_SERIF_JP_FONT_SIZE_BYTES/);
  assert.match(fontRoute, /NOTO_SERIF_JP_FONT_SHA256/);
  assert.match(fontRoute, /bytes\.subarray\(0, 4\)\.toString\("ascii"\) !== "OTTO"/);
  assert.match(fontRoute, /"Content-Type": "font\/otf"/);
  assert.doesNotMatch(fontRoute, /request\.url.*font|process\.env\.[A-Z_]+_FONT_PATH/);
  assert.match(fontClient, /method: "POST"/);
  assert.match(fontClient, /new FontFace\(NOTO_SERIF_JP_FONT_FAMILY/);
  assert.match(fontClient, /face\.status !== "loaded"/);
  assert.match(fontClient, /throw new Error\(NOTO_SERIF_JP_UNAVAILABLE_MESSAGE\)/);

  assert.match(previewRoute, /isDevelopmentLoopbackSameOriginRequest\(request\)/);
  assert.doesNotMatch(previewRoute, /LOCAL_ORIGIN|localhost:3000/u);
  assert.match(previewRoute, /developmentRenderUrl: `\$\{request\.headers\.get\("origin"\)\}\/final`/);
  assert.match(previewRoute, /parseFinalTypographyPreviewRequest\(raw\)/);
  assert.match(previewRoute, /verifyNotoFontUsage: input\.bodyTypography === "noto-serif-jp"/);
  assert.match(previewRoute, /requireRubyNodes: true/);
  assert.doesNotMatch(previewRoute, /supabase|stripe|createOrder|Storage/i);
  assert.doesNotMatch(previewRoute, /new URL\(.*raw|request\.url.*render/);
  assert.match(config, new RegExp(FINAL_TYPOGRAPHY_SESSION_KEY));
  assert.match(config, new RegExp(FINAL_PRELOADED_WORKS_SESSION_KEY));
  assert.match(config, new RegExp(NOTO_SERIF_JP_FONT_FAMILY));
  assert.ok(NOTO_SERIF_JP_UNAVAILABLE_MESSAGE.includes(".local-assets\\fonts\\NotoSerifCJKjp-Regular.otf"));
  assert.ok(config.includes("D9854C7A8EF170B5A7932558856FD64EB8DE0B007CD823FED6F9F514AD2803D3"));
  assert.match(packageJson, /"test:final-typography-preview"/);
});

test("development font endpoint origin check accepts port 3001 only for the same loopback origin", () => {
  const allowed = new Request("http://127.0.0.1:3001/api/dev/final-typography-font", {
    method: "POST",
    headers: {
      origin: "http://127.0.0.1:3001",
      host: "127.0.0.1:3001",
      "sec-fetch-site": "same-origin",
    },
  });
  assert.equal(isDevelopmentLoopbackSameOriginRequest(allowed, { NODE_ENV: "development" }), true);

  const nextNormalizedUrl = new Request("http://localhost:3001/api/dev/final-typography-font", {
    method: "POST",
    headers: {
      origin: "http://127.0.0.1:3001",
      host: "127.0.0.1:3001",
      "sec-fetch-site": "same-origin",
    },
  });
  assert.equal(isDevelopmentLoopbackSameOriginRequest(nextNormalizedUrl, { NODE_ENV: "development" }), true);

  const allowedLocalhost = new Request("http://localhost:3001/api/dev/final-typography-font", {
    method: "POST",
    headers: { origin: "http://localhost:3001", host: "localhost:3001" },
  });
  assert.equal(isDevelopmentLoopbackSameOriginRequest(allowedLocalhost, { NODE_ENV: "development" }), true);

  const rejected = [
    new Request("http://127.0.0.1:3001/api/dev/final-typography-font", {
      method: "POST", headers: { origin: "http://localhost:3001", host: "127.0.0.1:3001" },
    }),
    new Request("http://192.0.2.1:3001/api/dev/final-typography-font", {
      method: "POST", headers: { origin: "http://192.0.2.1:3001", host: "192.0.2.1:3001" },
    }),
    new Request("https://127.0.0.1:3001/api/dev/final-typography-font", {
      method: "POST", headers: { origin: "https://127.0.0.1:3001", host: "127.0.0.1:3001" },
    }),
    new Request("http://127.0.0.1:3001/api/dev/final-typography-font", {
      method: "POST", headers: { origin: "http://127.0.0.1:3001", host: "localhost:3001" },
    }),
  ];
  for (const request of rejected) {
    assert.equal(isDevelopmentLoopbackSameOriginRequest(request, { NODE_ENV: "development" }), false);
  }
  assert.equal(isDevelopmentLoopbackSameOriginRequest(allowed, { NODE_ENV: "production" }), false);
  assert.equal(isDevelopmentLoopbackSameOriginRequest(new Request("http://localhost:3001/api/dev/final-typography-font", {
    method: "POST", headers: { origin: "http://127.0.0.1:3001", host: "127.0.0.1:3002" },
  }), { NODE_ENV: "development" }), false);
});
