"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SESSION = /^cs_test_[A-Za-z0-9]+$/;
const ORDER_IDEMPOTENCY_SESSION_KEY = "amuhon-order-idempotency-key";

type Result = { status?: string; pageCount?: number; workCount?: number; title?: string; quotedAmountYen?: number | null };

export default function PrivateStagingOrderResult({ orderId: rawId, sessionId: rawSession, cancelled }: {
  orderId?: string; sessionId?: string; cancelled: boolean;
}) {
  const router = useRouter();
  const orderId = rawId && UUID.test(rawId) ? rawId : null;
  const sessionId = rawSession && SESSION.test(rawSession) ? rawSession : null;
  const [result, setResult] = useState<Result | null>(null);
  const [message, setMessage] = useState("");
  const [checking, setChecking] = useState(Boolean(orderId && sessionId && !cancelled));
  const [reopening, setReopening] = useState(false);

  useEffect(() => {
    if (!orderId) return;
    let active = true;
    const load = async () => {
      try {
        const response = await fetch(`/api/private-staging-order-flow/${encodeURIComponent(orderId)}/status`, { cache: "no-store", credentials: "same-origin" });
        if (!response.ok) throw new Error();
        const status = await response.json() as Result;
        if (active) {
          setResult(status);
          if (status.status === "assets_ready") {
            try { sessionStorage.removeItem(ORDER_IDEMPOTENCY_SESSION_KEY); } catch { /* Browser storage is optional. */ }
          }
        }
      } catch {
        if (active) setMessage("本人限定テスト注文を確認できません。運営者へお知らせください。");
      }
    };
    void load();
    if (sessionId && !cancelled) {
      void fetch(`/api/private-staging-order-flow/${encodeURIComponent(orderId)}/reconcile`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ sessionId }), cache: "no-store", credentials: "same-origin",
      }).then(async (response) => {
        if (!response.ok) throw new Error();
        await load();
        if (active) setMessage("");
      }).catch(() => {
        if (active) setMessage("決済状態はまだ確定できません。決済画面の結果を確認し、同じ注文の状態を再確認してください。");
      }).finally(() => { if (active) setChecking(false); });
    }
    return () => { active = false; };
  }, [orderId, sessionId, cancelled]);

  const paid = result?.status === "paid" || result?.status === "assets_ready";
  async function reopenSameCheckout() {
    if (!orderId || reopening || paid) return;
    setReopening(true);
    setMessage("");
    try {
      const response = await fetch(`/api/private-staging-order-flow/${encodeURIComponent(orderId)}/checkout`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: "{}", cache: "no-store", credentials: "same-origin",
      });
      const checkout = await response.json() as { checkoutUrl?: unknown; checkoutHost?: unknown; alreadyPaid?: boolean; error?: string };
      if (response.ok && checkout.alreadyPaid === true) {
        router.replace(`/order/private-test-result?order_id=${encodeURIComponent(orderId)}`);
        return;
      }
      if (!response.ok || typeof checkout.checkoutUrl !== "string" || typeof checkout.checkoutHost !== "string") {
        throw new Error(checkout.error ?? "同じCheckoutを再開できません。");
      }
      const url = new URL(checkout.checkoutUrl);
      if (url.protocol !== "https:" || url.username || url.password || url.port || url.hostname.toLowerCase() !== checkout.checkoutHost) {
        throw new Error("Checkout接続先を確認できません。");
      }
      window.location.assign(url.toString());
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "同じCheckoutを再開できません。");
      setReopening(false);
    }
  }
  return <main className="mx-auto max-w-2xl px-6 py-16 text-stone-800">
    <p className="text-sm font-semibold text-amber-800">本人限定・staging／Stripe test mode・発送と通知なし</p>
    <h1 className="mt-2 text-3xl font-bold">{paid ? "テスト決済を確認しました" : cancelled ? "Checkoutから戻りました" : "テスト決済を確認しています"}</h1>
    {!orderId && <p className="mt-5">注文情報を確認できません。</p>}
    {orderId && result && <section className="mt-5 rounded-lg border border-stone-200 bg-stone-50 p-5">
      <h2 className="font-bold">{result.title ?? "本人限定テスト注文"}</h2>
      <p className="mt-2">{result.workCount ?? "—"}作品・本文 {result.pageCount ?? "—"}ページ</p>
      {Number.isSafeInteger(result.quotedAmountYen) && <p>テスト価格：{new Intl.NumberFormat("ja-JP", { style: "currency", currency: "JPY" }).format(result.quotedAmountYen as number)}</p>}
      <p className="mt-2">状態：{result.status === "assets_ready" ? "運営画面で印刷データを取得できます" : result.status ?? "確認中"}</p>
    </section>}
    {checking && <p className="mt-5" role="status">Stripeと注文記録を照合中です。画面を再読み込みしても新しい決済は作られません。</p>}
    {message && <p className="mt-5 rounded bg-amber-50 p-4" role="alert">{message}</p>}
    {paid && <p className="mt-5 rounded bg-emerald-50 p-4">同じ注文を本人限定の運営画面に記録しました。通知と発送は行っていません。</p>}
    {cancelled && !paid && <p className="mt-5">この画面から再決済は開始しません。必要なら注文内容を確認して運営者へお知らせください。</p>}
    {cancelled && result?.status === "checkout_created" && <button className="mt-5 rounded-lg bg-stone-900 px-5 py-3 font-bold text-white disabled:opacity-50" type="button" onClick={() => void reopenSameCheckout()} disabled={reopening}>
      {reopening ? "同じCheckoutを確認中……" : "同じテストCheckoutを再開する"}
    </button>}
    {paid && <Link className="mt-6 inline-block underline" href="/admin">運営画面を開く</Link>}
    <Link className="mt-6 block underline" href="/">トップページへ戻る</Link>
  </main>;
}
