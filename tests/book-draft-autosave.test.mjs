import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { afterEach, test } from "node:test";
import { validCoverTitle, bookLayoutKey, readBookDraft, saveBookData, trySaveBookDraft } from "../lib/book.ts";
import { CURRENT_BODY_LAYOUT_VERSION } from "../lib/production.ts";

const readSource = (path) => readFile(new URL(path, import.meta.url), "utf8");

const storage = new Map();
const browserStorage = {
  getItem(key) {
    return storage.has(key) ? storage.get(key) : null;
  },
  setItem(key, value) {
    storage.set(key, String(value));
  },
};

Object.defineProperty(globalThis, "localStorage", {
  configurable: true,
  value: browserStorage,
});

afterEach(() => {
  storage.clear();
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: browserStorage,
  });
});

const work = {
  id: "work-1",
  title: "作品",
  author: "著者",
  cardUrl: "/card",
  textUrl: "/text",
  xhtmlUrl: "/xhtml",
};

test("the existing draft format survives a page or browser restart", () => {
  const draft = {
    works: [work],
    title: "編集途中の本",
    editor: "編者名",
    coverStyle: "free",
    coverColor: "blue",
    coverPaperCode: "paper-06",
  };

  saveBookData(draft);
  const afterReload = readBookDraft();
  const afterBrowserRestart = readBookDraft();

  assert.equal(afterReload.status, "ready");
  // Unversioned local drafts are interpreted as current editing state. This does
  // not change the separately server-pinned layout version on an order snapshot.
  assert.deepEqual(afterReload.data, { ...draft, productionLayoutVersion: CURRENT_BODY_LAYOUT_VERSION });
  assert.equal(afterReload.hasSavedData, true);
  assert.deepEqual(afterBrowserRestart, afterReload);
  assert.deepEqual(Object.keys(JSON.parse(storage.get("amuhon-book"))).sort(), [
    "coverColor", "coverPaperCode", "coverStyle", "editor", "title", "works",
  ]);
});

test("botanical cover choice is saved while existing classic and free drafts remain readable", () => {
  const botanical = {
    works: [work],
    title: "植物版画の本",
    editor: "編者",
    coverStyle: "botanical",
    coverColor: "green",
  };

  saveBookData(botanical);
  const afterReload = readBookDraft();
  assert.equal(afterReload.status, "ready");
  assert.equal(afterReload.data.coverStyle, "botanical");
  assert.equal(afterReload.data.coverColor, "green");

  for (const coverStyle of ["classic", "free"]) {
    storage.set("amuhon-book", JSON.stringify({ ...botanical, coverStyle, coverColor: "red" }));
    const legacy = readBookDraft();
    assert.equal(legacy.status, "ready");
    assert.equal(legacy.data.coverStyle, coverStyle);
    assert.equal(legacy.data.coverColor, "red");
  }
});

test("a missing draft starts with the compatible defaults without writing over storage", () => {
  const result = readBookDraft();

  assert.equal(result.status, "ready");
  assert.equal(result.hasSavedData, false);
  assert.deepEqual(result.data.works, []);
  assert.equal(storage.has("amuhon-book"), false);
});

test("corrupt saved data is reported and left untouched", () => {
  storage.set("amuhon-book", "{not-json");

  assert.deepEqual(readBookDraft(), { status: "corrupt" });
  assert.equal(storage.get("amuhon-book"), "{not-json");
});

test("valid JSON with an invalid draft shape is not treated as an empty draft", () => {
  const raw = JSON.stringify({ works: "not-an-array", title: "既存データ" });
  storage.set("amuhon-book", raw);

  assert.deepEqual(readBookDraft(), { status: "corrupt" });
  assert.equal(storage.get("amuhon-book"), raw);
});

test("a failed storage write does not replace the last saved draft", () => {
  const previous = JSON.stringify({ works: [work], title: "前の保存内容" });
  storage.set("amuhon-book", previous);
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      ...browserStorage,
      getItem: browserStorage.getItem,
      setItem() { throw new Error("quota exceeded"); },
    },
  });

  assert.equal(trySaveBookDraft({
    works: [],
    title: "現在の編集中データ",
    editor: "編者",
    coverStyle: "classic",
    coverColor: "red",
  }), false);
  assert.equal(storage.get("amuhon-book"), previous);
});

