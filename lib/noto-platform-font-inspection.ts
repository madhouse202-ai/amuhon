export const MAX_NOTO_CDP_IN_FLIGHT = 4;

export type NotoPlatformFont = {
  familyName?: string;
  postScriptName?: string;
  glyphCount?: number;
  isCustomFont?: boolean;
};

export type NotoInspectionTarget = {
  nodeId: number;
  sheetIndex: number;
};

/** Inspect each node once, with a small bounded batch while one sheet is painted. */
export async function inspectNotoTargetsBySheet<TTarget extends NotoInspectionTarget>(
  targets: readonly TTarget[],
  prepareSheet: (sheetIndex: number) => Promise<void>,
  inspect: (target: TTarget) => Promise<readonly NotoPlatformFont[]>,
  consume: (target: TTarget, fonts: readonly NotoPlatformFont[]) => void,
): Promise<number> {
  const seenNodeIds = new Set<number>();
  const targetsBySheet = new Map<number, TTarget[]>();
  for (const target of targets) {
    if (!Number.isSafeInteger(target.nodeId) || target.nodeId <= 0 ||
        !Number.isSafeInteger(target.sheetIndex) || target.sheetIndex < 0 || seenNodeIds.has(target.nodeId)) {
      throw new Error("noto_inspection_target_invalid");
    }
    seenNodeIds.add(target.nodeId);
    const sheetTargets = targetsBySheet.get(target.sheetIndex) ?? [];
    sheetTargets.push(target);
    targetsBySheet.set(target.sheetIndex, sheetTargets);
  }

  let completedCount = 0;
  for (const [sheetIndex, sheetTargets] of targetsBySheet) {
    await prepareSheet(sheetIndex);
    for (let offset = 0; offset < sheetTargets.length; offset += MAX_NOTO_CDP_IN_FLIGHT) {
      const batch = sheetTargets.slice(offset, offset + MAX_NOTO_CDP_IN_FLIGHT);
      const results = await Promise.allSettled(batch.map((target) => inspect(target)));
      const failedResult = results.find((result) => result.status === "rejected");
      if (failedResult?.status === "rejected") {
        const error = new Error("noto_cdp_inspection_failed");
        error.name = failedResult.reason instanceof Error && /^[A-Za-z0-9_]{1,40}$/.test(failedResult.reason.name)
          ? failedResult.reason.name
          : "UnknownError";
        throw error;
      }

      for (let index = 0; index < results.length; index += 1) {
        const result = results[index];
        if (result.status !== "fulfilled") throw new Error("noto_cdp_inspection_incomplete");
        consume(batch[index], result.value);
        completedCount += 1;
      }
    }
  }

  if (completedCount !== targets.length || seenNodeIds.size !== targets.length) {
    throw new Error("noto_cdp_inspection_incomplete");
  }
  return completedCount;
}

