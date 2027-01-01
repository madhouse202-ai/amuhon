import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";
import {
  decodeAozoraGaijiDescription,
  decodeAozoraJisX0213FaceCell,
  normalizeAozoraAccentDecomposition,
  tokenizeAozoraText,
  replaceAozoraGaijiImages,
  UNRESOLVED_AOZORA_GAIJI_MARKER,
} from "../lib/aozora-text.ts";
import {
  estimateBodyPageCount,
  groupLayoutUnitsForRendering,
  hasUnresolvedAozoraText,
  padBodyColumnsForPage,
  splitAozoraTextIntoPages,
  splitEditorNoteIntoPages,
  splitMeasuredLatinWord,
  splitTextIntoColumns,
  splitTextIntoPages,
  unitCharacterCount,
  unitAdvanceEm,
} from "../lib/book-layout.ts";

const printedText = (page) => page.columns.flat(1).map((unit) => unit.text).join("");

test("Aozora page, column, center, and layout notes do not become printed prose", () => {
  const text = "前の段落。［＃改ページ］［＃ページの左右中央］［＃３字下げ］中央見出し［＃「中央見出し」は中見出し］［＃改段］次の列。";
  const pages = splitAozoraTextIntoPages(text, 1);

  assert.equal(pages.length, 2);
  assert.equal(pages[0].alignment, "start");
  assert.equal(pages[1].alignment, "center");
  assert.match(printedText(pages[1]), /中央見出し/u);
  assert.match(printedText(pages[1]), /次の列/u);
  assert.doesNotMatch(pages.flatMap(printedText).join(""), /［＃/u);
  assert.ok(pages[1].columns[0].map((unit) => unit.text).join("").startsWith("　　　中央見出し"));
});

test("page-start notes are ignored and left/right page parity is honored", () => {
  const fullPage = `${"あ".repeat(639)}［＃改ページ］後続。`;
  const atBoundary = splitAozoraTextIntoPages(fullPage, 1);
  assert.equal(atBoundary.length, 2, "a marker already at the next page start does not insert another blank");

  assert.equal(splitAozoraTextIntoPages("前［＃改丁］後", 1).length, 2, "next page is already left");
  assert.equal(splitAozoraTextIntoPages("前［＃改丁］後", 2).length, 3, "right page is left blank before the next left page");
  assert.equal(splitAozoraTextIntoPages("前［＃改見開き］後", 1).length, 3, "right page is left blank before the next right page");
});

test("ruby, adjacent prose, unknown annotations, and user-authored notes are preserved safely", () => {
  const tokens = tokenizeAozoraText("本文｜東京《とうきょう》［＃暫定注記］は続く。〔通常の括弧〕");
  const text = tokens.filter((token) => token.type === "text").map((token) => token.text).join("");
  assert.equal(text, "本文｜東京《とうきょう》は続く。〔通常の括弧〕");
  assert.equal(splitEditorNoteIntoPages("前後文の内容を維持する。", "はじめに").flat(2).map((unit) => unit.text).join(""), "　前後文の内容を維持する。");

  const rubyPage = splitTextIntoPages("｜東京《とうきょう》")[0];
  assert.equal(rubyPage.flat().find((unit) => unit.ruby)?.ruby, "とうきょう");
});

