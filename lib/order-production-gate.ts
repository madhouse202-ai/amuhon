type RuntimeEnvironment = Record<string, string | undefined>;

/**
 * Until the pre-payment server renderer is connected, production must not use
 * the legacy buyer-supplied PDF/PNG flow. Local development keeps the existing
 * test path available; production fails closed.
 */
export function isLegacyBuyerAssetFlowEnabled(env: RuntimeEnvironment = process.env): boolean {
  return env.NODE_ENV !== "production" && env.NEXT_PUBLIC_AMUHON_PREPRINT !== "1" && env.AMUHON_PREPRINT !== "1";
}

// Both flags must be intentional. Never accept buyer files for server-generated editions.
export function preprintEnabled(env: RuntimeEnvironment = process.env): boolean {
  return env.NEXT_PUBLIC_AMUHON_PREPRINT === "1" && env.AMUHON_PREPRINT === "1" &&
    env.STRIPE_MODE === "test" && env.AMUHON_PRIVATE_DEMO !== "1";
}
