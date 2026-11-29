import { lstat, mkdir, readFile, realpath, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  calculateAozoraAuthorSetSha256,
  createAozoraAuthorReviewChecklist,
  reviewAozoraAuthors,
  summarizeAozoraAuthorReviews,
} from "../lib/aozora-author-rights-review.ts";
import { resolveAozoraRightsCatalog } from "../lib/aozora-edition.ts";
import { getAozoraClassificationRuntime } from "../lib/aozora-classification-runtime.ts";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DEFAULT_AUTHORS = path.join(ROOT, "data", "aozora-author-rights-initial-30.json");
const OUTPUT_ROOT = path.join(ROOT, ".local-assets", "rights-review", "author-cohorts");
const CATALOG_URL = "https://www.aozora.gr.jp/index_pages/list_person_all_extended_utf8.zip";

function usage() {
  console.log("Usage: node --experimental-strip-types scripts/prepare-aozora-author-rights-review.mjs [--authors-file path] [--out RUN_ID]");
}

function parseArgs(args) {
  const options = { authorsFile: DEFAULT_AUTHORS, out: new Date().toISOString().replace(/[:.]/g, "-") };
  for (let index = 0; index < args.length; index += 1) {
    if (args[index] === "--help") return { ...options, help: true };
    if (args[index] === "--authors-file") options.authorsFile = path.resolve(args[++index] ?? "");
    else if (args[index] === "--out") options.out = args[++index] ?? "";
    else throw new Error("argument_invalid");
  }
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/.test(options.out) || options.out === "." || options.out === "..") {
    throw new Error("output_path_invalid");
  }
  options.directory = path.join(OUTPUT_ROOT, options.out);
  return options;
}

function csvCell(value) {
  const text = value == null ? "" : typeof value === "string" ? value : JSON.stringify(value);
  return `"${text.replaceAll('"', '""')}"`;
}

function toCsv(rows) {
  return `\uFEFF${rows.map((row) => row.map(csvCell).join(",")).join("\r\n")}\r\n`;
}

async function ensureSafeOutputDirectory(directory) {
  await mkdir(OUTPUT_ROOT, { recursive: true });
  const realRoot = await realpath(OUTPUT_ROOT);
  const relative = path.relative(OUTPUT_ROOT, directory);
  if (!relative || relative.startsWith("..") || path.isAbsolute(relative)) throw new Error("output_path_invalid");
  let cursor = OUTPUT_ROOT;
  for (const segment of relative.split(path.sep)) {
    cursor = path.join(cursor, segment);
    try {
      const stat = await lstat(cursor);
      if (stat.isSymbolicLink()) throw new Error("output_symlink_rejected");
      if (!stat.isDirectory()) throw new Error("output_not_directory");
    } catch (error) {
      if (!error || typeof error !== "object" || error.code !== "ENOENT") throw error;
      await mkdir(cursor);
    }
    const realCursor = await realpath(cursor);
    if (realCursor === realRoot || !realCursor.startsWith(`${realRoot}${path.sep}`)) throw new Error("output_path_invalid");
  }
}

function checkedAuthors(value) {
  if (!value || typeof value !== "object" || value.schema !== "amuhon-aozora-author-review-input/v1" ||
      !Array.isArray(value.authors) || value.authors.length < 1 || value.authors.length > 1000) {
    throw new Error("authors_manifest_invalid");
  }
  return value.authors;
}

