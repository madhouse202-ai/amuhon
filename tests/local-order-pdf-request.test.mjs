import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

import { isAllowedFinalPdfFontRequest, resolveFinalPdfRendererConfig } from "../lib/final-pdf-renderer-config.ts";
import { getLocalDevelopmentOrigin, inspectLocalDevelopmentOrigin } from "../lib/local-dev-render-origin.ts";
import { parseLocalOrderPdfRequest } from "../lib/local-order-pdf-request.ts";

const validInput = {
  book: {
    title: "試作の本",
    editor: "試作",
    coverStyle: "classic",
    coverColor: "red",
    works: [{
      id: "000015",
      title: "アグニの神",
      author: "芥川 竜之介",
      cardUrl: "https://www.aozora.gr.jp/cards/000879/card15.html",
      textUrl: "https://www.aozora.gr.jp/cards/000879/files/15_14583.txt",
      xhtmlUrl: "https://www.aozora.gr.jp/cards/000879/files/15_14583.html",
    }],
  },
  bodyPdfPageCount: 80,
};

test("accepts a bounded Aozora snapshot and preserves work order", () => {
  const parsed = parseLocalOrderPdfRequest(validInput);
  assert.equal(parsed?.bodyPdfPageCount, 80);
  assert.equal(parsed?.book.productionLayoutVersion, "a6-perfect-binding-2-v2");
  assert.deepEqual(parsed?.book.works.map((work) => work.id), ["000015"]);
});

test("renderer preserves an official 文字遣い種別 and rejects unknown labels", () => {
  const parsed = parseLocalOrderPdfRequest({
    ...validInput,
    book: { ...validInput.book, works: [{ ...validInput.book.works[0], textStyle: "新字旧仮名" }] },
  });
  assert.equal(parsed?.book.works[0]?.textStyle, "新字旧仮名");
  assert.equal(parseLocalOrderPdfRequest({
    ...validInput,
    book: { ...validInput.book, works: [{ ...validInput.book.works[0], textStyle: "旧字現代仮名" }] },
  }), null);
});

test("renderer request preserves the botanical design and selected color", () => {
  const parsed = parseLocalOrderPdfRequest({
    ...validInput,
    book: { ...validInput.book, coverStyle: "botanical", coverColor: "blue" },
  });
  assert.equal(parsed?.book.coverStyle, "botanical");
  assert.equal(parsed?.book.coverColor, "blue");
});

test("renderer request preserves canonical editor notes and rejects invalid or unknown note data", () => {
  const parsed = parseLocalOrderPdfRequest({
    ...validInput,
    book: { ...validInput.book, editorNotes: { version: 1, introduction: "前文\r\n2行目", closing: { kind: "afterword", text: "後文" } } },
  });
  assert.deepEqual(parsed?.book.editorNotes, {
    version: 1, introduction: "前文\n2行目", closing: { kind: "afterword", text: "後文" },
  });
  assert.equal(parseLocalOrderPdfRequest({
    ...validInput,
    book: { ...validInput.book, editorNotes: { version: 2, introduction: "unknown" } },
  }), null);
  assert.equal(parseLocalOrderPdfRequest({
    ...validInput,
    book: { ...validInput.book, editorNotes: { version: 1, introduction: "ok", extra: "rejected" } },
  }), null);
});

test("renderer request validates explicit current and legacy layout versions independently", () => {
  const current = parseLocalOrderPdfRequest({
    ...validInput,
    bodyPdfPageCount: 302,
    book: { ...validInput.book, productionLayoutVersion: "a6-perfect-binding-2-v2" },
  });
  assert.equal(current?.bodyPdfPageCount, 302);
  const legacy = parseLocalOrderPdfRequest({
    ...validInput,
    bodyPdfPageCount: 88,
    book: { ...validInput.book, productionLayoutVersion: "a6-perfect-binding-8-v1" },
  });
  assert.equal(legacy?.bodyPdfPageCount, 88);
  assert.equal(parseLocalOrderPdfRequest({
    ...validInput,
    bodyPdfPageCount: 302,
    book: { ...validInput.book, productionLayoutVersion: "a6-perfect-binding-8-v1" },
  }), null);
  assert.equal(parseLocalOrderPdfRequest({
    ...validInput,
    book: { ...validInput.book, productionLayoutVersion: "unrecognized-layout" },
  }), null);
});

