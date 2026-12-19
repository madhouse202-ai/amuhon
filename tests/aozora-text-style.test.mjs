import assert from "node:assert/strict";
import test from "node:test";
import { buildAozoraRightsCatalogFromCsv } from "../lib/aozora-edition.ts";

function csvCell(value) {
  return `"${String(value).replaceAll('"', '""')}"`;
}

test("official catalog text style is passed through exactly and remains unknown when absent or conflicting", () => {
  const header = ["作品ID", "作品名", "図書カードURL", "テキストファイルURL", "XHTMLファイルURL", "文字遣い種別", "姓", "名", "役割フラグ"];
  const rows = [
    ["882", "アッシャー家の崩壊", "https://www.aozora.gr.jp/cards/000094/card882.html", "https://www.aozora.gr.jp/cards/000094/files/882_20930.txt", "https://www.aozora.gr.jp/cards/000094/files/882_20930.html", "新字新仮名", "ポー", "", "著者"],
    ["47129", "ディカーニカ近郷夜話　後篇", "https://www.aozora.gr.jp/cards/000118/card47129.html", "https://www.aozora.gr.jp/cards/000118/files/47129_28341.txt", "https://www.aozora.gr.jp/cards/000118/files/47129_28341.html", "新字旧仮名", "ゴーゴリ", "", "著者"],
    ["9", "文字遣い不明", "https://www.aozora.gr.jp/cards/000001/card9.html", "https://www.aozora.gr.jp/cards/000001/files/9_0.txt", "https://www.aozora.gr.jp/cards/000001/files/9_0.html", "", "作者", "", "著者"],
    ["10", "文字遣い矛盾", "https://www.aozora.gr.jp/cards/000001/card10.html", "https://www.aozora.gr.jp/cards/000001/files/10_0.txt", "https://www.aozora.gr.jp/cards/000001/files/10_0.html", "旧字旧仮名", "作者", "", "著者"],
    ["10", "文字遣い矛盾", "https://www.aozora.gr.jp/cards/000001/card10.html", "https://www.aozora.gr.jp/cards/000001/files/10_0.txt", "https://www.aozora.gr.jp/cards/000001/files/10_0.html", "新字新仮名", "共著者", "", "著者"],
  ];
  const catalog = buildAozoraRightsCatalogFromCsv([
    header.map(csvCell).join(","),
    ...rows.map((row) => row.map(csvCell).join(",")),
  ].join("\n"));
  const byId = new Map(catalog.map((work) => [work.id, work]));
  assert.equal(byId.get("882")?.textStyle, "新字新仮名");
  assert.equal(byId.get("47129")?.textStyle, "新字旧仮名");
  assert.equal(byId.get("9")?.textStyle, undefined);
  assert.equal(byId.get("10")?.textStyle, undefined, "conflicting catalog rows are shown as unknown");
});
