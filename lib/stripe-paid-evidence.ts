import { paymentAccount } from "./stripe-mode.ts";
// Both callers have already authenticated the Session and validated the intent ID.
// Legacy sessions lack edition metadata. SQL independently requires proof for v3.
export async function paymentEvidence(session: Record<string, unknown>, key: string, eventAccount?: unknown) {
  const meta = session.metadata as Record<string, unknown>;
  if (meta.edition_digest === undefined && meta.pricing_version === undefined) return {};
  const account = paymentAccount();
  if (!account || !/^acct_[A-Za-z0-9]+$/.test(account)) throw Error("ACCOUNT_UNCONFIGURED");
  const get = async (path: string) => {
    const response = await fetch("https://api.stripe.com/v1/" + path, {
      method: "GET", headers: { Authorization: "Bearer " + key }, redirect: "error",
      cache: "no-store", signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) throw Error("PAYMENT_LOOKUP_FAILED");
    return await response.json();
  };
  if ((await get("account")).id !== account) throw Error("ACCOUNT_MISMATCH");
  const intent = await get("payment_intents/" + encodeURIComponent(String(session.payment_intent)));
  const verified = (eventAccount === undefined || eventAccount === account) && session.status === "complete" &&
    intent.object === "payment_intent" && intent.id === session.payment_intent &&
    intent.status === "succeeded" && intent.livemode === session.livemode &&
    intent.amount === session.amount_total && intent.amount_received === session.amount_total &&
    intent.currency === session.currency &&
    ["order_id", "checkout_attempt_id", "edition_digest", "pricing_version"].every(
      k => typeof meta[k] === "string" && intent.metadata?.[k] === meta[k]);
  return { p_evidence: { account, edition: meta.edition_digest, price: meta.pricing_version, verified } };
}
