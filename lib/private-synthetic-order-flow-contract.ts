import { CURRENT_ORDER_PRICE_VERSION, quoteOrderPrice } from "./order-pricing.ts";
import { isSubmissionPageCount } from "./production.ts";
import { PRIVATE_SYNTHETIC_WORKS, type PrivateSyntheticWorkId } from "./private-synthetic-order-fixtures.ts";

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const STAGING_SUPABASE_ORIGIN = "https://ahxnmkuvdpzctcwcyadl.supabase.co";
type RuntimeEnvironment = Record<string, string | undefined>;

export type PrivateSyntheticOrderInput = {
  idempotencyKey: string;
  title: string;
  editor: string;
  pageCount: number;
  coverColor: "red" | "blue" | "green";
  workIds: PrivateSyntheticWorkId[];
};

function exactOrigin(value: string | undefined, expected: string): boolean {
  try {
    const url = new URL(value ?? "");
    return url.origin === expected && url.pathname === "/" && !url.username && !url.password && !url.search && !url.hash;
  } catch { return false; }
}

export function isPrivateSyntheticOrderFlowWithinOwnerOnlyWindow(env: RuntimeEnvironment, now = new Date()): boolean {
  if (env.NODE_ENV !== "development" || env.AMUHON_PRIVATE_DEMO !== "1" || env.AMUHON_PRIVATE_SYNTHETIC_FLOW !== "1" ||
      env.STRIPE_MODE !== "test" || !/^sk_test_[A-Za-z0-9_]+$/.test(env.STRIPE_SECRET_KEY ?? "") ||
      !/^sb_secret_[A-Za-z0-9_-]+$/.test(env.SUPABASE_SECRET_KEY ?? "") ||
      !exactOrigin(env.SUPABASE_URL, STAGING_SUPABASE_ORIGIN) || !exactOrigin(env.NEXT_PUBLIC_SUPABASE_URL, STAGING_SUPABASE_ORIGIN) ||
      env.ORDER_APP_ORIGIN !== "http://localhost:3000") return false;
  const date = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Tokyo", year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
  return date <= "2026-12-25";
}

/** Only UI fields are accepted; all work names and bodies come from the fictional fixture. */
export function parsePrivateSyntheticOrderInput(value: unknown): PrivateSyntheticOrderInput | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const raw = value as Record<string, unknown>;
  if (Object.keys(raw).some((key) => !["idempotencyKey", "title", "editor", "pageCount", "coverColor", "workIds"].includes(key))) return null;
  if (typeof raw.idempotencyKey !== "string" || !UUID_V4.test(raw.idempotencyKey) ||
      typeof raw.title !== "string" || !/^[A-Za-z0-9][A-Za-z0-9 .,'!?:()-]{0,119}$/.test(raw.title.trim()) ||
      typeof raw.editor !== "string" || !/^[A-Za-z0-9][A-Za-z0-9 .,'!?:()-]{0,79}$/.test(raw.editor.trim()) ||
      !Number.isInteger(raw.pageCount) || !isSubmissionPageCount(raw.pageCount as number) || !quoteOrderPrice(raw.pageCount as number) ||
      (raw.coverColor !== "red" && raw.coverColor !== "blue" && raw.coverColor !== "green") ||
      !Array.isArray(raw.workIds) || raw.workIds.length < 1 || raw.workIds.length > PRIVATE_SYNTHETIC_WORKS.length) return null;
  const validIds = new Set<string>(PRIVATE_SYNTHETIC_WORKS.map((work) => work.id));
  if (raw.workIds.some((id) => typeof id !== "string" || !validIds.has(id)) || new Set(raw.workIds).size !== raw.workIds.length) return null;
  return {
    idempotencyKey: raw.idempotencyKey,
    title: raw.title.trim(),
    editor: raw.editor.trim(),
    pageCount: raw.pageCount as number,
    coverColor: raw.coverColor,
    workIds: raw.workIds as PrivateSyntheticWorkId[],
  };
}

export function privateSyntheticPriceInvariant(pageCount: number, priceVersion: string, amountYen: number): boolean {
  const quote = priceVersion === CURRENT_ORDER_PRICE_VERSION ? quoteOrderPrice(pageCount, priceVersion) : null;
  return Boolean(quote && quote.amountYen === amountYen);
}
