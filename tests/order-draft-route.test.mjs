import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import JSZip from "jszip";
import { POST } from "../app/api/orders/route.ts";
import { CURRENT_AOZORA_RIGHTS_POLICY } from "../lib/aozora-rights-policy.ts";
import { hashOrderUploadToken } from "../lib/order-upload-token.ts";
import { AOZORA_ATTRIBUTION_NOTICE } from "../lib/aozora-commercial-rights.ts";

const originalEnv = {
  STRIPE_MODE: process.env.STRIPE_MODE,
  STRIPE_CHECKOUT_ACCOUNT_ID: process.env.STRIPE_CHECKOUT_ACCOUNT_ID,
  SUPABASE_URL: process.env.SUPABASE_URL,
  SUPABASE_SECRET_KEY: process.env.SUPABASE_SECRET_KEY,
  ORDER_RATE_LIMIT_SECRET: process.env.ORDER_RATE_LIMIT_SECRET,
  ORDER_APP_ORIGIN: process.env.ORDER_APP_ORIGIN,
};
process.env.STRIPE_MODE = "test";
process.env.STRIPE_CHECKOUT_ACCOUNT_ID = "acct_fixture";
process.env.SUPABASE_URL = "https://staging-project-ref.supabase.co";
process.env.SUPABASE_SECRET_KEY = "sb_secret_test-only-server-key";
process.env.ORDER_RATE_LIMIT_SECRET = "test-only-rate-limit-secret-with-32-characters";
process.env.ORDER_APP_ORIGIN = "https://app.test";

test("closing new intake stops orders before body processing even in local legacy mode", async t => {
  const old=process.env.AMUHON_ORDER_INTAKE_ENABLED;
  t.after(()=>{
    if(old===undefined) delete process.env.AMUHON_ORDER_INTAKE_ENABLED;
    else process.env.AMUHON_ORDER_INTAKE_ENABLED=old;
  });
  const request=()=>new Request("https://app.test/api/orders",{method:"POST"});
  process.env.AMUHON_ORDER_INTAKE_ENABLED="0";
  assert.equal((await POST(request())).status,503);
  process.env.AMUHON_ORDER_INTAKE_ENABLED="1";
  assert.equal((await POST(request())).status,415);
});

const input = {
  idempotencyKey: "d9d71ea0-115c-4b26-8c1d-86bead2aecc4",
  customer: {
    name: "テスト利用者", postalCode: "1000001", prefecture: "東京都",
    city: "千代田区", address: "1-1", phone: "0312345678", email: "test@example.jp",
  },
  book: {
    title: "テスト本", editor: "編者", coverStyle: "classic", coverColor: "red",
    // The browser's title, contributor and URLs must be ignored; only this
    // catalog ID selects a work on the server.
    works: [{
      id: "000015", title: "偽の作品名", author: "偽の作者",
      cardUrl: "https://example.test/card", textUrl: "https://example.test/text", xhtmlUrl: "https://example.test/text.xhtml",
    }],
  },
  declaredBodyPdfPageCount: 24,
};

