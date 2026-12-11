import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Keep the owner-only local staging demo's dev build isolated from any
  // regular development server already using the default .next directory.
  distDir: process.env.NODE_ENV === "development" && process.env.AMUHON_PRIVATE_DEMO === "1"
    ? `.next-private-demo-${process.env.AMUHON_PRIVATE_DEMO_PORT ?? "3000"}`
    : ".next",
  // This non-secret compile-time switch is enabled only in the isolated
  // renderer image; public web builds keep it disabled.
  env: {
    AMUHON_PDF_RENDERER_INTERNAL_MODE: process.env.AMUHON_PDF_RENDERER_INTERNAL_MODE === "true" ? "true" : "false",
    NEXT_PUBLIC_AMUHON_PRIVATE_TEST_MODE: process.env.NODE_ENV === "development" &&
      process.env.AMUHON_PRIVATE_DEMO === "1" && process.env.STRIPE_MODE === "test" &&
      process.env.STRIPE_SECRET_KEY?.startsWith("sk_test_") === true &&
      process.env.SUPABASE_SECRET_KEY?.startsWith("sb_secret_") === true &&
      process.env.SUPABASE_URL === "https://ahxnmkuvdpzctcwcyadl.supabase.co" &&
      process.env.NEXT_PUBLIC_SUPABASE_URL === "https://ahxnmkuvdpzctcwcyadl.supabase.co"
      ? "true" : "false",
  },
};

export default nextConfig;
