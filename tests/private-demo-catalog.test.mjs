import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { classifyAozoraCommercialRights } from "../lib/aozora-commercial-rights.ts";
import { calculateAozoraRightsWorkFactsSha256 } from "../lib/aozora-rights-policy.ts";
import { filterPrivateDemoCandidates, filterPrivateDemoCatalog, filterPrivateStagingACandidateCatalog, isPrivateDemoCatalogRequest, isPrivateDemoInitialAuthorId, isPrivateDemoWorkBlocked } from "../lib/private-demo-catalog.ts";
import { parsePrivateDemoModerationInput } from "../lib/private-demo-moderation-contract.ts";
import { POST as createOrder } from "../app/api/orders/route.ts";
import { POST as checkout } from "../app/api/orders/[id]/checkout/route.ts";

const env = {
  NODE_ENV: "development", AMUHON_PRIVATE_DEMO: "1", STRIPE_MODE: "test", STRIPE_SECRET_KEY: "sk_test_dummy",
};
const request = (url = "http://localhost:3000/api/works", extraHeaders = {}) => {
  const parsed = new URL(url);
  return new Request(url, { headers: { host: parsed.host, ...extraHeaders } });
};

test("private shelf requires opt-in, development, test mode and loopback", () => {
  assert.equal(isPrivateDemoCatalogRequest(request(), env), true);
  assert.equal(isPrivateDemoCatalogRequest(request("http://127.0.0.1:3000/api/works", { "x-forwarded-for": "127.0.0.1" }), env), true);
  for (const change of [{ NODE_ENV: "production" }, { AMUHON_PRIVATE_DEMO: "0" }, { STRIPE_MODE: "live" }, { STRIPE_SECRET_KEY: "sk_live_example" }]) {
    assert.equal(isPrivateDemoCatalogRequest(request(), { ...env, ...change }), false);
  }
  assert.equal(isPrivateDemoCatalogRequest(request("https://example.com/api/works"), env), false);
  assert.equal(isPrivateDemoCatalogRequest(request(undefined, { "x-forwarded-for": "198.51.100.1" }), env), false);
});

test("the owner-only cohort is exactly 30 unique valid author IDs", async () => {
  const cohort = JSON.parse(await readFile(new URL("../data/aozora-author-cohort-initial-30-ids-v1.json", import.meta.url)));
  assert.equal(cohort.personIds.length, 30);
  assert.equal(new Set(cohort.personIds).size, 30);
  assert.ok(cohort.personIds.every((personId) => isPrivateDemoInitialAuthorId(personId)));
});

test("private candidates require frozen source facts, initial-author scope, and A classification", async () => {
  const work = JSON.parse(await readFile(new URL("./fixtures/private-demo-work.json", import.meta.url)));
  assert.equal(classifyAozoraCommercialRights(work).classification, "A");
  assert.deepEqual(filterPrivateDemoCatalog([work]).map((w) => w.id), [work.id]);
  assert.deepEqual(filterPrivateDemoCatalog([{ ...work, title: "変更された作品名" }]), []);
  assert.deepEqual(filterPrivateDemoCatalog([{ ...work, workCopyrightFlags: ["あり"] }]), []);
  assert.deepEqual(filterPrivateDemoCatalog([{ ...work, id: "999999999" }]), []);

  const scopeFor = (candidate) => [{ workId: candidate.id, factsSha256: calculateAozoraRightsWorkFactsSha256(candidate) }];
  assert.deepEqual(filterPrivateDemoCandidates([work], scopeFor(work), new Set(["000081"])), [work]);
  assert.deepEqual(filterPrivateDemoCandidates([work], scopeFor(work), new Set(["000999"])), []);

  const copyrightedWork = { ...work, workCopyrightFlags: ["あり"] };
  assert.equal(classifyAozoraCommercialRights(copyrightedWork).classification, "C");
  assert.deepEqual(filterPrivateDemoCandidates([copyrightedWork], scopeFor(copyrightedWork), new Set(["000081"])), []);

  const unknownRightsWork = { ...work, workCopyrightFlags: [], missingWorkCopyrightFlagRows: 1 };
  assert.equal(classifyAozoraCommercialRights(unknownRightsWork).classification, "B");
  assert.deepEqual(filterPrivateDemoCandidates([unknownRightsWork], scopeFor(unknownRightsWork), new Set(["000081"])), []);
});

