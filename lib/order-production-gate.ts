type RuntimeEnvironment = Record<string, string | undefined>;

/**
 * Until the pre-payment server renderer is connected, production must not use
 * the legacy buyer-supplied PDF/PNG flow. Local development keeps the existing
 * test path available; production fails closed.
 */
export function isLegacyBuyerAssetFlowEnabled(env: RuntimeEnvironment = process.env): boolean {
  return env.STRIPE_MODE !== "live" && env.VERCEL_ENV !== "production" && env.NODE_ENV !== "production" && env.NEXT_PUBLIC_AMUHON_PREPRINT !== "1" && env.AMUHON_PREPRINT !== "1";
}

// Both flags must be intentional. Never accept buyer files for server-generated editions.
export function preprintEnabled(env: RuntimeEnvironment = process.env): boolean {
  return env.NEXT_PUBLIC_AMUHON_PREPRINT === "1" && env.AMUHON_PREPRINT === "1" &&
    paymentDeploymentMatches(env) && env.AMUHON_PRIVATE_DEMO !== "1";
}

// An independent DB binding is also required. No fallback from live to test credentials.
export function paymentDeploymentMatches(env: RuntimeEnvironment = process.env): boolean {
  if (env.STRIPE_MODE === "test") {
    return env.VERCEL_ENV !== "production" && env.AMUHON_LIVE_PAYMENTS_ENABLED !== "1" &&
      !/^https:\/\/amuhon\.jp\/?$/i.test(env.ORDER_APP_ORIGIN ?? "");
  }
  const ref = env.AMUHON_LIVE_PROJECT_REF;
  return env.STRIPE_MODE === "live" && env.AMUHON_LIVE_PAYMENTS_ENABLED === "1" &&
    env.NODE_ENV === "production" && env.VERCEL_ENV === "production" &&
    env.ORDER_APP_ORIGIN === "https://amuhon.jp" && !!ref && /^[a-z]{20}$/.test(ref) &&
    ref !== "ahxnmkuvdpzctcwcyadl" && env.SUPABASE_URL === "https://" + ref + ".supabase.co" &&
    /^acct_[A-Za-z0-9]+$/.test(env.STRIPE_LIVE_ACCOUNT_ID ?? "") &&
    /^sk_live_.{8,}$/.test(env.STRIPE_LIVE_SECRET_KEY ?? "") &&
    /^whsec_.+$/.test(env.STRIPE_LIVE_WEBHOOK_SECRET ?? "") &&
    env.STRIPE_LIVE_WEBHOOK_SECRET !== env.STRIPE_WEBHOOK_SECRET;
}