const xhtmlBytes = new TextEncoder().encode('<html><body><div class="main_text">検証用本文</div></body></html>');
const sourceSha256 = createHash("sha256").update(xhtmlBytes).digest("hex");
const catalogZip = await (async () => {
  const archive = new JSZip();
  const row = [
    "000015", "カタログ上の作品", "青空", "作者", "著者", "あおぞら", "さくしゃ", "かたろぐじょうのさくひん", "かたろぐじょうのさくひん",
    "https://www.aozora.gr.jp/cards/000015/card000015.html",
    "https://www.aozora.gr.jp/cards/000015/files/000015_0.txt",
    "https://www.aozora.gr.jp/cards/000015/files/000015_0.html",
    "初出情報", "底本", "出版社", "入力者", "校正者", "なし", "000123", "なし",
  ];
  const differentFolderRow = [
    "799", "夢十夜", "夏目", "漱石", "著者", "なつめ", "そうせき", "ゆめじゅうや", "ゆめじゅうや",
    "https://www.aozora.gr.jp/cards/000148/card799.html",
    "https://www.aozora.gr.jp/cards/000148/files/799_ruby_14972.zip",
    "https://www.aozora.gr.jp/cards/000148/files/799_14972.html",
    "初出情報", "底本", "出版社", "入力者", "校正者", "なし", "000148", "なし",
  ];
  const unsafeUrlRow = [
    "000016", "確認用作品", "青空", "確認", "著者", "あおぞら", "かくにん", "かくにんようさくひん", "かくにんようさくひん",
    "https://www.aozora.gr.jp/cards/000016/card000016.html",
    "https://www.aozora.gr.jp/cards/000016/files/000016_0.txt",
    "https://example.test/000016.html",
    "", "", "", "", "", "なし", "000016", "なし",
  ];
  const protectedRow = row.map((value) => value.replaceAll("000015", "000017"));
  protectedRow[17] = "あり";
  archive.file("catalog.csv", [
    ["作品ID", "作品名", "姓", "名", "役割フラグ", "姓読み", "名読み", "作品名読み", "ソート用読み", "図書カードURL", "テキストファイルURL", "XHTMLファイルURL", "初出", "底本名1", "底本出版社名1", "入力者", "校正者", "作品著作権フラグ", "人物ID", "人物著作権フラグ"].join(","),
    row.map((value) => `"${String(value).replaceAll('"', '""')}"`).join(","),
    differentFolderRow.map((value) => `"${String(value).replaceAll('"', '""')}"`).join(","),
    unsafeUrlRow.map((value) => `"${String(value).replaceAll('"', '""')}"`).join(","),
    protectedRow.join(","),
  ].join("\n"));
  return archive.generateAsync({ type: "uint8array" });
})();

async function invoke(mockDraftRpc, {
  environment = () => Response.json({ matched: true }),
  payload = input,
  path = "/api/orders", cookie = "",
  rightsApproval = { approved: true, notices: [{ workId: "000015", sourceSha256, conditions: AOZORA_ATTRIBUTION_NOTICE }] },
} = {}) {
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, init) => {
    const target = String(url);
    if(target.endsWith("/rpc/amuhon_check_payment_environment")) return environment();
    calls.push({ url: target, init });
    if (target === "https://www.aozora.gr.jp/index_pages/list_person_all_extended_utf8.zip") {
      return new Response(catalogZip, { status: 200, headers: { "content-type": "application/zip" } });
    }
    if (target === "https://www.aozora.gr.jp/cards/000015/files/000015_0.html" ||
        target === "https://www.aozora.gr.jp/cards/000017/files/000017_0.html") {
      return new Response(xhtmlBytes, { status: 200, headers: { "content-type": "application/xhtml+xml; charset=utf-8" } });
    }
    if (target === "https://www.aozora.gr.jp/cards/000148/files/799_14972.html") {
      return new Response(xhtmlBytes, { status: 200, headers: { "content-type": "application/xhtml+xml; charset=utf-8" } });
    }
    if (target.endsWith("/rpc/check_amuhon_works_commercial_rights_v1")) {
      return Response.json(rightsApproval);
    }
    return mockDraftRpc(url, init, calls);
  };
  try {
    const response = await POST(new Request("https://app.test"+path, {
      method: "POST",
      headers: { Origin: "https://app.test", "Content-Type": "application/json", "x-real-ip": "192.0.2.20", cookie },
      body: JSON.stringify(payload),
    }));
    return { response, calls };
  } finally {
    globalThis.fetch = originalFetch;
  }
}

