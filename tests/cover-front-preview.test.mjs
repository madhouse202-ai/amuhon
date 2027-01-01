import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { calculateCoverLayout } from "../lib/production.ts";
import { getFrontCoverSourceRect } from "../lib/cover-renderer.ts";

const source = (path) => readFile(new URL(path, import.meta.url), "utf8");

test("front cover preview crops the print PNG trim panel without changing print dimensions", () => {
  const layout = calculateCoverLayout(72);
  assert.ok(layout);
  assert.equal(layout.pixelWidth, 3043);
  assert.equal(layout.pixelHeight, 2122);

  const crop = getFrontCoverSourceRect(layout, layout.pixelWidth, layout.pixelHeight);
  assert.ok(Math.abs(crop.x - (3 / layout.coverWidthMm * layout.pixelWidth)) < 0.001);
  assert.ok(Math.abs(crop.y - (3 / layout.coverHeightMm * layout.pixelHeight)) < 0.001);
  assert.ok(Math.abs(crop.width - (105 / layout.coverWidthMm * layout.pixelWidth)) < 0.001);
  assert.ok(Math.abs(crop.height - (148 / layout.coverHeightMm * layout.pixelHeight)) < 0.001);
});

test("botanical cover option uses the shared spread renderer and reports its source resolution", async () => {
  const [cover, final, renderer] = await Promise.all([
    source("../app/cover/page.tsx"),
    source("../app/final/page.tsx"),
    source("../lib/cover-renderer.ts"),
  ]);
  assert.match(cover, /coverStyle: "botanical"/);
  assert.match(cover, /\/covers\/botanical-letterpress\.png/);
  assert.match(cover, /断裁線から3mm内側/);
  assert.match(cover, /約191dpi/);
  assert.match(final, /data\.coverStyle === "botanical" \? "植物版画"/);
  assert.match(renderer, /drawBotanicalPanel\(context, botanicalArtwork/);
  assert.match(renderer, /BOTANICAL_PANEL_RESOLUTION_DPI/);
  assert.match(renderer, /const safeWidth = trimWidth - BOTANICAL_SAFE_INSET_MM \* 2/);
  assert.match(renderer, /const safeHeight = trimHeight - BOTANICAL_SAFE_INSET_MM \* 2/);
  assert.match(renderer, /context\.drawImage\(\s*image,\s*sourceX,\s*0,\s*sourceWidth,\s*BOTANICAL_IMAGE_HEIGHT,/);
});

test("buyer cover editing uses a screen-sized spread; print cover generation is renderer-only", async () => {
  const [cover, final, preview, renderer] = await Promise.all([
    source("../app/cover/page.tsx"),
    source("../app/final/page.tsx"),
    source("../app/cover-spread-preview.tsx"),
    source("../lib/cover-renderer.ts"),
  ]);
  const printRenderer = await source("../lib/print-cover-renderer.ts");
  assert.match(cover, /<CoverSpreadPreview/);
  assert.match(final, /<CoverFrontPreview/);
  assert.match(preview, /createSpreadCoverPreviewBlob/);
  assert.match(renderer, /renderSpreadCoverPng\(book, bodyPdfPageCount, true, 96\)/);
  assert.match(printRenderer, /BOOK_PRODUCTION\.dpi/);
  assert.match(cover, /rendererInternalMode && <button/);
  assert.match(cover, /await import\("@\/lib\/print-cover-renderer"\)/);
  assert.doesNotMatch(cover, /import \{ createSpreadCoverPngBlob \} from/);
});

test("final cover page renders the selected design with the shared cover renderer", async () => {
  const final = await source("../app/final/page.tsx");
  const front = await source("../app/cover-front-preview.tsx");
  const coverPageStart = final.indexOf("function CoverPage(");
  const commonPageStart = final.indexOf("function VerticalPage(", coverPageStart);
  const coverPage = coverPageStart >= 0 && commonPageStart > coverPageStart
    ? final.slice(coverPageStart, commonPageStart)
    : "";
  assert.match(coverPage, /<CoverFrontPreview/u);
  assert.match(coverPage, /title=\{data\.title\}/u);
  assert.match(coverPage, /editor=\{data\.editor\}/u);
  assert.match(coverPage, /coverStyle=\{data\.coverStyle\}/u);
  assert.match(coverPage, /coverColor=\{data\.coverColor\}/u);
  assert.match(coverPage, /pageCount=\{pageCount\}/u);
  assert.match(coverPage, /data-selected-cover-style=\{data\.coverStyle\}/u);
  assert.match(front, /data-cover-preview-ready=\{currentPreview\?\.url \? "true" : "false"\}/u);
});

test("cover preview is always available and survives title/editor edits without trusting a stale work list", async () => {
  const [cover, preview] = await Promise.all([
    source("../app/cover/page.tsx"),
    source("../app/cover-spread-preview.tsx"),
  ]);
  assert.match(cover, /PREVIEW_ONLY_BODY_PAGE_COUNT = 80/);
  assert.match(cover, /storedPageCountMatchesWorks\(coverPageCount\.worksKey, currentBook\)/);
  assert.match(cover, /const previewBodyPageCount = confirmedBodyPageCount \?\? PREVIEW_ONLY_BODY_PAGE_COUNT/);
  assert.match(cover, /<CoverSpreadPreview[\s\S]*?pageCount=\{previewBodyPageCount\}/);
  assert.match(cover, /背幅はプレビュー用の仮設定/);
  assert.match(cover, /confirmedBodyPageCount === null/);
  assert.match(preview, /JSON\.stringify\(\[title, coverTitle, editor, coverStyle, coverColor, pageCount\]\)/);
  assert.match(preview, /createSpreadCoverPreviewBlob\(\{ title, coverTitle, editor, coverStyle, coverColor \}, pageCount\)/);
  assert.match(preview, /alt="表表紙・背表紙・裏表紙の全体プレビュー"/);
  assert.match(preview, /PREVIEW_RENDER_DEBOUNCE_MS = 160/);
  assert.match(preview, /aria-busy=\{!current\}/);
  assert.match(preview, /preview\?\.url && !current/);
});

test("front cover preview debounces typing and keeps the last rendered cover stable while updating", async () => {
  const front = await source("../app/cover-front-preview.tsx");
  assert.match(front, /PREVIEW_RENDER_DEBOUNCE_MS = 160/);
  assert.match(front, /aria-busy=\{!currentPreview\}/);
  assert.match(front, /preview\?\.url && !currentPreview/);
  assert.match(front, /previewUrlsRef/);
});
