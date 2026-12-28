import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { bookLayoutKey, readBookDraft } from "../lib/book.ts";
import {
  calculateFinishedBookLayout,
  splitEditorNoteIntoPages,
} from "../lib/book-layout.ts";
import { parseEditorNotes } from "../lib/editor-notes.ts";
import { summarizeEditorNotes } from "../lib/editor-notes-summary.ts";

const work = [{ id: "fixture-1", title: "架空作品", author: "試験作者" }];

test("editor notes are optional, canonical, plain text, and preserve meaningful whitespace", () => {
  assert.deepEqual(parseEditorNotes(undefined), { ok: true });
  assert.deepEqual(parseEditorNotes({ version: 1, introduction: "　\r\n " }), { ok: true });
  assert.deepEqual(parseEditorNotes({ version: 1, introduction: "一行目\r\n二行目\r三行目" }), {
    ok: true,
    value: { version: 1, introduction: "一行目\n二行目\n三行目" },
  });
  assert.deepEqual(parseEditorNotes({ version: 1, closing: { kind: "ending", text: "末尾\n" } }), {
    ok: true,
    value: { version: 1, closing: { kind: "ending", text: "末尾\n" } },
  });
  assert.deepEqual(parseEditorNotes({ version: 1, introduction: "｜東京《とうきょう》 <script>alert(1)</script>" }), {
    ok: true,
    value: { version: 1, introduction: "｜東京《とうきょう》 <script>alert(1)</script>" },
  });
});

test("editor note schema and Unicode limits fail closed", () => {
  for (const invalid of [
    { version: 2, introduction: "text" },
    { version: 1, unknown: "text" },
    { version: 1, closing: { kind: "foreword", text: "text" } },
    { version: 1, closing: { kind: "ending", text: "text", extra: true } },
    { version: 1, introduction: "あ".repeat(3_001) },
    { version: 1, introduction: "😀".repeat(3_001) },
    { version: 1, introduction: "bad\u0000text" },
    { version: 1, introduction: "\ud800" },
  ]) assert.equal(parseEditorNotes(invalid).ok, false);
  assert.equal(parseEditorNotes({ version: 1, introduction: "あ".repeat(3_000), closing: { kind: "afterword", text: "い".repeat(3_000) } }).ok, true);
});

test("a missing editor-notes field remains a valid legacy draft while malformed notes are corrupt", () => {
  const original = globalThis.localStorage;
  const values = new Map([["amuhon-book", JSON.stringify({
    works: [], title: "旧下書き", editor: "編者", coverStyle: "classic", coverColor: "red",
  })]]);
  globalThis.localStorage = {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
  };
  try {
    const legacy = readBookDraft();
    assert.equal(legacy.status, "ready");
    if (legacy.status === "ready") assert.equal(legacy.data.editorNotes, undefined);
    values.set("amuhon-book", JSON.stringify({
      works: [], title: "破損", editor: "編者", coverStyle: "classic", coverColor: "red",
      editorNotes: { version: 99, introduction: "future" },
    }));
    assert.equal(readBookDraft().status, "corrupt");
  } finally {
    if (original === undefined) delete globalThis.localStorage;
    else globalThis.localStorage = original;
  }
});

test("note text changes invalidate the stable layout key even when work/page count is unchanged", () => {
  const base = {
    works: [{ id: "1", title: "作品", author: "作者", xhtmlUrl: "https://example.test/1" }],
    title: "本", editor: "編者", coverStyle: "classic", coverColor: "red",
  };
  const noNotes = bookLayoutKey(base);
  assert.equal(noNotes, JSON.stringify({
    title: "本", editor: "編者", productionLayoutVersion: "a6-perfect-binding-2-v2",
    works: [["1", JSON.stringify(["作品", "作者", null, null, "", [], ["", "", "", "", ""]]), "https://example.test/1"]],
  }));
  assert.notEqual(
    bookLayoutKey({ ...base, editorNotes: { version: 1, introduction: "一文" } }),
    bookLayoutKey({ ...base, editorNotes: { version: 1, introduction: "別の一文" } }),
  );
});

