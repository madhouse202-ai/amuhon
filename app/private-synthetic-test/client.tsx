"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { PRIVATE_SYNTHETIC_WORKS } from "@/lib/private-synthetic-order-fixtures";
import { quoteOrderPrice } from "@/lib/order-pricing";

type PublicOrder = {
  orderId: string;
  status: string;
  title: string;
  editor: string;
  workCount: number;
  works: Array<{ id: string; title: string; author: string }>;
  pageCount: number;
  coverColor: string;
  amountYen: number;
  currency: string;
  pricingVersion: string;
  checkoutReady: boolean;
  notificationCaptureState: string;
  createdAt: string;
  paidAt: string | null;
};

type CapturedMessage = { notificationType: string; subject: string; to: string[]; capturedAt: string };
type InboxSnapshot = {
  phase: "idle" | "loading" | "loaded" | "error";
  messages: CapturedMessage[];
};
const ORDER_STORAGE_KEY = "amuhon-private-synthetic-order-id";
const IDEMPOTENCY_STORAGE_KEY = "amuhon-private-synthetic-idempotency-key";

const PRICE_BANDS = [
  [24, 50], [51, 100], [101, 150], [151, 200], [201, 250],
  [251, 300], [301, 350], [351, 400], [401, 450], [451, 500],
] as const;

