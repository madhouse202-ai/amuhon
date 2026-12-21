import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import {
  calculateFinishedBookLayout,
  calculateTocLayout,
  calculateWorkStartPages,
  estimateBodyPageCount,
  groupLayoutUnitsForRendering,
  paginateTocEntries,
  SOURCE_WORKS_PER_PAGE,
  splitTextIntoPages,
} from "../lib/book-layout.ts";
import { LEGACY_BODY_LAYOUT_VERSION } from "../lib/production.ts";

test("compact body render runs preserve text, ruby, order, and fixed em offsets", () => {
  const units = [
    { type: "text", text: "春" },
    { type: "text", text: "の" },
    { type: "text", text: "小径", ruby: "こみち" },
    { type: "text", text: "と" },
    { type: "text", text: "本" },
  ];
  const runs = groupLayoutUnitsForRendering(units);

  assert.deepEqual(runs, [
    { text: "春の", characterCount: 2, inlineOffset: 0 },
    { text: "小径", ruby: "こみち", characterCount: 2, inlineOffset: 2 },
    { text: "と本", characterCount: 2, inlineOffset: 4 },
  ]);
  assert.equal(runs.map((run) => run.text).join(""), units.map((unit) => unit.text).join(""));
  assert.equal(runs.filter((run) => run.ruby).map((run) => run.ruby).join(""), "こみち");
  assert.equal(runs.at(-1).inlineOffset + runs.at(-1).characterCount, 6);
});

test("estimates body pages with the same column limits and ruby parent-character counting", () => {
  assert.equal(estimateBodyPageCount("あ".repeat(639)), 1);
  assert.equal(estimateBodyPageCount("あ".repeat(640)), 2);
  assert.equal(estimateBodyPageCount("東京"), estimateBodyPageCount("｜東京《とうきょう》"));

  const pages = splitTextIntoPages("一段落です。\n\n「会話文です。」\n\n次の段落です。");
  assert.ok(pages.length >= 1);
});

test("iterative unit appends preserve the pre-change layout for short, punctuated, and multi-paragraph text", () => {
  const fixtures = [
    ["short", "春の道を歩く。\n\n「ここで止まらない。」\n\n『句読点、禁則。』｜東京《とうきょう》", "e52d397124faf55e4217d25a57cb116dd63e79d74f3b576880e4488ab37f4e97"],
    ["kinsoku", "あ".repeat(39) + "、次の列。\n\n「".padEnd(43, "春") + "。終わり」\n\n『句読点、禁則。』", "77cec476f7d00451184c30f8cd2baa64595a48c3f3261fd275d13ccc41b80b44"],
    ["multiple paragraphs", "第一段落です。｜静かな森《しずかなもり》。\n続く行です。\n\n「会話文、句読点。改行は段落内で処理。」\n\n第三段落です。", "74351cbdf5e6b88b16779e8b10b9772dcf4993194e86373afdb50109124485b5"],
  ];

  for (const [name, text, expectedHash] of fixtures) {
    const serializedLayout = JSON.stringify(splitTextIntoPages(text));
    const actualHash = createHash("sha256").update(serializedLayout).digest("hex");
    assert.equal(actualHash, expectedHash, `${name} must keep its exact pre-change columns, units, ruby, and order`);
  }

  const works = fixtures.slice(0, 2).map(([id, text]) => ({ id, title: id, text }));
  const bodyPageCounts = works.map(({ text }) => splitTextIntoPages(text).length);
  const layout = calculateFinishedBookLayout(works, bodyPageCounts, LEGACY_BODY_LAYOUT_VERSION);
  assert.ok(layout);
  assert.equal(layout.bodyPageCount, bodyPageCounts.reduce((total, count) => total + count, 0));
});

test("a very long single paragraph is split without argument-spread failure and keeps all characters", () => {
  const text = "春".repeat(140_640);
  const pages = splitTextIntoPages(text);
  const flattenedUnits = pages.flat(2);

  assert.equal(pages.length, 220);
  assert.equal(flattenedUnits.length, 140_641, "the leading paragraph indent is retained");
  assert.equal(flattenedUnits.map((unit) => unit.text).join(""), `　${text}`);

  const works = [{ id: "long", title: "長大本文" }];
  const legacy = calculateFinishedBookLayout(works, [pages.length], LEGACY_BODY_LAYOUT_VERSION);
  const current = calculateFinishedBookLayout(works, [pages.length]);
  assert.equal(legacy?.totalPageCount, 232);
  assert.equal(legacy?.totalPageCount % 8, 0);
  assert.equal(current?.totalPageCount, 226);
  assert.equal(current?.totalPageCount % 2, 0);
});

