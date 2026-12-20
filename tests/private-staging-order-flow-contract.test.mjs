import assert from "node:assert/strict";
import test from "node:test";

import { LEGACY_ORDER_PRICE_VERSION, quoteOrderPrice } from "../lib/order-pricing.ts";
import {
  classifyPrivateStagingOrderConflict,
  isSafePrivateStagingOrderKeyRotation,
  isPrivateStagingOrderFlowWithinOwnerOnlyWindow,
  parsePrivateStagingOrderDraft,
} from "../lib/private-staging-order-flow-contract.ts";

const key = "2cda6d04-27ec-40e1-880b-9444c16a0a11";

function payload(workCount, pageCount, extra = {}, coverStyle = "classic", coverColor = "green") {
  return {
    idempotencyKey: key,
    book: {
      title: "本人限定テスト",
      editor: "試験",
      coverStyle,
      coverColor,
      productionLayoutVersion: "a6-perfect-binding-2-v2",
      works: Array.from({ length: workCount }, (_, index) => ({
        id: String(index + 1),
        title: `作品${index + 1}`,
        author: `作家${index + 1}`,
        cardUrl: `https://www.aozora.gr.jp/cards/000001/card${index + 1}.html`,
        textUrl: `https://www.aozora.gr.jp/cards/000001/files/${index + 1}_1.txt`,
        xhtmlUrl: `https://www.aozora.gr.jp/cards/000001/files/${index + 1}_1.html`,
      })),
    },
    declaredBodyPdfPageCount: pageCount,
    ...extra,
  };
}

test("private staging draft accepts owner-only selections at supported page sizes", () => {
  for (const [works, pages] of [[1, 24], [2, 28], [3, 120], [1, 300]]) {
    const parsed = parsePrivateStagingOrderDraft(payload(works, pages));
    assert.equal(parsed?.book.workIds.length, works);
    assert.equal(parsed?.pageCount, pages);
    assert.equal(parsed?.idempotencyKey, key);
  }
});

test("private staging draft preserves all cover designs and color variants", () => {
  for (const coverStyle of ["classic", "free", "botanical"]) {
    for (const coverColor of ["red", "blue", "green"]) {
      const parsed = parsePrivateStagingOrderDraft(payload(1, 24, {}, coverStyle, coverColor));
      assert.equal(parsed?.book.coverStyle, coverStyle);
      assert.equal(parsed?.book.coverColor, coverColor);
    }
  }
  assert.equal(parsePrivateStagingOrderDraft(payload(1, 24, {}, "unknown", "red")), null);
});

test("private staging draft preserves normalized editor notes and rejects malformed note snapshots", () => {
  const input = payload(1, 24);
  input.book.editorNotes = { version: 1, introduction: "前文\r\n二行目", closing: { kind: "ending", text: "結び" } };
  const parsed = parsePrivateStagingOrderDraft(input);
  assert.deepEqual(parsed?.book.editorNotes, {
    version: 1, introduction: "前文\n二行目", closing: { kind: "ending", text: "結び" },
  });
  input.book.editorNotes = { version: 1, introduction: "前文", unexpected: true };
  assert.equal(parsePrivateStagingOrderDraft(input), null);
});

test("unsupported page counts fail closed while all current bands through 500 pages are priced", () => {
  for (const pages of [0, 23, 25, 501, 999]) assert.equal(parsePrivateStagingOrderDraft(payload(1, pages)), null);
  assert.equal(parsePrivateStagingOrderDraft(payload(1, 302))?.pageCount, 302);
  assert.equal(quoteOrderPrice(300)?.amountYen, 3180);
  assert.equal(quoteOrderPrice(302)?.amountYen, 3680);
  assert.equal(quoteOrderPrice(500)?.amountYen, 4780);
  assert.equal(quoteOrderPrice(24, LEGACY_ORDER_PRICE_VERSION)?.amountYen, 1980);
  assert.equal(quoteOrderPrice(302, LEGACY_ORDER_PRICE_VERSION), null);
});

