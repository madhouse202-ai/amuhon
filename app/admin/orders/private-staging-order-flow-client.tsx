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
  currency: string;
  createdAt: string;
  paidAt: string | null;
  assetsReadyAt: string | null;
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

export function PrivateStagingOrderFlowClient() {
  const [orders, setOrders] = useState<FlowOrder[] | null>(null);
  const [error, setError] = useState<string | null>(null);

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
  }, []);

  if (process.env.NODE_ENV !== "development") return null;
  return <section className="mt-10" aria-labelledby="private-staging-order-flow-heading">
    <h2 id="private-staging-order-flow-heading" className="text-xl font-bold">通常画面の本人限定テスト注文 <span className="text-sm font-normal">staging／Stripe test</span></h2>
    <p className="mt-2 text-sm text-stone-600">共通権利承認・通常注文・発送・通知・共有PDFキューから分離しています。</p>
    {error ? <p role="alert" className="mt-4 rounded bg-amber-50 p-4 text-amber-900">{error}</p> : !orders ?
      <p className="mt-4 text-sm text-stone-600">テスト注文を読み込み中…</p> : orders.length === 0 ?
        <p className="mt-4 text-sm text-stone-600">この経路のテスト注文はありません。</p> :
        <div className="mt-4 overflow-x-auto rounded border border-amber-300 bg-amber-50">
          <table className="w-full min-w-[880px] text-left text-sm">
            <thead><tr><th className="p-3">テスト注文</th><th className="p-3">本・作品順</th><th className="p-3">仕様</th><th className="p-3">テスト金額</th><th className="p-3">状態</th><th className="p-3">印刷データ</th></tr></thead>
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
            </tr>)}</tbody>
          </table>
        </div>}
  </section>;
}
