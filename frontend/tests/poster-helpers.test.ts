import { describe, expect, it } from "vitest";
import { buildPosterChanges, departmentsOf, filterPosters, kb, moveId } from "../lib/poster-helpers";
import { poster, posters } from "./fixtures";

const form = (overrides: Record<string, string> = {}) => ({ title: "A poster", authors: "A. Author", department: "", abstract: "", page: "", ...overrides });

describe("kb", () => {
  it("formats sizes", () => {
    expect(kb(10)).toBe("1 KB");
    expect(kb(204800)).toBe("200 KB");
    expect(kb(3 * 1024 * 1024)).toBe("3.0 MB");
  });
});

describe("filterPosters and departmentsOf", () => {
  const list = [
    poster({ id: "a", position: 1, title: "Zeta", department: "Physics", page: 3, filename: "z.png" }),
    poster({ id: "b", position: 2, title: "Alpha", department: "Chemistry", page: null, authors: "Rahman" }),
    poster({ id: "c", position: 3, title: "Mid", department: "Physics", page: 1 }),
  ];

  it("lists departments once, sorted", () => {
    expect(departmentsOf([...list, poster({ id: "d", department: "  " })])).toEqual(["Chemistry", "Physics"]);
  });

  it("keeps book order by default and searches title, author, department and file", () => {
    expect(filterPosters(list, { query: "", department: "", sort: "order" }).map((p) => p.id)).toEqual(["a", "b", "c"]);
    expect(filterPosters(list, { query: "rahman", department: "", sort: "order" }).map((p) => p.id)).toEqual(["b"]);
    expect(filterPosters(list, { query: "z.png", department: "", sort: "order" }).map((p) => p.id)).toEqual(["a"]);
    expect(filterPosters(list, { query: "", department: "Physics", sort: "order" }).map((p) => p.id)).toEqual(["a", "c"]);
  });

  it("sorts by title and by poster number with blanks last", () => {
    expect(filterPosters(list, { query: "", department: "", sort: "title" }).map((p) => p.title)).toEqual(["Alpha", "Mid", "Zeta"]);
    expect(filterPosters(list, { query: "", department: "", sort: "page" }).map((p) => p.id)).toEqual(["c", "a", "b"]);
  });
});

describe("buildPosterChanges", () => {
  const target = poster({ id: "a", title: "Old", authors: "A", department: "Physics", abstract: "x", page: 4 });

  it("sends only what changed", () => {
    expect(buildPosterChanges(form({ title: "Old", authors: "A", department: "Physics", abstract: "x", page: "4" }), target)).toEqual({ changes: {} });
    expect(buildPosterChanges(form({ title: " New ", authors: "A", department: "Physics", abstract: "x", page: "4" }), target)).toEqual({ changes: { title: "New" } });
  });

  it("clears and sets the poster number", () => {
    expect(buildPosterChanges(form({ title: "Old", authors: "A", department: "Physics", abstract: "x", page: "" }), target)).toEqual({ changes: { page: null } });
    expect(buildPosterChanges(form({ title: "Old", authors: "A", department: "Physics", abstract: "x", page: "12" }), target)).toEqual({ changes: { page: 12 } });
  });

  it("rejects empty required fields and bad numbers", () => {
    expect("error" in buildPosterChanges(form({ title: "  " }), target)).toBe(true);
    expect("error" in buildPosterChanges(form({ authors: "" }), target)).toBe(true);
    for (const page of ["abc", "0", "1.5", "-2", "100001"]) expect("error" in buildPosterChanges(form({ page }), target)).toBe(true);
  });
});

describe("moveId", () => {
  const ids = ["a", "b", "c", "d"];
  it("moves an id to a new place", () => {
    expect(moveId(ids, "a", 2)).toEqual(["b", "c", "a", "d"]);
    expect(moveId(ids, "d", 0)).toEqual(["d", "a", "b", "c"]);
  });
  it("does nothing for no-ops and bad input", () => {
    expect(moveId(ids, "b", 1)).toBeNull();
    expect(moveId(ids, "x", 0)).toBeNull();
    expect(moveId(ids, "a", 4)).toBeNull();
    expect(moveId(ids, "a", -1)).toBeNull();
    expect(ids).toEqual(["a", "b", "c", "d"]);
  });
  it("works on posters()", () => {
    expect(moveId(posters(3).map((p) => p.id), "p3", 0)).toEqual(["p3", "p1", "p2"]);
  });
});
