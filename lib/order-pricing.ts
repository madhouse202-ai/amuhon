export type OrderPrice = { pageCount: number; amountYen: number; currency: "JPY" };
export const LEGACY_ORDER_PRICE_VERSION = "legacy-v1" as const;
export const CURRENT_ORDER_PRICE_VERSION = "20261213-v1" as const;
export type OrderPriceVersion = typeof LEGACY_ORDER_PRICE_VERSION | typeof CURRENT_ORDER_PRICE_VERSION;

const LEGACY_PRICE_BANDS = [
  { min: 24, max: 100, amountYen: 1_980 },
  { min: 101, max: 150, amountYen: 2_280 },
  { min: 151, max: 200, amountYen: 2_580 },
  { min: 201, max: 250, amountYen: 2_880 },
  { min: 251, max: 300, amountYen: 3_180 },
] as const;

const CURRENT_PRICE_BANDS = [
  { min: 24, max: 50, amountYen: 1_480 },
  { min: 51, max: 100, amountYen: 1_980 },
  { min: 101, max: 150, amountYen: 2_280 },
  { min: 151, max: 200, amountYen: 2_580 },
  { min: 201, max: 250, amountYen: 2_880 },
  { min: 251, max: 300, amountYen: 3_180 },
  { min: 301, max: 350, amountYen: 3_680 },
  { min: 351, max: 400, amountYen: 4_180 },
  { min: 401, max: 450, amountYen: 4_480 },
  { min: 451, max: 500, amountYen: 4_780 },
] as const;

/** Display and consistency-check mirror of the database quote. The database amount remains authoritative. */
export function quoteOrderPrice(
  pageCount: number,
  version: OrderPriceVersion = CURRENT_ORDER_PRICE_VERSION,
): OrderPrice | null {
  if (!Number.isSafeInteger(pageCount)) return null;
  const bands = version === LEGACY_ORDER_PRICE_VERSION
    ? LEGACY_PRICE_BANDS
    : version === CURRENT_ORDER_PRICE_VERSION ? CURRENT_PRICE_BANDS : null;
  if (!bands) return null;
  const band = bands.find(({ min, max }) => pageCount >= min && pageCount <= max);
  return band ? { pageCount, amountYen: band.amountYen, currency: "JPY" } : null;
}
