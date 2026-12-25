import { createHash } from "node:crypto";
import { type AozoraRightsCatalogWork } from "./aozora-edition.ts";
import { type AozoraCommercialRightsClass, type AozoraCommercialRightsSnapshot } from "./aozora-commercial-rights-schema.ts";
import { calculateAozoraRightsWorkFactsSha256, getCurrentAozoraRightsPolicyBinding } from "./aozora-rights-policy.ts";
import { getAozoraClassificationRuntime } from "./aozora-classification-runtime.ts";
import cohortCriteriaDefinition from "../data/aozora-author-cohort-criteria-v1.json" with { type: "json" };

export { parseAozoraCommercialRightsSnapshot } from "./aozora-commercial-rights-schema.ts";
export type { AozoraCommercialRightsClass, AozoraCommercialRightsSnapshot } from "./aozora-commercial-rights-schema.ts";
export { AOZORA_COMMERCIAL_RIGHTS_CLASSIFIER_VERSION } from "./aozora-classification-runtime.ts";

export function classifyAozoraCommercialRights(work: AozoraRightsCatalogWork): {
  classification: AozoraCommercialRightsClass;
  reasons: string[];
} {
  const allFlags = [...work.workCopyrightFlags, ...work.catalogPersonCopyrightFlags,
    ...work.contributors.flatMap((person) => person.copyrightFlags)];
  const hasAuthorRole = work.contributors.some((person) => ["著者", "作者", "原著者"].includes(person.role));
  const identityIncomplete = !work.id || !/^\d{1,12}$/.test(work.id) || !work.title || work.catalogRowCount < 1 ||
    work.catalogIssues.length > 0 || work.incompleteContributorRows > 0 ||
    work.contributors.length === 0 || !hasAuthorRole || work.contributors.some((person) =>
      !person.name.trim() || !person.role.trim() || person.personIds.length === 0);
  const hasUnknownOrContradictoryFlag = allFlags.some((flag) => flag !== "あり" && flag !== "なし") ||
    work.workCopyrightFlags.length !== 1 || work.catalogPersonCopyrightFlags.length === 0 ||
    work.contributors.some((person) => person.copyrightFlags.length !== 1) ||
    work.missingWorkCopyrightFlagRows > 0 || work.missingPersonCopyrightFlagRows > 0 ||
    work.contributors.some((person) => person.missingCopyrightFlagRows > 0) || identityIncomplete;
  if (hasUnknownOrContradictoryFlag) {
    const reasons: string[] = [];
    if (work.workCopyrightFlags.length !== 1 || work.workCopyrightFlags[0] !== "なし" || work.missingWorkCopyrightFlagRows !== 0) {
      reasons.push("work_copyright_flag_unknown_missing_or_conflicting");
    }
    if (work.catalogPersonCopyrightFlags.length === 0 ||
        work.missingPersonCopyrightFlagRows !== 0 || work.contributors.some((person) =>
          person.copyrightFlags.length !== 1 || person.copyrightFlags[0] !== "なし" || person.missingCopyrightFlagRows !== 0)) {
      reasons.push("person_copyright_flag_unknown_missing_or_conflicting");
    }
    if (identityIncomplete) reasons.push("catalog_identity_or_rights_holder_information_incomplete");
    return { classification: "B", reasons: [...new Set(reasons)] };
  }

  if (allFlags.includes("あり")) {
    return {
      classification: "C",
      reasons: [
        ...(work.workCopyrightFlags.includes("あり") ? ["work_copyright_flag_present"] : []),
        ...(work.catalogPersonCopyrightFlags.includes("あり") || work.contributors.some((person) => person.copyrightFlags.includes("あり"))
          ? ["person_copyright_flag_present"] : []),
      ],
    };
  }

  const reasons: string[] = [];
  if (work.workCopyrightFlags.length !== 1 || work.workCopyrightFlags[0] !== "なし" || work.missingWorkCopyrightFlagRows !== 0) {
    reasons.push("work_copyright_flag_unknown_missing_or_conflicting");
  }
  if (work.catalogPersonCopyrightFlags.length !== 1 || work.catalogPersonCopyrightFlags[0] !== "なし" ||
      work.missingPersonCopyrightFlagRows !== 0 || work.contributors.some((person) =>
        person.copyrightFlags.length !== 1 || person.copyrightFlags[0] !== "なし" || person.missingCopyrightFlagRows !== 0)) {
    reasons.push("person_copyright_flag_unknown_missing_or_conflicting");
  }
  if (!work.id || !/^\d{1,12}$/.test(work.id) || !work.title || work.catalogRowCount < 1 ||
      work.catalogIssues.length > 0 || work.incompleteContributorRows > 0 ||
      work.contributors.length === 0 || work.contributors.some((person) =>
        !person.name.trim() || !person.role.trim() || person.personIds.length === 0)) {
    reasons.push("catalog_identity_or_rights_holder_information_incomplete");
  }
  return reasons.length === 0
    ? { classification: "A", reasons: ["all_official_work_and_person_flags_none"] }
    : { classification: "B", reasons: [...new Set(reasons)] };
}

