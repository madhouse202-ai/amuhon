import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { buildAozoraRightsCatalogFromCsv, validateAozoraCatalogUrl } from "../lib/aozora-edition.ts";
import { classifyAozoraCommercialRights } from "../lib/aozora-commercial-rights.ts";
import { calculateAozoraRightsWorkFactsSha256 } from "../lib/aozora-rights-policy.ts";
import { createSupabaseServiceHeaders, getSupabaseServiceCredential } from "../lib/supabase-service-credential.ts";

const root = process.cwd();
const sourcePath = path.join(root, ".local-assets", "rights-ledger-20261211", "source", "list_person_all_extended_utf8.csv");
const previousData = path.join(root, ".local-assets", "rights-ledger-v2-20261212", "xlsx-data");
const resumeDirectory = path.join(root, ".local-assets", "rights-ledger-v3-20261212");
const expectedProjectRef = "ahxnmkuvdpzctcwcyadl";
const csvBytes = await readFile(sourcePath);
const csvText = new TextDecoder("utf-8", { fatal: true }).decode(csvBytes);
const catalogSha256 = createHash("sha256").update(csvBytes).digest("hex");
const credential = getSupabaseServiceCredential();
let supabaseUrl;
try { supabaseUrl = new URL(process.env.SUPABASE_URL || ""); } catch { throw new Error("STOP:STAGING_CONFIG_MISSING"); }
if (supabaseUrl.protocol !== "https:" || supabaseUrl.hostname !== expectedProjectRef + ".supabase.co" || !credential) {
  throw new Error("STOP:EXPECTED_STAGING_CREDENTIALS_REQUIRED");
}
const endpoint = supabaseUrl.origin + "/rest/v1";
const headers = createSupabaseServiceHeaders(credential, { "Content-Type": "application/json", Accept: "application/json" });
const sourceRows = buildAozoraRightsCatalogFromCsv(csvText);
const priorWorks = (await readFile(path.join(previousData, "works.jsonl"), "utf8")).trimEnd().split(/\r?\n/).map((line) => JSON.parse(line));
const priorRelations = (await readFile(path.join(previousData, "relations.jsonl"), "utf8")).trimEnd().split(/\r?\n/).map((line) => JSON.parse(line));
const legacyClassById = new Map(priorWorks.map((row) => [row[0], ["A", "B", "C"].includes(row[19]) ? row[19] : null]));
const oldManifest = JSON.parse(await readFile(path.join(previousData, "manifest.json"), "utf8"));
const sourceFetchedAt = new Date("2026-12-11T23:36:33+09:00").toISOString();
const sourceDate = "2026-12-11";
const importStatePath = path.join(resumeDirectory, "staging-import-state.json");
await mkdir(resumeDirectory, { recursive: true });

