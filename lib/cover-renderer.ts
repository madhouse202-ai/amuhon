import type { BookData, CoverColor } from "./book.ts";
import {
  BOOK_PRODUCTION,
  addPngResolutionMetadata,
  assertPngPrintProperties,
  calculateCoverLayout,
  calculateSpineTextLayout,
  isSubmissionPageCount,
} from "./production.ts";

function canvasBlob(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => blob ? resolve(blob) : reject(new Error("PNG画像を生成できませんでした。")),
      "image/png",
    );
  });
}

export const BOTANICAL_COVER_ARTWORK_URL = "/covers/botanical-letterpress.png";
const BOTANICAL_IMAGE_WIDTH = 1506;
const BOTANICAL_IMAGE_HEIGHT = 1045;
export const BOTANICAL_SAFE_INSET_MM = 3;
const BOTANICAL_PRINTABLE_PANEL_WIDTH_MM = BOOK_PRODUCTION.trimWidthMm - BOTANICAL_SAFE_INSET_MM * 2;
const BOTANICAL_PRINTABLE_PANEL_HEIGHT_MM = BOTANICAL_PRINTABLE_PANEL_WIDTH_MM * BOTANICAL_IMAGE_HEIGHT / 744;
export const BOTANICAL_PANEL_RESOLUTION_DPI = Math.round(Math.min(
  744 / BOTANICAL_PRINTABLE_PANEL_WIDTH_MM * 25.4,
  BOTANICAL_IMAGE_HEIGHT / BOTANICAL_PRINTABLE_PANEL_HEIGHT_MM * 25.4,
));

const BOTANICAL_FRONT_PANEL = { x: 0, width: 744 };
const BOTANICAL_BACK_PANEL = { x: 762, width: 744 };
const BOTANICAL_PAPER_COLOR = "#f7dfb7";
const BOTANICAL_INK_RGB: Record<CoverColor, readonly [number, number, number]> = {
  red: [192, 41, 17],
  blue: [49, 95, 143],
  green: [71, 112, 78],
};
const BOTANICAL_IMAGE_CACHE = new Map<CoverColor, Promise<ImageBitmap>>();
let botanicalSourceImage: Promise<ImageBitmap> | null = null;

/** Replaces only the supplied red ink, preserving the paper grain and antialiasing. */
export function recolorBotanicalArtworkPixels(pixels: Uint8ClampedArray, color: CoverColor): Uint8ClampedArray {
  if (color === "red") return pixels;
  const [targetRed, targetGreen, targetBlue] = BOTANICAL_INK_RGB[color];
  const [sourceRed, sourceGreen, sourceBlue] = BOTANICAL_INK_RGB.red;
  for (let offset = 0; offset + 3 < pixels.length; offset += 4) {
    const redness = pixels[offset] - pixels[offset + 1];
    if (redness < 42) continue;
    const redCoverage = (253 - pixels[offset]) / (253 - sourceRed);
    const greenCoverage = (220 - pixels[offset + 1]) / (220 - sourceGreen);
    const blueCoverage = (174 - pixels[offset + 2]) / (174 - sourceBlue);
    const coverage = Math.max(0, Math.min(1, redCoverage * 0.15 + greenCoverage * 0.52 + blueCoverage * 0.33));
    if (coverage < 0.02) continue;
    pixels[offset] = Math.round(pixels[offset] + coverage * (targetRed - sourceRed));
    pixels[offset + 1] = Math.round(pixels[offset + 1] + coverage * (targetGreen - sourceGreen));
    pixels[offset + 2] = Math.round(pixels[offset + 2] + coverage * (targetBlue - sourceBlue));
  }
  return pixels;
}

