"use client";

import { ShopFooter } from "../shop-footer";
import "@fontsource/shippori-mincho/500.css";
import "@fontsource/zen-maru-gothic/400.css";
import { PurchasePanel } from "./purchase-panel";
import styles from "../purchase.module.css";
import Link from "next/link";
import { createRoot } from "react-dom/client";
import { checkCoverLettering } from "@/lib/cover-renderer";
import { flushSync } from "react-dom";
import Image from "next/image";
import {
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useRouter } from "next/navigation";

import {
  bookLayoutKey,
  loadBookData,
  type BookData,
} from "@/lib/book";
import {
  FINAL_PRELOADED_WORKS_SESSION_KEY,
  FINAL_TYPOGRAPHY_SESSION_KEY,
  NOTO_SERIF_JP_UNAVAILABLE_MESSAGE,
  parseFinalPreviewWorkTexts,
  type FinalBodyTypography,
  type FinalPreviewWorkText,
} from "@/lib/final-typography-preview";
import { ensureNotoSerifJpLoaded } from "@/lib/noto-serif-jp-preview";
import { CreationProgress } from "@/app/creation-progress";
import { CoverFrontPreview } from "@/app/cover-front-preview";
import { formatAozoraAuthorDisplayName } from "@/lib/aozora-author-display";
import { CURRENT_BODY_LAYOUT_VERSION, isSubmissionPageCount } from "@/lib/production";
import {
  BODY_RUBY_ENABLED,
  CHARS_PER_COLUMN,
  calculateFinishedBookLayout,
  groupLayoutUnitsForRendering,
  romanNumeralAt,
  padBodyColumnsForPage,
  SOURCE_WORKS_PER_PAGE,
  splitEditorNoteIntoPages,
  splitAozoraTextIntoPages,
  segmentLatinGraphemes,
  unitAdvanceEm,
  unitCharacterCount,
  type LayoutUnit,
  type LatinWordMeasurement,
  type LatinWordMeasurer,
  type TocEntry,
} from "@/lib/book-layout";
import { decodeAozoraGaijiDescription, UNRESOLVED_AOZORA_GAIJI_MARKER } from "@/lib/aozora-text";

/* =========================================================
   基本設定
========================================================= */

const AOZORA_REQUEST_TIMEOUT_MS = 30_000;

function printFontFamily(bodyTypography: FinalBodyTypography): string {
  return bodyTypography === "noto-serif-jp" ? '"Noto Serif JP", serif' : "serif";
}

function printHeadingFontFamily(bodyTypography: FinalBodyTypography): string {
  return process.env.NODE_ENV === "development" || isIsolatedPdfRenderer()
    ? '"Noto Serif JP", serif'
    : printFontFamily(bodyTypography);
}

const PAGE_WIDTH = "105mm";
const PAGE_HEIGHT = "148mm";

const BODY_FONT_SIZE_PT = 8.5;
const BODY_FONT_SIZE = `${BODY_FONT_SIZE_PT}pt`;
const BODY_FONT_SIZE_PX = BODY_FONT_SIZE_PT * 96 / 72;
const POINT_TO_MM = 25.4 / 72;
const BODY_COLUMN_SAFETY_MM = 2;

const CONTENT_WIDTH = "87mm";

const CONTENT_HEIGHT = "126mm";
// 1字を1emで描画するため、分割上限とCSS上の実寸が一致する。
// 8.5pt × 40字 = 約119.94mm。2mmを印刷・フォント丸めの安全余白にする。
const BODY_COLUMN_HEIGHT = `${(
  BODY_FONT_SIZE_PT * POINT_TO_MM * CHARS_PER_COLUMN +
  BODY_COLUMN_SAFETY_MM
).toFixed(2)}mm`;

const COLUMN_WIDTH = "5.4mm";

/* The body starts below the page header area and has a separate safe bottom. */
const BODY_TOP_OFFSET = "10mm";

function isIsolatedPdfRenderer(): boolean {
  return typeof window !== "undefined" &&
    (window as Window & { __AMUHON_PDF_RENDERER_V1__?: boolean }).__AMUHON_PDF_RENDERER_V1__ === true;
}

function verticalTitle(title: string) {
  const parts = [];
  let from = 0;
  for (let i = 0; i < title.length; i++) {
    const marker = romanNumeralAt(title, i);
    if (!marker) continue;
    parts.push(title.slice(from, i), <span key={i} className="print-character-cell--tate-chu-yoko">{marker}</span>);
    from = i + marker.length;
    i = from - 1;
  }
  return from ? [...parts, title.slice(from)] : title;
}

function collectLatinWords(works: readonly WorkText[], data: BookData): string[] {
  const words = new Set<string>();
  const collect: LatinWordMeasurer = (word) => {
    words.add(word);
    return 1;
  };
  for (const work of works) splitAozoraTextIntoPages(work.text, 1, BODY_RUBY_ENABLED, collect);
  if (data.editorNotes?.introduction) {
    splitEditorNoteIntoPages(data.editorNotes.introduction, "はじめに", collect);
  }
  if (data.editorNotes?.closing) {
    const heading = data.editorNotes.closing.kind === "ending" ? "おわりに" : "あとがき";
    splitEditorNoteIntoPages(data.editorNotes.closing.text, heading, collect);
  }
  return [...words];
}

