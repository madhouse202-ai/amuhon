import type { CoverColor, CoverStyle } from "./book.ts";
import { CURRENT_BODY_LAYOUT_VERSION, isSubmissionPageCount } from "./production.ts";
import { parseEditorNotes, type EditorNotesV1 } from "./editor-notes.ts";

const PRIVATE_TEST_CUTOFF = "2026-12-25";
const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
type RuntimeEnvironment = Record<string, string | undefined>;

export type PrivateStagingOrderConflictState =
  | "unpaid_without_checkout"
  | "expired_unpaid_checkout"
  | "open_checkout"
  | "paid"
  | "unknown";

export function isSafePrivateStagingOrderKeyRotation(state: PrivateStagingOrderConflictState): boolean {
  return state === "unpaid_without_checkout" || state === "expired_unpaid_checkout";
}

export function classifyPrivateStagingOrderConflict(input: {
  status: string;
  hasPaidAt: boolean;
  hasCheckoutSession: boolean;
  checkoutState?: "open_unpaid" | "expired_unpaid" | "paid" | "unknown";
}): PrivateStagingOrderConflictState {
  if (input.hasPaidAt || input.status === "paid" || input.status === "assets_ready" || input.checkoutState === "paid") return "paid";
  if (input.hasCheckoutSession) {
    if (input.checkoutState === "expired_unpaid") return "expired_unpaid_checkout";
    if (input.checkoutState === "open_unpaid") return "open_checkout";
    return "unknown";
  }
  return ["draft", "files_ready", "cancelled", "failed"].includes(input.status)
    ? "unpaid_without_checkout"
    : "unknown";
}

function record(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

function boundedString(value: unknown, max: number): string | null {
  if (typeof value !== "string") return null;
  const text = value.trim();
  return text.length > 0 && text.length <= max && !/[\u0000-\u001f\u007f]/u.test(text) ? text : null;
}

function isJstDateWithinCutoff(date: Date): boolean {
  const datePart = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Tokyo", year: "numeric", month: "2-digit", day: "2-digit",
  }).format(date);
  return datePart <= PRIVATE_TEST_CUTOFF;
}

export function isPrivateStagingOrderFlowWithinOwnerOnlyWindow(env: RuntimeEnvironment, now = new Date()): boolean {
  if (env.NODE_ENV !== "development" || env.AMUHON_PRIVATE_DEMO !== "1" || env.STRIPE_MODE !== "test" ||
      !env.STRIPE_SECRET_KEY?.startsWith("sk_test_") || !env.SUPABASE_SECRET_KEY ||
      !/^sb_secret_[A-Za-z0-9_-]+$/.test(env.SUPABASE_SECRET_KEY)) return false;
  return isJstDateWithinCutoff(now);
}

export type PrivateStagingOrderDraftInput = {
  idempotencyKey: string;
  book: {
    title: string;
    editor: string;
    coverStyle: CoverStyle;
    coverColor: CoverColor;
    editorNotes?: EditorNotesV1;
    workIds: string[];
    clientWorks: Array<{ id: string; title: string; author: string; cardUrl: string; textUrl: string; xhtmlUrl: string }>;
  };
  pageCount: number;
};

/** Strict client boundary: no contact fields, legal flags, source digests, or arbitrary metadata. */
export function parsePrivateStagingOrderDraft(value: unknown): PrivateStagingOrderDraftInput | null {
  if (!record(value) || Object.keys(value).some((key) => !["idempotencyKey", "book", "declaredBodyPdfPageCount"].includes(key)) ||
      typeof value.idempotencyKey !== "string" || !UUID_V4.test(value.idempotencyKey) || !record(value.book)) return null;
  const rawBook = value.book;
  if (Object.keys(rawBook).some((key) => !["title", "editor", "coverStyle", "coverColor", "productionLayoutVersion", "works", "editorNotes"].includes(key)) ||
      rawBook.productionLayoutVersion !== undefined && rawBook.productionLayoutVersion !== CURRENT_BODY_LAYOUT_VERSION ||
      !Array.isArray(rawBook.works) || rawBook.works.length < 1 || rawBook.works.length > 10) return null;
  const editorNotes = parseEditorNotes(rawBook.editorNotes);
  if (!editorNotes.ok) return null;
  const title = boundedString(rawBook.title, 200);
  const editor = boundedString(rawBook.editor, 100);
  if (!title || !editor || (rawBook.coverStyle !== "classic" && rawBook.coverStyle !== "free" && rawBook.coverStyle !== "botanical") ||
      (rawBook.coverColor !== "red" && rawBook.coverColor !== "blue" && rawBook.coverColor !== "green")) return null;
  const pageCount = value.declaredBodyPdfPageCount;
  if (!Number.isInteger(pageCount) || !isSubmissionPageCount(pageCount as number, CURRENT_BODY_LAYOUT_VERSION)) return null;
  const workIds: string[] = [];
  const clientWorks: PrivateStagingOrderDraftInput["book"]["clientWorks"] = [];
  const seen = new Set<string>();
  for (const item of rawBook.works) {
    if (!record(item) || Object.keys(item).some((key) => !["id", "title", "author", "cardUrl", "textUrl", "xhtmlUrl"].includes(key))) return null;
    const id = boundedString(item.id, 12);
    const workTitle = boundedString(item.title, 500);
    const author = boundedString(item.author, 300);
    const cardUrl = boundedString(item.cardUrl, 2048);
    const textUrl = boundedString(item.textUrl, 2048);
    const xhtmlUrl = boundedString(item.xhtmlUrl, 2048);
    if (!id || !/^\d{1,12}$/u.test(id) || seen.has(id) || !workTitle || !author || !cardUrl || !textUrl || !xhtmlUrl) return null;
    seen.add(id);
    workIds.push(id);
    clientWorks.push({ id, title: workTitle, author, cardUrl, textUrl, xhtmlUrl });
  }
  return {
    idempotencyKey: value.idempotencyKey,
    book: {
      title, editor, coverStyle: rawBook.coverStyle, coverColor: rawBook.coverColor,
      ...(editorNotes.value ? { editorNotes: editorNotes.value } : {}), workIds, clientWorks,
    },
    pageCount: pageCount as number,
  };
}
