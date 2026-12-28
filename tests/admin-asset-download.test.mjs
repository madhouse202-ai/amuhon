import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import {createHash} from "node:crypto";
import {verifiedPrintBlob} from "../lib/print-asset-bytes.ts";

import {
  ADMIN_ASSET_BUCKET,
  ADMIN_ASSET_MAX_BYTES,
  ADMIN_ASSET_SIGNED_URL_TTL_SECONDS,
  createAdminAssetDownloadHandler,
  createSignedAdminAssetDownload,
} from "../lib/admin-asset-download.ts";

const ROOT = new URL("../", import.meta.url);
const ORDER_ID = "2c7f94c7-c11e-4f19-a718-b66c0b31f047";
const ADMIN_ID = "d9d71ea0-115c-4b26-8c1d-86bead2aecc4";
const ORIGIN = "https://amuhon-test.supabase.co";
const sample=Buffer.alloc(1024,7);
const DIGEST = createHash("sha256").update(sample).digest("hex");

function finalizedAsset(asset = "body_pdf", orderId = ORDER_ID) {
  const fileName = asset === "body_pdf" ? "body.pdf" : "cover.png";
  return {
    storagePath: `${orderId}/${fileName}`,
    contentType: asset === "body_pdf" ? "application/pdf" : "image/png",
    sha256: DIGEST,
    size:sample.length,
  };
}

function signedUrl(path, fileName = "body.pdf", origin = ORIGIN) {
  return `${origin}/storage/v1/object/sign/${ADMIN_ASSET_BUCKET}/${path}?token=test-token&download=${fileName}`;
}

function sourceFor(overrides = {}) {
  return {
    getBucket: async () => ({ data: { id: ADMIN_ASSET_BUCKET, public: false }, error: null }),
    getFinalizedAsset: async (orderId, asset) => ({ data: finalizedAsset(asset, orderId), error: null }),
    getObjectInfo: async (path) => ({
      data: { bucketId: ADMIN_ASSET_BUCKET, name: path, contentType: path.endsWith("cover.png") ? "image/png" : "application/pdf", size: 1024 },
      error: null,
    }),
    createSignedUrl: async (path, expiresIn, fileName) => ({
      data: { signedUrl: signedUrl(path, fileName) },
      error: null,
    }),
    ...overrides,
  };
}

function routeHandler(overrides = {}) {
  const events = [];
  let clientRequests = 0;
  const handler = createAdminAssetDownloadHandler({
    requireAdmin: async () => ({ allowed: true, userId: ADMIN_ID }),
    authFailureResponse: (auth) => Response.json({ error: auth.reason }, { status: auth.status, headers: { "Cache-Control": "no-store" } }),
    createServiceClient: () => { clientRequests += 1; return { marker: "service-client" }; },
    createSignedDownload: async (_client, orderId, asset) => createSignedAdminAssetDownload(sourceFor(),ORIGIN,orderId,asset),
    recordUrlIssued: (event) => events.push(event),
    ...overrides,
  });
  return { handler, events, getClientRequests: () => clientRequests };
}

async function get(handler, id = ORDER_ID, asset = "body_pdf") {
  return handler(new Request("https://amuhon.test/api"), { params: Promise.resolve({ id, asset }) });
}

test("unauthenticated and non-admin requests are rejected before service-role access", async () => {
  for (const auth of [
    { allowed: false, status: 401, reason: "unauthenticated" },
    { allowed: false, status: 403, reason: "forbidden" },
  ]) {
    const route = routeHandler({ requireAdmin: async () => auth });
    const response = await get(route.handler);
    assert.equal(response.status, auth.status);
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.equal(route.getClientRequests(), 0);
    assert.equal(route.events.length, 0);
  }

  const unavailable = routeHandler({ createServiceClient: () => null });
  const unavailableResponse = await get(unavailable.handler);
  assert.equal(unavailableResponse.status, 503);
  assert.equal(unavailableResponse.headers.get("cache-control"), "no-store");
});

