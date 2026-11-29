import assert from "node:assert/strict";
import test from "node:test";
import {
  buildAozoraAuthorSearchIndex,
  findAozoraAuthorIdsForQuery,
  normalizeAozoraPersonId,
  normalizeAuthorSearchTerm,
} from "../lib/aozora-author-search.ts";

test("author query normalization applies compatibility folding, space removal, and kana unification", () => {
  assert.equal(normalizeAuthorSearchTerm(" 芥川　竜之介 "), "芥川竜之介");
  assert.equal(normalizeAuthorSearchTerm("アクタガワ　リュウノスケ"), "あくたがわりゅうのすけ");
  assert.equal(normalizeAuthorSearchTerm("Ａｏｚｏｒａ"), "aozora");
  assert.equal(normalizeAozoraPersonId("879"), "000879");
  assert.equal(normalizeAozoraPersonId("00x879"), null);
});

test("official author names, readings, and aliases map to stable person IDs only", () => {
  const index = buildAozoraAuthorSearchIndex([
    { contributors: [{ name: "芥川 竜之介", role: "著者", reading: "あくたがわ りゅうのすけ", personIds: ["000879"] }] },
    { contributors: [{ name: "田部 隆次", role: "翻訳者", reading: "たべ りゅうじ", personIds: ["000312"] }] },
  ], [
    { personId: "000879", aliases: ["芥川龍之介"], readings: ["あくたがわりゅうのすけ"] },
  ]);

  assert.deepEqual([...findAozoraAuthorIdsForQuery(index, "芥川龍之介")], ["000879"]);
  assert.deepEqual([...findAozoraAuthorIdsForQuery(index, "アクタガワリュウノスケ")], ["000879"]);
  assert.deepEqual([...findAozoraAuthorIdsForQuery(index, "田部隆次")], [], "translator identities are not indexed as authors");
});

test("duplicate aliases preserve all matching IDs instead of selecting one", () => {
  const index = buildAozoraAuthorSearchIndex([], [
    { personId: "000001", aliases: ["同じ別名"], readings: [] },
    { personId: "000002", aliases: ["同じ別名"], readings: [] },
  ]);

  assert.deepEqual([...findAozoraAuthorIdsForQuery(index, "同じ別名")].sort(), ["000001", "000002"]);
});
