import test from "node:test";
import assert from "node:assert/strict";
import { requestCatalog } from "../lib/catalog-request.ts";

test("concurrent reads share one retry and later requests check rights anew", async t => {
  let count = 0;
  t.mock.method(globalThis, "fetch", async () => {
    count++;
    if (count === 1) throw new TypeError("offline");
    return Response.json({ count }, {status: count === 2 ? 200 : 503});
  });
  const [a,b] = await Promise.all([requestCatalog("a"),requestCatalog("a")]);
  assert.deepEqual(await a.json(),await b.json());
  assert.equal(count,2);
  assert.equal((await requestCatalog("a")).status,503);
  assert.equal(count,4);
});
