import {
  CURRENT_BODY_LAYOUT_VERSION,
  padPerfectBindingBodyPageCount,
  type BodyLayoutVersion,
} from "./production.ts";
import { parseEditorNotes, type EditorNotesV1 } from "./editor-notes.ts";
import { tokenizeAozoraText, UNRESOLVED_AOZORA_GAIJI_MARKER } from "./aozora-text.ts";
import { formatAozoraAuthorDisplayName } from "./aozora-author-display.ts";
import { aozoraGaijiImageFallback, type AozoraGaijiImageFallback } from "./aozora-gaiji-images.ts";

export const CHARS_PER_COLUMN = 40;
export const COLUMNS_PER_PAGE = 16;
export const BODY_RUBY_ENABLED = true;
export const SOURCE_WORKS_PER_PAGE = 4;

export type LayoutUnit = {
  type: "text";
  text: string;
  ruby?: string;
  orientation?: "sideways";
  advanceEm?: number;
  leadingBearingEm?: number;
  trailingBearingEm?: number;
  kind?: "latin-word" | "latin-word-space" | "tate-chu-yoko";
  overflow?: boolean;
  gaijiImage?: AozoraGaijiImageFallback;
};

export type AozoraBodyPage = {
  columns: LayoutUnit[][];
  alignment: "start" | "center";
};

export type TocWork = { id: string; title: string; author?: string };
export type LatinWordMeasurement = {
  advanceEm: number;
  /** Physical inset from the run start to the first visible glyph ink. */
  leadingBearingEm?: number;
  /** Physical inset from the last visible glyph ink to the run advance end. */
  trailingBearingEm?: number;
};
export type LatinWordMeasurer = (word: string) => number | LatinWordMeasurement | undefined;
export type TocEntry = {
  /** Existing index slot; -1 is reserved for tagged editor-written sections. */
  workIndex: number;
  /** Omitted on legacy work-only entries to keep their serialized layout stable. */
  kind?: "introduction" | "work" | "closing";
  pageNumber: number;
};

const TOC_FONT_SIZE_PT = 8.5;
const TOC_LINE_HEIGHT = 1.6;
const TOC_CONTENT_WIDTH_MM = 81; // A6 105mm page with 12mm side padding.
const TOC_CONTENT_HEIGHT_MM = 124; // A6 148mm page with 12mm top/bottom padding.
const TOC_ENTRY_GAP_MM = 3;
const TOC_COLUMN_WIDTH_MM = TOC_FONT_SIZE_PT * 25.4 / 72 * TOC_LINE_HEIGHT;

const MAX_LATIN_RUN_ADVANCE_EM = CHARS_PER_COLUMN;

export function segmentLatinGraphemes(value: string): string[] {
  if (typeof Intl.Segmenter === "function") {
    return Array.from(new Intl.Segmenter("und", { granularity: "grapheme" }).segment(value), (part) => part.segment);
  }
  return Array.from(value);
}

/** Split only when real rendered-font measurements are available. Source text is never changed. */
export function splitMeasuredLatinWord(
  word: string,
  measure: LatinWordMeasurer,
): Array<{ text: string; measurement: LatinWordMeasurement }> | null {
  const graphemes = segmentLatinGraphemes(word);
  const segments: Array<{ text: string; measurement: LatinWordMeasurement }> = [];
  let start = 0;
  while (start < graphemes.length) {
    let candidate = "";
    let best: { text: string; measurement: LatinWordMeasurement; end: number } | undefined;
    for (let end = start; end < graphemes.length; end += 1) {
      candidate += graphemes[end];
      const measured = measure(candidate);
      const measurement = typeof measured === "number"
        ? (Number.isFinite(measured) && measured > 0 ? { advanceEm: measured } : undefined)
        : measured && Number.isFinite(measured.advanceEm) && measured.advanceEm > 0 ? measured : undefined;
      if (measurement && measurement.advanceEm <= MAX_LATIN_RUN_ADVANCE_EM + 1e-8) {
        best = { text: candidate, measurement, end };
      } else break;
    }
    if (!best) return null;
    segments.push({ text: best.text, measurement: best.measurement });
    start = best.end + 1;
  }
  return segments.length > 1 ? segments : null;
}

export function unitCharacterCount(unit: LayoutUnit): number {
  if (unit.gaijiImage) return 1;
  return Array.from(unit.text).length;
}

export function unitAdvanceEm(unit: LayoutUnit): number {
  return unit.advanceEm ?? unitCharacterCount(unit);
}