async function measureLatinWordsInRenderedFont(
  words: readonly string[],
  bodyTypography: FinalBodyTypography,
): Promise<Record<string, LatinWordMeasurement>> {
  await document.fonts.ready;
  const host = document.createElement("div");
  host.setAttribute("aria-hidden", "true");
  host.lang = "ja";
  host.style.cssText = "position:fixed;left:-100000px;top:0;visibility:hidden;pointer-events:none;contain:layout style;";

  const probe = document.createElement("span");
  probe.style.cssText = [
    "position:absolute",
    "display:block",
    "writing-mode:horizontal-tb",
    "text-orientation:mixed",
    "inline-size:max-content",
    "block-size:1em",
    "box-sizing:border-box",
    `font-family:${printFontFamily(bodyTypography)}`,
    `font-size:${BODY_FONT_SIZE}`,
    "font-weight:400",
    "font-style:normal",
    "line-height:1",
    "letter-spacing:0",
    "text-align:start",
    "white-space:nowrap",
    "padding:0",
    "border:0",
    "margin:0",
  ].join(";");
  host.append(probe);
  document.body.append(host);

  try {
    const fontSizePx = Number.parseFloat(getComputedStyle(probe).fontSize);
    if (!Number.isFinite(fontSizePx) || fontSizePx <= 0 || Math.abs(fontSizePx - BODY_FONT_SIZE_PX) > 0.1) {
      throw new Error("latin_measure_font_size_mismatch");
    }
    const computed = getComputedStyle(probe);
    const canvas = document.createElement("canvas");
    const context = canvas.getContext("2d");
    if (!context) throw new Error("latin_measure_canvas_unavailable");
    const canvasFont = [computed.fontStyle, computed.fontWeight, computed.fontSize, computed.fontFamily].join(" ");
    const inkRasterScale = 8;
    const measurements: Record<string, LatinWordMeasurement> = {};
    for (const word of words) {
      probe.textContent = word;
      const rect = probe.getBoundingClientRect();
      const range = document.createRange();
      range.selectNodeContents(probe);
      const textRect = range.getBoundingClientRect();
      const blockSizePx = Number.parseFloat(computed.height);
      const inlineAdvancePx = textRect.width;
      context.setTransform(1, 0, 0, 1, 0, 0);
      context.font = canvasFont;
      context.textAlign = "left";
      context.textBaseline = "alphabetic";
      context.direction = "ltr";
      const inkMetrics = context.measureText(word);
      const canvasAdvancePx = inkMetrics.width;
      if (!Number.isFinite(blockSizePx) || Math.abs(blockSizePx - fontSizePx) > 0.1 ||
          !Number.isFinite(inlineAdvancePx) || inlineAdvancePx <= 0 ||
          !Number.isFinite(rect.width) || Math.abs(rect.width - inlineAdvancePx) > 0.1) {
        throw new Error("latin_measure_run_geometry_invalid");
      }
      if (!Number.isFinite(canvasAdvancePx) || Math.abs(canvasAdvancePx - inlineAdvancePx) > 0.25) {
        throw new Error("latin_measure_canvas_advance_mismatch");
      }
      if (!Number.isFinite(inkMetrics.actualBoundingBoxLeft)) throw new Error("latin_measure_canvas_left_not_finite");
      if (!Number.isFinite(inkMetrics.actualBoundingBoxRight)) throw new Error("latin_measure_canvas_right_not_finite");
      if (inkMetrics.actualBoundingBoxRight <= 0) throw new Error("latin_measure_canvas_right_empty");
      // Use the same loaded font at 8x resolution so the ink edge comes from
      // painted pixels rather than a nominal glyph box that may overhang.
      const rasterPaddingPx = fontSizePx * 2;
      const rasterBaselinePx = fontSizePx * 2;
      canvas.width = Math.ceil((canvasAdvancePx + rasterPaddingPx * 2) * inkRasterScale);
      canvas.height = Math.ceil(fontSizePx * 4 * inkRasterScale);
      context.setTransform(inkRasterScale, 0, 0, inkRasterScale, 0, 0);
      context.font = canvasFont;
      context.textAlign = "left";
      context.textBaseline = "alphabetic";
      context.direction = "ltr";
      context.fillStyle = "#000";
      context.fillText(word, rasterPaddingPx, rasterBaselinePx);
      const pixels = context.getImageData(0, 0, canvas.width, canvas.height);
      let minInkX = Number.POSITIVE_INFINITY;
      let maxInkX = -1;
      for (let pixelIndex = 3; pixelIndex < pixels.data.length; pixelIndex += 4) {
        if ((pixels.data[pixelIndex] ?? 0) < 24) continue;
        const pixelX = ((pixelIndex >>> 2) % pixels.width);
        minInkX = Math.min(minInkX, pixelX);
        maxInkX = Math.max(maxInkX, pixelX);
      }
      if (!Number.isFinite(minInkX) || maxInkX < minInkX) {
        throw new Error("latin_measure_canvas_ink_empty");
      }
      measurements[word] = {
        advanceEm: inlineAdvancePx / fontSizePx,
        leadingBearingEm: (minInkX / inkRasterScale - rasterPaddingPx) / fontSizePx,
        trailingBearingEm: (rasterPaddingPx + canvasAdvancePx - (maxInkX + 1) / inkRasterScale) / fontSizePx,
      };
    }

    // Long words are not fatal by themselves. Premeasure grapheme-safe
    // substrings so the shared layout can wrap them at actual column width.
    for (const word of words) {
      if ((measurements[word]?.advanceEm ?? 0) <= CHARS_PER_COLUMN + 1e-8) continue;
      const graphemes = segmentLatinGraphemes(word);
      for (let start = 0; start < graphemes.length; start += 1) {
        let candidate = "";
        for (let end = start; end < graphemes.length; end += 1) {
          candidate += graphemes[end];
          const knownMeasurement = measurements[candidate];
          if (knownMeasurement) {
            if (knownMeasurement.advanceEm > CHARS_PER_COLUMN + 1e-8) break;
            continue;
          }
          context.setTransform(1, 0, 0, 1, 0, 0);
          context.font = canvasFont;
          context.textAlign = "left";
          context.textBaseline = "alphabetic";
          context.direction = "ltr";
          const metrics = context.measureText(candidate);
          const advanceEm = metrics.width / fontSizePx;
          if (!Number.isFinite(advanceEm) || advanceEm <= 0) throw new Error("latin_measure_fragment_invalid");
          measurements[candidate] = {
            advanceEm,
            leadingBearingEm: (metrics.actualBoundingBoxLeft ?? 0) / fontSizePx,
            trailingBearingEm: (metrics.width - (metrics.actualBoundingBoxRight ?? metrics.width)) / fontSizePx,
          };
          if (advanceEm > CHARS_PER_COLUMN + 1e-8) break;
        }
      }
    }
    return measurements;
  } finally {
    host.remove();
  }
}

function inspectRenderedLatinWordSpacing(root: ParentNode = document): {
  pairCount: number;
  expectedGapPx: number;
  minMeasuredGapPx: number;
  maxMeasuredGapPx: number;
  maxGapErrorPx: number;
  maxRunWidthErrorPx: number;
  passed: boolean;
} {
  let pairCount = 0;
  let expectedGapPx = 0;
  let minMeasuredGapPx = Number.POSITIVE_INFINITY;
  let maxMeasuredGapPx = 0;
  let maxGapErrorPx = 0;
  let maxRunWidthErrorPx = 0;
  for (const column of root.querySelectorAll<HTMLElement>(".body-content > div")) {
    const fontSizePx = Number.parseFloat(getComputedStyle(column).fontSize);
    const cells = [...column.querySelectorAll<HTMLElement>(":scope > .print-character-cell")];
    for (let index = 0; index + 2 < cells.length; index += 1) {
      const previous = cells[index];
      const space = cells[index + 1];
      const next = cells[index + 2];
      if (!previous?.classList.contains("print-character-cell--latin-word") ||
          !space?.classList.contains("print-character-cell--latin-word-space") ||
          !next?.classList.contains("print-character-cell--latin-word")) continue;

      const previousRange = document.createRange();
      previousRange.selectNodeContents(previous);
      const previousTextRect = previousRange.getBoundingClientRect();
      const nextRange = document.createRange();
      nextRange.selectNodeContents(next);
      const nextTextRect = nextRange.getBoundingClientRect();
      const spaceRect = space.getBoundingClientRect();
      const previousCellRect = previous.getBoundingClientRect();
      const nextCellRect = next.getBoundingClientRect();
      const previousTrailingBearingEm = Number.parseFloat(previous.dataset.trailingBearingEm ?? "NaN");
      const nextLeadingBearingEm = Number.parseFloat(next.dataset.leadingBearingEm ?? "NaN");
      const layoutGapPx = nextCellRect.top - previousCellRect.bottom;
      const measuredGapPx = layoutGapPx +
        (previousTrailingBearingEm + nextLeadingBearingEm) * fontSizePx;
      expectedGapPx = fontSizePx;
      const previousWidthErrorPx = previousCellRect.height - previousTextRect.height;
      const nextWidthErrorPx = nextCellRect.height - nextTextRect.height;
      minMeasuredGapPx = Math.min(minMeasuredGapPx, measuredGapPx);
      maxMeasuredGapPx = Math.max(maxMeasuredGapPx, measuredGapPx);
      maxGapErrorPx = Math.max(
        maxGapErrorPx,
        Math.abs(measuredGapPx - expectedGapPx),
        Math.abs(spaceRect.height - layoutGapPx),
      );
      maxRunWidthErrorPx = Math.max(maxRunWidthErrorPx, Math.abs(previousWidthErrorPx), Math.abs(nextWidthErrorPx));
      pairCount += 1;
    }
  }
  return {
    pairCount,
    expectedGapPx,
    minMeasuredGapPx: pairCount > 0 ? minMeasuredGapPx : 0,
    maxMeasuredGapPx,
    maxGapErrorPx,
    maxRunWidthErrorPx,
    passed: maxGapErrorPx <= 0.25 && maxRunWidthErrorPx <= 0.25,
  };
}

/* =========================================================
   型
========================================================= */

type WorkText = {
  sourceSha256?: string;
  id: string;
  title: string;
  author: string;
  text: string;
  error?: string;
};

const COVER_PAGE_COUNT_SESSION_KEY = "amuhon-cover-page-count";

const ENABLE_RUBY = BODY_RUBY_ENABLED;

/* =========================================================
   表紙
========================================================= */

function CoverPage({
  data,
  pageCount,
}: {
  data: BookData;
  pageCount: number;
}) {
  return (
    <div
      className={`print-page cover-page cover-page--${data.coverStyle}`}
      data-selected-cover-style={data.coverStyle}
      data-selected-cover-color={data.coverColor}
      style={{
        width: PAGE_WIDTH,
        height: PAGE_HEIGHT,
        background: "#f3ead2",
        boxSizing: "border-box",
        position: "relative",
        overflow: "hidden",
      }}
    >
      <CoverFrontPreview
        title={data.title}
        editor={data.editor}
        coverStyle={data.coverStyle}
        coverTitle={data.coverTitle} coverColor={data.coverColor}
        pageCount={pageCount}
        className="absolute inset-0 h-full w-full rounded-none shadow-none"
      />
    </div>
  );
}

/* =========================================================
   共通ページ
========================================================= */

