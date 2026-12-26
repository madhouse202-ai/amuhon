export const paymentStates = {
  paid:"入金済み", pending:"決済中・照合待ち", review:"運営確認保留",
  multiple:"複数入金の疑い", mismatch:"決済情報の不一致", unknown:"履歴不足・照合不能", unpaid:"未決済",
};
export type PaymentState = keyof typeof paymentStates;
export const attentionStates:PaymentState[]=["multiple","mismatch","review","unknown"];
export function paymentLabel(state:PaymentState) {
  return Object.hasOwn(paymentStates,state) ? paymentStates[state] : paymentStates.unknown;
}
const labels:Record<string,string>={
  reserved:"決済試行を予約",dispatching:"決済画面の作成中",session:"決済画面を登録",paid:"入金済みの試行",
  closed:"終了した試行",legacy:"旧方式の決済記録",webhook:"入金通知を記録",
  MULTIPLE_PAYMENTS:"異なる決済への入金情報あり。重複の有無を確認してください。",
  REFERENCE_MISMATCH:"決済の識別子・金額・期限・確認情報のいずれかが不一致",
  EDITION_MISMATCH:"注文版・印刷データ・価格または注文状態が不一致",
  REVIEW_PENDING:"運営確認中に入金情報を受信",LATE_PAYMENT:"以前の決済試行への遅延入金",
  conflict:"決済画面の登録情報が競合","charge.dispute.created":"支払いへの異議申立て",
  "charge.refunded":"返金の記録","refund.failed":"返金処理の失敗",
};
export function paymentEventLabel(kind:string) {
  return Object.hasOwn(labels,kind)?labels[kind]:"内容を確認できない決済記録";
}
