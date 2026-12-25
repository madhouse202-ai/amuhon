import type { AozoraRightsCatalogWork } from "./aozora-edition.ts";
import { classifyAozoraCommercialRights, isAozoraSaleCandidate } from "./aozora-commercial-rights.ts";
import { calculateAozoraRightsWorkFactsSha256 } from "./aozora-rights-policy.ts";

export type AozoraApprovedScopeMember = { workId: string; factsSha256: string };

/** Manual decisions may restrict, but never extend, the official catalog scope. */
export function filterAozoraWorksByApprovedScope(
  catalog: AozoraRightsCatalogWork[],
  scope: AozoraApprovedScopeMember[],
): AozoraRightsCatalogWork[] {
  const approved = new Map(scope.map((item) => [item.workId, item.factsSha256]));
  return catalog.filter((work) => approved.has(work.id) &&
    isAozoraSaleCandidate(classifyAozoraCommercialRights(work).classification, work) &&
    approved.get(work.id) === calculateAozoraRightsWorkFactsSha256(work));
}