function workCsvRows(authors, catalog) {
  const runtime = getAozoraClassificationRuntime();
  const rows = [[
    "カタログ取得日時", "公式CSV SHA-256", "作家セット SHA-256", "作家名（入力）", "青空文庫人物ID", "青空文庫作家名",
    "作品ID", "作品名", "対象作家の役割", "作品著作権フラグ", "関係者と役割・人物著作権フラグ", "機械分類（販売承認ではない）",
    "分類理由コード", "図書カードURL", "テキスト配布URL", "XHTML URL", "初出", "底本", "底本出版社", "入力者", "校正者",
    "本文版 SHA-256（今回は未取得）", "分類器バージョン", "審査分類器バージョン", "URL検証バージョン", "分類ルールSHA-256", "人手確認状態",
  ]];
  const authorSetSha = calculateAozoraAuthorSetSha256(authors);
  for (const author of authors) for (const entry of author.works) {
    const work = entry.work;
    rows.push([
      catalog.fetchedAt, catalog.sha256, authorSetSha, author.inputName, author.personId,
      author.officialNames.join(" / "), work.id, work.title, entry.targetRoles,
      work.workCopyrightFlags, work.contributors.map(({ name, role, personIds, copyrightFlags, missingCopyrightFlagRows }) =>
        ({ name, role, personIds, copyrightFlags, missingCopyrightFlagRows })), entry.classification, entry.reasonCodes,
      work.cardUrl, work.textUrl, work.xhtmlUrl, work.sourceMetadata.firstPublication, work.sourceMetadata.baseText,
      work.sourceMetadata.basePublisher, work.sourceMetadata.inputter, work.sourceMetadata.proofreader, "",
      runtime.commercialRightsClassifierVersion, runtime.rightsReviewClassifierVersion, runtime.urlValidationVersion,
      runtime.rulesSha256, "未確認",
    ]);
  }
  return rows;
}

