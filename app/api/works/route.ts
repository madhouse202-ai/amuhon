import { compareJapaneseReadings, getAvailableGojuonLetters, getGojuonIndexLetter, GOJUON_LETTERS } from "../../../lib/kana-index.ts";
import { resolveAozoraRightsCatalog, type AozoraCatalogContributor, type AozoraRightsCatalogWork } from "../../../lib/aozora-edition.ts";
import authorSearchAliases from "../../../data/aozora-author-search-aliases-v1.json" with { type: "json" };
import {
  buildAozoraAuthorSearchIndex,
  findAozoraAuthorIdsForQuery,
  normalizeAozoraPersonId,
  normalizeAuthorSearchTerm,
  type AozoraAuthorSearchAliasEntry,
} from "../../../lib/aozora-author-search.ts";
import { callOrderRpc, getSupabaseServerConfig } from "../../../lib/order-checkout-server.ts";
import { filterAozoraWorksByApprovedScope } from "../../../lib/aozora-rights-scope.ts";
import { filterPrivateDemoCatalog, isPrivateDemoCatalogRequest } from "../../../lib/private-demo-catalog.ts";
import { classifyAozoraCommercialRights, createAozoraCommercialRightsSnapshot } from "../../../lib/aozora-commercial-rights.ts";
import {
  getCurrentAozoraRightsPolicyBinding,
  isCurrentAozoraRightsPolicyReady,
  parseAozoraSellableWorkFacts,
} from "../../../lib/aozora-rights-policy.ts";

type Work = AozoraRightsCatalogWork;
type WorkContributor = Pick<AozoraCatalogContributor, "name" | "role" | "reading" | "personIds">;

type AuthorShelf = {
  personId: string;
  author: string;
  workCount: number;
  sampleTitles: string[];
};

const AUTHOR_SHELF_LIMIT = 12;
const AUTHOR_SAMPLE_TITLE_LIMIT = 2;
const WORK_SHELF_LIMIT = 24;
const AUTHOR_WORK_PAGE_SIZE = 30;
const AUTHOR_LIST_PAGE_SIZE = 50;
const WORK_LIST_PAGE_SIZE = 40;
type PrivateShelfIndexes = {
  key: string;
  authors: Array<AuthorShelf & { reading: string }>;
  sortedWorks: Work[];
  authorSearchIndex: Map<string, Set<string>>;
};
let privateShelfIndexesCache: PrivateShelfIndexes | null = null;

function parseExcludedWorkIds(value: string | null): Set<string> | null {
  if (!value) return new Set();
  const items = value.split(",");
  if (items.length > WORK_SHELF_LIMIT || items.some((item) => !/^\d{1,12}$/.test(item))) return null;
  return new Set(items);
}

type PublicWork = {
  id: string;
  title: string;
  titleReading: string;
  sortReading: string;
  author: string;
  contributors: Array<{ name: string; role: string; reading: string }>;
  cardUrl: string;
  textUrl: string;
  xhtmlUrl: string;
  sourceMetadata: Work["sourceMetadata"];
};

function sampleItems<T>(items: T[], count: number): T[] {
  const shuffled = [...items];
  const sampleSize = Math.min(count, shuffled.length);
  for (let index = 0; index < sampleSize; index += 1) {
    const selectedIndex = index + Math.floor(Math.random() * (shuffled.length - index));
    [shuffled[index], shuffled[selectedIndex]] = [shuffled[selectedIndex], shuffled[index]];
  }
  return shuffled.slice(0, sampleSize);
}

function isAuthorRole(role: string): boolean {
  return role === "著者" || role === "作者" || role === "原著者";
}

function workAuthors(work: Work): WorkContributor[] {
  const authors = work.contributors.filter((person) => isAuthorRole(person.role));
  if (authors.length > 0) return authors;
  // Older catalog exports do not include a role column. In that format the
  // existing 姓/名 pair is the author field, so retain the legacy behavior.
  return work.contributors.length === 0 && work.author
    ? [{ name: work.author, role: "著者", reading: "", personIds: [] }]
    : [];
}

