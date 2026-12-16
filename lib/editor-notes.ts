export const EDITOR_NOTES_VERSION = 1 as const;
export const MAX_EDITOR_NOTE_CODEPOINTS = 3_000;
export const MAX_EDITOR_NOTES_TOTAL_CODEPOINTS = 6_000;
export const MAX_EDITOR_NOTES_JSON_BYTES = 32_768;

export type EditorNotesV1 = {
  version: typeof EDITOR_NOTES_VERSION;
  introduction?: string;
  closing?: {
    kind: "afterword" | "ending";
    text: string;
  };
};

export type EditorNotesParseResult =
  | { ok: true; value?: EditorNotesV1 }
  | { ok: false; reason: "invalid_shape" | "unsupported_version" | "invalid_text" | "invalid_kind" | "section_too_long" | "total_too_long" | "payload_too_large" };

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

function hasUnpairedSurrogate(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = value.charCodeAt(index + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) return true;
      index += 1;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return true;
    }
  }
  return false;
}

function normalizeText(value: unknown): { ok: true; value?: string } | { ok: false } {
  if (typeof value !== "string") return { ok: false };
  const normalized = value.replace(/\r\n?/gu, "\n");
  if (hasUnpairedSurrogate(normalized) || /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/u.test(normalized)) {
    return { ok: false };
  }
  if (normalized.trim().length === 0) return { ok: true };
  return { ok: true, value: normalized };
}

/** Strictly parses and canonicalizes user-written, plain-text front/back matter. */
export function parseEditorNotes(input: unknown): EditorNotesParseResult {
  if (input === undefined) return { ok: true };
  if (!isRecord(input) || Object.keys(input).some((key) => !["version", "introduction", "closing"].includes(key))) {
    return { ok: false, reason: "invalid_shape" };
  }
  if (input.version !== EDITOR_NOTES_VERSION) return { ok: false, reason: "unsupported_version" };

  let introduction: string | undefined;
  if (input.introduction !== undefined) {
    const parsed = normalizeText(input.introduction);
    if (!parsed.ok) return { ok: false, reason: "invalid_text" };
    introduction = parsed.value;
  }

  let closing: EditorNotesV1["closing"];
  if (input.closing !== undefined) {
    if (!isRecord(input.closing) || Object.keys(input.closing).some((key) => !["kind", "text"].includes(key))) {
      return { ok: false, reason: "invalid_shape" };
    }
    if (input.closing.kind !== "afterword" && input.closing.kind !== "ending") {
      return { ok: false, reason: "invalid_kind" };
    }
    const parsed = normalizeText(input.closing.text);
    if (!parsed.ok) return { ok: false, reason: "invalid_text" };
    if (parsed.value !== undefined) closing = { kind: input.closing.kind, text: parsed.value };
  }

  const sectionValues = [introduction, closing?.text].filter((value): value is string => value !== undefined);
  if (sectionValues.some((value) => Array.from(value).length > MAX_EDITOR_NOTE_CODEPOINTS)) {
    return { ok: false, reason: "section_too_long" };
  }
  if (sectionValues.reduce((sum, value) => sum + Array.from(value).length, 0) > MAX_EDITOR_NOTES_TOTAL_CODEPOINTS) {
    return { ok: false, reason: "total_too_long" };
  }

  const canonical: EditorNotesV1 | undefined = introduction !== undefined || closing !== undefined
    ? {
      version: EDITOR_NOTES_VERSION,
      ...(introduction !== undefined ? { introduction } : {}),
      ...(closing ? { closing } : {}),
    }
    : undefined;
  if (canonical && new TextEncoder().encode(JSON.stringify(canonical)).byteLength > MAX_EDITOR_NOTES_JSON_BYTES) {
    return { ok: false, reason: "payload_too_large" };
  }
  return { ok: true, ...(canonical ? { value: canonical } : {}) };
}

export function editorNotesCodepointCount(value: string): number {
  return Array.from(value.replace(/\r\n?/gu, "\n")).length;
}

export function editorNotesText(notes: EditorNotesV1 | undefined): string[] {
  return [notes?.introduction, notes?.closing?.text].filter((value): value is string => Boolean(value));
}
