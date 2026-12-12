import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { buildAozoraRightsCatalogFromCsv } from "../lib/aozora-edition.ts";
import { classifyAozoraCommercialRights } from "../lib/aozora-commercial-rights.ts";
import {
  buildRightsLedgerMainRow,
  buildRightsLedgerTechnicalRow,
  RIGHTS_LEDGER_WORK_HEADERS,
} from "./rights-ledger-workbook-rows.mjs";

const root = process.cwd();
const source = path.join(root, ".local-assets", "rights-ledger-v2-20261212", "xlsx-data");
const target = path.join(root, ".local-assets", "rights-ledger-v3-20261212", "xlsx-data");
const output = path.join(root, "outputs", "rights-ledger-v3-20261212");
const acquired = "2026/12/11";
const authorRoles = new Set(["著者", "作者", "原著者"]);
await mkdir(target, { recursive: true });
await mkdir(output, { recursive: true });

const readJsonl = async (file) => (await readFile(path.join(source, file), "utf8")).trimEnd()
  .split(/\r?\n/).filter(Boolean).map((line) => JSON.parse(line));
const writeJsonl = (file, rows) => writeFile(path.join(target, file), rows.map((row) => JSON.stringify(row)).join("\n") + "\n", "utf8");
const [works, relations, authors, initial, priorManifest] = await Promise.all([
  readJsonl("works.jsonl"), readJsonl("relations.jsonl"), readJsonl("authors.jsonl"), readJsonl("initial30.jsonl"),
  readFile(path.join(source, "manifest.json"), "utf8").then(JSON.parse),
]);
const officialCsv = await readFile(path.join(root, ".local-assets", "rights-ledger-20261211", "source", "list_person_all_extended_utf8.csv"), "utf8");
const catalogById = new Map(buildAozoraRightsCatalogFromCsv(officialCsv).map((work) => [work.id, work]));

const partiesByWork = new Map();
for (const row of relations) {
  const entry = { workId: row[0], title: row[1], personId: row[2], name: row[3], role: row[4], birth: row[5], death: row[6], flag: row[7], rowCount: Number(row[8]) || 1 };
  if (!partiesByWork.has(entry.workId)) partiesByWork.set(entry.workId, []);
  partiesByWork.get(entry.workId).push(entry);
}
const initialOldById = new Map(initial.map((row) => [row[0], row[3]]));
const uniq = (items) => [...new Set(items.filter((item) => item !== "" && item != null))];
const officialCounts = { "著作権あり": 0, "著作権なし": 0, "不明": 0 };
const rightsCounts = { A: 0, B: 0, C: 0 };
const techCounts = { "製本可能": 0, "要対応": 0, "未確認": 0 };
const translation = { total: 0, A: 0, B: 0, C: 0, translatorPairs: { "あり": 0, "なし": 0, "不明": 0 } };
const authorFlagPairs = { "あり": 0, "なし": 0, "不明": 0 };
const coauthored = { total: 0, A: 0, B: 0, C: 0 };
const oldCross = { A: { A: 0, B: 0, C: 0 }, B: { A: 0, B: 0, C: 0 }, C: { A: 0, B: 0, C: 0 } };
const oldTotals = { A: 0, B: 0, C: 0 };
const people = new Set();
const authorPeople = new Set();
const workModels = [];
const workById = new Map();
let otherRoleWorks = 0;

function classify(catalogWork) {
  const result = classifyAozoraCommercialRights(catalogWork);
  const official = catalogWork.workCopyrightFlags.length === 1 && catalogWork.workCopyrightFlags[0] === "あり" ? "著作権あり" :
    catalogWork.workCopyrightFlags.length === 1 && catalogWork.workCopyrightFlags[0] === "なし" ? "著作権なし" : "不明";
  const reason = result.classification === "A"
    ? "作品および全関係者の公式著作権フラグが欠落・矛盾なく「なし」で、人物・役割を特定できています。機械判定上の利用可能候補であり、正式な販売承認ではありません。"
    : result.classification === "C"
      ? "作品または少なくとも一人の関係者に「著作権あり」の公式フラグがあり、対象利用を許す根拠が確認されていません。"
      : "権利フラグ、関係者、役割または作品識別情報に欠落・未知・矛盾があるため、運営者の確認が必要です。";
  return { official, code: result.classification, reason };
}
function flagsDisplay(parties) {
  return parties.map((party) => (party.role || "役割不明") + ": " + (party.flag || "不明")).join("／") || "不明（公式CSVに関係者情報なし）";
}
function otherPartiesDisplay(parties) {
  const byPerson = new Map();
  for (const party of parties) {
    const key = party.personId || party.name + ":" + party.role;
    const value = byPerson.get(key) || { name: party.name, roles: new Set(), flags: new Set() };
    value.roles.add(party.role);
    value.flags.add(party.flag || "不明");
    byPerson.set(key, value);
  }
  return [...byPerson.values()].filter((person) => [...person.roles].some((role) => !authorRoles.has(role)))
    .map((person) => [...person.roles].sort().join("・") + ": " + (person.name || "不明") + "（人物フラグ " + uniq([...person.flags]).join("／") + "）")
    .join(" ／ ") || "該当なし";
}

