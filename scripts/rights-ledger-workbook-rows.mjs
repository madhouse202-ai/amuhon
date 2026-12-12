export const RIGHTS_LEDGER_WORK_HEADERS = [
  "作品ID", "作品名", "著者名", "著者の没年月日", "翻訳者・関係者", "公式作品著作権フラグ",
  "関係者別人物著作権フラグ", "青空文庫公式分類", "新A/B/C判定", "自動判定理由",
  "運営者の個別判定", "個別判定理由", "技術的な利用可否", "技術判定理由",
  "正式な権利承認状態", "サービス上の公開状態", "旧A/B/C判定（初期30作家のみ）",
  "図書カードURL", "テキストURL", "XHTML/HTML URL", "底本情報", "初出", "入力者", "校正者", "データ取得日", "備考",
];

export function buildRightsLedgerMainRow({
  workId, title, author, authorDeathDate, relatedPeople, workCopyrightFlag, personCopyrightFlags,
  officialClassification, automaticClass, automaticReason, technicalStatus, technicalReason,
  oldClassification, cardUrl, textUrl, xhtmlUrl, baseInformation, firstPublication, inputter,
  proofreader, acquiredDate, notes,
}) {
  return [
    workId, title, author, authorDeathDate, relatedPeople, workCopyrightFlag, personCopyrightFlags,
    officialClassification, automaticClass, automaticReason,
    "未判定", "運営者による個別判定は未記録です。", technicalStatus, technicalReason,
    "未承認", "未公開", oldClassification || "対象外", cardUrl, textUrl, xhtmlUrl,
    baseInformation, firstPublication, inputter, proofreader, acquiredDate, notes,
  ];
}

export function buildRightsLedgerTechnicalRow(mainRow) {
  return [mainRow[0], mainRow[1], mainRow[2], mainRow[12], mainRow[13], mainRow[17], mainRow[18], mainRow[19], mainRow[8], mainRow[25]];
}
