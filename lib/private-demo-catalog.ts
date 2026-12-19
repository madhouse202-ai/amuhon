import scope from "../data/private-demo-scope-20261209.json" with { type: "json" };
import initial30 from "../data/aozora-author-cohort-initial-30-ids-v1.json" with { type: "json" };
import { normalizeAozoraPersonId } from "./aozora-author-search.ts";
import { classifyAozoraCommercialRights } from "./aozora-commercial-rights.ts";
import { calculateAozoraRightsWorkFactsSha256 } from "./aozora-rights-policy.ts";
import type { AozoraRightsCatalogWork } from "./aozora-edition.ts";

/** The frozen candidate list is for private testing; it is not a public-sale approval list. */
const TEST_AUTHOR_IDS = new Set(initial30.personIds.map(normalizeAozoraPersonId).filter((id): id is string => id !== null));
const TEST_WORK_FACTS = new Map(scope.works.map(({ workId, factsSha256 }) => [workId, factsSha256]));
const AUTHOR_ROLES = new Set(["著者", "作者", "原著者"]);
export const PRIVATE_DEMO_TEST_AUTHOR_SET_ID = initial30.setId;

export type PrivateDemoScopeDecision = {
  scopeType: "author" | "work";
  subjectId: string;
  decision: "ng" | "restore";
  reason: string;
  actorId: string;
  eventId: number;
  createdAt: string;
};

export type PrivateDemoScopeState = {
  revision: number;
  blockedAuthorIds: readonly string[];
  blockedWorkIds: readonly string[];
  currentDecisions?: readonly PrivateDemoScopeDecision[];
};

export const EMPTY_PRIVATE_DEMO_SCOPE_STATE: PrivateDemoScopeState = {
  revision: 0,
  blockedAuthorIds: [],
  blockedWorkIds: [],
};

let cachedCandidates: { catalogSha256: string; works: AozoraRightsCatalogWork[] } | null = null;

export type PrivateDemoCandidateScopeMember = { workId: string; factsSha256: string };

export type PrivateStagingRightsCandidate = { workId: string; rightsFactsSha256: string };

function workAuthorIds(work: AozoraRightsCatalogWork): string[] {
  return work.contributors
    .filter((contributor) => AUTHOR_ROLES.has(contributor.role))
    .flatMap((contributor) => contributor.personIds)
    .map(normalizeAozoraPersonId)
    .filter((id): id is string => id !== null);
}

export function isPrivateDemoInitialAuthorId(value: string): boolean {
  const normalized = normalizeAozoraPersonId(value);
  return normalized !== null && TEST_AUTHOR_IDS.has(normalized);
}

export function filterPrivateDemoCandidates(
  catalog: AozoraRightsCatalogWork[],
  candidateScope: readonly PrivateDemoCandidateScopeMember[],
  initialAuthorIds: ReadonlySet<string>,
): AozoraRightsCatalogWork[] {
  const candidateFacts = new Map(candidateScope.map(({ workId, factsSha256 }) => [workId, factsSha256]));
  return catalog.filter((work) => {
    const expectedFacts = candidateFacts.get(work.id);
    if (!expectedFacts || calculateAozoraRightsWorkFactsSha256(work) !== expectedFacts) return false;
    if (classifyAozoraCommercialRights(work).classification !== "A") return false;
    return workAuthorIds(work).some((id) => initialAuthorIds.has(id));
  });
}

/**
 * The current staging rights-ledger RPC is authoritative for effective class A.
 * This filter only joins those current ledger facts to the local official catalog,
 * then applies the existing private-test NG controls. It intentionally does not
 * require formal commercial approval or publication status.
 */
export function filterPrivateStagingACandidateCatalog(
  catalog: AozoraRightsCatalogWork[],
  candidateScope: readonly PrivateStagingRightsCandidate[],
  moderation: PrivateDemoScopeState = EMPTY_PRIVATE_DEMO_SCOPE_STATE,
): AozoraRightsCatalogWork[] {
  const candidateFacts = new Map<string, string>();
  const ambiguousIds = new Set<string>();
  for (const item of candidateScope) {
    if (!/^\d{1,12}$/u.test(item.workId) || !/^[a-f0-9]{64}$/u.test(item.rightsFactsSha256)) continue;
    const previous = candidateFacts.get(item.workId);
    if (previous && previous !== item.rightsFactsSha256) ambiguousIds.add(item.workId);
    else candidateFacts.set(item.workId, item.rightsFactsSha256);
  }
  for (const workId of ambiguousIds) candidateFacts.delete(workId);

  return catalog.filter((work) => {
    const expectedFacts = candidateFacts.get(work.id);
    if (!expectedFacts || calculateAozoraRightsWorkFactsSha256(work) !== expectedFacts) return false;
    return !isPrivateDemoWorkBlocked(work, moderation);
  });
}

/** Build the private test catalog from frozen work facts, A candidates, and the initial 30 authors. */
export function getPrivateDemoCandidateCatalog(
  catalog: AozoraRightsCatalogWork[],
  catalogSha256?: string,
): AozoraRightsCatalogWork[] {
  if (catalogSha256 && cachedCandidates?.catalogSha256 === catalogSha256) return cachedCandidates.works;
  const candidates = filterPrivateDemoCandidates(catalog, [...TEST_WORK_FACTS].map(([workId, factsSha256]) => ({ workId, factsSha256 })), TEST_AUTHOR_IDS);
  if (catalogSha256) cachedCandidates = { catalogSha256, works: candidates };
  return candidates;
}

