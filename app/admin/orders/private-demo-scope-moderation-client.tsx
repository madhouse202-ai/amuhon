"use client";

import { useCallback, useEffect, useState } from "react";

type AuthorEntry = { personId: string; author: string; candidateWorkCount: number; blocked: boolean; reason: string | null };
type WorkEntry = { id: string; title: string; author: string; cardUrl: string; blocked: boolean; blockedByWork: boolean; blockedByAuthor: boolean; blockedReason: string | null };
type AuditEntry = { eventId: number; scopeType: "author" | "work"; subjectId: string; decision: "ng" | "restore"; reason: string; actorId: string; createdAt: string };
type ViewData = { authors: AuthorEntry[]; works: WorkEntry[]; workTotal: number; nextOffset: number; hasMore: boolean; history: AuditEntry[] };
type CheckoutImpact = { expired: number; alreadyPaid: number; unresolved: number };

function actionLabel(decision: AuditEntry["decision"]) {
  return decision === "ng" ? "NG停止" : "停止解除";
}

export function PrivateDemoScopeModerationClient() {
  const [data, setData] = useState<ViewData | null>(null);
  const [query, setQuery] = useState("");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const load = useCallback(async (q = "", offset = 0, append = false) => {
    setError("");
    try {
      const params = new URLSearchParams();
      if (q.trim()) params.set("q", q.trim());
      if (offset) params.set("offset", String(offset));
      const response = await fetch(`/api/admin/private-demo-scope?${params.toString()}`, { cache: "no-store", credentials: "same-origin" });
      if (!response.ok) throw new Error("対象範囲を読み込めませんでした。");
      const result = await response.json() as ViewData;
      setData((current) => append && current ? { ...result, works: [...current.works, ...result.works] } : result);
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : "対象範囲を読み込めませんでした。");
    }
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(() => { void load(); }, 0);
    return () => window.clearTimeout(timer);
  }, [load]);

  async function updateDecision(scopeType: "author" | "work", subjectId: string, decision: "ng" | "restore") {
    if (!reason.trim() || busy) {
      setError("操作理由を入力してください。");
      return;
    }
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const response = await fetch("/api/admin/private-demo-scope", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({ scopeType, subjectId, decision, reason }),
      });
      if (!response.ok) {
        const result = await response.json().catch(() => null) as { error?: unknown } | null;
        throw new Error(typeof result?.error === "string" ? result.error : "操作履歴を保存できませんでした。");
      }
      const result = await response.json() as { checkoutImpact?: CheckoutImpact };
      const impact = result.checkoutImpact;
      const impactNotice = decision === "ng" && impact
        ? `未完了Checkout期限切れ ${impact.expired}件、決済済み注文は保持 ${impact.alreadyPaid}件${impact.unresolved ? `、要確認 ${impact.unresolved}件` : ""}。`
        : "";
      setNotice(`${decision === "ng" ? "NG停止" : "停止解除"}を記録しました。${impactNotice}既存の注文・ファイルは削除していません。`);
      await load(query);
    } catch (updateError) {
      setError(updateError instanceof Error ? updateError.message : "操作履歴を保存できませんでした。");
    } finally {
      setBusy(false);
    }
  }

  if (process.env.NEXT_PUBLIC_AMUHON_PRIVATE_TEST_MODE !== "true") return null;
  return <section className="mt-10 rounded-2xl border border-amber-400 bg-amber-50 p-5" aria-labelledby="private-demo-scope-heading">
    <p className="text-sm font-semibold text-amber-900">本人限定・staging／Stripe test／非公開</p>
    <h2 id="private-demo-scope-heading" className="mt-1 text-xl font-bold">初期30作家テスト範囲のNG管理</h2>
    <p className="mt-2 text-sm">この候補範囲は選書テスト専用で、公開・販売の権利承認を意味しません。公開側の権利設定には反映しません。NG停止は本棚、注文開始、StripeテストCheckout作成時に再確認します。既にある未完了のテストCheckoutは期限切れにし、決済済み注文・注文記録・ファイルは削除しません。</p>
    <label className="mt-4 block text-sm font-semibold" htmlFor="private-demo-ng-reason">操作理由（必須・個人情報は記入しない）</label>
    <input id="private-demo-ng-reason" className="mt-1 min-h-11 w-full rounded border border-stone-400 bg-white px-3" maxLength={500} value={reason} onChange={(event) => setReason(event.target.value)} placeholder="停止または解除の理由" />
    {error && <p role="alert" className="mt-3 rounded bg-red-50 p-3 text-red-800">{error}</p>}
    {notice && <p role="status" className="mt-3 rounded bg-emerald-50 p-3 text-emerald-900">{notice}</p>}

    <h3 className="mt-6 font-bold">作家</h3>
    {!data && !error && <p className="mt-2 text-sm">読み込み中…</p>}
    {data && <ul className="mt-2 grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
      {data.authors.map((author) => <li key={author.personId} className="rounded-lg border border-stone-200 bg-white p-3">
        <div className="flex items-start justify-between gap-2">
          <div><strong>{author.author}</strong><p className="text-xs text-stone-600">テスト候補 {author.candidateWorkCount}作品</p></div>
          <span className={author.blocked ? "rounded bg-red-100 px-2 py-1 text-xs text-red-900" : "rounded bg-emerald-100 px-2 py-1 text-xs text-emerald-900"}>{author.blocked ? "NG停止中" : "選択可"}</span>
        </div>
        {author.blocked && author.reason && <p className="mt-2 text-xs text-stone-700">理由：{author.reason}</p>}
        <button className="mt-3 min-h-10 rounded border border-stone-400 px-3 text-sm disabled:opacity-50" type="button" onClick={() => void updateDecision("author", author.personId, author.blocked ? "restore" : "ng")} disabled={busy}>
          {author.blocked ? "作家のNGを解除" : "作家をNG停止"}
        </button>
      </li>)}
    </ul>}

    <h3 className="mt-7 font-bold">作品単位のNG管理</h3>
    <form className="mt-2 flex flex-wrap gap-2" onSubmit={(event) => { event.preventDefault(); void load(query); }}>
      <label className="sr-only" htmlFor="private-demo-work-search">初期30作家の作品を検索</label>
      <input id="private-demo-work-search" className="min-h-11 min-w-60 flex-1 rounded border border-stone-400 bg-white px-3" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="作品名・作家名で検索" />
      <button className="min-h-11 rounded bg-stone-900 px-4 font-semibold text-white disabled:opacity-50" type="submit" disabled={busy}>検索</button>
    </form>
    {data && query.trim() && <>
      <p className="mt-2 text-sm text-stone-600">{data.workTotal}件中 {data.works.length}件</p>
      <ul className="mt-2 space-y-2">
        {data.works.map((work) => <li key={work.id} className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-stone-200 bg-white p-3">
          <div><strong>{work.title}</strong><p className="text-sm text-stone-600">{work.author}</p>{work.blockedReason && <p className="text-xs text-red-800">{work.blockedByAuthor && !work.blockedByWork ? "作家の停止理由" : "作品の停止理由"}：{work.blockedReason}</p>}{work.blockedByAuthor && !work.blockedByWork && <p className="text-xs text-red-800">作家NGの影響で停止中です。作家側の停止を解除してください。</p>}</div>
          <div className="flex items-center gap-3"><a className="text-sm underline" href={work.cardUrl} target="_blank" rel="noreferrer">図書カード</a>
            {work.blockedByAuthor && !work.blockedByWork ? <span className="text-sm text-stone-600">作家停止中</span> : <button className="min-h-10 rounded border border-stone-400 px-3 text-sm disabled:opacity-50" type="button" onClick={() => void updateDecision("work", work.id, work.blockedByWork ? "restore" : "ng")} disabled={busy}>
              {work.blockedByWork ? "作品のNGを解除" : "作品をNG停止"}
            </button>}</div>
        </li>)}
      </ul>
      {data.hasMore && <button className="mt-3 min-h-10 rounded border border-stone-400 px-4" type="button" onClick={() => void load(query, data.nextOffset, true)} disabled={busy}>次の25件</button>}
    </>}

    <h3 className="mt-7 font-bold">操作履歴</h3>
    {data && data.history.length === 0 ? <p className="mt-2 text-sm text-stone-600">まだ操作履歴はありません。</p> : data && <div className="mt-2 max-h-72 overflow-auto rounded border border-stone-200 bg-white">
      <ul className="divide-y divide-stone-200">
        {data.history.map((event) => <li key={event.eventId} className="p-3 text-sm">
          <p><strong>{event.scopeType === "author" ? "作家" : "作品"}・{actionLabel(event.decision)}</strong>／対象 {event.subjectId}／操作者：管理者</p>
          <p className="mt-1">理由：{event.reason}</p>
          <time className="text-xs text-stone-500" dateTime={event.createdAt}>{new Date(event.createdAt).toLocaleString("ja-JP")}</time>
        </li>)}
      </ul>
    </div>}
  </section>;
}
