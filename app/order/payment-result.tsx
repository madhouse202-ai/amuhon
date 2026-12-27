"use client";

import { checkCurrentEdition, resumeMessage } from "@/lib/preprint-browser";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";

type CheckoutState = {
  resumeState?:string; canCheckout?:boolean;
  orderNumber?: string; title?: string; review?: boolean; fulfillmentConfirmed?: boolean; amountYen?: number;
  status?: string;
  pageCount?: number | null;
  filesVerified?: boolean;
  quotedAmountYen?: number | null;
  currency?: string | null;
};

export default function PaymentResult({ mode, orderId: rawOrderId, sessionId: rawSessionId }: {
  mode: "success" | "cancel";
  orderId?: string;
  sessionId?: string;
}) {
  const router = useRouter();
  const orderId = rawOrderId && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(rawOrderId)
    ? rawOrderId : null;
  const sessionId = rawSessionId && /^cs_(?:test|live)_[A-Za-z0-9]+$/.test(rawSessionId) ? rawSessionId : null;
  const [state, setState] = useState<CheckoutState | null>(null);
  const [message, setMessage] = useState("");
  const [retrying, setRetrying] = useState(mode === "success" && Boolean(sessionId));
  const [reconcileVersion, setReconcileVersion] = useState(0);

  useEffect(() => {
    if (!orderId) return;
    let active = true;
    let attempts = 0;
    let paidSeen = false;
    let loading=false;
    const load = async () => {
      if (loading || paidSeen) return;
      loading=true;
      try {
        const response = await fetch(`/api/orders/${encodeURIComponent(orderId)}/status`, {
          method:process.env.NEXT_PUBLIC_AMUHON_PREPRINT==="1" && mode==="cancel" ? "POST":"GET",
          cache: "no-store", credentials: "same-origin",
        });
        if (!response.ok) throw new Error("status_unavailable");
        const result = await response.json() as CheckoutState;
        if (active) {
          setState(result);
          paidSeen = result.status === "paid";
          if (paidSeen) {
            setMessage("");
            if (mode==="cancel") router.replace("/order/success?order_id="+orderId);
          }
        }
      } catch {
        if (active) { setState(null); setMessage("注文状況を確認できません。画面を再読み込みしてください。"); }
      } finally { loading=false; }
    };
    void load();
    if (mode === "success" && sessionId) {
      void fetch(`/api/orders/${encodeURIComponent(orderId)}/reconcile-payment`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sessionId }),
        cache: "no-store",
        credentials: "same-origin",
      }).then(async (response) => {
        if (!response.ok) throw new Error("reconciliation_unavailable");
        if (active) setMessage("");
      }).catch(() => {
        if (active && !paidSeen) setMessage("お支払いを確認中です。再決済せず、時間をおいて状況をご確認ください。");
      }).finally(() => {
        if (active) {
          setRetrying(false);
          void load();
        }
      });
    }
    const timer = window.setInterval(() => {
      attempts += 1;
      if (paidSeen || attempts >= 20) {
        window.clearInterval(timer);
        return;
      }
      void load();
    }, 3000);
    return () => { active = false; window.clearInterval(timer); };
  }, [mode, orderId, sessionId, reconcileVersion, router]);

  function retryPaymentReconciliation() {
    if (retrying) return;
    setMessage("");
    setRetrying(true);
    setReconcileVersion((version) => version + 1);
  }

  async function reopenCheckout() {
    if (!orderId || retrying) return;
    setRetrying(true);
    setMessage("");
    try {
      if (process.env.NEXT_PUBLIC_AMUHON_PREPRINT === "1") await checkCurrentEdition(orderId);
      const response = await fetch(`/api/orders/${encodeURIComponent(orderId)}/checkout`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: "{}", credentials: "same-origin",
      });
      const result = await response.json() as { checkoutUrl?: unknown; checkoutHost?: unknown; alreadyPaid?: boolean; error?: string };
      if (response.ok && result.alreadyPaid === true) {
        router.replace(`/order/success?order_id=${encodeURIComponent(orderId)}`);
        return;
      }
      if (!response.ok || typeof result.checkoutUrl !== "string") throw new Error(result.error ?? "決済画面を開けませんでした。");
      const url = new URL(result.checkoutUrl);
      if (url.protocol !== "https:" || url.username !== "" || url.password !== "" || url.port !== "" ||
          typeof result.checkoutHost !== "string" || url.hostname.toLowerCase() !== result.checkoutHost) {
        throw new Error("決済画面の接続先を確認できません。");
      }
      window.location.assign(url.toString());
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "決済画面を開けませんでした。");
      setRetrying(false);
    }
  }

  const paid = state?.status === "paid";
  return (
    <main className="mx-auto max-w-2xl px-6 py-16 text-stone-800">
      <h1 className="text-3xl font-bold">{paid ? "お支払いを確認しました" : mode === "success" ? "決済結果を確認しています" : "決済画面から戻りました"}</h1>
      {!orderId && <p className="mt-5">注文を確認できません。注文画面からもう一度お確かめください。</p>}
      {orderId && !paid && <p className="mt-5 rounded-lg bg-amber-50 p-4">{mode==="cancel" || state?.review ? resumeMessage(state?.resumeState) : "お支払いを確認しています。確認が完了すると、この画面が自動で切り替わります。"}</p>}
      {paid && <section role="status" aria-live="polite" className="mt-5 rounded-lg border border-emerald-300 bg-emerald-50 p-5">
        <h2 className="text-xl font-bold">{state?.review ? "入金確認済み・手配保留" : state?.fulfillmentConfirmed ? "注文完了" : "入金確認済み・手配状況確認中"}</h2>
        {state?.orderNumber && <p>注文番号 {state.orderNumber}　『{state.title}』　入金額 {state.amountYen}円</p>}
        {state?.fulfillmentConfirmed && !state.review && process.env.NEXT_PUBLIC_ORDER_LEAD_TIME && <p>発送目安 {process.env.NEXT_PUBLIC_ORDER_LEAD_TIME}</p>}
        {process.env.NEXT_PUBLIC_ORDER_SUPPORT && <p>お問い合わせ {process.env.NEXT_PUBLIC_ORDER_SUPPORT}</p>}
        <p className="mt-2">決済と注文記録を確認しました。この画面を再読み込みしても、同じ注文を照合するだけで新しい注文や決済は作成されません。</p>
        <p className="mt-2">次の手順：運営側が注文管理で本文PDF・表紙の生成状況と手配状況を確認します。購入者側で決済をやり直す必要はありません。</p>
      </section>}
      {state?.filesVerified && Number.isSafeInteger(state.quotedAmountYen) && (
        <p className="mt-4">本文 {state.pageCount}ページ・税込送料込み {new Intl.NumberFormat("ja-JP", { style: "currency", currency: "JPY" }).format(state.quotedAmountYen as number)}</p>
      )}
      {message && <p className="mt-4 text-red-700" role="alert">{message}</p>}
      {mode === "cancel" && orderId && !paid && state?.canCheckout && !state.review && (
        <button className="mt-6 rounded-lg bg-stone-900 px-5 py-3 font-bold text-white disabled:opacity-50" type="button" onClick={() => void reopenCheckout()} disabled={retrying}>
          {retrying ? "決済画面を確認中……" : "同じ注文の決済を再開する"}
        </button>
      )}
      {mode === "success" && orderId && !paid && (
        <>
          <p className="mt-4 text-sm text-stone-600">確認に時間がかかることがあります。お支払いをやり直す必要はありません。</p>
          {sessionId && <button className="mt-4 rounded-lg border border-stone-400 px-5 py-3 font-bold disabled:opacity-50" type="button" onClick={retryPaymentReconciliation} disabled={retrying}>
            {retrying ? "Stripeへ確認中……" : "決済状況を再確認する"}
          </button>}
        </>
      )}
      <Link className="mt-8 block underline" href="/">トップページへ戻る</Link>
    </main>
  );
}