export function isPrivateDemoWorkBlocked(work: AozoraRightsCatalogWork, state: PrivateDemoScopeState): boolean {
  if (state.blockedWorkIds.includes(work.id)) return true;
  const blockedAuthors = new Set(state.blockedAuthorIds);
  return workAuthorIds(work).some((id) => blockedAuthors.has(id));
}

export function filterPrivateDemoCatalog(
  catalog: AozoraRightsCatalogWork[],
  state: PrivateDemoScopeState = EMPTY_PRIVATE_DEMO_SCOPE_STATE,
  catalogSha256?: string,
): AozoraRightsCatalogWork[] {
  const candidates = getPrivateDemoCandidateCatalog(catalog, catalogSha256);
  if (state.blockedAuthorIds.length === 0 && state.blockedWorkIds.length === 0) return candidates;
  const blockedAuthors = new Set(state.blockedAuthorIds);
  const blockedWorks = new Set(state.blockedWorkIds);
  return candidates.filter((work) => !blockedWorks.has(work.id) && !workAuthorIds(work).some((id) => blockedAuthors.has(id)));
}

export function isPrivateDemoScopeSubject(
  scopeType: unknown,
  subjectId: unknown,
  catalog: AozoraRightsCatalogWork[],
  catalogSha256?: string,
): subjectId is string {
  if (typeof subjectId !== "string" || !/^\d{1,12}$/u.test(subjectId)) return false;
  if (scopeType === "author") return isPrivateDemoInitialAuthorId(subjectId);
  if (scopeType !== "work") return false;
  return getPrivateDemoCandidateCatalog(catalog, catalogSha256).some((work) => work.id === subjectId);
}

export function privateDemoAuthorDirectory(
  catalog: AozoraRightsCatalogWork[],
  state: PrivateDemoScopeState,
  catalogSha256?: string,
) {
  const names = new Map<string, { name: string; reading: string }>();
  for (const work of catalog) {
    for (const contributor of work.contributors) {
      if (!AUTHOR_ROLES.has(contributor.role)) continue;
      for (const rawId of contributor.personIds) {
        const id = normalizeAozoraPersonId(rawId);
        if (id && TEST_AUTHOR_IDS.has(id) && !names.has(id)) names.set(id, { name: contributor.name, reading: contributor.reading });
      }
    }
  }
  const counts = new Map<string, number>();
  for (const work of getPrivateDemoCandidateCatalog(catalog, catalogSha256)) {
    for (const id of workAuthorIds(work)) {
      if (TEST_AUTHOR_IDS.has(id)) counts.set(id, (counts.get(id) ?? 0) + 1);
    }
  }
  const decisions = new Map((state.currentDecisions ?? []).filter((item) => item.scopeType === "author").map((item) => [item.subjectId, item]));
  return [...TEST_AUTHOR_IDS].map((personId) => {
    const decision = decisions.get(personId);
    const person = names.get(personId);
    return {
      personId,
      author: person?.name ?? "現在の公式CSVで未確認",
      reading: person?.reading ?? "",
      candidateWorkCount: counts.get(personId) ?? 0,
      blocked: decision?.decision === "ng",
      reason: decision?.decision === "ng" ? decision.reason : null,
    };
  }).sort((left, right) => left.reading.localeCompare(right.reading, "ja") || left.author.localeCompare(right.author, "ja"));
}

function isLoopbackHost(value: string): boolean {
  return value === "localhost" || value === "127.0.0.1" || value === "[::1]";
}

/** The private shelf is available only from a local development server in test mode. */
export function isPrivateDemoCatalogRequest(
  request: Request,
  env: Record<string, string | undefined> = process.env,
): boolean {
  const stripeKey = env.STRIPE_SECRET_KEY ?? "";
  if (env.NODE_ENV !== "development" || env.AMUHON_PRIVATE_DEMO !== "1" ||
      env.STRIPE_MODE !== "test" || !stripeKey.startsWith("sk_test_")) return false;
  try {
    const url = new URL(request.url);
    if (url.protocol !== "http:" || !isLoopbackHost(url.hostname) || request.headers.has("forwarded")) return false;
    const host = request.headers.get("host");
    if (!host) return false;
    const hostUrl = new URL(`${url.protocol}//${host}`);
    if (!isLoopbackHost(hostUrl.hostname) || hostUrl.port !== url.port || hostUrl.pathname !== "/" ||
        hostUrl.search || hostUrl.hash || hostUrl.username || hostUrl.password ||
        (request.headers.has("x-forwarded-host") && request.headers.get("x-forwarded-host")?.toLowerCase() !== host.toLowerCase()) ||
        (request.headers.has("x-forwarded-proto") && request.headers.get("x-forwarded-proto")?.toLowerCase() !== "http")) return false;
    const forwardedFor = request.headers.get("x-forwarded-for");
    if (forwardedFor && !["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(forwardedFor.trim())) return false;
    return true;
  } catch {
    return false;
  }
}
