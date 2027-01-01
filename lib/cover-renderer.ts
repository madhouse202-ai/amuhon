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

const family = '"Yu Mincho", "Hiragino Mincho ProN", "Noto Serif JP", serif';
type CoverBook = Pick<BookData,"title"|"editor"|"coverStyle"|"coverColor"|"coverTitle">;
type Layout = NonNullable<ReturnType<typeof calculateCoverLayout>>;

function inside(ctx: CanvasRenderingContext2D, line:string, x:number, y:number,
  left:number, top:number, right:number, bottom:number) {
  const m=ctx.measureText(line);
  return x-m.actualBoundingBoxLeft>=left && x+m.actualBoundingBoxRight<=right &&
    y-m.actualBoundingBoxAscent>=top && y+m.actualBoundingBoxDescent<=bottom;
}

// The same ink bounds gate the final screen and the worker's actual 350 dpi render.
function drawLettering(ctx:CanvasRenderingContext2D, book:CoverBook, pages:number, layout:Layout,
  dpi:number, showSpineText:boolean, color:string, paint:boolean) {
  // Measure glyphs in print coordinates even on a small preview canvas.
  const scale = dpi / BOOK_PRODUCTION.dpi;
  dpi = BOOK_PRODUCTION.dpi;
  const sx=Math.round(layout.coverWidthMm/25.4*dpi)/layout.coverWidthMm;
  const sy=Math.round(layout.coverHeightMm/25.4*dpi)/layout.coverHeightMm;
  const x=(layout.panels.front.xMm+BOOK_PRODUCTION.trimWidthMm/2)*sx;
  const y=layout.coverHeightMm/2*sy;
  const botanical=book.coverStyle==="botanical";
  const title=book.title.trim()||"わたしの本", editor=book.editor.trim()||"編者";
  const halfHeight=(botanical?28:64)*sy;
  ctx.save();
  ctx.setTransform(scale,0,0,scale,0,0);
  ctx.textAlign="center";
  ctx.textBaseline="alphabetic";
  ctx.fillStyle=color;
  let fits=false;
  for(let pt=20;pt>=9;pt-=0.5){
    const t=pt*dpi/72, e=Math.max(7,pt*0.45)*dpi/72;
    const titleStep=t*(botanical?1.32:1.5), editorStep=e*(botanical?1.3:1.4);
    const gap=botanical?4*dpi/25.4:12*sy;
    const titleFont=`bold ${t}px ${family}`, editorFont=`${e}px ${family}`;
    ctx.font=titleFont;
    const titles=wrapCanvasText(ctx,book.coverTitle ?? title,(botanical?58:81)*sx);
    ctx.font=editorFont;
    const editors=wrapCanvasText(ctx,editor,(botanical?58:81)*sx);
    const height=titles.length*titleStep+gap+editors.length*editorStep;
    if(height>halfHeight*2) continue;
    const top=y-height/2;
    const lines=[
      ...titles.map((line,i)=>({line,font:titleFont,alpha:1,baseline:top+t*(botanical?0.9:0.86)+i*titleStep})),
      ...editors.map((line,i)=>({line,font:editorFont,alpha:botanical?0.95:0.85,baseline:top+titles.length*titleStep+gap+e+i*editorStep})),
    ];
    const halfWidth=(botanical?30:42)*sx;
    if(!lines.every(row=>{
      ctx.font=row.font;
      return inside(ctx,row.line,x,row.baseline,x-halfWidth,y-halfHeight,x+halfWidth,y+halfHeight);
    })) continue;
    if(paint) for(const row of lines){
      ctx.font=row.font;
      ctx.globalAlpha=row.alpha;
      ctx.fillText(row.line,x,row.baseline);
    }
    fits=true;
    break;
  }
  if(!fits) throw Error("表紙の書名・編者名が安全領域に収まりません。改行を減らすか、書名・編者名を短くしてください。");
  const spine=layout.panels.spine;
  const spineTextLayout=showSpineText?calculateSpineTextLayout(pages,title,editor):null;
  // Thin spines have no lettering by design. Never silently drop an overlong title.
  const error="背表紙に書名・編者名が収まりません。表紙設定で書名・編者名を短くしてください。";
  if(showSpineText && !spineTextLayout && calculateSpineTextLayout(pages,"本","")) throw Error(error);
  if (spineTextLayout) {
    ctx.globalAlpha=0.92;
    ctx.textBaseline="middle";
    ctx.font=`${spineTextLayout.fontSizeMm*sx}px ${family}`;
    const center=(spine.xMm+spine.widthMm/2)*sx;
    Array.from(spineTextLayout.text).forEach((char,i)=>{
      const cy=(spineTextLayout.startYmm+i*spineTextLayout.lineHeightMm)*sy;
      if(!inside(ctx,char,center,cy,(spine.xMm+1)*sx,(layout.panels.trimTopMm+5)*sy,
        (spine.xMm+spine.widthMm-1)*sx,(layout.coverHeightMm-layout.panels.trimTopMm-5)*sy)) throw Error(error);
      if(paint) ctx.fillText(char,center,cy);
    });
  }
  ctx.restore();
}

export function checkCoverLettering(book:CoverBook,pages:number){
  const ctx=document.createElement("canvas").getContext("2d");
  const layout=calculateCoverLayout(pages);
  if(!ctx || !layout) throw Error("表紙の文字を確認できません。");
  drawLettering(ctx,book,pages,layout,BOOK_PRODUCTION.dpi,true,"black",false);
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
  book: Pick<BookData, "title" | "editor" | "coverStyle" | "coverColor" | "coverTitle">,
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
  const heightMm = layout.coverHeightMm;
  const botanicalArtwork = book.coverStyle === "botanical" ? await loadBotanicalArtwork(book.coverColor) : null;
  const coverTextColor = botanicalArtwork ? `rgb(${BOTANICAL_INK_RGB[book.coverColor].join(",")})` : palette.foreground;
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

  const pxPerMmX = canvas.width / layout.coverWidthMm;
  const pxPerMmY = canvas.height / heightMm;
  drawLettering(context,book,bodyPdfPageCount,layout,outputDpi,showSpineText,coverTextColor,true);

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
  book: Pick<BookData, "title" | "editor" | "coverStyle" | "coverColor" | "coverTitle">,
  bodyPdfPageCount: number,
): Promise<Blob> {
  return renderSpreadCoverPng(book, bodyPdfPageCount, true, 96);
}

/**
 * Make a screen preview by drawing at screen resolution with the same layout
 * and artwork logic as the print spread. No print-sized image is created.
 */
export async function createFrontCoverPreviewBlob(
  book: Pick<BookData, "title" | "editor" | "coverStyle" | "coverColor" | "coverTitle">,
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