test("private staging A scope spans the ledger candidates and fails closed on stale facts or stops", async () => {
  const work = JSON.parse(await readFile(new URL("./fixtures/private-demo-work.json", import.meta.url)));
  const outsideInitial30 = {
    ...work,
    id: "880001",
    author: "追加作家",
    contributors: work.contributors.map((person) => ({ ...person, name: "追加作家", personIds: ["009999"] })),
  };
  const scopeFor = (candidate) => [{ workId: candidate.id, rightsFactsSha256: calculateAozoraRightsWorkFactsSha256(candidate) }];
  assert.equal(isPrivateDemoInitialAuthorId("009999"), false);
  assert.deepEqual(filterPrivateStagingACandidateCatalog([outsideInitial30], scopeFor(outsideInitial30)).map((item) => item.id), [outsideInitial30.id]);
  assert.deepEqual(filterPrivateStagingACandidateCatalog([work], []), []);
  assert.deepEqual(filterPrivateStagingACandidateCatalog([work], scopeFor(work).map((item) => ({ ...item, rightsFactsSha256: "f".repeat(64) }))), []);
  assert.deepEqual(filterPrivateStagingACandidateCatalog([work], [...scopeFor(work), { ...scopeFor(work)[0], rightsFactsSha256: "e".repeat(64) }]), []);
  assert.deepEqual(filterPrivateStagingACandidateCatalog([work], scopeFor(work), { revision: 1, blockedAuthorIds: [], blockedWorkIds: [work.id] }), []);
  assert.deepEqual(filterPrivateStagingACandidateCatalog([outsideInitial30], scopeFor(outsideInitial30), { revision: 1, blockedAuthorIds: ["009999"], blockedWorkIds: [] }), []);
});

test("NG/restore decisions affect author and work scope without changing existing records", async () => {
  const work = JSON.parse(await readFile(new URL("./fixtures/private-demo-work.json", import.meta.url)));
  assert.equal(isPrivateDemoWorkBlocked(work, { revision: 0, blockedAuthorIds: [], blockedWorkIds: [] }), false);
  assert.equal(isPrivateDemoWorkBlocked(work, { revision: 1, blockedAuthorIds: ["000081"], blockedWorkIds: [] }), true);
  assert.equal(isPrivateDemoWorkBlocked(work, { revision: 2, blockedAuthorIds: [], blockedWorkIds: [work.id] }), true);
  assert.equal(isPrivateDemoWorkBlocked(work, { revision: 3, blockedAuthorIds: [], blockedWorkIds: [] }), false);
  assert.equal(parsePrivateDemoModerationInput({ scopeType: "work", subjectId: work.id, decision: "ng", reason: "source review" })?.reason, "source review");
  for (const reason of ["", "   ", "x".repeat(501), "bad\nreason"]) {
    assert.equal(parsePrivateDemoModerationInput({ scopeType: "author", subjectId: "000081", decision: "ng", reason }), null);
  }
  assert.equal(parsePrivateDemoModerationInput({ scopeType: "work", subjectId: work.id, decision: "ng", reason: "ok", extra: true }), null);
});