export default function PrivateSyntheticTestPage() {
  const [title, setTitle] = useState("Synthetic Test Book");
  const [editor, setEditor] = useState("Synthetic Operator");
  const [pageCount, setPageCount] = useState(24);
  const [coverColor, setCoverColor] = useState<"red" | "blue" | "green">("green");
  const [selected, setSelected] = useState<string[]>([PRIVATE_SYNTHETIC_WORKS[0].id]);
  const [order, setOrder] = useState<PublicOrder | null>(null);
  const [inbox, setInbox] = useState<InboxSnapshot>({ phase: "idle", messages: [] });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const requestKey = useRef<string | null>(null);
  const refreshInFlight = useRef(false);
  const quote = useMemo(() => quoteOrderPrice(pageCount), [pageCount]);

  const refresh = useCallback(async (orderId: string) => {
    if (refreshInFlight.current) return;
    refreshInFlight.current = true;
    try {
      const response = await fetch(`/api/private-synthetic-order-flow/${encodeURIComponent(orderId)}`, {
        cache: "no-store",
        signal: AbortSignal.timeout(10_000),
      });
      if (!response.ok) throw new Error("試験注文の状態を取得できません。");
      const body = await response.json() as { order?: PublicOrder };
      if (!body.order) throw new Error("試験注文の応答を確認できません。");
      setOrder(body.order);
      if (body.order.status === "paid") {
        setInbox((current) => current.phase === "loaded" ? current : { ...current, phase: "loading" });
        try {
          const inboxResponse = await fetch("/api/private-synthetic-order-flow/inbox", {
            cache: "no-store",
            signal: AbortSignal.timeout(10_000),
          });
          if (!inboxResponse.ok) throw new Error("試験メール受信箱を取得できません。");
          const payload = await inboxResponse.json() as { messages?: CapturedMessage[] };
          const messages = payload.messages;
          if (!Array.isArray(messages)) throw new Error("試験メール受信箱の応答を確認できません。");
          setInbox((current) => messages.length < current.messages.length
            ? current
            : { phase: "loaded", messages });
        } catch {
          setInbox((current) => ({ ...current, phase: "error" }));
        }
      } else {
        setInbox({ phase: "idle", messages: [] });
      }
    } finally {
      refreshInFlight.current = false;
    }
  }, []);

  useEffect(() => {
    const orderId = new URLSearchParams(window.location.search).get("order_id") || sessionStorage.getItem(ORDER_STORAGE_KEY);
    if (!orderId) return;
    let active = true;
    let timer: number | undefined;
    const poll = async () => {
      try {
        if (active) await refresh(orderId);
      } catch { /* Status is refreshed on the next poll. */ }
      if (active) timer = window.setTimeout(() => void poll(), 2500);
    };
    void poll();
    return () => { active = false; if (timer !== undefined) window.clearTimeout(timer); };
  }, [refresh]);

  async function createOrder() {
    setBusy(true); setError(null);
    try {
      requestKey.current ??= sessionStorage.getItem(IDEMPOTENCY_STORAGE_KEY) || crypto.randomUUID();
      sessionStorage.setItem(IDEMPOTENCY_STORAGE_KEY, requestKey.current);
      const response = await fetch("/api/private-synthetic-order-flow", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ idempotencyKey: requestKey.current, title, editor, pageCount, coverColor, workIds: selected }),
      });
      const body = await response.json() as { order?: PublicOrder; error?: string };
      if (!response.ok || !body.order) throw new Error(body.error ?? "合成テスト注文を作成できませんでした。");
      sessionStorage.setItem(ORDER_STORAGE_KEY, body.order.orderId);
      setInbox({ phase: "idle", messages: [] });
      setOrder(body.order);
    } catch (reason) { setError(reason instanceof Error ? reason.message : "合成テスト注文を作成できませんでした。"); }
    finally { setBusy(false); }
  }

  async function startCheckout() {
    if (!order) return;
    setBusy(true); setError(null);
    try {
      const response = await fetch(`/api/private-synthetic-order-flow/${encodeURIComponent(order.orderId)}/checkout`, { method: "POST" });
      const body = await response.json() as { checkoutUrl?: string; alreadyPaid?: boolean; error?: string };
      if (body.alreadyPaid) { await refresh(order.orderId); return; }
      if (!response.ok || !body.checkoutUrl || new URL(body.checkoutUrl).hostname !== "checkout.stripe.com") {
        throw new Error(body.error ?? "Stripe test Checkoutを開始できませんでした。");
      }
      window.location.assign(body.checkoutUrl);
    } catch (reason) { setError(reason instanceof Error ? reason.message : "Stripe test Checkoutを開始できませんでした。"); }
    finally { setBusy(false); }
  }

  function toggleWork(id: string) {
    requestKey.current = null;
    setSelected((current) => current.includes(id) ? current.filter((item) => item !== id) : [...current, id]);
    setOrder(null);
  }

  return <main className="mx-auto max-w-3xl px-5 py-10 text-stone-900">
    <div className="rounded-lg border-2 border-amber-500 bg-amber-50 p-4">
      <strong>本人限定・合成データのみ・Stripe test</strong>
      <p className="mt-1 text-sm">架空作品と生成したテスト本文・表紙だけを使用します。通常注文・権利承認・通常通知outbox・PDF worker・発送処理には接続しません。メールはこのローカル画面の受信箱にだけ記録します。</p>
    </div>

    <h1 className="mt-7 text-2xl font-bold">合成データの価格・決済通し試験</h1>
    <p className="mt-2 text-sm text-stone-700">Stripeサンドボックスへはテスト用メールアドレス（配送不能ドメイン）を固定送信し、顧客情報は入力しません。</p>

    {!order && <section className="mt-6 space-y-5 rounded-lg border p-5">
      <label className="block">書名<input className="mt-1 block w-full rounded border p-2" value={title} maxLength={120} onChange={(event) => { requestKey.current = null; setTitle(event.target.value); }} /></label>
      <label className="block">編者名<input className="mt-1 block w-full rounded border p-2" value={editor} maxLength={80} onChange={(event) => { requestKey.current = null; setEditor(event.target.value); }} /></label>
      <label className="block">本文ページ数（24〜500・偶数）<input className="mt-1 block w-full rounded border p-2" type="number" min={24} max={500} step={2} value={pageCount} onChange={(event) => { requestKey.current = null; setPageCount(Number(event.target.value)); }} /></label>
      <fieldset><legend>表紙色</legend><div className="mt-2 flex gap-4">{(["red", "blue", "green"] as const).map((color) => <label key={color} className="flex items-center gap-2"><input type="radio" name="cover" checked={coverColor === color} onChange={() => { requestKey.current = null; setCoverColor(color); }} />{color}</label>)}</div></fieldset>
      <fieldset><legend>架空作品（3作）</legend><div className="mt-2 space-y-2">{PRIVATE_SYNTHETIC_WORKS.map((work) => <label key={work.id} className="flex items-start gap-2"><input type="checkbox" checked={selected.includes(work.id)} onChange={() => toggleWork(work.id)} /><span><strong>{work.title}</strong> — {work.author}<br /><span className="text-sm text-stone-600">{work.text}</span></span></label>)}</div></fieldset>
      <p className="rounded bg-stone-50 p-3">現在価格：{quote ? `${new Intl.NumberFormat("ja-JP").format(quote.amountYen)}円（税込・送料込み）` : "対象外のページ数"}</p>
      <details><summary className="cursor-pointer">価格帯を確認</summary><ul className="mt-2 grid grid-cols-2 gap-1 text-sm">{PRICE_BANDS.map(([min, max]) => { const price = quoteOrderPrice(min); return <li key={min}>{min}〜{max}ページ：{price ? `${price.amountYen.toLocaleString("ja-JP")}円` : "対象外"}</li>; })}</ul></details>
      <button disabled={busy || !quote || selected.length === 0} onClick={() => void createOrder()} className="rounded bg-stone-900 px-5 py-3 font-semibold text-white disabled:opacity-50">{busy ? "合成ファイルを準備中…" : "テスト注文を準備"}</button>
    </section>}

    {order && <section className="mt-6 rounded-lg border p-5">
      <h2 className="text-xl font-bold">{order.title}</h2>
      <p className="mt-2">{order.works.map((work, index) => `${index + 1}. ${work.title} — ${work.author}`).join("／")}</p>
      <p className="mt-2">{order.pageCount}ページ・表紙 {order.coverColor}・{order.amountYen.toLocaleString("ja-JP")}円・価格版 {order.pricingVersion}</p>
      <p className="mt-2">注文状態：{order.status === "paid" ? "Stripe test決済済み" : order.status === "checkout_created" ? "Checkout作成済み・支払い待ち" : "合成本文PDF・表紙PNG生成済み"}</p>
      {order.status === "files_ready" && <button disabled={busy} onClick={() => void startCheckout()} className="mt-4 rounded bg-stone-900 px-5 py-3 font-semibold text-white disabled:opacity-50">Stripe test Checkoutへ</button>}
      {order.status === "checkout_created" && <p className="mt-3 text-sm">同じ注文のCheckoutを再利用します。新規注文や再決済を重ねないでください。</p>}
      {order.status === "paid" && <div className="mt-4 rounded bg-green-50 p-4"><strong>テスト決済後の注文状態：{order.status}</strong><p aria-live="polite">{inbox.phase === "loaded"
        ? `通知受信箱：${inbox.messages.length}件（送信なし・localhost内だけ）`
        : inbox.phase === "error"
          ? `通知受信箱：取得失敗（現在表示 ${inbox.messages.length}件。自動再確認中）`
          : `通知受信箱：確認中（現在表示 ${inbox.messages.length}件）`}</p><ul className="mt-2 list-disc pl-5">{inbox.messages.map((message, index) => <li key={`${message.notificationType}:${message.capturedAt}:${index}`}>{message.notificationType}：{message.subject}</li>)}</ul></div>}
    </section>}

    {error && <p role="alert" className="mt-4 rounded bg-red-50 p-3 text-red-800">{error}</p>}
    <p className="mt-8 text-xs text-stone-500">テスト記録は専用のstagingテスト表のみです。実作品、販売承認、注文テーブル、通知outbox、公開、発送は変更しません。</p>
  </main>;
}
