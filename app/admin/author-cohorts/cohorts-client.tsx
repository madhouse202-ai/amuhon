"use client";

import { useCallback, useState } from "react";
import {
  describeAozoraAuthorAssessmentReason,
  displayAuthorCohortAuditValue,
  formatAuthorCohortAuditTimestamp,
  getAozoraAuthorCohortReadinessNotes,
  getAozoraAuthorAssessmentDispositionLabel,
  getAozoraAuthorLegalReviewStatusLabel,
  getAozoraAuthorPublicationStatusLabel,
  getAozoraAuthorReviewStatusLabel,
} from "../../../lib/author-cohort-admin-presentation.ts";

type Assessment = {
  assessmentId: string;
  catalogFetchedAt: string;
  workCount: number;
  candidateCount: number;
  holdCount: number;
  excludedCount: number;
  classificationRuntime?: {
    commercialRightsClassifierVersion?: string;
    rightsReviewClassifierVersion?: string;
    urlValidationVersion?: string;
    rulesSha256?: string;
  };
  sourceCriteriaSha256?: string;
  classificationCurrent?: boolean;
};
type Audit = {
  cohort: Record<string, unknown>;
  exceptions: Array<Record<string, unknown>>;
  events: Array<Record<string, unknown>>;
};

export type AdminAuthorCohortSummary = {
  cohortId: string;
  personId: string;
  officialName: string;
  reviewStatus: string;
  publicationStatus: string;
  policyVersion?: string;
  criteriaVersion?: string;
  criteriaSha256?: string;
  latestAssessment: Assessment | null;
};
type WorkAssessment = { workId: string; disposition: string; reasonCodes: string[]; factsSha256: string };
type AssessmentPage = { total: number; catalogWorkCount: number; classificationCurrent?: boolean; classificationRuntime?: Assessment["classificationRuntime"]; works: WorkAssessment[]; audit?: Audit | null };

