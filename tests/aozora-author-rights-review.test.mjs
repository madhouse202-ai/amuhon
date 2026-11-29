import assert from "node:assert/strict";
import test from "node:test";

import {
  calculateAozoraAuthorSetSha256,
  createAozoraAuthorReviewChecklist,
  reviewAozoraAuthors,
  summarizeAozoraAuthorReviews,
} from "../lib/aozora-author-rights-review.ts";

function work(id, {
  authorId = "000148",
  authorName = "夏目 漱石",
  authorRole = "著者",
  workFlag = ["なし"],
  catalogPeopleFlags = ["なし"],
  personFlags = ["なし"],
  missingWork = 0,
  missingPeople = 0,
  contributorRows = 0,
} = {}) {
  const contributors = [{
    name: authorName,
    role: authorRole,
    reading: "なつめ そうせき",
    personIds: [authorId],
    copyrightFlags: personFlags,
    missingCopyrightFlagRows: 0,
  }];
  if (contributorRows) contributors.push({
    name: "田部 隆次",
    role: "翻訳者",
    reading: "たなべ りゅうじ",
    personIds: ["000001"],
    copyrightFlags: ["なし"],
    missingCopyrightFlagRows: 0,
  });
  return {
    id: String(id), title: `作品${id}`, titleReading: "さくひん", sortReading: "さくひん",
    author: authorName,
    cardUrl: `https://www.aozora.gr.jp/cards/000148/card${id}.html`,
    textUrl: `https://www.aozora.gr.jp/cards/000148/files/${id}_ruby_1.zip`,
    xhtmlUrl: `https://www.aozora.gr.jp/cards/000148/files/${id}_1.html`,
    contributors,
    sourceMetadata: { firstPublication: "", baseText: "底本", basePublisher: "出版社", inputter: "入力者", proofreader: "校正者" },
    workCopyrightFlags: workFlag,
    missingWorkCopyrightFlagRows: missingWork,
    catalogPersonCopyrightFlags: catalogPeopleFlags,
    missingPersonCopyrightFlagRows: missingPeople,
    incompleteContributorRows: 0,
    sourceMetadataConflicts: [], catalogIssues: [], catalogRowCount: 1,
  };
}

test("explicit person IDs resolve and official eligible single-author works are candidates only", () => {
  const result = reviewAozoraAuthors([{ name: "夏目漱石", personId: "000148" }], [work("799")]);
  assert.equal(result[0].resolution, "resolved");
  assert.equal(result[0].works[0].classification, "candidate");
  assert.deepEqual(summarizeAozoraAuthorReviews(result).map(({ publicWorkCount, candidateCount }) => ({ publicWorkCount, candidateCount })), [
    { publicWorkCount: 1, candidateCount: 1 },
  ]);
  assert.equal(createAozoraAuthorReviewChecklist(result)[0].decision, "unreviewed");
  assert.equal(createAozoraAuthorReviewChecklist(result)[0].reviewer, "");
});

test("a copyright-present work or person flag is excluded", () => {
  const result = reviewAozoraAuthors([{ name: "夏目 漱石", personId: "000148" }], [
    work("1", { workFlag: ["あり"] }),
    work("2", { personFlags: ["あり"], catalogPeopleFlags: ["あり"] }),
  ]);
  assert.deepEqual(result[0].works.map((entry) => entry.classification), ["excluded", "excluded"]);
});

test("unknown, missing, or conflicting official facts remain on hold", () => {
  const result = reviewAozoraAuthors([{ name: "夏目 漱石", personId: "000148" }], [
    work("1", { workFlag: ["不明"] }),
    work("2", { personFlags: [], missingPeople: 1 }),
    work("3", { workFlag: ["なし", "あり"] }),
    work("4", { missingWork: 1 }),
  ]);
  assert.deepEqual(result[0].works.map((entry) => entry.classification), ["hold", "hold", "excluded", "hold"]);
});

test("translator and multi-contributor works are not candidates for an author cohort", () => {
  const result = reviewAozoraAuthors([{ name: "夏目 漱石", personId: "000148" }], [
    work("1", { authorRole: "翻訳者" }),
    work("2", { contributorRows: 1 }),
  ]);
  assert.deepEqual(result[0].works.map((entry) => entry.classification), ["hold", "hold"]);
});

test("duplicate work IDs count once per author and name resolution does not merge ambiguous people", () => {
  const duplicate = work("799");
  const result = reviewAozoraAuthors([{ name: "夏目 漱石" }], [duplicate, { ...duplicate }]);
  assert.equal(result[0].resolution, "resolved");
  assert.equal(result[0].works.length, 1);

  const ambiguous = reviewAozoraAuthors([{ name: "同姓同名" }], [
    work("1", { authorId: "000001", authorName: "同姓同名" }),
    work("2", { authorId: "000002", authorName: "同姓同名" }),
  ]);
  assert.equal(ambiguous[0].resolution, "ambiguous_name");
  assert.equal(ambiguous[0].personId, null);
  assert.equal(ambiguous[0].works.length, 0);
});

test("a supplied person ID must match the official name", () => {
  const result = reviewAozoraAuthors([{ name: "別人", personId: "000148" }], [work("799")]);
  assert.equal(result[0].resolution, "name_id_mismatch");
  assert.equal(result[0].works.length, 0);
});

test("31 writer cohorts can be reviewed without a 50-work approval batch", () => {
  const inputs = Array.from({ length: 31 }, (_, index) => ({ name: `作家${index}`, personId: String(index + 1).padStart(6, "0") }));
  const catalog = inputs.map((input, index) => work(String(index + 1), {
    authorId: input.personId,
    authorName: input.name,
  }));
  const result = reviewAozoraAuthors(inputs, catalog);
  assert.equal(result.length, 31);
  assert.ok(result.every((author) => author.resolution === "resolved" && author.works.length === 1));
  assert.equal(calculateAozoraAuthorSetSha256(result), calculateAozoraAuthorSetSha256(result));
});

test("duplicate author identities and malformed input fail closed", () => {
  assert.throws(() => reviewAozoraAuthors([
    { name: "夏目 漱石", personId: "000148" },
    { name: "夏目漱石", personId: "000148" },
  ], [work("799")]), /authors_input_duplicate|authors_person_id_duplicate/);
  assert.throws(() => reviewAozoraAuthors([], []), /authors_input_invalid/);
});