export type PositionedLayoutRun = {
  text: string;
  ruby?: string;
  orientation?: "sideways";
  advanceEm?: number;
  leadingBearingEm?: number;
  trailingBearingEm?: number;
  kind?: "latin-word" | "latin-word-space" | "tate-chu-yoko";
  gaijiImage?: AozoraGaijiImageFallback;
  characterCount: number;
  inlineOffset: number;
};

/** Coalesce adjacent plain glyphs for the isolated PDF renderer without changing their em positions. */
export function groupLayoutUnitsForRendering(units: readonly LayoutUnit[]): PositionedLayoutRun[] {
  const runs: PositionedLayoutRun[] = [];
  let inlineOffset = 0;
  for (const unit of units) {
    const characterCount = unitCharacterCount(unit);
    const advanceEm = unitAdvanceEm(unit);
    const previous = runs.at(-1);
    if (
      unit.kind !== "latin-word-space" &&
      previous?.kind !== "latin-word-space" &&
      unit.kind !== "latin-word" &&
      previous?.kind !== "latin-word" &&
      unit.kind !== "tate-chu-yoko" &&
      previous?.kind !== "tate-chu-yoko" &&
      !unit.gaijiImage &&
      !unit.ruby &&
      previous &&
      !previous.gaijiImage &&
      !previous.ruby &&
      previous.orientation === unit.orientation
    ) {
      const previousAdvance = previous.advanceEm ?? previous.characterCount;
      previous.text += unit.text;
      previous.characterCount += characterCount;
      const combinedAdvance = previousAdvance + advanceEm;
      if (combinedAdvance !== previous.characterCount || previous.advanceEm !== undefined || unit.advanceEm !== undefined) {
        previous.advanceEm = combinedAdvance;
      }
      else delete previous.advanceEm;
    } else {
      runs.push({
        text: unit.text,
        ...(unit.ruby ? { ruby: unit.ruby } : {}),
        ...(unit.orientation ? { orientation: unit.orientation } : {}),
        ...(unit.kind ? { kind: unit.kind } : {}),
        ...(unit.advanceEm !== undefined ? { advanceEm } : {}),
        ...(unit.leadingBearingEm !== undefined ? { leadingBearingEm: unit.leadingBearingEm } : {}),
        ...(unit.trailingBearingEm !== undefined ? { trailingBearingEm: unit.trailingBearingEm } : {}),
        ...(unit.gaijiImage ? { gaijiImage: unit.gaijiImage } : {}),
        characterCount,
        inlineOffset,
      });
    }
    inlineOffset += advanceEm;
  }
  return runs;
}

function isLineStartKinsoku(char: string) {
  return "、。，．：；？！‼⁇⁈⁉・ヽヾ々ー）］】〕〉》」』〙〗〟’”｣｝〉》⦆)]}»›”’".includes(char);
}

function isLineEndKinsoku(char: string) {
  return "「『（［【〔〈《〘〖〝‘“⦅([{«‹“‘".includes(char);
}

function isLatinInlineDigitRun(text: string, start: number, end: number): boolean {
  const left = text.slice(Math.max(0, start - 24), start);
  const right = text.slice(end, end + 24);
  if (/[0-9.,:/-]$/u.test(left) || /^[0-9.,:/-]/u.test(right)) return true;
  return /[A-Za-z][A-Za-z0-9.,:/-]*\s*$/u.test(left) ||
    /^\s*[A-Za-z][A-Za-z0-9.,:/-]*/u.test(right);
}

/** Keep literal Roman numeral code points. ASCII I/V/X need numbering context. */
export function romanNumeralAt(text: string, start: number): string | undefined {
  const first = text[start];
  if (!first) return;
  if (/[Ⅰ-ⅿ]/u.test(first)) return first;
  if (!/[IVX]/u.test(first)) return;
  const marker = /^(?:XII|XI|IX|VIII|VII|VI|IV|III|II|I|V|X)(?![\p{Script=Latin}\p{M}\d])/u.exec(text.slice(start))?.[0];
  if (!marker) return;
  const left = text.slice(0, start);
  const right = text.slice(start + marker.length);
  if (/[\p{Script=Latin}\p{M}\d]$/u.test(left)) return;
  if (/第$/u.test(left) || /^[章節巻編篇部幕話項]/u.test(right)) return marker;
  if (/(?:^|[\n　（「【])$/u.test(left) && /^(?:$|[\n　）」】])/u.test(right)) return marker;
}

