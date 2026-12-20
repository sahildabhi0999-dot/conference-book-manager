import { describe, expect, it } from "vitest";
import { activePage, BOOKS, isBookKey, pageLabel, parseUniversityPath } from "../lib/site-nav";

describe("parseUniversityPath", () => {
  it("returns nothing outside a conference", () => {
    expect(parseUniversityPath("/university")).toEqual({ conferenceId: null, book: null, rest: "", onBooks: false });
    expect(parseUniversityPath("/university/conferences")).toEqual({ conferenceId: null, book: null, rest: "", onBooks: false });
  });

  it("reads the conference, book and sub page", () => {
    expect(parseUniversityPath("/university/conferences/c1")).toMatchObject({ conferenceId: "c1", book: null, onBooks: false });
    expect(parseUniversityPath("/university/conferences/c1/books")).toMatchObject({ conferenceId: "c1", book: null, onBooks: true });
    expect(parseUniversityPath("/university/conferences/c1/books/poster")).toEqual({ conferenceId: "c1", book: "poster", rest: "", onBooks: true });
    expect(parseUniversityPath("/university/conferences/c1/books/research-paper/papers/p9/review")).toMatchObject({
      book: "research-paper",
      rest: "/papers/p9/review",
    });
  });

  it("decodes ids and ignores unknown books", () => {
    expect(parseUniversityPath("/university/conferences/a%20b/books/poster").conferenceId).toBe("a b");
    expect(parseUniversityPath("/university/conferences/c1/books/magazine").book).toBeNull();
  });
});

describe("activePage and pageLabel", () => {
  it("highlights the first tab for the book root and for paper review pages", () => {
    expect(activePage("poster", "").label).toBe("Posters");
    expect(activePage("research-paper", "/papers/p9/review").label).toBe("Papers");
  });

  it("matches a sub page by prefix", () => {
    expect(activePage("poster", "/preflight").label).toBe("Preflight");
    expect(activePage("poster", "/generate/extra").label).toBe("Generate Book");
  });

  it("labels the last breadcrumb", () => {
    expect(pageLabel("poster", "/structure")).toBe("Structure");
    expect(pageLabel("research-paper", "/papers/x/review")).toBe("Review paper");
    expect(pageLabel(null, "/structure")).toBeNull();
  });
});

describe("book list", () => {
  it("has unique paths per book and valid keys", () => {
    for (const book of Object.values(BOOKS)) {
      const paths = book.pages.map((page) => page.path);
      expect(new Set(paths).size).toBe(paths.length);
    }
    expect(isBookKey("poster")).toBe(true);
    expect(isBookKey("zine")).toBe(false);
  });
});
