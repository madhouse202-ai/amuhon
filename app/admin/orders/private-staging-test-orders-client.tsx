"use client";

import { useEffect, useState } from "react";

type TestOrder = {
  orderId: string;
  profileId: "private-demo-28" | "private-demo-120";
  status: string;
  title: string;
  editorNotesSummary?: {
    introductionPageCount?: number;
    closingHeading?: "あとがき" | "おわりに";
    closingPageCount?: number;
  };
  pageCount: number;
  amountYen: number;
  currency: string;
  createdAt: string;
  paidAt: string | null;
  assetsReadyAt: string | null;
  testOnly: true;
};

function statusLabel(status: string) {
  if (status === "checkout_created") return "Stripe test決済待ち";
  if (status === "paid") return "テスト決済済み・生成待ち";
  if (status === "assets_ready") return "印刷データ取得可";
  if (status === "cancelled") return "キャンセル";
  return "停止";
}

export function PrivateStagingTestOrdersClient() {
  const [orders, setOrders] = useState<TestOrder[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (process.env.NODE_ENV !== "development") return;
    let active = true;
    fetch("/api/admin/private-staging-test-orders", { cache: "no-store", credentials: "same-origin" })
      .then(async (response) => {
        if (!response.ok) throw new Error("本人限定テスト注文を読み込めませんでした。");
        return response.json() as Promise<{ orders?: unknown }>;
      })
      .then((result) => {
        if (!Array.isArray(result.orders)) throw new Error("本人限定テスト注文の形式を確認できませんでした。");
        if (active) setOrders(result.orders as TestOrder[]);
      })
      .catch((reason: unknown) => { if (active) setError(reason instanceof Error ? reason.message : "本人限定テスト注文を読み込めませんでした。"); });
    return () => { active = false; };
  }, []);

  if (process.env.NODE_ENV !== "development") return null;
  return <section className="mt-10" aria-labelledby="private-test-orders-heading">
    <h2 id="private-test-orders-heading" className="text-xl font-bold">本人限定テスト注文 <span className="text-sm font-normal">staging／Stripe test</span></h2>
    <p className="mt-2 text-sm text-stone-600">通常注文・共通権利承認・通知・発送とは別の隔離記録です。</p>
    {error ? <p role="alert" className="mt-4 rounded bg-amber-50 p-4 text-amber-900">{error}</p> : !orders ?
      <p className="mt-4 text-sm text-stone-600">テスト注文を読み込み中…</p> : orders.length === 0 ?
        <p className="mt-4 text-sm text-stone-600">テスト注文はありません。</p> :
        <div className="mt-4 overflow-x-auto rounded border border-amber-300 bg-amber-50">
          <table className="w-full min-w-[780px] text-left text-sm">
            <thead><tr><th className="p-3">テスト注文</th><th className="p-3">書名</th><th className="p-3">ページ</th><th className="p-3">金額</th><th className="p-3">状態</th><th className="p-3">作成日時</th><th className="p-3">印刷データ</th></tr></thead>
            <tbody>{orders.map((order) => <tr key={order.orderId} className="border-t border-amber-200">
              <td className="p-3 font-mono text-xs">{order.orderId.slice(0, 8)}…</td>
              <td className="p-3">{order.title}{order.editorNotesSummary && <div className="mt-1 text-xs text-stone-600">編者文 {order.editorNotesSummary.introductionPageCount !== undefined ? `はじめに ${order.editorNotesSummary.introductionPageCount}p` : ""}{order.editorNotesSummary.closingHeading ? `${order.editorNotesSummary.introductionPageCount !== undefined ? "・" : ""}${order.editorNotesSummary.closingHeading} ${order.editorNotesSummary.closingPageCount}p` : ""}</div>}</td><td className="p-3">{order.pageCount}</td>
              <td className="p-3">{new Intl.NumberFormat("ja-JP").format(order.amountYen)}円・test</td>
              <td className="p-3">{statusLabel(order.status)}</td><td className="p-3">{new Date(order.createdAt).toLocaleString("ja-JP")}</td>
              <td className="p-3">{order.status === "assets_ready" ? <span className="flex gap-3">
                <a className="underline" href={`/api/admin/private-staging-test-orders/${encodeURIComponent(order.orderId)}/files/body`}>本文PDF</a>
                {order.profileId === "private-demo-120" && order.pageCount === 120 && <a className="underline" href={`/api/admin/private-staging-test-orders/${encodeURIComponent(order.orderId)}/files/body-revised-preview`}>修正版本文PDF</a>}
                <a className="underline" href={`/api/admin/private-staging-test-orders/${encodeURIComponent(order.orderId)}/files/cover`}>表紙PNG</a>
              </span> : "未生成"}</td>
            </tr>)}</tbody>
          </table>
        </div>}
  </section>;
}
