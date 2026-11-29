import { createHash } from "node:crypto";
import type { AozoraRightsCatalogWork } from "./aozora-edition.ts";
import { classifyAozoraCommercialRights } from "./aozora-commercial-rights.ts";
import { normalizeAozoraPersonId } from "./aozora-author-search.ts";

export type AozoraAuthorReviewInput = { name: string; personId?: string };
export type AozoraAuthorReviewClass = "candidate" | "hold" | "excluded";

export type AozoraAuthorReviewWork = {
  work: AozoraRightsCatalogWork;
  classification: AozoraAuthorReviewClass;
  reasonCodes: string[];
  targetRoles: string[];
};

export type AozoraAuthorResolution = {
  inputName: string;
  personId: string | null;
  officialNames: string[];
  readings: string[];
  resolution: "resolved" | "not_found" | "ambiguous_name" | "name_id_mismatch";
  works: AozoraAuthorReviewWork[];
};

function normalizedName(value: string): string {
  return value.normalize("NFKC").replace(/[\s\u3000]+/gu, "");
}

function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b));
    return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${stableJson(item)}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

export function calculateAozoraAuthorSetSha256(authors: AozoraAuthorResolution[]): string {
  const identity = authors.map(({ inputName, personId, resolution }) => ({ inputName, personId, resolution }));
  return createHash("sha256").update(stableJson(identity)).digest("hex");
}

function classifyWorkForAuthor(work: AozoraRightsCatalogWork, personId: string): AozoraAuthorReviewWork | null {
  const targetPeople = work.contributors.filter((person) => person.personIds.some((id) => normalizeAozoraPersonId(id) === personId));
  if (targetPeople.length === 0) return null;

  const official = classifyAozoraCommercialRights(work);
  const reasonCodes = [...official.reasons];
  const targetRoles = [...new Set(targetPeople.map((person) => person.role))];
  let classification: AozoraAuthorReviewClass;

  if (official.classification === "C") {
    classification = "excluded";
  } else if (official.classification === "A") {
    classification = "candidate";
  } else {
    classification = "hold";
  }

  if (!targetRoles.some((role) => ["著者", "作者", "原著者"].includes(role))) {
    classification = classification === "excluded" ? "excluded" : "hold";
    if (!reasonCodes.includes("target_person_not_cataloged_as_author")) reasonCodes.push("target_person_not_cataloged_as_author");
  }
  if (classification === "candidate" && (targetPeople.length !== 1 || work.contributors.length !== 1 ||
      targetPeople[0].personIds.length !== 1 || normalizeAozoraPersonId(targetPeople[0].personIds[0]) !== personId)) {
    classification = "hold";
    reasonCodes.push("not_a_single_exclusive_author_record");
  }
  return { work, classification, reasonCodes, targetRoles };
}