test("work start page numbers track composition order and body-page counts", () => {
  assert.deepEqual(calculateWorkStartPages([2, 1], 1), {
    workStartPages: [3, 6],
    colophonPageNumber: 8,
  });
  assert.deepEqual(calculateWorkStartPages([1, 2], 1).workStartPages, [3, 5]);
});

test("TOC paginates based on title, author, and page-number line widths", () => {
  const works = Array.from({ length: 18 }, (_, index) => ({
    id: String(index),
    title: `作品${index}`,
    author: "作者名",
  }));
  const pages = paginateTocEntries(works, works.map((_, index) => index + 3));
  assert.ok(pages.length > 1);
  assert.equal(pages.flat().length, works.length);

  const layout = calculateTocLayout(works, works.map((_, index) => index + 1));
  assert.equal(layout.pages.flat().length, works.length);
  assert.equal(layout.pageNumbers.length, works.length);
  assert.equal(layout.pageNumbers[0], 2 + layout.pages.length);
  assert.equal(layout.pageNumbers[1], layout.pageNumbers[0] + 2);
});

test("adopted A layout keeps long metadata and many works within paginated pages using real body counts", () => {
  const works = Array.from({ length: 18 }, (_, index) => ({
    id: String(index),
    title: `長い作品名の折り返しを確認するための試験作品タイトル${index}`,
    author: `長い著者名の表示確認用作者${index}`,
  }));
  const bodyPageCounts = Array.from({ length: works.length }, (_, index) => 6 + (index % 3));
  const layout = calculateTocLayout(works, bodyPageCounts);

  assert.ok(layout.pages.length > 1);
  assert.deepEqual(layout.pages.flat().map(({ workIndex }) => workIndex), works.map((_, index) => index));
  assert.deepEqual(
    layout.pageNumbers,
    calculateWorkStartPages(bodyPageCounts, layout.pages.length).workStartPages,
  );
  assert.ok(layout.pageNumbers.some((pageNumber) => pageNumber >= 100), "three-digit start pages must use actual body counts");

  const lineHeightMm = 8.5 * 25.4 / 72 * 1.6;
  const charsPerColumn = Math.max(1, Math.floor(124 / lineHeightMm));
  const columnWidthMm = lineHeightMm;
  for (const entries of layout.pages) {
    let usedWidthMm = 0;
    for (const { workIndex, pageNumber } of entries) {
      const work = works[workIndex];
      const author = work.author?.trim() ? `${work.author.trim()}　` : "";
      const length = Array.from(`${work.title}　${author}${pageNumber}`).length;
      const columns = Math.max(1, Math.ceil(length / charsPerColumn));
      usedWidthMm += columns * columnWidthMm;
    }
    usedWidthMm += Math.max(0, entries.length - 1) * 3;
    assert.ok(usedWidthMm <= 81 + 0.001, "each A6 TOC page must stay within its 81mm content width");
  }
});

test("finished-book estimate includes all shared front matter, titles, sources, colophon, and binding blanks", () => {
  const works = Array.from({ length: 4 }, (_, index) => ({
    id: String(index),
    title: `作品${index}`,
    author: `作者${index}`,
  }));
  const layout = calculateFinishedBookLayout(works, [1, 1, 1, 1]);

  assert.ok(layout);
  assert.equal(layout.bodyPageCount, 4);
  assert.equal(layout.tocLayout.pages.length, 1);
  assert.equal(layout.sourcePageCount, 1);
  assert.equal(layout.unpaddedPageCount, 12);
  assert.equal(layout.paddingPageCount, 12);
  assert.equal(layout.totalPageCount, 24);

  const exactlyAligned = calculateFinishedBookLayout([{ id: "exact", title: "境界作品" }], [19]);
  const onePageOver = calculateFinishedBookLayout([{ id: "over", title: "境界作品" }], [20]);
  assert.equal(exactlyAligned?.unpaddedPageCount, 24);
  assert.equal(exactlyAligned?.paddingPageCount, 0);
  assert.equal(exactlyAligned?.totalPageCount, 24);
  assert.equal(onePageOver?.unpaddedPageCount, 25);
  assert.equal(onePageOver?.paddingPageCount, 1);
  assert.equal(onePageOver?.totalPageCount, 26);
});