function VerticalPage({
  children,
  pageNumber,
  bodyTypography = "serif",
}: {
  children?: ReactNode;
  pageNumber?: number;
  bodyTypography?: FinalBodyTypography;
}) {
  return (
    <div
      className="print-page"
      style={{
        width: PAGE_WIDTH,
        height: PAGE_HEIGHT,
        background: "#f8f3df",
        boxSizing: "border-box",
        position: "relative",
        overflow: "visible",
        fontFamily: printFontFamily(bodyTypography),
      }}
    >
      {children}

      {pageNumber !== undefined ? (
        <div
          className="print-page__number"
          data-noto-inspection-kind={bodyTypography === "noto-serif-jp" ? "page-number" : undefined}
        >
          {pageNumber}
        </div>
      ) : null}
    </div>
  );
}

/* =========================================================
   タイトルページ
========================================================= */

function TitlePage({
  title,
  author,
  pageNumber,
  bodyTypography,
}: {
  title: string;
  author?: string;
  pageNumber?: number;
  bodyTypography: FinalBodyTypography;
}) {
  return (
    <VerticalPage
      pageNumber={pageNumber}
      bodyTypography={bodyTypography}
    >
      <div
        className="print-title-page__content"
        style={{
          width: CONTENT_WIDTH,
          height: CONTENT_HEIGHT,
          margin: "0 auto",
          display: "flex",
          flexDirection: "row-reverse",
          alignItems: "center",
          justifyContent: "center",
          gap: "8mm",
          writingMode: "vertical-rl",
          textOrientation: "mixed",
        }}
      >
        <div
          data-noto-inspection-kind={bodyTypography === "noto-serif-jp" ? "title" : undefined}
          style={{
            fontSize: "13pt",
            lineHeight: 1.8,
            letterSpacing: "0.04em",
            fontFamily: printHeadingFontFamily(bodyTypography),
            fontWeight: 400,
          }}
        >
          {verticalTitle(title)}
        </div>

        {author ? (
          <div
            data-noto-inspection-kind={bodyTypography === "noto-serif-jp" ? "title" : undefined}
            style={{
              fontSize: "8pt",
              color: "#555",
              lineHeight: 1.8,
              fontFamily: printHeadingFontFamily(bodyTypography),
              fontWeight: 400,
            }}
          >
            {author}
          </div>
        ) : null}
      </div>
    </VerticalPage>
  );
}

/* =========================================================
   目次
========================================================= */



function TableOfContents({
  works,
  entries,
  editorNotes,
  bodyTypography,
}: {
  works: WorkText[];
  entries: TocEntry[];
  editorNotes?: BookData["editorNotes"];
  bodyTypography: FinalBodyTypography;
}) {
  return (
    <VerticalPage bodyTypography={bodyTypography}>
      <div
        className="print-toc-page__content"
        style={{
          position: "absolute",
          inset: 0,
          display: "flex",
          flexDirection: "row-reverse",
          alignItems: "center",
          justifyContent: "center",
          gap: "3mm",
          writingMode: "vertical-rl",
          textOrientation: "upright",
          fontFamily: printHeadingFontFamily(bodyTypography),
          boxSizing: "border-box",
          padding: "12mm",
        }}
      >
        {/* 作品タイトルとページ番号を、ひとつの縦書き列にする */}
        <div
          style={{
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            justifyContent: "center",
            gap: "3mm",
            flexShrink: 0,
          }}
        >
          {entries.map((entry) => {
            const kind = entry.kind ?? "work";
            const work = kind === "work" && entry.workIndex !== undefined ? works[entry.workIndex] : undefined;
            const title = kind === "introduction" ? "はじめに"
              : kind === "closing" ? editorNotes?.closing?.kind === "ending" ? "おわりに" : "あとがき"
                : work?.title ?? "作品";
            return (
              <div
                key={kind === "work" ? work?.id ?? `work-${entry.workIndex}` : kind}
                style={{
                  writingMode: "vertical-rl",
                  textOrientation: "upright",
                  fontSize: "8.5pt",
                  lineHeight: 1.6,
                  whiteSpace: "normal",
                  overflowWrap: "anywhere",
                  height: "124mm",
                  flex: "0 0 auto",
                }}
              >
                <span data-noto-inspection-kind={bodyTypography === "noto-serif-jp" ? "toc" : undefined}>
                  {verticalTitle(title)}
                  {work?.author?.trim() ? `　${formatAozoraAuthorDisplayName(work.author).trim()}` : ""}
                  {"　"}
                </span>
                <span
                  data-noto-inspection-kind={bodyTypography === "noto-serif-jp" ? "page-number" : undefined}
                  style={{
                    fontSize: "7.5pt",
                    color: "#a15b46",
                    textOrientation: "mixed",
                    textCombineUpright: "all",
                    whiteSpace: "nowrap",
                  }}
                >
                  {entry.pageNumber}
                </span>
              </div>
            );
          })}
        </div>
      </div>
    </VerticalPage>
  );
}
/* =========================================================
   本文ページ
========================================================= */

function BodyPage({
  columns,
  alignment = "start",
  pageNumber,
  bodyTypography,
  heading,
}: {
  columns: LayoutUnit[][];
  alignment?: "start" | "center";
  pageNumber: number;
  bodyTypography: FinalBodyTypography;
  heading?: string;
}) {
  const paddedColumns = padBodyColumnsForPage(columns, alignment, Boolean(heading));
  const useCompactTextRuns = process.env.NODE_ENV === "development" ||
    process.env.AMUHON_PDF_RENDERER_INTERNAL_MODE === "true" ||
    isIsolatedPdfRenderer();

  return (
    <VerticalPage
      pageNumber={pageNumber}
      bodyTypography={bodyTypography}
    >
      <div
        className="body-content"
        data-body-typography={bodyTypography}
        style={{
          width: CONTENT_WIDTH,

          height: BODY_COLUMN_HEIGHT,
          position: "absolute",
          top: BODY_TOP_OFFSET,
          left: "50%",
          transform: "translateX(-50%)",

          display: "flex",
          flexDirection: "row-reverse",
          alignItems: "flex-start",
          justifyContent: "flex-start",

          overflow: "visible",
        }}
      >
        {heading ? (
          <div
            lang="ja"
            data-noto-inspection-kind={bodyTypography === "noto-serif-jp" ? "editor-note-heading" : undefined}
            style={{
              width: COLUMN_WIDTH,
              height: BODY_COLUMN_HEIGHT,
              flex: `0 0 ${COLUMN_WIDTH}`,
              boxSizing: "border-box",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              writingMode: "vertical-rl",
              textOrientation: "mixed",
              fontFamily: printHeadingFontFamily(bodyTypography),
              fontSize: "12pt",
              lineHeight: 1.8,
              fontWeight: 400,
              letterSpacing: "0.04em",
            }}
          >
            {heading}
          </div>
        ) : null}
        {paddedColumns.map(
          (
            column,
            columnIndex,
          ) => (
            <div
              key={columnIndex}
              lang="ja"
              style={{
                width: COLUMN_WIDTH,

                height: BODY_COLUMN_HEIGHT,
                position: "relative",

                flex: `0 0 ${COLUMN_WIDTH}`,

                boxSizing: "border-box",

                writingMode:
                  "vertical-rl",

                textOrientation:
                  "mixed",

                fontFamily: bodyTypography === "noto-serif-jp" ? '"Noto Serif JP", serif' : "serif",

                fontSize:
                  BODY_FONT_SIZE,

                lineHeight: 1,
                letterSpacing: "0",

                lineBreak: "strict",

                wordBreak: "normal",

                overflowWrap:
                  "normal",

                whiteSpace:
                  "nowrap",

                /*
                 * ここで切らない。
                 */
                overflow: "visible",
              }}
            >
              {column
                ? (useCompactTextRuns
                  ? groupLayoutUnitsForRendering(column)
                  : column.map((unit, unitIndex) => ({
                    text: unit.text,
                    ...(unit.ruby ? { ruby: unit.ruby } : {}),
                    ...(unit.orientation ? { orientation: unit.orientation } : {}),
                    ...(unit.kind ? { kind: unit.kind } : {}),
                    ...(unit.advanceEm !== undefined ? { advanceEm: unitAdvanceEm(unit) } : {}),
                    ...(unit.leadingBearingEm !== undefined ? { leadingBearingEm: unit.leadingBearingEm } : {}),
                    ...(unit.trailingBearingEm !== undefined ? { trailingBearingEm: unit.trailingBearingEm } : {}),
                    ...(unit.gaijiImage ? { gaijiImage: unit.gaijiImage } : {}),
                    characterCount: unitCharacterCount(unit),
                    inlineOffset: column
                      .slice(0, unitIndex)
                      .reduce((total, previous) => total + unitAdvanceEm(previous), 0),
                  }))).map((run, runIndex) => (
                    <span
                      key={runIndex}
                      className={`print-character-cell${run.orientation === "sideways" ? " print-character-cell--sideways" : ""}${run.kind === "latin-word" ? " print-character-cell--latin-word" : ""}${run.kind === "latin-word-space" ? " print-character-cell--latin-word-space" : ""}${run.kind === "tate-chu-yoko" ? " print-character-cell--tate-chu-yoko" : ""}${run.gaijiImage && (run.text === "⦅" || run.text === "⦆") ? " print-character-cell--vertical-double-bracket" : ""}`}
                      data-unit-character-count={run.characterCount}
                      data-unit-advance-em={run.advanceEm ?? run.characterCount}
                      data-unit-orientation={run.orientation}
                      data-leading-bearing-em={run.kind === "latin-word" ? run.leadingBearingEm : undefined}
                      data-trailing-bearing-em={run.kind === "latin-word" ? run.trailingBearingEm : undefined}
                      style={{
                        insetInlineStart: `${run.inlineOffset}em`,
                        inlineSize: `${run.advanceEm ?? run.characterCount}em`,
                      }}
                    >
                      {run.gaijiImage ? (
                        <Image
                          className="print-character-cell__gaiji"
                          src={run.gaijiImage.src}
                          alt={run.text}
                          aria-label={`${run.gaijiImage.alt} ${run.text}`}
                          width={16}
                          height={16}
                          unoptimized
                          loading="eager"
                          draggable={false}
                        />
                      ) : run.text}
                      {run.ruby ? (
                        <span className="print-character-cell__ruby" aria-hidden="true">
                          {run.ruby}
                        </span>
                      ) : null}
                    </span>
                  ))
                : null}
            </div>
          ),
        )}
      </div>
    </VerticalPage>
  );
}

