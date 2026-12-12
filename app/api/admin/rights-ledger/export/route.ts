import JSZip from "jszip";
import { adminAuthFailureResponse, requireAdmin } from "../../../../../lib/admin-auth.ts";
import { callOrderRpc, getSupabaseServerConfig } from "../../../../../lib/order-checkout-server.ts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type LedgerItem = Record<string, unknown>;
const PAGE_SIZE = 500;
const MAX_WORKS = 20_000;
const asObject = (value: unknown): Record<string, unknown> => value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
const asArray = (value: unknown): unknown[] => Array.isArray(value) ? value : [];
const asString = (value: unknown) => typeof value === "string" ? value : "";
const esc = (value: unknown) => String(value ?? "").replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, "").replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&apos;");
const colName = (value: number) => { let n = value; let out = ""; while (n > 0) { const r = (n - 1) % 26; out = String.fromCharCode(65 + r) + out; n = Math.floor((n - 1) / 26); } return out; };

function worksheetXml(headers: string[], rows: unknown[][], widths: number[]) {
  const last = colName(headers.length);
  const xmlRows = [headers, ...rows].map((values, index) => {
    const number = index + 1;
    const cells = values.map((value, offset) => {
      if (value === null || value === undefined || String(value) === "") return "";
      const address = `${colName(offset + 1)}${number}`;
      const columnHeader = headers[offset];
      const raw = String(value);
      const classStyle = (columnHeader === "自動A・B・C" || columnHeader === "運営者判定") && ["A", "B", "C"].includes(raw)
        ? (raw === "A" ? 2 : raw === "B" ? 3 : 4)
        : null;
      const style = number === 1 ? " s=\"1\"" : classStyle === null ? "" : ` s=\"${classStyle}\"`;
      if (columnHeader === "図書カードURL" && raw.startsWith("https://www.aozora.gr.jp/cards/")) {
        const safeUrl = esc(raw);
        return `<c r="${address}"${style} t="str"><f>HYPERLINK(&quot;${safeUrl}&quot;,&quot;図書カード&quot;)</f><v>図書カード</v></c>`;
      }
      return `<c r="${address}"${style} t="inlineStr"><is><t xml:space="preserve">${esc(value)}</t></is></c>`;
    }).join("");
    return `<row r="${number}">${cells}</row>`;
  }).join("");
  const cols = widths.map((width, index) => `<col min="${index + 1}" max="${index + 1}" width="${width}" customWidth="1"/>`).join("");
  const lastRow = rows.length + 1;
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><sheetFormatPr defaultRowHeight="24"/><cols>${cols}</cols><sheetData>${xmlRows}</sheetData><autoFilter ref="A1:${last}${lastRow}"/></worksheet>`;
}

function makeXlsx(summaryRows: unknown[][], workRows: unknown[][], partyRows: unknown[][]) {
  const sheets = [
    { name: "全体集計", xml: worksheetXml(["項目", "件数・状態"], summaryRows, [44, 36]) },
    { name: "全作品権利台帳", xml: worksheetXml([
      "作品ID", "作品名", "著者名", "著者の没年月日", "翻訳者・関係者", "公式分類", "公式作品フラグ", "人物フラグ", "自動A・B・C", "自動判定理由", "運営者判定", "運営者判定理由", "正式権利承認", "サービス公開", "技術状態", "技術停止", "初期30作家", "翻訳作品", "共著", "旧A・B・C", "図書カードURL", "底本情報", "データ取得日", "備考",
    ], workRows, [14,38,34,34,60,18,24,36,16,74,16,70,18,18,18,14,16,14,12,18,68,76,18,48]) },
    { name: "権利関係者一覧", xml: worksheetXml([
      "作品ID", "作品名", "人物ID", "関係者名", "役割", "生年月日", "没年月日", "人物著作権フラグ", "作品の公式分類", "自動A・B・C", "データ取得日",
    ], partyRows, [14,38,16,34,22,18,18,24,20,16,18]) },
  ];
  const zip = new JSZip();
  zip.file("[Content_Types].xml", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>${sheets.map((_, index) => `<Override PartName="/xl/worksheets/sheet${index + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join("")}</Types>`);
  zip.file("_rels/.rels", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`);
  zip.file("xl/workbook.xml", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${sheets.map((sheet, index) => `<sheet name="${esc(sheet.name)}" sheetId="${index + 1}" r:id="rId${index + 1}"/>`).join("")}</sheets></workbook>`);
  zip.file("xl/_rels/workbook.xml.rels", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${sheets.map((_, index) => `<Relationship Id="rId${index + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${index + 1}.xml"/>`).join("")}<Relationship Id="rId${sheets.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`);
  zip.file("xl/styles.xml", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="3"><font><sz val="10"/><name val="Yu Gothic UI"/></font><font><b/><color rgb="FFFFFFFF"/><sz val="10"/><name val="Yu Gothic UI"/></font><font><b/><sz val="10"/><name val="Yu Gothic UI"/></font></fonts><fills count="5"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FF233B50"/><bgColor indexed="64"/></patternFill></fill><fill><patternFill patternType="solid"><fgColor rgb="FFE2F0D9"/><bgColor indexed="64"/></patternFill></fill><fill><patternFill patternType="solid"><fgColor rgb="FFFFF2CC"/><bgColor indexed="64"/></patternFill></fill><fill><patternFill patternType="solid"><fgColor rgb="FFF4CCCC"/><bgColor indexed="64"/></patternFill></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="5"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="1" borderId="0" xfId="0" applyFont="1" applyFill="1"/><xf numFmtId="0" fontId="2" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"/><xf numFmtId="0" fontId="2" fillId="3" borderId="0" xfId="0" applyFont="1" applyFill="1"/><xf numFmtId="0" fontId="2" fillId="4" borderId="0" xfId="0" applyFont="1" applyFill="1"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`);
  sheets.forEach((sheet, index) => zip.file(`xl/worksheets/sheet${index + 1}.xml`, sheet.xml));
  return zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE", compressionOptions: { level: 6 } });
}

export async function GET() {
  const auth = await requireAdmin();
  if (!auth.allowed) return adminAuthFailureResponse(auth);
  const config = getSupabaseServerConfig();
  if (!config) return Response.json({ error: "権利台帳を利用できません。" }, { status: 503, headers: { "Cache-Control": "no-store" } });

  try {
    const first = await callOrderRpc(config, "get_amuhon_admin_aozora_rights_ledger_v1", {
      p_query: "", p_classification: null, p_initial30: null, p_translation: null,
      p_coauthored: null, p_limit: PAGE_SIZE, p_offset: 0,
    });
    const total = Number(first.data?.total);
    const snapshotImportId = first.data?.importId;
    if (!first.ok || !Array.isArray(first.data?.items) || typeof snapshotImportId !== "string" || !snapshotImportId ||
        !Number.isSafeInteger(total) || total < 1 || total > MAX_WORKS) {
      return Response.json({ error: "最新台帳の範囲を確認できません。" }, { status: 502, headers: { "Cache-Control": "no-store" } });
    }
    const items: LedgerItem[] = [...first.data.items as LedgerItem[]];
    const offsets = Array.from({ length: Math.ceil(total / PAGE_SIZE) - 1 }, (_, index) => (index + 1) * PAGE_SIZE);
    for (let index = 0; index < offsets.length; index += 4) {
      const pageResults = await Promise.all(offsets.slice(index, index + 4).map((offset) => callOrderRpc(config, "get_amuhon_admin_aozora_rights_ledger_v1", {
        p_query: "", p_classification: null, p_initial30: null, p_translation: null,
        p_coauthored: null, p_limit: PAGE_SIZE, p_offset: offset,
      })));
      if (pageResults.some((result) => !result.ok || result.data?.importId !== snapshotImportId || !Array.isArray(result.data?.items))) {
        return Response.json({ error: "最新台帳を最後まで取得できませんでした。" }, { status: 502, headers: { "Cache-Control": "no-store" } });
      }
      for (const result of pageResults) items.push(...result.data!.items as LedgerItem[]);
    }
    const workIds = new Set(items.map((item) => asString(item.workId)));
    if (items.length !== total || workIds.size !== total || workIds.has("")) {
      return Response.json({ error: "最新台帳の件数が一致しません。" }, { status: 502, headers: { "Cache-Control": "no-store" } });
    }

    const count = (predicate: (item: LedgerItem) => boolean) => items.filter(predicate).length;
    const summaryRows: unknown[][] = [
      ["対象作品数", total], ["A：利用可能候補（機械判定）", count((item) => item.automaticClass === "A")],
      ["B：要確認（機械判定）", count((item) => item.automaticClass === "B")], ["C：現時点で許諾なし（機械判定）", count((item) => item.automaticClass === "C")],
      ["正式承認済み", count((item) => item.formalApprovalStatus === "承認済み")], ["未承認", count((item) => item.formalApprovalStatus === "未承認")],
      ["承認停止", count((item) => item.formalApprovalStatus === "承認停止")], ["公開中", count((item) => item.publicationStatus === "公開中")],
      ["未公開", count((item) => item.publicationStatus === "未公開")], ["停止中", count((item) => item.publicationStatus === "停止中")],
      ["技術的要対応", count((item) => item.technicalStatus === "要対応")], ["技術状態未確認", count((item) => item.technicalStatus === "未確認")],
      ["出典取得日", String(items[0]?.acquiredDate ?? "不明")], ["出力日時", new Date().toLocaleString("ja-JP", { timeZone: "Asia/Tokyo" })],
      ["注意", "機械判定・台帳登録は正式な販売承認またはサービス公開を意味しません。"],
    ];
    const workRows = items.map((item) => {
      const people = asArray(item.parties).map(asObject);
      const nonAuthors = people.filter((party) => !["著者", "作者", "原著者"].includes(String(party.role)));
      const latest = asObject(item.latestDecision);
      const reasons = asArray(item.automaticReasons).map(asString).join("／");
      const sourceData = asObject(item.sourceData);
      return [item.workId, item.title, item.author, asArray(item.authorDeathDates).map(asString).join("／"),
        nonAuthors.map((party) => `${party.role}：${party.name}（人物フラグ ${party.copyrightFlag}）`).join("／") || "該当なし",
        item.officialClassification, asArray(item.workCopyrightFlags).map(asString).join("／"),
        people.map((party) => `${party.role}：${party.name}=${party.copyrightFlag}`).join("／"), item.automaticClass, reasons,
        latest.decision ?? item.effectiveClass, latest.reason ?? "", item.formalApprovalStatus, item.publicationStatus,
        item.technicalStatus, item.manualStop ? "停止中" : "停止なし", item.isInitial30 ? "はい" : "いいえ",
        item.isTranslation ? "はい" : "いいえ", Number(item.distinctAuthorCount) > 1 ? "はい" : "いいえ", item.oldInitial30Class ?? "対象外",
        item.cardUrl, item.baseInformation, item.acquiredDate ?? sourceData.sourceDate ?? "不明", latest.evidenceReference ?? ""];
    });
    const partyRows: unknown[][] = [];
    for (const item of items) {
      const parties = asArray(item.parties).map(asObject);
      for (const party of parties) partyRows.push([item.workId, item.title, party.personId ?? "不明", party.name, party.role,
        party.birthDate ?? "不明", party.deathDate ?? "不明", party.copyrightFlag, item.officialClassification,
        item.automaticClass, item.acquiredDate ?? asObject(item.sourceData).sourceDate ?? "不明"]);
    }
    const file = await makeXlsx(summaryRows, workRows, partyRows);
    return new Response(new Uint8Array(file), { status: 200, headers: {
      "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "Content-Disposition": "attachment; filename*=UTF-8''%E7%B7%A8%E3%82%80%E6%9C%AC_%E6%9C%80%E6%96%B0%E5%85%A8%E4%BD%9C%E5%93%81%E6%A8%A9%E5%88%A9%E5%8F%B0%E5%B8%B3.xlsx",
      "Cache-Control": "no-store, private",
    } });
  } catch {
    return Response.json({ error: "最新台帳のExcelを作成できませんでした。" }, { status: 502, headers: { "Cache-Control": "no-store" } });
  }
}
