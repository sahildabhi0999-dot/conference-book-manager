/** Single source of truth for the university area's navigation (book tabs, jump menu, breadcrumbs). */
export type BookKey = "research-paper" | "poster";

export type NavPage = { label: string; path: string; hint: string };

export const BOOKS: Record<BookKey, { title: string; short: string; pages: NavPage[] }> = {
  "research-paper": {
    title: "Research Paper Book",
    short: "Research papers",
    pages: [
      { label: "Papers", path: "", hint: "Upload, review and order papers" },
      { label: "Book workspace", path: "/workspace", hint: "Arrange the book and check its pages" },
      { label: "Front matter", path: "/front-matter", hint: "Cover, title page, committee, preface, contents" },
      { label: "Formatting", path: "/formatting-template", hint: "Page template for every paper" },
      { label: "Preview", path: "/preview", hint: "Turn the pages of the book" },
      { label: "History", path: "/history", hint: "Recorded changes" },
      { label: "Generate Book", path: "/generate", hint: "Create the print-ready PDF" },
    ],
  },
  poster: {
    title: "Poster Book",
    short: "Posters",
    pages: [
      { label: "Posters", path: "", hint: "Import, review and delete posters" },
      { label: "Structure", path: "/structure", hint: "Page map and numbering checks" },
      { label: "Front matter", path: "/front-matter", hint: "Cover, title page, committee, preface, contents" },
      { label: "Formatting", path: "/formatting-template", hint: "Page template for poster pages" },
      { label: "Preflight", path: "/preflight", hint: "Readiness checks before printing" },
      { label: "Preview", path: "/preview", hint: "Turn the pages of the book" },
      { label: "History", path: "/history", hint: "Recorded changes" },
      { label: "Generate Book", path: "/generate", hint: "Create the print-ready PDF" },
    ],
  },
};

export const isBookKey = (value: string | undefined | null): value is BookKey => value === "research-paper" || value === "poster";

export const conferencePath = (conferenceId: string) => `/university/conferences/${encodeURIComponent(conferenceId)}`;
export const booksPath = (conferenceId: string) => `${conferencePath(conferenceId)}/books`;
export const bookPath = (conferenceId: string, book: BookKey) => `${booksPath(conferenceId)}/${book}`;

export type ParsedPath = { conferenceId: string | null; book: BookKey | null; rest: string; onBooks: boolean };

/** Reads the conference id, book and sub-page out of a /university/... pathname. */
export function parseUniversityPath(pathname: string): ParsedPath {
  const match = pathname.match(/^\/university\/conferences\/([^/]+)(\/.*)?$/);
  if (!match) return { conferenceId: null, book: null, rest: "", onBooks: false };
  const conferenceId = decodeURIComponent(match[1]);
  const tail = match[2] ?? "";
  const books = tail.match(/^\/books(?:\/([^/]+)(\/.*)?)?$/);
  if (!books) return { conferenceId, book: null, rest: tail, onBooks: false };
  return { conferenceId, book: isBookKey(books[1]) ? books[1] : null, rest: books[2] ?? "", onBooks: true };
}

/** The tab that should be highlighted for a sub-path of a book. */
export function activePage(book: BookKey, rest: string): NavPage {
  const pages = BOOKS[book].pages;
  const exact = pages.find((page) => page.path && (rest === page.path || rest.startsWith(`${page.path}/`)));
  return exact ?? pages[0];
}

/** Human labels for the last breadcrumb. */
export function pageLabel(book: BookKey | null, rest: string): string | null {
  if (!book) return null;
  if (/^\/papers\/[^/]+\/review/.test(rest)) return "Review paper";
  return rest ? activePage(book, rest).label : BOOKS[book].pages[0].label;
}