for (const row of works) {
  const [workId, title, author, death, , workFlag, , , , , tech, techReason, , , , , baseInfo, , notes] = row;
  const catalogWork = catalogById.get(workId);
  const parties = partiesByWork.get(workId) || [];
  for (const party of parties) {
    if (party.personId) people.add(party.personId);
    if (party.personId && authorRoles.has(party.role)) authorPeople.add(party.personId);
  }
  const classified = classify(catalogWork);
  rightsCounts[classified.code] += 1;
  officialCounts[classified.official] += 1;
  const technical = tech === "要対応" ? "要対応" : "未確認";
  techCounts[technical] += 1;
  const authorsOnWork = new Set(parties.filter((party) => party.personId && authorRoles.has(party.role)).map((party) => party.personId));
  const isTranslation = parties.some((party) => party.role === "翻訳者");
  const isCoauthored = authorsOnWork.size > 1;
  const hasOtherRole = parties.some((party) => !authorRoles.has(party.role) && party.role !== "翻訳者");
  if (isTranslation) {
    translation.total += 1;
    translation[classified.code] += 1;
    for (const party of parties.filter((item) => item.role === "翻訳者")) {
      const flag = ["あり", "なし"].includes(party.flag) ? party.flag : "不明";
      translation.translatorPairs[flag] += 1;
    }
  }
  for (const party of parties.filter((item) => authorRoles.has(item.role))) {
    const flag = ["あり", "なし"].includes(party.flag) ? party.flag : "不明";
    authorFlagPairs[flag] += 1;
  }
  if (isCoauthored) { coauthored.total += 1; coauthored[classified.code] += 1; }
  if (hasOtherRole) otherRoleWorks += 1;
  const old = ["A", "B", "C"].includes(row[19]) ? row[19] : initialOldById.get(workId);
  if (old && oldCross[old]) oldCross[old][classified.code] += 1;
  const originalFlag = workFlag || "不明";
  const mainRow = buildRightsLedgerMainRow({
    workId, title, author, authorDeathDate:death, relatedPeople:otherPartiesDisplay(parties),
    workCopyrightFlag:originalFlag, personCopyrightFlags:flagsDisplay(parties),
    officialClassification:classified.official, automaticClass:classified.code, automaticReason:classified.reason,
    technicalStatus:technical, technicalReason:techReason, oldClassification:old,
    cardUrl:catalogWork?.cardUrl || "不明", textUrl:catalogWork?.textUrl || "不明",
    xhtmlUrl:catalogWork?.xhtmlUrl || "不明", baseInformation:baseInfo || "不明（公式CSVに底本情報なし）",
    firstPublication:catalogWork?.sourceMetadata.firstPublication || "不明",
    inputter:catalogWork?.sourceMetadata.inputter || "不明",
    proofreader:catalogWork?.sourceMetadata.proofreader || "不明", acquiredDate:acquired,
    notes:notes || "公式CSVに基づく判定案です。第三者素材・採用本文版・販売承認は別途確認が必要です。",
  });
  const model = { workId, mainRow, parties, classCode: classified.code, official: classified.official, technical, old, isTranslation, isCoauthored };
  workModels.push(model);
  workById.set(workId, model);
}
for (const row of initial) if (oldTotals[row[3]] !== undefined) oldTotals[row[3]] += 1;
if (workModels.length !== 17840 || relations.length !== 19502 || people.size !== 1335 || authorPeople.size !== 1234) {
  throw new Error("Official CSV aggregate counts do not match the accepted source summary.");
}

