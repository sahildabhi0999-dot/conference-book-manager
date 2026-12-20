import type { BookPreview as BookPreviewData, ResearchPaper } from "./admin-api";

/** The page model of the research paper book preview, built from the saved papers and front matter. No UI code. */

export type Page = {
  label: string;
  kind: "cover" | "back-cover" | "title" | "contents" | "front-matter" | "paper";
  title: string;
  body: string;
  subtitle?: string;
  paper?: ResearchPaper;
  pdfPage?: number;
  pdfPageCount?: number;
  pdfError?: string;
};

export type CommitteeEntry = { name: string; role: string };
export type CommitteeGroup = { heading: string; entries: CommitteeEntry[] };

export function parseCommittee(text: string): CommitteeGroup[] {
  const groups: CommitteeGroup[] = [];
  for (const line of text.split(/\r?\n/).map((value) => value.trim())) {
    if (!line) continue;
    if (line.startsWith("#")) {
      groups.push({ heading: line.replace(/^#\s*/, ""), entries: [] });
      continue;
    }
    if (!groups.length) groups.push({ heading: "", entries: [] });
    const [name, ...role] = line.split("|");
    groups[groups.length - 1].entries.push({
      name: name.trim(),
      role: role.join("|").trim(),
    });
  }
  return groups.filter((group) => group.entries.length > 0);
}

export function paperTitle(paper: ResearchPaper): string {
  return (
    paper.reviewed_metadata?.title ||
    paper.extracted_metadata?.title ||
    paper.original_filename.replace(/\.[^.]+$/, "")
  );
}

export function makePages(data: BookPreviewData): Page[] {
  const frontMatter = data.front_matter.fm;
  const metadata = data.front_matter.meta;
  const titleDetails = [
    frontMatter.title.pre,
    frontMatter.title.by,
    frontMatter.title.org,
    data.front_matter.meta.publisher,
    data.front_matter.meta.venue,
    data.front_matter.meta.date,
    data.front_matter.meta.editors,
  ].filter(Boolean);
  const pages: Page[] = [
    {
      label: "Cover",
      kind: "cover",
      title: frontMatter.cover.title || data.conference.title,
      subtitle: frontMatter.title.pre || "Proceedings of",
      body: [
        metadata.publisher,
        metadata.venue,
        metadata.date,
        frontMatter.cover.year || String(data.conference.year),
        frontMatter.cover.org || data.conference.organization,
        metadata.isbn ? `ISBN ${metadata.isbn}` : "",
      ].filter(Boolean).join("\n"),
    },
    {
      label: "i",
      kind: "title",
      title: frontMatter.title.title || data.conference.title,
      body: [
        ...titleDetails,
        frontMatter.title.year || String(data.conference.year),
      ]
        .filter(Boolean)
        .join("\n"),
    },
  ];
  const frontMatterSections = [
    { label: "ii", title: "Organizing Committee", text: frontMatter.org.text },
    { label: "iii", title: "Technical Programme Committee", text: frontMatter.tpc.text },
    { label: "iv", title: "Preface", text: frontMatter.preface.text },
  ];
  for (const section of frontMatterSections) {
    if (section.text.trim()) {
      pages.push({
        label: section.label,
        kind: "front-matter",
        title: section.title,
        body: section.text,
      });
    }
  }
  pages.push({
    label: "v",
    kind: "contents",
    title: frontMatter.toc.heading || "Contents",
    body: "",
  });
  for (const paper of data.papers) {
    pages.push({
      label: String(paper.book_position + 1),
      kind: "paper",
      title: paperTitle(paper),
      body: "",
      paper,
    });
  }
  pages.push({
    label: "Back cover",
    kind: "back-cover",
    title: data.conference.title,
    body: [
      data.front_matter.meta.publisher,
      data.front_matter.meta.isbn ? `ISBN ${data.front_matter.meta.isbn}` : "",
      data.front_matter.meta.venue,
      data.front_matter.meta.date,
    ].filter(Boolean).join("\n"),
  });
  return pages;
}

export function expandPdfPages(
  pages: Page[],
  pdfPageCounts: Record<string, number>,
  pdfErrors: Record<string, string>,
): Page[] {
  return pages.flatMap((page) => {
    if (page.paper?.content_type !== "application/pdf") return [page];
    const pageCount = pdfPageCounts[page.paper.id];
    if (!pageCount) {
      return [{ ...page, pdfError: pdfErrors[page.paper.id] || "Preparing the original PDF…" }];
    }
    return Array.from({ length: pageCount }, (_, index) => ({
      ...page,
      pdfPage: index + 1,
      pdfPageCount: pageCount,
    }));
  });
}

export function pagePreviewText(page: Page): string {
  if (page.paper) {
    const paper = page.paper;
    const metadata = paper.reviewed_metadata ?? paper.extracted_metadata;
    return metadata?.abstract || metadata?.body_text || "";
  }
  return page.body;
}
