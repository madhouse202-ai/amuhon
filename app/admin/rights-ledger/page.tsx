import Link from "next/link";
import { redirect } from "next/navigation";
import { requireAdmin } from "../../../lib/admin-auth.ts";
import { callOrderRpc, getSupabaseServerConfig } from "../../../lib/order-checkout-server.ts";
import { RightsLedgerClient, type RightsLedgerItem, type RightsPolicyState } from "./rights-ledger-client.tsx";

export const dynamic = "force-dynamic";

export default async function RightsLedgerPage() {
  const auth = await requireAdmin();
  if (!auth.allowed && auth.status === 401) redirect("/admin/login");
  if (!auth.allowed) return <main className="mx-auto max-w-5xl px-6 py-12"><h1 className="text-2xl font-bold">権利台帳を利用できません</h1><p className="mt-3 text-stone-600">管理者認証を確認できるまで台帳にはアクセスできません。</p></main>;

  let initialItems: RightsLedgerItem[] = [];
  let initialTotal = 0;
  let initialError = "";
  let initialPolicy: RightsPolicyState = {
    status: "未確認", legalReviewStatus: "未確認", ready: false, activationEvents: [], summary: null,
  };
  const config = getSupabaseServerConfig();
  if (config) {
    try {
      const result = await callOrderRpc(config, "get_amuhon_admin_aozora_rights_ledger_v1", {
        p_query: "", p_classification: null, p_initial30: null, p_translation: null,
        p_coauthored: null, p_limit: 50, p_offset: 0,
      });
      if (result.ok && Array.isArray(result.data?.items) && Number.isSafeInteger(result.data?.total)) {
        initialItems = result.data.items as RightsLedgerItem[];
        initialTotal = Number(result.data.total);
      } else initialError = "権利台帳を取得できませんでした。";
      const [policyResult, summaryResult] = await Promise.all([
        callOrderRpc(config, "get_admin_amuhon_aozora_rights_policy_v1", {}),
        callOrderRpc(config, "get_admin_amuhon_aozora_rights_summary_v1", {}),
      ]);
      if (policyResult.ok && policyResult.data && typeof policyResult.data.status === "string" &&
          summaryResult.ok && summaryResult.data && Number.isSafeInteger(summaryResult.data.totalWorks)) {
        initialPolicy = {
          ...policyResult.data,
          ready: policyResult.data.effectiveActive === true,
          summary: summaryResult.data,
        } as RightsPolicyState;
      }
    } catch {
      initialError = "権利台帳を取得できませんでした。";
    }
  } else initialError = "権利台帳の接続設定が確認できません。";

  return <main className="mx-auto min-h-screen max-w-7xl px-6 py-10">
    <header className="mb-7 flex flex-wrap items-start justify-between gap-4">
      <div>
        <Link href="/admin" className="text-sm text-stone-600 underline">注文管理へ戻る</Link>
        <p className="mt-5 text-sm text-stone-500">編む本 運営者用</p>
        <h1 className="mt-1 text-3xl font-bold">全作品 権利台帳</h1>
        <p className="mt-3 max-w-4xl text-sm leading-6 text-stone-700">青空文庫の全公開作品を作品ID単位で確認します。自動判定、運営者の個別判定、正式な権利承認、技術確認、サービス公開は別々に記録されます。</p>
        <p className="mt-2 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900">共通判定基準：{initialPolicy.ready === true ? `有効（${String(initialPolicy.activePolicyVersion ?? initialPolicy.policyVersion ?? "")}）` : `${String(initialPolicy.status ?? "未確認")} / ${String(initialPolicy.legalReviewStatus ?? "未確認")}（正式な販売承認・公開は不可）`}</p>
      </div>
      <a href="/api/admin/rights-ledger/export" className="rounded-lg border border-stone-400 px-4 py-2 text-sm font-semibold hover:bg-stone-50">最新のExcelを出力</a>
    </header>
    <RightsLedgerClient initialItems={initialItems} initialTotal={initialTotal} initialError={initialError}
      initialPolicy={initialPolicy} />
  </main>;
}
