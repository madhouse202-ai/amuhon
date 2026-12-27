import test from "node:test";
import assert from "node:assert/strict";
import JSZip from "jszip";
import { GET } from "../app/api/aozora/route.ts";
import { AOZORA_ATTRIBUTION_NOTICE } from "../lib/aozora-commercial-rights.ts";

test("saved work URL requires fresh edition approval for body, ruby and estimates", async (t) => {
  const headers = ["作品ID", "作品名", "姓", "名", "役割フラグ", "姓読み", "名読み", "作品名読み", "ソート用読み",
    "図書カードURL", "テキストファイルURL", "XHTMLファイルURL", "初出", "底本名1", "底本出版社名1", "入力者", "校正者",
    "作品著作権フラグ", "人物ID", "人物著作権フラグ"];
  const values = ["799", "夢十夜", "夏目", "漱石", "著者", "なつめ", "そうせき", "ゆめじゅうや", "ゆめじゅうや",
    "https://www.aozora.gr.jp/cards/000148/card799.html", "https://www.aozora.gr.jp/cards/000148/files/799_ruby_14972.zip",
    "https://www.aozora.gr.jp/cards/000148/files/799.html", "初出", "底本", "出版社", "入力者", "校正者", "なし", "000148", "なし"];
  const csvCell = (value) => `"${String(value).replaceAll('"', '""')}"`;
  const archive = new JSZip();
  const protectedRow = values.map(v => v.replaceAll("799","800"));
  protectedRow[17] = "あり";
  archive.file("catalog.csv", [headers.map(csvCell).join(","), values.map(csvCell).join(","), protectedRow.map(csvCell).join(",")].join("\n"));
  const zipBytes = await archive.generateAsync({ type: "uint8array" });
  const xhtmlBytes = new TextEncoder().encode('<html><body><div class="main_text">本文</div></body></html>');

  process.env.SUPABASE_URL = "https://db.invalid";
  process.env.SUPABASE_SECRET_KEY = "sb_secret_fixture";
  let state = "blocked";
  let calls = 0;
  t.mock.method(globalThis,"fetch",async (url,init) => {
    if (String(url).endsWith(".zip")) return new Response(zipBytes);
    if (String(url).endsWith(".html")) return new Response(xhtmlBytes,{headers:{"content-type":"text/html; charset=utf-8"}});
    assert.equal(String(url),"https://db.invalid/rest/v1/rpc/check_amuhon_works_commercial_rights_v1");
    calls++;
    const [work] = JSON.parse(init.body).p_works;
    assert.equal(work.id,"799");
    assert.deepEqual(work.contributors,[{name:"夏目 漱石",role:"著者"}]);
    if(state==="down") throw Error("offline");
    if(state==="blocked") return Response.json({approved:false,notices:[]});
    return Response.json({approved:true,notices:[{workId:work.id,conditions:AOZORA_ATTRIBUTION_NOTICE,
      sourceSha256:state==="wrong"?"a".repeat(64):work.sourceSha256}]});
  });
  const token = "fixture".repeat(6);
  process.env.AMUHON_PDF_WORKER_SECRET = token;
  async function read(status, suffix="", source=values[11], renderer=false) {
    const res = await GET(new Request("http://localhost/api/aozora?url="+encodeURIComponent(source)+suffix,
      {headers:renderer?{"x-amuhon-pdf-worker-secret":token}:{}}));
    const body = await res.json();
    assert.equal(res.status,status);
    assert.match(res.headers.get("cache-control")??"",/no-store/);
    assert.equal("catalogRights" in body, renderer && status===200);
    if(status===200) assert.equal(body.text,"本文");
    else for(const key of ["text","content","pageCount","sourceSha256"]) assert.ok(!(key in body));
  }
  await read(403);
  state="allow";
  await read(200);
  await read(200,"",values[11],true);
  await read(403,"",protectedRow[11]);
  state="blocked";
  await read(403,"",values[11],true);
  await read(403,"&ruby=1");
  await read(403,"&estimate=1");
  state="down";
  await read(503);
  state="wrong";
  await read(503);
  assert.equal(calls,8);
});