function buildAuthorEntries(catalog: Work[]): Array<AuthorShelf & { reading: string }> {
  const grouped = new Map<string, { author: string; works: Map<string, Work>; reading: string }>();
  for (const work of catalog) {
    for (const person of workAuthors(work)) {
      const author = person.name.trim();
      if (!author) continue;
      for (const rawPersonId of person.personIds) {
        const personId = normalizeAozoraPersonId(rawPersonId);
        if (!personId) continue;
        const entry = grouped.get(personId) ?? { author, works: new Map<string, Work>(), reading: person.reading };
        entry.works.set(work.id, work);
        if (!entry.reading && person.reading) entry.reading = person.reading;
        grouped.set(personId, entry);
      }
    }
  }

  return [...grouped.entries()].map(([personId, entry]) => ({
      personId,
      author: entry.author,
      reading: entry.reading,
      workCount: entry.works.size,
      sampleTitles: [...entry.works.values()].slice(0, AUTHOR_SAMPLE_TITLE_LIMIT).map((work) => work.title),
    }))
    .sort((left, right) => compareJapaneseReadings(left.reading, right.reading) || left.author.localeCompare(right.author, "ja"));
}

function publicAuthorEntry(entry: AuthorShelf & { reading: string }): AuthorShelf {
  return { personId: entry.personId, author: entry.author, workCount: entry.workCount, sampleTitles: entry.sampleTitles };
}

function authorAliasEntries(): AozoraAuthorSearchAliasEntry[] {
  const data = authorSearchAliases as { schema?: unknown; entries?: unknown };
  if (data.schema !== "amuhon-aozora-author-search-aliases/v1" || !Array.isArray(data.entries)) {
    throw new Error("author_search_alias_registry_invalid");
  }
  return data.entries as AozoraAuthorSearchAliasEntry[];
}

function compareWorksByReading(left: Work, right: Work): number {
  const leftReading = left.sortReading || left.titleReading;
  const rightReading = right.sortReading || right.titleReading;
  return compareJapaneseReadings(leftReading, rightReading) || left.title.localeCompare(right.title, "ja") || left.id.localeCompare(right.id);
}

function privateShelfIndexes(works: Work[], key: string): PrivateShelfIndexes {
  if (privateShelfIndexesCache?.key === key) return privateShelfIndexesCache;
  privateShelfIndexesCache = {
    key,
    authors: buildAuthorEntries(works),
    sortedWorks: [...works].sort(compareWorksByReading),
    authorSearchIndex: buildAozoraAuthorSearchIndex(works, authorAliasEntries()),
  };
  return privateShelfIndexesCache;
}

function uniqueWorks(works: Work[]): Work[] {
  const byId = new Map<string, Work>();
  for (const work of works) {
    if (!byId.has(work.id)) byId.set(work.id, work);
  }
  return [...byId.values()];
}

function sampleWorks(catalog: Work[], excludedIds: Set<string> = new Set()): Work[] {
  const unique = uniqueWorks(catalog);
  const fresh = unique.filter((work) => !excludedIds.has(work.id));
  return sampleItems(fresh.length > 0 ? fresh : unique, WORK_SHELF_LIMIT);
}

function parseOffset(value: string | null): number | null {
  if (value === null || value === "") return 0;
  if (!/^\d{1,7}$/.test(value)) return null;
  const offset = Number(value);
  return Number.isSafeInteger(offset) ? offset : null;
}

function toPublicWork(work: Work): PublicWork {
  return {
    id: work.id,
    title: work.title,
    titleReading: work.titleReading,
    sortReading: work.sortReading,
    author: work.author,
    contributors: work.contributors.map(({ name, role, reading }) => ({ name, role, reading })),
    cardUrl: work.cardUrl,
    textUrl: work.textUrl,
    xhtmlUrl: work.xhtmlUrl,
    sourceMetadata: work.sourceMetadata,
  };
}