export function reviewAozoraAuthors(
  inputs: AozoraAuthorReviewInput[],
  catalogWorks: AozoraRightsCatalogWork[],
): AozoraAuthorResolution[] {
  if (!Array.isArray(inputs) || inputs.length < 1 || inputs.length > 1000) throw new Error("authors_input_invalid");
  if (!Array.isArray(catalogWorks)) throw new Error("catalog_input_invalid");

  const identities = new Map<string, { names: Set<string>; readings: Set<string>; works: Map<string, AozoraRightsCatalogWork> }>();
  const namesToIds = new Map<string, Set<string>>();
  for (const work of catalogWorks) {
    for (const person of work.contributors) {
      for (const personId of person.personIds) {
        const normalizedPersonId = normalizeAozoraPersonId(personId);
        if (!normalizedPersonId) continue;
        let identity = identities.get(normalizedPersonId);
        if (!identity) {
          identity = { names: new Set(), readings: new Set(), works: new Map() };
          identities.set(normalizedPersonId, identity);
        }
        if (person.name) identity.names.add(person.name);
        if (person.reading) identity.readings.add(person.reading);
        identity.works.set(work.id, work);
        if (person.name) {
          const key = normalizedName(person.name);
          const matches = namesToIds.get(key) ?? new Set<string>();
          matches.add(normalizedPersonId);
          namesToIds.set(key, matches);
        }
      }
    }
  }

  const seenInputs = new Set<string>();
  const seenResolvedIds = new Set<string>();
  return inputs.map((input) => {
    if (!input || typeof input.name !== "string" || input.name.trim().length === 0 || input.name.length > 200 ||
        (input.personId !== undefined && !/^\d{1,12}$/.test(input.personId))) throw new Error("authors_input_invalid");
    const inputName = input.name.trim();
    const normalizedInputId = input.personId ? normalizeAozoraPersonId(input.personId) : null;
    const inputKey = normalizedInputId ? `id:${normalizedInputId}` : `name:${normalizedName(inputName)}`;
    if (seenInputs.has(inputKey)) throw new Error("authors_input_duplicate");
    seenInputs.add(inputKey);

    let personId: string | null = normalizedInputId;
    let resolution: AozoraAuthorResolution["resolution"] = "resolved";
    if (!personId) {
      const matches = namesToIds.get(normalizedName(inputName));
      if (!matches || matches.size === 0) resolution = "not_found";
      else if (matches.size !== 1) resolution = "ambiguous_name";
      else personId = [...matches][0];
    }

    const identity = personId ? identities.get(personId) : undefined;
    if (personId && !identity) resolution = "not_found";
    if (personId && identity && inputName && ![...identity.names].some((name) => normalizedName(name) === normalizedName(inputName))) {
      resolution = "name_id_mismatch";
    }
    if (personId && seenResolvedIds.has(personId)) throw new Error("authors_person_id_duplicate");
    if (personId && identity) seenResolvedIds.add(personId);

    const works = resolution === "resolved" && personId && identity
      ? [...identity.works.values()]
        .sort((left, right) => BigInt(left.id) < BigInt(right.id) ? -1 : BigInt(left.id) > BigInt(right.id) ? 1 : left.id.localeCompare(right.id))
        .map((work) => classifyWorkForAuthor(work, personId))
        .filter((work): work is AozoraAuthorReviewWork => work !== null)
      : [];
    return {
      inputName,
      personId: resolution === "resolved" ? personId : null,
      officialNames: identity ? [...identity.names].sort((a, b) => a.localeCompare(b, "ja")) : [],
      readings: identity ? [...identity.readings].sort((a, b) => a.localeCompare(b, "ja")) : [],
      resolution,
      works,
    };
  });
}

export function summarizeAozoraAuthorReviews(authors: AozoraAuthorResolution[]) {
  return authors.map((author) => ({
    inputName: author.inputName,
    personId: author.personId,
    officialName: author.officialNames.join(" / "),
    reading: author.readings.join(" / "),
    resolution: author.resolution,
    publicWorkCount: author.works.length,
    candidateCount: author.works.filter((item) => item.classification === "candidate").length,
    holdCount: author.works.filter((item) => item.classification === "hold").length,
    excludedCount: author.works.filter((item) => item.classification === "excluded").length,
    reasonCounts: Object.fromEntries([...new Set(author.works.flatMap((item) => item.reasonCodes))].sort()
      .map((code) => [code, author.works.filter((item) => item.reasonCodes.includes(code)).length])),
  }));
}

export function createAozoraAuthorReviewChecklist(authors: AozoraAuthorResolution[]) {
  return authors.map((author) => ({
    personId: author.personId,
    officialName: author.officialNames.join(" / "),
    inputName: author.inputName,
    resolution: author.resolution,
    nationalityOrRelevantTerritory: "",
    originalLanguage: "",
    originalityAndAuthorshipBasis: "",
    protectionTermAndTransitionalRulesBasis: "",
    foreignWorkOrTreatyBasis: "",
    officialCatalogFactsReview: "",
    authorScopeExceptionsReview: "",
    thirdPartyTextImagesOrEditorialMaterialReview: "",
    AozoraCommercialUseConditionsAndAttribution: "",
    sourceUrlsAndEvidence: "",
    reviewer: "",
    reviewedAt: "",
    decision: "unreviewed",
    note: "CSVだけでは確定できない。確認者・確認日を推測で埋めず、候補を販売承認と扱わない。",
  }));
}
