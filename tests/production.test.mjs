import assert from "node:assert/strict";
import test from "node:test";
import {
  BOOK_PRODUCTION,
  addPngResolutionMetadata,
  assertPngPrintProperties,
  calculateCoverLayout,
  calculateSpineWidthMm,
  calculateSpineTextLayout,
  isSubmissionPageCount,
  padPerfectBindingBodyPageCount,
  readPngPrintProperties,
  CURRENT_BODY_LAYOUT_VERSION,
  LEGACY_BODY_LAYOUT_VERSION,
} from "../lib/production.ts";
import { bookLayoutKey } from "../lib/book.ts";

test("spine model matches all twelve supplied calculator measurements", () => {
  for (const [pages, expected, expectedCoverWidth] of [
    [20, 1.7, 217.7],
    [40, 2.9, 218.9],
    [50, 3.5, 219.5],
    [72, 4.82, 220.82],
    [100, 6.5, 222.5],
    [150, 9.5, 225.5],
    [200, 12.5, 228.5],
    [250, 15.5, 231.5],
    [300, 18.5, 234.5],
    [350, 21.5, 237.5],
    [400, 24.5, 240.5],
    [450, 27.5, 243.5],
    [500, 30.5, 246.5],
  ]) {
    assert.equal(calculateSpineWidthMm(pages), expected);
    const layout = calculateCoverLayout(pages);
    assert.ok(layout);
    assert.equal(layout.coverWidthMm, expectedCoverWidth);
    assert.equal(layout.coverHeightMm, 154);
    assert.equal(layout.pixelWidth, Math.round((216 + expected) * 350 / 25.4));
    assert.equal(layout.pixelHeight, Math.round(154 * 350 / 25.4));
  }
  const maximum = calculateCoverLayout(500);
  assert.deepEqual(
    [maximum?.spineWidthMm, maximum?.coverWidthMm, maximum?.coverHeightMm, maximum?.pixelWidth, maximum?.pixelHeight],
    [30.5, 246.5, 154, 3397, 2122],
  );
  assert.ok((maximum?.pixelWidth ?? Infinity) * (maximum?.pixelHeight ?? Infinity) < 10_000_000);
});

test("72-page cover uses the expected A6 spread pixels at 350dpi", () => {
  const layout = calculateCoverLayout(72);
  assert.ok(layout);
  assert.equal(layout.spineWidthMm, 4.82);
  assert.equal(layout.coverWidthMm, 220.82);
  assert.equal(layout.coverHeightMm, 154);
  assert.equal(layout.pixelWidth, 3043);
  assert.equal(layout.pixelHeight, 2122);
});

test("500-page cover keeps the 350dpi spread within the existing image safety limit", () => {
  const layout = calculateCoverLayout(500);
  assert.ok(layout);
  assert.equal(layout.spineWidthMm, 30.5);
  assert.equal(layout.coverWidthMm, 246.5);
  assert.equal(layout.coverHeightMm, 154);
  assert.equal(layout.pixelWidth, Math.round(246.5 * 350 / 25.4));
  assert.equal(layout.pixelHeight, 2122);
  assert.ok(layout.pixelWidth * layout.pixelHeight < 10_000_000);
});

test("A6 trim and bleed panel coordinates have no gaps or overlaps", () => {
  const layout = calculateCoverLayout(100);
  assert.ok(layout);
  assert.deepEqual(layout.panels.front, { xMm: 3, widthMm: 105 });
  assert.deepEqual(layout.panels.spine, { xMm: 108, widthMm: 6.5 });
  assert.deepEqual(layout.panels.back, { xMm: 114.5, widthMm: 105 });
  assert.equal(layout.panels.trimTopMm, 3);
  assert.equal(layout.panels.trimHeightMm, 148);
  assert.equal(layout.coverWidthMm - (layout.panels.back.xMm + layout.panels.back.widthMm), 3);
});

