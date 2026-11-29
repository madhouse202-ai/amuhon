export type AozoraAuthorReasonPresentation = {
  label: string;
  nextStep: string;
  originalCode: string | null;
};

const AUTHOR_REASON_PRESENTATION: Record<string, Omit<AozoraAuthorReasonPresentation, "originalCode">> = {
  official_flags_none_single_author_scope: {
    label: "公式フラグと単独著者の機械条件に一致",
    nextStep: "候補判定です。販売承認を意味しません。",
  },
  work_copyright_flag_present: {
    label: "作品の著作権フラグが「あり」です",
    nextStep: "商用利用許諾の確認が必要です。",
  },
  person_copyright_flag_present: {
    label: "関係者の著作権フラグが「あり」です",
    nextStep: "対象となる関係者と許諾状況を確認してください。",
  },
  work_copyright_flag_unknown_missing_or_conflicting: {
    label: "作品の著作権フラグが不明、欠落、または不一致です",
    nextStep: "青空文庫の最新カタログで作品の全行を確認してください。",
  },
  person_copyright_flag_unknown_missing_or_conflicting: {
    label: "関係者の著作権フラグが不明、欠落、または不一致です",
    nextStep: "関係者全員の公式フラグと役割を確認してください。",
  },
  catalog_identity_incomplete_or_conflicting: {
    label: "作品ID・作品名・関係者情報に不足または不一致があります",
    nextStep: "公式図書カードと拡充CSVの作品情報を照合してください。",
  },
  initial_single_author_scope_not_met: {
    label: "現在の単独著者コホート条件に一致しません",
    nextStep: "翻訳・翻案・共同著作・関係者の役割を個別に確認してください。",
  },
  source_metadata_conflict: {
    label: "底本などの書誌情報に矛盾があります",
    nextStep: "青空文庫の図書カードと本文の出典情報を照合してください。",
  },
  official_source_url_invalid: {
    label: "公式図書カード・本文配布先・XHTMLのURLを確認できません",
    nextStep: "青空文庫の公式URL形式と作品ID・人物IDの対応を確認してください。",
  },
  target_person_not_cataloged_as_author: {
    label: "対象作家がこの作品の著者として登録されていません",
    nextStep: "人物IDと公式カタログ上の関係者役割を確認してください。",
  },
  not_a_single_exclusive_author_record: {
    label: "対象作家だけの単独著者作品ではありません",
    nextStep: "共同著作・翻訳・編者など、他の権利者を個別に確認してください。",
  },
};

export function describeAozoraAuthorAssessmentReason(reasonCode: unknown): AozoraAuthorReasonPresentation {
  const originalCode = typeof reasonCode === "string" ? reasonCode : String(reasonCode ?? "");
  const known = AUTHOR_REASON_PRESENTATION[originalCode];
  if (known) return { ...known, originalCode: null };
  return {
    label: "未分類の確認事項",
    nextStep: "この理由コードに対応する説明が未登録です。内容を確認してから審査を続けてください。",
    originalCode: originalCode || "（コードなし）",
  };
}

export function getAozoraAuthorReviewStatusLabel(value: unknown): string {
  if (typeof value !== "string") return "未確認";
  return ({
    candidate: "候補・未審査",
    under_review: "審査中",
    approved: "審査承認済み",
    suspended: "審査停止中",
    rejected: "対象外",
  } as Record<string, string>)[value] ?? "未確認";
}

export function getAozoraAuthorPublicationStatusLabel(value: unknown): string {
  if (typeof value !== "string") return "未確認";
  return ({
    unpublished: "販売未公開",
    published: "販売公開中",
    suspended: "販売停止中",
  } as Record<string, string>)[value] ?? "未確認";
}

export function getAozoraAuthorLegalReviewStatusLabel(value: unknown): string {
  if (value === "confirmed") return "確認済みとして記録されています";
  if (value === "unconfirmed") return "未確認";
  return "未確認";
}

export function getAozoraAuthorAssessmentDispositionLabel(value: unknown): string {
  if (typeof value !== "string") return "未確認";
  return ({ candidate: "候補", hold: "保留", excluded: "除外" } as Record<string, string>)[value] ?? "未確認";
}

export function getAozoraAuthorCohortReadinessNotes(input: {
  reviewStatus: unknown;
  publicationStatus: unknown;
  commonPolicyReady: boolean;
  hasAssessment: boolean;
  classificationCurrent: boolean;
}): string[] {
  const notes: string[] = [];
  if (!input.commonPolicyReady) notes.push("共通権利基準が有効・法務確認済みではありません。作家の承認・販売公開はできません。");
  if (!input.hasAssessment) notes.push("公式カタログの審査記録がありません。先に調査してください。");
  else if (!input.classificationCurrent) notes.push("分類ルールまたは審査条件が現行版ではありません。公式情報の再調査が必要です。");
  if (input.reviewStatus === "candidate") notes.push("候補状態です。審査開始前のため、まだ承認できません。");
  if (input.reviewStatus === "suspended" || input.publicationStatus === "suspended") notes.push("停止中です。再審査へ戻すまで販売対象になりません。");
  if (input.reviewStatus === "rejected") notes.push("対象外として記録されています。販売対象になりません。");
  if (input.reviewStatus === "approved" && input.publicationStatus === "unpublished") notes.push("審査承認済みですが、販売公開はまだ行われていません。");
  if (notes.length === 0 && input.reviewStatus === "under_review" && input.commonPolicyReady && input.classificationCurrent) {
    notes.push("審査中です。承認には実際の確認根拠と権限者による操作が必要です。");
  }
  if (notes.length === 0 && input.reviewStatus === "approved" && input.publicationStatus === "published") {
    notes.push("審査承認・販売公開済みです。注文時にもサーバー側で権利状態を再確認します。");
  }
  if (notes.length === 0 && !["candidate", "under_review", "approved", "suspended", "rejected"].includes(String(input.reviewStatus))) {
    notes.push("状態を確認できません。販売可否は未確認として扱われます。");
  }
  return notes;
}

export function displayAuthorCohortAuditValue(value: unknown): string {
  return typeof value === "string" && value.trim() ? value.trim() : "未確認";
}

export function formatAuthorCohortAuditTimestamp(value: unknown): string {
  if (typeof value !== "string" || !Number.isFinite(Date.parse(value))) return "未確認";
  return new Date(value).toLocaleString("ja-JP", { timeZone: "Asia/Tokyo" });
}
