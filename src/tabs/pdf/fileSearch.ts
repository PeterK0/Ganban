// The search box over PDF Studio's file lists: every word of the query must
// appear in the file name, in any order, ignoring case and accents. Pure, so
// scripts/test-pdf-sections.mjs runs it in node.

/** Lower case, accents dropped ("Énergie" → "energie"). */
export function foldForSearch(s: string): string {
  return s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
}

/** The words of a query, folded. An empty list matches everything. */
export function queryWords(query: string): string[] {
  return foldForSearch(query).split(/\s+/).filter(Boolean);
}

/** Whether a file name holds every word of the query. */
export function matchesQuery(name: string, words: string[]): boolean {
  if (words.length === 0) return true;
  const hay = foldForSearch(name);
  return words.every((w) => hay.includes(w));
}

/** The items whose name matches the query, in their order. */
export function filterByName<T>(items: T[], query: string, nameOf: (item: T) => string): T[] {
  const words = queryWords(query);
  return words.length === 0 ? items : items.filter((it) => matchesQuery(nameOf(it), words));
}
