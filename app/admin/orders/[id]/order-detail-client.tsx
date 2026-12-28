"use client";

import { useCallback, useEffect, useState } from "react";
import { calculateSpineWidthMm } from "../../../../lib/production.ts";
import { verifiedPrintBlob } from "../../../../lib/print-asset-bytes.ts";
import { paymentLabel, paymentEventLabel, type PaymentState } from "../../../../lib/admin-payment-labels.ts";

const holdReasons = {
  duplicate:"重複入金の疑い", cancel:"キャンセルの相談", production:"製本・印刷の問題",
  delivery:"配送の問題", unknown:"対象・理由を確認中",
};

const refundLabels: Record<string,string> = {
  reading:"照合中", unknown:"照合不能", mismatch:"不一致", superseded:"再照合中",
  full:"全額返金", partial:"一部返金", pending:"処理中", requires_action:"要対応",
  succeeded:"返金成功", failed:"失敗・取消あり", canceled:"取消し",
};
type AdminOrderDetail = {
  refundScanPending?: boolean;
  refundChecks?: Array<{intent:string;result:string;role:string|null;total:number|null;at:string;
    items:Array<{id:string;amount:number;status:string}>}>;
  refundHold?: {reason:keyof typeof holdReasons; startedAt:string; fulfillmentAtStart:string; intent:string|null; plannedYen:number|null} | null;
  id: string;
  orderNumber: string;
  title: string;
  works: Array<{ title: string; author: string }>;
  editorNotesSummary?: {
    introductionPageCount?: number;
    closingHeading?: "あとがき" | "おわりに";
    closingPageCount?: number;
  };
  pageCount: number | null;
  amountYen: number | null;
  currency: string | null;
  paymentStatus: string;
  paymentState?: PaymentState;
  paymentHistory?: Array<{
    at:string|null; kind:string; amount:number|null; attempt:string|null;
    session:string|null; intent:string|null; event:string|null;
  }>;
  assetsVerified: boolean;
  canDownloadAssets: boolean;
  fulfillmentStatus: string;
  submittedAt: string | null;
  productionReadiness?: {
    rightsApproved: boolean;
    assetsReady: boolean;
    renderState: string;
    pageCount: number | null;
    spineWidthMm: number | null;
    fulfillmentStatus: string;
    printerOrderNumber: string | null;
    submittedAt: string | null;
  };
  fulfillmentAudit?: Array<{
    from: string;
    to: string;
    printerOrderNumber: string | null;
    adminUserId: string;
    createdAt: string;
  }>;
  pdfRenderJob?: {
    state: "not_applicable" | "not_queued" | "queued" | "rendering" | "succeeded" | "failed" | "unavailable";
    attemptCount?: number;
    errorCode?: string;
  };
  paidNotification?: {
    state: "not_created" | "queued" | "sending" | "sent" | "needs_review" | "suppressed" | "unavailable";
    attemptCount?: number;
    errorCode?: string;
    nextAttemptAt?: string;
    sentAt?: string;
  };
  customerNotifications?: {
    orderConfirmed?: { state: string; attemptCount?: number; errorCode?: string; nextAttemptAt?: string; sentAt?: string };
    orderShipped?: { state: string; attemptCount?: number; errorCode?: string; nextAttemptAt?: string; sentAt?: string };
  };
  customer: { name: string; postalCode: string; prefecture: string; city: string; address: string; phone: string; email: string };
};

function recommendedNextStatus(status: string): string {
  return status === "not_submitted" ? "processing" :
    status === "processing" ? "submitted" :
      status === "on_hold" ? "processing" :
        status === "submitted" ? "shipped" : "shipped";
}