test("verified JIS cells, explicit Unicode, and decomposed accents are converted without raw notes", () => {
  const text = tokenizeAozoraText("前※［＃「鳥」の「鷗」、U+9DD7］後").map((token) => token.type === "text" ? token.text : "").join("");
  assert.equal(text, "前鷗後");
  assert.equal(decodeAozoraJisX0213FaceCell("1-2-54"), "⦅");
  assert.equal(decodeAozoraJisX0213FaceCell("1-2-55"), "⦆");
  assert.equal(decodeAozoraJisX0213FaceCell("1-7-83"), "ヸ");
  assert.equal(decodeAozoraJisX0213FaceCell("1-16-1"), "亜");
  assert.equal(decodeAozoraJisX0213FaceCell("1-92-36"), String.fromCodePoint(0x8e20));
  assert.equal(decodeAozoraJisX0213FaceCell("1-93-6"), String.fromCodePoint(0x9238));
  assert.equal(decodeAozoraJisX0213FaceCell("1-93-39"), String.fromCodePoint(0x93fd));
  assert.equal(decodeAozoraJisX0213FaceCell("2-78-12"), String.fromCodePoint(0x6bee));
  assert.equal(decodeAozoraJisX0213FaceCell("2-12-11"), String.fromCodePoint(0x2231e));
  assert.equal(decodeAozoraJisX0213FaceCell("2-13-28"), String.fromCodePoint(0x63f7));
  assert.equal(decodeAozoraJisX0213FaceCell("2-91-37"), String.fromCodePoint(0x9409));
  assert.equal(decodeAozoraJisX0213FaceCell("2-94-94"), null, "unassigned plane-two cells remain unresolved");
  assert.equal(decodeAozoraJisX0213FaceCell("1-95-1"), null, "out-of-range coordinates remain unresolved");
  assert.equal(decodeAozoraGaijiDescription("サーカムフレックスアクセント付きO小文字"), "ô");
  assert.equal(decodeAozoraGaijiDescription("アキュートアクセント付きE小文字"), "é");
  assert.equal(normalizeAozoraAccentDecomposition("o^ e' we're"), "o^ e' we're", "accent syntax outside an explicit Aozora range is ordinary text");
  assert.equal(
    normalizeAozoraAccentDecomposition("〔Sito^t qu'on le touche il re'sonne.〕"),
    "Sitôt qu'on le touche il résonne.",
  );
  assert.equal(normalizeAozoraAccentDecomposition("〔e'tiquette〕"), "étiquette");
  assert.equal(
    normalizeAozoraAccentDecomposition("〔a` a' a^ a~ a: a& a_ c, o/ s& ae& oe&〕"),
    "à á â ã ä å ā ç ø ß æ œ",
  );
  assert.equal(normalizeAozoraAccentDecomposition("〔qu'on l'existence we're〕"), "〔qu'on l'existence we're〕", "ordinary bracketed prose remains intact when it has no accent code");
  const pairedBrackets = tokenizeAozoraText("※［＃始め二重括弧、1-2-54］本文※［＃終わり二重括弧、1-2-55］");
  assert.equal(pairedBrackets.filter((token) => token.type === "text").map((token) => token.text).join(""), "⦅本文⦆");

  const withHtmlGaiji = replaceAozoraGaijiImages('<img class="gaiji" alt="※（アキュートアクセント付きE小文字）" src="gaiji.png">', (value) => value);
  assert.equal(withHtmlGaiji, "é");
  const rubyGaiji = replaceAozoraGaijiImages(
    '<ruby><rb><img class="gaiji" alt="※（「金＋肅」、第3水準1-93-39）" src="gaiji.png"></rb><rp>（</rp><rt>さ</rt><rp>）</rp></ruby>',
    (value) => value,
  );
  const rubyWithGaiji = rubyGaiji.replace(/<ruby\b[^>]*>([\s\S]*?)<\/ruby\s*>/gi, (_match, inner) => {
    const reading = Array.from(inner.matchAll(/<rt\b[^>]*>([\s\S]*?)<\/rt\s*>/gi))
      .map((match) => match[1].replace(/<[^>]*>/gu, "").trim())
      .join("");
    const baseMarkup = inner
      .replace(/<rt\b[^>]*>[\s\S]*?<\/rt\s*>/gi, "")
      .replace(/<rp\b[^>]*>[\s\S]*?<\/rp\s*>/gi, "")
      .replace(/<\/?(?:rb|rtc)\b[^>]*>/gi, "");
    const base = baseMarkup.replace(/<[^>]*>/gu, "");
    return reading && base ? `｜${base}《${reading}》` : base;
  });
  assert.equal(rubyWithGaiji, "｜鏽《さ》", "a ruby-wrapped gaiji image keeps both the mapped glyph and its reading");
  const withFigureAlt = replaceAozoraGaijiImages('<img alt="挿絵の説明" src="figure.png">', (value) => value);
  assert.equal(withFigureAlt, "〔画像：挿絵の説明〕");
  const unresolved = splitAozoraTextIntoPages("前※［＃未収録の字形、2-94-94］後");
  assert.ok(printedText(unresolved[0]).includes(UNRESOLVED_AOZORA_GAIJI_MARKER));
  assert.match(printedText(unresolved[0]), /未収録の字形、2-94-94/u, "the source annotation remains available for diagnosis");
  assert.equal(hasUnresolvedAozoraText(unresolved), true, "unknown cells stay visible and block printing");
  assert.doesNotMatch(`${text}${withHtmlGaiji}`, /［＃|※/u);
});