function sourceMetadata(work) {
  return {
    firstPublication: work.sourceMetadata.firstPublication || "",
    baseText: work.sourceMetadata.baseText || "",
    basePublisher: work.sourceMetadata.basePublisher || "",
    inputter: work.sourceMetadata.inputter || "",
    proofreader: work.sourceMetadata.proofreader || "",
  };
}
function techResult(work) {
  const failures = [];
  if (!validateAozoraCatalogUrl(work.cardUrl, work.id, "card")) failures.push("図書カードURLの形式を確認できません。");
  if (!validateAozoraCatalogUrl(work.textUrl, work.id, "text")) failures.push("テキストURLの形式を確認できません。");
  if (!validateAozoraCatalogUrl(work.xhtmlUrl, work.id, "xhtml", { cardUrl: work.cardUrl, personIds: work.contributors.flatMap((person) => person.personIds) })) {
    failures.push("XHTML/HTML URLの形式を確認できません。");
  }
  return failures.length ? { technical_status: "要対応", technical_reasons: failures } : {
    technical_status: "未確認",
    technical_reasons: ["URL形式の候補を確認しましたが、本文取得・採用版固定・PDF生成は未検証です。"],
  };
}
function automaticReason(work, classification) {
  if (classification.classification === "A") return ["作品と全関係者の著作権フラグが一意に「なし」です。機械判定上の候補であり正式承認ではありません。"];
  if (classification.classification === "C") return ["作品または関係者の公式フラグに「著作権あり」があり、対象利用の許諾根拠を確認できません。"];
  return classification.reasons.map((reason) => {
    if (reason.includes("work_copyright_flag")) return "作品著作権フラグに欠落・不明・不一致があります。";
    if (reason.includes("person_copyright_flag")) return "関係者の人物著作権フラグに欠落・不明・不一致があります。";
    if (reason.includes("identity")) return "作品・関係者・役割の識別情報に不完全または矛盾があります。";
    return "公式CSVだけでは権利関係を確定できません。";
  });
}
const partiesByWork = new Map();
const partyList = [];
for (const row of priorRelations) {
  const entry = {
    import_id: null, work_id: row[0], relation_ordinal: 0,
    person_id: row[2] || null, person_name: row[3] || "不明（公式CSVに記載なし）",
    role: row[4] || "不明（公式CSVに記載なし）", birth_date: row[5] || "",
    death_date: row[6] || "", person_copyright_flag: row[7] || "不明",
    relation_row_count: Number(row[8]) || 1,
  };
  const list = partiesByWork.get(entry.work_id) || [];
  entry.relation_ordinal = list.length + 1;
  list.push(entry);
  partiesByWork.set(entry.work_id, list);
  partyList.push(entry);
}
const sourceRowCount = sourceRows.reduce((sum, work) => sum + work.catalogRowCount, 0);
const uniquePeople = new Set(sourceRows.flatMap((work) => work.contributors.flatMap((person) => person.personIds))).size;
const authorIds = new Set(sourceRows.flatMap((work) => work.contributors.filter((person) => ["著者","作者","原著者"].includes(person.role)).flatMap((person) => person.personIds)));
const partyRelationCount = partyList.length;
if (sourceRowCount !== 19502 || sourceRows.length !== 17840 || uniquePeople !== 1335 || authorIds.size !== 1234 || partyRelationCount !== 19502) {
  throw new Error("STOP:OFFICIAL_SOURCE_COUNTS_MISMATCH");
}