async function loadSellableCatalog(): Promise<{ ready: boolean; works: Work[] }> {
  if (!isCurrentAozoraRightsPolicyReady()) return { ready: false, works: [] };
  const config = getSupabaseServerConfig();
  if (!config) return { ready: false, works: [] };
  const binding = getCurrentAozoraRightsPolicyBinding();
  const approval = await callOrderRpc(config, "get_amuhon_aozora_sellable_work_facts_v1", {
    p_policy_id: binding.policyId,
    p_policy_version: binding.policyVersion,
    p_policy_sha256: binding.policySha256,
  });
  if (!approval.ok || !approval.data || approval.data.ready !== true) throw new Error("rights_scope_unavailable");
  const scope = parseAozoraSellableWorkFacts(approval.data.works);
  if (!scope) throw new Error("rights_scope_response_invalid");
  const catalog = await resolveAozoraRightsCatalog();
  const cohortCandidates = catalog.works.filter((work) => classifyAozoraCommercialRights(work).classification === "A").map((work) => ({
    id: work.id,
    title: work.title,
    author: work.author,
    cardUrl: work.cardUrl,
    textUrl: work.textUrl,
    xhtmlUrl: work.xhtmlUrl,
    contributors: work.contributors.map(({ name, role }) => ({ name, role })),
    sourceMetadata: work.sourceMetadata,
    catalogRights: createAozoraCommercialRightsSnapshot(work, { fetchedAt: catalog.fetchedAt, sha256: catalog.sha256 }),
  }));
  const cohortResult = await callOrderRpc(config, "get_amuhon_aozora_author_cohort_sellable_work_facts_v1", {
    p_works: cohortCandidates,
  });
  const cohortFacts = cohortResult.data?.works;
  if (!cohortResult.ok || cohortResult.data?.ready !== true || !Array.isArray(cohortFacts)) throw new Error("author_cohort_rights_unavailable");
  const cohortScope = parseAozoraSellableWorkFacts(cohortFacts);
  if (!cohortScope) throw new Error("author_cohort_rights_response_invalid");
  const combined = new Map<string, { workId: string; factsSha256: string }>();
  for (const entry of scope) combined.set(entry.workId, entry);
  for (const entry of cohortScope) combined.set(entry.workId, entry);
  return { ready: true, works: filterAozoraWorksByApprovedScope(catalog.works, [...combined.values()]) };
}