test("rejects arbitrary hosts, protocols, ports, and paths", () => {
  for (const xhtmlUrl of [
    "http://www.aozora.gr.jp/cards/000879/files/15.html",
    "https://example.com/cards/15.html",
    "https://localhost:3000/cards/15.html",
    "https://www.aozora.gr.jp:8443/cards/000879/files/15.html",
    "file:///C:/private/book.html",
  ]) {
    const input = structuredClone(validInput);
    input.book.works[0].xhtmlUrl = xhtmlUrl;
    assert.equal(parseLocalOrderPdfRequest(input), null, xhtmlUrl);
  }
});

test("rejects non-submission page counts and duplicate work IDs", () => {
  for (const bodyPdfPageCount of [0, 23, 81, 501, 502, 504, "80"]) {
    assert.equal(parseLocalOrderPdfRequest({ ...validInput, bodyPdfPageCount }), null);
  }
  const duplicate = structuredClone(validInput);
  duplicate.book.works.push({ ...duplicate.book.works[0], title: "別の作品" });
  assert.equal(parseLocalOrderPdfRequest(duplicate), null);
});

test("does not carry caller-supplied HTML or render URL into the accepted snapshot", () => {
  const parsed = parseLocalOrderPdfRequest({
    ...validInput,
    html: "<script>bad()</script>",
    url: "file:///C:/secret.html",
    book: { ...validInput.book, html: "<img src=x onerror=bad()>" },
  });
  assert.ok(parsed);
  assert.equal("html" in parsed.book, false);
  assert.equal("url" in parsed, false);
});

test("accepts only bounded renderer text snapshots that match the selected works in order", () => {
  const snapshot = {
    ...validInput,
    preloadedWorks: [{ id: "000015", title: "アグニの神", author: "芥川 竜之介", text: "本文の検証用テキスト。" }],
  };
  const parsed = parseLocalOrderPdfRequest(snapshot);
  assert.equal(parsed?.preloadedWorks?.[0]?.text, "本文の検証用テキスト。");

  const mismatched = structuredClone(snapshot);
  mismatched.preloadedWorks[0].id = "999999";
  assert.equal(parseLocalOrderPdfRequest(mismatched), null);

  const empty = structuredClone(snapshot);
  empty.preloadedWorks[0].text = "  ";
  assert.equal(parseLocalOrderPdfRequest(empty), null);
});

test("renderer config keeps local defaults and fails closed outside development", () => {
  const local = resolveFinalPdfRendererConfig({ NODE_ENV: "development" }, "win32");
  assert.equal(local.renderUrl, "http://localhost:3000/final");
  assert.equal(local.renderOrigin, "http://localhost:3000");
  assert.equal(local.executableCandidates.length, 3);

  assert.throws(
    () => resolveFinalPdfRendererConfig({ NODE_ENV: "production" }, "linux"),
    /Chromium実行パスが設定されていません/,
  );
  assert.throws(
    () => resolveFinalPdfRendererConfig({
      NODE_ENV: "production",
      ORDER_PDF_CHROMIUM_EXECUTABLE_PATH: "/usr/bin/chromium",
    }, "linux"),
    /内部URLが設定されていません/,
  );
});

test("renderer follows the validated development port and still rejects non-loopback targets", () => {
  const dynamic = resolveFinalPdfRendererConfig(
    { NODE_ENV: "development" },
    "win32",
    "http://localhost:3101/final",
  );
  assert.equal(dynamic.renderUrl, "http://localhost:3101/final");
  assert.equal(dynamic.renderOrigin, "http://localhost:3101");
  const ipv4Port3001 = resolveFinalPdfRendererConfig(
    { NODE_ENV: "development" },
    "win32",
    "http://127.0.0.1:3001/final",
  );
  assert.equal(ipv4Port3001.renderUrl, "http://127.0.0.1:3001/final");
  assert.equal(ipv4Port3001.renderOrigin, "http://127.0.0.1:3001");
  for (const value of [
    "https://localhost:3101/final",
    "http://192.168.1.5:3101/final",
    "http://localhost.evil.example:3101/final",
    "http://localhost:3101/other",
  ]) {
    assert.throws(() => resolveFinalPdfRendererConfig({ NODE_ENV: "development" }, "win32", value));
  }
  assert.throws(() => resolveFinalPdfRendererConfig(
    { NODE_ENV: "production", ORDER_PDF_CHROMIUM_EXECUTABLE_PATH: "/usr/bin/chromium" },
    "linux",
    "http://localhost:3101/final",
  ));
});