export function AdminAuthorCohortsClient({ initialCohorts, initialError = "", initialCommonPolicyReady = false, initialAutomaticNewWorksAllowed = false }: { initialCohorts: AdminAuthorCohortSummary[]; initialError?: string; initialCommonPolicyReady?: boolean; initialAutomaticNewWorksAllowed?: boolean }) {
  const [personIdsText, setPersonIdsText] = useState("");
  const [cohorts, setCohorts] = useState<AdminAuthorCohortSummary[]>(initialCohorts);
  const [message, setMessage] = useState(initialError);
  const [loading, setLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [selectedPersonId, setSelectedPersonId] = useState<string | null>(null);
  const [assessmentPage, setAssessmentPage] = useState<AssessmentPage | null>(null);
  const [assessmentDisposition, setAssessmentDisposition] = useState("hold");
  const [assessmentOffset, setAssessmentOffset] = useState(0);
  const [assessmentLoading, setAssessmentLoading] = useState(false);
  const [commonPolicyReady, setCommonPolicyReady] = useState(initialCommonPolicyReady);
  const [audit, setAudit] = useState<Audit | null>(null);
  const [exceptionWorkId, setExceptionWorkId] = useState("");
  const [exceptionDisposition, setExceptionDisposition] = useState("stopped");
  const [exceptionReason, setExceptionReason] = useState("");

  const loadCohorts = useCallback(async () => {
    try {
      const response = await fetch("/api/admin/author-cohorts", { cache: "no-store" });
      const data = await response.json().catch(() => null) as { cohorts?: AdminAuthorCohortSummary[]; commonPolicyReady?: boolean; error?: string } | null;
      if (!response.ok || !data || !Array.isArray(data.cohorts)) throw new Error(data?.error || "作家コホートを取得できませんでした。");
      setCohorts(data.cohorts);
      setCommonPolicyReady(data.commonPolicyReady === true);
      setMessage("");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "作家コホートを取得できませんでした。");
    } finally {
      setLoading(false);
    }
  }, []);

  async function loadAssessment(personId: string, disposition: string, offset: number) {
    setSelectedPersonId(personId);
    setAssessmentDisposition(disposition);
    setAssessmentOffset(offset);
    setAssessmentLoading(true);
    try {
      const params = new URLSearchParams({ personId, offset: String(offset), limit: "100" });
      if (disposition !== "all") params.set("disposition", disposition);
      const response = await fetch(`/api/admin/author-cohorts?${params}`, { cache: "no-store" });
      const data = await response.json().catch(() => null) as AssessmentPage & { error?: string } | null;
      if (!response.ok || !data || !Array.isArray(data.works)) throw new Error(data?.error || "審査一覧を取得できませんでした。");
      setAssessmentPage(data);
      setAudit(data.audit ?? null);
    } catch (error) {
      setAssessmentPage(null);
      setMessage(error instanceof Error ? error.message : "審査一覧を取得できませんでした。");
    } finally {
      setAssessmentLoading(false);
    }
  }

  async function actOnCohort(cohort: AdminAuthorCohortSummary, action: string, extra: Record<string, unknown> = {}) {
    const candidateCount = cohort.latestAssessment?.candidateCount ?? 0;
    const holdCount = cohort.latestAssessment?.holdCount ?? 0;
    const excludedCount = cohort.latestAssessment?.excludedCount ?? 0;
    let eligibleNow: number | null = null;
    if (action === "approve" && !commonPolicyReady) {
      setMessage("共通権利基準が未承認または未確認のため、作家承認は実行できません。基準はdraft/unconfirmedのままです。");
      return;
    }
    if (action === "publish" && !commonPolicyReady) {
      setMessage("共通権利基準が未承認または未確認のため、販売公開は実行できません。");
      return;
    }
    if ((action === "publish" || action === "suspend") && commonPolicyReady) {
      try {
        const params = new URLSearchParams({ personId: cohort.personId, disposition: "candidate", offset: "0", limit: "1" });
        const previewResponse = await fetch(`/api/admin/author-cohorts?${params}`, { cache: "no-store" });
        const preview = await previewResponse.json().catch(() => null) as {
          audit?: { cohort?: Record<string, unknown> } | null; error?: string;
        } | null;
        const previewCount = preview?.audit?.cohort?.eligibleCandidateCount;
        if (previewResponse.ok && Number.isSafeInteger(previewCount) && Number(previewCount) >= 0) eligibleNow = Number(previewCount);
        else if (action === "publish") {
          setMessage(preview?.error || "現在の権利条件と公開対象数を確認できないため、販売公開を止めました。");
          return;
        }
      } catch {
        if (action === "publish") {
          setMessage("現在の権利条件と公開対象数を確認できないため、販売公開を止めました。");
          return;
        }
      }
    }
    const payload: Record<string, unknown> = { personId: cohort.personId, action, ...extra };
    if (action === "approve") {
      const approvalBasis = window.prompt(`審査対象: ${cohort.officialName}（人物ID ${cohort.personId}）\n条件: コホート ${cohort.criteriaVersion ?? "未設定"} / ${cohort.criteriaSha256 ?? "ハッシュなし"}\n機械候補 ${candidateCount}、保留 ${holdCount}、除外 ${excludedCount}。承認後も販売公開は別操作です。\n対象範囲・条件・例外を確認した実際の根拠を入力してください。`);
      if (!approvalBasis?.trim()) return;
      const legalReviewEvidence = window.prompt("実際に完了した法務確認の資料・記録を入力してください。未確認ならキャンセルしてください。");
      if (!legalReviewEvidence?.trim()) return;
      payload.approvalBasis = approvalBasis;
      payload.legalReviewEvidence = legalReviewEvidence;
    }
    if (["suspend", "resume", "reject"].includes(action)) {
      const impact = action === "suspend" ? `\n現在の適格作品数: ${eligibleNow ?? "確認できません"}。停止後は0件になります。` : "";
      const reason = window.prompt(`${action === "resume" ? "再審査へ戻す理由を入力してください。公開は再開されません。" : "監査に記録する理由を入力してください。"}${impact}`);
      if (!reason?.trim()) return;
      payload.reason = reason;
    }
    if (action === "publish") {
      if (eligibleNow === null) return;
      const automaticNewWorksApproved = initialAutomaticNewWorksAllowed && window.confirm(
        "承認済みの適用条件に今後追加される作品も自動で候補に含めますか？\n「いいえ」を選ぶと、承認済み評価に含まれる作品だけを対象にします。"
      );
      if (!window.confirm(`公開対象: ${cohort.officialName}（人物ID ${cohort.personId}）\n適用条件: コホート ${cohort.criteriaVersion ?? "未設定"} / ${cohort.criteriaSha256 ?? "ハッシュなし"}、共通基準 ${cohort.policyVersion ?? "未設定"}\n保存済みの最新審査: 候補${candidateCount}・保留${holdCount}・除外${excludedCount}。例外・手動停止を反映した公開候補見込み: ${eligibleNow}件。\n公開前 0件 → 公開後の候補見込み ${eligibleNow}件。各注文時にも公式情報と権利状態をサーバーで照合します。続けますか？`)) return;
      payload.automaticNewWorksApproved = automaticNewWorksApproved;
    }
    if (action === "reassess" && !window.confirm("公式カタログを再取得し、作品を再分類して監査記録に追加します。権利変更が見つかれば公開を停止して再審査へ戻します。続けますか？")) return;

    setSubmitting(true);
    try {
      const response = await fetch("/api/admin/author-cohorts", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await response.json().catch(() => null) as { result?: unknown; error?: string; eligibleWorkCountBefore?: number; eligibleWorkCountAfter?: number } | null;
      if (!response.ok) throw new Error(data?.error || "操作を記録できませんでした。");
      setMessage(["publish", "suspend"].includes(action)
        ? `${action}を記録しました。最新評価に基づく公開候補見込み ${data?.eligibleWorkCountBefore ?? "—"} → ${data?.eligibleWorkCountAfter ?? "—"}件。`
        : `${action}を記録しました。`);
      await loadCohorts();
      if (selectedPersonId === cohort.personId) await loadAssessment(cohort.personId, assessmentDisposition, assessmentOffset);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "操作を記録できませんでした。");
    } finally {
      setSubmitting(false);
    }
  }

  async function addException() {
    if (!selectedPersonId || !/^\d{1,12}$/.test(exceptionWorkId) || !exceptionReason.trim()) {
      setMessage("作品IDと例外理由を入力してください。");
      return;
    }
    const cohort = cohorts.find((item) => item.personId === selectedPersonId);
    if (!cohort) return;
    await actOnCohort(cohort, "add_exception", {
      workId: exceptionWorkId,
      disposition: exceptionDisposition,
      reason: exceptionReason,
    });
    setExceptionWorkId("");
    setExceptionReason("");
  }

  async function registerCandidates(initialSet = false) {
    const personIds = personIdsText.split(/[\s,、]+/u).map((value) => value.trim()).filter(Boolean);
    if (!initialSet && (personIds.length < 1 || personIds.length > 30 || personIds.some((id) => !/^\d{1,12}$/.test(id)))) {
      setMessage("青空文庫の人物IDを1〜30件、数字のみで入力してください。");
      return;
    }
    if (initialSet && !window.confirm("初期30作家を未承認の候補として登録します。各作品は現在の公式カタログから再調査され、販売状態は変更されません。続けますか？")) return;
    setSubmitting(true);
    setMessage("公式カタログを確認しています。作品本文は一括ダウンロードしません。");
    try {
      const response = await fetch("/api/admin/author-cohorts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(initialSet ? { initialSet: "initial-30-20261128" } : { personIds }),
      });
      const data = await response.json().catch(() => null) as { registered?: unknown[]; error?: string } | null;
      if (!response.ok) throw new Error(data?.error || "候補コホートを登録できませんでした。");
      setPersonIdsText("");
      setMessage(`未承認候補を${data?.registered?.length ?? 0}人分登録しました。販売状態は変更されていません。`);
      await loadCohorts();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "候補コホートを登録できませんでした。");
    } finally {
      setSubmitting(false);
    }
  }

  return <section className="space-y-8">
    {!commonPolicyReady && <p className="rounded-lg border border-amber-300 bg-amber-50 p-4 text-sm text-amber-950" role="status">
      共通権利基準は有効化・法務確認されていません。現在はdraft / unconfirmedのため、作家の審査承認・販売公開はできません。作家候補の調査と停止記録は行えます。
    </p>}
    <div className="rounded-xl border border-stone-300 bg-white p-5">
      <label htmlFor="author-person-ids" className="block font-semibold">人物IDを追加</label>
      <p className="mt-2 text-sm text-stone-600">1人または最大30人。複数の場合は改行・空白・カンマで区切ります。同じ人物IDの二重登録は拒否されます。</p>
      <textarea id="author-person-ids" value={personIdsText} onChange={(event) => setPersonIdsText(event.target.value)}
        className="mt-3 min-h-24 w-full rounded border border-stone-400 p-3 font-mono" maxLength={16_384}
        placeholder="例：人物IDを入力" autoComplete="off" />
      <button type="button" onClick={() => void registerCandidates()} disabled={submitting}
        className="mt-3 rounded bg-stone-800 px-4 py-2 text-white disabled:opacity-50">
        {submitting ? "調査中…" : "公式情報を調査して候補登録"}
      </button>
      <button type="button" onClick={() => void registerCandidates(true)} disabled={submitting}
        className="ml-3 mt-3 rounded border border-stone-500 px-4 py-2 text-stone-800 disabled:opacity-50">
        初期30作家を候補登録
      </button>
      <p className="mt-3 text-sm" role="status" aria-live="polite">{message}</p>
    </div>

    <div>
      <div className="flex items-center justify-between">
        <h2 className="text-xl font-semibold">登録済みコホート</h2>
        <button type="button" onClick={() => { setLoading(true); void loadCohorts(); }} className="text-sm underline">再読み込み</button>
      </div>
      {loading ? <p className="mt-3 text-sm text-stone-600">読み込み中…</p> : cohorts.length === 0
        ? <p className="mt-3 text-sm text-stone-600">登録された作家候補はありません。</p>
        : <ul className="mt-4 space-y-3">
          {cohorts.map((cohort) => <li key={cohort.cohortId} className="rounded-lg border border-stone-300 bg-white p-4">
            <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
              <h3 className="font-semibold">{cohort.officialName}</h3>
              <span className="font-mono text-xs text-stone-600">人物ID {cohort.personId}</span>
              <span className="rounded bg-amber-100 px-2 py-1 text-xs">審査: {getAozoraAuthorReviewStatusLabel(cohort.reviewStatus)}</span>
              <span className="rounded bg-stone-100 px-2 py-1 text-xs">公開: {getAozoraAuthorPublicationStatusLabel(cohort.publicationStatus)}</span>
            </div>
            <p className="mt-2 text-sm text-stone-600">
              {cohort.latestAssessment
                ? `調査対象 ${cohort.latestAssessment.workCount}作品：候補 ${cohort.latestAssessment.candidateCount}、保留 ${cohort.latestAssessment.holdCount}、除外 ${cohort.latestAssessment.excludedCount}`
                : "調査記録がありません。"}
            </p>
            {cohort.latestAssessment && <p className="mt-1 text-xs text-stone-500">公式カタログ確認 {new Date(cohort.latestAssessment.catalogFetchedAt).toLocaleString("ja-JP")}</p>}
            {cohort.latestAssessment && <p className={`mt-1 text-xs ${cohort.latestAssessment.classificationCurrent ? "text-emerald-700" : "text-amber-800"}`}>
              分類ルール {cohort.latestAssessment.classificationCurrent ? "現行" : "旧版または版情報なし・再評価が必要"}
            </p>}
            <ul className="mt-2 list-disc space-y-1 pl-5 text-xs text-amber-900" aria-label="承認・公開の未充足条件">
              {getAozoraAuthorCohortReadinessNotes({
                reviewStatus: cohort.reviewStatus,
                publicationStatus: cohort.publicationStatus,
                commonPolicyReady,
                hasAssessment: cohort.latestAssessment !== null,
                classificationCurrent: cohort.latestAssessment?.classificationCurrent === true,
              }).map((note) => <li key={note}>{note}</li>)}
            </ul>
            <button type="button" onClick={() => void loadAssessment(cohort.personId, "hold", 0)} className="mt-3 text-sm underline">
              保留作品と理由を確認
            </button>
            <div className="mt-3 flex flex-wrap gap-2 border-t border-stone-200 pt-3">
              {cohort.reviewStatus === "candidate" && <button type="button" disabled={submitting} onClick={() => void actOnCohort(cohort, "start_review")} className="rounded border px-3 py-1 text-xs disabled:opacity-40">審査開始</button>}
              {cohort.reviewStatus === "under_review" && <button type="button" disabled={submitting || !commonPolicyReady || cohort.latestAssessment?.classificationCurrent !== true} onClick={() => void actOnCohort(cohort, "approve")} title="共通基準承認・法務確認・最新分類が必要" className="rounded border px-3 py-1 text-xs disabled:opacity-40">審査承認</button>}
              {cohort.reviewStatus === "approved" && cohort.publicationStatus === "unpublished" && <button type="button" disabled={submitting || !commonPolicyReady || cohort.latestAssessment?.classificationCurrent !== true} onClick={() => void actOnCohort(cohort, "publish")} title="承認と別操作。共通基準の有効化が必要" className="rounded border px-3 py-1 text-xs disabled:opacity-40">販売公開</button>}
              {cohort.reviewStatus !== "rejected" && cohort.reviewStatus !== "suspended" && <button type="button" disabled={submitting} onClick={() => void actOnCohort(cohort, "suspend")} className="rounded border border-red-300 px-3 py-1 text-xs text-red-800 disabled:opacity-40">販売停止・再審査</button>}
              {(cohort.reviewStatus === "suspended" || cohort.publicationStatus === "suspended") && <button type="button" disabled={submitting} onClick={() => void actOnCohort(cohort, "resume")} className="rounded border px-3 py-1 text-xs disabled:opacity-40">審査へ戻す</button>}
              {cohort.reviewStatus !== "rejected" && <button type="button" disabled={submitting} onClick={() => void actOnCohort(cohort, "reassess")} className="rounded border px-3 py-1 text-xs disabled:opacity-40">公式情報を再調査</button>}
            </div>
            <p className="mt-2 text-xs text-stone-600">機械候補 {cohort.latestAssessment?.candidateCount ?? 0}件。これは販売許可件数ではありません。販売可否は共通基準・最新評価・例外・手動停止をサーバーで再確認します。</p>
          </li>)}
        </ul>}
    </div>
    {selectedPersonId && <section aria-label="作家作品の機械審査結果" className="rounded-xl border border-stone-300 bg-white p-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-lg font-semibold">作品単位の機械分類</h2>
        <label className="text-sm">分類
          <select value={assessmentDisposition} onChange={(event) => void loadAssessment(selectedPersonId, event.target.value, 0)} className="ml-2 rounded border border-stone-400 p-1">
            <option value="candidate">候補</option><option value="hold">保留</option><option value="excluded">除外</option><option value="all">すべて</option>
          </select>
        </label>
      </div>
      <p className="mt-2 text-xs text-stone-600">人物ID {selectedPersonId}。分類理由は公式情報に基づく機械判定で、個別の法的承認ではありません。</p>
      {assessmentPage && <p className={`mt-1 text-xs ${assessmentPage.classificationCurrent ? "text-emerald-700" : "text-amber-800"}`}>
        分類ルール {assessmentPage.classificationCurrent ? "現行" : "旧版または版情報なし・再評価が必要"}
      </p>}
      {audit && <div className="mt-3 rounded border border-stone-200 bg-stone-50 p-3 text-sm">
        <p className="font-semibold">審査・公開の記録</p>
        <dl className="mt-2 grid grid-cols-1 gap-x-5 gap-y-2 text-xs sm:grid-cols-2">
          <div className="min-w-0"><dt className="font-semibold">審査状態</dt><dd className="break-words">{getAozoraAuthorReviewStatusLabel(audit.cohort.reviewStatus)}</dd></div>
          <div className="min-w-0"><dt className="font-semibold">販売状態</dt><dd className="break-words">{getAozoraAuthorPublicationStatusLabel(audit.cohort.publicationStatus)}</dd></div>
          <div className="min-w-0"><dt className="font-semibold">審査承認者</dt><dd className="break-all">{displayAuthorCohortAuditValue(audit.cohort.approvedBy)}</dd></div>
          <div className="min-w-0"><dt className="font-semibold">審査承認日時</dt><dd>{formatAuthorCohortAuditTimestamp(audit.cohort.approvedAt)}</dd></div>
          <div className="min-w-0"><dt className="font-semibold">審査の判断根拠</dt><dd className="whitespace-pre-wrap break-words">{displayAuthorCohortAuditValue(audit.cohort.approvalBasis)}</dd></div>
          <div className="min-w-0"><dt className="font-semibold">法務確認状態</dt><dd>{getAozoraAuthorLegalReviewStatusLabel(audit.cohort.legalReviewStatus)}</dd></div>
          <div className="min-w-0"><dt className="font-semibold">法務確認者</dt><dd className="break-all">{displayAuthorCohortAuditValue(audit.cohort.legalReviewedBy)}</dd></div>
          <div className="min-w-0"><dt className="font-semibold">法務確認日時</dt><dd>{formatAuthorCohortAuditTimestamp(audit.cohort.legalReviewedAt)}</dd></div>
          <div className="min-w-0 sm:col-span-2"><dt className="font-semibold">法務確認の根拠</dt><dd className="whitespace-pre-wrap break-words">{displayAuthorCohortAuditValue(audit.cohort.legalReviewEvidence)}</dd></div>
          <div className="min-w-0"><dt className="font-semibold">販売公開者</dt><dd className="break-all">{displayAuthorCohortAuditValue(audit.cohort.publishedBy)}</dd></div>
          <div className="min-w-0"><dt className="font-semibold">販売公開日時</dt><dd>{formatAuthorCohortAuditTimestamp(audit.cohort.publishedAt)}</dd></div>
          <div className="min-w-0"><dt className="font-semibold">停止理由</dt><dd className="whitespace-pre-wrap break-words">{displayAuthorCohortAuditValue(audit.cohort.suspensionReason)}</dd></div>
          <div className="min-w-0"><dt className="font-semibold">共通基準</dt><dd className="break-all">{displayAuthorCohortAuditValue(audit.cohort.policyId)} / v{displayAuthorCohortAuditValue(audit.cohort.policyVersion)} / {displayAuthorCohortAuditValue(audit.cohort.policySha256)}</dd></div>
          <div className="min-w-0 sm:col-span-2"><dt className="font-semibold">コホート条件</dt><dd className="break-all">v{displayAuthorCohortAuditValue(audit.cohort.criteriaVersion)} / {displayAuthorCohortAuditValue(audit.cohort.criteriaSha256)}</dd></div>
        </dl>
        <p className="mt-1 text-xs text-stone-600">候補 {String(audit.cohort.candidateCount ?? 0)}・保留 {String(audit.cohort.holdCount ?? 0)}・除外 {String(audit.cohort.excludedCount ?? 0)}</p>
        <details className="mt-2 text-xs">
          <summary className="cursor-pointer underline">適用条件・根拠・権利表示条件を見る</summary>
          <pre className="mt-2 max-h-64 overflow-auto whitespace-pre-wrap rounded bg-white p-2 text-[11px]">{JSON.stringify(audit.cohort.criteriaDefinition ?? {}, null, 2)}</pre>
          <p className="mt-2 whitespace-pre-wrap">権利表示条件: {String(audit.cohort.permissionConditions ?? "未設定")}</p>
        </details>
        <label className="mt-3 block text-xs">作品ID
          <input value={exceptionWorkId} onChange={(event) => setExceptionWorkId(event.target.value)} inputMode="numeric" className="ml-2 w-32 rounded border p-1 font-mono" />
        </label>
        <label className="mt-2 block text-xs">例外区分
          <select value={exceptionDisposition} onChange={(event) => setExceptionDisposition(event.target.value)} className="ml-2 rounded border p-1">
            <option value="stopped">販売停止</option><option value="hold">要確認</option><option value="excluded">除外</option>
          </select>
        </label>
        <label className="mt-2 block text-xs">理由
          <input value={exceptionReason} onChange={(event) => setExceptionReason(event.target.value)} maxLength={4000} className="ml-2 w-full max-w-xl rounded border p-1" />
        </label>
        <button type="button" disabled={submitting} onClick={() => void addException()} className="mt-2 rounded border px-3 py-1 text-xs disabled:opacity-40">作品例外を記録</button>
        <h3 className="mt-4 text-xs font-semibold">例外履歴</h3>
        <ul className="mt-1 space-y-1 text-xs">
          {(audit.exceptions ?? []).map((exception) => <li key={String(exception.exceptionId)}>
            作品 {String(exception.workId)}・{String(exception.disposition)}・{exception.active ? "有効" : "解除済み"}・{String(exception.reason)}
            {exception.active === true && <button type="button" disabled={submitting} onClick={() => {
              const reason = window.prompt("例外を解除する理由を入力してください。");
              if (reason?.trim()) void actOnCohort(cohorts.find((item) => item.personId === selectedPersonId)!, "revoke_exception", { exceptionId: exception.exceptionId, reason });
            }} className="ml-2 underline disabled:opacity-40">解除</button>}
          </li>)}
        </ul>
        <h3 className="mt-4 text-xs font-semibold">変更履歴（直近200件）</h3>
        <ul className="mt-1 max-h-48 space-y-1 overflow-auto text-xs text-stone-700">
          {(audit.events ?? []).map((event) => <li key={String(event.eventId)}>{String(event.occurredAt)}・{String(event.eventType)}・{String(event.actorUserId)}</li>)}
        </ul>
      </div>}
      {assessmentLoading ? <p className="mt-3 text-sm">読み込み中…</p> : assessmentPage && <>
        <p className="mt-3 text-sm">該当 {assessmentPage.total}作品／全{assessmentPage.catalogWorkCount}作品</p>
        <ul className="mt-3 divide-y divide-stone-200">
          {assessmentPage.works.map((work) => <li key={work.workId} className="py-2 text-sm">
            <span className="font-mono">作品ID {work.workId}</span>
            <span className="ml-3 rounded bg-stone-100 px-2 py-1 text-xs">{getAozoraAuthorAssessmentDispositionLabel(work.disposition)}</span>
            {work.reasonCodes.length === 0
              ? <p className="mt-1 text-stone-600">機械条件に一致しています。候補判定は販売承認ではありません。</p>
              : <ul className="mt-1 space-y-2">
                {work.reasonCodes.map((reasonCode, index) => {
                  const reason = describeAozoraAuthorAssessmentReason(reasonCode);
                  return <li key={`${work.workId}-${reasonCode}-${index}`} className="rounded bg-stone-50 p-2">
                    <p className="font-medium text-stone-800">{reason.label}</p>
                    <p className="mt-1 break-words text-stone-600">確認事項: {reason.nextStep}</p>
                    {reason.originalCode !== null && <p className="mt-1 break-all text-xs text-stone-500">内部コード: <code>{reason.originalCode}</code></p>}
                  </li>;
                })}
              </ul>}
          </li>)}
        </ul>
        {assessmentPage.total > 100 && <div className="mt-4 flex items-center gap-3 text-sm">
          <button type="button" disabled={assessmentOffset === 0 || assessmentLoading}
            onClick={() => void loadAssessment(selectedPersonId, assessmentDisposition, Math.max(0, assessmentOffset - 100))} className="underline disabled:opacity-40">前へ</button>
          <span>{assessmentOffset + 1}〜{Math.min(assessmentOffset + assessmentPage.works.length, assessmentPage.total)} / {assessmentPage.total}</span>
          <button type="button" disabled={assessmentOffset + 100 >= assessmentPage.total || assessmentLoading}
            onClick={() => void loadAssessment(selectedPersonId, assessmentDisposition, assessmentOffset + 100)} className="underline disabled:opacity-40">次へ</button>
        </div>}
      </>}
    </section>}
  </section>;
}
