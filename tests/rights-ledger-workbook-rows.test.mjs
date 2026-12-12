import assert from "node:assert/strict";
import test from "node:test";

import {
  buildRightsLedgerMainRow,
  buildRightsLedgerTechnicalRow,
  RIGHTS_LEDGER_WORK_HEADERS,
} from "../scripts/rights-ledger-workbook-rows.mjs";

test("rights ledger workbook rows keep manual, technical, approval, and publication columns aligned", () => {
  const mainRow = buildRightsLedgerMainRow({
    workId: "990001", title: "合成作品", author: "合成著者", authorDeathDate: "不明",
    relatedPeople: "なし", workCopyrightFlag: "なし", personCopyrightFlags: "著者: なし",
    officialClassification: "著作権なし", automaticClass: "A", automaticReason: "合成判定理由",
    technicalStatus: "要対応", technicalReason: "本文URLの形式を確認できません。", oldClassification: null,
    cardUrl: "card", textUrl: "text", xhtmlUrl: "html", baseInformation: "底本",
    firstPublication: "不明", inputter: "不明", proofreader: "不明", acquiredDate: "2026/12/12", notes: "試験のみ",
  });

  assert.equal(mainRow.length, RIGHTS_LEDGER_WORK_HEADERS.length);
  assert.equal(mainRow[RIGHTS_LEDGER_WORK_HEADERS.indexOf("運営者の個別判定")], "未判定");
  assert.equal(mainRow[RIGHTS_LEDGER_WORK_HEADERS.indexOf("個別判定理由")], "運営者による個別判定は未記録です。");
  assert.equal(mainRow[RIGHTS_LEDGER_WORK_HEADERS.indexOf("技術的な利用可否")], "要対応");
  assert.equal(mainRow[RIGHTS_LEDGER_WORK_HEADERS.indexOf("技術判定理由")], "本文URLの形式を確認できません。");
  assert.equal(mainRow[RIGHTS_LEDGER_WORK_HEADERS.indexOf("正式な権利承認状態")], "未承認");
  assert.equal(mainRow[RIGHTS_LEDGER_WORK_HEADERS.indexOf("サービス上の公開状態")], "未公開");

  const technicalRow = buildRightsLedgerTechnicalRow(mainRow);
  assert.equal(technicalRow[3], "要対応");
  assert.equal(technicalRow[4], "本文URLの形式を確認できません。");
});