type SourceEntry = BookData["works"][number] & { ordinal: number; fragment?: string };

// Measure the same component with the preview font. Split only entries that
// overflow even on an otherwise empty page, never inside a grapheme.
function paginateSources(book: BookData, typography: FinalBodyTypography) {
  const host = document.createElement("div");
  host.style.cssText = "position:absolute;left:-10000px;top:0;visibility:hidden";
  document.body.appendChild(host);
  const root = createRoot(host);
  const pages: SourceEntry[][] = [];
  let current: SourceEntry[] = [];
  function fits(entries: SourceEntry[]) {
    flushSync(() => root.render(<SourcePage works={entries} pageIndex={0} pageCount={1} pageNumber={1} bodyTypography={typography} />));
    const section = host.querySelector("section")!;
    const bottom = section.getBoundingClientRect().bottom - parseFloat(getComputedStyle(section).paddingBottom);
    return section.querySelector("ol")!.getBoundingClientRect().bottom <= bottom;
  }
  try {
    for (const [index, item] of book.works.entries()) {
      const work = { ...item, ordinal: index + 1 };
      if (current.length && (current.length === SOURCE_WORKS_PER_PAGE || !fits([...current, work]))) {
        pages.push(current);
        current = [];
      }
      if (current.length || fits([work])) {
        current.push(work);
        continue;
      }
      const text = Array.from(host.querySelectorAll("li p"), p => p.textContent).join("\n");
      const chars = Array.from(new Intl.Segmenter("ja").segment(text), part => part.segment);
      for (let offset = 0; offset < chars.length;) {
        let low = offset, high = chars.length;
        while (low < high) {
          const mid = Math.ceil((low + high) / 2);
          if (fits([{ ...work, fragment: chars.slice(offset, mid).join("") }])) low = mid;
          else high = mid - 1;
        }
        if (low === offset) throw new Error("source_page_overflow");
        pages.push([{ ...work, fragment: chars.slice(offset, low).join("") }]);
        offset = low;
      }
    }
    if (current.length) pages.push(current);
    return pages;
  } finally {
    root.unmount();
    host.remove();
  }
}

function SourcePage({
  works,
  pageNumber,
  pageIndex,
  pageCount,
  bodyTypography,
}: {
  works: SourceEntry[];
  pageNumber: number;
  pageIndex: number;
  pageCount: number;
  bodyTypography: FinalBodyTypography;
}) {
  return (
    <section className="print-page print-sources-page relative" data-source-page="true" data-noto-inspection-kind={bodyTypography === "noto-serif-jp" ? "sources" : undefined} style={{ width: PAGE_WIDTH, height: PAGE_HEIGHT, background: "#f8f3df", padding: "9mm 9mm 14mm", boxSizing: "border-box", fontFamily: printFontFamily(bodyTypography), color: "#28241f" }}>
      <h2 className="mb-3 border-b border-stone-400 pb-2 text-center text-[10pt] font-semibold">収録作品と出典</h2>
      <p className="mb-1 text-[6.5pt] leading-[1.4]">本文・書誌情報：青空文庫公開カタログおよび各図書カード。</p>
      <p className="mb-2 text-[5.5pt] leading-[1.25] text-stone-700">編む本では、青空文庫の収録本文に準拠し、旧字体・歴史的仮名遣い・当時の表現を原則として保持しています。ただし、製本にあたり、組版や外字の表記を調整する場合があります。</p>
      <ol className="space-y-2 text-[6.5pt] leading-[1.35]">
        {works.map((work, index) => {
          if (work.fragment !== undefined) return <li key={work.id} style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{work.fragment}</li>;
          const metadata = work.sourceMetadata;
          const contributors = work.contributors?.filter((person) => !["著者", "作者", "原著者"].includes(person.role)) ?? [];
          const cardPath = (() => {
            try {
              const url = new URL(work.cardUrl);
              return url.protocol === "https:" && ["www.aozora.gr.jp", "aozora.gr.jp"].includes(url.hostname) ? url.pathname : "";
            } catch { return ""; }
          })();
          return (
            <li key={`${work.id}-${index}`} style={{ overflowWrap: "anywhere" }}>
              <p><span className="mr-1">{work.ordinal}.</span><strong>{work.title}</strong> — {formatAozoraAuthorDisplayName(work.author) || "著者情報なし"}</p>
              {contributors.length > 0 && <p>{contributors.map((person) => `${person.role}：${person.name}`).join("／")}</p>}
              {metadata && [metadata.firstPublication, metadata.baseText, metadata.basePublisher, metadata.inputter, metadata.proofreader].some(Boolean) && (
                <p>{[
                  metadata.firstPublication && `初出：${metadata.firstPublication}`,
                  metadata.baseText && `底本：${metadata.baseText}`,
                  metadata.basePublisher && `出版社：${metadata.basePublisher}`,
                  metadata.inputter && `入力：${metadata.inputter}`,
                  metadata.proofreader && `校正：${metadata.proofreader}`,
                ].filter(Boolean).join("／")}</p>
              )}
              {work.textStyle && <p>青空文庫の文字遣い種別：{work.textStyle}</p>}
              <p>青空文庫 作品ID {work.id}：{cardPath || "図書カード情報"}</p>
              {work.rightsNotice && (work.catalogRights
                ? <p>青空文庫作成ファイル：{work.rightsNotice}</p>
                : <p>利用条件：{work.rightsNotice}</p>)}
            </li>
          );
        })}
      </ol>
      <p className="absolute bottom-[8mm] inset-x-0 text-center text-[6pt] text-stone-600">{pageIndex + 1} / {pageCount}</p>
      <div className="print-page__number" data-noto-inspection-kind={bodyTypography === "noto-serif-jp" ? "page-number" : undefined} aria-hidden="true">{pageNumber}</div>
    </section>
  );
}

/* =========================================================
   奥付
========================================================= */

function ColophonPage({
  pageNumber,
  bodyTypography,
}: {
  pageNumber: number;
  bodyTypography: FinalBodyTypography;
}) {
  return (
    <VerticalPage
      pageNumber={pageNumber}
      bodyTypography={bodyTypography}
    >
      <div
        className="print-colophon-page__content"
        style={{
          width: CONTENT_WIDTH,
          height: CONTENT_HEIGHT,
          margin: "0 auto",
          display: "flex",
          alignItems: "flex-start",
          justifyContent: "center",
          writingMode: "vertical-rl",
          textOrientation: "mixed",
          fontFamily: printFontFamily(bodyTypography),
          fontSize: "7.5pt",
          lineHeight: 1.8,
          paddingTop: "15mm",
          boxSizing: "border-box",
        }}
      >
        <div data-noto-inspection-kind={bodyTypography === "noto-serif-jp" ? "colophon" : undefined}>
          編む本
        </div>
      </div>
    </VerticalPage>
  );
}

