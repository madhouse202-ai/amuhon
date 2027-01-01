import { parseAozoraCommercialRightsSnapshot, type AozoraCommercialRightsSnapshot } from "./aozora-commercial-rights-schema.ts";
import { CURRENT_BODY_LAYOUT_VERSION, parseBodyLayoutVersion, type BodyLayoutVersion } from "./production.ts";
import { parseEditorNotes, type EditorNotesV1 } from "./editor-notes.ts";

export type CoverStyle = "classic" | "free" | "botanical";

export type CoverColor = "red" | "blue" | "green";

export type BookContributor = { name: string; role: string };
export const AOZORA_TEXT_STYLES = ["新字新仮名", "新字旧仮名", "旧字新仮名", "旧字旧仮名"] as const;
export type AozoraTextStyle = (typeof AOZORA_TEXT_STYLES)[number];
export type CatalogSourceMetadata = {
  firstPublication: string;
  baseText: string;
  basePublisher: string;
  inputter: string;
  proofreader: string;
};

export type BookWork = {
  id: string;
  title: string;
  author: string;
  cardUrl: string;
  textUrl: string;
  xhtmlUrl: string;
  /** Role-aware catalog people retained for rights checks and source notes. */
  contributors?: BookContributor[];
  sourceMetadata?: CatalogSourceMetadata;
  /** Official catalog's 文字遣い種別. Omitted when the catalog is missing or ambiguous. */
  textStyle?: AozoraTextStyle;
  /** Exact server-verified text revision; clients cannot assert this value. */
  sourceSha256?: string;
  /** Server-copied license or permission notice printed in the source note. */
  rightsNotice?: string;
  /** Server-generated official-catalog rights facts; never accepted from a browser request. */
  catalogRights?: AozoraCommercialRightsSnapshot;
};

export type BookData = {
  works: BookWork[];
  title: string;
  editor: string;
  coverStyle: CoverStyle;
  coverColor: CoverColor;
  coverTitle?: string;
  /** Optional author-written front/back matter; older drafts omit this field. */
  editorNotes?: EditorNotesV1;
  /** Server-stamped for orders; absent legacy snapshots use the legacy renderer policy. */
  productionLayoutVersion?: BodyLayoutVersion;
  /** Official cover-calculator inputs for the separate spread artwork. */
  coverPaperCode?: string;
  coverSpineWidthMm?: number;
  coverSpineWidthPageCount?: number;
  /** True only after the user confirms this is the matching official calculator result. */
  coverSpineWidthConfirmed?: boolean;
};

/** Stable snapshot key for validating that the final-page count belongs to the same book. */
// Ordered fields only. Never trust browser metadata as the source of a print snapshot.
export function editionBibliography(work: BookWork) {
  const m = work.sourceMetadata;
  return JSON.stringify([work.title, work.author, work.cardUrl, work.textUrl, work.textStyle ?? "",
    (work.contributors ?? []).map(c => [c.name, c.role]),
    [m?.firstPublication, m?.baseText, m?.basePublisher, m?.inputter, m?.proofreader].map(v => v ?? "")]);
}

// Only line breaks can differ from the bibliographic title.
export function validCoverTitle(value: unknown, title: string): value is string | undefined {
  return value === undefined || (typeof value === "string" && value.length <= 400 &&
    value.includes("\n") && !/[\r\u2028\u2029]/u.test(value) &&
    value.split("\n").every(line => line.trim()) && value.replaceAll("\n", "") === title);
}

export function bookLayoutKey(book: BookData, title = book.title, editor = book.editor): string {
  const parsedNotes = parseEditorNotes(book.editorNotes);
  return JSON.stringify({
    title,
    ...(book.coverTitle ? { coverTitle: book.coverTitle } : {}),
    editor,
    productionLayoutVersion: book.productionLayoutVersion ?? CURRENT_BODY_LAYOUT_VERSION,
    works: book.works.map(work => [work.id, editionBibliography(work), work.xhtmlUrl]),
    ...(parsedNotes.ok && parsedNotes.value ? { editorNotes: parsedNotes.value } :
      book.editorNotes !== undefined ? { editorNotes: book.editorNotes } : {}),
  });
}

export const defaultBookData: BookData = {
  works: [],
  title: "わたしの本",
  editor: "編者",
  coverStyle: "classic",
  coverColor: "red",
  productionLayoutVersion: CURRENT_BODY_LAYOUT_VERSION,
};

export const MAX_BOOK_BYTES = 1024 * 1024;
export const metadataLimit = (key: string) => key === "firstPublication" ? 16384 : 2000;

const STORAGE_KEY = "amuhon-book";

export type BookDraftReadResult =
  | { status: "ready"; data: BookData; hasSavedData: boolean }
  | { status: "corrupt" | "unavailable" };

