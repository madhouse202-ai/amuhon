import type { AozoraRightsCatalogWork } from "./aozora-edition.ts";
import { calculateAozoraRightsWorkFactsSha256 } from "./aozora-rights-policy.ts";

export type AozoraApprovedScopeMember = { workId: string; factsSha256: string };

/** Keeps only works matching the current effective-A scope, including manual A decisions. */
export function filterAozoraWorksByApprovedScope(
  catalog: AozoraRightsCatalogWork[],
  scope: AozoraApprovedScopeMember[],
): AozoraRightsCatalogWork[] {
  const approved = new Map(scope.map((item) => [item.workId, item.factsSha256]));
  return catalog.filter((work) => approved.get(work.id) === calculateAozoraRightsWorkFactsSha256(work));
}
