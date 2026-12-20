import { describe, expect, it } from "vitest";
import { buildPages, chunkText, MAX_PREFACE_PAGES, toRoman } from "../lib/poster-book-pages";
import { frontMatter, posters } from "./fixtures";

const kinds = (list: ReturnType<typeof buildPages>) => list.map((page) => page.k);

describe("toRoman and chunkText", () => {
  it("writes small roman numerals", () => {
    expect([1, 4, 6, 9, 12].map(toRoman)).toEqual(["i", "iv", "vi", "ix", "xii"]);
  });

  it("splits on paragraphs, never mid paragraph, and caps the count", () => {
    expect(chunkText("   ", 100)).toEqual([]);
    const parts = chunkText(Array.from({ length: 10 }, () => "x".repeat(60)).join("\n"), 150);
    expect(parts.length).toBeGreaterThan(1);
    expect(parts.every((part) => part.length <= 150)).toBe(true);
    // Each 80-character paragraph fills a chunk, so 100 paragraphs are capped at MAX_PREFACE_PAGES (60).
    expect(chunkText(Array.from({ length: 100 }, () => "y".repeat(80)).join("\n"), 100).length).toBe(MAX_PREFACE_PAGES);
  });
});

describe("buildPages", () => {
  it("makes a spread per poster: image on a left page, details on the right", () => {
    const list = buildPages(posters(3), frontMatter({ preface: { text: "Hello" } } as never));
    const first = kinds(list).indexOf("poster");
    expect(first % 2).toBe(1); // odd index = left-hand page
    expect(kinds(list).slice(first, first + 6)).toEqual(["poster", "info", "poster", "info", "poster", "info"]);
    expect(kinds(list)[0]).toBe("cover");
    expect(kinds(list).at(-1)).toBe("back");
    expect(list.length % 2).toBe(0);
  });

  it("adds a blank page only when the front matter ends on a right page", () => {
    // cover + title + contents = 3 pages (odd count): posters already start on index 3 (left)
    const odd = buildPages(posters(1), frontMatter());
    expect(kinds(odd)).toEqual(["cover", "title", "contents", "poster", "info", "back"]);
    const even = buildPages(posters(1), frontMatter({ org: { text: "# Chairs\nA | B" } } as never));
    expect(kinds(even)).toEqual(["cover", "title", "committee", "contents", "blank", "poster", "info", "back"]);
  });

  it("gives each committee list with text its own page, organizing committee first", () => {
    const both = buildPages(posters(1), frontMatter({ org: { text: "# Chairs\nA | B" }, tpc: { text: "Dr. X" } } as never));
    const committee = both.filter((page) => page.k === "committee");
    expect(committee.map((page) => (page.k === "committee" ? [page.section, page.label] : []))).toEqual([
      ["org", "ii"],
      ["tpc", "iii"],
    ]);
    const tpcOnly = buildPages(posters(1), frontMatter({ tpc: { text: "Dr. X" } } as never));
    expect(tpcOnly.filter((page) => page.k === "committee").map((page) => (page.k === "committee" ? page.section : ""))).toEqual(["tpc"]);
  });

  it("works without front matter", () => {
    expect(kinds(buildPages(posters(2), null))).toEqual(["cover", "poster", "info", "poster", "info", "back"]);
  });

  it("numbers front matter in roman and posters in book order, and lists them in the contents", () => {
    const list = buildPages(posters(2, (index) => ({ title: `T${index + 1}`, page: 99 })), frontMatter({ toc: { heading: "Contents", ovr: { "2": "Renamed" } } } as never));
    expect(list.filter((page) => page.k === "title" || page.k === "contents").map((page) => page.label)).toEqual(["i", "ii"]);
    const posterLabels = list.filter((page) => page.k === "poster" || page.k === "info").map((page) => page.label);
    expect(posterLabels).toEqual(["1", "2", "3", "4"]); // the CSV page column never changes folios
    const contents = list.find((page) => page.k === "contents");
    expect(contents && "items" in contents ? contents.items.map((item) => [item.title, item.label]) : []).toEqual([
      ["T1", "1"],
      ["Renamed", "3"],
    ]);
  });

  it("paginates the contents at 16 entries", () => {
    const list = buildPages(posters(20), frontMatter());
    expect(kinds(list).filter((kind) => kind === "contents")).toHaveLength(2);
  });
});