test("plain-text pagination preserves literal syntax and blank paragraphs without Aozora ruby parsing", () => {
  const pages = splitEditorNoteIntoPages("第一段落\n\n｜東京《とうきょう》 <b>そのまま</b>", "はじめに");
  const columns = pages.flat();
  const renderedText = columns.flat().map((unit) => unit.text).join("");
  assert.equal(pages.length, 1);
  assert.match(renderedText, /｜東京《とうきょう》 <b>そのまま<\/b>/);
  assert.ok(columns.some((column) => column.length === 0), "an explicit empty line reserves a blank vertical column");
  assert.ok(columns.flat().every((unit) => unit.ruby === undefined));
});

test("finish layout places tagged notes in the TOC and in document order while preserving legacy layout", () => {
  const legacy = calculateFinishedBookLayout(work, [1]);
  const empty = calculateFinishedBookLayout(work, [1], undefined, { version: 1 });
  assert.deepEqual(empty, legacy);

  const withNotes = calculateFinishedBookLayout(work, [1], undefined, {
    version: 1,
    introduction: "本を選んだ理由です。",
    closing: { kind: "ending", text: "最後のことばです。" },
  });
  assert.ok(withNotes);
  assert.equal(withNotes.introductionPages.length, 1);
  assert.equal(withNotes.closingPages.length, 1);
  assert.equal(withNotes.introductionPageNumber, 3);
  assert.equal(withNotes.tocLayout.pageNumbers[0], 4);
  assert.equal(withNotes.closingPageNumber, 6);
  assert.equal(withNotes.firstSourcePageNumber, 7);
  assert.equal(withNotes.colophonPageNumber, 8);
  assert.deepEqual(withNotes.tocLayout.pages.flat().map((entry) => [entry.kind, entry.workIndex, entry.pageNumber]), [
    ["introduction", -1, 3], ["work", 0, 4], ["closing", -1, 6],
  ]);
  assert.equal(withNotes.unpaddedPageCount, 8);
  assert.equal(withNotes.totalPageCount, 24);
});

test("section pagination reserves the heading column and includes long text pages in final count", () => {
  const sectionPages = splitEditorNoteIntoPages("あ".repeat(3_000), "はじめに");
  assert.equal(sectionPages.length, 5);
  assert.equal(sectionPages[0].length, 14);
  assert.equal(sectionPages.slice(1).every((page) => page.length <= 16), true);
  const layout = calculateFinishedBookLayout(work, [20], undefined, {
    version: 1,
    introduction: "あ".repeat(3_000),
  });
  assert.ok(layout);
  assert.equal(layout.introductionPages.length, sectionPages.length);
  assert.equal(layout.totalPageCount, 30);
});

test("admin summary exposes only fixed headings and page counts", () => {
  const summary = summarizeEditorNotes({
    version: 1,
    introduction: "はじめにの本文です。",
    closing: { kind: "ending", text: "おわりにの本文です。" },
  });
  assert.deepEqual(summary, {
    introductionPageCount: 1,
    closingHeading: "おわりに",
    closingPageCount: 1,
  });
  assert.equal(JSON.stringify(summary).includes("本文です"), false);
  assert.equal(summarizeEditorNotes(undefined), undefined);
  assert.equal(summarizeEditorNotes({ version: 7, introduction: "private" }), undefined);
});

test("editor form hydrates saved notes and defers validation until IME composition ends", async () => {
  const page = await readFile(new URL("../app/create/page.tsx", import.meta.url), "utf8");
  assert.match(page, /externalNotesRef\.current === notes[\s\S]*?setIntroduction\(notes\?\.introduction \?\? ""\)/);
  assert.match(page, /onCompositionStart=\{\(\) => \{ compositionRef\.current\.introduction = true; \}\}/);
  assert.match(page, /onCompositionEnd=\{\(event\) => \{ compositionRef\.current\.introduction = false; updateIntroduction\(event\.currentTarget\.value\); \}\}/);
  assert.match(page, /onCompositionStart=\{\(\) => \{ compositionRef\.current\.closing = true; \}\}/);
  assert.match(page, /onCompositionEnd=\{\(event\) => \{ compositionRef\.current\.closing = false; updateClosingText\(event\.currentTarget\.value\); \}\}/);
});