function isBookWork(value: unknown): value is BookWork {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const work = value as Record<string, unknown>;
  if (!["id", "title", "author", "cardUrl", "textUrl", "xhtmlUrl"]
    .every((key) => typeof work[key] === "string")) return false;
  if (work.contributors !== undefined && (!Array.isArray(work.contributors) || work.contributors.length > 20 ||
      !work.contributors.every((item) => item && typeof item === "object" && !Array.isArray(item) &&
        typeof (item as Record<string, unknown>).name === "string" &&
        typeof (item as Record<string, unknown>).role === "string"))) return false;
  if (work.sourceMetadata !== undefined) {
    const metadata = work.sourceMetadata as Record<string, unknown>;
    if (!metadata || typeof metadata !== "object" || Array.isArray(metadata) ||
        ["firstPublication", "baseText", "basePublisher", "inputter", "proofreader"].some((key) => typeof metadata[key] !== "string" || (metadata[key] as string).length > metadataLimit(key))) return false;
  }
  if (work.textStyle !== undefined && !AOZORA_TEXT_STYLES.includes(work.textStyle as AozoraTextStyle)) return false;
  return (work.sourceSha256 === undefined || (typeof work.sourceSha256 === "string" && /^[a-f0-9]{64}$/.test(work.sourceSha256))) &&
    (work.rightsNotice === undefined || (typeof work.rightsNotice === "string" && work.rightsNotice.length <= 1000)) &&
    (work.catalogRights === undefined || parseAozoraCommercialRightsSnapshot(work.catalogRights) !== null);
}

/**
 * Reads the existing local draft format without treating corrupt or inaccessible
 * storage as an empty draft. Callers can then fail closed instead of overwriting it.
 */
export function readBookDraft(): BookDraftReadResult {
  let saved: string | null;
  try {
    saved = localStorage.getItem(STORAGE_KEY);
  } catch {
    return { status: "unavailable" };
  }

  if (saved === null) {
    return {
      status: "ready",
      data: { ...defaultBookData, works: [] },
      hasSavedData: false,
    };
  }

  return parseDraft(saved);
}

function parseDraft(saved: string): BookDraftReadResult {
  if (new TextEncoder().encode(saved).length > MAX_BOOK_BYTES) return { status: "corrupt" };
  let parsed: unknown;
  try {
    parsed = JSON.parse(saved);
  } catch {
    return { status: "corrupt" };
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { status: "corrupt" };
  }

  const rawData = parsed as Partial<BookData>;
  const parsedEditorNotes = parseEditorNotes(rawData.editorNotes);
  if (!parsedEditorNotes.ok) return { status: "corrupt" };
  const productionLayoutVersion = parseBodyLayoutVersion(rawData.productionLayoutVersion);
  const data = {
    ...defaultBookData,
    ...rawData,
    ...(parsedEditorNotes.value ? { editorNotes: parsedEditorNotes.value } : {}),
    productionLayoutVersion: productionLayoutVersion ?? undefined,
  };
  if (
    !Array.isArray(rawData.works) || data.works.length > 100 ||
    !data.works.every(isBookWork) ||
    typeof data.title !== "string" ||
    (data.coverTitle !== undefined && (typeof data.coverTitle !== "string" || data.coverTitle.replaceAll("\n", "") !== data.title)) ||
    typeof data.editor !== "string" ||
    productionLayoutVersion === null ||
    (data.coverStyle !== "classic" && data.coverStyle !== "free" && data.coverStyle !== "botanical") ||
    (data.coverColor !== "red" && data.coverColor !== "blue" && data.coverColor !== "green")
  ) {
    return { status: "corrupt" };
  }

  return { status: "ready", data, hasSavedData: true };
}

export function saveBookData(data: BookData) {
  const editorNotes = parseEditorNotes(data.editorNotes);
  if (!editorNotes.ok) throw new Error("book_draft_invalid_editor_notes");
  const canonicalData = {
    ...data,
    ...(editorNotes.value ? { editorNotes: editorNotes.value } : { editorNotes: undefined }),
  };
  const json = JSON.stringify(canonicalData);
  if (parseDraft(json).status !== "ready" || readBookDraft().status !== "ready") throw new Error("invalid_draft");
  localStorage.setItem(STORAGE_KEY, json);
}

/** Writes a draft without throwing into the editing flow when browser storage is full or blocked. */
export function trySaveBookDraft(data: BookData): boolean {
  try {
    saveBookData(data);
    return true;
  } catch {
    return false;
  }
}

export function loadBookData(): BookData {
  const result = readBookDraft();
  if (result.status !== "ready") throw new Error("book_draft_corrupt");
  return result.data;
}

export function recoverValidWorks() {
  const raw = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "null");
  if (!Array.isArray(raw?.works)) throw new Error("invalid_draft");
  const rejected: string[] = [];
  const works = raw.works.filter((w: unknown, i: number) => {
    if (isBookWork(w)) return true;
    rejected.push(String(i + 1) + "番目 " + String(raw.works[i]?.title ?? "名称不明").slice(0, 80));
    return false;
  });
  const copy = parseDraft(JSON.stringify({ ...raw, works }));
  if (copy.status !== "ready") throw new Error("invalid_draft");
  return { rejected, data: copy.data };
}