test("source pages use four works per page and split at the fifth work", () => {
  assert.equal(SOURCE_WORKS_PER_PAGE, 4);
  const fourWorks = Array.from({ length: 4 }, (_, index) => ({ id: String(index), title: `作品${index}` }));
  const fiveWorks = [...fourWorks, { id: "4", title: "作品4" }];

  assert.equal(calculateFinishedBookLayout(fourWorks, [1, 1, 1, 1])?.sourcePageCount, 1);
  const fiveWorkLayout = calculateFinishedBookLayout(fiveWorks, [1, 1, 1, 1, 1]);
  assert.equal(fiveWorkLayout?.sourcePageCount, 2);
  assert.equal(fiveWorkLayout?.unpaddedPageCount, 15);
  assert.equal(fiveWorkLayout?.totalPageCount, 24);
});

test("long work titles and authors use the real TOC pagination when calculating finished pages", () => {
  const shortWorks = Array.from({ length: 20 }, (_, index) => ({
    id: String(index),
    title: `作品${index}`,
    author: `作者${index}`,
  }));
  const longWorks = shortWorks.map((work, index) => ({
    ...work,
    title: `長い作品名の目次ページ割りを検証するための作品タイトル${"長".repeat(45)}${index}`,
    author: `長い著者名${"者".repeat(24)}${index}`,
  }));
  const pageCounts = shortWorks.map(() => 3);
  const shortLayout = calculateFinishedBookLayout(shortWorks, pageCounts);
  const longLayout = calculateFinishedBookLayout(longWorks, pageCounts);

  assert.ok(shortLayout && longLayout);
  assert.ok(longLayout.tocLayout.pages.length > shortLayout.tocLayout.pages.length);
  assert.equal(longLayout.totalPageCount % 2, 0);
  assert.equal(longLayout.tocLayout.pages.flat().length, longWorks.length);
});

test("zero works and invalid or incomplete body estimates do not produce a finished-page count", () => {
  assert.equal(calculateFinishedBookLayout([], []), null);
  assert.equal(calculateFinishedBookLayout([{ id: "1", title: "作品" }], []), null);
  assert.equal(calculateFinishedBookLayout([{ id: "1", title: "作品" }], [0]), null);
  assert.equal(calculateFinishedBookLayout([{ id: "1", title: "作品" }], [1.5]), null);
});

test("body-text estimates feed the same finished layout used by /final", () => {
  const text = ["短い本文です。", "別の段落です。"].join("\n\n");
  const work = { id: "work-1", title: "試験作品", author: "試験作者" };
  const bodyPageCount = estimateBodyPageCount(text);
  const layout = calculateFinishedBookLayout([work], [bodyPageCount]);

  assert.ok(layout);
  assert.equal(layout.bodyPageCount, splitTextIntoPages(text).length);
  assert.equal(layout.unpaddedPageCount, 5 + bodyPageCount);
  assert.equal(layout.totalPageCount, Math.max(24, Math.ceil((5 + bodyPageCount) / 2) * 2));
});

test("legacy snapshots retain 8-page output while new books use 2-page output", () => {
  const works = [{ id: "legacy", title: "旧注文作品" }];
  const counts = [24];
  const legacy = calculateFinishedBookLayout(works, counts, LEGACY_BODY_LAYOUT_VERSION);
  const current = calculateFinishedBookLayout(works, counts);
  assert.equal(legacy?.unpaddedPageCount, 29);
  assert.equal(legacy?.totalPageCount, 32);
  assert.equal(legacy?.totalPageCount % 8, 0);
  assert.equal(current?.totalPageCount, 30);

  const atMaximum = calculateFinishedBookLayout(works, [495]);
  const overMaximum = calculateFinishedBookLayout(works, [496]);
  assert.equal(atMaximum?.totalPageCount, 500);
  assert.equal(overMaximum, null);
});

test("measured sources move the colophon and change binding page count without changing work pages", () => {
  const works = [{ id: "1", title: "試験" }];
  const base = calculateFinishedBookLayout(works, [43]);
  const extended = calculateFinishedBookLayout(works, [43], undefined, undefined, undefined, 9);
  assert.equal(extended.totalPageCount, base.totalPageCount + 8);
  assert.equal(extended.colophonPageNumber, base.colophonPageNumber + 8);
  assert.equal(extended.firstSourcePageNumber, base.firstSourcePageNumber);
  assert.equal(calculateFinishedBookLayout(works, [43], undefined, undefined, undefined, 0), null);
});