function workChecklistRows(authors) {
  const rows = [[
    "作家名", "人物ID", "作品ID", "作品名", "機械分類", "原作・著作者の確認根拠", "翻訳・翻案・共同著作の確認",
    "本文中の第三者文章・図版・編集部分の確認", "底本・版・出典表示条件の確認", "確認資料URL", "確認者", "確認日", "人による判断",
  ]];
  for (const author of authors) for (const entry of author.works) {
    rows.push([
      author.officialNames.join(" / ") || author.inputName, author.personId, entry.work.id, entry.work.title,
      entry.classification, "", "", "", "", "", "", "", "未確認",
    ]);
  }
  return rows;
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) return usage();

  const manifest = checkedAuthors(JSON.parse(await readFile(options.authorsFile, "utf8")));
  const catalog = await resolveAozoraRightsCatalog(async (input, init) => {
    try {
      return await fetch(input, init);
    } catch {
      throw new Error("catalog_network_unavailable");
    }
  }, true);
  const authors = reviewAozoraAuthors(manifest, catalog.works);
  const summary = summarizeAozoraAuthorReviews(authors);
  const counts = summary.reduce((total, author) => ({
    resolvedAuthors: total.resolvedAuthors + Number(author.resolution === "resolved"),
    unresolvedAuthors: total.unresolvedAuthors + Number(author.resolution !== "resolved"),
    publicWorks: total.publicWorks + author.publicWorkCount,
    candidates: total.candidates + author.candidateCount,
    holds: total.holds + author.holdCount,
    excluded: total.excluded + author.excludedCount,
  }), { resolvedAuthors: 0, unresolvedAuthors: 0, publicWorks: 0, candidates: 0, holds: 0, excluded: 0 });
  const packageData = {
    schema: "amuhon-aozora-author-rights-review/v1",
    generatedAt: new Date().toISOString(),
    source: { url: CATALOG_URL, fetchedAt: catalog.fetchedAt, csvSha256: catalog.sha256, catalogWorkCount: catalog.works.length },
    authorSetSha256: calculateAozoraAuthorSetSha256(authors),
    classificationRuntime: getAozoraClassificationRuntime(),
    counts,
    screeningOnly: true,
    approvedWorkCount: 0,
    note: "candidateはCSV情報上の審査候補であり販売承認ではない。CSVだけで国籍、原作言語、保護期間、第三者素材、商用利用条件は確定しない。本文XHTMLは取得しておらず、版SHA-256は空欄。",
    authors,
    humanReviewChecklist: createAozoraAuthorReviewChecklist(authors),
  };

  await ensureSafeOutputDirectory(options.directory);
  await Promise.all([
    writeFile(path.join(options.directory, "authors-summary.csv"), toCsv([[
      "入力作家名", "人物ID", "公式作家名", "姓読み・名読み", "ID照合", "公開作品数（作品ID重複除外）",
      "機械候補数（未承認）", "保留数", "除外数", "主な理由コード件数",
    ], ...summary.map((author) => [author.inputName, author.personId, author.officialName, author.reading,
      author.resolution, author.publicWorkCount, author.candidateCount, author.holdCount, author.excludedCount, author.reasonCounts])]),
      { encoding: "utf8", flag: "wx" }),
    writeFile(path.join(options.directory, "author-works.csv"), toCsv(workCsvRows(authors, catalog)), { encoding: "utf8", flag: "wx" }),
    writeFile(path.join(options.directory, "author-review-checklist.csv"), toCsv([[
      "人物ID", "作家名", "CSVだけでは不明：国籍・関連法域", "原作言語", "単独原作である根拠", "保護期間・経過措置の根拠",
      "外国著作物・条約上の根拠", "公式カタログ情報の確認", "作家単位で扱わない例外作品", "第三者文章・図版・編集素材",
      "青空文庫ファイル取扱条件・出典表記", "資料URL", "確認者", "確認日", "判定", "備考",
    ], ...packageData.humanReviewChecklist.map((item) => [item.personId, item.officialName || item.inputName,
      item.nationalityOrRelevantTerritory, item.originalLanguage, item.originalityAndAuthorshipBasis,
      item.protectionTermAndTransitionalRulesBasis, item.foreignWorkOrTreatyBasis,
      item.officialCatalogFactsReview, item.authorScopeExceptionsReview, item.thirdPartyTextImagesOrEditorialMaterialReview,
      item.AozoraCommercialUseConditionsAndAttribution,
      item.sourceUrlsAndEvidence, item.reviewer, item.reviewedAt, item.decision, item.note])]),
      { encoding: "utf8", flag: "wx" }),
    writeFile(path.join(options.directory, "work-review-checklist.csv"), toCsv(workChecklistRows(authors)), { encoding: "utf8", flag: "wx" }),
    writeFile(path.join(options.directory, "review-package.json"), `${JSON.stringify(packageData, null, 2)}\n`, { encoding: "utf8", flag: "wx" }),
  ]);

  console.log(`Catalog works: ${catalog.works.length}`);
  console.log(`Author IDs resolved: ${counts.resolvedAuthors}; unresolved: ${counts.unresolvedAuthors}`);
  console.log(`Unique author-work rows: ${counts.publicWorks}; candidates: ${counts.candidates}; holds: ${counts.holds}; excluded: ${counts.excluded}`);
  console.log(`Catalog CSV SHA-256: ${catalog.sha256}`);
  console.log(`Author set SHA-256: ${packageData.authorSetSha256}`);
  console.log(`Output directory: ${options.directory}`);
  console.log("Screening only: no works were approved. No XHTML, database, Storage, Stripe, or order data was accessed.");
}

main().catch((error) => {
  const safeCode = new Set([
    "argument_invalid", "output_path_invalid", "output_symlink_rejected", "output_not_directory",
    "authors_manifest_invalid", "authors_input_invalid", "authors_input_duplicate", "authors_person_id_duplicate",
    "catalog_network_unavailable",
    "catalog_fetch_failed", "catalog_redirect_rejected", "catalog_csv_missing", "catalog_too_large",
    "catalog_header_missing", "catalog_required_column_missing", "catalog_csv_unterminated_quote",
  ]);
  console.error(`FAIL ${error instanceof Error && safeCode.has(error.message) ? error.message : "catalog_or_review_failed"}`);
  process.exitCode = 1;
});
