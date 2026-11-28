// Section kinds for PDF Studio's structure, and what each row is called.
//
// Top-level rows are front matter (cover, contents, preface…), chapters,
// annexes or back matter (bibliography, index…). Only chapters take a chapter
// number, so a book with a cover and a contents page still starts at chapter 1;
// annexes are counted on their own (Annex 1, 2…, or the letter the title
// carries). Any row can also be a Section (a numbered part of a chapter: 1.1,
// 1.2) or an Excerpt (a page or a few inside another section, wanted as a file
// of its own). A nested row with no kind of its own is part of its parent and
// takes the parent's kind and file-name mark, as it always has.
//
// Pure: no pdf.js, so the numbering is unit-tested (scripts/test-pdf-sections.mjs).

export type SectionKind = "front" | "chapter" | "section" | "excerpt" | "annex" | "back";

export const SECTION_KINDS: { value: SectionKind; label: string; short: string; help: string }[] = [
  { value: "front", label: "Front matter", short: "Front", help: "Cover, contents, preface: not numbered." },
  { value: "chapter", label: "Chapter", short: "Chapter", help: "Numbered 1, 2, 3…" },
  { value: "section", label: "Section", short: "Section", help: "A part of a chapter, numbered inside it (1.1, 1.2)." },
  {
    value: "excerpt",
    label: "Excerpt",
    short: "Excerpt",
    help: "A page or a few inside another section, as a file of its own. It has its own last page and doesn't end the section around it.",
  },
  { value: "annex", label: "Annex", short: "Annex", help: "An annex or appendix, counted on its own (Annex 1, 2… or its own letter)." },
  { value: "back", label: "Back matter", short: "Back", help: "Bibliography, index, notes: not numbered." },
];

/** Kinds a nested row can take; it may also have none (part of its parent). */
export const NESTED_KINDS: SectionKind[] = ["section", "excerpt"];

/** Front matter when the title starts with one of these ("Preface to the Third Edition"). */
const FRONT =
  /^(title page|half[- ]title|copyright|dedication|(table of )?contents\b|preface|foreword|prologue|acknowledge?ments?|about this book|list of (figures|tables|illustrations|abbreviations))/i;
/** Back matter when the title starts with one of these. */
const BACK =
  /^(bibliography|works cited|further reading|glossary|endnotes|afterword|epilogue|about the authors?|colophon)/i;
/** An annex or appendix ("Appendix A", "Annexes"), but not "Annexation". */
const ANNEX = /^(appendi(x|xes|ces)|annex(es)?)\b/i;
/** The mark an annex's title carries: "Annex B", "Appendix 3", "Appendix IV". */
const ANNEX_MARK = /^(?:appendix|annex)\s+(\d+|[ivxlc]+|[a-z])\b/i;
/** Words that are a section only as the whole title: "Notes" is back matter,
 * "Notes on Method" a chapter. */
const FRONT_EXACT = /^(cover|front cover|title|imprint|epigraph|abstract|abbreviations|toc)$/i;
const BACK_EXACT = /^(back cover|notes|references|sources)$/i;
/** "Index" means a contents page in many languages (indice, índice, Inhalt):
 * front matter before the first chapter, back matter after it. */
const EITHER = /^(index|indice|índice|indici|inhalt|inhaltsverzeichnis|sommaire|innehåll)( of .*)?$/i;

const ROMAN = "M{0,4}(CM|CD|D?C{0,3})(XC|XL|L?X{0,3})(IX|IV|V?I{0,3})";
/** A leading number: "1 ", "2.", "iv)" or "IV:" (a roman one needs its
 * punctuation, so "Mix" stays a word). */
const LEADING_NUMBER = new RegExp(`^(\\d+(\\.\\d+)*[.):]?\\s+|(?=[MDCLXVI])${ROMAN}[.):]\\s*)`, "i");

/** The title without a leading number and trailing punctuation, so "1 Preface"
 * still reads as a preface and "Notes." as notes. */
function bareTitle(title: string): string {
  return title.trim().replace(LEADING_NUMBER, "").replace(/[\s.:;]+$/, "");
}

/** The kind a title suggests for a top-level row, given whether a chapter has
 * already appeared. Never Section or Excerpt: those are the user's call. */
export function guessSectionKind(title: string, afterChapter: boolean): SectionKind {
  const t = bareTitle(title);
  if (FRONT.test(t) || FRONT_EXACT.test(t)) return "front";
  if (ANNEX.test(t)) return "annex";
  if (BACK.test(t) || BACK_EXACT.test(t)) return "back";
  if (EITHER.test(t)) return afterChapter ? "back" : "front";
  return "chapter";
}

/** The letter or number an annex's title carries ("Annex B" → "B"), or null. */
export function annexMarkOf(title: string): string | null {
  const m = ANNEX_MARK.exec(bareTitle(title));
  if (!m) return null;
  return /^\d+$/.test(m[1]) ? m[1] : m[1].toUpperCase();
}

export interface SectionRow {
  title: string;
  level: number;
  /** The user's choice; absent means guess from the title (top-level rows)
   * or part of the parent (nested rows). */
  kind?: SectionKind;
}

