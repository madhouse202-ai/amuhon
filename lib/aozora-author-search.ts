export type AozoraAuthorSearchAliasEntry = {
  personId: string;
  aliases: string[];
  readings: string[];
};

export type AozoraAuthorSearchWork = {
  contributors: Array<{
    name: string;
    role: string;
    reading: string;
    personIds?: string[];
  }>;
};

const AUTHOR_ROLES = new Set(["著者", "作者", "原著者"]);

export function normalizeAozoraPersonId(value: string): string | null {
  if (!/^\d{1,12}$/.test(value)) return null;
  return value.replace(/^0+(?=\d)/, "").padStart(6, "0");
}

export function normalizeAuthorSearchTerm(value: string): string {
  const nfkc = value.normalize("NFKC");
  const hiragana = Array.from(nfkc, (character) => {
    const codePoint = character.codePointAt(0) ?? 0;
    return codePoint >= 0x30a1 && codePoint <= 0x30f6
      ? String.fromCodePoint(codePoint - 0x60)
      : character;
  }).join("");
  return hiragana.normalize("NFC").toLocaleLowerCase("ja-JP").replace(/[\p{White_Space}\u3000]+/gu, "");
}

export type AozoraAuthorSearchIndex = Map<string, Set<string>>;

/** Maps normalized names/readings to every matching official person ID. */
export function buildAozoraAuthorSearchIndex(
  works: AozoraAuthorSearchWork[],
  aliases: AozoraAuthorSearchAliasEntry[],
): AozoraAuthorSearchIndex {
  const index: AozoraAuthorSearchIndex = new Map();
  const add = (term: string, rawPersonId: string) => {
    const normalized = normalizeAuthorSearchTerm(term);
    const personId = normalizeAozoraPersonId(rawPersonId);
    if (!normalized || !personId) return;
    const ids = index.get(normalized) ?? new Set<string>();
    ids.add(personId);
    index.set(normalized, ids);
  };

  for (const work of works) {
    for (const person of work.contributors) {
      if (!AUTHOR_ROLES.has(person.role)) continue;
      for (const personId of person.personIds ?? []) {
        add(person.name, personId);
        add(person.reading, personId);
      }
    }
  }
  for (const entry of aliases) {
    if (!normalizeAozoraPersonId(entry.personId) || !Array.isArray(entry.aliases) || !Array.isArray(entry.readings)) {
      throw new Error("author_search_alias_entry_invalid");
    }
    for (const alias of entry.aliases) {
      if (typeof alias !== "string") throw new Error("author_search_alias_entry_invalid");
      add(alias, entry.personId);
    }
    for (const reading of entry.readings) {
      if (typeof reading !== "string") throw new Error("author_search_alias_entry_invalid");
      add(reading, entry.personId);
    }
  }
  return index;
}

/** Returns all matching IDs; duplicate aliases remain ambiguous instead of picking one. */
export function findAozoraAuthorIdsForQuery(index: AozoraAuthorSearchIndex, query: string): Set<string> {
  const normalizedQuery = normalizeAuthorSearchTerm(query);
  const matches = new Set<string>();
  if (!normalizedQuery) return matches;
  for (const [term, personIds] of index) {
    if (!term.includes(normalizedQuery)) continue;
    for (const personId of personIds) matches.add(personId);
  }
  return matches;
}