async function loadBotanicalSourceImage(): Promise<ImageBitmap> {
  if (!botanicalSourceImage) {
    botanicalSourceImage = (async () => {
      const response = await fetch(BOTANICAL_COVER_ARTWORK_URL, {
        cache: "force-cache",
        credentials: "same-origin",
      });
      if (!response.ok) throw new Error("botanical_cover_asset_unavailable");
      const bitmap = await createImageBitmap(await response.blob());
      if (bitmap.width !== BOTANICAL_IMAGE_WIDTH || bitmap.height !== BOTANICAL_IMAGE_HEIGHT) {
        bitmap.close();
        throw new Error("botanical_cover_asset_dimensions_changed");
      }
      return bitmap;
    })().catch((error) => {
      botanicalSourceImage = null;
      throw error;
    });
  }
  return botanicalSourceImage;
}

async function loadBotanicalArtwork(color: CoverColor): Promise<ImageBitmap> {
  const cached = BOTANICAL_IMAGE_CACHE.get(color);
  if (cached) return cached;

  const pending = (async () => {
    const source = await loadBotanicalSourceImage();
    if (color === "red") return source;

    const canvas = document.createElement("canvas");
    canvas.width = source.width;
    canvas.height = source.height;
    const context = canvas.getContext("2d", { willReadFrequently: true });
    if (!context) throw new Error("botanical_cover_color_context_unavailable");
    context.drawImage(source, 0, 0);
    const pixels = context.getImageData(0, 0, canvas.width, canvas.height);
    recolorBotanicalArtworkPixels(pixels.data, color);
    context.putImageData(pixels, 0, 0);
    return createImageBitmap(canvas);
  })();
  BOTANICAL_IMAGE_CACHE.set(color, pending);
  try {
    return await pending;
  } catch (error) {
    BOTANICAL_IMAGE_CACHE.delete(color);
    throw error;
  }
}

function drawBotanicalPanel(
  context: CanvasRenderingContext2D,
  image: ImageBitmap,
  sourceX: number,
  sourceWidth: number,
  destinationX: number,
  layout: ReturnType<typeof calculateCoverLayout> & {},
) {
  const trimTop = layout.panels.trimTopMm;
  const trimWidth = BOOK_PRODUCTION.trimWidthMm;
  const trimHeight = layout.panels.trimHeightMm;

  // Keep the entire decorative frame 3mm inside trim so ordinary cutting drift
  // cannot sever the illustration. The cream stock color continues through bleed.
  const safeWidth = trimWidth - BOTANICAL_SAFE_INSET_MM * 2;
  const safeHeight = trimHeight - BOTANICAL_SAFE_INSET_MM * 2;
  const sourceAspect = sourceWidth / BOTANICAL_IMAGE_HEIGHT;
  let drawWidth = safeWidth;
  let drawHeight = drawWidth / sourceAspect;
  if (drawHeight > safeHeight) {
    drawHeight = safeHeight;
    drawWidth = drawHeight * sourceAspect;
  }
  context.drawImage(
    image,
    sourceX,
    0,
    sourceWidth,
    BOTANICAL_IMAGE_HEIGHT,
    destinationX + (trimWidth - drawWidth) / 2,
    trimTop + (trimHeight - drawHeight) / 2,
    drawWidth,
    drawHeight,
  );
}

function fitBotanicalTitle(
  context: CanvasRenderingContext2D,
  title: string,
  editor: string,
  maxTitleWidth: number,
  maxEditorWidth: number,
  safeHeight: number,
  outputDpi: number,
) {
  const fontFamily = '"Yu Mincho", "Hiragino Mincho ProN", "Noto Serif JP", serif';
  for (let fontSizePt = 20; fontSizePt >= 6; fontSizePt -= 0.5) {
    const titleFontPx = fontSizePt * outputDpi / 72;
    const editorFontPx = Math.max(5 * outputDpi / 72, fontSizePt * 0.45 * outputDpi / 72);
    context.font = `bold ${titleFontPx}px ${fontFamily}`;
    const titleLines = wrapCanvasText(context, title, maxTitleWidth);
    context.font = `${editorFontPx}px ${fontFamily}`;
    const editorLines = wrapCanvasText(context, editor, maxEditorWidth);
    const titleLineHeight = titleFontPx * 1.32;
    const editorLineHeight = editorFontPx * 1.3;
    const gap = 4 * outputDpi / 25.4;
    const blockHeight = titleLines.length * titleLineHeight + gap + editorLines.length * editorLineHeight;
    if (blockHeight <= safeHeight) {
      return { titleLines, editorLines, titleFontPx, editorFontPx, titleLineHeight, editorLineHeight, gap, blockHeight, fontFamily };
    }
  }
  throw new Error("表紙のタイトルと編者名が植物枠の内側に収まりません。文字数を短くしてください。");
}

