import { describe, expect, it } from "vitest";
import { dropHasFolder, filesFromFolderInput, isPaperFile, isSystemFile, naturalCompare, pathInside, planFolderUpload, readDroppedEntries } from "../lib/paper-folder";
import type { FolderFile } from "../lib/paper-folder";

const item = (path: string): FolderFile => ({ file: { name: path.split("/").pop() } as File, path });

describe("naturalCompare", () => {
  it("orders numbers the way people count", () => {
    const names = ["Paper 10.pdf", "Paper 2.pdf", "paper 1.pdf", "Paper 1a.docx"];
    expect([...names].sort(naturalCompare)).toEqual(["paper 1.pdf", "Paper 1a.docx", "Paper 2.pdf", "Paper 10.pdf"]);
  });

  it("keeps each folder together, with a folder's own files before its subfolders", () => {
    const paths = ["Papers/Session 10/a.pdf", "Papers/Session 2/b.pdf", "Papers/keynote.pdf", "Papers/Session 2/a.pdf"];
    expect([...paths].sort(naturalCompare)).toEqual(["Papers/keynote.pdf", "Papers/Session 2/a.pdf", "Papers/Session 2/b.pdf", "Papers/Session 10/a.pdf"]);
  });
});

describe("file kinds", () => {
  it("recognises papers whatever the case of the extension", () => {
    expect(["a.pdf", "B.PDF", "c.docx", "D.Docx"].every(isPaperFile)).toBe(true);
    expect(["a.doc", "b.txt", "c.pdf.zip", "d"].some(isPaperFile)).toBe(false);
  });

  it("treats hidden, lock and Windows/macOS system files as system files", () => {
    expect(["Thumbs.db", "desktop.ini", ".DS_Store", "~$paper.docx", "x.tmp"].every(isSystemFile)).toBe(true);
    expect(isSystemFile("paper.docx")).toBe(false);
  });
});

describe("planFolderUpload", () => {
  const found = [
    item("Session papers/Paper 10 - traffic.pdf"),
    item("Session papers/Paper 2 - solar.docx"),
    item("Session papers/Paper 1 - irrigation.pdf"),
    item("Session papers/notes.txt"),
    item("Session papers/cover.png"),
    item("Session papers/Thumbs.db"),
    item("Session papers/~$Paper 2 - solar.docx"),
    item("Session papers/.hidden/secret.pdf"),
    item("Session papers/Day 2/Paper 11 - air.PDF"),
  ];
  const plan = planFolderUpload(found);

  it("keeps only PDF and DOCX papers, in natural order, folder by folder", () => {
    expect(plan.papers.map((p) => pathInside(plan, p))).toEqual([
      "Paper 1 - irrigation.pdf",
      "Paper 2 - solar.docx",
      "Paper 10 - traffic.pdf",
      "Day 2/Paper 11 - air.PDF",
    ]);
  });

  it("lists other files by name and only counts system files", () => {
    expect(plan.skipped.map((p) => pathInside(plan, p))).toEqual(["cover.png", "notes.txt"]);
    expect(plan.systemFiles).toBe(3);
  });

  it("names the folder, several folders, or falls back for loose files", () => {
    expect(plan.name).toBe("Session papers");
    expect(planFolderUpload([item("A/x.pdf"), item("B/y.pdf")]).name).toBe("2 folders");
    expect(planFolderUpload([item("x.pdf")], "the dropped files").name).toBe("the dropped files");
    expect(planFolderUpload([]).papers).toEqual([]);
  });

  it("reads paths from a folder picker", () => {
    const picked = filesFromFolderInput([{ name: "a.pdf", webkitRelativePath: "Papers/a.pdf" } as File, { name: "b.pdf", webkitRelativePath: "" } as File]);
    expect(picked.map((p) => p.path)).toEqual(["Papers/a.pdf", "b.pdf"]);
  });
});

describe("folders dropped onto the page", () => {
  // Minimal stand-ins for the browser's FileSystemEntry objects.
  const fileEntry = (fullPath: string) =>
    ({ isFile: true, isDirectory: false, fullPath, file: (ok: (f: File) => void) => ok({ name: fullPath.split("/").pop() } as File) }) as unknown as FileSystemEntry;
  const dirEntry = (fullPath: string, children: FileSystemEntry[], batchSize = 2) =>
    ({
      isFile: false,
      isDirectory: true,
      fullPath,
      createReader: () => {
        let offset = 0;
        // Hands the children out in small batches, then an empty batch, like real browsers do.
        return { readEntries: (ok: (e: FileSystemEntry[]) => void) => { ok(children.slice(offset, offset + batchSize)); offset += batchSize; } };
      },
    }) as unknown as FileSystemEntry;

  it("reads every file in nested folders, across several readEntries batches", async () => {
    const tree = dirEntry("/Papers", [
      fileEntry("/Papers/Paper 2.pdf"),
      fileEntry("/Papers/Paper 10.pdf"),
      fileEntry("/Papers/notes.txt"),
      dirEntry("/Papers/Day 2", [fileEntry("/Papers/Day 2/Paper 11.docx"), fileEntry("/Papers/Day 2/Thumbs.db")]),
      fileEntry("/Papers/Paper 1.pdf"),
    ]);
    const found = await readDroppedEntries([tree]);
    expect(found.map((f) => f.path).sort()).toEqual(
      ["Papers/Day 2/Paper 11.docx", "Papers/Day 2/Thumbs.db", "Papers/Paper 1.pdf", "Papers/Paper 10.pdf", "Papers/Paper 2.pdf", "Papers/notes.txt"].sort(),
    );
    const plan = planFolderUpload(found);
    expect(plan.name).toBe("Papers");
    expect(plan.papers.map((p) => pathInside(plan, p))).toEqual(["Paper 1.pdf", "Paper 2.pdf", "Paper 10.pdf", "Day 2/Paper 11.docx"]);
    expect(plan.skipped.map((p) => pathInside(plan, p))).toEqual(["notes.txt"]);
    expect(plan.systemFiles).toBe(1);
  });

  it("tells a folder drop from loose files", () => {
    const items = (entries: Array<{ isDirectory: boolean } | null>) =>
      entries.map((entry) => ({ kind: "file", webkitGetAsEntry: () => entry })) as unknown as DataTransferItemList;
    expect(dropHasFolder(items([{ isDirectory: false }, { isDirectory: true }]))).toBe(true);
    expect(dropHasFolder(items([{ isDirectory: false }, null]))).toBe(false);
    expect(dropHasFolder(null)).toBe(false);
  });
});
