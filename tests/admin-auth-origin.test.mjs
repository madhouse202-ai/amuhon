import assert from "node:assert/strict";
import test from "node:test";

import { hasUnexpectedRequestBody, isValidAdminMutationOrigin } from "../lib/admin-authorization.ts";

test("admin mutations accept only the configured same-origin loopback at 127.0.0.1:3001", () => {
  const origin = "http://127.0.0.1:3001";
  assert.equal(isValidAdminMutationOrigin(new Request(`${origin}/api/admin/private-staging-order-flow/test/worker`, {
    method: "POST",
    headers: { origin, host: "127.0.0.1:3001", "sec-fetch-site": "same-origin" },
  }), origin), true);
  assert.equal(isValidAdminMutationOrigin(new Request(`${origin}/api/admin/private-staging-order-flow/test/worker`, {
    method: "POST",
    headers: { origin: "http://127.0.0.1:3002", host: "127.0.0.1:3001", "sec-fetch-site": "same-origin" },
  }), origin), false);
  assert.equal(isValidAdminMutationOrigin(new Request("http://example.test/api/admin/private-staging-order-flow/test/worker", {
    method: "POST",
    headers: { origin: "http://example.test", host: "example.test", "sec-fetch-site": "same-origin" },
  }), origin), false);
  assert.equal(isValidAdminMutationOrigin(new Request(`${origin}/api/admin/private-staging-order-flow/test/worker`, {
    method: "POST",
    headers: { origin, host: "127.0.0.1:3001", "sec-fetch-site": "cross-site" },
  }), origin), false);
  assert.equal(isValidAdminMutationOrigin(new Request("http://localhost:3001/api/admin/private-staging-order-flow/test/worker", {
    method: "POST",
    headers: { origin: "http://localhost:3001", host: "localhost:3001", "sec-fetch-site": "same-origin" },
  }), "http://localhost:3001"), true);
  assert.equal(isValidAdminMutationOrigin(new Request(`${origin}/api/admin/private-staging-order-flow/test/worker`, {
    method: "POST",
    headers: { origin, host: "127.0.0.1:3001", "sec-fetch-site": "same-origin" },
  }), `${origin}/path`), false);
});

test("worker request accepts a bodyless POST and rejects payload bytes", async () => {
  const origin = "http://127.0.0.1:3001";
  const empty = new Request(`${origin}/api/admin/private-staging-order-flow/test/worker`, { method: "POST" });
  const emptyText = new Request(`${origin}/api/admin/private-staging-order-flow/test/worker`, { method: "POST", body: "" });
  const payload = new Request(`${origin}/api/admin/private-staging-order-flow/test/worker`, { method: "POST", body: "{}" });
  assert.equal(await hasUnexpectedRequestBody(empty), false);
  assert.equal(await hasUnexpectedRequestBody(emptyText), false);
  assert.equal(await hasUnexpectedRequestBody(payload), true);
});

test("admin login diagnostic is development-only and excludes entered credentials", async () => {
  const { readFile } = await import("node:fs/promises");
  const source = await readFile(new URL("../app/admin/login/login-form.tsx", import.meta.url), "utf8");
  assert.match(source, /process\.env\.NODE_ENV === "development"/);
  assert.match(source, /signInError\.code/);
  assert.match(source, /signInError\.status/);
  assert.doesNotMatch(source, /console\.(?:log|info|error).*?(?:email|password)/i);
});
