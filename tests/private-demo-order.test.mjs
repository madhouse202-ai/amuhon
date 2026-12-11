import test from "node:test";
import assert from "node:assert/strict";

import { parsePrivateDemoOrderInput, privateDemoOrigin, privateDemoStripeReady, PRIVATE_DEMO_120_PROFILE } from "../lib/private-demo-order.ts";
import { readFile } from "node:fs/promises";
import { matchesPrivateDemoDraftWorks, PRIVATE_DEMO_120_WORKS, PRIVATE_DEMO_SELECTED_WORKS } from "../lib/private-demo-works.ts";

const DEMO_ENV_KEYS = ["NODE_ENV", "AMUHON_PRIVATE_DEMO", "STRIPE_MODE", "STRIPE_SECRET_KEY", "SUPABASE_SECRET_KEY", "SUPABASE_URL", "NEXT_PUBLIC_SUPABASE_URL"];
const originalEnv = Object.fromEntries(DEMO_ENV_KEYS.map((key) => [key, process.env[key]]));

function setDemoEnv() {
  process.env.NODE_ENV = "development";
  process.env.AMUHON_PRIVATE_DEMO = "1";
  process.env.STRIPE_MODE = "test";
  process.env.STRIPE_SECRET_KEY = "sk_test_example";
  process.env.SUPABASE_SECRET_KEY = "sb_secret_example";
  process.env.SUPABASE_URL = "https://ahxnmkuvdpzctcwcyadl.supabase.co";
  process.env.NEXT_PUBLIC_SUPABASE_URL = "https://ahxnmkuvdpzctcwcyadl.supabase.co";
}

function restoreEnv() {
  for (const [key, value] of Object.entries(originalEnv)) {
    if (value === undefined) delete process.env[key]; else process.env[key] = value;
  }
}

test("private order accepts only the carried 28-page red/basic two-work sample", () => {
  const parsed = parsePrivateDemoOrderInput({
    bodyPdfPageCount: 28,
    book: { title: "見本", editor: "編者", works: ["16", "4872"], coverStyle: "classic", coverColor: "red" },
  });
  assert.deepEqual(parsed, { title: "見本", editor: "編者", workIds: ["16", "4872"] });
  assert.equal(PRIVATE_DEMO_SELECTED_WORKS[1].fileMetadata.baseText, "芥川龍之介全集 第六巻");
  assert.notEqual(PRIVATE_DEMO_SELECTED_WORKS[1].cardMetadata.baseText, PRIVATE_DEMO_SELECTED_WORKS[1].fileMetadata.baseText);
});

test("saved draft match uses exact Aozora editions and order, independent of legacy ID spelling", () => {
  const draftWorks = PRIVATE_DEMO_SELECTED_WORKS.map((work) => ({
    id: `legacy-${work.id}`,
    title: work.title,
    author: work.author,
    cardUrl: work.cardUrl,
    xhtmlUrl: work.xhtmlUrl,
  }));
  assert.equal(matchesPrivateDemoDraftWorks(draftWorks), true);
  assert.equal(matchesPrivateDemoDraftWorks([...draftWorks].reverse()), false);
  assert.equal(matchesPrivateDemoDraftWorks(draftWorks.map((work, index) => index === 0 ? { ...work, xhtmlUrl: "https://example.invalid/text.html" } : work)), false);
  assert.equal(matchesPrivateDemoDraftWorks(draftWorks.slice(0, 1)), false);
});

test("private order rejects changed selection, page count, cover, and unknown work fields", () => {
  const base = { title: "見本", editor: "編者", works: ["16", "4872"], coverStyle: "classic", coverColor: "red" };
  for (const input of [
    { book: { ...base, works: ["4872", "16"] }, bodyPdfPageCount: 28 },
    { book: base, bodyPdfPageCount: 30 },
    { book: { ...base, coverColor: "blue" }, bodyPdfPageCount: 28 },
    { book: { ...base, works: ["16", "4872", "42"] }, bodyPdfPageCount: 28 },
  ]) assert.equal(parsePrivateDemoOrderInput(input), null);
});