export interface NumberedSection {
  /** The row's kind; a nested row with none of its own takes its parent's. */
  kind: SectionKind;
  /** Whether the row is a section of its own (top-level, or nested with a
   * kind), rather than part of its parent. */
  own: boolean;
  /** The chapter the row belongs to (1-based), or 0 outside chapters. */
  chapterNum: number;
  /** What `{chapter}` becomes in a file name: "01" for chapter 1, "00" for
   * front and back matter, "01.2" for a section, "01x1" for an excerpt in
   * chapter 1, "Annex-B" for an annex. */
  mark: string;
  /** A short name for the editor: "Ch. 1", "1.2", "Annex B", "Front"… */
  label: string;
}

const pad2 = (n: number | string) => String(n).padStart(2, "0");

interface Numbered extends NumberedSection {
  /** The printed number sections inside it build on ("1", "1.2", "B"), if any. */
  num?: string;
}

/**
 * Resolve each row's kind, number and file-name mark, in document order.
 *
 * - Top-level rows take their own kind (or the guess). Chapters count 1, 2…;
 *   annexes count on their own; front and back matter are "00".
 * - A Section is numbered inside the nearest numbered row around it (its
 *   parent chain, or for a top-level section the last chapter or annex): 1.1,
 *   1.2, then 1.2.1. With no numbered row around it (front matter) it has no
 *   number and takes the mark of the row it sits in.
 * - An Excerpt is named after the row it sits in plus "x" and a count, so
 *   "01x1" sorts beside chapter 1's files.
 * - A nested row with no kind is part of its parent, as before.
 */
export function numberSections(rows: SectionRow[]): NumberedSection[] {
  let chapters = 0;
  let annexes = 0;
  const counts = new Map<string, number>();
  const next = (key: string) => {
    const n = (counts.get(key) ?? 0) + 1;
    counts.set(key, n);
    return n;
  };
  // stack[l] = the row currently open at level l.
  const stack: Numbered[] = [];
  // The last top-level row that isn't an excerpt (what an excerpt sits in),
  // and the last top-level chapter or annex (what a top-level section is in).
  let lastTop: Numbered | null = null;
  let lastNumberedTop: Numbered | null = null;
  let maxAllowed = 0;

  const section = (container: Numbered | null): Numbered => {
    const host = container;
    if (host?.num != null) {
      const k = next(`s:${host.mark}`);
      return {
        kind: "section",
        own: true,
        chapterNum: host.chapterNum,
        mark: `${host.mark}.${k}`,
        label: `${host.num}.${k}`,
        num: `${host.num}.${k}`,
      };
    }
    return { kind: "section", own: true, chapterNum: host?.chapterNum ?? 0, mark: host?.mark ?? "00", label: "Section" };
  };
  const excerpt = (container: Numbered | null): Numbered => {
    const mark = container?.mark ?? "00";
    return {
      kind: "excerpt",
      own: true,
      chapterNum: container?.chapterNum ?? 0,
      mark: `${mark}x${next(`x:${mark}`)}`,
      label: "Excerpt",
    };
  };

  return rows.map((row) => {
    // Same clamp as nestFlat: the first row is top-level, no jump deeper than +1.
    const level = Math.max(0, Math.min(row.level, maxAllowed));
    maxAllowed = level + 1;
    stack.length = level;
    let out: Numbered;

    if (level === 0) {
      const kind = row.kind ?? guessSectionKind(row.title, chapters > 0);
      if (kind === "chapter") {
        const n = ++chapters;
        out = { kind, own: true, chapterNum: n, mark: pad2(n), label: `Ch. ${n}`, num: String(n) };
      } else if (kind === "annex") {
        const own = annexMarkOf(row.title) ?? String(++annexes);
        if (/^\d+$/.test(own)) annexes = Math.max(annexes, Number(own));
        const shown = /^\d+$/.test(own) ? String(Number(own)) : own;
        out = {
          kind,
          own: true,
          chapterNum: 0,
          mark: `Annex-${/^\d+$/.test(own) ? pad2(own) : own}`,
          label: `Annex ${shown}`,
          num: shown,
        };
      } else if (kind === "section") {
        out = section(lastNumberedTop);
      } else if (kind === "excerpt") {
        out = excerpt(lastTop);
      } else {
        out = { kind, own: true, chapterNum: 0, mark: "00", label: kind === "front" ? "Front" : "Back" };
      }
      if (kind !== "excerpt") lastTop = out;
      if (kind === "chapter" || kind === "annex") lastNumberedTop = out;
      if (kind === "front" || kind === "back") lastNumberedTop = null;
    } else {
      const parent = stack[level - 1];
      if (row.kind === "section") {
        let host: Numbered | null = null;
        for (let l = level - 1; l >= 0 && !host; l--) if (stack[l].num != null) host = stack[l];
        out = host ? section(host) : section(parent);
      } else if (row.kind === "excerpt") {
        out = excerpt(parent);
      } else {
        // Part of its parent: same kind, chapter and mark; sections inside it
        // number on from the parent's number.
        out = { ...parent, own: false };
      }
    }
    stack.push(out);
    return out;
  }).map(({ kind, own, chapterNum, mark, label }) => ({ kind, own, chapterNum, mark, label }));
}
