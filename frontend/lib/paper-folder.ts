/**
 * Adding a whole folder of papers: which files are papers, which are skipped, and in what order they go
 * into the book. Pure functions (tested in tests/paper-folder.test.ts) plus the browser-only reader for
 * folders dropped onto the page.
 */

export const PAPER_EXTENSIONS = [".pdf", ".docx"];

/** A file found in a chosen or dropped folder, with its path inside that folder ("Session 1/paper.pdf"). */
export type FolderFile = { file: File; path: string };

export type FolderPlan = {
  /** The folder's own name, or a short description when several folders were dropped together. */
  name: string;
  /** PDF and DOCX files, in the order they will be added to the book. */
  papers: FolderFile[];
  /** Other files the user may have expected to go in (shown by name). */
  skipped: FolderFile[];
  /** Hidden, temporary and system files left out without listing them (Thumbs.db, ~$lock files, .DS_Store). */
  systemFiles: number;
};

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

/** Natural order, as Windows Explorer shows names: "Paper 2" comes before "Paper 10", folder by folder. */
export function naturalCompare(a: string, b: string): number {
  const left = a.split("/");
  const right = b.split("/");
  for (let index = 0; index < Math.min(left.length, right.length); index += 1) {
    const leftIsFolder = index < left.length - 1;
    const rightIsFolder = index < right.length - 1;
    // Within one folder, its files come before its subfolders.
    if (leftIsFolder !== rightIsFolder) return leftIsFolder ? 1 : -1;
    const order = collator.compare(left[index], right[index]);
    if (order !== 0) return order;
  }
  return left.length - right.length;
}

export function isSystemFile(name: string): boolean {
  const lower = name.toLowerCase();
  return lower.startsWith(".") || lower.startsWith("~$") || lower === "thumbs.db" || lower === "desktop.ini" || lower.endsWith(".tmp");
}

export function isPaperFile(name: string): boolean {
  const lower = name.toLowerCase();
  return PAPER_EXTENSIONS.some((extension) => lower.endsWith(extension));
}

/** Splits what was found in a folder into papers (in book order), other files, and system files. */
export function planFolderUpload(found: FolderFile[], fallbackName = "the folder"): FolderPlan {
  const papers: FolderFile[] = [];
  const skipped: FolderFile[] = [];
  let systemFiles = 0;
  for (const item of found) {
    const name = item.path.split("/").pop() || item.file.name;
    const hidden = item.path.split("/").some((part) => part.startsWith(".") || part.startsWith("__MACOSX"));
    if (isSystemFile(name) || hidden) systemFiles += 1;
    else if (isPaperFile(name)) papers.push(item);
    else skipped.push(item);
  }
  papers.sort((a, b) => naturalCompare(a.path, b.path));
  skipped.sort((a, b) => naturalCompare(a.path, b.path));
  const nested = found.filter((item) => item.path.includes("/"));
  const roots = Array.from(new Set(nested.map((item) => item.path.split("/")[0])));
  const allInFolders = found.length > 0 && nested.length === found.length;
  const name = allInFolders && roots.length === 1 ? roots[0] : allInFolders && roots.length > 1 ? `${roots.length} folders` : fallbackName;
  return { name, papers, skipped, systemFiles };
}

/** Paths inside a folder, without the folder's own name ("Session 1/paper.pdf" rather than "Papers/Session 1/paper.pdf"). */
export function pathInside(plan: FolderPlan, item: FolderFile): string {
  const prefix = `${plan.name}/`;
  return item.path.startsWith(prefix) ? item.path.slice(prefix.length) : item.path;
}

/** Files chosen with a folder picker (<input webkitdirectory>), which carry their path in webkitRelativePath. */
export function filesFromFolderInput(files: FileList | File[]): FolderFile[] {
  return Array.from(files).map((file) => ({ file, path: file.webkitRelativePath || file.name }));
}

/** True when a drop contains at least one folder (files dropped on their own keep the normal upload). */
export function dropHasFolder(items: DataTransferItemList | null): boolean {
  if (!items) return false;
  return Array.from(items).some((item) => item.kind === "file" && item.webkitGetAsEntry?.()?.isDirectory);
}

/**
 * Reads everything inside folders dropped onto the page. The entries must be taken from the drop event
 * before anything is awaited, so the caller passes them in.
 */
export async function readDroppedEntries(entries: FileSystemEntry[]): Promise<FolderFile[]> {
  const found: FolderFile[] = [];
  const visit = async (entry: FileSystemEntry): Promise<void> => {
    if (entry.isFile) {
      const file = await new Promise<File>((resolve, reject) => (entry as FileSystemFileEntry).file(resolve, reject));
      found.push({ file, path: entry.fullPath.replace(/^\/+/, "") });
      return;
    }
    if (!entry.isDirectory) return;
    const reader = (entry as FileSystemDirectoryEntry).createReader();
    // readEntries returns the folder in batches (about 100 at a time) until it returns an empty batch.
    for (;;) {
      const batch = await new Promise<FileSystemEntry[]>((resolve, reject) => reader.readEntries(resolve, reject));
      if (batch.length === 0) break;
      for (const child of batch) await visit(child);
    }
  };
  for (const entry of entries) await visit(entry);
  return found;
}
