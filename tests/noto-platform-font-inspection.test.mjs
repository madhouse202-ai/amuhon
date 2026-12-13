import assert from "node:assert/strict";
import test from "node:test";

import {
  inspectNotoTargetsBySheet,
  MAX_NOTO_CDP_IN_FLIGHT,
} from "../lib/noto-platform-font-inspection.ts";
import { raceRendererOperationWithDeadline } from "../lib/renderer-deadline.ts";
import {
  LOCAL_FINAL_PDF_DIAGNOSTIC_CODES,
  classifyNotoFontUsageFailure,
} from "../lib/local-final-pdf.ts";
import { isNotoSerifJpRenderedFont } from "../lib/noto-serif-jp-preview.ts";

const notoReport = [{
  familyName: "Noto Serif CJK JP",
  postScriptName: "NotoSerifCJKjp-Regular",
  glyphCount: 3,
  isCustomFont: true,
}];

function makeTargets(count, sheetIndex = 0) {
  return Array.from({ length: count }, (_, index) => ({ nodeId: index + 1, sheetIndex }));
}

test("bounded same-sheet inspection preserves sequential order and font decisions", async () => {
  const targets = [...makeTargets(33, 0), ...makeTargets(4, 1).map((target) => ({
    ...target,
    nodeId: target.nodeId + 33,
  }))];
  const sequential = [];
  for (const target of targets) sequential.push([target.nodeId, notoReport.some(isNotoSerifJpRenderedFont)]);

  let active = 0;
  let maximumActive = 0;
  const preparedSheets = [];
  const inspected = [];
  const consumed = [];
  const completedCount = await inspectNotoTargetsBySheet(
    targets,
    async (sheetIndex) => { preparedSheets.push(sheetIndex); },
    async (target) => {
      active += 1;
      maximumActive = Math.max(maximumActive, active);
      inspected.push(target.nodeId);
      await new Promise((resolve) => setTimeout(resolve, target.nodeId % 2 ? 3 : 1));
      active -= 1;
      return notoReport;
    },
    (target, fonts) => consumed.push([target.nodeId, fonts.some(isNotoSerifJpRenderedFont)]),
  );

  assert.equal(MAX_NOTO_CDP_IN_FLIGHT, 16);
  assert.equal(maximumActive, 16);
  assert.deepEqual(preparedSheets, [0, 1]);
  assert.equal(completedCount, targets.length);
  assert.deepEqual(inspected, targets.map((target) => target.nodeId));
  assert.deepEqual(consumed, sequential);
});

test("empty reports, fallbacks, invalid reports, and target gaps remain fatal", async () => {
  const emptyCounts = {
    glyphTextColumnCount: 1,
    inspectedNodeCount: 1,
    emptyFontReportCount: 1,
    fallbackFontNodeCount: 0,
  };
  const fallbackCounts = { ...emptyCounts, emptyFontReportCount: 0, fallbackFontNodeCount: 1 };
  assert.equal(classifyNotoFontUsageFailure(true, emptyCounts), LOCAL_FINAL_PDF_DIAGNOSTIC_CODES.notoCdpFontsEmptyFailure);
  assert.equal(classifyNotoFontUsageFailure(true, fallbackCounts), LOCAL_FINAL_PDF_DIAGNOSTIC_CODES.notoFallbackFontFailure);

  await assert.rejects(inspectNotoTargetsBySheet(
    makeTargets(1), async () => undefined, async () => { throw new Error("secret text must not escape"); }, () => undefined,
  ), (error) => error.name === "Error" && error.message === "noto_cdp_inspection_failed");
  await assert.rejects(inspectNotoTargetsBySheet(
    [{ nodeId: 1, sheetIndex: 0 }, { nodeId: 1, sheetIndex: 0 }],
    async () => undefined,
    async () => notoReport,
    () => undefined,
  ), /noto_inspection_target_invalid/);
  await assert.rejects(inspectNotoTargetsBySheet(
    [{ nodeId: 1, sheetIndex: 0 }],
    async () => undefined,
    async () => { throw new Error("noto_cdp_font_report_invalid"); },
    () => undefined,
  ), /noto_cdp_inspection_failed/);
});

test("failed CDP batch settles all in-flight requests before failing", async () => {
  let active = 0;
  const targets = makeTargets(5);
  await assert.rejects(inspectNotoTargetsBySheet(
    targets,
    async () => undefined,
    async (target) => {
      active += 1;
      await new Promise((resolve) => setTimeout(resolve, target.nodeId === 1 ? 2 : 12));
      active -= 1;
      if (target.nodeId === 1) throw new Error("cdp transport failure");
      return notoReport;
    },
    () => undefined,
  ), /noto_cdp_inspection_failed/);
  assert.equal(active, 0);
});

test("renderer deadline closes the browser and waits for inspection cleanup", async () => {
  let settled = false;
  let browserClosed = false;
  const inspection = new Promise((_, reject) => {
    const poll = setInterval(() => {
      if (!browserClosed) return;
      clearInterval(poll);
      settled = true;
      reject(new Error("cdp_session_closed"));
    }, 1);
  });
  const deadline = new Promise((_, reject) => setTimeout(() => {
    const timeout = new Error("renderer_deadline_exceeded");
    timeout.name = "TimeoutError";
    reject(timeout);
  }, 5));

  await assert.rejects(raceRendererOperationWithDeadline(
    inspection,
    deadline,
    (error) => error instanceof Error && error.name === "TimeoutError",
    async () => { browserClosed = true; },
  ), (error) => error.name === "TimeoutError");
  assert.equal(browserClosed, true);
  assert.equal(settled, true);
});

test("renderer keeps the 600-second bounded deadline and maps it to a retryable job error", async () => {
  const { readFile } = await import("node:fs/promises");
  const [renderer, worker, workerRenderer] = await Promise.all([
    readFile(new URL("../lib/local-final-pdf.ts", import.meta.url), "utf8"),
    readFile(new URL("../scripts/render-order-assets-worker.mjs", import.meta.url), "utf8"),
    readFile(new URL("../lib/pdf-renderer-worker.ts", import.meta.url), "utf8"),
  ]);
  assert.match(renderer, /const timeoutMs = options\.timeoutMs \?\? 600_000/);
  assert.match(renderer, /timeoutMs > 600_000/);
  assert.match(renderer, /PDF_RENDER_DEADLINE_FAILURE/);
  assert.match(renderer, /inspectNotoTargetsBySheet\(/);
  assert.match(renderer, /candidateInspectionTargetCount/);
  assert.match(renderer, /counts\.inspectedNodeCount !== inspectionTargets\.size/);
  assert.match(workerRenderer, /timeoutMs: 600_000/);
  assert.match(worker, /diagnosticCode === "PDF_RENDER_DEADLINE_FAILURE"\) transientCode = "processing_timeout"/);
  assert.doesNotMatch(renderer, /console\.(?:log|info|warn|error)\([^\n]*(?:error\.message|error\.stack|textContent|request\.url)/);
});