const newRelations = relations.map((row) => {
  const work = workById.get(row[0]);
  return [row[0], row[1], row[2], row[3], row[4], row[5], row[6], row[7], row[8], work?.official || "不明", work?.classCode || "B", work?.mainRow[9] || "判定理由なし", acquired];
});
const authorWorks = new Map();
for (const work of workModels) for (const party of work.parties.filter((entry) => entry.personId && authorRoles.has(entry.role))) {
  const stats = authorWorks.get(party.personId) || { ids: new Set(), A: 0, B: 0, C: 0 };
  if (!stats.ids.has(work.workId)) { stats.ids.add(work.workId); stats[work.classCode] += 1; }
  authorWorks.set(party.personId, stats);
}
const newAuthors = authors.map((row) => {
  const stats = authorWorks.get(row[0]) || { ids: new Set(), A: 0, B: 0, C: 0 };
  return [row[0], row[1], row[2], row[3], stats.ids.size, row[5], row[6], row[7], stats.A, stats.B, stats.C, row[11]];
});
const reviewRows = workModels.filter((work) => work.classCode === "B").map((work) => {
  const row = work.mainRow; return [row[0],row[1],row[2],row[5],row[6],row[8],row[9],row[17],row[20],row[25]];
});
const unavailableRows = workModels.filter((work) => work.classCode === "C").map((work) => {
  const row = work.mainRow; return [row[0],row[1],row[2],row[5],row[6],row[8],row[9],row[17],row[20],row[25]];
});
const technicalRows = workModels.filter((work) => work.technical === "要対応").map((work) => {
  return buildRightsLedgerTechnicalRow(work.mainRow);
});
const initialRows = initial.map((old) => {
  const work = workById.get(old[0]);
  if (!work) return old;
  return [old[0],old[1],old[2],old[3],work.classCode,work.official,work.technical,"未公開",
    work.old === work.classCode ? "一致" : "旧" + old[3] + " → 新" + work.classCode,work.mainRow[9]];
});

