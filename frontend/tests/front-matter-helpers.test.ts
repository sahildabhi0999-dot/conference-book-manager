import { describe, expect, it } from "vitest";
import { buildImportItems, clone, currentValue, isbnOK, parseCommittee, prefaceSplit, sectionFromParam, withValue } from "../lib/front-matter-helpers";
import { frontMatter } from "./fixtures";

describe("isbnOK", () => {
  it("accepts empty, ISBN-10/13 and ISSN forms", () => {
    for (const value of ["", "  ", "978-3-16-148410-0", "9783161484100", "0-306-40615-2", "2049-3630", "0378-595X"]) expect(isbnOK(value)).toBe(true);
  });
  it("rejects other text", () => {
    for (const value of ["abc", "12-34", "978-3-16"]) expect(isbnOK(value)).toBe(false);
  });
});

describe("parseCommittee", () => {
  it("groups people under # headings and splits name | role", () => {
    expect(parseCommittee("# Chairs\nDr. A | General Chair\nDr. B\n\n# Members\nDr. C | Member")).toEqual([
      { header: "Chairs", people: [{ name: "Dr. A", role: "General Chair" }, { name: "Dr. B", role: "" }] },
      { header: "Members", people: [{ name: "Dr. C", role: "Member" }] },
    ]);
  });
  it("creates an unnamed group for names before any heading", () => {
    expect(parseCommittee("Dr. A")).toEqual([{ header: "", people: [{ name: "Dr. A", role: "" }] }]);
    expect(parseCommittee("  \n")).toEqual([]);
  });
});

describe("prefaceSplit", () => {
  it("keeps short text on the first page", () => {
    expect(prefaceSplit("One.\n\nTwo.")).toEqual([["One.", "Two."], []]);
  });
  it("moves later paragraphs to the second page once the first is full", () => {
    const [first, second] = prefaceSplit(["a".repeat(1800), "b".repeat(100), "c".repeat(100)].join("\n\n"));
    expect(first).toHaveLength(1);
    expect(second).toHaveLength(2);
  });
});

describe("section param and import helpers", () => {
  it("falls back to the metadata section", () => {
    expect(sectionFromParam("cover")).toBe("cover");
    expect(sectionFromParam("nope")).toBe("meta");
    expect(sectionFromParam(null)).toBe("meta");
  });

  it("reads and writes values per section without mutating", () => {
    const fm = frontMatter();
    expect(currentValue(fm, "cover", "title")).toBe("Cover");
    const next = withValue(fm, "committee", "tpc", "Dr. X");
    expect(next.tpc.text).toBe("Dr. X");
    expect(fm.tpc.text).toBe("");
    expect(withValue(fm, "preface", "text", "Hi").preface.text).toBe("Hi");
    expect(withValue(fm, "title", "by", "Edited").title.by).toBe("Edited");
    expect(clone(fm)).toEqual(fm);
    expect(clone(fm)).not.toBe(fm);
  });

  it("offers only non-empty imported values and labels how each differs from the book", () => {
    const fm = frontMatter();
    const items = buildImportItems("cover", { title: "Imported", year: "2026", org: "  " }, fm, "f.docx");
    expect(items.map((item) => [item.k, item.state, item.apply])).toEqual([
      ["title", "conflict", true],
      ["year", "same", false],
    ]);
    const empty = buildImportItems("cover", { title: "", year: "", org: "" }, fm, "f.docx");
    expect(empty).toEqual([]);
  });

  it("marks an import into an empty field as new", () => {
    const items = buildImportItems("preface", { text: "New text" }, frontMatter(), "f.docx");
    expect(items[0]).toMatchObject({ state: "new", apply: true, cur: "" });
  });
});
