import assert from "node:assert/strict";
import test from "node:test";
import { POST } from "../app/api/internal/cleanup-order-uploads/route.ts";
import { POST as cleanupTemp } from "../app/api/internal/cleanup-order-temp-uploads/route.ts";

process.env.SUPABASE_URL = "https://staging-project-ref.supabase.co";
process.env.SUPABASE_SECRET_KEY = "sb_secret_test-only-server-key";
process.env.ORDER_UPLOAD_CLEANUP_SECRET = "test-only-cleanup-secret-with-more-than-32-chars";

async function invoke(request, mockFetch, handler = POST) {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = mockFetch;
  try {
    return await handler(request);
  } finally {
    globalThis.fetch = originalFetch;
  }
}

test("cleanup endpoint requires its separate server-side secret", async () => {
  let called = false;
  const result = await invoke(new Request("https://app.test/api/internal/cleanup-order-uploads", { method: "POST" }), async () => {
    called = true;
    throw new Error("must not call services");
  });
  assert.equal(result.status, 401);
  assert.equal(called, false);
});

test("retired cleanup endpoints cannot claim or delete even when enabled and authorized", async () => {
  const flag = process.env.ORDER_TEMP_UPLOAD_CLEANUP_ENABLED;
  process.env.ORDER_TEMP_UPLOAD_CLEANUP_ENABLED = "true";
  try {
    for (const handler of [POST, cleanupTemp]) {
      let calls = 0;
      const result = await invoke(new Request("https://app.test/api/internal/cleanup", {
        method: "POST", headers: { authorization: "Bearer " + process.env.ORDER_UPLOAD_CLEANUP_SECRET },
      }), async () => { calls++; throw Error("unexpected request"); }, handler);
      assert.equal(result.status, 410);
      assert.equal(calls, 0);
    }
  } finally {
    if (flag === undefined) delete process.env.ORDER_TEMP_UPLOAD_CLEANUP_ENABLED;
    else process.env.ORDER_TEMP_UPLOAD_CLEANUP_ENABLED = flag;
  }
});