test("admin gets verified download metadata and the exact bytes are rechecked after URL issuance", async t => {
  let bytes=sample;
  t.mock.method(globalThis,"fetch",async()=>new Response(bytes,{headers:{"Content-Type":"application/pdf"}}));
  let issued = null;
  const result = await createSignedAdminAssetDownload(sourceFor({
    createSignedUrl: async (path, ttl, fileName) => {
      issued = { path, ttl, fileName };
      return { data: { signedUrl: signedUrl(path, fileName) }, error: null };
    },
  }), ORIGIN, ORDER_ID, "body_pdf");
  assert.deepEqual(issued, { path: `${ORDER_ID}/body.pdf`, ttl: ADMIN_ASSET_SIGNED_URL_TTL_SECONDS, fileName: "body.pdf" });
  assert.equal(ADMIN_ASSET_SIGNED_URL_TTL_SECONDS, 60);
  assert.equal(ADMIN_ASSET_MAX_BYTES, 40_000_000);
  assert.equal(result.fileName, "body.pdf");

  const route = routeHandler();
  const response = await get(route.handler);
  assert.equal(response.status, 200);
  const download=await response.json();
  assert.deepEqual(Buffer.from(await (await verifiedPrintBlob(download)).arrayBuffer()),sample);
  bytes=Buffer.alloc(1024,8);
  await assert.rejects(verifiedPrintBlob(download),/PRINT_HASH/);
  assert.equal(response.headers.get("cache-control"), "private, no-store, max-age=0");
  assert.equal(response.headers.get("pragma"), "no-cache");
  assert.equal(response.headers.get("referrer-policy"), "no-referrer");
  assert.equal(response.headers.get("location"),null);
  assert.deepEqual(route.events, [{ adminUserId: ADMIN_ID, orderId: ORDER_ID, asset: "body_pdf" }]);
  assert.equal(JSON.stringify(route.events).includes("test-token"), false);

  const cover = await createSignedAdminAssetDownload(sourceFor(), ORIGIN, ORDER_ID, "cover_png");
  assert.equal(cover.fileName, "cover.png");
  assert.match(cover.signedUrl, /download=cover.png/);
});

test("missing order, unfinalized asset, invalid id, and invalid asset fail closed", async () => {
  const missingOrder = await createSignedAdminAssetDownload(sourceFor({
    getFinalizedAsset: async () => ({ data: null, error: null }),
  }), ORIGIN, ORDER_ID, "body_pdf");
  assert.equal(missingOrder, null);

  const unfinalized = await createSignedAdminAssetDownload(sourceFor({
    // The finalized-asset RPC returns no row unless the DB readiness checks pass.
    getFinalizedAsset: async () => ({ data: null, error: null }),
  }), ORIGIN, ORDER_ID, "body_pdf");
  assert.equal(unfinalized, null);

  const invalidId = await createSignedAdminAssetDownload(sourceFor(), ORIGIN, "not-an-order", "body_pdf");
  assert.equal(invalidId, null);
  const invalidAsset = await createSignedAdminAssetDownload(sourceFor(), ORIGIN, ORDER_ID, "source_zip");
  assert.equal(invalidAsset, null);

  const route = routeHandler();
  const invalidAssetResponse = await get(route.handler, ORDER_ID, "source_zip");
  assert.equal(invalidAssetResponse.status, 404);
  assert.equal(invalidAssetResponse.headers.get("cache-control"), "no-store");
  assert.equal(route.getClientRequests(), 0);

  const noFinalizedArtifact = routeHandler({
    createSignedDownload: async () => null,
  });
  const noArtifactResponse = await get(noFinalizedArtifact.handler);
  assert.equal(noArtifactResponse.status, 409);
  assert.equal(noArtifactResponse.headers.get("cache-control"), "no-store");
});

test("only the canonical order path, bucket, type, digest, and bounded object metadata are signed", async () => {
  const publicBucket = await createSignedAdminAssetDownload(sourceFor({
    getBucket: async () => ({ data: { id: ADMIN_ASSET_BUCKET, public: true }, error: null }),
  }), ORIGIN, ORDER_ID, "body_pdf");
  assert.equal(publicBucket, null);

  const wrongPath = await createSignedAdminAssetDownload(sourceFor({
    getFinalizedAsset: async () => ({ data: { ...finalizedAsset(), storagePath: `${ORDER_ID}-other/body.pdf` }, error: null }),
  }), ORIGIN, ORDER_ID, "body_pdf");
  assert.equal(wrongPath, null);

  for (const info of [
    { bucketId: "public", name: `${ORDER_ID}/body.pdf`, contentType: "application/pdf", size: 1024 },
    { bucketId: ADMIN_ASSET_BUCKET, name: "other/body.pdf", contentType: "application/pdf", size: 1024 },
    { bucketId: ADMIN_ASSET_BUCKET, name: `${ORDER_ID}/body.pdf`, contentType: "image/png", size: 1024 },
    { bucketId: ADMIN_ASSET_BUCKET, name: `${ORDER_ID}/body.pdf`, contentType: "application/pdf", size: ADMIN_ASSET_MAX_BYTES + 1 },
    { bucketId: ADMIN_ASSET_BUCKET, name: `${ORDER_ID}/body.pdf`, contentType: "application/pdf", size: 0 },
  ]) {
    const result = await createSignedAdminAssetDownload(sourceFor({
      getObjectInfo: async () => ({ data: info, error: null }),
    }), ORIGIN, ORDER_ID, "body_pdf");
    assert.equal(result, null);
  }

  const invalidDigest = await createSignedAdminAssetDownload(sourceFor({
    getFinalizedAsset: async () => ({ data: { ...finalizedAsset(), sha256: "not-a-digest" }, error: null }),
  }), ORIGIN, ORDER_ID, "body_pdf");
  assert.equal(invalidDigest, null);
});

