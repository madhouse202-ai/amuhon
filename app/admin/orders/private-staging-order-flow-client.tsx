"use client";

import { useEffect, useState } from "react";

type FlowOrder = {
  orderId: string;
  status: string;
  title: string;
  editor: string;
  editorNotesSummary?: {
    introductionPageCount?: number;
    closingHeading?: "あとがき" | "おわりに";
    closingPageCount?: number;
  };
  workCount: number;
  works: Array<{ id: string; title: string; author: string; cardUrl: string }>;
  pageCount: number;
  coverStyle: string;
  coverColor: string;
  amountYen: number | null;
  pricingVersion: string | null;
  currency: string;
  createdAt: string;
  paidAt: string | null;
  assetsReadyAt: string | null;
  workerRequestedAt: string | null;
  pdfWorkerState: "not_requested" | "queued" | "rendering" | "succeeded" | "failed" | "rights_stopped";
  notificationCaptureState: "not_requested" | "queued" | "sending" | "captured" | "failed";
  renderedPageCount: number | null;
  testOnly: true;
};

function statusLabel(status: string) {
  if (status === "draft") return "ファイル確認前";
  if (status === "files_ready") return "印刷データ確認済み・決済前";
  if (status === "checkout_created") return "Stripe test決済待ち";
  if (status === "paid") return "テスト決済済み・印刷データ整理中";
  if (status === "assets_ready") return "取得可能・発送なし";
  if (status === "cancelled") return "キャンセル";
  return "停止";
}

function pdfWorkerLabel(state: FlowOrder["pdfWorkerState"]) {
  return ({
    not_requested: "未依頼",
    queued: "待機",
    rendering: "生成中",
    succeeded: "完了",
    failed: "要確認",
    rights_stopped: "本人限定範囲の停止",
  } as const)[state];
}

function notificationCaptureLabel(state: FlowOrder["notificationCaptureState"]) {
  return ({
    not_requested: "未依頼",
    queued: "待機",
    sending: "テンプレート確認中",
    captured: "送信なしで確認済み",
    failed: "要確認",
  } as const)[state];
}