test("the checked-in JIS X 0213:2004 table covers both planes without runtime codecs", async () => {
  const table = JSON.parse(await readFile(new URL("../lib/data/jis-x-0213-2004.json", import.meta.url), "utf8"));
  assert.equal(table.standard, "JIS X 0213:2004");
  assert.equal(table.encoding, "euc_jis_2004");
  assert.equal(table.rows, 94);
  assert.equal(table.cellsPerRow, 94);
  assert.equal(table.plane1.length, 94 * 94);
  assert.equal(table.plane2.length, 94 * 94);
  assert.equal(table.plane1.filter((entry) => entry !== null).length, 8797);
  assert.equal(table.plane2.filter((entry) => entry !== null).length, 2436);
  assert.deepEqual(table.assignedCells, { plane1: 8797, plane2: 2436 });
  const plane2RowsAssignedByJis0213 = new Set([1, 3, 4, 5, 8, 12, 13, 14, 15, ...Array.from({ length: 17 }, (_, index) => index + 78)]);
  for (let row = 1; row <= 94; row += 1) {
    const rowCells = table.plane2.slice((row - 1) * 94, row * 94);
    if (!plane2RowsAssignedByJis0213.has(row)) assert.ok(rowCells.every((entry) => entry === null), `Plane 2 row ${row} is unassigned in JIS X 0213:2004`);
  }
  assert.equal(decodeAozoraJisX0213FaceCell("2-16-1"), null, "EUC-JIS-2004 compatibility mappings in JIS X 0213 holes stay unassigned");
  const source = await readFile(new URL("../lib/aozora-text.ts", import.meta.url), "utf8");
  assert.match(source, /jis-x-0213-2004\.json/u);
  assert.doesNotMatch(source, /TextDecoder|euc-jp/u, "runtime does not depend on a platform codec");
});

test("Noto-missing double brackets use pinned Aozora bitmaps without changing character advance", async () => {
  const pages = splitAozoraTextIntoPages("※［＃始め二重括弧、1-2-54］本文※［＃終わり二重括弧、1-2-55］");
  const units = pages[0].columns.flat();
  const imageUnits = units.filter((unit) => unit.gaijiImage);
  assert.deepEqual(imageUnits.map((unit) => unit.text), ["⦅", "⦆"]);
  assert.deepEqual(imageUnits.map((unit) => unit.gaijiImage?.src), [
    "/aozora-gaiji/1-02-54.png",
    "/aozora-gaiji/1-02-55.png",
  ]);
  assert.ok(imageUnits.every((unit) => unitCharacterCount(unit) === 1));
  const runs = groupLayoutUnitsForRendering(units);
  assert.equal(runs.filter((run) => run.gaijiImage).length, 2, "image cells remain individually addressable");
  assert.deepEqual(runs.filter((run) => run.gaijiImage).map((run) => run.characterCount), [1, 1]);

  const checks = [
    ["1-02-54.png", "570A644B0C6F214C584E6E182B84CC7484FAC8691259068058B0AFB0092189D2"],
    ["1-02-55.png", "278014F4CDF71EA9E0A6FF3A4B16D65B7EC5EBE27D1C702C673648D591016D1C"],
  ];
  for (const [filename, expectedHash] of checks) {
    const bytes = await readFile(new URL(`../public/aozora-gaiji/${filename}`, import.meta.url));
    assert.equal(bytes.readUInt32BE(16), 16);
    assert.equal(bytes.readUInt32BE(20), 16);
    assert.equal(createHash("sha256").update(bytes).digest("hex").toUpperCase(), expectedHash);
  }

  const [finalPage, styles] = await Promise.all([
    readFile(new URL("../app/final/page.tsx", import.meta.url), "utf8"),
    readFile(new URL("../app/globals.css", import.meta.url), "utf8"),
  ]);
  assert.match(finalPage, /run\.gaijiImage && \(run\.text === "⦅" \|\| run\.text === "⦆"\)/u);
  assert.match(styles, /\.print-character-cell--vertical-double-bracket[\s\S]*?transform:\s*rotate\(90deg\)[\s\S]*?transform-origin:\s*center/u);
});