test("spine title and editor fit only when safe print space is available", () => {
  assert.equal(calculateSpineTextLayout(20, "わたしの本", "編者"), null);
  const layout = calculateSpineTextLayout(100, "わたしの本", "編者");
  assert.ok(layout);
  assert.equal(layout.text, "わたしの本　編者");
  assert.ok(layout.fontSizeMm >= 6 * 25.4 / 72);
  assert.ok(layout.fontSizeMm <= 8 * 25.4 / 72);
  const lastCharacterY = layout.startYmm + (Array.from(layout.text).length - 1) * layout.lineHeightMm;
  assert.ok(layout.startYmm > 3);
  assert.ok(lastCharacterY < 151);
});

test("book layout snapshot changes when the current composition changes", () => {
  const book = {
    title: "本の題名",
    editor: "編者",
    works: [{ id: "1", title: "作品", author: "著者", xhtmlUrl: "https://example.test/1" }],
  };
  const initial = bookLayoutKey(book);
  assert.notEqual(bookLayoutKey(book, "別の題名", book.editor), initial);
  assert.notEqual(bookLayoutKey({ ...book, works: [{ ...book.works[0], title: "別作品" }] }), initial);
});

test("current 2-page layout accepts 24–500 pages and rejects invalid or over-limit counts", () => {
  assert.equal(calculateSpineWidthMm(0), null);
  assert.equal(calculateSpineWidthMm(100.5), null);
  assert.equal(calculateSpineWidthMm(19), null);
  assert.equal(calculateSpineWidthMm(501), null);
  assert.equal(calculateCoverLayout(501), null);
  assert.equal(isSubmissionPageCount(24), true);
  assert.equal(isSubmissionPageCount(496), true);
  assert.equal(isSubmissionPageCount(20), false);
  assert.equal(isSubmissionPageCount(500), true);
  for (const pages of [24, 100, 300, 302, 400, 498, 500]) assert.equal(isSubmissionPageCount(pages), true, `${pages} pages`);
  for (const pages of [23, 25, 301, 499, 501, 502, 504]) assert.equal(isSubmissionPageCount(pages), false, `${pages} pages`);
  assert.equal(isSubmissionPageCount(496, LEGACY_BODY_LAYOUT_VERSION), true);
  assert.equal(isSubmissionPageCount(88, LEGACY_BODY_LAYOUT_VERSION), true);
  assert.equal(isSubmissionPageCount(302, LEGACY_BODY_LAYOUT_VERSION), false);
  assert.equal(isSubmissionPageCount(500, LEGACY_BODY_LAYOUT_VERSION), false);
  assert.equal(isSubmissionPageCount(16), false);
  assert.equal(padPerfectBindingBodyPageCount(20), 24);
  assert.equal(padPerfectBindingBodyPageCount(302), 302);
  assert.equal(padPerfectBindingBodyPageCount(498), 498);
  assert.equal(padPerfectBindingBodyPageCount(500), 500);
  assert.equal(padPerfectBindingBodyPageCount(496), 496);
  assert.equal(padPerfectBindingBodyPageCount(501), null);
  assert.equal(padPerfectBindingBodyPageCount(502), null);
  assert.equal(padPerfectBindingBodyPageCount(497, LEGACY_BODY_LAYOUT_VERSION), null);
  assert.equal(padPerfectBindingBodyPageCount(296), 296);
  assert.equal(CURRENT_BODY_LAYOUT_VERSION, BOOK_PRODUCTION.bodyLayoutVersion);
});

test("PNG resolution metadata is encoded and independently read back", () => {
  const onePixelPng = Uint8Array.from(Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jA5sAAAAASUVORK5CYII=",
    "base64",
  ));
  const withResolution = addPngResolutionMetadata(onePixelPng);
  const withReplacedResolution = addPngResolutionMetadata(withResolution);
  const properties = readPngPrintProperties(withReplacedResolution);
  assert.ok(properties);
  assert.equal(properties.width, 1);
  assert.equal(properties.height, 1);
  assert.ok(Math.abs(properties.dpiX - 350) < 0.1);
  assert.ok(Math.abs(properties.dpiY - 350) < 0.1);
  assertPngPrintProperties(withReplacedResolution, 1, 1, 350);
  assert.throws(() => assertPngPrintProperties(withReplacedResolution, 2, 1, 350), /寸法/);
});