test("delivery is not written when the account or environment RPC is unavailable", async () => {
  const account = process.env.STRIPE_CHECKOUT_ACCOUNT_ID;
  const noWrite = () => assert.fail("unexpected order or delivery write");
  try {
    for (const environment of [
      () => Response.json({ matched: false }),
      () => Response.json({ code: "PGRST202" }, { status: 404 }),
      () => { throw Error("offline"); },
    ]) {
      const { response } = await invoke(noWrite, { environment });
      assert.equal(response.status, 503);
      assert.match((await response.json()).error, /配送先は保存されていません/);
    }
    delete process.env.STRIPE_CHECKOUT_ACCOUNT_ID;
    assert.equal((await invoke(noWrite, { environment: noWrite })).response.status, 503);
  } finally {
    process.env.STRIPE_CHECKOUT_ACCOUNT_ID = account;
  }
});

test("protected source is denied before even a permissive ledger can approve it", async () => {
  const payload = structuredClone(input);
  payload.book.works[0].id = "000017";
  const { response, calls } = await invoke(() => assert.fail("unexpected write"), { payload });
  assert.equal(response.status, 409);
  assert.ok(calls.some(({ url }) => url.endsWith("000017_0.html")));
  assert.ok(!calls.some(({ url }) => url.includes("/rpc/")));
});