test("private listing and order boundaries use the full staging A scope without changing public rights gates", async () => {
  const [worksRoute, flow, fixedOrder, fixedRoute, fixed120Route, adminRoute, moderationClient] = await Promise.all([
    readFile(new URL("../app/api/works/route.ts", import.meta.url), "utf8"),
    readFile(new URL("../lib/private-staging-order-flow.ts", import.meta.url), "utf8"),
    readFile(new URL("../lib/private-demo-order.ts", import.meta.url), "utf8"),
    readFile(new URL("../app/api/private-demo/orders/route.ts", import.meta.url), "utf8"),
    readFile(new URL("../app/api/private-demo/120/orders/route.ts", import.meta.url), "utf8"),
    readFile(new URL("../app/api/admin/private-demo-scope/route.ts", import.meta.url), "utf8"),
    readFile(new URL("../app/admin/orders/private-demo-scope-moderation-client.tsx", import.meta.url), "utf8"),
  ]);
  assert.match(worksRoute, /filterPrivateStagingACandidateCatalog\(catalog\.works, candidateScope, moderation\)/u);
  assert.match(worksRoute, /getPrivateStagingACandidateFacts\(\)/u);
  assert.match(worksRoute, /resolved = await loadSellableCatalog\(\)/u);
  assert.match(worksRoute, /privateShelfIndexes\(resolved\.works, `\$\{catalog\.sha256\}:\$\{moderation\.revision\}:\$\{candidateScopeVersion\}`\)/u);
  assert.match(flow, /selectedCandidates\.some\(\(work\) => isPrivateDemoWorkBlocked/u);
  assert.match(flow, /getPrivateStagingACandidateFacts\(input\.book\.workIds\)/u);
  assert.match(flow, /getPrivateStagingACandidateFacts\(row\.work_ids\)/u);
  assert.match(flow, /candidateSetId: "aozora-rights-ledger-effective-a-current"/u);
  assert.match(flow, /candidateMap\.get\(id\)/u);
  assert.match(flow, /publicSaleDecision: "not_made"/u);
  assert.match(flow, /commercialAuthorization: "none"/u);
  assert.match(flow, /isPrivateDemoWorkBlocked\(work!, moderation\)/u);
  assert.match(flow, /row\.work_ids\.some\(\(workId\) => \{/u);
  assert.match(flow, /expireOpenPrivateStagingCheckoutsForScope/u);
  assert.match(flow, /privateFlowRowMatchesScope/u);
  assert.match(fixedRoute, /assertPrivateDemoProfileNotBlocked\(PRIVATE_DEMO_28_PROFILE\)/u);
  assert.match(fixed120Route, /assertPrivateDemoProfileNotBlocked\(PRIVATE_DEMO_120_PROFILE\)/u);
  assert.match(fixedOrder, /await assertScopeAllowed\?\.\(\)/u);
  assert.match(fixedOrder, /expireOpenPrivateDemoCheckoutsForScope/u);
  assert.match(adminRoute, /recordPrivateDemoScopeDecision\([\s\S]*actorId: auth\.userId/u);
  assert.match(adminRoute, /expireOpenPrivateStagingCheckoutsForScope/u);
  assert.match(adminRoute, /expireFixedPrivateDemoCheckoutsForScope/u);
  assert.match(adminRoute, /blockedByWork = workDecision\?\.decision === "ng"/u);
  assert.match(adminRoute, /blockedByAuthor = Boolean\(blockedAuthor\)/u);
  assert.match(moderationClient, /作家側の停止を解除してください/u);
});

test("private shelf mode blocks both order creation and checkout", async () => {
  const before = process.env.AMUHON_PRIVATE_DEMO;
  process.env.AMUHON_PRIVATE_DEMO = "1";
  try {
    assert.equal((await createOrder(new Request("http://localhost:3000/api/orders", { method: "POST" }))).status, 503);
    assert.equal((await checkout(new Request("http://localhost:3000/api/orders/1/checkout", { method: "POST" }), { params: Promise.resolve({ id: "1" }) })).status, 503);
  } finally {
    if (before === undefined) delete process.env.AMUHON_PRIVATE_DEMO; else process.env.AMUHON_PRIVATE_DEMO = before;
  }
});