test("signing failures and malformed signed URLs return safe non-cacheable errors", async () => {
  await assert.rejects(() => createSignedAdminAssetDownload(sourceFor({
    createSignedUrl: async () => ({ data: null, error: { message: "private provider error" } }),
  }), ORIGIN, ORDER_ID, "body_pdf"));

  const signingFailure = routeHandler({
    createSignedDownload: async () => { throw new Error("secret signed URL must not escape"); },
  });
  const failedResponse = await get(signingFailure.handler);
  assert.equal(failedResponse.status, 502);
  assert.equal(failedResponse.headers.get("cache-control"), "no-store");
  assert.equal(await failedResponse.text().then((body) => body.includes("secret signed URL")), false);

  await assert.rejects(() => createSignedAdminAssetDownload(sourceFor({
    createSignedUrl: async (path, _ttl, fileName) => ({ data: { signedUrl: signedUrl(path, fileName, "https://attacker.example") }, error: null }),
  }), ORIGIN, ORDER_ID, "body_pdf"));
  await assert.rejects(() => createSignedAdminAssetDownload(sourceFor({
    createSignedUrl: async (path, _ttl, fileName) => ({ data: { signedUrl: `${signedUrl(path, fileName)}&unexpected=1` }, error: null }),
  }), ORIGIN, ORDER_ID, "body_pdf"));
});

test("a hold or revision change during storage verification blocks URL release", async t=>{
  t.mock.method(globalThis,"fetch",async()=>new Response(sample,{headers:{"Content-Type":"application/pdf"}}));
  const file=await createSignedAdminAssetDownload(sourceFor(),ORIGIN,ORDER_ID,"body_pdf");
  for(const changed of [null,{...file,identity:{...file.identity,sha256:"b".repeat(64)}}]){
    let calls=0;
    const route=routeHandler({createSignedDownload:async()=>calls++===0?file:changed});
    assert.equal((await get(route.handler)).status,409);
    assert.equal(route.events.length,0);
  }
});

test("corruption, truncation, excess, unavailable object and size mismatch block release",async t=>{
  const route=routeHandler();
  let bytes;
  t.mock.method(globalThis,"fetch",async()=>{
    if(!bytes) throw Error("network");
    return new Response(bytes,{headers:{"Content-Type":"application/pdf"}});
  });
  for(bytes of [undefined,Buffer.alloc(1024),Buffer.alloc(1023),Buffer.alloc(1025)]){
    assert.equal((await get(route.handler)).status,502);
  }
  assert.equal(route.events.length,0);
  assert.equal(await createSignedAdminAssetDownload(sourceFor({
    getFinalizedAsset:async()=>({data:{...finalizedAsset(),size:999}}),
    createSignedUrl:()=>assert.fail(),
  }),ORIGIN,ORDER_ID,"body_pdf"),null);
});

test("the Vercel route never buffers or relays the file", async () => {
  const route = await readFile(new URL("app/api/admin/orders/[id]/files/[asset]/route.ts", ROOT), "utf8");
  const adminData = await readFile(new URL("lib/admin-data.ts", ROOT), "utf8");
  const helper = await readFile(new URL("lib/admin-asset-download.ts", ROOT), "utf8");
  assert.doesNotMatch(`${route}\n${adminData}\n${helper}`, /\.download\(|arrayBuffer\(|response\.body|getReader\(|file\.bytes|Uint8Array/);
  assert.match(helper, /storageInfo/);
  assert.match(helper, /createSignedUrl/);
  assert.match(helper, /await verifyStoredPrint\(download\)/);
  assert.doesNotMatch(helper,/Location: download\.signedUrl/);
  assert.doesNotMatch(route, /console\.(?:info|log|error).*signedUrl|console\.(?:info|log|error).*token/i);
});
