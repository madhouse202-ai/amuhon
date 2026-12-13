import assert from "node:assert/strict";
import test from "node:test";
import {
  CURRENT_ORDER_PRICE_VERSION,
  LEGACY_ORDER_PRICE_VERSION,
  quoteOrderPrice,
} from "../lib/order-pricing.ts";

test("current page-price bands include every requested boundary through 500 pages", () => {
  for (const [pages, amount] of [
    [24, 1480], [50, 1480], [51, 1980], [100, 1980],
    [101, 2280], [150, 2280], [151, 2580], [200, 2580],
    [201, 2880], [250, 2880], [251, 3180], [300, 3180],
    [301, 3680], [350, 3680], [351, 4180], [400, 4180],
    [401, 4480], [450, 4480], [451, 4780], [500, 4780],
  ]) {
    assert.deepEqual(quoteOrderPrice(pages), { pageCount: pages, amountYen: amount, currency: "JPY" });
  }
  assert.equal(CURRENT_ORDER_PRICE_VERSION, "20261213-v1");
  for (const pages of [0, 23, 501, 502, 1.5, Number.MAX_SAFE_INTEGER + 1, Number.NaN]) {
    assert.equal(quoteOrderPrice(pages), null, `${pages} pages have no configured price`);
  }
});

test("existing orders retain the legacy quote schedule when their stored pricing version says so", () => {
  for (const [pages, amount] of [
    [24, 1980], [50, 1980], [51, 1980], [100, 1980],
    [101, 2280], [150, 2280], [151, 2580], [200, 2580],
    [201, 2880], [250, 2880], [251, 3180], [300, 3180],
  ]) {
    assert.deepEqual(quoteOrderPrice(pages, LEGACY_ORDER_PRICE_VERSION), { pageCount: pages, amountYen: amount, currency: "JPY" });
  }
  assert.equal(quoteOrderPrice(301, LEGACY_ORDER_PRICE_VERSION), null);
  assert.equal(quoteOrderPrice(500, LEGACY_ORDER_PRICE_VERSION), null);
  assert.equal(quoteOrderPrice(24, "unknown"), null);
});