export function createAozoraCommercialRightsSnapshot(
  work: AozoraRightsCatalogWork,
  catalog: { fetchedAt: string; sha256: string },
): AozoraCommercialRightsSnapshot {
  const result = classifyAozoraCommercialRights(work);
  return {
    schema: "amuhon-aozora-commercial-rights/v1",
    classification: result.classification,
    basis: "official_aozora_copyright_flags",
    reasons: result.reasons,
    catalogFetchedAt: catalog.fetchedAt,
    catalogSha256: catalog.sha256,
    policy: getCurrentAozoraRightsPolicyBinding(),
    workFactsSha256: calculateAozoraRightsWorkFactsSha256(work),
    classificationRuntime: getAozoraClassificationRuntime(),
    cohortCriteria: {
      version: cohortCriteriaDefinition.version,
      sha256: createAozoraAuthorCohortCriteriaHash(cohortCriteriaDefinition),
    },
    workCopyrightFlags: [...work.workCopyrightFlags],
    missingWorkCopyrightFlagRows: work.missingWorkCopyrightFlagRows,
    catalogPersonCopyrightFlags: [...work.catalogPersonCopyrightFlags],
    missingPersonCopyrightFlagRows: work.missingPersonCopyrightFlagRows,
    incompleteContributorRows: work.incompleteContributorRows,
    catalogRowCount: work.catalogRowCount,
    sourceMetadataConflicts: [...work.sourceMetadataConflicts],
    catalogIssues: [...work.catalogIssues],
    contributors: work.contributors.map((person) => ({
      name: person.name,
      role: person.role,
      personIds: [...person.personIds],
      copyrightFlags: [...person.copyrightFlags],
      missingCopyrightFlagRows: person.missingCopyrightFlagRows,
    })),
  };
}

function createAozoraAuthorCohortCriteriaHash(value: unknown): string {
  const stableJson = (item: unknown): string => {
    if (Array.isArray(item)) return `[${item.map(stableJson).join(",")}]`;
    if (item && typeof item === "object") {
      const entries = Object.entries(item as Record<string, unknown>).sort(([left], [right]) => left.localeCompare(right));
      return `{${entries.map(([key, child]) => `${JSON.stringify(key)}:${stableJson(child)}`).join(",")}}`;
    }
    return JSON.stringify(item);
  };
  return createHash("sha256").update(stableJson(value)).digest("hex");
}

function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b));
    return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${stableJson(item)}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

/** Only for fresh server classifications, never a substitute for checking ledger stops. */
export function isAozoraSaleCandidate(
  classification: AozoraCommercialRightsClass,
  work: Pick<AozoraCommercialRightsSnapshot, "sourceMetadataConflicts">,
): boolean {
  return classification === "A" && work.sourceMetadataConflicts.length === 0;
}

/** Compare per-work official facts without treating a global catalog refresh as a rights change. */
export function sameAozoraRightsFacts(
  left: AozoraCommercialRightsSnapshot,
  right: AozoraCommercialRightsSnapshot,
): boolean {
  const legacySnapshot = (value: AozoraCommercialRightsSnapshot) =>
    value.classificationRuntime === undefined && value.cohortCriteria === undefined;
  const withoutCatalogAudit = (value: AozoraCommercialRightsSnapshot) => {
    const ignoreLifecycleMetadata = legacySnapshot(left) || legacySnapshot(right);
    return Object.fromEntries(Object.entries(value).filter(([key]) =>
      key !== "catalogFetchedAt" && key !== "catalogSha256" &&
      (!ignoreLifecycleMetadata || (key !== "classificationRuntime" && key !== "cohortCriteria"))));
  };
  return stableJson(withoutCatalogAudit(left)) === stableJson(withoutCatalogAudit(right));
}

export const AOZORA_ATTRIBUTION_NOTICE =
  "このファイルは、インターネットの図書館、青空文庫（https://www.aozora.gr.jp/）で作られました。入力、校正、制作にあたったのは、ボランティアの皆さんです。";
