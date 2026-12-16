import { parseEditorNotes } from "./editor-notes.ts";
import { splitEditorNoteIntoPages } from "./book-layout.ts";

export type EditorNotesSummary = {
  introductionPageCount?: number;
  closingHeading?: "あとがき" | "おわりに";
  closingPageCount?: number;
};

/** Exposes section metadata for authorized order views without returning user text. */
export function summarizeEditorNotes(input: unknown): EditorNotesSummary | undefined {
  const parsed = parseEditorNotes(input);
  if (!parsed.ok || !parsed.value) return undefined;

  return {
    ...(parsed.value.introduction !== undefined
      ? { introductionPageCount: splitEditorNoteIntoPages(parsed.value.introduction, "はじめに").length }
      : {}),
    ...(parsed.value.closing
      ? {
          closingHeading: parsed.value.closing.kind === "afterword" ? "あとがき" : "おわりに",
          closingPageCount: splitEditorNoteIntoPages(
            parsed.value.closing.text,
            parsed.value.closing.kind === "afterword" ? "あとがき" : "おわりに",
          ).length,
        }
      : {}),
  };
}
