// PDF Studio's structure: the rows of a book's table of contents, their page
// ranges, the section a page belongs to, and the file names they extract to.
// Pure: no pdf.js or pdf-lib, so scripts/test-pdf-sections.mjs runs it in node.

import { NESTED_KINDS, numberSections, type SectionKind } from "./sectionKinds";

export interface TocEntry {
  id: string;
  title: string;
  startPage: number;
  endPage: number;
  level: number;
  /** The chapter the row belongs to (1-based), or 0 outside chapters. */
  chapterNum: number;
  /** The row's kind; a nested row with none of its own takes its parent's. */
  kind: SectionKind;
  /** The user's choice of kind, kept so a re-edit doesn't re-guess it. */
  kindOverride?: SectionKind;
  /** What `{chapter}` becomes in this row's file name ("01", "01.2", "Annex-B"). */
  mark: string;
  /** A short name for the row's kind and number ("Ch. 1", "1.2", "Annex B"). */
  label: string;
  /** An excerpt's own last page (unset: its first page). */
  endOverride?: number;
  /** The row starts mid-page: the section before it ends on that page too. */
  startsMidPage?: boolean;
  children: TocEntry[];
}

/** A row of the flat structure editor (nesting is the `level` column). */
export interface FlatEntry {
  id: string;
  title: string;
  startPage: number;
  level: number;
  /** Set when the user picked a kind; absent means guessed from the title
   * (top-level rows) or part of the parent (nested rows). */
  kind?: SectionKind;
  /** An excerpt's own last page (unset: its first page). */
  endPage?: number;
  /** The row starts mid-page: the section before it ends on that page too. */
  startsMidPage?: boolean;
}

/** An excerpt the user marked: it keeps its own range and ends nothing. */
const isExcerpt = (e: TocEntry) => e.kindOverride === "excerpt";

/** Assign endPage values recursively. parentEnd is the last page available
 * to all entries at this level (the book's last page at the root, the
 * parent's end page below it).
 *
 * A row ends on the page before the next row at its level starts, or on that
 * very page when the next row starts mid-page. Excerpts are skipped: the
 * section around one runs through it, and an excerpt ends on its own last
 * page. A row never ends before it starts (two rows on one page share it). */
export function assignEndPages(entries: TocEntry[], parentEnd: number): void {
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i];
    let end: number;
    if (isExcerpt(e)) {
      end = Math.min(Math.max(e.endOverride ?? e.startPage, e.startPage), Math.max(parentEnd, e.startPage));
    } else {
      let j = i + 1;
      while (j < entries.length && isExcerpt(entries[j])) j++;
      end = j < entries.length ? entries[j].startPage - (entries[j].startsMidPage ? 0 : 1) : parentEnd;
      end = Math.max(end, e.startPage);
    }
    e.endPage = end;
    if (e.children.length > 0) assignEndPages(e.children, end);
  }
}

// ---------------------------------------------------------------------------
// Structure editor: flat <-> nested
// ---------------------------------------------------------------------------

export function flattenToc(entries: TocEntry[], level = 0, out: FlatEntry[] = []): FlatEntry[] {
  for (const e of entries) {
    const row: FlatEntry = { id: e.id, title: e.title, startPage: e.startPage, level, kind: e.kindOverride };
    if (e.endOverride != null) row.endPage = e.endOverride;
    if (e.startsMidPage) row.startsMidPage = true;
    out.push(row);
    if (e.children.length > 0) flattenToc(e.children, level + 1, out);
  }
  return out;
}

export function nestFlat(flat: FlatEntry[]): TocEntry[] {
  // Clamp levels so the first entry is at 0 and no jump is deeper than +1
  let maxAllowed = 0;
  const normalized = flat.map((e) => {
    const lvl = Math.max(0, Math.min(e.level, maxAllowed));
    maxAllowed = lvl + 1;
    return { ...e, level: lvl };
  });

  const root: TocEntry[] = [];
  const childArrays: TocEntry[][] = [root];
  const numbered = numberSections(normalized);

  normalized.forEach((e, i) => {
    // A nested row keeps only the kinds a nested row can have.
    const kindOverride = e.level === 0 || (e.kind && NESTED_KINDS.includes(e.kind)) ? e.kind : undefined;
    const entry: TocEntry = {
      id: e.id,
      title: e.title.trim() || "Untitled",
      startPage: e.startPage,
      endPage: 0,
      level: e.level,
      chapterNum: numbered[i].chapterNum,
      kind: numbered[i].kind,
      kindOverride,
      mark: numbered[i].mark,
      label: numbered[i].label,
      children: [],
    };
    if (kindOverride === "excerpt" && e.endPage != null) entry.endOverride = e.endPage;
    // The mark ends the row before at this level on the same page; a first
    // row (at the top, or inside a section) has none, so it means nothing.
    if (e.startsMidPage && childArrays[e.level].length > 0) entry.startsMidPage = true;
    childArrays[e.level].push(entry);
    childArrays.length = e.level + 1;
    childArrays.push(entry.children);
  });

  return root;
}

/** Give a tree read from a PDF outline its kinds and chapter numbers
 * (end pages are left for assignEndPages). */
export function renumberToc(entries: TocEntry[]): TocEntry[] {
  return nestFlat(flattenToc(entries));
}

/** Rows ready for display: nested, numbered and with their page ranges. */
export function buildStructure(flat: FlatEntry[], pageCount: number): TocEntry[] {
  const toc = nestFlat(flat);
  assignEndPages(toc, pageCount);
  return toc;
}

