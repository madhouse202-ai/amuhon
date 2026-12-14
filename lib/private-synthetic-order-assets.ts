import { PDFDocument, StandardFonts, rgb } from "pdf-lib";
import sharp from "sharp";

import type { PrivateSyntheticOrderInput } from "./private-synthetic-order-flow-contract.ts";
import { PRIVATE_SYNTHETIC_WORKS } from "./private-synthetic-order-fixtures.ts";
import { validateBodyPdf, validateCoverPng } from "./order-assets.ts";
import { calculateCoverLayout } from "./production.ts";

function safeXml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&apos;" })[character] ?? character);
}

export async function buildPrivateSyntheticOrderAssets(input: PrivateSyntheticOrderInput): Promise<{ bodyPdf: Buffer; coverPng: Buffer; coverWidth: number; coverHeight: number }> {
  const selected = input.workIds.map((id) => PRIVATE_SYNTHETIC_WORKS.find((work) => work.id === id));
  if (selected.some((work) => !work)) throw new Error("private_synthetic_fixture_invalid");
  const pageSize: [number, number] = [298.58, 419.53];
  const pdf = await PDFDocument.create();
  pdf.setTitle(input.title);
  pdf.setAuthor("Amuhon synthetic test fixture");
  pdf.setSubject("Synthetic-only Stripe test; no real works or fulfillment");
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  for (let pageIndex = 0; pageIndex < input.pageCount; pageIndex += 1) {
    const page = pdf.addPage(pageSize);
    const work = selected[pageIndex % selected.length]!;
    page.drawText("SYNTHETIC TEST COPY - NOT FOR PRINT", { x: 24, y: pageSize[1] - 28, size: 8, font: bold, color: rgb(0.65, 0.18, 0.12) });
    page.drawText(work.title, { x: 24, y: pageSize[1] - 58, size: 13, font: bold, color: rgb(0.12, 0.12, 0.12) });
    page.drawText(work.author, { x: 24, y: pageSize[1] - 74, size: 9, font, color: rgb(0.32, 0.32, 0.32) });
    const text = work.text.replace(/\s+/g, " ");
    const lines = Array.from({ length: 10 }, (_, line) => text.slice((line * 58) % Math.max(1, text.length - 56), (line * 58) % Math.max(1, text.length - 56) + 56));
    lines.forEach((line, index) => page.drawText(line, { x: 24, y: pageSize[1] - 116 - index * 20, size: 9, font, color: rgb(0.16, 0.16, 0.16) }));
    page.drawText(`${pageIndex + 1} / ${input.pageCount}`, { x: pageSize[0] - 58, y: 18, size: 8, font, color: rgb(0.35, 0.35, 0.35) });
  }
  const bodyPdf = Buffer.from(await pdf.save({ useObjectStreams: false }));
  const layout = calculateCoverLayout(input.pageCount);
  if (!layout) throw new Error("private_synthetic_cover_layout_invalid");
  const colors: Record<PrivateSyntheticOrderInput["coverColor"], string> = { red: "#b33f32", blue: "#356d91", green: "#527b45" };
  const spineX = Math.round(layout.panels.spine.xMm / layout.coverWidthMm * layout.pixelWidth);
  const spineW = Math.max(1, Math.round(layout.panels.spine.widthMm / layout.coverWidthMm * layout.pixelWidth));
  const frontCenterX = Math.round((layout.panels.front.xMm + layout.panels.front.widthMm / 2) / layout.coverWidthMm * layout.pixelWidth);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${layout.pixelWidth}" height="${layout.pixelHeight}" viewBox="0 0 ${layout.pixelWidth} ${layout.pixelHeight}"><rect width="100%" height="100%" fill="#f3e9d3"/><rect x="0" y="0" width="${layout.pixelWidth}" height="${layout.pixelHeight}" fill="${colors[input.coverColor]}" opacity="0.12"/><rect x="${spineX}" y="0" width="${spineW}" height="${layout.pixelHeight}" fill="${colors[input.coverColor]}"/><rect x="12" y="12" width="${layout.pixelWidth - 24}" height="${layout.pixelHeight - 24}" fill="none" stroke="${colors[input.coverColor]}" stroke-width="5"/><text x="${frontCenterX}" y="${Math.round(layout.pixelHeight * 0.42)}" text-anchor="middle" font-family="Arial,sans-serif" font-size="42" fill="#25221d">${safeXml(input.title)}</text><text x="${frontCenterX}" y="${Math.round(layout.pixelHeight * 0.49)}" text-anchor="middle" font-family="Arial,sans-serif" font-size="24" fill="#25221d">${safeXml(input.editor)}</text><text x="${frontCenterX}" y="${Math.round(layout.pixelHeight * 0.58)}" text-anchor="middle" font-family="Arial,sans-serif" font-size="18" fill="${colors[input.coverColor]}">SYNTHETIC TEST COPY</text><text x="${Math.round(layout.pixelWidth * 0.25)}" y="${Math.round(layout.pixelHeight * 0.58)}" text-anchor="middle" font-family="Arial,sans-serif" font-size="18" fill="#25221d">NO REAL WORKS</text></svg>`;
  const coverPng = await sharp(Buffer.from(svg)).png().withMetadata({ density: 350 }).toBuffer();
  const [pdfCheck, coverCheck] = await Promise.all([validateBodyPdf(bodyPdf), validateCoverPng(coverPng, input.pageCount)]);
  if (pdfCheck.pageCount !== input.pageCount || coverCheck.width !== layout.pixelWidth || coverCheck.height !== layout.pixelHeight) {
    throw new Error("private_synthetic_assets_validation_failed");
  }
  return { bodyPdf, coverPng, coverWidth: coverCheck.width, coverHeight: coverCheck.height };
}