export function PrivateStagingOrderFlowClient() {
  const [orders, setOrders] = useState<FlowOrder[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [actionMessage, setActionMessage] = useState<string | null>(null);
  const [busyOrderId, setBusyOrderId] = useState<string | null>(null);
  const [reloadRevision, setReloadRevision] = useState(0);

  useEffect(() => {
    let active = true;
    fetch("/api/admin/private-staging-order-flow", { cache: "no-store", credentials: "same-origin" })
      .then(async (response) => {
        if (!response.ok) throw new Error("本人限定テスト注文を読み込めませんでした。");
        return response.json() as Promise<{ orders?: unknown }>;
      })
      .then((result) => {
        if (!Array.isArray(result.orders)) throw new Error("本人限定テスト注文の形式を確認できませんでした。");
        if (active) setOrders(result.orders as FlowOrder[]);
      })
      .catch((reason: unknown) => { if (active) setError(reason instanceof Error ? reason.message : "本人限定テスト注文を読み込めませんでした。"); });
    return () => { active = false; };
  }, [reloadRevision]);

  async function requestWorkerProcessing(order: FlowOrder) {
    if (busyOrderId) return;
    setBusyOrderId(order.orderId);
    setActionMessage(null);
    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 15_000);
      const response = await fetch(`/api/admin/private-staging-order-flow/${encodeURIComponent(order.orderId)}/worker`, {
        method: "POST",
        cache: "no-store",
        credentials: "same-origin",
        signal: controller.signal,
      });
      clearTimeout(timeout);
      const result = await response.json() as { state?: unknown; error?: unknown };
      if (!response.ok) throw new Error(typeof result.error === "string" ? result.error : "Worker処理を依頼できませんでした。");
      setActionMessage(result.state === "already_requested"
        ? "この注文のWorker処理はすでに依頼済みです。二重依頼は記録されません。"
        : "指定注文のPDF生成と送信なし通知プレビューを依頼しました。実メールは送信されません。");
      setReloadRevision((value) => value + 1);
    } catch (reason) {
      setActionMessage(reason instanceof DOMException && reason.name === "AbortError"
        ? "依頼の応答が時間内にありませんでした。依頼状態を再読み込みして確認してください。二重依頼は行わないでください。"
        : reason instanceof Error ? reason.message : "Worker処理を依頼できませんでした。");
    } finally {
      setBusyOrderId(null);
    }
  }

  if (process.env.NODE_ENV !== "development") return null;
  return <section className="mt-10" aria-labelledby="private-staging-order-flow-heading">
    <h2 id="private-staging-order-flow-heading" className="text-xl font-bold">通常画面の本人限定テスト注文 <span className="text-sm font-normal">staging／Stripe test</span></h2>
    <p className="mt-2 text-sm text-stone-600">共通権利承認・通常注文・発送・通知・共有PDFキューから分離しています。</p>
    <p className="mt-1 text-sm text-stone-600">管理者認証後、指定注文だけを明示してPDF Workerへ依頼できます。通知は既存テンプレートの送信なしプレビューとして記録し、外部メールは送信しません。</p>
    {actionMessage && <p role="status" className="mt-3 rounded bg-green-50 p-3 text-sm text-green-900">{actionMessage}</p>}
    {error ? <p role="alert" className="mt-4 rounded bg-amber-50 p-4 text-amber-900">{error}</p> : !orders ?
      <p className="mt-4 text-sm text-stone-600">テスト注文を読み込み中…</p> : orders.length === 0 ?
        <p className="mt-4 text-sm text-stone-600">この経路のテスト注文はありません。</p> :
        <div className="mt-4 overflow-x-auto rounded border border-amber-300 bg-amber-50">
          <table className="w-full min-w-[880px] text-left text-sm">
            <thead><tr><th className="p-3">テスト注文</th><th className="p-3">本・作品順</th><th className="p-3">仕様</th><th className="p-3">テスト金額</th><th className="p-3">状態</th><th className="p-3">印刷データ</th><th className="p-3">Worker確認</th></tr></thead>
            <tbody>{orders.map((order) => <tr key={order.orderId} className="border-t border-amber-200 align-top">
              <td className="p-3 font-mono text-xs">{order.orderId.slice(0, 8)}…</td>
              <td className="p-3"><strong>{order.title}</strong>{order.editorNotesSummary && <p className="mt-1 text-xs text-stone-600">編者文 {order.editorNotesSummary.introductionPageCount !== undefined ? `はじめに ${order.editorNotesSummary.introductionPageCount}p` : ""}{order.editorNotesSummary.closingHeading ? `${order.editorNotesSummary.introductionPageCount !== undefined ? "・" : ""}${order.editorNotesSummary.closingHeading} ${order.editorNotesSummary.closingPageCount}p` : ""}</p>}<ol className="mt-2 list-inside list-decimal space-y-1">
                {order.works.map((work) => <li key={work.id}>{work.title} — {work.author} <a className="underline" href={work.cardUrl} target="_blank" rel="noreferrer">図書カード</a></li>)}
              </ol></td>
              <td className="p-3">{order.workCount}作品・{order.pageCount}ページ<br />表紙 {order.coverColor}／{order.coverStyle}</td>
              <td className="p-3">{order.amountYen === null ? "価格未設定" : `${new Intl.NumberFormat("ja-JP").format(order.amountYen)}円・test`}</td>
              <td className="p-3">{statusLabel(order.status)}<br /><span className="text-xs">{new Date(order.createdAt).toLocaleString("ja-JP")}</span></td>
              <td className="p-3">{order.status === "assets_ready" ? <span className="flex flex-col gap-2">
                <a className="underline" href={`/api/admin/private-staging-order-flow/${encodeURIComponent(order.orderId)}/files/body`}>本文PDFを取得</a>
                <a className="underline" href={`/api/admin/private-staging-order-flow/${encodeURIComponent(order.orderId)}/files/cover`}>表紙PNGを取得</a>
              </span> : "決済・検証後"}</td>
              <td className="p-3">
                <p>PDF {pdfWorkerLabel(order.pdfWorkerState)}／通知プレビュー {notificationCaptureLabel(order.notificationCaptureState)}</p>
                {order.pdfWorkerState === "succeeded" && order.renderedPageCount === order.pageCount && <span className="my-2 flex flex-col gap-2">
                  <a className="underline" href={`/api/admin/private-staging-order-flow/${encodeURIComponent(order.orderId)}/worker-files/body`}>Worker本文PDF</a>
                  <a className="underline" href={`/api/admin/private-staging-order-flow/${encodeURIComponent(order.orderId)}/worker-files/cover`}>Worker表紙PNG</a>
                </span>}
                {order.status === "assets_ready" && order.pricingVersion && order.pdfWorkerState === "not_requested" &&
                  <button className="mt-2 rounded border border-amber-700 px-3 py-2 text-xs font-semibold disabled:opacity-50" type="button"
                    disabled={busyOrderId !== null} onClick={() => void requestWorkerProcessing(order)}>
                    {busyOrderId === order.orderId ? "依頼中…" : "指定注文のWorker処理を依頼"}
                  </button>}
                {order.pdfWorkerState === "rights_stopped" && <p className="mt-2 text-xs text-red-800">現在の本人限定停止設定によりPDF処理を停止しました。</p>}
              </td>
            </tr>)}</tbody>
          </table>
        </div>}
  </section>;
}
