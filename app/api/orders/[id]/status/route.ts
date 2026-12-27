import { preprintEnabled, serverPaymentRecords, paymentOperationEnabled } from "../../../../../lib/order-production-gate.ts";
import { inspectResume } from "../../../../../lib/order-resume-server.ts";
import { validOrderPostOrigin } from "../../../../../lib/order-checkout-server.ts";
import { hashOrderUploadToken } from "../../../../../lib/order-upload-token.ts";
import { readOrderUploadCookie } from "../../../../../lib/order-upload-cookie.ts";
import { callOrderRpc, getSupabaseServerConfig, isValidOrderId, validOrderReadOrigin } from "../../../../../lib/order-checkout-server.ts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function fail(message: string, status: number) {
  return Response.json({ error: message }, { status, headers: { "Cache-Control": "no-store" } });
}

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  if (!serverPaymentRecords() || !validOrderPostOrigin(request)) return fail("注文状況を確認できません。",403);
  return GET(request,context);
}

export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params;
  if (!isValidOrderId(id) || !validOrderReadOrigin(request)) return fail("注文状況を確認できません。", 404);
  const token = readOrderUploadCookie(request, id);
  if (!token) return fail("注文状況を確認する権限がありません。", 403);
  const config = getSupabaseServerConfig();
  if (!config) return fail("注文状況サービスが未設定です。", 503);
  try {
    let edition: Record<string, unknown> = {};
    if (serverPaymentRecords()) {
      const proof = await callOrderRpc(config, "amuhon_preprint_status", {p_order_id: id, p_upload_token_hash: hashOrderUploadToken(token)});
      if (!proof.ok) return fail("生成状態を確認できません。", 503);
      if (!proof.data?.state) return fail("注文の版を確認できません。",409);
      if(proof.data.state==="retired") {
        return Response.json({preparation:"retired",replacementDigest:proof.data.replacementDigest,
          replacementKey:proof.data.replacementKey,canCheckout:false,filesVerified:false},
          {headers:{"Cache-Control":"no-store"}});
      }
      edition = {digest:proof.data.digest, deliveryConfirmed:proof.data.deliveryConfirmed === true};
      if (proof.data.state !== "ready") {
        // A stale edition must not implicitly retire an order with a payment history.
        if (proof.data.state==="expired" || proof.data.state==="failed") {
          const previous=await callOrderRpc(config,"get_amuhon_order_checkout_status",{
            p_order_id:id,p_upload_token_hash:hashOrderUploadToken(token),
          });
          if (!previous.ok || previous.data?.orderId!==id || previous.data.checkoutState!=="not_started") {
            return fail("お支払い履歴の確認が必要です。再注文せず運営者にお問い合わせください。",409);
          }
        }
        return Response.json({ ...edition, preparation: proof.data.state, filesVerified: false, canCheckout: false }, { headers: { "Cache-Control": "no-store" } });
      }
    }
    const result = await callOrderRpc(config, "get_amuhon_order_checkout_status", {
      p_order_id: id,
      p_upload_token_hash: hashOrderUploadToken(token),
    });
    if (!result.ok || !result.data || result.data.orderId !== id) return fail("注文状況を取得できませんでした。", 502);
    const receipt = serverPaymentRecords() ? await callOrderRpc(config, "amuhon_order_receipt", {
      p_order_id: id, p_upload_token_hash: hashOrderUploadToken(token),
    }).catch(()=>({ok:false,data:null})) : null;
    if (receipt && (!receipt.ok || !receipt.data) && result.data.status!=="paid") return fail("注文情報の再確認が必要です。", 503);
    const resume = receipt?.ok && edition.deliveryConfirmed && typeof edition.digest==="string"
      ? await inspectResume(config,{p_order_id:id,p_upload_token_hash:hashOrderUploadToken(token)},
          edition.digest,request.method==="POST").catch(()=>({state:"unknown" as const,paid:false}))
      : null;
    const paid = result.data.status==="paid" || resume?.state==="paid" || resume?.paid===true;
    const eligible = resume?.state==="retry" ? result.data.checkoutState==="expired_review_required" :
      result.data.canCheckout===true && (!receipt || (resume && ["ready","open","legacy"].includes(resume.state)));
    return Response.json({
      ...edition,
      orderNumber: receipt?.data?.orderNumber,
      title: receipt?.data?.title,
      review: receipt?.data?.review===true || resume?.state==="review",
      fulfillmentConfirmed: paid && receipt?.ok===true && receipt.data?.review===false &&
        receipt.data.fulfillable===true && resume?.state==="paid",
      resumeState: resume?.state,
      // A payment first discovered during this read cannot authorize starting another edition.
      previouslyPaid: result.data.status==="paid" && resume?.state==="paid",
      status: paid ? "paid" : result.data.status,
      pageCount: result.data.pageCount,
      pricingVersion: result.data.pricingVersion,
      filesVerified: result.data.filesVerified === true,
      quotedAmountYen: result.data.quotedAmountYen,
      amountYen: result.data.amountYen,
      currency: result.data.currency,
      priceConsistent: result.data.priceConsistent === true,
      canCheckout: paymentOperationEnabled("checkout") && (!receipt || preprintEnabled()) && !paid && Boolean(eligible) && (!receipt || (result.data.filesVerified===true &&
        result.data.priceConsistent===true && !receipt.data?.review)),
      checkoutState: result.data.checkoutState,
      livemode: result.data.livemode === true ? true : result.data.livemode === false ? false : null,
    }, { headers: { "Cache-Control": "no-store" } });
  } catch {
    return fail("注文状況を取得できませんでした。", 502);
  }
}
