import jisX0213Data from "./data/jis-x-0213-2004.json" with { type: "json" };

export type AozoraPageBreakKind = "page" | "left-page" | "right-page";

export const UNRESOLVED_AOZORA_GAIJI_MARKER = "〔外字・未対応〕";

export type AozoraFootnote = { marker: string; text: string };

export type AozoraTextToken =
  | { type: "text"; text: string }
  | { type: "page-break"; kind: AozoraPageBreakKind }
  | { type: "align-center" }
  | { type: "column-break" }
  | { type: "indent"; characters: number; persistent: boolean }
  | { type: "indent-end" }
  | { type: "footnotes"; entries: AozoraFootnote[] }
  | { type: "end-of-body" };

const BREAK_ANNOTATIONS = new Map<string, AozoraPageBreakKind>([
  ["改ページ", "page"],
  ["改頁", "page"],
  ["改丁", "left-page"],
  ["改見開き", "right-page"],
]);

type JisX0213Data = {
  standard: "JIS X 0213:2004";
  rows: 94;
  cellsPerRow: 94;
  plane1: Array<string | null>;
  plane2: Array<string | null>;
};

const JIS_X0213_2004 = jisX0213Data as JisX0213Data;

const ACCENT_MARKS = new Map<string, string>([
  ["アキュートアクセント", "\u0301"],
  ["グレーブアクセント", "\u0300"],
  ["グレイヴアクセント", "\u0300"],
  ["サーカムフレックスアクセント", "\u0302"],
  ["チルダ", "\u0303"],
  ["ティルデ", "\u0303"],
  ["ダイエレシス", "\u0308"],
  ["ウムラウト", "\u0308"],
  ["リングアクセント", "\u030A"],
  ["セディーユ", "\u0327"],
  ["マクロン", "\u0304"],
]);

function normalizedAnnotation(value: string): string {
  return value.normalize("NFKC").replace(/[\s\u3000]+/gu, "").trim();
}

const AOZORA_DECOMPOSITION_MARKS = new Map<string, string>([
  ["`", "\u0300"],
  ["'", "\u0301"],
  ["^", "\u0302"],
  ["~", "\u0303"],
  [":", "\u0308"],
  ["&", "\u030A"],
  [",", "\u0327"],
  ["/", "\u0338"],
  ["_", "\u0304"],
]);

const AOZORA_LIGATURES = new Map<string, string>([
  ["ae&", "æ"],
  ["AE&", "Æ"],
  ["oe&", "œ"],
  ["OE&", "Œ"],
  ["s&", "ß"],
]);

const AOZORA_STROKE_LETTERS = new Map<string, string>([
  ["d/", "đ"], ["D/", "Đ"], ["h/", "ħ"], ["H/", "Ħ"],
  ["i/", "ɨ"], ["I/", "Ɨ"], ["l/", "ł"], ["L/", "Ł"],
  ["o/", "ø"], ["O/", "Ø"],
]);

