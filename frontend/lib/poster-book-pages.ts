import type { FrontMatterContent, Poster } from "./admin-api";

/** One printed contents line. */
export type Entry = { n: number; title: string; label: string };

/** One physical page of the Poster Book, in print order. */
export type Page =
  | { k: "cover"; label: "" }
  | { k: "title"; label: string }
  | { k: "committee"; label: string; section: CommitteeSection } // one page per committee list, as in the PDF
  | { k: "preface"; label: string; text: string; part: number; parts: number }
  | { k: "contents"; label: string; items: Entry[]; part: number; parts: number }
  | { k: "poster"; label: string; poster: Poster; pos: number } // left page: the poster image
  | { k: "info"; label: string; poster: Poster; pos: number } // right page: details from the CSV
  | { k: "blank"; label: "" }
  | { k: "back"; label: "" };

/** "org": organizing committee, "tpc": technical programme committee. */
export type CommitteeSection = "org" | "tpc";

export const PREFACE_CHARS = 2300;
export const MAX_PREFACE_PAGES = 60; // keep equal to MAX_PREFACE_PAGES in backend/app/poster_book_pdf.py
export const CONTENTS_PER_PAGE = 16;

export function toRoman(value: number): string {
  const map: [number, string][] = [[10, "x"], [9, "ix"], [5, "v"], [4, "iv"], [1, "i"]];
  let rest = value;
  let out = "";
  for (const [size, text] of map) {
    while (rest >= size) {
      out += text;
      rest -= size;
    }
  }
  return out;
}

/** Split long text on paragraph boundaries so each piece fits on one page. */
export function chunkText(text: string, limit: number): string[] {
  const clean = text.trim();
  if (!clean) return [];
  const chunks: string[] = [];
  let current = "";
  for (const paragraph of clean.split(/\n{2,}|\n/)) {
    if (current && current.length + paragraph.length + 2 > limit) {
      chunks.push(current);
      current = "";
    }
    current = current ? `${current}\n\n${paragraph}` : paragraph;
  }
  if (current) chunks.push(current);
  return chunks.slice(0, MAX_PREFACE_PAGES);
}

/**
 * Builds the page sequence of a Poster Book from real posters and front matter. The preview and the
 * Structure screen both use this, so what is listed is exactly what is shown.
 */
export function buildPages(posters: Poster[], fm: FrontMatterContent | null): Page[] {
  const pages: Page[] = [{ k: "cover", label: "" }];
  let roman = 0;
  const nextRoman = () => toRoman(++roman);
  if (fm) {
    pages.push({ k: "title", label: nextRoman() });
    // Same rule as committee_sections() in backend/app/poster_book_pdf.py: each committee list with text gets its own page.
    // (The PDF adds a "continued" page only for a list too long to fit one page even in smaller type.)
    for (const section of ["org", "tpc"] as const) {
      if (fm[section].text.trim()) pages.push({ k: "committee", label: nextRoman(), section });
    }
    const prefaceParts = chunkText(fm.preface.text, PREFACE_CHARS);
    prefaceParts.forEach((text, index) =>
      pages.push({ k: "preface", label: nextRoman(), text, part: index + 1, parts: prefaceParts.length }),
    );
    // Each poster takes two pages (image, then information). Its printed number is the image page's number.
    const entries: Entry[] = posters.map((poster, index) => {
      const override = fm.toc.ovr[String(index + 1)];
      return { n: index + 1, title: override?.trim() ? override : poster.title, label: String(2 * index + 1) };
    });
    const parts = Math.max(1, Math.ceil(entries.length / CONTENTS_PER_PAGE));
    for (let part = 0; part < parts; part += 1) {
      pages.push({
        k: "contents",
        label: nextRoman(),
        items: entries.slice(part * CONTENTS_PER_PAGE, (part + 1) * CONTENTS_PER_PAGE),
        part: part + 1,
        parts,
      });
    }
  }
  // Posters open on a left-hand page: image on the left, information on the right.
  if (pages.length % 2 === 0) pages.push({ k: "blank", label: "" });
  posters.forEach((poster, index) => {
    pages.push({ k: "poster", poster, label: String(2 * index + 1), pos: index + 1 });
    pages.push({ k: "info", poster, label: String(2 * index + 2), pos: index + 1 });
  });
  pages.push({ k: "back", label: "" }); // lands on a left-hand page, alone
  return pages;
}