test("trailing Aozora footnotes start in fresh columns, hang continuations, and keep body numbering intact", () => {
  const text = `本文中の参照（１）と（２）。\n\n（１）${"注釈本文".repeat(24)}\n\n（２）二つ目の注釈。`;
  const pages = splitAozoraTextIntoPages(text);
  const columns = pages.flatMap((page) => page.columns);
  const secondNoteIndex = columns.findIndex((column) => column.map((unit) => unit.text).join("").startsWith("（２）"));
  assert.ok(secondNoteIndex > 0);
  assert.ok(columns[secondNoteIndex - 1].map((unit) => unit.text).join("").startsWith("　　　"), "a wrapped note continues with a consistent hanging indent");
  assert.ok(columns.some((column) => column.map((unit) => unit.text).join("").startsWith("（１）")));
  assert.ok(columns[secondNoteIndex].map((unit) => unit.text).join("").startsWith("（２）"), "each subsequent note starts at the column top");

  const numberedProse = "文章中の（１）番号。\n\n（１）普通の箇条書き。\n\n（２）続きの箇条書き。";
  const proseTokens = tokenizeAozoraText(numberedProse);
  assert.equal(proseTokens.some((token) => token.type === "footnotes"), false, "numbers without references are not promoted to endnotes");
  assert.ok(proseTokens.some((token) => token.type === "text" && token.text.includes("（１）普通の箇条書き")));
});

test("Latin words remain complete sideways runs while historical Japanese spellings remain unchanged", () => {
  const source = "Béranger — “C'est l'été.”　ゐる、舊字体。";
  const columns = splitTextIntoColumns(source);
  const text = columns.flatMap((column) => column.map((unit) => unit.text)).join("");
  assert.equal(text, `　${source}`);
  const sideways = columns.flat().filter((unit) => unit.orientation === "sideways").map((unit) => unit.text);
  assert.ok(sideways.includes("Béranger"));
  assert.ok(sideways.includes("C'est"));
  assert.ok(sideways.some((word) => word.startsWith("l'été.")));
  assert.ok(columns.flat().every((unit) => unit.overflow !== true));
  assert.match(text, /ゐる、舊字体/u, "old kana and old kanji are not modernized");
});

test("unmeasured Latin word spaces retain one-em advances and preserve accented text", () => {
  const source = "Béranger  déjà vu";
  const columns = splitTextIntoColumns(source);
  const units = columns.flat();
  const spaces = units.filter((unit) => unit.kind === "latin-word-space");
  const runs = groupLayoutUnitsForRendering(units);

  assert.equal(units.map((unit) => unit.text).join(""), `　${source}`);
  assert.equal(spaces.length, 2);
  assert.deepEqual(spaces.map(unitAdvanceEm), [1, 1]);
  assert.deepEqual(spaces.map((unit) => unit.text), ["  ", " "]);
  assert.ok(units.some((unit) => unit.orientation === "sideways" && unit.text === "Béranger"));
  assert.ok(units.some((unit) => unit.orientation === "sideways" && unit.text === "déjà"));
  const firstSpaceRun = runs.find((run) => run.kind === "latin-word-space");
  assert.equal(firstSpaceRun?.advanceEm, 1);
  assert.equal(runs.find((run) => run.text === "Béranger")?.advanceEm, undefined, "letter advances remain one em each");
});

test("measured Latin words compensate font bearings so visible gaps equal one em", () => {
  const measurements = new Map([
    ["Béranger", { advanceEm: 3.8125, leadingBearingEm: 0.0625, trailingBearingEm: 0.09375 }],
    ["déjà", { advanceEm: 2.1875, leadingBearingEm: 0.03125, trailingBearingEm: 0.078125 }],
    ["vu", { advanceEm: 1.03125, leadingBearingEm: 0.046875, trailingBearingEm: 0.0625 }],
  ]);
  const measureLatinWord = (word) => measurements.get(word);
  const columns = splitTextIntoColumns("Béranger déjà vu", true, undefined, undefined, measureLatinWord);
  const units = columns.flat();
  const runs = groupLayoutUnitsForRendering(units);

  assert.deepEqual(
    units.filter((unit) => unit.kind === "latin-word").map((unit) => [unit.text, unit.advanceEm]),
    [["Béranger", 3.8125], ["déjà", 2.1875], ["vu", 1.03125]],
  );
  assert.deepEqual(
    units.filter((unit) => unit.kind === "latin-word-space").map(unitAdvanceEm),
    [0.875, 0.875],
    "the layout advance subtracts the adjacent glyph bearings from the target visible gap",
  );
  assert.equal(runs.find((run) => run.text === "Béranger")?.advanceEm, 3.8125);

  for (let index = 0; index < runs.length; index += 1) {
    const previous = runs[index];
    const gap = runs[index + 1];
    const next = runs[index + 2];
    if (previous?.kind !== "latin-word" || gap?.kind !== "latin-word-space" || next?.kind !== "latin-word") continue;
    assert.equal(next.inlineOffset - (previous.inlineOffset + previous.advanceEm) - gap.advanceEm, 0);
    const visibleInkGapEm = gap.advanceEm +
      (measurements.get(previous.text)?.trailingBearingEm ?? 0) +
      (measurements.get(next.text)?.leadingBearingEm ?? 0);
    assert.equal(visibleInkGapEm, 1);
  }
});