export async function GET(request: Request) {
  const { searchParams } =
    new URL(request.url);

  const query =
    searchParams.get("q")?.trim() ?? "";
  const browse = searchParams.get("browse");
  const letter = searchParams.get("letter");

  if (letter !== null && !GOJUON_LETTERS.includes(letter)) {
    return Response.json({ error: "五十音の指定が正しくありません。" }, { status: 400 });
  }

  if (!query && !browse) {
    return Response.json({
      works: [],
    });
  }

  if (!query && browse && !["discover", "author", "authors", "works"].includes(browse)) {
    return Response.json({ error: "作品棚を読み込めませんでした。" }, { status: 400 });
  }

  try {
    let resolved: { ready: boolean; works: Work[] };
    let privateIndexes: PrivateShelfIndexes | null = null;
    if (isPrivateDemoCatalogRequest(request)) {
      const [catalog, moderationModule] = await Promise.all([
        resolveAozoraRightsCatalog(),
        import("../../../lib/private-demo-moderation.ts"),
      ]);
      const moderation = await moderationModule.getPrivateDemoScopeState();
      resolved = { ready: true, works: filterPrivateDemoCatalog(catalog.works, moderation, catalog.sha256) };
      privateIndexes = privateShelfIndexes(resolved.works, `${catalog.sha256}:${moderation.revision}`);
    } else {
      resolved = await loadSellableCatalog();
    }
    if (!resolved.ready) {
      return Response.json({ error: "現在、利用可能な作品を表示できません。時間をおいて再試行してください。" }, { status: 503 });
    }
    const catalog = resolved.works;

    if (!query && browse === "discover") {
      const excludedIds = parseExcludedWorkIds(searchParams.get("exclude"));
      if (!excludedIds) return Response.json({ error: "本棚を読み込めませんでした。" }, { status: 400 });
      return Response.json({
        authors: sampleItems(privateIndexes?.authors ?? buildAuthorEntries(catalog), AUTHOR_SHELF_LIMIT).map(publicAuthorEntry),
        works: sampleWorks(catalog, excludedIds).map(toPublicWork),
      });
    }

    if (!query && browse === "works") {
      const offset = parseOffset(searchParams.get("offset"));
      if (offset === null) return Response.json({ error: "作品一覧を読み込めませんでした。" }, { status: 400 });
      const sorted = privateIndexes?.sortedWorks ?? [...catalog].sort(compareWorksByReading);
      const availableLetters = getAvailableGojuonLetters(sorted.map((work) => work.sortReading || work.titleReading));
      const filtered = letter ? sorted.filter((work) => getGojuonIndexLetter(work.sortReading || work.titleReading) === letter) : sorted;
      const works = filtered.slice(offset, offset + WORK_LIST_PAGE_SIZE);
      const nextOffset = offset + works.length;
      return Response.json({ works: works.map(toPublicWork), total: filtered.length, nextOffset, hasMore: nextOffset < filtered.length, availableLetters });
    }

    if (!query && browse === "authors") {
      const offset = parseOffset(searchParams.get("offset"));
      if (offset === null) return Response.json({ error: "作家一覧を読み込めませんでした。" }, { status: 400 });
      const authors = privateIndexes?.authors ?? buildAuthorEntries(catalog);
      const availableLetters = getAvailableGojuonLetters(authors.map((author) => author.reading));
      const filtered = letter ? authors.filter((author) => getGojuonIndexLetter(author.reading) === letter) : authors;
      const page = filtered.slice(offset, offset + AUTHOR_LIST_PAGE_SIZE);
      const nextOffset = offset + page.length;
      return Response.json({
        authors: page.map(publicAuthorEntry),
        total: filtered.length,
        nextOffset,
        hasMore: nextOffset < filtered.length,
        availableLetters,
      });
    }

    if (!query && browse === "author") {
      const requestedPersonId = searchParams.get("personId");
      const legacyAuthor = searchParams.get("author")?.trim() ?? "";
      const offset = parseOffset(searchParams.get("offset"));
      if ((!requestedPersonId && !legacyAuthor) || legacyAuthor.length > 120 || offset === null ||
          (requestedPersonId !== null && !normalizeAozoraPersonId(requestedPersonId))) {
        return Response.json({ error: "作家の作品を読み込めませんでした。" }, { status: 400 });
      }

      let personId = requestedPersonId ? normalizeAozoraPersonId(requestedPersonId) : null;
      if (!personId) {
        const exactMatches = buildAozoraAuthorSearchIndex(catalog, authorAliasEntries())
          .get(normalizeAuthorSearchTerm(legacyAuthor)) ?? new Set<string>();
        if (exactMatches.size > 1) return Response.json({ error: "作家を特定できませんでした。人物候補から選び直してください。" }, { status: 409 });
        personId = [...exactMatches][0] ?? null;
      }
      const authorEntry = (privateIndexes?.authors ?? buildAuthorEntries(catalog)).find((entry) => entry.personId === personId);
      if (!personId || !authorEntry) {
        return Response.json({ error: "作家の作品を読み込めませんでした。" }, { status: 404 });
      }
      const authorWorks = catalog.filter((work) => workAuthors(work).some((person) =>
        person.personIds.some((id) => normalizeAozoraPersonId(id) === personId),
      ));
      const works = authorWorks.slice(offset, offset + AUTHOR_WORK_PAGE_SIZE);
      const nextOffset = offset + works.length;
      return Response.json({
        personId,
        author: authorEntry.author,
        works: works.map(toPublicWork),
        total: authorWorks.length,
        nextOffset,
        hasMore: nextOffset < authorWorks.length,
      });
    }

    /*
     * 検索時はスペースを無視する。
     *
     * 例：
     * 「夏目漱石」
     * 「夏目 漱石」
     * 「夏目　漱石」
     *
     * すべて同じ検索結果になる。
     */

    const normalizedQuery = normalizeAuthorSearchTerm(query);
    const authorSearchIndex = privateIndexes?.authorSearchIndex ?? buildAozoraAuthorSearchIndex(catalog, authorAliasEntries());
    const matchingAuthorIds = findAozoraAuthorIdsForQuery(authorSearchIndex, query);

    const results = catalog
      .filter((work) => {
        const title = normalizeAuthorSearchTerm(work.title);
        const author = normalizeAuthorSearchTerm(work.author);
        const contributorMatch = work.contributors.some((person) =>
          normalizeAuthorSearchTerm(person.name).includes(normalizedQuery) ||
          normalizeAuthorSearchTerm(person.reading).includes(normalizedQuery),
        );
        const authorIdMatch = work.contributors.some((person) => isAuthorRole(person.role) &&
          person.personIds.some((id) => matchingAuthorIds.has(normalizeAozoraPersonId(id) ?? "")),
        );

        return (
          title.includes(normalizedQuery) ||
          author.includes(normalizedQuery) ||
          contributorMatch ||
          authorIdMatch
        );
      })
      .slice(0, 30);

    return Response.json({
      works: results.map(toPublicWork),
    });
  } catch {
    console.error("[works] SELLABLE_CATALOG_LOOKUP_FAILED");

    return Response.json(
      {
        error: "作品情報を確認できませんでした。時間をおいて再試行してください。",
      },
      {
        status: 500,
      }
    );
  }
}
