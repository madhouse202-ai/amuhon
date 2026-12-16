import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const [checkout, notifications, adminApi, privateFlow] = await Promise.all([
  readFile(new URL("../app/api/orders/[id]/checkout/route.ts", import.meta.url), "utf8"),
  readFile(new URL("../lib/order-paid-notification.ts", import.meta.url), "utf8"),
  readFile(new URL("../app/api/admin/orders/[id]/route.ts", import.meta.url), "utf8"),
  readFile(new URL("../lib/private-staging-order-flow.ts", import.meta.url), "utf8"),
]);

test("editor-note body is absent from Stripe Checkout and email notification code", () => {
  assert.doesNotMatch(checkout, /editorNotes|editor_notes|book_snapshot/iu);
  assert.doesNotMatch(notifications, /editorNotes|editor_notes|book_snapshot/iu);
  assert.match(checkout, /metadata\[order_id\]/u);
  assert.match(checkout, /metadata\[checkout_attempt_id\]/u);
});

test("admin order endpoints return fixed note metadata only and never return note text", () => {
  assert.match(adminApi, /const \{ editorNotes: privateEditorNotes, \.\.\.safeOrder \} = rawOrder/u);
  const responseProjection = adminApi.slice(adminApi.indexOf("return Response.json({ order:"));
  assert.match(responseProjection, /\.\.\.\(editorNotesSummary \? \{ editorNotesSummary \} : \{\}\)/u);
  assert.doesNotMatch(responseProjection, /privateEditorNotes|editorNotes:\s*privateEditorNotes/u);
  assert.match(privateFlow, /editorNotesSummary: summarizeEditorNotes\(/u);
  assert.doesNotMatch(privateFlow, /editorNotes: \(row\.book_snapshot/u);
});
