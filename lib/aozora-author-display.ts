/** Display-only name normalization. Catalog, rights, and order snapshots stay raw. */
const FAMILY_GIVEN_DISPLAY_NAMES = [
  { pattern: /^ポー\s+エドガー・アラン(?=$|[・、／/;；])/u, display: "エドガー・アラン・ポー" },
  { pattern: /^ワイルド\s+オスカー(?=$|[・、／/;；])/u, display: "オスカー・ワイルド" },
  { pattern: /^ゴーゴリ\s+ニコライ(?=$|[・、／/;；])/u, display: "ニコライ・ゴーゴリ" },
];

function displayOneAuthor(value: string): string {
  const trimmed = value.trim();
  const normalized = trimmed.normalize("NFKC");
  const match = FAMILY_GIVEN_DISPLAY_NAMES.find(({ pattern }) => pattern.test(normalized));
  if (!match) return trimmed;
  return normalized.replace(match.pattern, match.display);
}

/** Applies familiar given-name/family-name order to display text only. */
export function formatAozoraAuthorDisplayName(value: string | null | undefined): string {
  if (!value) return "";
  return value
    .split(/([、／/;；])/u)
    .map((part) => part === "、" || part === "／" || part === "/" || part === ";" || part === "；"
      ? part
      : displayOneAuthor(part))
    .join("");
}