function wrapCanvasText(context: CanvasRenderingContext2D, text: string, maxWidth: number): string[] {
  const lines: string[] = [];
  for (const sourceLine of text.split(/\r?\n/)) {
    let line = "";
    for (const char of Array.from(sourceLine)) {
      const candidate = line + char;
      if (line && context.measureText(candidate).width > maxWidth) {
        lines.push(line);
        line = char;
      } else {
        line = candidate;
      }
    }
    lines.push(line);
  }
  return lines;
}

export function getFrontCoverSourceRect(layout: ReturnType<typeof calculateCoverLayout>, sourceWidth: number, sourceHeight: number) {
  if (!layout || !Number.isInteger(sourceWidth) || !Number.isInteger(sourceHeight) || sourceWidth <= 0 || sourceHeight <= 0) {
    throw new Error("表紙画像の寸法を確認できません。");
  }
  return {
    x: layout.panels.front.xMm / layout.coverWidthMm * sourceWidth,
    y: layout.panels.trimTopMm / layout.coverHeightMm * sourceHeight,
    width: layout.panels.front.widthMm / layout.coverWidthMm * sourceWidth,
    height: layout.panels.trimHeightMm / layout.coverHeightMm * sourceHeight,
  };
}

export async function renderSpreadCoverPng(
  book: Pick<BookData, "title" | "editor" | "coverStyle" | "coverColor">,
  bodyPdfPageCount: number,
  showSpineText = true,
  outputDpi = BOOK_PRODUCTION.dpi,
): Promise<Blob> {
  if (typeof document === "undefined") throw new Error("カバー画像はブラウザーで生成してください。");
  if (!isSubmissionPageCount(bodyPdfPageCount)) {
    throw new Error("本文PDFのページ数が対象範囲外です。");
  }

  const layout = calculateCoverLayout(bodyPdfPageCount);
  if (!layout) throw new Error("本文ページ数からカバー寸法を計算できません。");

  const palette = {
    red: { background: "#9e2f2f", foreground: "#fff8eb" },
    blue: { background: "#315f8f", foreground: "#f7f4e9" },
    green: { background: "#47704e", foreground: "#f7f4e9" },
  }[book.coverColor];
  const title = book.title.trim() || "わたしの本";
  const editor = book.editor.trim() || "編者";
  const heightMm = layout.coverHeightMm;
  const botanicalArtwork = book.coverStyle === "botanical" ? await loadBotanicalArtwork(book.coverColor) : null;
  const coverTextColor = botanicalArtwork ? `rgb(${BOTANICAL_INK_RGB[book.coverColor].join(",")})` : palette.foreground;
  const spineTextLayout = showSpineText
    ? calculateSpineTextLayout(bodyPdfPageCount, title, editor)
    : null;
  const canvas = document.createElement("canvas");
  const outputWidth = Math.round(layout.coverWidthMm / 25.4 * outputDpi);
  const outputHeight = Math.round(layout.coverHeightMm / 25.4 * outputDpi);
  canvas.width = outputWidth;
  canvas.height = outputHeight;
  if (canvas.width !== outputWidth || canvas.height !== outputHeight) {
    throw new Error("ブラウザーが必要なPNG寸法を確保できませんでした。");
  }

  const context = canvas.getContext("2d");
  if (!context) throw new Error("画像描画を開始できませんでした。");

  // Right binding: front cover on the left, spine in the center, back cover on the right.
  // The selected background is one continuous fill across all three panels and bleed.
  const scaleX = canvas.width / layout.coverWidthMm;
  const scaleY = canvas.height / heightMm;
  context.scale(scaleX, scaleY);
  context.fillStyle = botanicalArtwork ? BOTANICAL_PAPER_COLOR : palette.background;
  context.fillRect(0, 0, layout.coverWidthMm, heightMm);

  if (botanicalArtwork) {
    context.imageSmoothingEnabled = true;
    context.imageSmoothingQuality = "high";
    drawBotanicalPanel(context, botanicalArtwork, BOTANICAL_FRONT_PANEL.x, BOTANICAL_FRONT_PANEL.width,
      layout.panels.front.xMm, layout);
    drawBotanicalPanel(context, botanicalArtwork, BOTANICAL_BACK_PANEL.x, BOTANICAL_BACK_PANEL.width,
      layout.panels.back.xMm, layout);
  }

  const frontX = layout.panels.front.xMm;
  const frontCenterX = frontX + layout.panels.front.widthMm / 2;
  const frontCenterY = heightMm / 2;
  const pxPerMmX = canvas.width / layout.coverWidthMm;
  const pxPerMmY = canvas.height / heightMm;
  const titleFontPx = 20 * outputDpi / 72;
  const authorFontPx = 9 * outputDpi / 72;
  const maxTextWidthPx = (BOOK_PRODUCTION.trimWidthMm - 24) * pxPerMmX;

  context.save();
  context.setTransform(1, 0, 0, 1, 0, 0);
  context.fillStyle = coverTextColor;
  context.textAlign = "center";
  context.textBaseline = "alphabetic";
  const centerYPx = frontCenterY * pxPerMmY;
  const frontCenterXPx = frontCenterX * pxPerMmX;
  if (botanicalArtwork) {
    const text = fitBotanicalTitle(
      context,
      title,
      editor,
      (BOOK_PRODUCTION.trimWidthMm - 34) * pxPerMmX,
      (BOOK_PRODUCTION.trimWidthMm - 40) * pxPerMmX,
      68 * pxPerMmY,
      outputDpi,
    );
    const titleTopPx = centerYPx - text.blockHeight / 2;
    context.font = `bold ${text.titleFontPx}px ${text.fontFamily}`;
    text.titleLines.forEach((line, index) => {
      context.fillText(line, frontCenterXPx, titleTopPx + text.titleFontPx * 0.9 + index * text.titleLineHeight);
    });
    context.globalAlpha = 0.95;
    context.font = `${text.editorFontPx}px ${text.fontFamily}`;
    text.editorLines.forEach((line, index) => {
      context.fillText(line, frontCenterXPx,
        titleTopPx + text.titleLines.length * text.titleLineHeight + text.gap + text.editorFontPx + index * text.editorLineHeight);
    });
  } else {
    context.font = `bold ${titleFontPx}px "Yu Mincho", "Hiragino Mincho ProN", "Noto Serif JP", serif`;
    const titleLines = wrapCanvasText(context, title, maxTextWidthPx);
    const titleLineHeight = titleFontPx * 1.5;
    const titleBlockHeight = titleLines.length * titleLineHeight;
    const authorGapPx = 12 * pxPerMmY;
    const authorHeight = authorFontPx * 1.4;
    const titleTopPx = centerYPx - (titleBlockHeight + authorGapPx + authorHeight) / 2;
    const baselineOffset = titleFontPx * 0.86;
    titleLines.forEach((line, index) => {
      context.fillText(line, frontCenterXPx, titleTopPx + baselineOffset + index * titleLineHeight);
    });
    context.globalAlpha = 0.85;
    context.font = `${authorFontPx}px "Yu Mincho", "Hiragino Mincho ProN", "Noto Serif JP", serif`;
    context.fillText(editor, frontCenterXPx, titleTopPx + titleBlockHeight + authorGapPx + authorFontPx);
  }
  context.restore();

  if (spineTextLayout) {
    context.save();
    context.setTransform(1, 0, 0, 1, 0, 0);
    context.fillStyle = coverTextColor;
    context.globalAlpha = 0.92;
    context.textAlign = "center";
    context.textBaseline = "middle";
    context.font = `${spineTextLayout.fontSizeMm * pxPerMmX}px "Yu Mincho", "Hiragino Mincho ProN", "Noto Serif JP", serif`;
    const spineCenterXPx = (layout.panels.spine.xMm + layout.panels.spine.widthMm / 2) * pxPerMmX;
    Array.from(spineTextLayout.text).forEach((character, index) => {
      context.fillText(character, spineCenterXPx, (spineTextLayout.startYmm + index * spineTextLayout.lineHeightMm) * pxPerMmY);
    });
    context.restore();
  }

  if (book.coverStyle === "classic") {
    context.save();
    // These coordinates and the line width are already in output pixels.
    // The cover fill is still scaled from millimeters, so reset the transform
    // before drawing to keep the frame inside the front-cover trim area.
    context.setTransform(1, 0, 0, 1, 0, 0);
    context.strokeStyle = palette.foreground;
    context.lineWidth = 0.25 * pxPerMmX;
    context.strokeRect(
      BOOK_PRODUCTION.bleedMm * pxPerMmX + 6 * pxPerMmX,
      BOOK_PRODUCTION.bleedMm * pxPerMmY + 6 * pxPerMmY,
      (BOOK_PRODUCTION.trimWidthMm - 12) * pxPerMmX,
      (layout.panels.trimHeightMm - 12) * pxPerMmY,
    );
    context.restore();
  }

  const rawBlob = await canvasBlob(canvas);
  const pngBytes = new Uint8Array(await rawBlob.arrayBuffer());
  if (outputDpi !== BOOK_PRODUCTION.dpi) return rawBlob;

  const printBytes = addPngResolutionMetadata(pngBytes, BOOK_PRODUCTION.dpi);
  assertPngPrintProperties(printBytes, layout.pixelWidth, layout.pixelHeight, BOOK_PRODUCTION.dpi);
  const printBuffer = new ArrayBuffer(printBytes.byteLength);
  new Uint8Array(printBuffer).set(printBytes);
  return new Blob([printBuffer], { type: "image/png" });
}