test("inaccessible browser storage fails closed", () => {
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: { getItem() { throw new Error("storage unavailable"); } },
  });

  assert.deepEqual(readBookDraft(), { status: "unavailable" });
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: browserStorage,
  });
});

test("the screens debounce edits, flush before leaving, and expose save status", async () => {
  const [hook, createPage, coverPage] = await Promise.all([
    readSource("../lib/use-book-draft-autosave.ts"),
    readSource("../app/create/page.tsx"),
    readSource("../app/cover/page.tsx"),
  ]);

  assert.match(hook, /const AUTOSAVE_DELAY_MS = 300/);
  assert.match(hook, /readBookDraft\(\)/);
  assert.match(hook, /loadStateRef\.current !== "ready"/);
  assert.match(hook, /if \(!trySaveBookDraft\(nextDraft\)\)[\s\S]*?pendingDraftRef\.current = nextDraft/);
  assert.match(hook, /addEventListener\("pagehide"/);
  assert.match(hook, /addEventListener\("beforeunload"/);
  assert.match(hook, /if \(pendingDraftRef\.current\) persistDraft\(pendingDraftRef\.current\)/);
  assert.match(createPage, /selectedWorks = draft\.works/);
  assert.match(createPage, /flushDraft\(\{ \.\.\.draft, works: selectedWorks \}\)/);
  assert.ok(coverPage.includes('title: value.replaceAll("\\n","")'));
  assert.ok(coverPage.includes('coverTitle: value.includes("\\n") ? value : undefined'));
  assert.match(coverPage, /updateDraft\(\(current\) => \(\{ \.\.\.current, editor: e\.target\.value \}\)\)/);
  assert.match(coverPage, /if \(!saveCoverSettings\(\)\) return/);
  assert.match(coverPage, /allowCompletedNavigation=\{saveState === "idle" \|\| saveState === "saved"\}/);
  assert.match(createPage, /<DraftSaveStatus/);
  assert.match(coverPage, /<DraftSaveStatus/);
});

test("long first publications survive edits and a rejected save preserves the source", () => {
  const works = [2000,2001,2344,2292,2143,11989].map((length,i) => ({
    ...work,id:String(i),sourceMetadata:{firstPublication:"初".repeat(length),baseText:"",basePublisher:"",inputter:"",proofreader:""}
  }));
  const draft = {works,title:"試験",editor:"編",coverStyle:"botanical",coverColor:"red"};
  saveBookData(draft);
  assert.deepEqual(readBookDraft().data.works, works);
  const edited = {...draft, works:works.slice(1).reverse(),title:"改"};
  saveBookData(edited);
  assert.deepEqual(readBookDraft().data.works, edited.works);
  const original = storage.get("amuhon-book");
  assert.equal(trySaveBookDraft({...draft, title:"あ".repeat(400000)}), false);
  works[0].sourceMetadata.firstPublication="初".repeat(16385);
  assert.equal(trySaveBookDraft(draft),false);
  assert.equal(storage.get("amuhon-book"),original);
  storage.set("amuhon-book","{");
  assert.equal(trySaveBookDraft({...draft,works:[]}),false);
  assert.equal(storage.get("amuhon-book"),"{");
});
test("front breaks survive reload, invalidate preview and never change the title or order", () => {
  const draft = {productionLayoutVersion:CURRENT_BODY_LAYOUT_VERSION,works:[work,{...work,id:"42"}], title:"夜の本",editor:"編",coverStyle:"classic",coverColor:"red"};
  const split = {...draft,coverTitle:"夜の\n本"};
  saveBookData(split);
  assert.deepEqual(readBookDraft().data,split);
  assert.notEqual(bookLayoutKey(split),bookLayoutKey(draft));
  assert.notEqual(bookLayoutKey(split),bookLayoutKey({...split,works:[...split.works].reverse()}));
  assert.ok(validCoverTitle(split.coverTitle,draft.title));
  for(const bad of ["夜の\n絵本","夜の\n\n本","夜の本\n",12]) assert.equal(validCoverTitle(bad,draft.title),false);
});