/** Where a new row starting at `page` belongs in the editor's list: after the last row that
 * starts on or before that page, at that row's level (so it sits inside the chapter being
 * read, not after the back matter). Before every row when they all start later. */
export function placeForPage(rows: { startPage: number; level: number }[], page: number): { index: number; level: number } {
  for (let i = rows.length - 1; i >= 0; i--) {
    if (rows[i].startPage <= page) return { index: i + 1, level: rows[i].level };
  }
  return { index: 0, level: rows[0]?.level ?? 0 };
}

export function newFlatId(): string {
  return `flat-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

// ---------------------------------------------------------------------------
// The section a page belongs to
// ---------------------------------------------------------------------------

export interface RangedRow {
  id: string;
  level: number;
  startPage: number;
  endPage: number;
  excerpt: boolean;
}

/** Every row of a tree in document order, with its range. */
export function rangedRows(entries: TocEntry[], out: RangedRow[] = []): RangedRow[] {
  for (const e of entries) {
    out.push({ id: e.id, level: e.level, startPage: e.startPage, endPage: e.endPage, excerpt: isExcerpt(e) });
    rangedRows(e.children, out);
  }
  return out;
}

/**
 * The row that holds page `page`, or -1 when none does (pages before the first
 * row). Among the rows whose range holds it: an excerpt wins (it sits inside
 * the others), then the one that starts last, then the deepest, then the later
 * row. A nested row starts no earlier than its parent, so this is the deepest
 * row holding the page; on a shared page it is the section that starts there,
 * so clicking a row to jump to its first page marks that row.
 */
export function sectionAtPage(rows: RangedRow[], page: number): number {
  const beats = (r: RangedRow, b: RangedRow) =>
    r.excerpt !== b.excerpt
      ? r.excerpt
      : r.startPage !== b.startPage
        ? r.startPage > b.startPage
        : r.level >= b.level;
  let best = -1;
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    if (page < r.startPage || page > r.endPage) continue;
    if (best < 0 || beats(r, rows[best])) best = i;
  }
  return best;
}

// ---------------------------------------------------------------------------
// What a saved structure carries beyond the PDF outline
// ---------------------------------------------------------------------------

/** The Info-dictionary key a structured PDF keeps its kinds and marks under:
 * an outline holds titles and pages only. */
export const STRUCTURE_INFO_KEY = "GanbanStructure";

interface SavedRow {
  t: string;
  p: number;
  l: number;
  k?: SectionKind;
  e?: number;
  m?: 1;
}

/** The kinds (as resolved, so a later change to the guesses can't rename a
 * saved book's files), excerpt ends and mid-page marks of a structure, as the
 * JSON saved beside its outline. Rows are in outline order. */
export function encodeStructureInfo(toc: TocEntry[]): string {
  const rows: SavedRow[] = [];
  const walk = (es: TocEntry[]) => {
    for (const e of es) {
      const row: SavedRow = { t: e.title, p: e.startPage, l: e.level };
      const kind = e.level === 0 ? e.kind : e.kindOverride;
      if (kind) row.k = kind;
      if (e.endOverride != null) row.e = e.endOverride;
      if (e.startsMidPage) row.m = 1;
      rows.push(row);
      walk(e.children);
    }
  };
  walk(toc);
  return JSON.stringify({ v: 1, rows });
}

const KINDS: SectionKind[] = ["front", "chapter", "section", "excerpt", "annex", "back"];

/** Put the saved kinds and marks back on the rows read from the outline. A row
 * takes them only when its title, page and level still match the saved one,
 * so an outline edited elsewhere falls back to the guesses. */
export function applyStructureInfo(flat: FlatEntry[], json: string | null | undefined): FlatEntry[] {
  if (!json) return flat;
  let saved: SavedRow[];
  try {
    const parsed = JSON.parse(json) as { v?: number; rows?: SavedRow[] };
    if (parsed?.v !== 1 || !Array.isArray(parsed.rows)) return flat;
    saved = parsed.rows;
  } catch {
    return flat;
  }
  return flat.map((row, i) => {
    const s = saved[i];
    if (!s || s.t !== row.title.trim() || s.p !== row.startPage || s.l !== row.level) return row;
    const out: FlatEntry = { ...row };
    if (s.k && KINDS.includes(s.k)) out.kind = s.k;
    if (typeof s.e === "number" && Number.isFinite(s.e)) out.endPage = Math.floor(s.e);
    if (s.m === 1) out.startsMidPage = true;
    return out;
  });
}

// ---------------------------------------------------------------------------
// Filename template
// ---------------------------------------------------------------------------

export function sanitize(str: string): string {
  return str.replace(/[/\\?%*:|"<>]/g, "_").replace(/\s+/g, " ").trim();
}

/** The file name a row extracts to. `chapter` is the row's mark ("01.2",
 * "Annex-B"); a number is padded to two digits, as it always was. */
export function buildFilename(
  template: string,
  chapter: number | string,
  bookName: string,
  title: string,
  start: number,
  end: number,
): string {
  const safeTitle = sanitize(title);
  const mark = typeof chapter === "number" ? String(chapter).padStart(2, "0") : sanitize(chapter);
  return (
    template
      .replace(/{chapter-name}/gi, safeTitle)
      .replace(/{title}/gi, safeTitle)
      .replace(/{chapter}/gi, mark)
      .replace(/{book}/gi, sanitize(bookName))
      .replace(/{start}/gi, String(start))
      .replace(/{end}/gi, String(end)) + ".pdf"
  );
}