test("duplicate work IDs and unsupported source or legal metadata are rejected", () => {
  const duplicate = payload(2, 24);
  duplicate.book.works[1].id = duplicate.book.works[0].id;
  assert.equal(parsePrivateStagingOrderDraft(duplicate), null);

  const legalMetadata = payload(1, 24);
  legalMetadata.book.works[0].legalApproval = { approver: "invented" };
  assert.equal(parsePrivateStagingOrderDraft(legalMetadata), null);

  const sourceHash = payload(1, 24);
  sourceHash.book.works[0].sourceSha256 = "a".repeat(64);
  assert.equal(parsePrivateStagingOrderDraft(sourceHash), null);
});

test("private order boundary refuses customer contact fields and altered payloads on the same idempotency key", () => {
  const withAddress = payload(1, 24, { customer: { name: "test", address: "test" } });
  assert.equal(parsePrivateStagingOrderDraft(withAddress), null);

  const first = parsePrivateStagingOrderDraft(payload(2, 120));
  const retry = parsePrivateStagingOrderDraft(payload(2, 120));
  const changed = parsePrivateStagingOrderDraft(payload(3, 120));
  assert.equal(retry?.idempotencyKey, first?.idempotencyKey);
  assert.equal(retry?.book.workIds.join(","), first?.book.workIds.join(","));
  assert.notEqual(changed?.book.workIds.join(","), first?.book.workIds.join(","));
});

test("idempotency key rotation is allowed only when payment cannot still complete", () => {
  assert.equal(isSafePrivateStagingOrderKeyRotation("unpaid_without_checkout"), true);
  assert.equal(isSafePrivateStagingOrderKeyRotation("expired_unpaid_checkout"), true);
  assert.equal(isSafePrivateStagingOrderKeyRotation("open_checkout"), false);
  assert.equal(isSafePrivateStagingOrderKeyRotation("paid"), false);
  assert.equal(isSafePrivateStagingOrderKeyRotation("unknown"), false);
  assert.equal(classifyPrivateStagingOrderConflict({ status: "files_ready", hasPaidAt: false, hasCheckoutSession: false }), "unpaid_without_checkout");
  assert.equal(classifyPrivateStagingOrderConflict({ status: "checkout_created", hasPaidAt: false, hasCheckoutSession: false }), "unknown");
  assert.equal(classifyPrivateStagingOrderConflict({ status: "files_ready", hasPaidAt: true, hasCheckoutSession: false }), "paid");
  assert.equal(classifyPrivateStagingOrderConflict({ status: "files_ready", hasPaidAt: false, hasCheckoutSession: true, checkoutState: "expired_unpaid" }), "expired_unpaid_checkout");
  assert.equal(classifyPrivateStagingOrderConflict({ status: "files_ready", hasPaidAt: false, hasCheckoutSession: true, checkoutState: "open_unpaid" }), "open_checkout");
  assert.equal(classifyPrivateStagingOrderConflict({ status: "files_ready", hasPaidAt: false, hasCheckoutSession: true, checkoutState: "unknown" }), "unknown");
});

test("owner-only window expires after December 25 in JST and fails closed outside dev/test", () => {
  const env = {
    NODE_ENV: "development",
    AMUHON_PRIVATE_DEMO: "1",
    STRIPE_MODE: "test",
    STRIPE_SECRET_KEY: "sk_test_dummy_only",
    SUPABASE_SECRET_KEY: "sb_secret_dummy_only",
  };
  assert.equal(isPrivateStagingOrderFlowWithinOwnerOnlyWindow(env, new Date("2026-12-25T14:59:59.000Z")), true);
  assert.equal(isPrivateStagingOrderFlowWithinOwnerOnlyWindow(env, new Date("2026-12-25T15:00:00.000Z")), false);
  assert.equal(isPrivateStagingOrderFlowWithinOwnerOnlyWindow({ ...env, STRIPE_MODE: "live" }, new Date("2026-12-10T00:00:00.000Z")), false);
  assert.equal(isPrivateStagingOrderFlowWithinOwnerOnlyWindow({ ...env, NODE_ENV: "production" }, new Date("2026-12-10T00:00:00.000Z")), false);
});