test("measured Latin words keep sideways typography and use pixel-measured natural widths", async () => {
  const [finalPage, styles] = await Promise.all([
    readFile(new URL("../app/final/page.tsx", import.meta.url), "utf8"),
    readFile(new URL("../app/globals.css", import.meta.url), "utf8"),
  ]);
  assert.match(finalPage, /measureLatinWordsInRenderedFont[\s\S]*?writing-mode:horizontal-tb[\s\S]*?text-orientation:mixed/u);
  assert.match(finalPage, /range\.selectNodeContents\(probe\)[\s\S]*?textRect\.width/u);
  assert.match(finalPage, /inkRasterScale = 8[\s\S]*context\.getImageData[\s\S]*minInkX[\s\S]*maxInkX/u);
  assert.match(finalPage, /actualBoundingBoxLeft/u);
  assert.match(finalPage, /actualBoundingBoxRight/u);
  assert.match(finalPage, /measuredGapPx = layoutGapPx \+[\s\S]*previousTrailingBearingEm[\s\S]*nextLeadingBearingEm/u);
  assert.match(finalPage, /data-latin-spacing-validated=\{latinSpacingReady \? "true" : "false"\}/u);
  assert.match(finalPage, /run\.kind === "latin-word" \? " print-character-cell--latin-word"/u);
  assert.match(finalPage, /run\.orientation === "sideways" \? " print-character-cell--sideways"/u);
  assert.match(styles, /\.print-character-cell--latin-word\s*\{\s*text-align:\s*start;/u);
  assert.match(styles, /\.print-character-cell\s*\{[^}]*text-align:\s*center;/u, "Japanese cell alignment stays unchanged");
});

test("two-digit Arabic numbers use one upright cell without changing Latin or longer numbers", async () => {
  const source = "第12章 Room 12, 123 4.25 A12B";
  const columns = splitTextIntoColumns(source);
  const units = columns.flat();
  const combined = units.filter((unit) => unit.kind === "tate-chu-yoko");
  assert.deepEqual(combined.map((unit) => unit.text), ["12"]);
  assert.equal(unitAdvanceEm(combined[0]), 1);
  assert.equal(unitCharacterCount(combined[0]), 2);
  assert.equal(units.map((unit) => unit.text).join(""), `　${source}`);

  const runs = groupLayoutUnitsForRendering(units);
  const combinedRun = runs.find((run) => run.kind === "tate-chu-yoko");
  assert.equal(combinedRun?.text, "12");
  assert.equal(combinedRun?.advanceEm, 1);
  assert.equal(runs.filter((run) => run.kind === "tate-chu-yoko").length, 1);

  const [finalPage, styles] = await Promise.all([
    readFile(new URL("../app/final/page.tsx", import.meta.url), "utf8"),
    readFile(new URL("../app/globals.css", import.meta.url), "utf8"),
  ]);
  assert.match(finalPage, /run\.kind === "tate-chu-yoko"[\s\S]*?print-character-cell--tate-chu-yoko/u);
  assert.match(styles, /\.print-character-cell--tate-chu-yoko[\s\S]*?text-combine-upright:\s*all[\s\S]*?text-orientation:\s*upright/u);
});

test("Latin word wraps do not leave a full-width or visible leading space", () => {
  const source = `${"A".repeat(38)} word`;
  const columns = splitTextIntoColumns(source);
  const space = columns.flat().find((unit) => unit.kind === "latin-word-space");
  const firstColumn = columns[0] ?? [];

  assert.equal(firstColumn.map((unit) => unit.text).join(""), `　${"A".repeat(38)} `);
  assert.equal(unitAdvanceEm(firstColumn.at(-1)), 0, "the source space stays in layout data without adding a visible tail gap");
  assert.equal(space?.text, " ", "source whitespace remains represented");
  assert.equal(space?.advanceEm, 0, "a line break suppresses only the painted gap");
  assert.ok(columns[1]?.map((unit) => unit.text).join("").endsWith("word"));
});

test("unmeasured long Latin words do not trigger a character-count overflow warning", () => {
  const source = `${"a".repeat(41)} word`;
  const pages = splitAozoraTextIntoPages(source, 1, true, () => undefined);
  assert.equal(hasUnresolvedAozoraText(pages), false, "measurement-pending layout is not treated as a real overflow");
  assert.equal(pages.flatMap((page) => page.columns.flat()).map((unit) => unit.text).join(""), `　${source}`);
});

test("measured long Latin words wrap at grapheme-safe column boundaries without altering source text", () => {
  const source = `${"a".repeat(41)}e\u0301${"b".repeat(6)}`;
  const measure = (word) => ({
    advanceEm: Array.from(new Intl.Segmenter("und", { granularity: "grapheme" }).segment(word)).length,
  });
  const split = splitMeasuredLatinWord(source, measure);
  assert.ok(split);
  assert.equal(split.map((segment) => segment.text).join(""), source);
  assert.ok(split.every((segment) => segment.measurement.advanceEm <= 40));
  assert.ok(split.every((segment) => !segment.text.endsWith("e") || segment.text === source), "combining marks stay with their base grapheme");

  const pages = splitAozoraTextIntoPages(source, 1, true, measure);
  const units = pages.flatMap((page) => page.columns.flat());
  const latin = units.filter((unit) => unit.kind === "latin-word");
  assert.equal(latin.map((unit) => unit.text).join(""), source);
  assert.ok(latin.every((unit) => unit.advanceEm <= 40 && unit.overflow !== true));
  assert.equal(hasUnresolvedAozoraText(pages), false);
});

test("one-em Latin spaces keep PDF column validation based on actual advance", () => {
  const source = `${"A".repeat(32)} B C D E F`;
  const columns = splitTextIntoColumns(source);
  const firstColumn = columns[0] ?? [];
  const sourceCharacterCount = firstColumn.reduce((sum, unit) => sum + unitCharacterCount(unit), 0);
  const actualAdvanceEm = firstColumn.reduce((sum, unit) => sum + unitAdvanceEm(unit), 0);

  assert.ok(sourceCharacterCount > 40, "retained source spaces may make the raw character count exceed the column width");
  assert.ok(actualAdvanceEm <= 40, "the laid-out column remains within the 40-em measure");
  assert.equal(firstColumn.map((unit) => unit.text).join(""), `　${"A".repeat(32)} B C D E `);
  assert.equal(columns[1]?.map((unit) => unit.text).join(""), "F");
});

test("opening and closing brackets obey general line-start and line-end kinsoku", () => {
  const columns = splitTextIntoColumns(`${"あ".repeat(39)}⦅本文⦆」次。`);
  const content = columns.map((column) => column.map((unit) => unit.text).join(""));
  const lineStartForbidden = "、。，．：；？！‼⁇⁈⁉・ヽヾ々ー）］】〕〉》」』〙〗〟’”｣｝⦆)]}»›";
  const lineEndForbidden = "「『（［【〔〈《〘〖〝‘“⦅([{«‹";

  assert.ok(content.every((column) => !lineStartForbidden.includes(Array.from(column)[0] ?? "")));
  assert.ok(content.every((column) => !lineEndForbidden.includes(Array.from(column).at(-1) ?? "")));
  assert.equal(content.join(""), `　${"あ".repeat(39)}⦅本文⦆」次。`);
});

test("a page-break boundary does not strand a closing mark at the next page top", () => {
  const text = `${"あ".repeat(15 * 40 + 38)}［＃改ページ］［＃0字下げ］⦆」後続`;
  const pages = splitAozoraTextIntoPages(text);
  const firstPage = pages[0];
  const secondPage = pages[1];

  assert.ok(firstPage);
  assert.ok(secondPage);
  assert.equal(firstPage.columns.at(-1)?.map((unit) => unit.text).join("").length, 38);
  assert.equal(secondPage.columns[0]?.map((unit) => unit.text).join(""), "あ⦆」後続");
  assert.equal(pages.flatMap((page) => page.columns).flat().map((unit) => unit.text).join(""), `　${"あ".repeat(15 * 40 + 38)}⦆」後続`);
});

test("normal body pages anchor content at the visual right and explicit center pages are balanced", () => {
  const columns = [[{ type: "text", text: "本文" }]];
  const normal = padBodyColumnsForPage(columns, "start");
  assert.equal(normal[0], columns[0], "row-reverse starts the body at the right edge");
  assert.ok(normal.slice(1).every((column) => column === null), "unused space remains on the visual left");
  const centered = padBodyColumnsForPage(columns, "center");
  const leadingBlankCount = centered.findIndex((column) => column !== null);
  const trailingBlankCount = centered.length - leadingBlankCount - columns.length;
  assert.ok(Math.abs(leadingBlankCount - trailingBlankCount) <= 1);
});

test("body page estimates and final pages use the same annotation-aware count", () => {
  const text = `${"本文。".repeat(400)}［＃改ページ］後半。`;
  assert.equal(estimateBodyPageCount(text), splitAozoraTextIntoPages(text).length);
  assert.equal(splitTextIntoPages(text).length, estimateBodyPageCount(text));
});

test("Aozora HTML gaiji alt is preserved before generic tag stripping and API estimates share layout", async () => {
  const route = await readFile(new URL("../app/api/aozora/route.ts", import.meta.url), "utf8");
  const parser = await readFile(new URL("../lib/aozora-body.ts", import.meta.url), "utf8");
  const gaijiReplacement = parser.indexOf("text = replaceAozoraGaijiImages(text, decodeHtml)");
  assert.ok(gaijiReplacement >= 0 && gaijiReplacement < parser.indexOf("if (includeRuby)"), "gaiji images must be replaced before ruby extraction strips nested img tags");
  assert.ok(gaijiReplacement >= 0 && gaijiReplacement < parser.indexOf("text = stripTags(text)"));
  // Readiness and count must both use the same paginated body.
  assert.match(route, /const pages = splitAozoraTextIntoPages\(text, 1\)/u);
  assert.match(route, /pageCount: pages\.length, readiness/u);
  assert.match(route, /hasUnresolvedAozoraText\(pages\)/u);
  assert.match(parser, /const protectedText = text\.replace/u);
  assert.match(parser, /AOZORA_NOTE_/u);
});

test("official water radical + 散 resolves only an exact dictionary description", () => {
  assert.equal(decodeAozoraGaijiDescription("「さんずい＋散」、261-9"), "潵");
  assert.equal(decodeAozoraGaijiDescription("「さんずい＋散の異体」、261-9"), null);
});

test("a ruby between gaiji marker and note preserves the reading and blocks unknown forms", () => {
  assert.deepEqual(tokenizeAozoraText("｜※《しぶき》［＃「さんずい＋散」、261-9］"), [{type:"text", text:"｜潵《しぶき》"}]);
  assert.ok(tokenizeAozoraText("｜※《うね》［＃「亠／（田＋久）」、200-7］")[0].text.includes(UNRESOLVED_AOZORA_GAIJI_MARKER));
});

test("Roman numerals stay upright without treating English words as chapter labels", () => {
  const text = "ⅠⅡⅢⅣ第IV章　III　I love winter. Book IV is here. MIX 第12章";
  const units = splitTextIntoColumns(text).flat();
  const runs = groupLayoutUnitsForRendering(units);
  assert.deepEqual(runs.filter(r => r.kind === "tate-chu-yoko").map(r => r.text),
    ["Ⅰ","Ⅱ","Ⅲ","Ⅳ","IV","III","12"]);
  assert.ok(runs.filter(r => r.kind === "tate-chu-yoko").every(r => r.advanceEm === 1));
  assert.deepEqual(runs.filter(r => r.kind === "latin-word").map(r => r.text),
    ["I","love","winter.","Book","IV","is","here.","MIX"]);
  assert.equal(runs.map(r => r.text).join(""), "　" + text);
});

test("standalone Roman headings do not join the following English sentence", () => {
  const units = splitTextIntoColumns("雪の庭\nI　II　III　IV\nI love win\nter.").flat();
  assert.deepEqual(units.filter(u => u.kind === "tate-chu-yoko").map(u => u.text), ["I","II","III","IV"]);
  assert.deepEqual(units.filter(u => u.kind === "latin-word").map(u => u.text), ["I","love","winter."]);
});
