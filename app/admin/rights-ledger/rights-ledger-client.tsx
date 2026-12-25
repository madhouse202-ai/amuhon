"use client";

import { useMemo, useState } from "react";

type Party = { personId?: string | null; name: string; role: string; birthDate?: string; deathDate?: string; copyrightFlag: string };
type HistoryItem = { kind: string; action: string; reason: string; evidenceReference?: string | null; createdAt: string; stale: boolean };
type RightsDecision = { decision: string; reason: string; evidenceReference: string; licenseReference?: string | null; stale: boolean; createdAt: string };
type PolicyActivationEvent = { action: string; policyVersion: string; actor?: string; legalReviewedBy: string; legalReviewEvidence: string; reason?: string | null; affectedWorkCount?: number | null; createdAt: string };
type PolicyVersionHistory = { policyVersion: string; status: string; legalReviewStatus: string; createdAt: string; updatedAt: string };
export type RightsLedgerSummary = {
  totalWorks: number;
  automaticClassCounts: { A: number; B: number; C: number };
  effectiveClassCounts: { A: number; B: number; C: number };
  formalApprovalCounts: { approved: number; unapproved: number; suspended: number };
  aApprovalTargetCount: number;
  policyActive: boolean;
  policyVersion?: string | null;
  approvalPreview: Array<{ workId: string; title: string; author: string }>;
};
export type RightsPolicyState = {
  policyVersion?: string;
  activePolicyVersion?: string | null;
  status: string;
  legalReviewStatus: string;
  legalReviewedBy?: string | null;
  legalReviewedAt?: string | null;
  legalReviewEvidence?: string | null;
  activationEvents: PolicyActivationEvent[];
  policyVersions?: PolicyVersionHistory[];
  summary: RightsLedgerSummary | null;
  ready: boolean;
};
export type RightsLedgerItem = {
  workId: string; title: string; author: string; authorDeathDates: string[]; cardUrl: string;
  workCopyrightFlags: string[]; personCopyrightFlags: string[]; oldInitial30Class?: string | null; acquiredDate?: string;
  officialClassification: string; automaticClass: "A" | "B" | "C"; automaticReasons: string[];
  technicalStatus: string; formalApprovalStatus: string; publicationStatus: string; effectiveClass: "A" | "B" | "C";
  manualStop: boolean; isInitial30: boolean; isTranslation: boolean; distinctAuthorCount: number; otherRoleCount: number;
  rightsFactsSha256: string; baseInformation: string; sourceData: Record<string, unknown>;
  contributors: Array<{ name: string; role: string }>; parties: Party[]; latestDecision?: RightsDecision | null; history: HistoryItem[];
};

type Props = { initialItems: RightsLedgerItem[]; initialTotal: number; initialError: string; initialPolicy: RightsPolicyState };
const PAGE_SIZE = 50;
const badgeClass: Record<string, string> = {
  A: "bg-emerald-100 text-emerald-900", B: "bg-amber-100 text-amber-900", C: "bg-rose-100 text-rose-900",
  "承認済み": "bg-emerald-100 text-emerald-900", "未承認": "bg-stone-100 text-stone-700", "承認停止": "bg-rose-100 text-rose-900",
  "公開中": "bg-emerald-100 text-emerald-900", "未公開": "bg-stone-100 text-stone-700", "停止中": "bg-rose-100 text-rose-900",
  "著作権あり": "bg-rose-100 text-rose-900", "著作権なし": "bg-emerald-100 text-emerald-900", "不明": "bg-amber-100 text-amber-900",
};
const badge = (value: string) => <span className={`inline-flex rounded px-2 py-0.5 text-xs font-semibold ${badgeClass[value] ?? "bg-slate-100 text-slate-700"}`}>{value}</span>;