const dashboard = Array.from({ length: 58 }, () => Array(5).fill(null));
const put = (row, values) => values.forEach((value, column) => { dashboard[row - 1][column] = value; });
put(2, ["編む本・全作品権利台帳 v3"]);
put(3, ["2026年12月11日取得の青空文庫公式拡充CSVを作品ID単位に集約。判定案の閲覧資料であり、販売承認や公開指示ではありません。"]);
[
  [5,["基本集計","件数・値","定義・注意"]],
  [6,["公式CSV行数",19502,"同一作品に複数関係者行を含む原データ"]],
  [7,["作品数（作品ID単位）",17840,"作品ID単位で集約"]],
  [8,["人物数（人物ID単位）",people.size,"著者・翻訳者・校訂者・編者等を含む"]],
  [9,["作家数（著者役割）",authorPeople.size,"著者・作者・原著者の一意人物ID"]],
  [10,["関係者行数",relations.length,"作品・人物・役割単位"]],
  [11,["初期30作家の比較対象",initial.length,"旧分類は比較情報"]],
  [12,["公式データ取得日",acquired,"公式CSV原本は変更せず保持"]],
  [13,["正式販売承認",0,"stagingの既存承認記録は0件。新台帳は全件未承認"]],
  [14,["公開中",0,"既存scope/memberは0件。台帳への登録で公開されません"]],
  [16,["青空文庫公式分類","件数","作品フラグを作品ID単位に集約"]],
  [17,["著作権あり",officialCounts["著作権あり"],"人物フラグは別列で個別保持"]],
  [18,["著作権なし",officialCounts["著作権なし"],"人物フラグは別列で個別保持"]],
  [19,["不明",officialCounts["不明"],"欠落・矛盾・未知は不明"]],
  [21,["編む本の新A/B/C判定案","件数","機械分類。正式承認ではありません"]],
  [22,["A：利用可能候補",rightsCounts.A,"全作品・全関係者フラグなし"]],
  [23,["B：要確認",rightsCounts.B,"欠落・未知・矛盾。共著/翻訳やURL不備だけではBにしない"]],
  [24,["C：現時点で利用許諾なし",rightsCounts.C,"フラグあり・許諾根拠未確認"]],
  [26,["技術的な利用可否","件数","権利分類とは独立"]],
  [27,["製本可能",techCounts["製本可能"],"本文版固定・PDF生成まで確認した全作品はありません"]],
  [28,["要対応",techCounts["要対応"],"URL欠落・不一致等"]],
  [29,["未確認",techCounts["未確認"],"本文取得・版固定・製本試験は未実施"]],
  [31,["正式承認状態","件数","現行共通基準はdraft / unconfirmed"]],
  [32,["未承認",17840,"全件を未承認で登録"]],
  [33,["承認済み",0,"共通基準の法務確認・運営承認前"]],
  [34,["承認停止",0,"停止は追記型イベントで別管理"]],
  [36,["サービス公開状態","件数","権利承認と公開は別管理"]],
  [37,["未公開",17840,"公開操作なし"]],
  [38,["公開中",0,"現行scope/member 0件"]],
  [39,["停止中",0,"停止イベント0件"]],
  [41,["翻訳作品の判定案","件数","翻訳者の権利フラグも判定に反映"]],
  [42,["翻訳作品合計",translation.total,"翻訳者役割を持つ作品"]],
  [43,["翻訳作品 A/B/C",translation.A+" / "+translation.B+" / "+translation.C,"役割だけでB/Cにはしない"]],
  [44,["翻訳者フラグ", "あり "+translation.translatorPairs["あり"]+" ／ なし "+translation.translatorPairs["なし"]+" ／ 不明 "+translation.translatorPairs["不明"],"人物単位・関係者一覧を参照"]],
  [45,["原作者・著者フラグ", "あり "+authorFlagPairs["あり"]+" ／ なし "+authorFlagPairs["なし"]+" ／ 不明 "+authorFlagPairs["不明"],"作品単位ではなく関係者行の集計"]],
  [46,["共著・その他の関係者","件数","定義"]],
  [47,["共著作品合計",coauthored.total,"異なる著者人物IDが2名以上"]],
  [48,["共著作品 A/B/C",coauthored.A+" / "+coauthored.B+" / "+coauthored.C,"役割だけで利用不可にしない"]],
  [49,["その他関係者がいる作品",otherRoleWorks,"著者・翻訳者以外の役割"]],
  [51,["出典・確認範囲","値","説明"]],
  [52,["公式CSV取得元","https://www.aozora.gr.jp/index_pages/list_person_all_extended_utf8.zip","2026年12月11日取得"]],
  [53,["青空文庫の取り扱い規準","https://www.aozora.gr.jp/guide/kijyunn.html","利用条件・出典表示の確認"]],
  [54,["stagingの台帳状態","承認0・公開scope/member0・停止履歴0","正式な販売承認・公開状態は別管理"]],
  [55,["この台帳の用途","閲覧・運営確認用","機械判定は法的判断や販売承認ではありません"]],
].forEach(([row, values]) => put(row, values));