/** Render a screen-sized spread directly; never create or downsample a print-ready PNG. */
export function createSpreadCoverPreviewBlob(
  book: Pick<BookData, "title" | "editor" | "coverStyle" | "coverColor">,
  bodyPdfPageCount: number,
): Promise<Blob> {
  return renderSpreadCoverPng(book, bodyPdfPageCount, true, 96);
}

/**
 * Make a screen preview by drawing at screen resolution with the same layout
 * and artwork logic as the print spread. No print-sized image is created.
 */
export async function createFrontCoverPreviewBlob(
  book: Pick<BookData, "title" | "editor" | "coverStyle" | "coverColor">,
  bodyPdfPageCount: number,
): Promise<Blob> {
  const layout = calculateCoverLayout(bodyPdfPageCount);
  if (!layout) throw new Error("本文ページ数から表紙を確認できません。");
  const spreadBlob = await createSpreadCoverPreviewBlob(book, bodyPdfPageCount);
  const bitmap = await createImageBitmap(spreadBlob);
  try {
    const canvas = document.createElement("canvas");
    canvas.width = 420;
    canvas.height = 592;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("表紙プレビューを表示できません。");
    const source = getFrontCoverSourceRect(layout, bitmap.width, bitmap.height);
    context.drawImage(bitmap, source.x, source.y, source.width, source.height, 0, 0, canvas.width, canvas.height);
    return await canvasBlob(canvas);
  } finally {
    bitmap.close();
  }
}
