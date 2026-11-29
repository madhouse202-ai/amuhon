import { redirect } from "next/navigation";
import Link from "next/link";
import { requireAdmin } from "../../../lib/admin-auth.ts";
import { getSupabaseServerConfig, callOrderRpc } from "../../../lib/order-checkout-server.ts";
import { isCurrentAozoraClassificationRuntime } from "../../../lib/aozora-classification-runtime.ts";
import { calculateAozoraAuthorCohortCriteriaSha256 } from "../../../lib/aozora-author-cohort.ts";
import { isCurrentAozoraRightsPolicyReady } from "../../../lib/aozora-rights-policy.ts";
import { AdminAuthorCohortsClient, type AdminAuthorCohortSummary } from "./cohorts-client.tsx";
import cohortCriteria from "../../../data/aozora-author-cohort-criteria-v1.json" with { type: "json" };

export const dynamic = "force-dynamic";

export default async function AdminAuthorCohortsPage() {
  const auth = await requireAdmin();
  if (!auth.allowed && auth.status === 401) redirect("/admin/login");
  if (!auth.allowed) {
    return <main className="mx-auto min-h-screen max-w-4xl px-6 py-12">
      <h1 className="text-2xl font-bold">作家コホート管理を利用できません</h1>
      <p className="mt-3 text-stone-600">管理者認証を確認できるまで、作家情報にはアクセスできません。</p>
    </main>;
  }
  let initialCohorts: AdminAuthorCohortSummary[] = [];
  let initialError = "";
  const config = getSupabaseServerConfig();
  if (config) {
    try {
      const result = await callOrderRpc(config, "get_amuhon_admin_aozora_author_cohorts_v1", {});
      if (result.ok && Array.isArray(result.data?.cohorts) && result.data.cohorts.length <= 1000) {
        initialCohorts = (result.data.cohorts as AdminAuthorCohortSummary[]).map((cohort) => ({
          ...cohort,
          latestAssessment: cohort.latestAssessment ? {
            ...cohort.latestAssessment,
            classificationCurrent: isCurrentAozoraClassificationRuntime(cohort.latestAssessment.classificationRuntime) &&
              cohort.latestAssessment.sourceCriteriaSha256 === calculateAozoraAuthorCohortCriteriaSha256(),
          } : null,
        }));
      } else {
        initialError = "作家候補の一覧を取得できませんでした。";
      }
    } catch {
      initialError = "作家候補の一覧を取得できませんでした。";
    }
  } else {
    initialError = "作家コホート管理を利用できません。";
  }
  return <main className="mx-auto min-h-screen max-w-5xl px-6 py-10">
    <header className="mb-8">
      <Link className="text-sm text-stone-600 underline" href="/admin">注文管理へ戻る</Link>
      <p className="mt-6 text-sm text-stone-500">編む本 運営者用</p>
      <h1 className="mt-1 text-3xl font-bold">作家コホートの候補調査</h1>
      <p className="mt-3 max-w-3xl text-sm leading-6 text-stone-700">
        人物IDを指定して公式カタログを調査し、未承認の候補記録を作成します。審査承認と販売公開は別操作です。現在の共通基準は未承認のため、実際の承認・公開はできません。
      </p>
    </header>
    <AdminAuthorCohortsClient initialCohorts={initialCohorts} initialError={initialError}
      initialCommonPolicyReady={isCurrentAozoraRightsPolicyReady()}
      initialAutomaticNewWorksAllowed={cohortCriteria.status === "active" && cohortCriteria.machineRules.automaticNewWorks === true} />
  </main>;
}
