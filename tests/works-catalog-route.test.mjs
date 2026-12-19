import assert from "node:assert/strict";
import test from "node:test";
import JSZip from "jszip";
import { GET } from "../app/api/works/route.ts";
import { classifyAozoraCommercialRights } from "../lib/aozora-commercial-rights.ts";
import { resolveAozoraRightsCatalog } from "../lib/aozora-edition.ts";
import { CURRENT_AOZORA_RIGHTS_POLICY, calculateAozoraRightsWorkFactsSha256 } from "../lib/aozora-rights-policy.ts";

function csvCell(value) {
  return `"${String(value).replaceAll('"', '""')}"`;
}

test("catalog shelves use existing work metadata and preserve exact author pagination and search", async () => {
  const rows = [
    ["0001", "鼻", "芥川", "竜之介", "著者", "あくたがわ", "りゅうのすけ"],
    ["0002", "羅生門", "芥川", "竜之介", "著者", "あくたがわ", "りゅうのすけ"],
    ["0003", "芋粥", "芥川", "竜之介", "著者", "あくたがわ", "りゅうのすけ"],
    ["0004", "銀河鉄道の夜", "宮沢", "賢治", "著者", "みやざわ", "けんじ"],
    ["0005", "注文の多い料理店", "宮沢", "賢治", "著者", "みやざわ", "けんじ"],
    ["0006", "春の短い話", "", "", "著者", "", ""],
    ["0007", "おしどり", "小泉", "八雲", "著者", "こいずみ", "やくも"],
    ["0007", "おしどり", "田部", "隆次", "翻訳者", "たべ", "りゅうじ"],
    ["0008", "未分類の本", "架空", "作者", "著者", "", "", "", ""],
    ["0010", "舞姫", "森", "鴎外", "著者", "もり", "おうがい", "まいひめ", "まいひめ"],
  ];
  for (let index = 0; index < 52; index += 1) {
    rows.push([`1${String(index).padStart(4, "0")}`, `作品${String(index).padStart(2, "0")}`, "あ作者", String(index), "著者", "あ", "さくしゃ", `あ作品${index}`, `あさくひん${index}`]);
  }
  rows.push(["9999", "桃太郎", "茂木", "一郎", "著者", "もぎ", "いちろう", "ももたろう", "ももたろう"]);
  const header = ["作品ID", "作品名", "姓", "名", "人物ID", "役割フラグ", "姓読み", "名読み", "作品名読み", "ソート用読み", "作品著作権フラグ", "人物著作権フラグ", "図書カードURL", "テキストファイルURL", "XHTMLファイルURL", "文字遣い種別"];
  const csv = [
    header.map(csvCell).join(","),
    ...rows.map(([id, title, lastName, firstName, role, lastNameReading, firstNameReading, titleReading = "", sortReading = ""]) => {
      const personId = ({ "芥川": "000879", "宮沢": "000081", "小泉": "000311", "田部": "000312", "架空": "000998", "茂木": "000999", "森": "000129" })[lastName] ??
        (lastName === "あ作者" ? String(Number(id) + 100000).padStart(6, "0") : "");
      return [
      id, title, lastName, firstName, personId, role, lastNameReading, firstNameReading, titleReading, sortReading, "なし", "なし",
      `https://www.aozora.gr.jp/cards/${id}/card${id}.html`,
      `https://www.aozora.gr.jp/cards/${id}/files/${id}_0.txt`,
      `https://www.aozora.gr.jp/cards/${id}/files/${id}_0.html`,
      id === "0008" ? "" : "新字新仮名",
      ].map(csvCell).join(",");
    }),
  ].join("\n");
  const archive = new JSZip();
  archive.file("catalog.csv", csv);
  const catalogZip = await archive.generateAsync({ type: "uint8array" });
  const originalFetch = globalThis.fetch;
  const originalPolicy = structuredClone(CURRENT_AOZORA_RIGHTS_POLICY);
  const envKeys = ["SUPABASE_URL", "SUPABASE_SECRET_KEY"];
  const originalEnv = Object.fromEntries(envKeys.map((key) => [key, process.env[key]]));
  let catalogFetchCount = 0;
  let rpcFetchCount = 0;
  let cohortRpcReady = true;
  let approvedScope = [];

  Object.assign(CURRENT_AOZORA_RIGHTS_POLICY, {
    status: "active",
    legalReviewStatus: "confirmed",
    approvedBy: "合成テスト運営者",
    approvedAt: "2026-11-20T10:00:00+09:00",
    legalReviewedBy: "合成テスト確認者",
    legalReviewedAt: "2026-11-20T09:00:00+09:00",
    legalReviewEvidence: "合成テスト専用の記録。実際の法務承認ではない。",
  });
  process.env.SUPABASE_URL = "https://project.test";
  process.env.SUPABASE_SECRET_KEY = "sb_secret_mock_only";

  globalThis.fetch = async (input, init) => {
    const url = String(input);
    if (url === "https://project.test/rest/v1/rpc/get_amuhon_aozora_sellable_work_facts_v1") {
      rpcFetchCount += 1;
      return Response.json({ ready: true, works: approvedScope });
    }
    if (url === "https://project.test/rest/v1/rpc/get_amuhon_aozora_author_cohort_sellable_work_facts_v1") {
      rpcFetchCount += 1;
      if (!cohortRpcReady) return Response.json({ ready: false, works: [] });
      const args = JSON.parse(String(init?.body ?? "{}"));
      const work = args.p_works?.find((item) => item.id === "9999");
      return Response.json({ ready: true, works: work ? [{ workId: work.id, factsSha256: work.catalogRights.workFactsSha256 }] : [] });
    }
    assert.equal(url, "https://www.aozora.gr.jp/index_pages/list_person_all_extended_utf8.zip");
    catalogFetchCount += 1;
    return new Response(catalogZip, { status: 200 });
  };

  try {
    const snapshot = await resolveAozoraRightsCatalog(globalThis.fetch, true);
    approvedScope = snapshot.works.filter((work) => work.id !== "9999")
      .map((work) => ({ workId: work.id, factsSha256: calculateAozoraRightsWorkFactsSha256(work) }));
    assert.ok(snapshot.works.some((work) => classifyAozoraCommercialRights(work).classification === "A"));
    const discoveryResponse = await GET(new Request("http://localhost/api/works?browse=discover"));
    assert.equal(discoveryResponse.status, 200);
    const discovery = await discoveryResponse.json();
    assert.equal(discovery.authors.length, 12, "author shelf remains capped");
    assert.ok(discovery.authors.every((shelf) => shelf.workCount >= 1));
    assert.ok(discovery.authors.every((shelf) => shelf.sampleTitles.length > 0 && shelf.sampleTitles.length <= 2));
    assert.equal(discovery.works.length, 24, "discovery sends only a bounded random shelf");
    assert.equal(new Set(discovery.works.map((work) => work.id)).size, discovery.works.length);
    assert.ok(discovery.works.every((work) => rows.some(([id]) => id === work.id)));
    assert.ok(discovery.works.filter((work) => work.id !== "0008").every((work) => work.textStyle === "新字新仮名"));
    const unapprovedContributorWork = await GET(new Request("http://localhost/api/works?q=%E3%81%8A%E3%81%97%E3%81%A9%E3%82%8A"));
    assert.deepEqual((await unapprovedContributorWork.json()).works, [], "a work outside the approved single-author scope stays hidden");

    const pageResponse = await GET(new Request("http://localhost/api/works?browse=author&personId=000879&offset=0"));
    const authorPage = await pageResponse.json();
    assert.equal(pageResponse.status, 200);
    assert.equal(authorPage.total, 3);
    assert.equal(authorPage.nextOffset, 3);
    assert.equal(authorPage.hasMore, false);
    assert.equal(authorPage.personId, "000879");
    assert.equal(authorPage.author, "芥川 竜之介");
    assert.deepEqual(authorPage.works.map((work) => work.title), ["鼻", "羅生門", "芋粥"]);

    for (const spelling of ["芥川龍之介", "芥川竜之介", "あくたがわりゅうのすけ", "アクタガワリュウノスケ", "芥川 竜之介"]) {
      const aliasSearch = await GET(new Request(`http://localhost/api/works?q=${encodeURIComponent(spelling)}`));
      assert.deepEqual((await aliasSearch.json()).works.map((work) => work.id), ["0001", "0002", "0003"], spelling);
    }
    for (const spelling of ["森鴎外", "森鷗外", "もりおうがい"]) {
      const aliasSearch = await GET(new Request(`http://localhost/api/works?q=${encodeURIComponent(spelling)}`));
      assert.ok((await aliasSearch.json()).works.some((work) => work.id === "0010"), spelling);
    }
    const legacyAuthorName = await GET(new Request(`http://localhost/api/works?browse=author&author=${encodeURIComponent("芥川龍之介")}`));
    assert.equal((await legacyAuthorName.json()).personId, "000879", "legacy exact-name lookup resolves through a unique official person ID");

    const authorListResponse = await GET(new Request("http://localhost/api/works?browse=authors&offset=0"));
    const authorList = await authorListResponse.json();
    assert.equal(authorListResponse.status, 200);
    assert.equal(authorList.authors.some((entry) => entry.author === "田部 隆次"), false, "translators are not exposed as authors");
    assert.equal(authorList.authors.length, 50);
    assert.ok(authorList.availableLetters.includes("あ"));
    assert.ok(authorList.availableLetters.includes("も"));
    assert.equal(authorList.authors.some((entry) => entry.author === "茂木 一郎"), false, "the later author is beyond the first page");
    const unindexedAuthorPage = await GET(new Request("http://localhost/api/works?browse=authors&offset=56"));
    assert.equal((await unindexedAuthorPage.json()).authors[0]?.author, "架空 作者", "entries without CSV readings remain available in All");
    const authorByKanaResponse = await GET(new Request("http://localhost/api/works?browse=authors&letter=%E3%82%82&offset=0"));
    const authorByKana = await authorByKanaResponse.json();
    assert.equal(authorByKanaResponse.status, 200);
    assert.ok(authorByKana.authors.some((entry) => entry.author === "茂木 一郎"), "kana index jumps to an author beyond the unloaded page");
    assert.ok(authorByKana.authors.some((entry) => entry.personId === "000129"), "the official person ID is available on author entries");
    assert.equal(authorByKana.total, 2);

    const workListResponse = await GET(new Request("http://localhost/api/works?browse=works&offset=0"));
    const workList = await workListResponse.json();
    assert.equal(workList.works.length, 40);
    assert.equal(workList.works.some((work) => work.id === "9999"), false, "the later work is beyond the first page");
    assert.ok(workList.availableLetters.includes("も"));
    const workByKanaResponse = await GET(new Request("http://localhost/api/works?browse=works&letter=%E3%82%82&offset=0"));
    const workByKana = await workByKanaResponse.json();
    assert.equal(workByKanaResponse.status, 200);
    assert.deepEqual(workByKana.works.map((work) => work.id), ["9999"], "kana index jumps to a work beyond the unloaded page");
    assert.equal(workByKana.total, 1);
    assert.equal((await GET(new Request("http://localhost/api/works?browse=works&letter=%E3%82%94"))).status, 400);

    const miyazawaAuthorResponse = await GET(new Request("http://localhost/api/works?browse=author&personId=000081&offset=0"));
    const miyazawaAuthor = await miyazawaAuthorResponse.json();
    assert.deepEqual(miyazawaAuthor.works.map((work) => work.title), ["銀河鉄道の夜", "注文の多い料理店"]);

    const otherShelfResponse = await GET(new Request("http://localhost/api/works?browse=discover&exclude=0001"));
    const otherShelf = await otherShelfResponse.json();
    assert.equal(otherShelfResponse.status, 200);
    assert.equal(otherShelf.works.some((work) => work.id === "0001"), false);
    assert.equal(new Set(otherShelf.works.map((work) => work.id)).size, otherShelf.works.length);

    const exhaustedShelfResponse = await GET(new Request("http://localhost/api/works?browse=discover&exclude=0001%2C0002%2C0003%2C0004%2C0005%2C0006%2C0007"));
    const exhaustedShelf = await exhaustedShelfResponse.json();
    assert.equal(exhaustedShelfResponse.status, 200);
    assert.equal(new Set(exhaustedShelf.works.map((work) => work.id)).size, exhaustedShelf.works.length);

    const searchResponse = await GET(new Request("http://localhost/api/works?q=%E7%BE%85%E7%94%9F%E9%96%80"));
    const search = await searchResponse.json();
    assert.equal(searchResponse.status, 200);
    assert.deepEqual(search.works.map((work) => work.title), ["羅生門"]);

    const cohortOnlySearch = await GET(new Request("http://localhost/api/works?q=%E6%A1%83%E5%A4%AA%E9%83%8E"));
    assert.equal(cohortOnlySearch.status, 200);
    assert.deepEqual((await cohortOnlySearch.json()).works.map((work) => work.id), ["9999"],
      "a currently eligible cohort work is merged with the legacy explicit scope");

    cohortRpcReady = false;
    const cohortLookupFailure = await GET(new Request("http://localhost/api/works?browse=discover"));
    assert.equal(cohortLookupFailure.status, 500, "a cohort lookup failure does not fall back to stale cached browse data");
    cohortRpcReady = true;

    const invalidAuthorResponse = await GET(new Request("http://localhost/api/works?browse=author&author=x&offset=-1"));
    assert.equal(invalidAuthorResponse.status, 400);
    assert.equal(catalogFetchCount, 1, "the official catalog is fetched once and reused");
    assert.ok(rpcFetchCount > 1, "every public request consults the mocked approved rights scope");
  } finally {
    globalThis.fetch = originalFetch;
    Object.assign(CURRENT_AOZORA_RIGHTS_POLICY, originalPolicy);
    for (const key of envKeys) {
      if (originalEnv[key] === undefined) delete process.env[key];
      else process.env[key] = originalEnv[key];
    }
  }
});
