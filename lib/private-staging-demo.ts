export const PRIVATE_STAGING_SUPABASE_ORIGIN = "https://ahxnmkuvdpzctcwcyadl.supabase.co";

function isExactOrigin(value: string | undefined, expected: string): boolean {
  if (!value) return false;
  try {
    const url = new URL(value);
    return url.origin === expected && url.pathname === "/" && !url.username && !url.password && !url.search && !url.hash;
  } catch {
    return false;
  }
}

/** Hard guard for the local-only test-order path connected to the staging project. */
export function isPrivateStagingDemoEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return env.NODE_ENV === "development" && env.AMUHON_PRIVATE_DEMO === "1" && env.STRIPE_MODE === "test" &&
    Boolean(env.STRIPE_SECRET_KEY?.startsWith("sk_test_")) &&
    Boolean(env.SUPABASE_SECRET_KEY && /^sb_secret_[A-Za-z0-9_-]+$/.test(env.SUPABASE_SECRET_KEY)) &&
    isExactOrigin(env.SUPABASE_URL, PRIVATE_STAGING_SUPABASE_ORIGIN) &&
    isExactOrigin(env.NEXT_PUBLIC_SUPABASE_URL, PRIVATE_STAGING_SUPABASE_ORIGIN);
}