export function RightsLedgerClient({ initialItems, initialTotal, initialError, initialPolicy }: Props) {
  const [items, setItems] = useState(initialItems);
  const [total, setTotal] = useState(initialTotal);
  const [error, setError] = useState(initialError);
  const [query, setQuery] = useState("");
  const [classification, setClassification] = useState("");
  const [initial30, setInitial30] = useState("");
  const [translation, setTranslation] = useState("");
  const [coauthored, setCoauthored] = useState("");
  const [offset, setOffset] = useState(0);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [manualClass, setManualClass] = useState("B");
  const [technicalStatus, setTechnicalStatus] = useState("未確認");
  const [reason, setReason] = useState("");
  const [evidence, setEvidence] = useState("");
  const [license, setLicense] = useState("");
  const [editionSha, setEditionSha] = useState("");
  const [policy, setPolicy] = useState(initialPolicy);
  const [legalReviewer, setLegalReviewer] = useState("");
  const [legalReviewedAt, setLegalReviewedAt] = useState("");
  const [legalEvidence, setLegalEvidence] = useState("");
  const [confirmActualReview, setConfirmActualReview] = useState(false);
  const [confirmTargetCount, setConfirmTargetCount] = useState(false);
  const [deactivationReason, setDeactivationReason] = useState("");
  const [confirmDeactivation, setConfirmDeactivation] = useState(false);
  const [confirmReactivation, setConfirmReactivation] = useState(false);
  const [busy, setBusy] = useState(false);
  const selected = useMemo(() => items.find((item) => item.workId === selectedId) ?? null, [items, selectedId]);

  async function load(nextOffset = 0) {
    setBusy(true); setError("");
    const params = new URLSearchParams({ q: query.trim(), limit: String(PAGE_SIZE), offset: String(nextOffset) });
    if (classification) params.set("class", classification);
    if (initial30) params.set("initial30", initial30);
    if (translation) params.set("translation", translation);
    if (coauthored) params.set("coauthored", coauthored);
    try {
      const response = await fetch(`/api/admin/rights-ledger?${params}`, { cache: "no-store" });
      const data = await response.json();
      if (!response.ok || !Array.isArray(data.items) || !Number.isSafeInteger(data.total)) throw new Error(data.error || "一覧を取得できませんでした。");
      setItems(data.items); setTotal(data.total); setOffset(nextOffset);
      if (selectedId && !data.items.some((item: RightsLedgerItem) => item.workId === selectedId)) setSelectedId(null);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "一覧を取得できませんでした。");
    } finally { setBusy(false); }
  }

  async function mutate(payload: Record<string, unknown>) {
    if (!selected) return;
    setBusy(true); setError("");
    try {
      const response = await fetch("/api/admin/rights-ledger", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ workId: selected.workId, ...payload }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "操作を保存できませんでした。");
      await load(offset);
      setError("操作を記録しました。過去の記録は履歴に残ります。");
    } catch (caught) { setError(caught instanceof Error ? caught.message : "操作を保存できませんでした。"); }
    finally { setBusy(false); }
  }

  async function refreshPolicy() {
    const response = await fetch("/api/admin/rights-ledger/policy", { cache: "no-store" });
    const data = await response.json();
    if (!response.ok || typeof data.status !== "string") throw new Error(data.error || "共通基準の状態を取得できません。");
    setPolicy({ ...data, activationEvents: Array.isArray(data.activationEvents) ? data.activationEvents : [],
      summary: data.summary && typeof data.summary === "object" ? data.summary : null } as RightsPolicyState);
  }

  async function activatePolicy() {
    setBusy(true); setError("");
    try {
      const response = await fetch("/api/admin/rights-ledger/policy", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "activate",
          legalReviewedBy: legalReviewer,
          legalReviewedAt: legalReviewedAt ? new Date(legalReviewedAt).toISOString() : "",
          legalReviewEvidence: legalEvidence,
          confirmActualReview,
          confirmTargetCount,
          expectedWorkCount: policy.summary?.aApprovalTargetCount,
        }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "共通基準を有効化できませんでした。");
      await refreshPolicy();
      setError(`共通基準を有効化し、${Number(data.affectedWorkCount ?? 0).toLocaleString()}件を自動承認対象として記録しました。公開状態は変更していません。`);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "共通基準を有効化できませんでした。");
      try { await refreshPolicy(); } catch { /* Keep the original safe error. */ }
    } finally { setBusy(false); }
  }

  async function deactivatePolicy() {
    setBusy(true); setError("");
    try {
      const response = await fetch("/api/admin/rights-ledger/policy", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "deactivate", policyVersion: policy.activePolicyVersion,
          reason: deactivationReason, confirmDeactivation }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "共通基準を無効化できませんでした。");
      await refreshPolicy();
      setError(`共通基準を無効化しました。自動承認の対象外になった件数：${Number(data.affectedWorkCount ?? 0).toLocaleString()}件。公開状態や記録済み個別判断は削除していません。`);
    } catch (caught) { setError(caught instanceof Error ? caught.message : "共通基準を無効化できませんでした。"); }
    finally { setBusy(false); }
  }

  async function reactivatePolicy() {
    setBusy(true); setError("");
    try {
      const response = await fetch("/api/admin/rights-ledger/policy", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "reactivate", policyVersion: policy.policyVersion, confirmReactivation }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "共通基準を再有効化できませんでした。");
      await refreshPolicy();
      setError(`同じ基準を再有効化しました。自動承認対象：${Number(data.affectedWorkCount ?? 0).toLocaleString()}件。`);
    } catch (caught) { setError(caught instanceof Error ? caught.message : "共通基準を再有効化できませんでした。"); }
    finally { setBusy(false); }
  }

  const rowStart = total === 0 ? 0 : offset + 1;
  const rowEnd = Math.min(offset + items.length, total);

  return <div>
    <section className="mb-6 rounded-xl border border-amber-200 bg-amber-50 p-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="font-semibold">共通判定基準の状態</h2>
          <p className="mt-1 text-sm">最新登録 {policy.policyVersion ?? "未確認"}・{policy.status} / 法務確認 {policy.legalReviewStatus} · 現在有効な版 {policy.activePolicyVersion ?? "なし"}</p>
          <p className="mt-1 text-xs text-stone-700">A候補の自動権利承認は、実際の法務確認と運営者承認が記録された有効版に限ります。基準の有効化だけでサービス公開は行いません。</p>
        </div>
        <button type="button" onClick={() => void refreshPolicy().catch(() => setError("共通基準の状態を取得できません。"))} disabled={busy} className="rounded border border-stone-400 bg-white px-3 py-2 text-sm">状態を再読込</button>
      </div>
      {policy.summary && <div className="mt-4 grid gap-2 sm:grid-cols-2 lg:grid-cols-5">
        <div className="rounded bg-white p-3"><p className="text-xs text-stone-500">全作品</p><strong>{policy.summary.totalWorks.toLocaleString()}</strong></div>
        <div className="rounded bg-white p-3"><p className="text-xs text-stone-500">自動判定 A / B / C</p><strong>{policy.summary.automaticClassCounts.A.toLocaleString()} / {policy.summary.automaticClassCounts.B.toLocaleString()} / {policy.summary.automaticClassCounts.C.toLocaleString()}</strong></div>
        <div className="rounded bg-white p-3"><p className="text-xs text-stone-500">現在の権利承認済み</p><strong>{policy.summary.formalApprovalCounts.approved.toLocaleString()}</strong></div>
        <div className="rounded bg-white p-3"><p className="text-xs text-stone-500">有効化時のA承認対象</p><strong>{policy.summary.aApprovalTargetCount.toLocaleString()}</strong></div>
        <div className="rounded bg-white p-3"><p className="text-xs text-stone-500">利用対象</p><strong>停止中を除く実効判定A</strong></div>
      </div>}
      {policy.ready && policy.activePolicyVersion && <details className="mt-4 rounded-lg border border-rose-200 bg-white p-4">
        <summary className="cursor-pointer font-medium text-rose-800">共通基準を無効化</summary>
        <p className="mt-3 text-sm">無効化後は共通基準による自動承認を停止します。公式情報と台帳に基づく利用判定は継続します。利用を止める場合は個別に停止してください。</p>
        <label className="mt-3 block text-sm">無効化理由<textarea value={deactivationReason} onChange={(event) => setDeactivationReason(event.target.value)} maxLength={2000} className="mt-1 block min-h-20 w-full rounded border px-3 py-2" /></label>
        <label className="mt-3 flex gap-2 text-sm"><input type="checkbox" checked={confirmDeactivation} onChange={(event) => setConfirmDeactivation(event.target.checked)} />共通基準による自動承認を停止することを確認しました。</label>
        <button type="button" disabled={busy || !deactivationReason.trim() || !confirmDeactivation} onClick={() => void deactivatePolicy()} className="mt-3 rounded bg-rose-700 px-4 py-2 text-sm font-semibold text-white disabled:opacity-40">基準を無効化</button>
      </details>}
      {policy.status === "suspended" && <details className="mt-4 rounded-lg border border-stone-300 bg-white p-4">
        <summary className="cursor-pointer font-medium">同じ版の共通基準を再有効化</summary>
        <p className="mt-3 text-sm">登録済みの法務確認記録と基準本文を変更せず再開します。確認記録が現在も有効な場合のみ操作してください。</p>
        <label className="mt-3 flex gap-2 text-sm"><input type="checkbox" checked={confirmReactivation} onChange={(event) => setConfirmReactivation(event.target.checked)} />登録済みの基準本文と法務確認が現在も有効であることを確認しました。</label>
        <button type="button" disabled={busy || !confirmReactivation} onClick={() => void reactivatePolicy()} className="mt-3 rounded bg-stone-900 px-4 py-2 text-sm font-semibold text-white disabled:opacity-40">同じ基準を再有効化</button>
      </details>}
      {(policy.activationEvents.length > 0 || (policy.policyVersions?.length ?? 0) > 0) && <div className="mt-3 border-t border-amber-200 pt-3 text-sm">
        <p className="font-medium">基準版の履歴</p>
        {policy.policyVersions && <ul className="mt-1 space-y-1">{policy.policyVersions.map((version) => <li key={version.policyVersion}>{version.policyVersion} · {version.status} / 法務確認 {version.legalReviewStatus} · 更新 {new Date(version.updatedAt).toLocaleString("ja-JP")}</li>)}</ul>}
        <p className="mt-3 font-medium">有効化・無効化履歴</p>
        <ul className="mt-1 space-y-1">{policy.activationEvents.map((event, index) => <li key={`${event.createdAt}-${index}`}>{event.policyVersion} · {event.action === "activated" ? "有効化" : "無効化"} · {new Date(event.createdAt).toLocaleString("ja-JP")} · {event.affectedWorkCount == null ? "対象件数は旧記録に未保存" : `対象 ${event.affectedWorkCount.toLocaleString()}件`}{event.legalReviewedBy ? ` · 確認者 ${event.legalReviewedBy}` : ""}{event.reason ? ` · 理由 ${event.reason}` : ""}{event.legalReviewEvidence ? ` · 根拠 ${event.legalReviewEvidence}` : ""}</li>)}</ul>
      </div>}
      {policy.status === "draft" && policy.legalReviewStatus === "unconfirmed" && <details className="mt-4 rounded-lg border border-amber-200 bg-white p-4">
        <summary className="cursor-pointer font-medium">実際の法務確認が完了した後の有効化記録</summary>
        <p className="mt-3 text-sm text-stone-700">法務相談の実施前や、確認者・根拠が確定していない間は送信しないでください。入力内容は正式な監査記録になります。承認者は現在ログインしている管理者として記録されます。既存の有効版があれば、新版への切替と旧版の停止は同じDBトランザクション内で行います。</p>
        <div className="mt-3 grid gap-3 md:grid-cols-2">
          <label className="text-sm">実際に確認した法務担当者・弁護士<input value={legalReviewer} onChange={(event) => setLegalReviewer(event.target.value)} maxLength={200} className="mt-1 block w-full rounded border px-3 py-2" /></label>
          <label className="text-sm">実際の確認日時<input type="datetime-local" value={legalReviewedAt} onChange={(event) => setLegalReviewedAt(event.target.value)} className="mt-1 block w-full rounded border px-3 py-2" /></label>
          <label className="text-sm md:col-span-2">相談記録・確認根拠への参照<textarea value={legalEvidence} onChange={(event) => setLegalEvidence(event.target.value)} maxLength={1000} className="mt-1 block min-h-20 w-full rounded border px-3 py-2" /></label>
        </div>
        <label className="mt-3 flex gap-2 text-sm"><input type="checkbox" checked={confirmActualReview} onChange={(event) => setConfirmActualReview(event.target.checked)} />上記の確認は実際に行われ、基準全文と照合済みです。</label>
        {policy.summary && <div className="mt-3 rounded bg-amber-50 p-3 text-sm"><p className="font-semibold">有効化時の事前対象：A {policy.summary.aApprovalTargetCount.toLocaleString()}件</p><p className="mt-1">B/Cは自動承認せず、個別の利用停止はサービス利用を引き続き遮断します。</p><ul className="mt-2 list-disc pl-5">{policy.summary.approvalPreview.map((work) => <li key={work.workId}>{work.title} — {work.author}</li>)}</ul></div>}
        <label className="mt-3 flex gap-2 text-sm"><input type="checkbox" checked={confirmTargetCount} onChange={(event) => setConfirmTargetCount(event.target.checked)} />表示されたA対象件数とサンプルを確認しました。</label>
        <button type="button" disabled={busy || !legalReviewer.trim() || !legalReviewedAt || !legalEvidence.trim() || !confirmActualReview || !confirmTargetCount || !policy.summary || policy.status !== "draft" || policy.legalReviewStatus !== "unconfirmed"} onClick={() => void activatePolicy()} className="mt-3 rounded bg-stone-900 px-4 py-2 text-sm font-semibold text-white disabled:opacity-40">共通基準を正式に有効化</button>
      </details>}
    </section>

    <form className="mb-5 grid gap-3 rounded-xl border border-stone-200 bg-white p-4 md:grid-cols-3" onSubmit={(event) => { event.preventDefault(); void load(0); }}>
      <label className="md:col-span-3"><span className="mb-1 block text-sm font-medium">作品名・作家名・関係者名</span><input value={query} onChange={(event) => setQuery(event.target.value)} className="w-full rounded border border-stone-300 px-3 py-2" placeholder="例：ウェストミンスター寺院" /></label>
      <label className="text-sm">A・B・C<select value={classification} onChange={(event) => setClassification(event.target.value)} className="mt-1 block w-full rounded border border-stone-300 px-3 py-2"><option value="">すべて</option><option value="A">A：利用可能候補</option><option value="B">B：要確認</option><option value="C">C：現時点で許諾なし</option></select></label>
      <label className="text-sm">初期30作家<select value={initial30} onChange={(event) => setInitial30(event.target.value)} className="mt-1 block w-full rounded border border-stone-300 px-3 py-2"><option value="">すべて</option><option value="true">初期30作家</option><option value="false">初期30作家以外</option></select></label>
      <label className="text-sm">作品の構成<select value={translation} onChange={(event) => setTranslation(event.target.value)} className="mt-1 block w-full rounded border border-stone-300 px-3 py-2"><option value="">翻訳作品：すべて</option><option value="true">翻訳作品</option><option value="false">非翻訳作品</option></select></label>
      <label className="text-sm">共著<select value={coauthored} onChange={(event) => setCoauthored(event.target.value)} className="mt-1 block w-full rounded border border-stone-300 px-3 py-2"><option value="">共著：すべて</option><option value="true">複数著者</option><option value="false">単著</option></select></label>
      <div className="flex items-end gap-2"><button disabled={busy} className="rounded bg-stone-900 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50">検索</button><button type="button" disabled={busy} onClick={() => { setQuery(""); setClassification(""); setInitial30(""); setTranslation(""); setCoauthored(""); window.setTimeout(() => void load(0), 0); }} className="rounded border border-stone-300 px-4 py-2 text-sm">条件をクリア</button></div>
    </form>

    <div className="mb-3 flex items-center justify-between text-sm text-stone-600"><span>{busy ? "読み込み中…" : `${total.toLocaleString()}件中 ${rowStart.toLocaleString()}–${rowEnd.toLocaleString()}件`}</span><div className="flex gap-2"><button disabled={busy || offset === 0} onClick={() => void load(Math.max(0, offset - PAGE_SIZE))} className="rounded border px-3 py-1 disabled:opacity-40">前へ</button><button disabled={busy || offset + PAGE_SIZE >= total} onClick={() => void load(offset + PAGE_SIZE)} className="rounded border px-3 py-1 disabled:opacity-40">次へ</button></div></div>
    {error && <p role="status" className="mb-3 rounded bg-amber-50 p-3 text-sm text-amber-900">{error}</p>}

    <div className="overflow-x-auto rounded-xl border border-stone-200 bg-white">
      <table className="min-w-full text-left text-sm"><thead className="bg-stone-100"><tr><th className="p-3">作品</th><th className="p-3">作家</th><th className="p-3">公式分類</th><th className="p-3">自動判定</th><th className="p-3">個別判定</th><th className="p-3">承認</th><th className="p-3">公開</th><th className="p-3">技術</th><th className="p-3">詳細</th></tr></thead>
        <tbody>{items.map((item) => <tr key={item.workId} className="border-t border-stone-100 align-top"><td className="max-w-xs p-3"><div className="font-semibold">{item.title}</div><div className="mt-1 text-xs text-stone-500">作品ID {item.workId}{item.isInitial30 ? " · 初期30作家" : ""}{item.isTranslation ? " · 翻訳" : ""}{item.distinctAuthorCount > 1 ? " · 共著" : ""}</div></td><td className="p-3">{item.author || "不明"}</td><td className="p-3">{badge(item.officialClassification)}</td><td className="p-3">{badge(item.automaticClass)}</td><td className="p-3">{badge(item.effectiveClass)}</td><td className="p-3">{badge(item.formalApprovalStatus)}</td><td className="p-3">{badge(item.publicationStatus)}</td><td className="p-3">{badge(item.technicalStatus)}</td><td className="p-3"><button onClick={() => { setSelectedId(item.workId); setReason(""); setEvidence(""); setLicense(""); setEditionSha(""); }} className="rounded border px-3 py-1 underline">開く</button></td></tr>)}
          {items.length === 0 && <tr><td colSpan={9} className="p-8 text-center text-stone-500">該当する作品はありません。</td></tr>}</tbody>
      </table>
    </div>

    {selected && <section className="mt-7 rounded-xl border border-stone-300 bg-white p-5" aria-labelledby="rights-detail-title">
      <div className="flex flex-wrap items-start justify-between gap-3"><div><p className="text-xs text-stone-500">作品ID {selected.workId}</p><h2 id="rights-detail-title" className="mt-1 text-2xl font-bold">{selected.title}</h2><p className="mt-1 text-stone-700">{selected.author}</p></div><button onClick={() => setSelectedId(null)} className="rounded border px-3 py-1">閉じる</button></div>
      <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4"><div><p className="text-xs text-stone-500">青空文庫公式分類</p><p className="mt-1">{badge(selected.officialClassification)}</p><p className="mt-1 text-xs">作品フラグ：{selected.workCopyrightFlags?.join("／") || "不明"}</p></div><div><p className="text-xs text-stone-500">自動判定／運営者判定</p><p className="mt-1">{badge(selected.automaticClass)} <span className="mx-1">/</span> {badge(selected.effectiveClass)}</p></div><div><p className="text-xs text-stone-500">正式承認</p><p className="mt-1">{badge(selected.formalApprovalStatus)}</p></div><div><p className="text-xs text-stone-500">公開／技術状態</p><p className="mt-1">{badge(selected.publicationStatus)} {badge(selected.technicalStatus)}</p></div></div>
      <div className="mt-5 grid gap-5 lg:grid-cols-2"><div><h3 className="font-semibold">判定理由</h3><ul className="mt-2 list-disc space-y-1 pl-5 text-sm">{selected.automaticReasons.map((value, index) => <li key={index}>{value}</li>)}</ul>{selected.latestDecision && <div className="mt-3 rounded bg-amber-50 p-3 text-sm"><p className="font-semibold">運営者の最新判定：{selected.latestDecision.decision}{selected.latestDecision.stale ? "（現行カタログと不一致・再確認が必要）" : ""}</p><p className="mt-1">{selected.latestDecision.reason}</p><p className="mt-1 text-xs text-stone-600">根拠：{selected.latestDecision.evidenceReference}</p></div>}<p className="mt-3 whitespace-pre-wrap text-sm text-stone-700">底本：{selected.baseInformation || "不明"}</p><p className="mt-1 text-sm">著者の没年月日：{selected.authorDeathDates?.filter(Boolean).join("／") || "不明"}</p><a href={selected.cardUrl} target="_blank" rel="noreferrer" className="mt-3 inline-block text-sm text-blue-800 underline">青空文庫の図書カードを開く</a></div>
        <div><h3 className="font-semibold">権利関係者</h3><div className="mt-2 overflow-x-auto"><table className="min-w-full text-sm"><thead className="bg-stone-100"><tr><th className="p-2">氏名</th><th className="p-2">役割</th><th className="p-2">人物フラグ</th></tr></thead><tbody>{selected.parties.map((party, index) => <tr key={`${party.personId ?? party.name}-${index}`} className="border-t"><td className="p-2">{party.name}</td><td className="p-2">{party.role}</td><td className="p-2">{party.copyrightFlag}</td></tr>)}</tbody></table></div></div></div>
      <div className="mt-5"><h3 className="font-semibold">図書カード・底本の確認</h3><p className="mt-1 break-all text-xs text-stone-600">{selected.cardUrl}</p><p className="mt-2 whitespace-pre-wrap text-sm text-stone-700">{selected.baseInformation}</p></div>
      <div className="mt-6"><h3 className="font-semibold">個別判定・根拠を追記</h3><p className="mt-1 text-xs text-stone-600">自動判定は上書きせず、運営者判定として追加履歴に保存します。著作権が存続する対象のA記録には許諾根拠が必要です。手動Aや許諾の記録だけで販売対象にはなりません。</p><div className="mt-3 grid gap-3 md:grid-cols-4"><label className="text-sm">運営者判定<select value={manualClass} onChange={(event) => setManualClass(event.target.value)} className="mt-1 block w-full rounded border px-3 py-2"><option value="A">A：利用可能候補</option><option value="B">B：要確認</option><option value="C">C：利用不可</option></select></label><label className="text-sm md:col-span-3">判定理由<textarea value={reason} onChange={(event) => setReason(event.target.value)} className="mt-1 block min-h-20 w-full rounded border px-3 py-2" maxLength={2000} /></label><label className="text-sm md:col-span-2">根拠資料・確認記録<input value={evidence} onChange={(event) => setEvidence(event.target.value)} className="mt-1 block w-full rounded border px-3 py-2" maxLength={2000} /></label><label className="text-sm md:col-span-2">利用許諾の根拠（必要な場合）<input value={license} onChange={(event) => setLicense(event.target.value)} className="mt-1 block w-full rounded border px-3 py-2" maxLength={2000} /></label></div><button disabled={busy || !reason.trim() || !evidence.trim()} onClick={() => void mutate({ action: "decision", decision: manualClass, reason, evidenceReference: evidence, licenseReference: license })} className="mt-3 rounded bg-stone-800 px-4 py-2 text-sm font-semibold text-white disabled:opacity-40">個別判定を記録</button></div>
      <div className="mt-6 grid gap-5 lg:grid-cols-3"><section><h3 className="font-semibold">正式な権利承認</h3><p className="mt-1 text-xs text-stone-600">共通基準が法務確認・運営承認されていない間は新しい承認を記録できません。停止・取消は記録できます。</p><div className="mt-2 flex flex-wrap gap-2">{[["approve","承認を記録"],["suspend","承認停止"],["revoke","承認取消"]].map(([value,label]) => <button key={value} disabled={busy || (value === "approve" && !policy.ready) || !reason.trim() || !evidence.trim()} onClick={() => void mutate({ action: "approval", value, reason, evidenceReference: evidence, licenseReference: license })} className="rounded border px-3 py-1 text-sm disabled:opacity-40">{label}</button>)}</div></section>
        <section><h3 className="font-semibold">サービス上の公開状態</h3><p className="mt-1 text-xs text-stone-600">公開状態とは別に、作品と全関係者が「著作権なし」で、自動・有効判定ともにAの作品だけが利用候補です。製本可否は別途確認します。利用を止めるには「公開停止」または「利用停止」を使ってください。</p><div className="mt-2 flex flex-wrap gap-2">{[["publish","公開"],["unpublish","未公開へ"],["suspend","公開停止"]].map(([value,label]) => <button key={value} disabled={busy || (value === "publish" && !policy.ready) || !reason.trim()} onClick={() => void mutate({ action: "publication", value, reason })} className="rounded border px-3 py-1 text-sm disabled:opacity-40">{label}</button>)}</div></section>
        <section><h3 className="font-semibold">技術状態・利用停止</h3><label className="mt-2 block text-sm">技術的な利用可否<select value={technicalStatus} onChange={(event) => setTechnicalStatus(event.target.value)} className="mt-1 block w-full rounded border px-3 py-2"><option value="未確認">未確認</option><option value="要対応">要対応</option><option value="製本可能">製本可能</option></select></label>{technicalStatus === "製本可能" && <label className="mt-2 block text-xs">確認した本文版のSHA-256<input value={editionSha} onChange={(event) => setEditionSha(event.target.value)} className="mt-1 block w-full rounded border px-3 py-2 font-mono" maxLength={64} /></label>}<button disabled={busy || !reason.trim() || (technicalStatus === "製本可能" && !/^[a-f0-9]{64}$/.test(editionSha))} onClick={() => void mutate({ action: "technical", value: technicalStatus, reason, verifiedEditionSha256: technicalStatus === "製本可能" ? editionSha : null })} className="mt-2 rounded border px-3 py-1 text-sm disabled:opacity-40">技術状態を記録</button><div className="mt-3 flex gap-2"><button disabled={busy || !reason.trim() || selected.manualStop} onClick={() => void mutate({ action: "stop", value: "stop", reason })} className="rounded bg-rose-700 px-3 py-1 text-sm text-white disabled:opacity-40">利用停止</button><button disabled={busy || !reason.trim() || !selected.manualStop} onClick={() => void mutate({ action: "stop", value: "resume", reason })} className="rounded border px-3 py-1 text-sm disabled:opacity-40">停止解除</button></div></section></div>
      <section className="mt-6"><h3 className="font-semibold">判定・承認・公開・停止の変更履歴</h3>{selected.history.length ? <ol className="mt-2 space-y-2">{selected.history.map((entry,index) => <li key={`${entry.createdAt}-${index}`} className="rounded border border-stone-200 p-3 text-sm"><div className="flex flex-wrap gap-2"><strong>{entry.kind}：{entry.action}</strong><time className="text-stone-500">{new Date(entry.createdAt).toLocaleString("ja-JP")}</time>{entry.stale && <span className="text-amber-800">現行カタログと不一致</span>}</div><p className="mt-1">{entry.reason}</p>{entry.evidenceReference && <p className="mt-1 text-xs text-stone-600">根拠：{entry.evidenceReference}</p>}</li>)}</ol> : <p className="mt-2 text-sm text-stone-500">変更履歴はありません。</p>}</section>
      <div className="mt-5 rounded bg-amber-50 p-3 text-sm text-amber-900">最新の判定がAなら、共通基準の承認や個別の公開登録を待たずに選書・注文できます。個別停止は優先されます。本文や版の確認に失敗した場合は注文できません。</div>
    </section>}
  </div>;
}
