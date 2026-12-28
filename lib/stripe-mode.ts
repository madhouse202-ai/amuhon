import { paymentDeploymentMatches, paymentOperationEnabled, preprintEnabled, serverPaymentRecords } from "./order-production-gate.ts";

export function paymentAccount() {
  return process.env.STRIPE_MODE === "live" ? process.env.STRIPE_LIVE_ACCOUNT_ID : process.env.STRIPE_CHECKOUT_ACCOUNT_ID;
}

export function fulfillmentEnvironment() {
  const account = paymentAccount();
  if (!paymentDeploymentMatches(process.env, true) || !account || !/^acct_[A-Za-z0-9]+$/.test(account)) return null;
  return { p_account_id: account, p_live: process.env.STRIPE_MODE === "live" };
}

export function paymentSigningSecret() {
  return process.env.STRIPE_MODE === "live" ? process.env.STRIPE_LIVE_WEBHOOK_SECRET : process.env.STRIPE_WEBHOOK_SECRET;
}

export type StripeMode = "test" | "live";

export type StripeServerConfig = {
  mode: StripeMode;
  livemode: boolean;
  secretKey: string;
};

/** A mode must be explicit, and the secret-key prefix must agree with it. */
export function getStripeServerConfig(operation: "checkout"|"webhook"|"reconcile" = "checkout"): StripeServerConfig | null {
  const mode = process.env.STRIPE_MODE;
  const existing = operation !== "checkout";
  if (!paymentOperationEnabled(operation) || !paymentDeploymentMatches(process.env, existing)) return null;
  if (!existing && mode === "live" && !preprintEnabled()) return null;
  if ((existing ? serverPaymentRecords() : preprintEnabled()) &&
    (!paymentSigningSecret()?.startsWith("whsec_") || !/^acct_[A-Za-z0-9]+$/.test(paymentAccount() ?? ""))) return null;
  const secretKey = mode === "live" ? process.env.STRIPE_LIVE_SECRET_KEY : process.env.STRIPE_SECRET_KEY;
  if ((mode !== "test" && mode !== "live") || !secretKey || secretKey.length < 16) return null;

  const expectedPrefix = mode === "live" ? "sk_live_" : "sk_test_";
  if (!secretKey.startsWith(expectedPrefix)) return null;

  return { mode, livemode: mode === "live", secretKey };
}

export function isCheckoutSessionIdForMode(value: unknown, mode: StripeMode): value is string {
  return typeof value === "string" && (mode === "live"
    ? /^cs_live_[A-Za-z0-9]+$/.test(value)
    : /^cs_test_[A-Za-z0-9]+$/.test(value));
}
