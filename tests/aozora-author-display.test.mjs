import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { formatAozoraAuthorDisplayName } from "../lib/aozora-author-display.ts";

test("known western catalog family-first forms are displayed in Japanese name order", () => {
  assert.equal(formatAozoraAuthorDisplayName("ポー エドガー・アラン"), "エドガー・アラン・ポー");
  assert.equal(formatAozoraAuthorDisplayName("ワイルド　オスカー"), "オスカー・ワイルド");
  assert.equal(formatAozoraAuthorDisplayName("ゴーゴリ ニコライ"), "ニコライ・ゴーゴリ");
  assert.equal(formatAozoraAuthorDisplayName("ワイルド オスカー・渡辺 温"), "オスカー・ワイルド・渡辺 温");
});

test("display formatting is narrow, leaves unrelated and multi-person source names intact", () => {
  assert.equal(formatAozoraAuthorDisplayName("芥川龍之介"), "芥川龍之介");
  assert.equal(formatAozoraAuthorDisplayName("ポー エドガー・アラン、芥川龍之介"), "エドガー・アラン・ポー、芥川龍之介");
  assert.equal(formatAozoraAuthorDisplayName(""), "");
  assert.equal(formatAozoraAuthorDisplayName(undefined), "");
});

test("catalog author values stay raw while main consumer surfaces format display text", async () => {
  const [create, final, book, preview, order, route] = await Promise.all([
    readFile(new URL("../app/create/page.tsx", import.meta.url), "utf8"),
    readFile(new URL("../app/final/page.tsx", import.meta.url), "utf8"),
    readFile(new URL("../app/book/page.tsx", import.meta.url), "utf8"),
    readFile(new URL("../app/preview/page.tsx", import.meta.url), "utf8"),
    readFile(new URL("../app/order/page.tsx", import.meta.url), "utf8"),
    readFile(new URL("../app/api/works/route.ts", import.meta.url), "utf8"),
  ]);
  for (const source of [create, final, book, preview, order]) {
    assert.match(source, /formatAozoraAuthorDisplayName/u);
  }
  assert.match(create, /author: work\.author/u, "the selected-work snapshot keeps the catalog value");
  assert.match(route, /author: work\.author/u, "catalog/API source data is not rewritten");
});
