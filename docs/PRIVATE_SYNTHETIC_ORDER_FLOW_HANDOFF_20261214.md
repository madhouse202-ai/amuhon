# Private synthetic order flow handoff

Date: 2026-12-14

## Scope

- Owner-only local flow, fictional works and generated synthetic assets, staging project, Stripe test mode.
- No production operations, public rights approval, external email delivery, fulfillment, or real payment are part of this flow.
- Reuse existing paid test orders; do not create another Checkout to verify the inbox display.

## Saved implementation and checks

- `app/private-synthetic-test/client.tsx` serializes order and inbox refreshes, applies a 10-second timeout to both reads, retries after each poll, and keeps a previously displayed inbox from regressing when a stale response contains fewer messages.
- The paid view derives its loading/error/count text and notification rows from the same inbox snapshot. A zero count with four rows cannot be produced by one render of this source.
- `tests/private-synthetic-order-flow.test.mjs` retains the synthetic 24-page and 500-page PDF/cover regression check. It validates PDF page counts and generated cover dimensions at both bounds. The suite also checks the inbox refresh/display contract.
- Most recent focused run: 9 tests passed. ESLint, TypeScript (`tsc --noEmit`), and `git diff --check` passed.
- The local synthetic inbox was observed with four records across two orders: two `operator_paid` and two `customer_order_confirmed`. The inbox file is local test data and is intentionally not versioned.

## Remaining verification

- Browser verification of the paid page is still pending. The app was not reachable from the execution environment: port 3000 reported a bind conflict, while the local API request was unavailable. No Checkout or payment was repeated.
- If the discrepancy persists after restarting the existing private development server and reloading the same paid order, inspect the served client bundle and the read-only `/api/private-synthetic-order-flow/inbox` response. Do not create a new order or payment for this check.

## Resume

1. Preserve the current private synthetic configuration and existing test orders.
2. Restart the private development app and reopen the existing paid order.
3. Confirm the inbox status, count, and listed rows agree; stop after this read-only check.