test("isolated renderer allows only an empty same-origin development font request", () => {
  const origin = "http://127.0.0.1:3001";
  const allowed = new URL(`${origin}/api/dev/final-typography-font`);
  assert.equal(isAllowedFinalPdfFontRequest(allowed, "POST", origin, 0), true);

  for (const [url, method, requestOrigin, bodyByteLength] of [
    [`${origin}/api/dev/final-typography-font?path=x`, "POST", origin, 0],
    [`${origin}/api/dev/final-typography-font`, "GET", origin, 0],
    [`${origin}/api/dev/final-typography-font`, "POST", origin, 1],
    [`${origin}/api/aozora`, "POST", origin, 0],
    ["http://localhost:3001/api/dev/final-typography-font", "POST", origin, 0],
    ["https://example.com/api/dev/final-typography-font", "POST", origin, 0],
  ]) {
    assert.equal(isAllowedFinalPdfFontRequest(new URL(url), method, requestOrigin, bodyByteLength), false, url);
  }
});

test("local development render origin requires same-origin HTTP loopback and an explicit port", () => {
  const localRequest = new Request("http://localhost:3101/api/dev/order-pdf", {
    method: "POST",
    headers: { origin: "http://localhost:3101", host: "localhost:3101" },
  });
  assert.equal(getLocalDevelopmentOrigin(localRequest, "/api/dev/order-pdf"), "http://localhost:3101");

  const ipv4Request = new Request("http://127.0.0.1:3002/api/dev/order-pdf", {
    method: "POST",
    headers: { origin: "http://127.0.0.1:3002", host: "127.0.0.1:3002" },
  });
  assert.equal(getLocalDevelopmentOrigin(ipv4Request, "/api/dev/order-pdf"), "http://127.0.0.1:3002");

  const nextNormalizedRequest = new Request("http://localhost:3001/api/dev/order-pdf", {
    method: "POST",
    headers: { origin: "http://127.0.0.1:3001", host: "127.0.0.1:3001" },
  });
  assert.equal(getLocalDevelopmentOrigin(nextNormalizedRequest, "/api/dev/order-pdf"), "http://127.0.0.1:3001");

  for (const [url, origin, host, path] of [
    ["http://localhost:3101/api/dev/order-pdf", "http://localhost:3000", "localhost:3101", "/api/dev/order-pdf"],
    ["http://192.168.1.4:3101/api/dev/order-pdf", "http://192.168.1.4:3101", "192.168.1.4:3101", "/api/dev/order-pdf"],
    ["http://localhost/api/dev/order-pdf", "http://localhost", "localhost", "/api/dev/order-pdf"],
    ["http://localhost:3101/api/dev/order-pdf", "http://localhost:3101", "attacker.example:3101", "/api/dev/order-pdf"],
    ["http://localhost:3101/other", "http://localhost:3101", "localhost:3101", "/api/dev/order-pdf"],
  ]) {
    const request = new Request(url, { method: "POST", headers: { origin, host } });
    assert.equal(getLocalDevelopmentOrigin(request, path), null);
  }
  const mismatch = new Request("http://localhost:3101/api/dev/order-pdf", {
    method: "POST",
    headers: { origin: "http://localhost:3000", host: "localhost:3101" },
  });
  assert.equal(inspectLocalDevelopmentOrigin(mismatch, "/api/dev/order-pdf").failureCode, "LOCAL_ORIGIN_MISMATCH");

  const nonLoopbackHost = new Request("http://localhost:3101/api/dev/order-pdf", {
    method: "POST",
    headers: { origin: "http://127.0.0.1:3101", host: "attacker.example:3101" },
  });
  assert.equal(inspectLocalDevelopmentOrigin(nonLoopbackHost, "/api/dev/order-pdf").failureCode, "LOCAL_HOST_HEADER_MISMATCH");

  const wrongOriginPort = new Request("http://localhost:3101/api/dev/order-pdf", {
    method: "POST",
    headers: { origin: "http://127.0.0.1:3000", host: "127.0.0.1:3101" },
  });
  assert.equal(inspectLocalDevelopmentOrigin(wrongOriginPort, "/api/dev/order-pdf").failureCode, "LOCAL_ORIGIN_MISMATCH");
});

