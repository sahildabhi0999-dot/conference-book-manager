import type { FrontMatterAsset, FrontMatterContent } from "./admin-api";

/** Pure helpers for the Front matter editor: committee and preface parsing, ISBN checks, and the "Import from Word" review logic. */

export type FrontMatterSectionKey = "meta" | "cover" | "title" | "committee" | "preface" | "contents";

export type NavItem = {
  k: FrontMatterSectionKey;
  t: string;
  pg: string;
  s: string;
  g?: string;
};

export const NAV_ITEMS: NavItem[] = [
  { k: "meta", t: "Book metadata", pg: "", s: "Shared details. Import from Word", g: "Book information" },
  { k: "cover", t: "Cover", pg: "", s: "Typographic cover, no page number", g: "In the book, fixed order" },
  { k: "title", t: "Title page", pg: "i", s: "Conference title and edition" },
  { k: "committee", t: "Committee", pg: "ii–iii", s: "Organizing and programme committees" },
  { k: "preface", t: "Preface", pg: "iv–v", s: "Two pages, written by the editors" },
  { k: "contents", t: "Table of contents", pg: "vi–vii", s: "Heading and entry titles are editable" },
];

export function isbnOK(v: string): boolean {
  const trimmed = v.trim();
  if (!trimmed) return true;
  return /^(97[89][- ]?)?\d[\d- ]{8,15}[\dXx]$/.test(trimmed) || /^\d{4}-\d{3}[\dXx]$/.test(trimmed);
}

export function prefaceSplit(text: string): [string[], string[]] {
  const paras = text.split(/\n\s*\n/).map((s) => s.trim()).filter(Boolean);
  const a: string[] = [];
  const b: string[] = [];
  let n = 0;
  paras.forEach((p) => {
    if (n < 1700 || !a.length) {
      a.push(p);
      n += p.length;
    } else {
      b.push(p);
    }
  });
  return [a, b];
}

export type CommitteeGroup = {
  header: string;
  people: { name: string; role: string }[];
};

export function parseCommittee(text: string): CommitteeGroup[] {
  const groups: CommitteeGroup[] = [];
  const lines = text.split("\n");
  lines.forEach((l) => {
    const trimmed = l.trim();
    if (!trimmed) return;
    if (trimmed.startsWith("#")) {
      groups.push({ header: trimmed.replace(/^#+\s*/, ""), people: [] });
    } else {
      if (!groups.length) groups.push({ header: "", people: [] });
      // Everything after the first "|" is the role, exactly as the PDF reads it (parse_committee in poster_book_pdf.py).
      const [first, ...rest] = trimmed.split("|");
      const name = first.trim();
      const role = rest.join("|").trim();
      if (name) {
        groups[groups.length - 1].people.push({ name, role });
      }
    }
  });
  return groups;
}

export type ImportSection = "cover" | "title" | "committee" | "preface";

export type ImportResult = {
  section: string;
  metadata: Record<string, string>;
  content: Record<string, string>;
  warnings: string[];
  assets: FrontMatterAsset[];
};

export type ImportItem = {
  g: ImportSection;
  k: string;
  label: string;
  src: string;
  type: "line" | "area" | "big";
  imp: string;
  cur: string;
  state: "new" | "conflict" | "same";
  apply: boolean;
};

export const IMP_GROUPS: Record<ImportSection, string> = {
  cover: "Cover",
  title: "Title page",
  committee: "Committee",
  preface: "Preface",
};

export const IMPORT_FIELDS: Record<ImportSection, { k: string; label: string; type: "line" | "area" | "big" }[]> = {
  cover: [
    { k: "title", label: "Title", type: "area" },
    { k: "year", label: "Edition year", type: "line" },
    { k: "org", label: "Organization", type: "line" },
  ],
  title: [
    { k: "pre", label: "Opening line", type: "line" },
    { k: "title", label: "Title", type: "area" },
    { k: "year", label: "Year", type: "line" },
    { k: "by", label: "Editors line", type: "line" },
    { k: "org", label: "Organization", type: "area" },
  ],
  committee: [
    { k: "org", label: "Organizing committee", type: "big" },
    { k: "tpc", label: "Technical programme committee", type: "area" },
  ],
  preface: [{ k: "text", label: "Preface text", type: "big" }],
};

export const clone = <T,>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

export function currentValue(fm: FrontMatterContent, section: ImportSection, key: string): string {
  if (section === "committee") return key === "org" ? fm.org.text : fm.tpc.text;
  if (section === "preface") return fm.preface.text;
  return (fm[section] as unknown as Record<string, string>)[key] ?? "";
}

export function withValue(fm: FrontMatterContent, section: ImportSection, key: string, value: string): FrontMatterContent {
  if (section === "committee") return key === "org" ? { ...fm, org: { text: value } } : { ...fm, tpc: { text: value } };
  if (section === "preface") return { ...fm, preface: { text: value } };
  return { ...fm, [section]: { ...(fm[section] as unknown as Record<string, string>), [key]: value } } as FrontMatterContent;
}

export function buildImportItems(
  section: ImportSection,
  content: Record<string, string>,
  before: FrontMatterContent,
  fileName: string,
): ImportItem[] {
  return IMPORT_FIELDS[section]
    .filter((field) => (content[field.k] ?? "").trim() !== "")
    .map((field) => {
      const imp = content[field.k];
      const cur = currentValue(before, section, field.k);
      const state: ImportItem["state"] = !cur.trim() ? "new" : cur.trim() === imp.trim() ? "same" : "conflict";
      return { g: section, k: field.k, label: field.label, src: fileName, type: field.type, imp, cur, state, apply: state !== "same" };
    });
}

export const SECTION_KEYS: FrontMatterSectionKey[] = ["meta", "cover", "title", "committee", "preface", "contents"];

export function sectionFromParam(value: string | null): FrontMatterSectionKey {
  return SECTION_KEYS.includes(value as FrontMatterSectionKey) ? (value as FrontMatterSectionKey) : "meta";
}
