import type { FrontMatterContent, Poster } from "../lib/admin-api";

export const poster = (overrides: Partial<Poster> & { id: string }): Poster =>
  ({
    position: 1,
    title: "A poster",
    authors: "A. Author",
    filename: "a.png",
    page: null,
    abstract: "",
    department: "",
    ...overrides,
  }) as unknown as Poster;

export const posters = (count: number, extra: (index: number) => Partial<Poster> = () => ({})): Poster[] =>
  Array.from({ length: count }, (_, index) =>
    poster({ id: `p${index + 1}`, position: index + 1, title: `Poster ${index + 1}`, filename: `p${index + 1}.png`, ...extra(index) }),
  );

export const frontMatter = (overrides: Partial<FrontMatterContent> = {}): FrontMatterContent =>
  ({
    cover: { title: "Cover", year: "2026", org: "Org" },
    title: { pre: "", title: "Title", year: "2026", by: "", org: "" },
    org: { text: "" },
    tpc: { text: "" },
    preface: { text: "" },
    toc: { heading: "Contents", ovr: {} },
    imported_sections: {},
    committee_image_enabled: false,
    ...overrides,
  }) as unknown as FrontMatterContent;