function plainTextUnits(text: string, measureLatinWord?: LatinWordMeasurer): LayoutUnit[] {
  const units: LayoutUnit[] = [];
  const latinWord = /(?:(?![Ⅰ-ⅿ])[\p{Script=Latin}\p{M}])+(?:[’'ʼ\-‐‑](?:(?![Ⅰ-ⅿ])[\p{Script=Latin}\p{M}])+)*/uy;
  const completeWord = (start: number, initial: string) => {
    let word = initial;
    let next = start + initial.length;
    // Keep immediately adjacent Western punctuation with the word so it
    // shares the same sideways run. Whitespace remains a natural break.
    while (next < text.length && /[.,;:!?…“”‘’"()[\]{}]/u.test(text[next] ?? "")) {
      word += text[next];
      next += 1;
    }
    return { word, next };
  };
  const measurementFor = (word: string): LatinWordMeasurement | undefined => {
    const measured = measureLatinWord?.(word);
    if (typeof measured === "number") {
      return Number.isFinite(measured) && measured > 0 ? { advanceEm: measured } : undefined;
    }
    if (measured && Number.isFinite(measured.advanceEm) && measured.advanceEm > 0) return measured;
    return undefined;
  };
  let cursor = 0;
  while (cursor < text.length) {
    if (text.startsWith("▭\u20d2", cursor)) {
      const symbol = text.slice(cursor, cursor + 2);
      units.push({ type: "text", text: symbol, advanceEm: 1, gaijiImage: aozoraGaijiImageFallback(symbol)! });
      cursor += symbol.length;
      continue;
    }
    const numeral = romanNumeralAt(text, cursor);
    if (numeral) {
      units.push({ type: "text", text: numeral, advanceEm: 1, kind: "tate-chu-yoko" });
      cursor += numeral.length;
      continue;
    }
    const digits = /^[0-9]+/u.exec(text.slice(cursor))?.[0] ?? "";
    const digitEnd = cursor + digits.length;
    if (digits.length === 2 && !isLatinInlineDigitRun(text, cursor, digitEnd)) {
      units.push({ type: "text", text: digits, advanceEm: 1, kind: "tate-chu-yoko" });
      cursor = digitEnd;
      continue;
    }

    if (text[cursor] === " " && units.at(-1)?.orientation === "sideways") {
      const spaces = /^ +/u.exec(text.slice(cursor))?.[0] ?? "";
      const nextCursor = cursor + spaces.length;
      latinWord.lastIndex = nextCursor;
      const nextMatch = spaces ? latinWord.exec(text) : null;
      if (nextMatch?.[0]) {
        const previousWord = units.at(-1);
        const previousMeasurement = previousWord?.kind === "latin-word"
          ? measurementFor(previousWord.text)
          : undefined;
        const { word: nextWord } = completeWord(nextCursor, nextMatch[0]);
        const nextMeasurement = measurementFor(nextWord);
        const inkBearingEm = (previousMeasurement?.trailingBearingEm ?? 0) +
          (nextMeasurement?.leadingBearingEm ?? 0);
        const visibleGapAdvanceEm = Math.max(0, 1 - inkBearingEm);
        units.push({
          type: "text",
          text: spaces,
          orientation: "sideways",
          advanceEm: visibleGapAdvanceEm,
          kind: "latin-word-space",
        });
        cursor = nextCursor;
        continue;
      }
    }

    latinWord.lastIndex = cursor;
    const match = latinWord.exec(text);
    if (match?.[0]) {
      const { word, next } = completeWord(cursor, match[0]);
      const length = Array.from(word).length;
      const measurement = measurementFor(word);
      const advanceEm = measurement?.advanceEm;
      units.push({
        type: "text",
        text: word,
        orientation: "sideways",
        kind: "latin-word",
        ...(advanceEm !== undefined ? { advanceEm } : {}),
        ...(measurement?.leadingBearingEm !== undefined ? { leadingBearingEm: measurement.leadingBearingEm } : {}),
        ...(measurement?.trailingBearingEm !== undefined ? { trailingBearingEm: measurement.trailingBearingEm } : {}),
      });
      if (advanceEm !== undefined && advanceEm > MAX_LATIN_RUN_ADVANCE_EM + 1e-8) {
        const segments = measureLatinWord ? splitMeasuredLatinWord(word, measureLatinWord) : null;
        if (segments) {
          units.splice(units.length - 1, 1, ...segments.map((segment) => ({
            type: "text" as const,
            text: segment.text,
            orientation: "sideways" as const,
            kind: "latin-word" as const,
            advanceEm: segment.measurement.advanceEm,
            ...(segment.measurement.leadingBearingEm !== undefined ? { leadingBearingEm: segment.measurement.leadingBearingEm } : {}),
            ...(segment.measurement.trailingBearingEm !== undefined ? { trailingBearingEm: segment.measurement.trailingBearingEm } : {}),
          })));
        } else {
          units[units.length - 1] = { ...units.at(-1)!, overflow: true };
        }
      } else if (advanceEm === undefined && !measureLatinWord && length > CHARS_PER_COLUMN) {
        // Callers without a rendered-font measurer may use this as a conservative
        // estimate. The interactive final page always supplies a callback and
        // waits for actual measurements before enabling print/order actions.
        units[units.length - 1] = { ...units.at(-1)!, overflow: true };
      }
      cursor = next;
      continue;
    }
    const codePoint = String.fromCodePoint(text.codePointAt(cursor) ?? 0);
    const gaijiImage = aozoraGaijiImageFallback(codePoint);
    units.push({ type: "text", text: codePoint, ...(gaijiImage ? { gaijiImage } : {}) });
    cursor += codePoint.length;
  }
  return units;
}

function appendLayoutUnits(target: LayoutUnit[], source: LayoutUnit[]): void {
  for (const unit of source) target.push(unit);
}

function textToLayoutUnits(text: string, enableRuby: boolean, measureLatinWord?: LatinWordMeasurer): LayoutUnit[] {
  if (!text) return [];

  const units: LayoutUnit[] = [];
  let cursor = 0;
  let searchFrom = 0;

  while (searchFrom < text.length) {
    const open = text.indexOf("《", searchFrom);
    if (open < 0) break;
    const close = text.indexOf("》", open + 1);
    if (close < 0) break;
    const reading = text.slice(open + 1, close);
    if (!reading || /[\r\n]/u.test(reading)) {
      searchFrom = open + 1;
      continue;
    }

    const lineStart = text.lastIndexOf("\n", open) + 1;
    const explicitPipe = text.lastIndexOf("｜", open);
    let rubyStart = open;
    let base = "";
    if (explicitPipe >= cursor && explicitPipe >= lineStart) {
      rubyStart = explicitPipe;
      base = text.slice(explicitPipe + 1, open);
    } else {
      while (rubyStart > cursor && /[一-龯々〆ヵヶ]/u.test(text[rubyStart - 1] ?? "")) rubyStart -= 1;
      base = text.slice(rubyStart, open);
    }

    if (!base || /[\r\n]/u.test(base) || rubyStart < cursor) {
      searchFrom = open + 1;
      continue;
    }

    appendLayoutUnits(units, plainTextUnits(text.slice(cursor, rubyStart), measureLatinWord));
    if (enableRuby) units.push({ type: "text", text: base, ruby: reading });
    else appendLayoutUnits(units, plainTextUnits(base, measureLatinWord));
    cursor = close + 1;
    searchFrom = cursor;
  }

  appendLayoutUnits(units, plainTextUnits(text.slice(cursor), measureLatinWord));
  return units;
}

function splitParagraphIntoColumns(units: LayoutUnit[]): LayoutUnit[][] {
  const columns: LayoutUnit[][] = [];
  let current: LayoutUnit[] = [];
  let currentAdvanceEm = 0;

  const flush = () => {
    if (!current.length) return;
    columns.push(current);
    current = [];
    currentAdvanceEm = 0;
  };

  for (let index = 0; index < units.length; index += 1) {
    const unit = units[index];
    const characters = Array.from(unit.text);
    const firstChar = characters[0];
    const lastChar = characters[characters.length - 1];
    const unitLength = unitAdvanceEm(unit);
    if (!firstChar) continue;
    if (unit.text === "\n") {
      flush();
      continue;
    }

    if (unit.kind === "latin-word-space") {
      const nextUnit = units[index + 1];
      const nextWordAdvance = nextUnit ? unitAdvanceEm(nextUnit) : 0;
      if (currentAdvanceEm === 0 || currentAdvanceEm + unitLength + nextWordAdvance > CHARS_PER_COLUMN + 1e-8) {
        // Keep the original U+0020 in the layout data, but do not paint a
        // leading or trailing gap when a complete sideways word wraps.
        current.push({ ...unit, advanceEm: 0 });
        continue;
      }
    }

    if (currentAdvanceEm + unitLength > CHARS_PER_COLUMN + 1e-8) {
      if (isLineStartKinsoku(firstChar) && current.length > 0) {
        const last = current.pop();
        if (last) currentAdvanceEm -= unitAdvanceEm(last);
        flush();
        if (last) {
          current.push(last);
          currentAdvanceEm += unitAdvanceEm(last);
        }
        current.push(unit);
        currentAdvanceEm += unitLength;
        continue;
      }
      flush();
    }

    if (Math.abs(currentAdvanceEm + unitLength - CHARS_PER_COLUMN) < 1e-8 && isLineEndKinsoku(lastChar)) flush();
    current.push(unit);
    currentAdvanceEm += unitLength;
  }

  flush();
  return columns;
}

/** Plain-text pagination for user-authored notes. A literal LF starts a new vertical paragraph. */
export function splitEditorNoteIntoPages(
  text: string,
  heading: string,
  measureLatinWord?: LatinWordMeasurer,
): LayoutUnit[][][] {
  const normalized = text.replace(/\r\n?/gu, "\n");
  const columns: LayoutUnit[][] = [];
  for (const paragraph of normalized.split("\n")) {
    if (paragraph.length === 0) {
      columns.push([]);
      continue;
    }
    const startsWithOpeningQuote = paragraph.startsWith("「") || paragraph.startsWith("『");
    const units = [
      ...(!startsWithOpeningQuote ? [{ type: "text" as const, text: "　" }] : []),
      ...plainTextUnits(paragraph, measureLatinWord),
    ];
    columns.push(...splitParagraphIntoColumns(units));
  }

  const pages: LayoutUnit[][][] = [];
  const firstPageColumns = columns.slice(0, COLUMNS_PER_PAGE - 2);
  pages.push(firstPageColumns);
  for (let start = COLUMNS_PER_PAGE - 2; start < columns.length; start += COLUMNS_PER_PAGE) {
    pages.push(columns.slice(start, start + COLUMNS_PER_PAGE));
  }
  if (pages.length === 0) pages.push([]);
  // Page one reserves the separately rendered heading and one blank column.
  void heading;
  return pages;
}

export function splitTextIntoColumns(
  text: string,
  enableRuby = BODY_RUBY_ENABLED,
  paragraphIndent?: number,
  firstParagraphIndent?: number,
  measureLatinWord?: LatinWordMeasurer,
): LayoutUnit[][] {
  const units: LayoutUnit[] = [];
  const paragraphs = text
    .split(/\r?\n(?:[ \t]*\r?\n)+/)
    .filter((paragraph) => paragraph.trim());

  paragraphs.forEach((paragraph, index) => {
    if (index > 0) units.push({ type: "text", text: "\n" });
    const normalizedParagraph = paragraph.replace(/^　+/, "");
    const explicitIndent = index === 0 && firstParagraphIndent !== undefined
      ? firstParagraphIndent
      : paragraphIndent;
    const indent = explicitIndent ?? (normalizedParagraph.startsWith("「") ? 0 : 1);
    if (indent > 0) units.push({ type: "text", text: "　".repeat(indent) });
    // A standalone chapter number must not merge with the next English word
    // when soft line breaks are removed. Keep ordinary wrapped prose intact.
    let prose = "";
    for (const line of normalizedParagraph.split(/\r?\n/)) {
      if (/^[IVX]+(?:　+[IVX]+)*$/u.test(line) &&
          line.split(/　+/u).every(part => romanNumeralAt(part, 0) === part)) {
        appendLayoutUnits(units, textToLayoutUnits(prose, enableRuby, measureLatinWord));
        prose = "";
        appendLayoutUnits(units, textToLayoutUnits(line, enableRuby, measureLatinWord));
      } else {
        prose += line;
      }
    }
    appendLayoutUnits(units, textToLayoutUnits(prose, enableRuby, measureLatinWord));
  });

  return splitParagraphIntoColumns(units);
}

export function splitAozoraTextIntoPages(
  text: string,
  startingPageNumber = 1,
  enableRuby = BODY_RUBY_ENABLED,
  measureLatinWord?: LatinWordMeasurer,
): AozoraBodyPage[] {
  const pages: AozoraBodyPage[] = [];
  let currentColumns: LayoutUnit[][] = [];
  let currentAlignment: AozoraBodyPage["alignment"] = "start";
  let blockIndent: number | undefined;
  let nextIndent: number | undefined;

  const pushPage = (includeEmpty = false) => {
    if (currentColumns.length === 0 && !includeEmpty) return;
    pages.push({ columns: currentColumns, alignment: currentAlignment });
    currentColumns = [];
    currentAlignment = "start";
  };

  const appendColumns = (columns: LayoutUnit[][]) => {
    const pending = [...columns];
    for (let index = 0; index < pending.length; index += 1) {
      let column = pending[index];
      if (!column) continue;

      while (column.length > 0 && isLineStartKinsoku(Array.from(column[0]?.text ?? "")[0] ?? "")) {
        const previousContainer = currentColumns.length > 0
          ? currentColumns
          : [...pages].reverse().find((page) => page.columns.length > 0)?.columns;
        const previousColumn = previousContainer?.at(-1);
        if (!previousColumn?.length) break;

        const moved = previousColumn.pop();
        if (!moved) break;
        if (previousColumn.length === 0) previousContainer?.pop();
        const reflowed = splitParagraphIntoColumns([moved, ...column]);
        pending.splice(index, 1, ...reflowed);
        column = pending[index] ?? [];
      }

      if (currentColumns.length === COLUMNS_PER_PAGE) pushPage();
      currentColumns.push(column);
    }
  };

  for (const token of tokenizeAozoraText(text)) {
    if (token.type === "text") {
      appendColumns(splitTextIntoColumns(token.text, enableRuby, blockIndent, nextIndent, measureLatinWord));
      nextIndent = undefined;
      continue;
    }

    if (token.type === "footnotes") {
      for (const entry of token.entries) {
        const noteColumns = splitTextIntoColumns(`${entry.marker}${entry.text}`, enableRuby, 1, 0, measureLatinWord);
        if (noteColumns.length > 1) {
          for (const column of noteColumns.slice(1)) column.unshift({ type: "text", text: "　　　" });
        }
        appendColumns(noteColumns);
      }
      continue;
    }

    if (token.type === "column-break") {
      // A column boundary is represented by the independently laid out text
      // segment on either side of this token.
      continue;
    }

    if (token.type === "indent") {
      if (token.persistent) blockIndent = token.characters;
      else nextIndent = token.characters;
      continue;
    }

    if (token.type === "indent-end") {
      blockIndent = undefined;
      nextIndent = undefined;
      continue;
    }

    if (token.type === "end-of-body") break;

    if (token.type === "align-center") {
      if (currentColumns.length > 0) pushPage();
      currentAlignment = "center";
      continue;
    }

    // Aozora asks readers to ignore a page-break note when layout has already
    // placed it at the beginning of a page. This also avoids a stray blank page
    // when a note follows an exact 16-column boundary.
    if (currentColumns.length === 0) continue;
    pushPage();

    const nextPageNumber = startingPageNumber + pages.length;
    const needsLeftPage = token.kind === "left-page" && nextPageNumber % 2 !== 0;
    const needsRightPage = token.kind === "right-page" && nextPageNumber % 2 === 0;
    if (needsLeftPage || needsRightPage) {
      pages.push({ columns: [], alignment: "start" });
    }
  }

  if (currentColumns.length > 0) pushPage();
  if (pages.length === 0) pushPage(true);
  return pages;
}

export function padBodyColumnsForPage(
  columns: LayoutUnit[][],
  alignment: "start" | "center",
  hasHeading = false,
): Array<LayoutUnit[] | null> {
  const capacity = COLUMNS_PER_PAGE - (hasHeading ? 1 : 0);
  const missing = Math.max(0, capacity - columns.length);
  // DOM columns use row-reverse, so leading slots appear at the visual right.
  // A normal page therefore has no leading blanks and keeps its text at right.
  const visualRightBlanks = hasHeading ? Math.min(missing, 1) : alignment === "center" ? Math.floor(missing / 2) : 0;
  const visualLeftBlanks = missing - visualRightBlanks;
  return [
    ...Array(visualRightBlanks).fill(null),
    ...columns,
    ...Array(visualLeftBlanks).fill(null),
  ];
}

export function hasUnresolvedAozoraText(pages: readonly AozoraBodyPage[]): boolean {
  const text = pages.flatMap((page) => page.columns.flatMap((column) => column.map((unit) => unit.text))).join("");
  return text.includes(UNRESOLVED_AOZORA_GAIJI_MARKER) ||
    pages.some((page) => page.columns.some((column) => column.some((unit) => unit.overflow === true)));
}

export function splitTextIntoPages(text: string, enableRuby = BODY_RUBY_ENABLED): LayoutUnit[][][] {
  return splitAozoraTextIntoPages(text, 1, enableRuby).map((page) => page.columns);
}

export function estimateBodyPageCount(text: string, startingPageNumber = 1): number {
  return splitAozoraTextIntoPages(text, startingPageNumber).length;
}

function estimateTocColumnsForLabel(title: string, author: string | undefined, pageNumber: number): number {
  const displayAuthor = author?.trim() ? formatAozoraAuthorDisplayName(author).trim() : "";
  const authorPart = displayAuthor ? `${displayAuthor}　` : "";
  const entryLength = Array.from(`${title}　${authorPart}${pageNumber}`).length;
  const lineHeightMm = TOC_FONT_SIZE_PT * 25.4 / 72 * TOC_LINE_HEIGHT;
  const charsPerColumn = Math.max(1, Math.floor(TOC_CONTENT_HEIGHT_MM / lineHeightMm));
  return Math.max(1, Math.ceil(entryLength / charsPerColumn));
}

function estimateTocColumns(work: TocWork, pageNumber: number): number {
  return estimateTocColumnsForLabel(work.title, work.author, pageNumber);
}

export function paginateTocEntries(works: TocWork[], pageNumbers: number[]): TocEntry[][] {
  const pages: TocEntry[][] = [];
  let current: TocEntry[] = [];
  let usedWidthMm = 0;

  works.forEach((work, workIndex) => {
    const pageNumber = pageNumbers[workIndex] ?? 0;
    const columns = estimateTocColumns(work, pageNumber);
    const entryWidthMm = columns * TOC_COLUMN_WIDTH_MM;
    const neededWidthMm = entryWidthMm + (current.length > 0 ? TOC_ENTRY_GAP_MM : 0);
    if (current.length > 0 && usedWidthMm + neededWidthMm > TOC_CONTENT_WIDTH_MM) {
      pages.push(current);
      current = [];
      usedWidthMm = 0;
    }
    if (current.length > 0) usedWidthMm += TOC_ENTRY_GAP_MM;
    usedWidthMm += entryWidthMm;
    current.push({ workIndex, pageNumber });
  });

  if (current.length > 0) pages.push(current);
  return pages.length ? pages : [[]];
}

export function calculateWorkStartPages(workPageCounts: number[], tocPageCount: number) {
  let currentPageNumber = 2 + tocPageCount;
  const workStartPages = workPageCounts.map((pageCount) => {
    const start = currentPageNumber;
    currentPageNumber += 1 + pageCount; // work title page and body pages
    return start;
  });
  return { workStartPages, colophonPageNumber: currentPageNumber };
}

export function calculateTocLayout(works: TocWork[], workPageCounts: number[]) {
  let tocPageCount = 1;
  let pageNumbers: number[] = [];
  let pages: TocEntry[][] = [[]];
  let colophonPageNumber = 3;

  for (let iteration = 0; iteration <= works.length + 1; iteration += 1) {
    const pageLayout = calculateWorkStartPages(workPageCounts, tocPageCount);
    pageNumbers = pageLayout.workStartPages;
    colophonPageNumber = pageLayout.colophonPageNumber;
    pages = paginateTocEntries(works, pageNumbers);
    if (pages.length === tocPageCount) break;
    tocPageCount = pages.length;
  }

  return { pages, pageNumbers, colophonPageNumber };
}

type TocRow = { entry: TocEntry; title: string; author?: string };

function paginateTocRows(rows: TocRow[]): TocEntry[][] {
  const pages: TocEntry[][] = [];
  let current: TocEntry[] = [];
  let usedWidthMm = 0;
  for (const row of rows) {
    const columns = estimateTocColumnsForLabel(row.title, row.author, row.entry.pageNumber);
    const entryWidthMm = columns * TOC_COLUMN_WIDTH_MM;
    const neededWidthMm = entryWidthMm + (current.length > 0 ? TOC_ENTRY_GAP_MM : 0);
    if (current.length > 0 && usedWidthMm + neededWidthMm > TOC_CONTENT_WIDTH_MM) {
      pages.push(current);
      current = [];
      usedWidthMm = 0;
    }
    if (current.length > 0) usedWidthMm += TOC_ENTRY_GAP_MM;
    usedWidthMm += entryWidthMm;
    current.push(row.entry);
  }
  if (current.length > 0) pages.push(current);
  return pages.length ? pages : [[]];
}

type FinishedTocLayout = {
  pages: TocEntry[][];
  pageNumbers: number[];
  colophonPageNumber: number;
  firstSourcePageNumber?: number;
  introductionPageNumber?: number;
  closingPageNumber?: number;
};

function calculateFinishedTocLayout(
  works: TocWork[],
  workPageCounts: number[],
  sourcePageCount: number,
  introductionPageCount: number,
  hasIntroduction: boolean,
  closingPageCount: number,
  hasClosing: boolean,
  closingTitle: string,
): FinishedTocLayout | null {
  let tocPageCount = 1;
  const seenCounts = new Set<number>();
  for (let iteration = 0; iteration <= works.length + 3; iteration += 1) {
    if (seenCounts.has(tocPageCount)) return null;
    seenCounts.add(tocPageCount);

    let nextPage = 2 + tocPageCount;
    const introductionPageNumber = hasIntroduction ? nextPage : undefined;
    if (hasIntroduction) nextPage += introductionPageCount;
    const pageNumbers = workPageCounts.map((pageCount) => {
      const start = nextPage;
      nextPage += 1 + pageCount;
      return start;
    });
    const closingPageNumber = hasClosing ? nextPage : undefined;
    if (hasClosing) nextPage += closingPageCount;
    const firstSourcePageNumber = nextPage;
    const colophonPageNumber = firstSourcePageNumber + sourcePageCount;

    const rows: TocRow[] = [];
    if (introductionPageNumber !== undefined) {
      rows.push({ entry: { kind: "introduction", workIndex: -1, pageNumber: introductionPageNumber }, title: "はじめに" });
    }
    works.forEach((work, workIndex) => rows.push({
      entry: { kind: "work", workIndex, pageNumber: pageNumbers[workIndex] ?? 0 },
      title: work.title,
      author: work.author,
    }));
    if (closingPageNumber !== undefined) {
      rows.push({ entry: { kind: "closing", workIndex: -1, pageNumber: closingPageNumber }, title: closingTitle });
    }

    const pages = paginateTocRows(rows);
    if (pages.length === tocPageCount) {
      return {
        pages,
        pageNumbers,
        introductionPageNumber,
        closingPageNumber,
        firstSourcePageNumber,
        colophonPageNumber,
      };
    }
    tocPageCount = pages.length;
  }
  return null;
}

export type FinishedBookLayout = {
  bodyPageCount: number;
  tocLayout: FinishedTocLayout;
  sourcePageCount: number;
  firstSourcePageNumber: number;
  colophonPageNumber: number;
  unpaddedPageCount: number;
  paddingPageCount: number;
  totalPageCount: number;
  introductionPages: LayoutUnit[][][];
  closingPages: LayoutUnit[][][];
  introductionPageNumber?: number;
  closingPageNumber?: number;
};

/**
 * Mirrors the interior pages assembled by /final: whole-book title, paginated
 * TOC, each work's title and body, four works per sources page, colophon, and
 * the existing perfect-binding blank-page policy. Covers are not counted.
 */
export function calculateFinishedBookLayout(
  works: TocWork[],
  workPageCounts: number[],
  layoutVersion: BodyLayoutVersion = CURRENT_BODY_LAYOUT_VERSION,
  rawEditorNotes?: EditorNotesV1,
  measureLatinWord?: LatinWordMeasurer,
  measuredSourcePages?: number,
): FinishedBookLayout | null {
  if (
    works.length === 0 ||
    works.length !== workPageCounts.length ||
    workPageCounts.some((count) => !Number.isInteger(count) || count < 1)
  ) {
    return null;
  }

  const parsedNotes = parseEditorNotes(rawEditorNotes);
  if (!parsedNotes.ok) return null;
  const editorNotes = parsedNotes.value;
  const introductionPages = editorNotes?.introduction
    ? splitEditorNoteIntoPages(editorNotes.introduction, "はじめに", measureLatinWord)
    : [];
  const closingHeading = editorNotes?.closing?.kind === "ending" ? "おわりに" : "あとがき";
  const closingPages = editorNotes?.closing
    ? splitEditorNoteIntoPages(editorNotes.closing.text, closingHeading, measureLatinWord)
    : [];
  const bodyPageCount = workPageCounts.reduce((sum, count) => sum + count, 0);
  const minimumSources = Math.ceil(works.length / SOURCE_WORKS_PER_PAGE);
  const sourcePageCount = measuredSourcePages ?? minimumSources;
  if (!Number.isSafeInteger(sourcePageCount) || sourcePageCount < minimumSources) return null;
  const hasEditorSections = introductionPages.length > 0 || closingPages.length > 0;
  const calculatedTocLayout = hasEditorSections
    ? calculateFinishedTocLayout(
      works, workPageCounts, sourcePageCount, introductionPages.length,
      introductionPages.length > 0, closingPages.length, closingPages.length > 0, closingHeading,
    )
    : calculateTocLayout(works, workPageCounts);
  if (!calculatedTocLayout) return null;
  const tocLayout: FinishedTocLayout = calculatedTocLayout;
  const firstSourcePageNumber = hasEditorSections
    ? tocLayout.firstSourcePageNumber!
    : tocLayout.colophonPageNumber;
  const colophonPageNumber = hasEditorSections
    ? tocLayout.colophonPageNumber
    : tocLayout.colophonPageNumber + sourcePageCount;
  const unpaddedPageCount =
    1 + // whole-book title page
    tocLayout.pages.length +
    introductionPages.length +
    works.length + // one title page per work
    bodyPageCount +
    closingPages.length +
    sourcePageCount +
    1; // colophon
  const totalPageCount = padPerfectBindingBodyPageCount(unpaddedPageCount, layoutVersion);

  if (totalPageCount === null) return null;

  return {
    bodyPageCount,
    tocLayout,
    sourcePageCount,
    firstSourcePageNumber,
    colophonPageNumber,
    unpaddedPageCount,
    paddingPageCount: totalPageCount - unpaddedPageCount,
    totalPageCount,
    introductionPages,
    closingPages,
    ...(tocLayout.introductionPageNumber !== undefined ? { introductionPageNumber: tocLayout.introductionPageNumber } : {}),
    ...(tocLayout.closingPageNumber !== undefined ? { closingPageNumber: tocLayout.closingPageNumber } : {}),
  };
}
