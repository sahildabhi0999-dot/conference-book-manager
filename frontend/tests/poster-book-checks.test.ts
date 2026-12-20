import { describe, expect, it } from "vitest";
import { buildChecks, frontMatterChecks, numberingChecks, plural, rangeText } from "../lib/poster-book-checks";
import type { FrontMatterMetadata } from "../lib/admin-api";
import { frontMatter, posters } from "./fixtures";

const titles = (checks: { title: string }[]) => checks.map((check) => check.title);
const meta = { isbn: "978-3-16-148410-0" } as unknown as FrontMatterMetadata;

describe("helpers", () => {
  it("pluralises and shortens lists", () => {
    expect(plural(1, "poster")).toBe("1 poster");
    expect(plural(3, "poster")).toBe("3 posters");
    expect(rangeText([1, 2, 3])).toBe("1, 2, 3");
    expect(rangeText(Array.from({ length: 10 }, (_, i) => i + 1))).toBe("1, 2, 3, 4, 5, 6, 7, 8 and 2 more");
  });
});

describe("numberingChecks", () => {
  it("passes when poster numbers follow the sequence", () => {
    const checks = numberingChecks(posters(3, (i) => ({ page: i + 1 })));
    expect(checks.map((check) => check.tone)).toEqual(["ok"]);
  });

  it("notes posters without a number", () => {
    expect(titles(numberingChecks(posters(3)))).toContain("3 posters without a poster number");
  });

  it("warns about duplicates and numbers out of order, and notes gaps", () => {
    const checks = numberingChecks(posters(5, (i) => ({ page: [1, 2, 2, 5, 4][i] })));
    expect(titles(checks)).toEqual(
      expect.arrayContaining([
        "1 poster number used by more than one poster",
        "1 poster out of poster-number order",
        "Poster numbers skip 1 number",
      ]),
    );
    expect(checks.find((check) => check.title.includes("used by more"))?.tone).toBe("warn");
  });
});

describe("frontMatterChecks", () => {
  it("warns when the front matter could not be loaded", () => {
    expect(frontMatterChecks(posters(1), null, null)[0].tone).toBe("warn");
  });

  it("flags empty titles, skipped sections, stale overrides and a missing ISBN", () => {
    const fm = frontMatter({ cover: { title: "", year: "", org: "" }, title: { pre: "", title: "", year: "", by: "", org: "" }, toc: { heading: "C", ovr: { "9": "x" } } } as never);
    const found = titles(frontMatterChecks(posters(2), fm, { isbn: "" } as unknown as FrontMatterMetadata));
    expect(found).toEqual(
      expect.arrayContaining(["Cover title is empty", "Title page title is empty", "No committee page", "No preface", "No ISBN or ISSN"]),
    );
    expect(found.some((text) => text.includes("contents title override"))).toBe(true);
  });

  it("is quiet for a complete book", () => {
    const fm = frontMatter({ org: { text: "# A" }, preface: { text: "Hi" } } as never);
    expect(frontMatterChecks(posters(2), fm, meta)).toEqual([]);
  });

  it("buildChecks joins both lists", () => {
    expect(buildChecks(posters(1), null, null).length).toBeGreaterThan(1);
  });
});