test("private order origin check accepts only same-origin loopback and exact Next dev forwarding", () => {
  setDemoEnv();
  try {
    const accepted = new Request("http://127.0.0.1:3000/api/private-demo/orders", {
      method: "POST", headers: { host: "127.0.0.1:3000", origin: "http://127.0.0.1:3000" },
    });
    assert.equal(privateDemoOrigin(accepted), "http://127.0.0.1:3000");
    const nextDevForwarded = new Request("http://127.0.0.1:3000/api/private-demo/orders", {
      method: "POST", headers: {
        host: "127.0.0.1:3000", origin: "http://127.0.0.1:3000",
        "x-forwarded-host": "127.0.0.1:3000", "x-forwarded-proto": "http", "x-forwarded-for": "127.0.0.1",
      },
    });
    assert.equal(privateDemoOrigin(nextDevForwarded), "http://127.0.0.1:3000");
    const nextInternalHost = new Request("http://localhost:3000/api/private-demo/orders", {
      method: "POST", headers: {
        host: "127.0.0.1:3000", origin: "http://127.0.0.1:3000",
        "x-forwarded-host": "127.0.0.1:3000", "x-forwarded-proto": "http",
      },
    });
    assert.equal(privateDemoOrigin(nextInternalHost), "http://127.0.0.1:3000");
    assert.equal(privateDemoOrigin(new Request("http://localhost:3000/api/private-demo/orders", {
      method: "POST", headers: { host: "127.0.0.1:3001", origin: "http://127.0.0.1:3001" },
    })), null);
    assert.equal(privateDemoOrigin(new Request("https://staging.example/api/private-demo/orders", {
      method: "POST", headers: { host: "staging.example", origin: "https://staging.example" },
    })), null);
    assert.equal(privateDemoOrigin(new Request("http://127.0.0.1:3000/api/private-demo/orders", {
      method: "POST", headers: { host: "127.0.0.1:3000", origin: "http://127.0.0.1:3000", "x-forwarded-host": "staging.example" },
    })), null);
    assert.equal(privateDemoOrigin(new Request("http://127.0.0.1:3000/api/private-demo/orders", {
      method: "POST", headers: { host: "127.0.0.1:3000", origin: "http://127.0.0.1:3000", "x-forwarded-proto": "https" },
    })), null);
    assert.equal(privateDemoOrigin(new Request("http://127.0.0.1:3000/api/private-demo/orders", {
      method: "POST", headers: { host: "127.0.0.1:3000", origin: "http://127.0.0.1:3000", forwarded: "for=192.0.2.8;proto=http;host=127.0.0.1:3000" },
    })), null);
    process.env.STRIPE_MODE = "live";
    assert.equal(privateDemoOrigin(accepted), null);
  } finally {
    restoreEnv();
  }
});

test("private payment helper accepts only a test-mode secret and never uses staging credentials", async () => {
  assert.equal(privateDemoStripeReady({ NODE_ENV: "development", AMUHON_PRIVATE_DEMO: "1", STRIPE_MODE: "test", STRIPE_SECRET_KEY: "sk_test_example" }), true);
  assert.equal(privateDemoStripeReady({ NODE_ENV: "development", AMUHON_PRIVATE_DEMO: "1", STRIPE_MODE: "test", STRIPE_SECRET_KEY: "sk_live_example" }), false);
  assert.equal(privateDemoStripeReady({ NODE_ENV: "production", AMUHON_PRIVATE_DEMO: "1", STRIPE_MODE: "test", STRIPE_SECRET_KEY: "sk_test_example" }), false);
  const [createRoute, finalizeRoute, coverRoute] = await Promise.all([
    readFile(new URL("../app/api/private-demo/orders/route.ts", import.meta.url), "utf8"),
    readFile(new URL("../app/api/private-demo/finalize/route.ts", import.meta.url), "utf8"),
    readFile(new URL("../app/api/private-demo/save-cover/route.ts", import.meta.url), "utf8"),
  ]);
  assert.doesNotMatch(`${createRoute}\n${finalizeRoute}\n${coverRoute}`, /SUPABASE_|callOrderRpc|createSupabaseServiceHeaders/u);
  const orderImplementation = await readFile(new URL("../lib/private-demo-order.ts", import.meta.url), "utf8");
  assert.doesNotMatch(orderImplementation, /["']payment_method_types(?:\[0\])?["']/u);
});

test("120-page private profile accepts only the requested title, ordered works, green cover, and page count", () => {
  const base = {
    bodyPdfPageCount: 120,
    book: {
      title: "ぼくのはじめてつくった本",
      editor: "編者",
      works: ["68", "866", "4563"],
      coverStyle: "classic",
      coverColor: "green",
    },
  };
  const parsed = parsePrivateDemoOrderInput(base, PRIVATE_DEMO_120_PROFILE);
  assert.deepEqual(parsed?.workIds, ["68", "866", "4563"]);
  assert.equal(parsed?.title, "ぼくのはじめてつくった本");
  assert.deepEqual(PRIVATE_DEMO_120_WORKS.map(({ title, author }) => [title, author]), [
    ["神神の微笑", "芥川 竜之介"],
    ["ある宇宙塵の秘密", "海野 十三"],
    ["悪獣篇", "泉 鏡花"],
  ]);
  for (const changed of [
    { ...base, bodyPdfPageCount: 28 },
    { ...base, book: { ...base.book, coverColor: "red" } },
    { ...base, book: { ...base.book, works: ["866", "68", "4563"] } },
    { ...base, book: { ...base.book, title: "別の書名" } },
  ]) assert.equal(parsePrivateDemoOrderInput(changed, PRIVATE_DEMO_120_PROFILE), null);
  assert.equal(parsePrivateDemoOrderInput({ ...base, bodyPdfPageCount: 28 }), null);
});