export function AdminOrderDetailClient({ orderId }: { orderId: string }) {
  const [order, setOrder] = useState<AdminOrderDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [holdPending,setHoldPending] = useState(false);
  const [nextStatus, setNextStatus] = useState("processing");
  const [printerOrderNumber, setPrinterOrderNumber] = useState("");
  const [vendorOrderConfirmed, setVendorOrderConfirmed] = useState(false);

  const load = useCallback(async () => {
    const response = await fetch(`/api/admin/orders/${encodeURIComponent(orderId)}`, { cache: "no-store", credentials: "same-origin" });
    if (!response.ok) throw new Error(response.status === 401 ? "ログイン状態を確認してください。" : response.status === 403 ? "管理者として許可されていません。" : response.status === 404 ? "注文が見つかりません。" : "注文詳細を読み込めませんでした。");
    const data = await response.json() as { order?: AdminOrderDetail };
    if (!data.order || data.order.id !== orderId) throw new Error("注文詳細の形式を確認できませんでした。");
    setOrder(data.order);
    setPrinterOrderNumber(data.order.productionReadiness?.printerOrderNumber ?? "");
    setNextStatus(recommendedNextStatus(data.order.fulfillmentStatus));
  }, [orderId]);

  useEffect(() => {
    let active = true;
    fetch(`/api/admin/orders/${encodeURIComponent(orderId)}`, { cache: "no-store", credentials: "same-origin" })
      .then(async (response) => {
        if (!response.ok) throw new Error(response.status === 401 ? "ログイン状態を確認してください。" : response.status === 403 ? "管理者として許可されていません。" : response.status === 404 ? "注文が見つかりません。" : "注文詳細を読み込めませんでした。");
        return response.json() as Promise<{ order?: AdminOrderDetail }>;
      })
      .then((data) => {
        if (!data.order || data.order.id !== orderId) throw new Error("注文詳細の形式を確認できませんでした。");
        if (active) {
          setOrder(data.order);
          setPrinterOrderNumber(data.order.productionReadiness?.printerOrderNumber ?? "");
          setNextStatus(recommendedNextStatus(data.order.fulfillmentStatus));
        }
      })
      .catch((reason: unknown) => { if (active) setError(reason instanceof Error ? reason.message : "注文詳細を読み込めませんでした。"); });
    return () => { active = false; };
  }, [orderId]);

  async function startHold(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || !order || !window.confirm("この注文を保留します。返金は実行されません。この画面から保留を解除することはできません。")) return;
    const fields = new FormData(event.currentTarget);
    const key = "refund-hold-" + orderId;
    setBusy(true);
    setError(null);
    setHoldPending(true);
    try {
      const operationId = sessionStorage.getItem(key) ?? crypto.randomUUID();
      sessionStorage.setItem(key,operationId);
      const response = await fetch(`/api/admin/orders/${encodeURIComponent(orderId)}/refund-hold`, {
        method:"POST",credentials:"same-origin",headers:{"Content-Type":"application/json"},
        body:JSON.stringify({operationId,reason:fields.get("reason"),intent:fields.get("intent") || null,
          yen:fields.get("yen") ? Number(fields.get("yen")) : null}),
      });
      if (!response.ok || (await response.json()).held !== true) throw Error();
      await load();
    } catch {
      setError("保留の成立を確認できません。返金・入稿・発送は行わず、再読み込みして対象と保留状態を確認してください。");
    } finally { setBusy(false); }
  }

  const [checkMessage,setCheckMessage]=useState("");
  async function checkRefunds() {
    if (busy) return;
    setBusy(true);
    setCheckMessage("返金状況を照合中です。");
    try {
      const response=await fetch(`/api/admin/orders/${encodeURIComponent(orderId)}/refund-check`,{
        method:"POST", credentials:"same-origin",cache:"no-store",
      });
      await load();
      if (!response.ok) throw Error();
      setCheckMessage("登録済みの決済を照合しました。返金操作や保留解除は行っていません。");
    } catch {
      setCheckMessage("結果を確定できません。入稿・発送・再決済を停止し、保留状態とStripeの記録を確認してください。");
    } finally {setBusy(false);}
  }

  async function downloadVerified(kind:"body_pdf"|"cover_png") {
    if (busy || !order || holdPending || order.refundHold || order.paymentState!=="paid" || !order.canDownloadAssets) return;
    setBusy(true);
    setError(null);
    try {
      const response=await fetch(`/api/admin/orders/${encodeURIComponent(orderId)}/files/${kind}`,{
        credentials:"same-origin",cache:"no-store",redirect:"error",
      });
      if(!response.ok) throw Error("PRINT_UNAVAILABLE");
      const download=await response.json();
      const name=kind==="body_pdf"?"body.pdf":"cover.png";
      if(download.fileName!==name) throw Error("PRINT_KIND");
      const blob=await verifiedPrintBlob(download);
      const url=URL.createObjectURL(blob);
      const link=document.createElement("a");
      link.href=url;
      link.download=name;
      link.click();
      setTimeout(()=>URL.revokeObjectURL(url),60000);
    } catch {
      setError("確定した印刷データとの一致を確認できません。入稿・発送を中止してください。");
    } finally { setBusy(false); }
  }

  async function markSubmitted() {
    if (busy || !order) return;
    setBusy(true);
    setError(null);
    try {
      const response = await fetch(`/api/admin/orders/${encodeURIComponent(orderId)}/submission`, {
        method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ nextStatus, printerOrderNumber: ["submitted", "shipped"].includes(nextStatus) ? printerOrderNumber.trim() : null, vendorOrderConfirmed }),
      });
      if (!response.ok) throw new Error(response.status === 409 ? "権利確認・決済・生成ファイル・製本直送.com側の状態を確認してください。" : "入稿状態を更新できませんでした。");
      await load();
      setVendorOrderConfirmed(false);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "入稿状態を更新できませんでした。");
    } finally {
      setBusy(false);
    }
  }

  if (error && !order) return <p role="alert" className="mt-6 rounded bg-red-50 p-4 text-red-800">{error}</p>;
  if (!order) return <p className="mt-6 text-stone-600">注文を読み込み中…</p>;
  const yen = order.amountYen === null ? "未確定" : `${new Intl.NumberFormat("ja-JP").format(order.amountYen)}円`;

  return (
    <div className="mt-6 space-y-7">
      {error && <p role="alert" className="rounded bg-red-50 p-4 text-red-800">{error}</p>}
      <section className="rounded border border-stone-200 bg-white p-5">
        <h2 className="text-xl font-semibold">{order.title}</h2>
        <dl className="mt-4 grid gap-3 sm:grid-cols-2">
          <div><dt className="text-xs text-stone-500">注文番号</dt><dd>{order.orderNumber}</dd></div>
          <div><dt className="text-xs text-stone-500">ページ数</dt><dd>{order.pageCount ?? "未確定"}ページ</dd></div>
          <div><dt className="text-xs text-stone-500">販売価格（税込・送料込み）</dt><dd>{yen}</dd></div>
          <div><dt className="text-xs text-stone-500">決済</dt><dd>{paymentLabel(order.paymentState ?? "unknown")}</dd></div>
          <div><dt className="text-xs text-stone-500">入稿状態</dt><dd>{{ not_submitted: "未処理", processing: "処理中", on_hold: "保留", submitted: "入稿済み", shipped: "発送済み" }[order.fulfillmentStatus] ?? order.fulfillmentStatus}</dd></div>
          <div><dt className="text-xs text-stone-500">製本ファイル検証</dt><dd>{order.assetsVerified ? "検証済み" : "未検証"}</dd></div>
        </dl>
      </section>
      <section className="rounded border border-stone-200 bg-white p-5">
        <h2 className="font-semibold">決済試行と入金記録</h2>
        <p className="mt-2 break-all text-sm">注文ID {order.id}</p>
        <div className="my-3 grid gap-2">
          <h3 className="font-semibold">返金の照合</h3>
          {order.refundScanPending && <p>返金の再照合が完了していません。入稿・発送を停止中です。</p>}
          {!order.refundChecks?.length && <p>照合記録なし（返金の有無は未確認）</p>}
          {order.refundChecks?.map(check=><div key={check.intent} className="break-all text-sm">
            <p>{check.role==="primary"?"正規入金":check.role==="excess"?"余剰入金":"帰属未確定"}　{check.intent}</p>
            <p>{new Date(check.at).toLocaleString("ja-JP")}　{refundLabels[check.result] ?? "要確認"}
              {check.total!==null && " ／ 返金成功額 "+check.total+"円"}</p>
            {check.items.map(row=><p key={row.id}>{row.id}　{row.amount}円　{refundLabels[row.status] ?? "要確認"}</p>)}
          </div>)}
          <button className="w-fit rounded border p-2 disabled:opacity-50" disabled={busy} onClick={checkRefunds}>Stripeの返金状況を再照合</button>
          <p className="text-sm" role="status">{checkMessage || "返金を検知した場合や照合できない場合は注文を保留します。"}</p>
        </div>
        {order.refundHold ? <div role="status" className="my-3 rounded bg-amber-50 p-3">
          返金確認のため保留中（{holdReasons[order.refundHold.reason]}） {new Date(order.refundHold.startedAt).toLocaleString("ja-JP")}
          <p>対象候補 {order.refundHold.intent ?? "未特定"} ／ 予定額 {order.refundHold.plannedYen ? order.refundHold.plannedYen+"円" : "未定"}</p>
          <p>この保留操作では返金されません。既存の決済画面と製本業者への依頼状況を確認してください。</p>
          {order.refundHold.fulfillmentAtStart !== "not_submitted" && <strong>保留前に製本作業が進んでいる可能性があります。業者に確認してください。</strong>}
        </div> : (order.paymentStatus==="paid" || !!order.paymentHistory?.length) &&
          <form className="my-3 grid gap-2" onSubmit={startHold}>
            <label>保留理由 <select name="reason" required defaultValue=""><option value="">選択してください</option>
              {Object.entries(holdReasons).map(([k,v])=><option key={k} value={k}>{v}</option>)}</select></label>
            <label>対象の決済候補 <select name="intent"><option value="">未特定</option>
              {[...new Set(order.paymentHistory?.map(row=>row.intent).filter(Boolean))].map(id=><option key={id}>{id}</option>)}</select></label>
            <label>予定額（任意・対象選択時のみ） <input type="number" min="1" max={order.amountYen ?? undefined} name="yen" className="w-24 border"/> 円</label>
            <button disabled={busy || holdPending} className="w-fit rounded border p-2 disabled:opacity-50">返金確認のため保留（返金は行いません）</button>
          </form>}
        <p className="text-sm">注文への入金反映 {order.paymentStatus==="paid"?"確認済み":"未確認"}</p>
        {order.paymentState!=="paid" && <p className="my-3 rounded bg-amber-50 p-3 text-amber-950">
          {paymentLabel(order.paymentState ?? "unknown")}。確認が済むまで入稿・発送・再決済の案内・データ削除を行わないでください。
        </p>}
        <p className="mt-2 text-xs text-stone-600">日時は試行開始時または記録時です。試行の金額は注文時の請求予定額です。通知の再受信は別の入金を意味しません。</p>
        <ol className="divide-y text-sm">
          {order.paymentHistory?.map((row,index)=><li key={index} className="break-all py-3">
            <p>{row.at ? new Date(row.at).toLocaleString("ja-JP") : "日時不明"}　<strong>{paymentEventLabel(row.kind)}</strong>
              {row.amount!==null ? "　"+row.amount.toLocaleString("ja-JP")+"円" : "　金額記録なし"}</p>
            {row.attempt && <p>試行ID {row.attempt}</p>}
            {row.session && <p>Checkout Session {row.session}</p>}
            {row.intent && <p>PaymentIntent {row.intent}</p>}
            {row.event && <p>Stripeイベント {row.event}</p>}
          </li>)}
        </ol>
        {!order.paymentHistory?.length && <p className="mt-2 text-sm">決済試行の記録はありません。</p>}
      </section>
      <section className="rounded border border-stone-200 bg-white p-5">
        <h2 className="font-semibold">収録作品</h2>
        <ol className="mt-3 list-decimal space-y-1 pl-5">{order.works.map((work, index) => <li key={`${work.title}-${index}`}>{work.title}{work.author ? ` — ${work.author}` : ""}</li>)}</ol>
      </section>
      {order.editorNotesSummary && <section className="rounded border border-stone-200 bg-white p-5">
        <h2 className="font-semibold">編者のことば</h2>
        <p className="mt-2 text-sm text-stone-600">文章そのものはこの一覧に表示せず、印刷データで確認できます。</p>
        <ul className="mt-2 list-disc pl-5">
          {order.editorNotesSummary.introductionPageCount !== undefined && <li>はじめに：{order.editorNotesSummary.introductionPageCount}ページ</li>}
          {order.editorNotesSummary.closingHeading && order.editorNotesSummary.closingPageCount !== undefined && <li>{order.editorNotesSummary.closingHeading}：{order.editorNotesSummary.closingPageCount}ページ</li>}
        </ul>
      </section>}
      <section className="rounded border border-stone-200 bg-white p-5">
        <h2 className="font-semibold">配送先</h2>
        <address className="mt-3 not-italic leading-7">
          {order.customer.name}<br />〒{order.customer.postalCode}<br />{order.customer.prefecture}{order.customer.city}{order.customer.address}<br />電話：{order.customer.phone}<br />メール：{order.customer.email}
        </address>
      </section>
      <section className="rounded border border-stone-200 bg-white p-5">
        <h2 className="font-semibold">決済後の製本データ生成</h2>
        <p className="mt-3" role="status">
          {order.pdfRenderJob?.state === "queued" ? "生成待ち" :
            order.pdfRenderJob?.state === "rendering" ? "生成中" :
              order.pdfRenderJob?.state === "succeeded" ? "生成完了" :
                order.pdfRenderJob?.state === "failed" ? `生成に失敗しました（${order.pdfRenderJob.errorCode ?? "原因コード未取得"}）` :
                  order.pdfRenderJob?.state === "not_queued" ? "生成ジョブがありません。適用済みの注文は自動で再登録されません。" :
                    order.pdfRenderJob?.state === "not_applicable" ? "決済後に生成します。" :
                      "生成状態を確認できません。キュー機能の設定を確認してください。"}
        </p>
        {order.pdfRenderJob?.attemptCount !== undefined &&
          <p className="mt-1 text-sm text-stone-600">試行回数：{order.pdfRenderJob.attemptCount}</p>}
      </section>
      <section className="rounded border border-stone-200 bg-white p-5">
        <h2 className="font-semibold">決済通知メール</h2>
        <p className="mt-3" role="status">
          {order.paidNotification?.state === "queued" ? "送信待ち" :
            order.paidNotification?.state === "sending" ? "送信中" :
              order.paidNotification?.state === "sent" ? "送信済み" :
                order.paidNotification?.state === "needs_review" ? `要確認（${order.paidNotification.errorCode ?? "原因コード未取得"}）` :
                  order.paidNotification?.state === "suppressed" ? "通知機能が無効だった期間の注文のため、送信対象外です" :
                    order.paidNotification?.state === "not_created" ? "通知記録なし（既存注文など）" :
                      "通知状態を確認できません。通知キューの設定を確認してください。"}
        </p>
        {order.paidNotification?.attemptCount !== undefined &&
          <p className="mt-1 text-sm text-stone-600">送信試行回数：{order.paidNotification.attemptCount}回（上限8回）</p>}
        {order.paidNotification?.nextAttemptAt && <p className="mt-1 text-sm text-stone-600">次回確認予定：{new Date(order.paidNotification.nextAttemptAt).toLocaleString("ja-JP")}</p>}
        {order.paidNotification?.sentAt && <p className="mt-1 text-sm text-stone-600">送信日時：{new Date(order.paidNotification.sentAt).toLocaleString("ja-JP")}</p>}
      </section>
      <section className="rounded border border-stone-200 bg-white p-5">
        <h2 className="font-semibold">お客様へのメール通知</h2>
        {([[
          "注文確定メール", order.customerNotifications?.orderConfirmed,
        ], [
          "発送通知メール", order.customerNotifications?.orderShipped,
        ]] as const).map(([label, notification]) => (
          <div className="mt-3" key={label}>
            <h3 className="text-sm font-medium">{label}</h3>
            <p className="mt-1 text-sm" role="status">
              {notification?.state === "queued" ? "送信待ち" :
                notification?.state === "sending" ? "送信中" :
                  notification?.state === "sent" ? "送信済み" :
                    notification?.state === "needs_review" ? `要確認（${notification.errorCode ?? "原因コード未取得"}）` :
                      notification?.state === "suppressed" ? "通知機能が無効だったため送信対象外です" :
                        notification?.state === "not_created" ? "通知記録なし（既存注文など）" :
                          "通知状態を確認できません。通知キューの設定を確認してください。"}
            </p>
            {notification?.attemptCount !== undefined && <p className="mt-1 text-xs text-stone-600">試行回数：{notification.attemptCount}回（上限8回）</p>}
            {notification?.nextAttemptAt && <p className="mt-1 text-xs text-stone-600">次回確認予定：{new Date(notification.nextAttemptAt).toLocaleString("ja-JP")}</p>}
            {notification?.sentAt && <p className="mt-1 text-xs text-stone-600">送信日時：{new Date(notification.sentAt).toLocaleString("ja-JP")}</p>}
          </div>
        ))}
      </section>
      <section className="rounded border border-stone-200 bg-white p-5">
        <h2 className="font-semibold">製本ファイル</h2>
        {!holdPending && !order.refundHold && order.paymentState==="paid" && order.canDownloadAssets ? <div className="mt-3 flex flex-wrap gap-4">
          <button type="button" disabled={busy} className="underline" onClick={()=>void downloadVerified("body_pdf")}>本文PDFをダウンロード</button>
          <button type="button" disabled={busy} className="underline" onClick={()=>void downloadVerified("cover_png")}>表紙PNGをダウンロード</button>
        </div> : <p className="mt-3 text-sm text-stone-600">決済済みかつファイル検証済みの注文のみダウンロードできます。</p>}
      </section>
      <section className="rounded border border-stone-200 bg-white p-5">
        <h2 className="font-semibold">入稿前の確認</h2>
        <ul className="mt-3 list-disc space-y-1 pl-5 text-sm">
          <li>決済：{paymentLabel(order.paymentState ?? "unknown")}</li>
          <li>生成済みPDF・表紙PNG：{order.productionReadiness?.assetsReady ? "検証済み" : "未準備"}</li>
          <li>作品の商用利用権：{order.productionReadiness?.rightsApproved ? "全作品確認済み" : "未確認・入稿不可"}</li>
          <li>本文最終ページ数：{order.productionReadiness?.pageCount ?? order.pageCount ?? "未確定"}ページ</li>
          <li>推定背幅：{order.productionReadiness?.spineWidthMm ?? calculateSpineWidthMm(order.productionReadiness?.pageCount ?? order.pageCount ?? 0) ?? "未確定"}mm</li>
        </ul>
        <p className="mt-3 text-sm text-stone-600">製本直送.comで注文確定を確認するまでは「入稿済み」にできません。ここでは外部発注を実行しません。</p>
      </section>
      <section className="rounded border border-stone-200 bg-white p-5">
        <h2 className="font-semibold">製本直送.comへの手動入稿</h2>
        {order.fulfillmentStatus === "shipped" && <p className="mt-3">発送済み</p>}
        {order.fulfillmentStatus === "submitted" && <p className="mt-3">入稿済み：{order.productionReadiness?.printerOrderNumber ?? "注文番号未登録"}</p>}
        {!holdPending && !order.refundHold && order.paymentState==="paid" && order.fulfillmentStatus !== "shipped" && <div className="mt-4 grid max-w-xl gap-3">
          <p>外部入稿前に「処理中」を記録し、直前に再読み込みして保留がないことを確認してください。</p>
          <label className="grid gap-1 text-sm">次の状態
            <select value={nextStatus} onChange={(event) => setNextStatus(event.target.value)} className="rounded border border-stone-300 px-3 py-2">
              {(order.fulfillmentStatus === "not_submitted" ? ["processing", "on_hold"] : order.fulfillmentStatus === "processing" ? ["on_hold", "submitted"] : order.fulfillmentStatus === "on_hold" ? ["processing"] : ["shipped"]).map((status) => <option key={status} value={status}>{({ processing: "処理中", on_hold: "保留", submitted: "入稿済み", shipped: "発送済み" } as Record<string, string>)[status]}</option>)}
            </select>
          </label>
          {["submitted", "shipped"].includes(nextStatus) && <label className="grid gap-1 text-sm">製本直送.comの注文番号
            <input value={printerOrderNumber} onChange={(event) => setPrinterOrderNumber(event.target.value)} maxLength={100} autoComplete="off" className="rounded border border-stone-300 px-3 py-2" />
          </label>}
          <label className="flex items-start gap-2 text-sm"><input type="checkbox" checked={vendorOrderConfirmed} onChange={(event) => setVendorOrderConfirmed(event.target.checked)} className="mt-1" />
            {nextStatus === "shipped" ? "製本直送.com側で発送済みであることを確認しました" : nextStatus === "submitted" ? "製本直送.com側で注文確定したことを確認しました" : "状態変更を確認しました"}
          </label>
          <button type="button" className="w-fit rounded bg-stone-900 px-4 py-2 text-white disabled:opacity-50" disabled={(nextStatus !== "on_hold" && (!order.canDownloadAssets || !order.productionReadiness?.rightsApproved)) || busy || (["submitted", "shipped"].includes(nextStatus) && (!vendorOrderConfirmed || !printerOrderNumber.trim()))} onClick={markSubmitted}>{busy ? "更新中…" : "状態を記録"}</button>
        </div>}
        {!order.productionReadiness?.rightsApproved && <p className="mt-2 text-sm text-amber-800">権利台帳のA判定がないため、処理開始・入稿・ダウンロードはできません。決済済みの問題注文は保留として記録できます。</p>}
        {order.fulfillmentAudit && order.fulfillmentAudit.length > 0 && <div className="mt-5"><h3 className="font-medium">操作履歴</h3><ol className="mt-2 space-y-2 text-sm">{order.fulfillmentAudit.map((event, index) => <li key={index}>{new Date(event.createdAt).toLocaleString("ja-JP")}：{event.from} → {event.to}{event.printerOrderNumber ? "（" + event.printerOrderNumber + "）" : ""}</li>)}</ol></div>}
      </section>
    </div>
  );
}