function replaceDecomposedLatinCharacters(value: string): { text: string; changed: boolean } {
  let changed = false;
  let text = value;
  for (const [notation, character] of AOZORA_LIGATURES) {
    const escaped = notation.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
    const next = text.replace(new RegExp(escaped, "gu"), () => {
      changed = true;
      return character;
    });
    text = next;
  }

  text = text.replace(/([A-Za-z])([`'\^~:&,/ _])/gu, (sequence, base: string, mark: string, offset: number, source: string) => {
    if (mark === "'") {
      const previous = source[offset - 1] ?? "";
      const next = source[offset + sequence.length] ?? "";
      const previousWord = source.slice(0, offset + 1).match(/[A-Za-z]+$/u)?.[0]?.toLowerCase() ?? "";
      const followingContraction = /^(?:s|t|re|ve|ll|d|m)\b/iu.test(source.slice(offset + sequence.length));
      // Keep common elisions and contractions intact inside a marked passage.
      if ((base.toLowerCase() === "u" && previous.toLowerCase() === "q") ||
          (new Set(["i", "you", "we", "they", "he", "she", "it", "that", "who", "there", "what", "where", "when", "how", "let"]).has(previousWord) && followingContraction) ||
          (/[aeiouy]/iu.test(next) && /[ldsn]/iu.test(base))) {
        return sequence;
      }
    }

    const exactStroke = AOZORA_STROKE_LETTERS.get(`${base}${mark}`);
    const combiningMark = AOZORA_DECOMPOSITION_MARKS.get(mark);
    const replacement = exactStroke ?? (combiningMark ? `${base}${combiningMark}`.normalize("NFC") : null);
    if (!replacement || replacement === sequence) return sequence;
    changed = true;
    return replacement;
  });
  return { text, changed };
}

/**
 * Decode the official Aozora accent notation only inside its explicit 〔…〕
 * ranges. Ordinary apostrophes and bracketed prose outside those ranges remain
 * untouched. If a range has no recognized accent code, retain it verbatim.
 */
export function normalizeAozoraAccentDecomposition(value: string): string {
  return value.replace(/〔([^〔〕\n]*)〕/gu, (range, contents: string) => {
    const converted = replaceDecomposedLatinCharacters(contents);
    return converted.changed ? converted.text : range;
  });
}

function decodeCodePoint(value: string): string | null {
  const match = /\bU\+([0-9A-F]{4,6})\b/iu.exec(value);
  if (!match?.[1]) return null;
  const codePoint = Number.parseInt(match[1], 16);
  if (!Number.isInteger(codePoint) || codePoint > 0x10ffff || (codePoint >= 0xd800 && codePoint <= 0xdfff)) return null;
  return String.fromCodePoint(codePoint);
}

export function decodeAozoraJisX0213FaceCell(value: string): string | null {
  const normalized = value.normalize("NFKC");
  const match = /(?:第)?([12])[-－―]([0-9]{1,2})[-－―]([0-9]{1,2})(?:面|区点)?/u.exec(normalized);
  if (!match) return null;
  const plane = Number(match[1]);
  const row = Number(match[2]);
  const cell = Number(match[3]);
  if (row < 1 || row > 94 || cell < 1 || cell > 94) return null;
  const cells = plane === 1 ? JIS_X0213_2004.plane1 : JIS_X0213_2004.plane2;
  const decoded = cells[(row - 1) * JIS_X0213_2004.cellsPerRow + cell - 1];
  return typeof decoded === "string" ? decoded : null;
}

function decodeAccentDescription(value: string): string | null {
  const normalized = value.normalize("NFKC");
  for (const [description, combiningMark] of ACCENT_MARKS) {
    const match = new RegExp(`${description}付き([A-Za-z])(?:(小文字|大文字))?`, "u").exec(normalized);
    if (!match?.[1]) continue;
    const small = match[2] === "小文字";
    const large = match[2] === "大文字";
    const base = small ? match[1].toLowerCase() : large ? match[1].toUpperCase() : match[1];
    return `${base}${combiningMark}`.normalize("NFC");
  }

  if (/リガチャ\s*AE/iu.test(normalized)) return "Æ";
  if (/リガチャ\s*OE/iu.test(normalized)) return "Œ";
  return null;
}

/** Resolve only representations stated by the source notation or verified dictionary entries. */
export function decodeAozoraGaijiDescription(value: string): string | null {
  const normalized = value.normalize("NFKC").trim().replace(/^※/u, "").replace(/^[（(]|[）)]$/gu, "").trim();
  // 青空文庫・漢字外字注記辞書 https://www.aozora.gr.jp/gaiji_chuki/sa.html U+6F75
  if (/^「さんずい\+散」(?:、\d+-\d+)?$/u.test(normalized)) return "潵";
  // WHITE RECTANGLE + COMBINING LONG VERTICAL LINE OVERLAY. Not a square.
  if (/^垂直二等分線のある白い長方形(?:、\d+-\d+)?$/u.test(normalized)) return "▭\u20d2";
  return decodeCodePoint(normalized) ?? decodeAozoraJisX0213FaceCell(normalized) ?? decodeAccentDescription(normalized);
}

function appendText(tokens: AozoraTextToken[], text: string): void {
  if (!text) return;
  const previous = tokens.at(-1);
  if (previous?.type === "text") previous.text += text;
  else tokens.push({ type: "text", text });
}

function parseFootnoteParagraph(paragraph: string): AozoraFootnote | null {
  const match = /^\s*([（(][０-９0-9]{1,3}[）)])\s*([\s\S]*)$/u.exec(paragraph);
  const marker = match?.[1];
  if (!match || !marker) return null;
  const digits = marker.slice(1, -1).normalize("NFKC");
  const number = Number(digits);
  if (!Number.isSafeInteger(number) || number < 1) return null;
  return { marker, text: match[2] ?? "" };
}

/** Only a contiguous, sequential, numbered block at the absolute end is treated as endnotes. */
function extractTrailingFootnotes(text: string): { body: string; entries: AozoraFootnote[] } | null {
  const paragraphs = text.split(/\n[ \t]*\n+/u);
  while (paragraphs.length > 0 && !paragraphs.at(-1)?.trim()) paragraphs.pop();
  if (paragraphs.length < 2) return null;

  let start = paragraphs.length;
  const lastNote = parseFootnoteParagraph(paragraphs.at(-1) ?? "");
  if (!lastNote) return null;
  let expected = Number(lastNote.marker.slice(1, -1).normalize("NFKC"));
  const reversed: AozoraFootnote[] = [];
  while (start > 0) {
    const note = parseFootnoteParagraph(paragraphs[start - 1] ?? "");
    if (!note) break;
    const actual = Number(note.marker.slice(1, -1).normalize("NFKC"));
    if (actual !== expected) break;
    reversed.push(note);
    expected -= 1;
    start -= 1;
  }
  if (reversed.length < 2 || expected !== 0 || start === 0) return null;
  const body = paragraphs.slice(0, start).join("\n\n");
  if (!body.trim()) return null;
  const entries = reversed.reverse();
  // Ordinary numbered prose is not a note block unless those markers are also
  // referenced in the preceding text, as in Aozora's superscript note links.
  if (!entries.every((entry) => body.includes(entry.marker))) return null;
  return { body, entries };
}

/**
 * Parses Aozora annotations. Layout notes become layout tokens. Gaiji are
 * converted only from explicit Unicode, the verified JIS lookup, or a known
 * accent notation. Unresolved characters get a visible marker that blocks
 * printing, so descriptions/IDs never masquerade as body text.
 */
export function tokenizeAozoraText(text: string): AozoraTextToken[] {
  const normalizedText = normalizeAozoraAccentDecomposition(text.replace(/\r\n?/gu, "\n"));
  const tokens: AozoraTextToken[] = [];
  const annotationPattern = /(?:※(?:《[^》\r\n]+》)?)?［＃([^］\r\n]*)］/gu;
  let cursor = 0;
  let match: RegExpExecArray | null;

  while ((match = annotationPattern.exec(normalizedText)) !== null) {
    appendText(tokens, normalizedText.slice(cursor, match.index));
    const rawNote = match[1] ?? "";
    const note = normalizedAnnotation(rawNote);
    const breakKind = BREAK_ANNOTATIONS.get(note);

    if (breakKind) {
      tokens.push({ type: "page-break", kind: breakKind });
    } else if (note === "ページの左右中央") {
      tokens.push({ type: "align-center" });
    } else if (match[0].startsWith("※")) {
      const decoded = decodeAozoraGaijiDescription(rawNote);
      const ruby = match[0].match(/^※(《[^》]+》)/u)?.[1] ?? "";
      appendText(tokens, decoded ? decoded + ruby : `${UNRESOLVED_AOZORA_GAIJI_MARKER}（※［＃${rawNote}］）`);
    } else if (note === "改段") {
      tokens.push({ type: "column-break" });
    } else if (note === "本文終わり") {
      tokens.push({ type: "end-of-body" });
    } else if (/^ここから\d+字下げ$/u.test(note)) {
      tokens.push({ type: "indent", characters: Number(/^ここから(\d+)字下げ$/u.exec(note)?.[1] ?? 0), persistent: true });
    } else if (note === "ここで字下げ終わり") {
      tokens.push({ type: "indent-end" });
    } else if (/^\d+字下げ$/u.test(note)) {
      tokens.push({ type: "indent", characters: Number(/^(\d+)字下げ$/u.exec(note)?.[1] ?? 0), persistent: false });
    } else if (!rawNote.trim()) {
      appendText(tokens, match[0]);
    }
    cursor = match.index + match[0].length;
  }

  appendText(tokens, normalizedText.slice(cursor));

  const last = tokens.at(-1);
  if (last?.type === "text") {
    const footnotes = extractTrailingFootnotes(last.text);
    if (footnotes) {
      tokens.pop();
      appendText(tokens, footnotes.body);
      tokens.push({ type: "footnotes", entries: footnotes.entries });
    }
  }
  return tokens;
}

export function formatAozoraGaijiFallback(altText: string): string {
  return decodeAozoraGaijiDescription(altText) ?? `${UNRESOLVED_AOZORA_GAIJI_MARKER}${altText ? `（${altText}）` : ""}`;
}

export function replaceAozoraGaijiImages(
  html: string,
  decodeHtml: (value: string) => string,
): string {
  return html.replace(/<img\b[^>]*>/giu, (tag) => {
    const classMatch = /\bclass\s*=\s*(["'])(.*?)\1/iu.exec(tag);
    const altMatch = /\balt\s*=\s*(["'])(.*?)\1/iu.exec(tag);
    const sourceMatch = /\bsrc\s*=\s*(["'])(.*?)\1/iu.exec(tag);
    const altText = altMatch ? decodeHtml(altMatch[2] ?? "") : "";
    const isGaiji = classMatch?.[2]?.split(/\s+/u).includes("gaiji") ||
      altText.startsWith("※") || /gaiji|外字/iu.test(sourceMatch?.[2] ?? "");
    if (isGaiji) return formatAozoraGaijiFallback(altText);
    return altText ? `〔画像：${altText}〕` : "〔画像〕";
  });
}