const criteriaRows = [
  ["青空文庫公式分類","著作権あり／著作権なし／不明","作品著作権フラグを作品ID単位で集約。欠落・矛盾は不明。","公式拡充CSV"],
  ["新A","利用可能候補","作品と全関係者のフラグが『なし』。正式承認ではない。","公式拡充CSV"],
  ["新B","要確認","権利フラグ・関係者・役割・作品識別情報に欠落・未知・矛盾。","公式拡充CSV"],
  ["新C","現時点で利用許諾なし","著作権ありフラグがあり、対象利用の許諾根拠なし。","公式拡充CSV"],
  ["共著・翻訳","独立分類条件ではない","役割だけでB/Cにせず、各関係者フラグを評価。","権利関係者一覧"],
  ["技術判定","製本可能／要対応／未確認","URL・本文取得・採用版固定・PDF生成を権利分類から分離。","技術的要対応作品"],
  ["正式承認","承認済み／未承認／承認停止","法務・運営の共通基準有効化前は未承認。","Supabase policy registry"],
  ["公開状態","公開中／未公開／停止中","基準の有効化だけでは公開しない。公開と停止は別履歴。","Supabase publication / stop events"],
  ["再確認","カタログ・本文版の変更で再確認","運営判断は取込版・権利事実に紐づき、変更後は古い判断をstale扱い。","権利イベント履歴"],
  ["CSVだけでは判断不可","第三者素材、契約、採用本文版、実際の製本可否","必要な根拠や技術試験を別途記録。","https://www.aozora.gr.jp/guide/kijyunn.html"],
];
const changelogRows = [
  ["2026/12/12","v3","判定基準","全作品にA/B/Cと独立の公式分類・技術・承認・公開欄を作成。","2026/12/11公式拡充CSVと旧審査資料","閲覧用案。販売承認・公開状態は未変更。"],
  ["2026/12/12","v3","関係者表示","作品一覧の翻訳者・関係者表示を公式関係行から全件再構築。","公式CSVの関係者行","元CSV原本は変更せず。"],
  ["2026/12/12","v3","Supabase連携","公式CSVを版管理し、個別判定・承認・公開・技術履歴を分離。","migration 20261212000100","全作品未承認・未公開。共通方針draft / unconfirmed。"],
];
const newWorks = workModels.map((work) => work.mainRow);
const newInitial = initialRows.map((row) => row);
const newReview = reviewRows;
const newUnavailable = unavailableRows;
const newTechnical = technicalRows;
const sheetSpecs = [
  { name:"全体集計", title:dashboard[1][0], subtitle:dashboard[2][0], headers:[], dataFile:"dashboard.jsonl", dataStartRow:1, dataStartColumn:2, rowCount:dashboard.length, widths:[54,52,94,30,26], headerRows:[5,16,21,26,31,36,41,46,51], freezeRows:5, freezeCols:0, mergeTitleTo:"F" },
  { name:"全作家一覧", title:"青空文庫の全作家", subtitle:"著者・作者・原著者の一意な人物ID単位。", headers:["人物ID","作家名","生年月日","没年月日","作品数","関係者作品数","人物著作権フラグ","関係役割","A件数","B件数","C件数","備考"], dataFile:"authors.jsonl", dataStartRow:6, dataStartColumn:2, rowCount:newAuthors.length, widths:[16,30,18,18,18,20,26,40,14,14,14,72], headerRow:5, filterRow:5, freezeRows:5, freezeCols:2 },
  { name:"全作品権利台帳", title:"全作品権利台帳", subtitle:"自動分類・運営者判定・承認・公開・技術状態を独立表示。", headers:RIGHTS_LEDGER_WORK_HEADERS, dataFile:"works.jsonl", dataStartRow:6, dataStartColumn:2, rowCount:newWorks.length, widths:[14,38,42,42,72,28,46,24,16,90,18,72,18,72,22,22,34,72,72,72,90,36,28,28,18,84], headerRow:5, filterRow:5, freezeRows:5, freezeCols:3, statusColumns:{ official:7, rights:8, manual:10, technical:12, approval:14, publication:15, old:16 } },
  { name:"権利関係者一覧", title:"権利関係者一覧", subtitle:"人物・役割単位の著作者、翻訳者、校訂者、編者等。", headers:["作品ID","作品名","人物ID","関係者名","役割","生年月日","没年月日","人物著作権フラグ","CSV行数","青空文庫公式分類","新A/B/C判定","判定理由","データ取得日"], dataFile:"relations.jsonl", dataStartRow:6, dataStartColumn:2, rowCount:newRelations.length, widths:[14,38,16,34,22,18,18,26,14,24,16,90,18], headerRow:5, filterRow:5, freezeRows:5, freezeCols:3, statusColumns:{ official:9, rights:10 } },
  { name:"権利要確認作品", title:"権利要確認作品", subtitle:"権利フラグ・関係者の欠落、未知、矛盾。技術問題は別分類。", headers:["作品ID","作品名","著者名","作品著作権フラグ","関係者別人物フラグ","新A/B/C判定","判定理由","図書カードURL","底本情報","備考"], dataFile:"review.jsonl", dataStartRow:6, dataStartColumn:2, rowCount:newReview.length, widths:[14,38,42,42,52,16,90,72,90,84], headerRow:5, filterRow:5, freezeRows:5, freezeCols:3, statusColumns:{ rights:5 } },
  { name:"権利利用不可作品", title:"権利利用不可作品", subtitle:"著作権ありフラグあり・許諾根拠未確認。", headers:["作品ID","作品名","著者名","作品著作権フラグ","関係者別人物フラグ","新A/B/C判定","判定理由","図書カードURL","底本情報","備考"], dataFile:"unavailable.jsonl", dataStartRow:6, dataStartColumn:2, rowCount:newUnavailable.length, widths:[14,38,42,42,52,16,90,72,90,84], headerRow:5, filterRow:5, freezeRows:5, freezeCols:3, statusColumns:{ rights:5 } },
  { name:"技術的要対応作品", title:"技術的要対応作品", subtitle:"URL等の技術不備。権利判定とは独立。", headers:["作品ID","作品名","著者名","技術的な利用可否","技術判定理由","図書カードURL","テキストURL","XHTML/HTML URL","新A/B/C判定","備考"], dataFile:"technical.jsonl", dataStartRow:6, dataStartColumn:2, rowCount:newTechnical.length, widths:[14,38,42,20,90,72,72,72,16,84], headerRow:5, filterRow:5, freezeRows:5, freezeCols:3, statusColumns:{ technical:3, rights:8 } },
  { name:"初期30作家", title:"初期30作家の旧分類・新分類比較", subtitle:"旧A/B/Cは比較情報。", headers:["作品ID","作品名","著者名","旧A/B/C分類","新A/B/C判定","青空文庫公式分類","技術的な利用可否","公開状態","分類差異","新分類の理由"], dataFile:"initial30.jsonl", dataStartRow:6, dataStartColumn:2, rowCount:newInitial.length, widths:[14,38,42,20,20,24,20,18,36,90], headerRow:5, filterRow:5, freezeRows:5, freezeCols:3, statusColumns:{ old:3, rights:4, official:5, technical:6 } },
  { name:"判定基準", title:"判定基準と読み方", subtitle:"暫定案。正式承認・有効化は未実施。", headers:["項目","値・基準","判定方法・注意","出典・確認範囲"], dataFile:"criteria.jsonl", dataStartRow:6, dataStartColumn:2, rowCount:criteriaRows.length, widths:[42,56,110,82], headerRow:5, filterRow:5, freezeRows:5, freezeCols:1 },
  { name:"変更履歴", title:"変更履歴", subtitle:"資料・連携実装の記録。販売承認を変更する記録ではありません。", headers:["日付","版","変更区分","変更内容","根拠・入力資料","影響範囲・注意"], dataFile:"changelog.jsonl", dataStartRow:6, dataStartColumn:2, rowCount:changelogRows.length, widths:[18,12,24,78,56,72], headerRow:5, filterRow:5, freezeRows:5, freezeCols:1 },
];
const summary = {
  ...priorManifest, version:3, sourceDate:acquired, sourceUrl:"https://www.aozora.gr.jp/index_pages/list_person_all_extended_utf8.zip",
  officialCsvRows:relations.length, uniqueWorks:workModels.length, uniquePeople:people.size, uniqueAuthors:authorPeople.size,
  uniqueWorkPersonRoleRelations:relations.length, officialWorkClassification:officialCounts, newRightsClassification:rightsCounts,
  technicalStatus:techCounts, formalApprovalStatus:{"承認済み":0,"未承認":workModels.length,"承認停止":0},
  servicePublicationStatus:{"公開中":0,"未公開":workModels.length,"停止中":0}, translation, authorFlagPairs, coauthored,
  otherRoleWorks, initial30OldClassification:oldTotals, initial30NewClassification:oldCross,
  initial30Count:initial.length, sheetSpecs,
};
await Promise.all([
  writeJsonl("dashboard.jsonl", dashboard), writeJsonl("authors.jsonl", newAuthors), writeJsonl("works.jsonl", newWorks),
  writeJsonl("relations.jsonl", newRelations), writeJsonl("review.jsonl", newReview), writeJsonl("unavailable.jsonl", newUnavailable),
  writeJsonl("technical.jsonl", newTechnical), writeJsonl("initial30.jsonl", newInitial), writeJsonl("criteria.jsonl", criteriaRows),
  writeJsonl("changelog.jsonl", changelogRows), writeFile(path.join(target, "manifest.json"), JSON.stringify(summary, null, 2), "utf8"),
  writeFile(path.join(output, "verification-summary.json"), JSON.stringify(summary, null, 2), "utf8"),
]);
console.log(JSON.stringify({ works:workModels.length, relations:relations.length, people:people.size, authors:authorPeople.size, officialCounts, rightsCounts, techCounts, translation, authorFlagPairs, coauthored, otherRoleWorks, oldTotals, oldCross }, null, 2));
