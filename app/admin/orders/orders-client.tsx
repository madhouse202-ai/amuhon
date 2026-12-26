"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { attentionStates, paymentLabel, paymentStates, type PaymentState } from "../../../lib/admin-payment-labels.ts";

type AdminOrderListItem = {
  id: string;
  orderNumber: string;
  title: string;
  pageCount: number | null;
  amountYen: number | null;
  currency: string | null;
  paymentState: PaymentState;
  fulfillmentStatus: string;
  createdAt: string;
};

function fulfillmentLabel(status: string) {
  return ({processing:"処理中",submitted:"入稿済み",shipped:"発送済み",on_hold:"保留",not_submitted:"未入稿"} as Record<string,string>)[status] ?? "要確認";
}

export function AdminOrdersClient() {
  const [orders, setOrders] = useState<AdminOrderListItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [filter,setFilter]=useState("all");
  const [offset,setOffset]=useState(0);
  const [total,setTotal]=useState(0);
  const [attention,setAttention]=useState(0);
  function show(value:string,start=0) {
    if(value===filter && start===offset) return;
    setOrders(null);
    setFilter(value);
    setOffset(start);
  }

  useEffect(() => {
    let active = true;
    fetch("/api/admin/orders?"+new URLSearchParams({filter,offset:String(offset)}), { cache: "no-store", credentials: "same-origin" })
      .then(async (response) => {
        if (!response.ok) throw new Error(response.status === 401 ? "ログイン状態を確認してください。" : response.status === 403 ? "管理者として許可されていません。" : "注文一覧を読み込めませんでした。");
        return response.json() as Promise<{ orders?: unknown; total:number; attention:number }>;
      })
      .then((result) => {
        if (!Array.isArray(result.orders)) throw new Error("注文一覧の形式を確認できませんでした。");
        if (active) {
          setOrders(result.orders as AdminOrderListItem[]);
          setTotal(result.total);
          setAttention(result.attention);
        }
      })
      .catch((reason: unknown) => { if (active) setError(reason instanceof Error ? reason.message : "注文一覧を読み込めませんでした。"); });
    return () => { active = false; };
  }, [filter,offset]);

  if (error) return <p role="alert" className="mt-6 rounded bg-red-50 p-4 text-red-800">{error}</p>;
  if (!orders) return <p className="mt-6 text-stone-600">注文を読み込み中…</p>;

  return (
    <div className="mt-6 overflow-x-auto rounded border border-stone-200 bg-white">
      <div className="flex flex-wrap items-center gap-3 p-3">
        <button type="button" className="rounded border border-amber-700 px-3 py-2 font-bold text-amber-900"
          onClick={()=>show("attention")}>決済の要確認 {attention}件</button>
        <label>決済状態 <select className="rounded border p-2" value={filter} onChange={e=>show(e.target.value)}>
          <option value="all">すべて</option><option value="attention">要確認のみ</option>
          {Object.entries(paymentStates).map(([key,label])=><option key={key} value={key}>{label}</option>)}
        </select></label>
        <span role="status">{total}件中 {orders.length ? offset+1 : 0}〜{offset+orders.length}件</span>
        {offset>0 && <button className="underline" onClick={()=>show(filter,offset-200)}>前へ</button>}
        {offset+200<total && <button className="underline" onClick={()=>show(filter,offset+200)}>次へ</button>}
      </div>
      <table className="w-full min-w-[760px] text-left text-sm">
        <thead className="bg-stone-100"><tr><th className="p-3">注文番号</th><th className="p-3">書名</th><th className="p-3">ページ</th><th className="p-3">価格</th><th className="p-3">決済</th><th className="p-3">製本入稿</th><th className="p-3">受付日時</th></tr></thead>
        <tbody>{orders.map((order) => <tr className="border-t border-stone-200" key={order.id}>
          <td className="p-3"><Link className="underline" href={`/admin/orders/${encodeURIComponent(order.id)}`}>{order.orderNumber}</Link></td>
          <td className="p-3">{order.title}</td><td className="p-3">{order.pageCount ?? "未確定"}</td>
          <td className="p-3">{Number.isSafeInteger(order.amountYen) ? `${new Intl.NumberFormat("ja-JP").format(order.amountYen as number)}円` : "未確定"}</td>
          <td className={attentionStates.includes(order.paymentState)?"bg-amber-50 p-3 font-bold text-amber-900":"p-3"}>{paymentLabel(order.paymentState)}</td><td className="p-3">{fulfillmentLabel(order.fulfillmentStatus)}</td>
          <td className="p-3">{new Date(order.createdAt).toLocaleString("ja-JP")}</td>
        </tr>)}</tbody>
      </table>
    </div>
  );
}
