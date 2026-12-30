import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const source = (path) => readFile(new URL(path, import.meta.url), "utf8");

test("cover confirmation persists the normalized draft before navigating without a blocking alert", async () => {
  const [coverPage, finalPage, book] = await Promise.all([
    source("../app/cover/page.tsx"),
    source("../app/final/page.tsx"),
    source("../lib/book.ts"),
  ]);
  const saveSettingsStart = coverPage.indexOf("function saveCoverSettings() {");
  const saveSettingsEnd = coverPage.indexOf("function handleSave() {", saveSettingsStart);
  const handleSaveEnd = coverPage.indexOf("function returnToWorkSelection() {", saveSettingsEnd);
  const saveSettings = coverPage.slice(saveSettingsStart, saveSettingsEnd);
  const handleSave = coverPage.slice(saveSettingsEnd, handleSaveEnd);

  assert.notEqual(saveSettingsStart, -1);
  assert.match(saveSettings, /flushDraft\(normalizedDraft\)/);
  assert.doesNotMatch(saveSettings, /updateDraft\(/);
  assert.match(handleSave, /if \(!saveCoverSettings\(\)\) return;\s*router\.push\("\/final"\);/);
  assert.doesNotMatch(handleSave, /alert\(/);

  // The final screen re-reads the synchronously persisted draft after navigation.
  assert.match(finalPage, /try \{\s*book = loadBookData\(\);\s*\} catch \{[\s\S]*?return;\s*\}\s*setData\(book\);/);
  assert.match(book, /export function loadBookData\(\): BookData \{\s*const result = readBookDraft\(\);/);
  const {loadBookData,defaultBookData}=await import("../lib/book.ts");
  const old=Object.getOwnPropertyDescriptor(globalThis,"localStorage");
  let saved=JSON.stringify({...defaultBookData,title:"保存した題名",coverStyle:"free"});
  Object.defineProperty(globalThis,"localStorage",{configurable:true,value:{
    getItem(key){assert.equal(key,"amuhon-book"); return saved;}
  }});
  try {
    assert.equal(loadBookData().title,"保存した題名");
    assert.equal(loadBookData().coverStyle,"free");
    saved="{";
    assert.throws(()=>loadBookData(),/book_draft_corrupt/);
  } finally {
    if(old) Object.defineProperty(globalThis,"localStorage",old);
    else delete globalThis.localStorage;
  }
});

test("returning to work selection keeps the same save-before-navigation contract", async () => {
  const coverPage = await source("../app/cover/page.tsx");

  assert.match(coverPage, /function returnToWorkSelection\(\) \{\s*if \(!saveCoverSettings\(\)\) return;\s*router\.push\("\/create"\);/);
});
