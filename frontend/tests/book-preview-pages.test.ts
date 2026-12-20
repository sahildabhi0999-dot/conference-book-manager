import { describe, expect, it } from "vitest";
import { paperTitle, parseCommittee } from "../lib/book-preview-pages";
import type { ResearchPaper } from "../lib/admin-api";

describe("parseCommittee", () => {
  it("groups entries under headings", () => {
    const groups = parseCommittee("# Chairs\nDr. A | Chair\nDr. B");
    expect(groups).toHaveLength(1);
    expect(groups[0].heading).toBe("Chairs");
    expect(groups[0].entries).toEqual([{ name: "Dr. A", role: "Chair" }, { name: "Dr. B", role: "" }]);
  });
});

describe("paperTitle", () => {
  const paper = (reviewed: string | null, extracted: string | null, file = "my_file-name.pdf") =>
    ({ original_filename: file, reviewed_metadata: reviewed ? { title: reviewed } : null, extracted_metadata: extracted ? { title: extracted } : null }) as unknown as ResearchPaper;

  it("prefers the reviewed title, then the extracted one, then the file name", () => {
    expect(paperTitle(paper("Reviewed", "Extracted"))).toBe("Reviewed");
    expect(paperTitle(paper(null, "Extracted"))).toBe("Extracted");
    expect(paperTitle(paper(null, null)).toLowerCase()).toContain("my");
  });
});