test("under the draft policy the order RPC stores only upload-token hash and returns the capability in an HttpOnly cookie", async () => {
  const { response, calls } = await invoke(async () => {
    return Response.json({
      id: "d9d71ea0-115c-4b26-8c1d-86bead2aecc4",
      status: "draft",
      createdAt: "2026-10-20T00:00:00.000Z",
      created: true,
      uploadTokenAccepted: true,
    }, { status: 201 });
  });
  assert.equal(CURRENT_AOZORA_RIGHTS_POLICY.status, "draft");
  const draftCall = calls.find((call) => call.url.endsWith("/rpc/create_amuhon_order_draft_with_upload_token"));
  const rightsCall = calls.find((call) => call.url.endsWith("/rpc/check_amuhon_works_commercial_rights_v1"));
  const rpcArgs = JSON.parse(String(draftCall.init.body));
  const rightsArgs = JSON.parse(String(rightsCall.init.body));
  const result = await response.json();
  assert.equal(response.status, 201);
  assert.match(draftCall.url, /create_amuhon_order_draft_with_upload_token$/);
  assert.equal(calls[0].url, "https://www.aozora.gr.jp/index_pages/list_person_all_extended_utf8.zip");
  assert.equal(calls[1].url, "https://www.aozora.gr.jp/cards/000015/files/000015_0.html");
  assert.equal(calls[1].init.redirect, "error");
  assert.equal(rightsArgs.p_works[0].title, "カタログ上の作品");
  assert.equal(rightsArgs.p_works[0].cardUrl, "https://www.aozora.gr.jp/cards/000015/card000015.html");
  assert.equal(rightsArgs.p_works[0].sourceSha256, sourceSha256);
  assert.equal(rightsArgs.p_works[0].catalogRights.classification, "A");
  assert.equal(rightsArgs.p_works[0].catalogRights.workCopyrightFlags[0], "なし");
  assert.equal(rpcArgs.p_book_snapshot.works[0].sourceSha256, sourceSha256);
  assert.equal(rpcArgs.p_book_snapshot.works[0].title, "カタログ上の作品");
  assert.equal(rpcArgs.p_book_snapshot.productionLayoutVersion, "a6-perfect-binding-2-v2");
  assert.doesNotMatch(JSON.stringify(rpcArgs.p_book_snapshot), /偽の作品名|example\.test/);
  assert.match(rpcArgs.p_upload_token_hash, /^[a-f0-9]{64}$/);
  assert.equal("uploadToken" in result.order, false);
  const setCookie = response.headers.get("set-cookie") ?? "";
  const cookie = setCookie.split(";")[0];
  const token = cookie.split("=")[1];
  assert.match(token, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(hashOrderUploadToken(token), rpcArgs.p_upload_token_hash);
  assert.match(setCookie, /Path=\/api\/orders\/d9d71ea0-115c-4b26-8c1d-86bead2aecc4/);
  assert.match(setCookie, /HttpOnly/);
  assert.match(setCookie, /SameSite=Strict/);
  assert.equal(result.order.status, "draft");
});

test("order draft preserves the botanical cover selection and selected ink color", async () => {
  const payload = structuredClone(input);
  payload.book.coverStyle = "botanical";
  payload.book.coverColor = "green";
  const { response, calls } = await invoke(async () => Response.json({
    id: "d9d71ea0-115c-4b26-8c1d-86bead2aecc4",
    status: "draft",
    createdAt: "2026-10-20T00:00:00.000Z",
    created: true,
    uploadTokenAccepted: true,
  }), { payload });
  const draftCall = calls.find((call) => call.url.endsWith("/rpc/create_amuhon_order_draft_with_upload_token"));
  const snapshot = JSON.parse(String(draftCall.init.body)).p_book_snapshot;

  assert.equal(response.status, 201);
  assert.equal(snapshot.coverStyle, "botanical");
  assert.equal(snapshot.coverColor, "green");
});

test("order draft fixes canonical editor notes in the server snapshot", async () => {
  const payload = structuredClone(input);
  payload.book.editorNotes = {
    version: 1,
    introduction: "選んだ理由です。\r\n次の行です。",
    closing: { kind: "afterword", text: "最後のことばです。" },
  };
  const { response, calls } = await invoke(async () => Response.json({
    id: "d9d71ea0-115c-4b26-8c1d-86bead2aecc4",
    status: "draft",
    createdAt: "2026-10-20T00:00:00.000Z",
    created: true,
    uploadTokenAccepted: true,
  }), { payload });
  const draftCall = calls.find((call) => call.url.endsWith("/rpc/create_amuhon_order_draft_with_upload_token"));
  const snapshot = JSON.parse(String(draftCall.init.body)).p_book_snapshot;
  assert.equal(response.status, 201);
  assert.deepEqual(snapshot.editorNotes, {
    version: 1,
    introduction: "選んだ理由です。\n次の行です。",
    closing: { kind: "afterword", text: "最後のことばです。" },
  });
});

test("same idempotency key can receive a fresh capability on safe draft retry", async () => {
  const { response } = await invoke(async () => Response.json({
    id: "d9d71ea0-115c-4b26-8c1d-86bead2aecc4",
    status: "draft",
    createdAt: "2026-10-20T00:00:00.000Z",
    created: false,
    uploadTokenAccepted: true,
  }));
  const result = await response.json();
  assert.equal(response.status, 200);
  assert.equal(result.duplicate, true);
  assert.equal(result.order.status, "draft");
  assert.equal("uploadToken" in result.order, false);
  assert.match(response.headers.get("set-cookie") ?? "", /HttpOnly/);
});

test("service-side idempotency mismatch is rejected without leaking database details", async () => {
  const { response } = await invoke(async () => Response.json({ message: "IDEMPOTENCY_KEY_REUSE_MISMATCH" }, { status: 409 }));
  assert.equal(response.status, 409);
  assert.doesNotMatch((await response.text()), /IDEMPOTENCY_KEY_REUSE_MISMATCH/);
});

test("browser-supplied hashes and non-catalog identifiers are rejected before any upstream lookup", async () => {
  const forgedHashPayload = structuredClone(input);
  forgedHashPayload.book.works[0].sourceSha256 = sourceSha256;
  const forgedHash = await invoke(async () => {
    assert.fail("No RPC or catalog request should be made for a browser-claimed hash");
  }, { payload: forgedHashPayload });
  assert.equal(forgedHash.response.status, 400);
  assert.equal(forgedHash.calls.length, 0);

  const arbitraryIdPayload = structuredClone(input);
  arbitraryIdPayload.book.works[0].id = "work-15";
  const arbitraryId = await invoke(async () => {
    assert.fail("No RPC or catalog request should be made for a non-Aozora identifier");
  }, { payload: arbitraryIdPayload });
  assert.equal(arbitraryId.response.status, 400);
  assert.equal(arbitraryId.calls.length, 0);

  const forgedRightsPayload = structuredClone(input);
  forgedRightsPayload.book.works[0].catalogRights = { classification: "A" };
  const forgedRights = await invoke(async () => assert.fail("catalog rights must be server-derived"), { payload: forgedRightsPayload });
  assert.equal(forgedRights.response.status, 400);
  assert.equal(forgedRights.calls.length, 0);
});

test("catalog-supplied non-Aozora source URLs are rejected before fetching them", async () => {
  const untrustedCatalogUrl = structuredClone(input);
  untrustedCatalogUrl.book.works[0].id = "000016";
  let draftCalls = 0;
  const { response, calls } = await invoke(async () => {
    draftCalls += 1;
    return Response.json({});
  }, { payload: untrustedCatalogUrl });
  assert.equal(response.status, 503);
  assert.equal(draftCalls, 0);
  assert.equal(calls.some((call) => call.url.startsWith("https://example.test/")), false);
});

test("official catalog card and file URLs allow the work ID to differ from its card directory and text ZIP", async () => {
  const payload = structuredClone(input);
  payload.book.works[0].id = "799";
  const { response, calls } = await invoke(async () => Response.json({
    id: "d9d71ea0-115c-4b26-8c1d-86bead2aecc4",
    status: "draft",
    createdAt: "2026-10-20T00:00:00.000Z",
    created: true,
    uploadTokenAccepted: true,
  }), {
    payload,
    rightsApproval: { approved: true, notices: [{ workId: "799", sourceSha256, conditions: AOZORA_ATTRIBUTION_NOTICE }] },
  });
  assert.equal(response.status, 201);
  const editionCall = calls.find((call) => call.url === "https://www.aozora.gr.jp/cards/000148/files/799_14972.html");
  assert.ok(editionCall);
  assert.equal(editionCall.init.redirect, "error");
  const rightsCall = calls.find((call) => call.url.endsWith("/rpc/check_amuhon_works_commercial_rights_v1"));
  const rightsArgs = JSON.parse(String(rightsCall.init.body));
  assert.equal(rightsArgs.p_works[0].cardUrl, "https://www.aozora.gr.jp/cards/000148/card799.html");
  assert.equal(rightsArgs.p_works[0].textUrl, "https://www.aozora.gr.jp/cards/000148/files/799_ruby_14972.zip");
  assert.equal(rightsArgs.p_works[0].xhtmlUrl, "https://www.aozora.gr.jp/cards/000148/files/799_14972.html");
  assert.equal(rightsArgs.p_works[0].sourceSha256, sourceSha256);
});

test("unapproved catalog edition stops before creating an order", async () => {
  let draftCalls = 0;
  const { response } = await invoke(async () => {
    draftCalls += 1;
    return Response.json({});
  }, { rightsApproval: { approved: false, notices: [] } });
  assert.equal(response.status, 409);
  assert.equal(draftCalls, 0);
});

test("ledger notice cannot replace the server-computed edition hash", async () => {
  let draftCalls = 0;
  const { response } = await invoke(async () => {
    draftCalls += 1;
    return Response.json({});
  }, { rightsApproval: { approved: true, notices: [{ workId: "000015", sourceSha256: "b".repeat(64), conditions: "台帳記録済み条件" }] } });
  assert.equal(response.status, 503);
  assert.equal(draftCalls, 0);
});

test.after( () => {
  for (const [name, value] of Object.entries(originalEnv)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
});

test("production-mode preprint accepts a server edition only with matching test switches", async (t) => {
  const env = { NODE_ENV: "production", AMUHON_PREPRINT: "1", NEXT_PUBLIC_AMUHON_PREPRINT: "1", STRIPE_MODE: "test" };
  for (const [key, value] of Object.entries(env)) {
    const old = process.env[key];
    t.after(() => { if (old === undefined) delete process.env[key]; else process.env[key] = old; });
    process.env[key] = value;
  }
  const {editionBibliography}=await import("../lib/book.ts");
  const work={id:"000015",title:"カタログ上の作品",author:"青空 作者",
    cardUrl:"https://www.aozora.gr.jp/cards/000015/card000015.html",
    textUrl:"https://www.aozora.gr.jp/cards/000015/files/000015_0.txt",
    xhtmlUrl:"https://www.aozora.gr.jp/cards/000015/files/000015_0.html",
    contributors:[{name:"青空 作者",role:"著者"}],
    sourceMetadata:{firstPublication:"初出情報",baseText:"底本",basePublisher:"出版社",inputter:"入力者",proofreader:"校正者"}};
  const edition=w=>({...input.book,works:[{id:w.id,expectedXhtml:w.xhtmlUrl,expectedBibliography:editionBibliography(w)}]});
  const payload = { ...input, book:edition(work), customer: undefined, sourceHashes: [sourceSha256], resumeSecret: "a".repeat(64) };
  for(const patch of [{title:"旧題"},{author:"別名"},{contributors:[]},{sourceMetadata:{}}]){
    const stale=await invoke(()=>assert.fail(),{payload:{...payload,book:edition({...work,...patch})}});
    assert.equal(stale.response.status,409);
  }
  const previousOrderId=crypto.randomUUID();
  const replacement={payload:{...payload,previousOrderId,resumeSecret:undefined},path:"/api/orders/"+previousOrderId+"/replacement"};
  assert.equal((await invoke(()=>assert.fail(),replacement)).response.status,403);
  const proofs=[];
  for(let i=0;i<2;i++){
    const result=await invoke((_url,init)=>{
      const args=JSON.parse(init.body);
      assert.equal(args.p_previous_id,previousOrderId);
      assert.equal(args.p_previous_token,hashOrderUploadToken("x".repeat(43)));
      proofs.push(args.p_upload_token_hash);
      return Response.json({id:input.idempotencyKey,status:"draft",createdAt:"2026-12-21T00:00:00Z",
        created:i===0,uploadTokenAccepted:true});
    },{...replacement,cookie:"amuhon_order_upload_"+previousOrderId+"="+"x".repeat(43)});
    assert.equal(result.response.ok,true);
  }
  assert.equal(proofs.length,2);
  assert.equal(proofs[0],proofs[1]);
  const changed = await invoke(async () => assert.fail(), {payload: {...payload, sourceHashes: ["b".repeat(64)]}});
  assert.equal(changed.response.status, 409);
  const { response, calls } = await invoke(async () => Response.json({
    id: input.idempotencyKey, status: "draft", createdAt: "2026-12-21T00:00:00Z", created: true, uploadTokenAccepted: true,
  }), {payload});
  assert.equal(response.status, 201);
  const save = calls.find(c => c.url.endsWith("/rpc/prepare_amuhon_preprint"));
  assert.equal(JSON.parse(save.init.body).p_book_snapshot.works[0].sourceSha256, sourceSha256);
  const {frozenWorkTexts} = await import("../lib/preprint-source.ts");
  const {p_sources, p_book_snapshot, p_customer} = JSON.parse(save.init.body);
  assert.deepEqual(p_customer, {});
  assert.equal(frozenWorkTexts(p_book_snapshot, p_sources)[0].text, "検証用本文");
  p_sources[0].gzip = "invalid";
  assert.throws(() => frozenWorkTexts(p_book_snapshot, p_sources), /invalid_snapshot/);
  process.env.STRIPE_MODE = "live";
  assert.equal((await invoke(async () => assert.fail())).response.status, 503);
});
