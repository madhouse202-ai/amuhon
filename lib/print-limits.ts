// Limits on the payload itself, independent of the HTTP/PostgREST envelope.
export const MAX_SOURCE_JSON_BYTES = 4 * 1024 * 1024;
export const MAX_XHTML_BYTES = 8 * 1024 * 1024;
export const MAX_TOTAL_WORK_TEXT_BYTES = 8_000_000;
export const MAX_SINGLE_WORK_TEXT_BYTES = 4_000_000;

export function checkedTextTotal(total: number, bytes: number) {
  if (!Number.isSafeInteger(bytes) || bytes < 1 || bytes > MAX_SINGLE_WORK_TEXT_BYTES ||
      !Number.isSafeInteger(total) || total < 0 || total + bytes > MAX_TOTAL_WORK_TEXT_BYTES) throw Error("source_limit");
  return total + bytes;
}