test("production renderer requires an absolute Chromium path and loopback /final URL", () => {
  const accepted = resolveFinalPdfRendererConfig({
    NODE_ENV: "production",
    ORDER_PDF_CHROMIUM_EXECUTABLE_PATH: "C:\\renderer\\chromium.exe",
    ORDER_PDF_RENDER_URL: "http://127.0.0.1:3100/final",
  }, "win32");
  assert.equal(accepted.renderUrl, "http://127.0.0.1:3100/final");
  assert.deepEqual(accepted.executableCandidates, ["C:\\renderer\\chromium.exe"]);

  for (const renderUrl of [
    "https://example.com/final",
    "http://192.168.1.2:3100/final",
    "http://localhost/final",
    "http://localhost:3100/other",
    "http://user:pass@localhost:3100/final",
    "http://localhost:3100/final?url=https://example.com",
  ]) {
    assert.throws(() => resolveFinalPdfRendererConfig({
      NODE_ENV: "production",
      ORDER_PDF_CHROMIUM_EXECUTABLE_PATH: "/usr/bin/chromium",
      ORDER_PDF_RENDER_URL: renderUrl,
    }, "linux"), /loopbackの\/final/);
  }

  assert.throws(() => resolveFinalPdfRendererConfig({
    NODE_ENV: "production",
    ORDER_PDF_CHROMIUM_EXECUTABLE_PATH: "relative/chromium",
    ORDER_PDF_RENDER_URL: "http://127.0.0.1:3100/final",
  }, "linux"), /絶対パス/);
});

test("renderer stays development-only at its API and seeds only the isolated render origin", async () => {
  const [route, renderer, rendererConfig, orderPage] = await Promise.all([
    readFile(new URL("../app/api/dev/order-pdf/route.ts", import.meta.url), "utf8"),
    readFile(new URL("../lib/local-final-pdf.ts", import.meta.url), "utf8"),
    readFile(new URL("../lib/final-pdf-renderer-config.ts", import.meta.url), "utf8"),
    readFile(new URL("../app/order/page.tsx", import.meta.url), "utf8"),
  ]);

  assert.match(route, /process\.env\.NODE_ENV !== "development"/);
  assert.match(route, /inspectLocalDevelopmentOrigin\(request, "\/api\/dev\/order-pdf"\)/);
  assert.match(route, /developmentRenderUrl: `\$\{localOrigin\}\/final`/);
  assert.match(route, /onDiagnosticCode: \(code\) =>/);
  assert.match(route, /BODY_SNAPSHOT_HANDOFF_SUCCESS/);
  assert.match(route, /blockExternalRequests: true/);
  assert.match(route, /MAX_REQUEST_BYTES = 8_500_000/);
  assert.match(route, /console\.info\(`\[order-pdf\] \$\{code\}`\)/);
  assert.doesNotMatch(route, /requestUrl\.origin !== "http:\/\/localhost:3000"/);
  assert.match(route, /parseLocalOrderPdfRequest\(raw\)/);
  assert.match(route, /MAX_REQUEST_BYTES = 8_500_000/);
  assert.match(renderer, /resolveFinalPdfRendererConfig\(\)/);
  assert.match(renderer, /location\.origin === renderOrigin/);
  assert.match(renderer, /isAllowedFinalPdfFontRequest\(/);
  assert.match(renderer, /else\s*\{\s*\/\/ The existing local endpoint verifies the pinned font bytes and same-origin request\.\s*await route\.continue\(\);/);
  assert.match(renderer, /text\.includes\(NOTO_SERIF_JP_UNAVAILABLE_MESSAGE\)/);
  assert.match(renderer, /page\.goto\(rendererConfig\.renderUrl/);
  assert.match(rendererConfig, /ORDER_PDF_CHROMIUM_EXECUTABLE_PATH/);
  assert.match(rendererConfig, /ORDER_PDF_RENDER_URL/);
  assert.match(rendererConfig, /developmentRenderUrlOverride/);
  assert.match(rendererConfig, /url\.pathname !== "\/final"/);
  assert.doesNotMatch(renderer, /http:\/\/localhost:3000\/final/);
  assert.match(renderer, /preferCSSPageSize: true/);
  assert.match(renderer, /printBackground: true/);
  assert.match(orderPage, /AUTO_FILE_GENERATION_ENABLED = process\.env\.NODE_ENV === "development"/);
  assert.match(orderPage, /type="file"/);
});