/* =========================================================
   Final Page
========================================================= */

export default function FinalPage() {
  const router = useRouter();
  const [
    data,
    setData,
  ] = useState<BookData | null>(
    null,
  );

  const [
    works,
    setWorks,
  ] = useState<WorkText[]>([]);

  const [
    loading,
    setLoading,
  ] = useState(true);

  const [
    error,
    setError,
  ] = useState("");

  const [progress, setProgress] = useState({ completed: 0, total: 0 });
  const [bodyTypography, setBodyTypography] = useState<FinalBodyTypography>("serif");
  const [sourcePages, setSourcePages] = useState<SourceEntry[][]>([]);
  const [latinWordAdvances, setLatinWordAdvances] = useState<Record<string, LatinWordMeasurement> | null>(null);
  const [latinSpacingValidation, setLatinSpacingValidation] = useState<ReturnType<typeof inspectRenderedLatinWordSpacing> | null>(null);
  const [localProofPdfState, setLocalProofPdfState] = useState<"idle" | "rendering" | "saved" | "failed">("idle");
  const [localProofPdfFailureCode, setLocalProofPdfFailureCode] = useState<string | null>(null);
  const localProofPdfRequestRef = useRef(false);
  const loadSequenceRef = useRef(0);
  const loadControllerRef = useRef<AbortController | null>(null);
  const previewSessionSnapshotRef = useRef<{
    typographyRequest: string | null;
    preloadedWorksJson: string | null;
  } | null>(null);

  const loadWorks = async (book: BookData) => {
    loadControllerRef.current?.abort();
    const controller = new AbortController();
    loadControllerRef.current = controller;
    const sequence = ++loadSequenceRef.current;
    setLoading(true);
    setError("");
    setWorks([]);
    setLatinWordAdvances(null);
    setLatinSpacingValidation(null);
    setProgress({ completed: 0, total: book.works.length });

    const results: WorkText[] = [];
    for (const work of book.works) {
      if (controller.signal.aborted) return;
      try {
        if (!work.xhtmlUrl) {
          throw new Error("本文URLが登録されていません。");
        }
        const requestController = new AbortController();
        const timeoutId = window.setTimeout(
          () => requestController.abort(),
          AOZORA_REQUEST_TIMEOUT_MS,
        );
        const abortRequest = () => requestController.abort();
        controller.signal.addEventListener("abort", abortRequest, { once: true });
        let response: Response;
        let result: { error?: string; text?: unknown; sourceSha256?: string };
        try {
          response = await fetch(
            `/api/aozora?url=${encodeURIComponent(work.xhtmlUrl)}${ENABLE_RUBY ? "&ruby=1" : ""}`,
            { cache: "no-store", signal: requestController.signal },
          );
          result = await response.json();
        } catch (fetchError) {
          if (requestController.signal.aborted) {
            throw new Error(controller.signal.aborted
              ? "本文取得が中断されました。"
              : "本文取得がタイムアウトしました（30秒）。再試行してください。");
          }
          throw fetchError;
        } finally {
          window.clearTimeout(timeoutId);
          controller.signal.removeEventListener("abort", abortRequest);
        }
        if (!response.ok) {
          throw new Error(result.error ?? "本文の取得に失敗しました。");
        }
        if (typeof result.text !== "string" || !result.text.trim()) {
          throw new Error("取得した本文が空でした。");
        }
        results.push({
          id: work.id,
          title: work.title,
          author: work.author,
          text: result.text,
          sourceSha256: result.sourceSha256,
        });
      } catch (workError) {
        if (controller.signal.aborted) return;
        results.push({
          id: work.id,
          title: work.title,
          author: work.author,
          text: "",
          error: workError instanceof Error
            ? workError.message
            : "本文の取得に失敗しました。",
        });
      }
      if (sequence !== loadSequenceRef.current) return;
      setWorks([...results]);
      setProgress({ completed: results.length, total: book.works.length });
    }
    if (sequence === loadSequenceRef.current) {
      setLoading(false);
      loadControllerRef.current = null;
    }
  };

  /* =======================================================
     青空文庫本文取得
  ======================================================= */

  useEffect(() => {
    let active = true;
    const initializeFinalPage = async () => {
      let book: BookData;
      try {
        book = loadBookData();
      } catch {
        if (active) {
          setError("保存された本の内容を安全に読み取れません。下書きは書き換えていません。");
          setLoading(false);
        }
        return;
      }
      setData(book);

      const allowRendererSnapshot = process.env.NODE_ENV === "development" || isIsolatedPdfRenderer();
      let previewSessionSnapshot = previewSessionSnapshotRef.current;
      if (allowRendererSnapshot && previewSessionSnapshot === null) {
        previewSessionSnapshot = {
          typographyRequest: sessionStorage.getItem(FINAL_TYPOGRAPHY_SESSION_KEY),
          preloadedWorksJson: sessionStorage.getItem(FINAL_PRELOADED_WORKS_SESSION_KEY),
        };
        previewSessionSnapshotRef.current = previewSessionSnapshot;
        sessionStorage.removeItem(FINAL_TYPOGRAPHY_SESSION_KEY);
        sessionStorage.removeItem(FINAL_PRELOADED_WORKS_SESSION_KEY);
      }
      let preloadedWorks: FinalPreviewWorkText[] | null = null;
      const typographyRequest = allowRendererSnapshot
        ? previewSessionSnapshot?.typographyRequest ?? null
        : null;
      const preloadedWorksJson = allowRendererSnapshot
        ? previewSessionSnapshot?.preloadedWorksJson ?? null
        : null;

      if (preloadedWorksJson !== null) {
        try {
          const parsed = parseFinalPreviewWorkTexts(JSON.parse(preloadedWorksJson) as unknown, book);
          if (!parsed) throw new Error("invalid_preview_snapshot");
          preloadedWorks = parsed;
        } catch {
          if (active) {
            setError("検証用の本文スナップショットが選択作品と一致しません。PDFを作成できません。");
            setLoading(false);
          }
          return;
        }
      }

      const loadPinnedHeadingFont =
        process.env.NODE_ENV === "development" || isIsolatedPdfRenderer();
      if (loadPinnedHeadingFont || typographyRequest === "noto-serif-jp") {
        try {
          await ensureNotoSerifJpLoaded();
          if (!active) return;
          if (typographyRequest === "noto-serif-jp") {
            setBodyTypography("noto-serif-jp");
          }
        } catch {
          if (active) {
            setError(NOTO_SERIF_JP_UNAVAILABLE_MESSAGE);
            setLoading(false);
          }
          return;
        }
      }

      if (!active) return;
      if (book.works.length === 0) {
        setError("本に作品がありません。作品を選んでからPDFを作成してください。");
        setLoading(false);
      } else if (preloadedWorks) {
        setWorks(preloadedWorks);
        setProgress({ completed: preloadedWorks.length, total: book.works.length });
        setLoading(false);
      } else {
        void loadWorks(book);
      }
    };
    void initializeFinalPage();
    return () => {
      active = false;
      loadControllerRef.current?.abort();
      loadSequenceRef.current += 1;
    };
  }, []);

  useEffect(() => {
    if (loading || !data || works.length === 0 || works.some((work) => work.error)) return;
    let active = true;
    void (async () => {
      try {
        const words = collectLatinWords(works, data);
        const advances = await measureLatinWordsInRenderedFont(words, bodyTypography);
        if (active) {
          setSourcePages(paginateSources(data, bodyTypography));
          setLatinWordAdvances(advances);
        }
    } catch (error) {
      if (active) {
        const diagnosticCode = error instanceof Error ? error.message : "latin_measure_unknown";
        setError(`欧文の描画幅を確認できません。文字間隔を推測せず、印刷用データの作成を停止しました。 (${diagnosticCode})`);
      }
      }
    })();
    return () => {
      active = false;
    };
  }, [loading, data, works, bodyTypography]);

  useEffect(() => {
    if (loading || !data || !latinWordAdvances || works.length === 0) return;
    let active = true;
    const frame = window.requestAnimationFrame(() => {
      if (active) setLatinSpacingValidation(inspectRenderedLatinWordSpacing());
    });
    return () => {
      active = false;
      window.cancelAnimationFrame(frame);
    };
  }, [loading, data, works, bodyTypography, latinWordAdvances]);

  const retryFailedWorks = async () => {
    if (!data || loading) return;
    await loadWorks(data);
  };

  const measureLatinWord: LatinWordMeasurer = (word) => latinWordAdvances?.[word];
  const compositionIssues = works.flatMap((work) => {
    if (work.error || !work.text.trim()) return [];
    const pages = splitAozoraTextIntoPages(work.text, 1, BODY_RUBY_ENABLED, measureLatinWord);
    const unresolvedNotes = [...work.text.matchAll(/(?:※(?:《[^》\r\n]+》)?)?［＃([^］\r\n]*)］/gu)]
      .map((match) => ({ full: match[0], note: match[1] ?? "" }))
      .filter(({ full, note }) => full.startsWith("※") && decodeAozoraGaijiDescription(note) === null);
    const found: Array<{ workTitle: string; page: number; column: number; reason: string }> = [];
    const joined = pages.flatMap(page => page.columns.flat()).map(unit => unit.text).join("");
    let position = 0;
    pages.forEach((page, pageIndex) => page.columns.forEach((column, columnIndex) => {
      for (const unit of column) {
        const start = position;
        position += unit.text.length;
        if (unit.text.includes(UNRESOLVED_AOZORA_GAIJI_MARKER) || joined.startsWith(UNRESOLVED_AOZORA_GAIJI_MARKER, start)) {
          const annotation = unresolvedNotes.shift()?.full;
          found.push({
            workTitle: work.title,
            page: pageIndex + 1,
            column: columnIndex + 1,
            reason: annotation
              ? `未解決の外字注記 ${annotation}。図書カードで原字を確認し、別版の選択または外字対応を依頼してください`
              : unit.text.length > UNRESOLVED_AOZORA_GAIJI_MARKER.length
                ? `未解決の外字 ${unit.text.slice(UNRESOLVED_AOZORA_GAIJI_MARKER.length)}`
                : `本文中に ${UNRESOLVED_AOZORA_GAIJI_MARKER} が残っています`,
          });
        } else if (unit.overflow) {
          const measuredAdvanceEm = unitAdvanceEm(unit);
          found.push({
            workTitle: work.title,
            page: pageIndex + 1,
            column: columnIndex + 1,
            reason: `本文列幅を超える欧文「${Array.from(unit.text).slice(0, 60).join("")}${Array.from(unit.text).length > 60 ? "…" : ""}」（実測 ${measuredAdvanceEm.toFixed(2)}em／上限 ${CHARS_PER_COLUMN}em）`,
          });
        }
      }
    }));
    return found;
  });
  const hasTextCompositionIssue = compositionIssues.length > 0;
  const hasLatinSpacingIssue = latinSpacingValidation !== null && !latinSpacingValidation.passed;
  const latinSpacingReady = latinSpacingValidation?.passed === true;
  const canPrint = Boolean(data && !loading && !error && !hasTextCompositionIssue && latinSpacingReady && works.length > 0 &&
    works.every((work) => !work.error && work.text.trim().length > 0));

  const openSpreadCover = () => {
    if (!canPrint || !data) return;
    sessionStorage.setItem(COVER_PAGE_COUNT_SESSION_KEY, JSON.stringify({
      bodyPdfPageCount: bodyPages.length - 2,
      worksKey: bookLayoutKey(data),
    }));
    router.push("/cover");
  };

  function previewRecord() {
    if (!data) throw Error();
    return JSON.stringify({
      bodyPdfPageCount: submissionPageCount,
      sourceHashes: works.map(work => work.sourceSha256),
      coverKey: JSON.stringify([data.coverStyle, data.coverColor]),
      worksKey: bookLayoutKey(data),
    });
  }
  const [coverIssue,setCoverIssue]=useState("");
  const openOrder = () => {
    if (!canPrint || !data || !submissionPageCountValid) return;
    try {
      checkCoverLettering(data,submissionPageCount);
    } catch (error) {
      setCoverIssue(error instanceof Error ? error.message : "表紙の文字を確認できません。");
      return;
    }
    sessionStorage.setItem(COVER_PAGE_COUNT_SESSION_KEY,previewRecord());
    if (process.env.NODE_ENV === "development") {
      try {
        sessionStorage.setItem(FINAL_PRELOADED_WORKS_SESSION_KEY, JSON.stringify(
          works.map(({ id, title, author, text }) => ({ id, title, author, text })),
        ));
      } catch {
        // The local renderer can fall back to its existing Aozora retrieval path if browser storage is unavailable.
      }
    }
    router.push("/order");
  };

  /* =======================================================
     ローディング
  ======================================================= */

  if (loading) {
    return (
      <main
        style={{
          minHeight: "100vh",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          background: "#eee",
          fontFamily:
            "sans-serif",
        }}
      >
        <div>
          本文を取得して組版しています……
          <p aria-live="polite">{progress.completed} / {progress.total} 作品</p>
        </div>
      </main>
    );
  }

  /* =======================================================
     エラー
  ======================================================= */

  if (error) {
    return (
      <main
        style={{
          padding: "40px",
          fontFamily:
            "sans-serif",
        }}
      >
        <h1>エラー</h1>

        <p role="alert">{error}</p>
      </main>
    );
  }

  if (!data) {
    return null;
  }

  if (!latinWordAdvances) {
    return (
      <main style={{ minHeight: "100vh", display: "flex", alignItems: "center", justifyContent: "center", background: "#eee", fontFamily: "sans-serif" }}>
        <div>ページを整えています…</div>
      </main>
    );
  }

  const layoutVersion = data.productionLayoutVersion ?? CURRENT_BODY_LAYOUT_VERSION;
  let workPageCounts = works.map((work) => splitAozoraTextIntoPages(work.text, 1, BODY_RUBY_ENABLED, measureLatinWord).length);
  let finishedLayout = calculateFinishedBookLayout(works, workPageCounts, layoutVersion, data.editorNotes, measureLatinWord, sourcePages.length);
  let workPageData: Array<{ work: WorkText; pages: ReturnType<typeof splitAozoraTextIntoPages> }> = [];
  let layoutConverged = false;

  // Page parity annotations can add a blank leaf, which in turn changes the
  // following work's starting page and TOC pagination. Resolve that small
  // dependency loop before rendering so estimate, TOC, preview, and PDF agree.
  for (let iteration = 0; iteration < works.length + 12; iteration += 1) {
    if (!finishedLayout) break;
    const nextData = works.map((work, workIndex) => {
      const titlePageNumber = finishedLayout!.tocLayout.pageNumbers[workIndex] ?? 1;
      return {
        work,
        pages: splitAozoraTextIntoPages(work.text, titlePageNumber + 1, BODY_RUBY_ENABLED, measureLatinWord),
      };
    });
    const nextCounts = nextData.map((item) => item.pages.length);
    if (nextCounts.every((count, index) => count === workPageCounts[index])) {
      workPageData = nextData;
      layoutConverged = true;
      break;
    }
    workPageCounts = nextCounts;
    finishedLayout = calculateFinishedBookLayout(works, workPageCounts, layoutVersion, data.editorNotes, measureLatinWord, sourcePages.length);
  }

  if (!finishedLayout || !layoutConverged) {
    throw new Error("Finished book page layout could not be calculated.");
  }
  const tocLayout = finishedLayout.tocLayout;
  const tocPageCount = tocLayout.pages.length;
  const tocPageNumbers = tocLayout.pageNumbers;
  const currentPageNumber = finishedLayout.firstSourcePageNumber;

  /* =======================================================
     ページ生成
  ======================================================= */

  const bodyPages: ReactNode[] = [];

  /* 1. 表紙 */
  bodyPages.push(
    <CoverPage key="cover" data={data} pageCount={finishedLayout.totalPageCount} />,
  );

  /* 2. 本全体のタイトルページ */
  bodyPages.push(
    <TitlePage
      key="book-title"
      title={data.title}
      author={data.editor}
      pageNumber={1}
      bodyTypography={bodyTypography}
    />,
  );

  /*
   * 3. 目次
   */

  for (let tocPageIndex = 0; tocPageIndex < tocPageCount; tocPageIndex += 1) {
    bodyPages.push(
      <TableOfContents
        key={`toc-${tocPageIndex}`}
        works={works}
        entries={tocLayout.pages[tocPageIndex]}
        editorNotes={data.editorNotes}
        bodyTypography={bodyTypography}
      />,
    );
  }

  if (data.editorNotes?.introduction) {
    finishedLayout.introductionPages.forEach((columns, pageIndex) => {
      bodyPages.push(
        <BodyPage
          key={`editor-introduction-${pageIndex}`}
          columns={columns}
          pageNumber={finishedLayout.introductionPageNumber! + pageIndex}
          heading={pageIndex === 0 ? "はじめに" : undefined}
          bodyTypography={bodyTypography}
        />,
      );
    });
  }

  /*
   * 4. 各作品
   */

  for (
    let workIndex = 0;
    workIndex <
    workPageData.length;
    workIndex += 1
  ) {
    const item =
      workPageData[
        workIndex
      ];

    /*
     * 作品タイトル
     */

    bodyPages.push(
      <TitlePage
        key={`${item.work.id}-title`}
        title={
          item.work.title
        }
        author={
          formatAozoraAuthorDisplayName(item.work.author)
        }
        pageNumber={
          tocPageNumbers[
            workIndex
          ]
        }
        bodyTypography={bodyTypography}
      />,
    );

    /*
     * 本文
     */

    for (
      let pageIndex = 0;
      pageIndex <
      item.pages.length;
      pageIndex += 1
    ) {
      bodyPages.push(
        <BodyPage
          key={`${item.work.id}-body-${pageIndex}`}
          columns={item.pages[pageIndex].columns}
          alignment={item.pages[pageIndex].alignment}
          pageNumber={
            tocPageNumbers[
              workIndex
            ] +
            1 +
            pageIndex
          }
          bodyTypography={bodyTypography}
        />,
      );
    }
  }

  if (data.editorNotes?.closing) {
    const heading = data.editorNotes.closing.kind === "ending" ? "おわりに" : "あとがき";
    finishedLayout.closingPages.forEach((columns, pageIndex) => {
      bodyPages.push(
        <BodyPage
          key={`editor-closing-${pageIndex}`}
          columns={columns}
          pageNumber={finishedLayout.closingPageNumber! + pageIndex}
          heading={pageIndex === 0 ? heading : undefined}
          bodyTypography={bodyTypography}
        />,
      );
    });
  }

  /*
   * 5. 収録作品と出典。CSVに実在する書誌情報だけを掲載し、
   * 長い短編集では読める文字サイズのまま複数ページへ分ける。
   */

  sourcePages.forEach((sourceWorks, index) => {
    bodyPages.push(
      <SourcePage
        key={`sources-${index}`}
        works={sourceWorks}
        pageNumber={currentPageNumber + index}
        pageIndex={index}
        pageCount={sourcePages.length}
        bodyTypography={bodyTypography}
      />,
    );
  });

  /* 6. 奥付 */

  const colophonPageNumber = finishedLayout.colophonPageNumber;

  bodyPages.push(
    <ColophonPage
      key="colophon"
      pageNumber={
        colophonPageNumber
      }
      bodyTypography={bodyTypography}
    />,
  );

  /* Add trailing blanks according to this order's versioned perfect-binding policy. */

  const paddingPageCount = finishedLayout.paddingPageCount;

  for (let blankIndex = 0; blankIndex < paddingPageCount; blankIndex += 1) {
    bodyPages.push(
      <VerticalPage
        key={`perfect-binding-blank-${blankIndex}`}
      />,
    );
  }

  /*
   * 7. 裏表紙
   */

  bodyPages.push(
    <div
      key="back-cover"
      className="print-page"
      style={{
        width: PAGE_WIDTH,
        height: PAGE_HEIGHT,
        background: "#f8f3df",
      }}
    />,
  );

  const submissionPageCount = bodyPages.length - 2;
  if (submissionPageCount !== finishedLayout.totalPageCount) {
    throw new Error("Rendered page count does not match the calculated finished-book layout.");
  }
  const submissionPageCountValid = isSubmissionPageCount(submissionPageCount, layoutVersion);
  const createLocalProofPdf = async () => {
    if (!data || !canPrint || !submissionPageCountValid || localProofPdfRequestRef.current) return;
    localProofPdfRequestRef.current = true;
    setLocalProofPdfState("rendering");
    setLocalProofPdfFailureCode(null);
    try {
      const response = await fetch("/api/dev/final-preview-pdf", {
        method: "POST",
        mode: "same-origin",
        credentials: "omit",
        cache: "no-store",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          book: data,
          bodyPdfPageCount: submissionPageCount,
          bodyTypography,
          works: works.map(({ id, title, author, text }) => ({ id, title, author, text })),
        }),
      });
      if (!response.ok) {
        let diagnosticCode = "PDF_RENDER_UNKNOWN_FAILURE";
        try {
          const body: unknown = await response.json();
          if (body && typeof body === "object" && "diagnosticCode" in body &&
            typeof body.diagnosticCode === "string" && /^[A-Z0-9_]{1,64}$/u.test(body.diagnosticCode)) {
            diagnosticCode = body.diagnosticCode;
          }
        } catch {
          // The local endpoint may return a framework error page. Never surface its contents.
        }
        setLocalProofPdfFailureCode(`HTTP ${response.status} · ${diagnosticCode}`);
        throw new Error("proof_pdf_http_failure");
      }
      if (Number(response.headers.get("X-Body-Pdf-Page-Count")) !== submissionPageCount) {
        setLocalProofPdfFailureCode("PDF_PAGE_COUNT_MISMATCH");
        throw new Error("proof_pdf_page_count_mismatch");
      }
      const pdf = await response.blob();
      if (pdf.type !== "application/pdf") {
        setLocalProofPdfFailureCode("PDF_CONTENT_TYPE_MISMATCH");
        throw new Error("proof_pdf_content_type_failed");
      }

      const objectUrl = URL.createObjectURL(pdf);
      const link = document.createElement("a");
      const timestamp = new Date().toISOString().replace(/[:.]/gu, "-");
      link.href = objectUrl;
      link.download = `amuhon-final-proof-${timestamp}.pdf`;
      document.body.append(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(objectUrl), 30_000);
      setLocalProofPdfState("saved");
    } catch {
      setLocalProofPdfFailureCode((current) => current ?? "CLIENT_GENERATION_FAILURE");
      setLocalProofPdfState("failed");
    } finally {
      localProofPdfRequestRef.current = false;
    }
  };
  const coverSummaryPalette = {
    red: { background: "#9e2f2f", foreground: "#fff8eb", label: "赤" },
    blue: { background: "#315f8f", foreground: "#f7f4e9", label: "青" },
    green: { background: "#47704e", foreground: "#f7f4e9", label: "緑" },
  }[data.coverColor];

  /* =======================================================
     表示
  ======================================================= */

  return (
    <div className={styles.shell}>
      <header className={`print-controls ${styles.header}`}><Link href="/">編む本</Link></header>
      <main
        className={`print-root ${styles.root}`}
        data-order-panel={canPrint ? "ready" : undefined}
        data-final-layout-ready={canPrint && latinSpacingReady ? "true" : "false"}
        data-latin-measurement-ready="true"
        data-latin-spacing-validated={latinSpacingReady ? "true" : "false"}
        data-latin-spacing-pair-count={latinSpacingValidation?.pairCount ?? "pending"}
        data-latin-spacing-expected-gap-px={latinSpacingValidation?.expectedGapPx ?? "pending"}
        data-latin-spacing-min-gap-px={latinSpacingValidation?.minMeasuredGapPx ?? "pending"}
        data-latin-spacing-max-gap-px={latinSpacingValidation?.maxMeasuredGapPx ?? "pending"}
        data-latin-spacing-max-gap-error-px={latinSpacingValidation?.maxGapErrorPx ?? "pending"}
        data-latin-spacing-max-run-width-error-px={latinSpacingValidation?.maxRunWidthErrorPx ?? "pending"}
        data-print-blocked={hasTextCompositionIssue ? "true" : undefined}
        data-submission-page-count={submissionPageCount}
        style={{
          minHeight: "100vh",
          padding: "24px",
          boxSizing:
            "border-box",
          display: "flex",
          flexDirection:
            "column",
          alignItems: "center",
          gap: "16px",
        }}
      >
        <section className={`print-controls ${styles.summary}`} aria-label="本の完成確認と操作">
          <CreationProgress currentStep={3} />
          <h1>あなたの一冊</h1>
          {process.env.NEXT_PUBLIC_AMUHON_PRIVATE_TEST_MODE === "true" && <p className="mt-4 rounded-lg border border-amber-300 bg-amber-50 p-4 text-sm">本人限定・staging／Stripe test modeです。一般公開・本番決済・印刷発注は行いません。</p>}
          {hasTextCompositionIssue && <section className="print-errors mt-4 rounded-lg border border-amber-400 bg-amber-50 p-4 text-sm text-amber-950" role="alert" aria-label="本文の印刷前確認">
            <p>本文に未解決の外字または列幅を超える欧文があるため、注文と印刷を停止しました。作品と該当箇所を確認してください。</p>
            <p><Link href="/create" className="underline">選書に戻る</Link>と、ほかの作品を残して該当作品を外したり、別の版に替えたりできます。</p>
            <ul className="mt-2 list-disc space-y-1 pl-5">
              {compositionIssues.map((issue, index) => <li key={`${issue.workTitle}-${issue.page}-${issue.column}-${index}`}>
                <strong>{issue.workTitle}</strong> · {issue.page}ページ目・{issue.column}列目 · {issue.reason}
              </li>)}
            </ul>
          </section>}
          {hasLatinSpacingIssue && <p className="print-errors mt-4 rounded-lg border border-amber-400 bg-amber-50 p-4 text-sm text-amber-950" role="alert">本文の文字間隔を確認できませんでした。仕上がりを確認できるまで、ご注文を停止しています。</p>}
          {canPrint && (
            <section className={styles.book} aria-label="完成した本の内容">
              <div className={styles.feature}>
                <CoverFrontPreview title={data.title} editor={data.editor} coverStyle={data.coverStyle} coverTitle={data.coverTitle} coverColor={data.coverColor} pageCount={submissionPageCount} className="w-full" />
                <div>
                  <h2>{data.title}</h2>
                  <p className="mt-3">編者　{data.editor}</p>
                  <p className="mt-6 text-sm">表紙　{data.coverStyle === "classic" ? "基本デザイン" : data.coverStyle === "botanical" ? "植物版画" : "自由デザイン"}・{coverSummaryPalette.label}</p>
                  <p className="mt-2 text-sm">仕上がりには目次・出典・奥付を含みます。</p>
                  <div className="mt-4 flex flex-wrap gap-x-5 text-sm">
                    <Link href="/create">作品を選び直す</Link>
                    <button type="button" onClick={openSpreadCover} disabled={!submissionPageCountValid}>表紙を確認・変更</button>
                  </div>
                </div>
              </div>
              <div className="mt-8 border-t border-[#d8c9b3]">
                <h3>収録作品</h3>
                <ol className={styles.contents}>
                  {data.works.map((work, index) => (
                    <li key={work.id}>
                      <span className="text-sm text-stone-500">{String(index+1).padStart(2,"0")}</span>
                      <strong>{work.title}</strong>
                      <small>{formatAozoraAuthorDisplayName(work.author) || "作者情報なし"}</small>
                    </li>
                  ))}
                </ol>
              </div>
              {data.editorNotes ? (
                <section className="mt-4 border-t border-stone-200 pt-3" aria-labelledby="final-editor-notes-heading">
                  <h3 id="final-editor-notes-heading" className="font-semibold">編者のことば（印刷内容）</h3>
                  {data.editorNotes.introduction ? <div className="mt-2"><p className="font-medium">はじめに · {finishedLayout.introductionPages.length}ページ</p><p className="mt-3 mb-6 whitespace-pre-wrap break-words leading-8">{data.editorNotes.introduction}</p></div> : null}
                  {data.editorNotes.closing ? <div className="mt-3"><p className="font-medium">{data.editorNotes.closing.kind === "ending" ? "おわりに" : "あとがき"} · {finishedLayout.closingPages.length}ページ</p><p className="mt-3 mb-6 whitespace-pre-wrap break-words leading-8">{data.editorNotes.closing.text}</p></div> : null}
                </section>
              ) : null}
            </section>
          )}
          {works.some((work) => work.error) && (
            <div role="alert" className="print-errors mt-4 rounded-lg border border-red-200 bg-red-50 p-4 text-red-900">
              <p>作品の本文を読み込めませんでした。全作品を読み込むまで、注文へ進めません。</p>
              <ul>
                {works.filter((work) => work.error).map((work) => (
                  <li key={work.id}><strong>{work.title}</strong>：読み込みに失敗しました。</li>
                ))}
              </ul>
              <button className="mt-3 rounded bg-stone-800 px-4 py-2 text-white disabled:opacity-50" type="button" onClick={retryFailedWorks} disabled={loading}>
                {loading ? "再取得中…" : "作品本文を再取得"}
              </button>
            </div>
          )}
          <p className="mt-4 border-t border-[#d8c9b3] pt-4 text-sm leading-6 text-stone-700">編む本では、青空文庫の収録本文に準拠し、旧字体・歴史的仮名遣い・当時の表現を原則として保持しています。ただし、製本にあたり、組版や外字の表記を調整する場合があります。</p>
          {canPrint && <p className="mt-4 text-center text-sm font-medium">この下で本文をお読みいただけます</p>}
          {canPrint && process.env.NODE_ENV === "development" && process.env.NEXT_PUBLIC_AMUHON_PRIVATE_TEST_MODE === "true" && (
            <section className="mt-4 rounded-lg border border-stone-200 bg-stone-50 p-3" aria-label="開発用の確認PDF">
              <button
                className="min-h-10 rounded border border-stone-400 bg-white px-3 py-2 text-sm font-medium text-stone-800 disabled:cursor-wait disabled:opacity-60"
                type="button"
                onClick={createLocalProofPdf}
                disabled={localProofPdfState === "rendering" || !submissionPageCountValid}
              >
                {localProofPdfState === "rendering" ? "確認用PDFを検証中…" : "ローカル確認PDFを生成（開発専用）"}
              </button>
              <p className="mt-2 text-xs text-stone-600">現在の下書きと同じ本文・組版を使います。注文・決済・通知には接続しません。</p>
              {localProofPdfState === "saved" && <p className="mt-2 text-sm text-emerald-800" role="status">確認用PDFを保存しました。</p>}
              {localProofPdfState === "failed" && <p className="mt-2 text-sm text-red-800" role="alert">確認用PDFの検証に失敗しました。本文や未対応外字は変更していません。診断：{localProofPdfFailureCode ?? "CLIENT_GENERATION_FAILURE"}</p>}
            </section>
          )}
          {canPrint && !submissionPageCountValid && (
            <p role="alert" className="mt-4 text-red-800">
              現在のページ数では製本用データを準備できません。作品を追加・削除してページ数を調整してください。
            </p>
          )}
        </section>

          {canPrint && (
            <aside aria-label="ご注文" className={`print-controls finish-actions ${styles.actions}`}>
              {process.env.NEXT_PUBLIC_AMUHON_PREPRINT === "1" && process.env.NEXT_PUBLIC_AMUHON_PRIVATE_TEST_MODE !== "true" ? (
                submissionPageCountValid && !isIsolatedPdfRenderer()
                  ? <PurchasePanel key={previewRecord()} book={data} pages={submissionPageCount} preview={previewRecord()} />
                  : <p>仕上がりページ数をご確認ください。</p>
              ) : <>
              <div className="mb-4 hidden items-center gap-3 lg:flex">
                <CoverFrontPreview title={data.title} editor={data.editor} coverStyle={data.coverStyle} coverTitle={data.coverTitle} coverColor={data.coverColor} pageCount={submissionPageCount} className="w-16 shrink-0" />
                <div className="min-w-0"><p className="line-clamp-3 break-words font-serif font-bold">{data.title}</p>
                  <p className="mt-2 text-sm">{submissionPageCount}ページ · {data.works.length}作品</p></div>
              </div>
              {coverIssue && <p role="alert" className="text-red-800">{coverIssue}</p>}
              <button className="min-h-14 w-full break-words rounded-xl bg-emerald-900 px-5 py-4 text-lg font-bold text-white shadow-sm disabled:cursor-not-allowed disabled:opacity-50" type="button" onClick={openOrder} disabled={!submissionPageCountValid}>
                お届け先の入力へ
              </button>
              <p className="mt-2 hidden text-xs text-stone-500 lg:block">開発用の旧経路では、配送先の入力後に価格を確認します。</p>
              </>}
            </aside>
          )}
        {bodyPages.map(
          (page, index) => (
            <div
              key={index}
              className={`print-sheet${index === 0 ? " print-sheet--front-cover" : index === bodyPages.length - 1 ? " print-sheet--back-cover" : ""}`}
              style={{
                boxShadow:
                  "0 2px 10px rgba(0,0,0,0.12)",
              }}
            >
              {page}
            </div>
          ),
        )}
      <ShopFooter />
      </main>
    </div>
  );
}
