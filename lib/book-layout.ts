import {
  CURRENT_BODY_LAYOUT_VERSION,
  padPerfectBindingBodyPageCount,
  type BodyLayoutVersion,
} from "./production.ts";
import { parseEditorNotes, type EditorNotesV1 } from "./editor-notes.ts";

export const CHARS_PER_COLUMN = 40;
export const COLUMNS_PER_PAGE = 16;
export const BODY_RUBY_ENABLED = true;
export const SOURCE_WORKS_PER_PAGE = 4;

export type LayoutUnit = {
  type: "text";
  text: string;
  ruby?: string;
};

export type TocWork = { id: string; title: string; author?: string };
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

export function unitCharacterCount(unit: LayoutUnit): number {
  return Array.from(unit.text).length;
}

export type PositionedLayoutRun = {
  text: string;
  ruby?: string;
  characterCount: number;
  inlineOffset: number;
};

/** Coalesce adjacent plain glyphs for the isolated PDF renderer without changing their em positions. */
export function groupLayoutUnitsForRendering(units: readonly LayoutUnit[]): PositionedLayoutRun[] {
  const runs: PositionedLayoutRun[] = [];
  let inlineOffset = 0;
  for (const unit of units) {
    const characterCount = unitCharacterCount(unit);
    const previous = runs.at(-1);
    if (!unit.ruby && previous && !previous.ruby) {
      previous.text += unit.text;
      previous.characterCount += characterCount;
    } else {
      runs.push({
        text: unit.text,
        ...(unit.ruby ? { ruby: unit.ruby } : {}),
        characterCount,
        inlineOffset,
      });
    }
    inlineOffset += characterCount;
  }
  return runs;
}

function isLineStartKinsoku(char: string) {
  return "、。，．：；？！‼⁇⁈⁉・ヽヾ々ー）］】〕〉》」』〙〗〟’”｣｝〉》".includes(char);
}

function isLineEndKinsoku(char: string) {
  return "「『（［【〔〈《〘〖〝‘“".includes(char);
}

function plainTextUnits(text: string): LayoutUnit[] {
  return Array.from(text, (char) => ({ type: "text" as const, text: char }));
}

function appendLayoutUnits(target: LayoutUnit[], source: LayoutUnit[]): void {
  for (const unit of source) target.push(unit);
}

function textToLayoutUnits(text: string, enableRuby: boolean): LayoutUnit[] {
  if (!text) return [];

  const units: LayoutUnit[] = [];
  const rubyPattern = /｜([^《\n]+)《([^》\n]+)》|([一-龯々〆ヵヶ]+)《([^》\n]+)》/g;
  let cursor = 0;
  let match: RegExpExecArray | null;

  while ((match = rubyPattern.exec(text)) !== null) {
    appendLayoutUnits(units, plainTextUnits(text.slice(cursor, match.index)));
    const base = match[1] ?? match[3];
    const reading = match[2] ?? match[4];
    if (enableRuby) units.push({ type: "text", text: base, ruby: reading });
    else appendLayoutUnits(units, plainTextUnits(base));
    cursor = match.index + match[0].length;
  }

  appendLayoutUnits(units, plainTextUnits(text.slice(cursor)));
  return units;
}

function splitParagraphIntoColumns(units: LayoutUnit[]): LayoutUnit[][] {
  const columns: LayoutUnit[][] = [];
  let current: LayoutUnit[] = [];
  let currentCharacterCount = 0;

  const flush = () => {
    if (!current.length) return;
    columns.push(current);
    current = [];
    currentCharacterCount = 0;
  };

  for (const unit of units) {
    const characters = Array.from(unit.text);
    const firstChar = characters[0];
    const lastChar = characters[characters.length - 1];
    const unitLength = unitCharacterCount(unit);
    if (!firstChar) continue;
    if (unit.text === "\n") {
      flush();
      continue;
    }

    if (currentCharacterCount + unitLength > CHARS_PER_COLUMN) {
      if (isLineStartKinsoku(firstChar) && current.length > 0) {
        const last = current.pop();
        if (last) currentCharacterCount -= unitCharacterCount(last);
        flush();
        if (last) {
          current.push(last);
          currentCharacterCount += unitCharacterCount(last);
        }
        current.push(unit);
        currentCharacterCount += unitLength;
        continue;
      }
      flush();
    }

    if (currentCharacterCount + unitLength === CHARS_PER_COLUMN && isLineEndKinsoku(lastChar)) flush();
    current.push(unit);
    currentCharacterCount += unitLength;
  }

  flush();
  return columns;
}

/** Plain-text pagination for user-authored notes. A literal LF starts a new vertical paragraph. */
export function splitEditorNoteIntoPages(text: string, heading: string): LayoutUnit[][][] {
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
      ...plainTextUnits(paragraph),
    ];
    columns.push(...splitParagraphIntoColumns(units));
  }

  const pages: LayoutUnit[][][] = [];
  const firstPageColumns = columns.slice(0, COLUMNS_PER_PAGE - 1);
  pages.push(firstPageColumns);
  for (let start = COLUMNS_PER_PAGE - 1; start < columns.length; start += COLUMNS_PER_PAGE) {
    pages.push(columns.slice(start, start + COLUMNS_PER_PAGE));
  }
  if (pages.length === 0) pages.push([]);
  // The heading occupies a fixed column on page one and is rendered separately.
  void heading;
  return pages;
}

export function splitTextIntoColumns(text: string, enableRuby = BODY_RUBY_ENABLED): LayoutUnit[][] {
  const units: LayoutUnit[] = [];
  const paragraphs = text
    .split(/\r?\n(?:[ \t]*\r?\n)+/)
    .map((paragraph) => paragraph.replace(/\r?\n/g, ""))
    .filter((paragraph) => paragraph.trim());

  paragraphs.forEach((paragraph, index) => {
    if (index > 0) units.push({ type: "text", text: "\n" });
    const normalizedParagraph = paragraph.replace(/^　+/, "");
    if (!normalizedParagraph.startsWith("「")) units.push({ type: "text", text: "　" });
    appendLayoutUnits(units, textToLayoutUnits(normalizedParagraph, enableRuby));
  });

  return splitParagraphIntoColumns(units);
}

export function splitTextIntoPages(text: string, enableRuby = BODY_RUBY_ENABLED): LayoutUnit[][][] {
  const columns = splitTextIntoColumns(text, enableRuby);
  const pages: LayoutUnit[][][] = [];
  for (let index = 0; index < columns.length; index += COLUMNS_PER_PAGE) {
    pages.push(columns.slice(index, index + COLUMNS_PER_PAGE));
  }
  if (pages.length === 0) pages.push([]);
  return pages;
}

export function estimateBodyPageCount(text: string): number {
  return splitTextIntoPages(text).length;
}

function estimateTocColumnsForLabel(title: string, author: string | undefined, pageNumber: number): number {
  const authorPart = author?.trim() ? `${author.trim()}　` : "";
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
    ? splitEditorNoteIntoPages(editorNotes.introduction, "はじめに")
    : [];
  const closingHeading = editorNotes?.closing?.kind === "ending" ? "おわりに" : "あとがき";
  const closingPages = editorNotes?.closing
    ? splitEditorNoteIntoPages(editorNotes.closing.text, closingHeading)
    : [];
  const bodyPageCount = workPageCounts.reduce((sum, count) => sum + count, 0);
  const sourcePageCount = Math.ceil(works.length / SOURCE_WORKS_PER_PAGE);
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