let importId = randomUUID();
try {
  const saved = JSON.parse(await readFile(importStatePath, "utf8"));
  if (saved.sourceSha256 !== catalogSha256 || saved.works !== sourceRows.length || saved.relations !== partyRelationCount) {
    throw new Error("STOP:IMPORT_RESUME_SOURCE_MISMATCH");
  }
  importId = saved.importId;
} catch (error) {
  if (error.code !== "ENOENT") throw error;
  await writeFile(importStatePath, JSON.stringify({ importId, sourceSha256: catalogSha256, sourceRows: sourceRowCount, works: sourceRows.length, relations: partyRelationCount }), { encoding: "utf8", flag: "wx" });
}
async function request(pathname, init = {}) {
  const requestHeaders = new Headers(headers);
  new Headers(init.headers).forEach((value, name) => requestHeaders.set(name, value));
  const response = await fetch(endpoint + pathname, {
    ...init,
    headers: requestHeaders,
    cache: "no-store",
    redirect: "error",
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) throw new Error("STOP:STAGING_IMPORT_HTTP_" + response.status);
  if (response.status === 204) return null;
  return response.json();
}
async function insertBatch(table, rows, label) {
  const batchSize = table === "amuhon_aozora_rights_catalog_works" ? 100 : 500;
  for (let offset = 0; offset < rows.length; offset += batchSize) {
    const body = rows.slice(offset, offset + batchSize).map((row) => ({ ...row, import_id: importId }));
    const conflict = table === "amuhon_aozora_rights_catalog_works" ? "import_id,work_id" : "import_id,work_id,relation_ordinal";
    const result = await fetch(endpoint + "/" + table + "?on_conflict=" + conflict, {
      method: "POST",
      headers: createSupabaseServiceHeaders(credential, { "Content-Type": "application/json", Prefer: "resolution=merge-duplicates,return=minimal" }),
      body: JSON.stringify(body),
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(30_000),
    });
    if (!result.ok) throw new Error("STOP:" + label + "_BATCH_" + (Math.floor(offset / batchSize) + 1) + "_HTTP_" + result.status);
  }
}
const workRows = sourceRows.map((work) => {
  const decision = classifyAozoraCommercialRights(work);
  const tech = techResult(work);
  const authors = work.contributors.filter((person) => ["著者","作者","原著者"].includes(person.role));
  const relationsForWork = partiesByWork.get(work.id) || [];
  const oldClass = legacyClassById.get(work.id) || null;
  const personFlags = work.catalogPersonCopyrightFlags;
  return {
    import_id: importId,
    work_id: work.id,
    title: work.title || "不明（公式CSVに記載なし）",
    author: work.author || "",
    author_person_ids: [...new Set(authors.flatMap((person) => person.personIds))],
    author_birth_dates: [...new Set(relationsForWork.filter((party) => ["著者","作者","原著者"].includes(party.role)).map((party) => party.birth_date).filter(Boolean))],
    author_death_dates: [...new Set(relationsForWork.filter((party) => ["著者","作者","原著者"].includes(party.role)).map((party) => party.death_date).filter(Boolean))],
    contributors: work.contributors.map(({ name, role }) => ({ name, role })),
    source_metadata: sourceMetadata(work),
    card_url: work.cardUrl || "",
    text_url: work.textUrl || "",
    xhtml_url: work.xhtmlUrl || "",
    base_information: work.sourceMetadata.baseText || "不明（公式CSVに底本情報なし）",
    work_copyright_flags: work.workCopyrightFlags,
    missing_work_flag_rows: work.missingWorkCopyrightFlagRows,
    person_copyright_flags: personFlags,
    missing_person_flag_rows: work.missingPersonCopyrightFlagRows,
    incomplete_contributor_rows: work.incompleteContributorRows,
    catalog_issues: work.catalogIssues,
    official_classification: work.workCopyrightFlags.length === 1 && work.workCopyrightFlags[0] === "あり" ? "著作権あり"
      : work.workCopyrightFlags.length === 1 && work.workCopyrightFlags[0] === "なし" ? "著作権なし" : "不明",
    automatic_classification: decision.classification,
    automatic_reasons: automaticReason(work, decision),
    technical_status: tech.technical_status,
    technical_reasons: tech.technical_reasons,
    verified_edition_sha256: null,
    old_initial30_classification: oldClass,
    is_initial30: oldClass !== null,
    is_translation: work.contributors.some((person) => person.role === "翻訳者"),
    distinct_author_count: new Set(authors.flatMap((person) => person.personIds)).size,
    other_role_count: new Set(work.contributors.filter((person) => !["著者","作者","原著者","翻訳者"].includes(person.role)).map((person) => person.role)).size,
    rights_facts_sha256: calculateAozoraRightsWorkFactsSha256(work),
    source_data: { sourceDate, sourceUrl: "https://www.aozora.gr.jp/index_pages/list_person_all_extended_utf8.zip", sourceCsvName: "list_person_all_extended_utf8.csv", sourceMetadata: sourceMetadata(work), acquisitionNote: oldManifest.sourceTimestampJst || "2026/12/11" },
  };
});
const classificationCounts = Object.fromEntries(["A", "B", "C"].map((value) => [value,
  workRows.filter((work) => work.automatic_classification === value).length]));
const technicalCounts = Object.fromEntries(["製本可能", "要対応", "未確認"].map((value) => [value,
  workRows.filter((work) => work.technical_status === value).length]));
if (classificationCounts.A !== 17352 || classificationCounts.B !== 0 || classificationCounts.C !== 488 ||
    technicalCounts["製本可能"] !== 0 || technicalCounts["要対応"] !== 233 || technicalCounts["未確認"] !== 17607) {
  throw new Error("STOP:LOCAL_CLASSIFICATION_COUNTS_MISMATCH");
}

const existing = await request("/amuhon_aozora_rights_catalog_imports?select=import_id,state,source_sha256&source_sha256=eq." + catalogSha256);
if (Array.isArray(existing) && existing.some((row) => row.state === "current")) {
  console.log("catalog_import=already_current; no write performed");
} else {
  const existingImport = await request("/amuhon_aozora_rights_catalog_imports?select=import_id,state,source_sha256&import_id=eq." + importId);
  if (!Array.isArray(existingImport) || existingImport.length === 0) await fetch(endpoint + "/amuhon_aozora_rights_catalog_imports", {
    method: "POST",
    headers: createSupabaseServiceHeaders(credential, { "Content-Type": "application/json", Prefer: "return=minimal" }),
    body: JSON.stringify({
      import_id: importId, source_url: "https://www.aozora.gr.jp/index_pages/list_person_all_extended_utf8.zip",
      source_csv_name: "list_person_all_extended_utf8.csv", source_fetched_at: sourceFetchedAt,
      source_sha256: catalogSha256, source_row_count: sourceRowCount, work_count: workRows.length,
      person_count: uniquePeople, party_relation_count: partyRelationCount, source_date: sourceDate, state: "loading",
    }),
    cache: "no-store", redirect: "error", signal: AbortSignal.timeout(30_000),
  }).then((response) => { if (!response.ok) throw new Error("STOP:IMPORT_MANIFEST_HTTP_" + response.status); });
  else if (existingImport[0].state !== "loading" || existingImport[0].source_sha256 !== catalogSha256) throw new Error("STOP:IMPORT_RESUME_STATE_INVALID");
  console.log("catalog_import=loading; official rows=" + sourceRowCount + "; unique works=" + workRows.length);
  await insertBatch("amuhon_aozora_rights_catalog_works", workRows, "WORKS");
  console.log("catalog_import=works_loaded; unique works=" + workRows.length);
  await insertBatch("amuhon_aozora_rights_catalog_parties", partyList, "PARTIES");
  console.log("catalog_import=parties_loaded; relations=" + partyRelationCount);
  const activated = await fetch(endpoint + "/rpc/activate_amuhon_aozora_rights_catalog_import_v1", {
    method: "POST", headers: createSupabaseServiceHeaders(credential, { "Content-Type": "application/json", Accept: "application/json" }),
    body: JSON.stringify({ p_import_id: importId }), cache: "no-store", redirect: "error", signal: AbortSignal.timeout(30_000),
  });
  if (!activated.ok) throw new Error("STOP:IMPORT_ACTIVATION_HTTP_" + activated.status);
  const result = await activated.json();
  if (result?.activated !== true || result?.workCount !== 17840 || result?.partyRelationCount !== 19502) throw new Error("STOP:IMPORT_ACTIVATION_RESULT_INVALID");
  console.log("catalog_import=current; work_count=" + result.workCount + "; party_relation_count=" + result.partyRelationCount);
}

const post = await request("/rpc/get_amuhon_admin_aozora_rights_ledger_v1", {
  method: "POST", headers: createSupabaseServiceHeaders(credential, { "Content-Type": "application/json", Accept: "application/json" }),
  body: JSON.stringify({ p_query:"ウェストミンスター寺院", p_limit:1, p_offset:0 }),
});
const sample = post?.items?.[0];
const translator = Array.isArray(sample?.parties) && sample.parties.some((party) => party.role === "翻訳者" && party.name === "吉田 甲子太郎" && party.copyrightFlag === "なし");
if (!sample || !translator || sample.formalApprovalStatus !== "未承認" || sample.publicationStatus !== "未公開") {
  throw new Error("STOP:IMPORT_POSTCHECK_FAILED");
}
console.log("postcheck=PASS; translation_relation=present; approval=unapproved; publication=unpublished");
console.log("verified_counts=PASS; works=17840; people=1335; relations=19502; A=17352; B=0; C=488; technical_action=233");
