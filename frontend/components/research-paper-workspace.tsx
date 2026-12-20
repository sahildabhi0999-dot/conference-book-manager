"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import type { ChangeEvent, DragEvent, KeyboardEvent } from "react";
import {
  deleteResearchPaper,
  errorMessage,
  listResearchPapers,
  processUploadedPaper,
  replaceResearchPaper,
  retryPaperExtraction,
  savePaperOrder,
  SESSION_KEY,
  uploadResearchPaper,
} from "../lib/admin-api";
import type { Conference, ResearchPaper } from "../lib/admin-api";
import { dropHasFolder, filesFromFolderInput, pathInside, planFolderUpload, readDroppedEntries } from "../lib/paper-folder";
import type { FolderPlan } from "../lib/paper-folder";
import { useUniversityIdentity } from "../lib/university-identity";
import { Button } from "@/components/ui/button";
import { useViewMode, ViewToggle } from "@/components/ui/view-toggle";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { Loading } from "@/components/ui/loading";
import { Label } from "@/components/ui/label";

type PendingUpload = {
  id: string;
  file: File;
  status: "queued" | "uploading" | "processing" | "failed";
  error?: string;
  /** Path inside a chosen folder ("Day 2/paper.pdf"); shown instead of the bare file name. */
  label?: string;
  /** Part of a folder upload (so stopping it can drop the papers still waiting). */
  batch?: boolean;
};

type UploadOutcome = { ok: boolean; error?: string; duplicateOf?: string };

/** A folder being added: what is done so far and what to report at the end. */
type FolderBatch = {
  name: string;
  total: number;
  done: number;
  added: number;
  failed: { name: string; error: string }[];
  duplicates: { name: string; of: string }[];
  skipped: string[];
  systemFiles: number;
  running: boolean;
  stopped: boolean;
};

const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;

function listNames(names: string[], limit = 6): string {
  const shown = names.slice(0, limit).join(", ");
  return names.length > limit ? `${shown} and ${names.length - limit} more` : shown;
}

type Props = {
  conference: Conference;
  conferenceId: string;
};

function displayTitle(paper: ResearchPaper): string {
  const title = paper.reviewed_metadata?.title ?? paper.extracted_metadata?.title;
  if (title?.trim()) return title;
  return paper.original_filename.replace(/\.[^.]+$/, "").replace(/[_-]+/g, " ").trim();
}

function metadataFor(paper: ResearchPaper) {
  return paper.reviewed_metadata ?? paper.extracted_metadata;
}

export function ResearchPaperWorkspace({ conference, conferenceId }: Props) {
  const [papers, setPapers] = useState<ResearchPaper[]>([]);
  const { canEdit, canDelete } = useUniversityIdentity();
  const [pending, setPending] = useState<PendingUpload[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [listError, setListError] = useState("");
  const [query, setQuery] = useState("");
  const [view, setView] = useViewMode("papers");
  const [statusFilter, setStatusFilter] = useState("");
  const [previewEmpty, setPreviewEmpty] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [uploadOpen, setUploadOpen] = useState(false);
  const [previewPaper, setPreviewPaper] = useState<ResearchPaper | null>(null);
  const [deletePaper, setDeletePaper] = useState<ResearchPaper | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [replacePaper, setReplacePaper] = useState<ResearchPaper | null>(null);
  const [replacing, setReplacing] = useState(false);
  const [replaceError, setReplaceError] = useState("");
  const [insertAfterPaper, setInsertAfterPaper] = useState<ResearchPaper | null>(null);
  const [inserting, setInserting] = useState(false);
  const [insertError, setInsertError] = useState("");
  const [reordering, setReordering] = useState(false);
  const [notice, setNotice] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);
  const replaceInputRef = useRef<HTMLInputElement>(null);
  const insertInputRef = useRef<HTMLInputElement>(null);
  const draggedPaperId = useRef<string | null>(null);
  const folderInputRef = useRef<HTMLInputElement>(null);
  const stopBatch = useRef(false);
  const [folderPlan, setFolderPlan] = useState<FolderPlan | null>(null);
  const [folderReading, setFolderReading] = useState(false);
  const [batch, setBatch] = useState<FolderBatch | null>(null);
  const batchRunning = Boolean(batch?.running);

  // A folder that was not confirmed is forgotten when the dialog closes.
  useEffect(() => {
    if (!uploadOpen) setFolderPlan(null);
  }, [uploadOpen]);

  // Leaving the page stops a folder upload part-way; ask first.
  useEffect(() => {
    if (!batchRunning) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [batchRunning]);

  const showNotice = useCallback((message: string) => {
    setNotice(message);
    window.setTimeout(() => setNotice(""), 3500);
  }, []);

  const loadPapers = useCallback(async () => {
    const token = window.sessionStorage.getItem(SESSION_KEY);
    if (!token) {
      setLoadError("Your university session is unavailable. Sign in again to continue.");
      setLoading(false);
      return;
    }
    setLoading(true);
    setLoadError("");
    try {
      setPapers(await listResearchPapers(conferenceId, token));
    } catch (error: unknown) {
      setLoadError(errorMessage(error));
    } finally {
      setLoading(false);
    }
  }, [conferenceId]);

  useEffect(() => {
    void loadPapers();
  }, [loadPapers]);

  // The pop-ups are shadcn dialogs: they trap focus, close on Escape and give focus back on their own.

  const processUpload = async (entry: PendingUpload, quiet = false): Promise<UploadOutcome> => {
    const token = window.sessionStorage.getItem(SESSION_KEY);
    if (!token) {
      const error = "Your session has expired. Sign in again.";
      setPending((current) =>
        current.map((item) =>
          item.id === entry.id
            ? { ...item, status: "failed", error }
            : item,
        ),
      );
      return { ok: false, error };
    }

    setPending((current) =>
      current.map((item) =>
        item.id === entry.id ? { ...item, status: "uploading", error: undefined } : item,
      ),
    );

    let uploaded: ResearchPaper;
    try {
      uploaded = await uploadResearchPaper(conferenceId, entry.file, token);
    } catch (error: unknown) {
      const message = errorMessage(error);
      setPending((current) =>
        current.map((item) =>
          item.id === entry.id ? { ...item, status: "failed", error: message } : item,
        ),
      );
      return { ok: false, error: message };
    }

    setPapers((current) => [...current.filter((item) => item.id !== uploaded.id), uploaded]);
    if (uploaded.duplicate_of && !quiet) {
      showNotice(
        `“${entry.file.name}” is identical to “${uploaded.duplicate_of.original_filename}”, which is already in this book. Delete one copy if it was uploaded twice by mistake.`,
      );
    }
    setPending((current) =>
      current.map((item) =>
        item.id === entry.id ? { ...item, status: "processing", error: undefined } : item,
      ),
    );

    try {
      const processed = await processUploadedPaper(conferenceId, uploaded.id, token);
      setPapers((current) => current.map((item) => (item.id === processed.id ? processed : item)));
    } catch (error: unknown) {
      setListError(errorMessage(error));
    } finally {
      setPending((current) => current.filter((item) => item.id !== entry.id));
    }
    return { ok: true, duplicateOf: uploaded.duplicate_of?.original_filename };
  };

  const acceptFiles = async (files: FileList | File[]) => {
    const entries: PendingUpload[] = Array.from(files).map((file) => ({
      id: crypto.randomUUID(),
      file,
      status: "queued",
    }));
    if (entries.length === 0) return;
    setPending((current) => [...current, ...entries]);
    for (const entry of entries) await processUpload(entry);
  };

  /** Adds every paper of a confirmed folder, one at a time so the book keeps the file-name order. */
  const addFolder = async (plan: FolderPlan) => {
    setFolderPlan(null);
    stopBatch.current = false;
    const entries: PendingUpload[] = plan.papers.map((item) => ({
      id: crypto.randomUUID(),
      file: item.file,
      label: pathInside(plan, item),
      status: "queued",
      batch: true,
    }));
    setBatch({
      name: plan.name,
      total: entries.length,
      done: 0,
      added: 0,
      failed: [],
      duplicates: [],
      skipped: plan.skipped.map((item) => pathInside(plan, item)),
      systemFiles: plan.systemFiles,
      running: true,
      stopped: false,
    });
    setPending((current) => [...current, ...entries]);
    for (const entry of entries) {
      if (stopBatch.current) break;
      const outcome = await processUpload(entry, true);
      const name = entry.label ?? entry.file.name;
      setBatch((current) =>
        current && {
          ...current,
          done: current.done + 1,
          added: current.added + (outcome.ok ? 1 : 0),
          failed: outcome.ok ? current.failed : [...current.failed, { name, error: outcome.error ?? "Not added" }],
          duplicates: outcome.duplicateOf ? [...current.duplicates, { name, of: outcome.duplicateOf }] : current.duplicates,
        },
      );
    }
    const stopped = stopBatch.current;
    if (stopped) setPending((current) => current.filter((item) => !(item.batch && item.status === "queued")));
    setBatch((current) => current && { ...current, running: false, stopped });
  };

  const onFolderChange = (event: ChangeEvent<HTMLInputElement>) => {
    const files = event.target.files;
    if (files && files.length > 0) setFolderPlan(planFolderUpload(filesFromFolderInput(files)));
    event.target.value = "";
  };

  const onFileChange = (event: ChangeEvent<HTMLInputElement>) => {
    if (event.target.files) void acceptFiles(event.target.files);
    event.target.value = "";
  };

  const onDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setDragging(false);
    if (dropHasFolder(event.dataTransfer.items)) {
      // Folder contents can only be read from entries taken during the drop event itself.
      const entries = Array.from(event.dataTransfer.items)
        .map((item) => item.webkitGetAsEntry())
        .filter((entry): entry is FileSystemEntry => Boolean(entry));
      setFolderReading(true);
      void readDroppedEntries(entries)
        .then((found) => setFolderPlan(planFolderUpload(found, "the dropped items")))
        .catch(() => setListError("The dropped folder could not be read. Use Choose a folder instead."))
        .finally(() => setFolderReading(false));
      return;
    }
    void acceptFiles(event.dataTransfer.files);
  };

  const removePaper = async () => {
    if (!deletePaper) return;
    const token = window.sessionStorage.getItem(SESSION_KEY);
    if (!token) {
      setListError("Your university session is unavailable. Sign in again to continue.");
      setDeletePaper(null);
      return;
    }
    setDeleting(true);
    setListError("");
    try {
      await deleteResearchPaper(conferenceId, deletePaper.id, token);
      setPapers((current) => current.filter((item) => item.id !== deletePaper.id));
      setDeletePaper(null);
      showNotice("Paper removed from this volume.");
    } catch (error: unknown) {
      setListError(errorMessage(error));
    } finally {
      setDeleting(false);
    }
  };

  const executeReplace = async (file: File) => {
    if (!replacePaper) return;
    const token = window.sessionStorage.getItem(SESSION_KEY);
    if (!token) {
      setReplaceError("Your session has expired. Sign in again.");
      return;
    }
    setReplacing(true);
    setReplaceError("");
    try {
      const updated = await replaceResearchPaper(conferenceId, replacePaper.id, file, token);
      setPapers((current) => current.map((item) => (item.id === updated.id ? updated : item)));
      setReplacePaper(null);
      showNotice(`“${file.name}” replaced successfully.`);
    } catch (error: unknown) {
      setReplaceError(errorMessage(error));
    } finally {
      setReplacing(false);
    }
  };

  const executeInsert = async (file: File) => {
    if (!insertAfterPaper) return;
    const token = window.sessionStorage.getItem(SESSION_KEY);
    if (!token) {
      setInsertError("Your session has expired. Sign in again.");
      return;
    }
    setInserting(true);
    setInsertError("");
    try {
      const uploaded = await uploadResearchPaper(conferenceId, file, token, {
        insertAfterId: insertAfterPaper.id,
      });
      const processed = await processUploadedPaper(conferenceId, uploaded.id, token);
      await loadPapers();
      setInsertAfterPaper(null);
      showNotice(`Paper inserted after “${displayTitle(insertAfterPaper)}”.`);
    } catch (error: unknown) {
      setInsertError(errorMessage(error));
    } finally {
      setInserting(false);
    }
  };

  const persistReorder = async (nextPapers: ResearchPaper[]) => {
    const token = window.sessionStorage.getItem(SESSION_KEY);
    if (!token) {
      showNotice("Sign in to save paper order.");
      return;
    }
    setReordering(true);
    setPapers(nextPapers);
    try {
      const ordered = await savePaperOrder(
        conferenceId,
        "research-paper",
        nextPapers.map((paper) => paper.id),
        token,
      );
      setPapers(ordered);
      showNotice("Paper order saved.");
    } catch (error: unknown) {
      showNotice(`Could not save paper order: ${errorMessage(error)}`);
      await loadPapers();
    } finally {
      setReordering(false);
    }
  };

  const movePaperStep = (paperId: string, direction: "up" | "down") => {
    const currentIndex = papers.findIndex((paper) => paper.id === paperId);
    if (currentIndex < 0) return;
    const targetIndex = direction === "up" ? currentIndex - 1 : currentIndex + 1;
    if (targetIndex < 0 || targetIndex >= papers.length) return;
    const reordered = [...papers];
    const [moved] = reordered.splice(currentIndex, 1);
    reordered.splice(targetIndex, 0, moved);
    void persistReorder(reordered);
  };

  const onDragStartItem = (paperId: string) => {
    draggedPaperId.current = paperId;
  };

  const onDropItem = (targetPaperId: string) => {
    const sourcePaperId = draggedPaperId.current;
    draggedPaperId.current = null;
    if (!sourcePaperId || sourcePaperId === targetPaperId) return;

    const fromIndex = papers.findIndex((paper) => paper.id === sourcePaperId);
    const toIndex = papers.findIndex((paper) => paper.id === targetPaperId);
    if (fromIndex < 0 || toIndex < 0 || fromIndex === toIndex) return;

    const reordered = [...papers];
    const [moved] = reordered.splice(fromIndex, 1);
    reordered.splice(toIndex, 0, moved);
    void persistReorder(reordered);
  };

  const reviewedCount = papers.filter((paper) => paper.reviewed_metadata !== null || paper.processing_status === "reviewed").length;
  const normalizedQuery = query.trim().toLowerCase();
  const filteredPapers = papers
    .map((paper, index) => ({ paper, index }))
    .filter(({ paper }) => {
      if (statusFilter && paper.processing_status !== statusFilter) return false;
      const metadata = metadataFor(paper);
      const matchesQuery =
        !normalizedQuery ||
        [displayTitle(paper), ...(metadata?.authors ?? [])]
          .some((value) => value.toLowerCase().includes(normalizedQuery));
      return matchesQuery;
    });

  const showEmptyState = previewEmpty || (!loading && !loadError && papers.length === 0);
  const noMatches = !loading && !loadError && papers.length > 0 && filteredPapers.length === 0;

  return (
    <main className="research-papers-page">
      <section className="research-paper-heading">
        <div>
          <p className="research-paper-label">{conference.title}, {conference.year}, proceedings volume</p>
          <h1>Research Papers</h1>
          <p className="research-paper-count">
            {loading ? "Loading manuscripts…" : loadError ? "" : papers.length === 0
              ? "No manuscripts yet"
              : `${papers.length} manuscript${papers.length === 1 ? "" : "s"} in this volume, ${reviewedCount} reviewed.`}
          </p>
        </div>
        {canEdit && (
          <Button
            variant="default"
            size="lg"
            onClick={() => setUploadOpen(true)}
            type="button"
            className="research-paper-button is-primary">
            Upload papers
          </Button>
        )}
      </section>

      <section aria-label="Filter research papers" className="research-paper-tools">
        <Label className="research-paper-field">
          <span className="research-paper-label">Search</span>
          <Input
            autoComplete="off"
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Title or author"
            type="search"
            value={query}
          />
        </Label>
        <Label className="research-paper-field">
          <span className="research-paper-label">Status</span>
          <NativeSelect
            className="research-paper-select"
            onChange={(event) => setStatusFilter(event.target.value)}
            value={statusFilter}
          >
            <option value="">All statuses</option>
            <option value="reviewed">Reviewed</option>
            <option value="finalized">Finalized</option>
            <option value="needs_review">Needs review</option>
            <option value="uploaded">Uploaded</option>
            <option value="failed">Failed</option>
          </NativeSelect>
        </Label>
        <span className="research-paper-hint">
          Drag papers or use Move Up/Down to reorder. Page numbers and contents follow.
        </span>
        <ViewToggle label="Show papers as" onChange={setView} value={view} />
        <Button
          variant="outline"
          size="xs"
          onClick={() => setPreviewEmpty((current) => !current)}
          type="button"
          className="research-paper-button is-quiet is-small">
          {previewEmpty ? "Show papers" : "Preview empty state"}
        </Button>
      </section>

      <section className="research-paper-list-wrap" aria-label="Conference collection">
        {listError && <p className="research-paper-error" role="alert">{listError}</p>}
        {loading ? (
          <p className="research-paper-message" role="status"><Loading inline label="Loading papers" /></p>
        ) : loadError ? (
          <div className="research-paper-message" role="alert">
            <p>{loadError}</p>
            <Button
              variant="link-muted"
              size="sm"
              onClick={() => void loadPapers()}
              type="button"
              className="research-paper-link-button">
              Try loading again
            </Button>
          </div>
        ) : showEmptyState ? (
          <div className="research-paper-empty">
            <p className="research-paper-label">No research papers yet</p>
            <h2>
              {canEdit
                ? "Upload the first manuscript to begin building this proceedings volume."
                : "No manuscripts have been uploaded to this proceedings volume yet."}
            </h2>
            {canEdit && (
              <>
                <p>Accepted files are DOCX and PDF. Add one file, several at once, or a whole folder.</p>
                <Button
                  variant="default"
                  size="lg"
                  onClick={() => setUploadOpen(true)}
                  type="button"
                  className="research-paper-button is-primary">
                  Upload papers
                </Button>
              </>
            )}
          </div>
        ) : noMatches ? (
          <div className="research-paper-empty">
            <p className="research-paper-label">No matching paper</p>
            <h2>Nothing in this volume matches that search.</h2>
            <p>Try another title, author or status.</p>
          </div>
        ) : (
          <div className={`research-paper-list${view === "grid" ? " is-grid" : ""}`}>
            {filteredPapers.map(({ paper, index }) => (
              <PaperRecord
                key={paper.id}
                number={index + 1}
                paper={paper}
                totalCount={papers.length}
                onPreview={() => setPreviewPaper(paper)}
                onReplace={() => {
                  setReplaceError("");
                  setReplacePaper(paper);
                }}
                onInsert={() => {
                  setInsertError("");
                  setInsertAfterPaper(paper);
                }}
                onRemove={() => setDeletePaper(paper)}
                onMoveUp={() => movePaperStep(paper.id, "up")}
                onMoveDown={() => movePaperStep(paper.id, "down")}
                onDragStart={() => onDragStartItem(paper.id)}
                onDrop={() => onDropItem(paper.id)}
                canEdit={canEdit}
                canDelete={canDelete}
                conferenceId={conferenceId}
              />
            ))}
          </div>
        )}
      </section>

      {(pending.length > 0 || batch) && (
        <div aria-live="polite" className="research-paper-upload-progress">
          {batch && <FolderBatchReport batch={batch} onDismiss={() => setBatch(null)} onStop={() => (stopBatch.current = true)} />}
          {pending.filter((item) => item.status !== "queued").map((item) => (
            <div className="research-paper-queue-row" key={item.id}>
              <strong title={item.label ?? item.file.name}>{item.label ?? item.file.name}</strong>
              <span className={item.status === "failed" ? "is-error" : ""}>
                {item.status === "uploading" ? "Uploading" : item.status === "processing" ? "Extracting" : item.error}
              </span>
              <div className="research-paper-progress"><i className={`is-${item.status}`} /></div>
              <div className={`research-paper-stages${item.status === "failed" ? " is-error" : ""}`}>
                <span className={item.status !== "uploading" ? "is-done" : "is-active"}>Uploaded</span>
                <span className={item.status === "processing" ? "is-active" : ""}>Extracting</span>
                <span>Extracted</span>
              </div>
              {item.status === "failed" && (
                <div className="research-paper-queue-actions">
                  <Button
                    variant="link-muted"
                    size="sm"
                    onClick={() => void processUpload(item)}
                    type="button"
                    className="research-paper-link-button">
                    Retry upload
                  </Button>
                  <Button
                    variant="link-muted"
                    size="sm"
                    onClick={() => setPending((current) => current.filter((entry) => entry.id !== item.id))}
                    type="button"
                    className="research-paper-link-button">
                    Remove
                  </Button>
                </div>
              )}
            </div>
          ))}
          <QueuedCount pending={pending} />
        </div>
      )}

      {uploadOpen && (
        <Dialog onOpenChange={(open) => {
            if (!open) setUploadOpen(false);
          }} open>
          <DialogContent aria-describedby={undefined} className={cn("research-paper-modal-panel", "w-[min(720px,calc(100%-2rem))] max-w-none sm:max-w-none max-h-[calc(100dvh-48px)] overflow-y-auto p-[34px]")} showCloseButton={false}>
            <p className="research-paper-label">Research papers</p>
            <DialogTitle>Add manuscripts</DialogTitle>
            <p className="research-paper-modal-copy">
              Each manuscript is read automatically. You will check the extracted title, authors,
              abstract and keywords before the paper joins the book.
            </p>
            <div
              className={`research-paper-dropzone${dragging ? " is-over" : ""}`}
              onDragEnter={(event) => {
                event.preventDefault();
                setDragging(true);
              }}
              onDragOver={(event) => event.preventDefault()}
              onDragLeave={(event) => {
                if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false);
              }}
              onDrop={onDrop}
            >
              <h3>Drop papers or a whole folder here</h3>
              <p>DOCX or PDF, up to 20 MB each. A folder is read with its subfolders; other files are left out.</p>
              <input
                ref={inputRef}
                accept=".pdf,.docx"
                hidden
                multiple
                onChange={onFileChange}
                type="file"
              />
              <input
                ref={(element) => {
                  folderInputRef.current = element;
                  // Not in React's input types: lets the picker choose a folder (Chrome, Edge, Firefox, Safari).
                  element?.setAttribute("webkitdirectory", "");
                }}
                data-testid="paper-folder-input"
                hidden
                multiple
                onChange={onFolderChange}
                type="file"
              />
              <div className="research-paper-dropzone-actions">
                <Button
                  variant="outline"
                  onClick={() => inputRef.current?.click()}
                  type="button"
                  className="research-paper-button">
                  Browse files
                </Button>
                <Button
                  variant="outline"
                  disabled={batchRunning}
                  onClick={() => folderInputRef.current?.click()}
                  type="button"
                  className="research-paper-button">
                  Choose a folder
                </Button>
              </div>
              {folderReading && <p role="status"><Loading inline label="Reading the folder" /></p>}
            </div>
            {folderPlan && (
              <FolderPlanCard
                busy={batchRunning}
                onAdd={() => void addFolder(folderPlan)}
                onCancel={() => setFolderPlan(null)}
                plan={folderPlan}
              />
            )}
            {batch && <FolderBatchReport batch={batch} onDismiss={() => setBatch(null)} onStop={() => (stopBatch.current = true)} />}
            <div className="research-paper-modal-queue">
              {pending.filter((item) => item.status !== "queued").map((item) => (
                <div className="research-paper-queue-row" key={item.id}>
                  <strong title={item.label ?? item.file.name}>{item.label ?? item.file.name}</strong>
                  <span className={item.status === "failed" ? "is-error" : ""}>
                    {item.status === "uploading" ? "Uploading" : item.status === "processing" ? "Extracting" : "Not added"}
                  </span>
                  {item.error && <p className="research-paper-queue-error">{item.error}</p>}
                  <div className="research-paper-progress"><i className={`is-${item.status}`} /></div>
                  <div className={`research-paper-stages${item.status === "failed" ? " is-error" : ""}`}>
                    <span className={item.status !== "uploading" ? "is-done" : "is-active"}>Uploaded</span>
                    <span className={item.status === "processing" ? "is-active" : ""}>Extracting</span>
                    <span>Extracted</span>
                  </div>
                  {item.status === "failed" && (
                    <div className="research-paper-queue-actions">
                      <Button
                        variant="link-muted"
                        size="sm"
                        onClick={() => void processUpload(item)}
                        type="button"
                        className="research-paper-link-button">
                        Retry upload
                      </Button>
                      <Button
                        variant="link-muted"
                        size="sm"
                        onClick={() => setPending((current) => current.filter((entry) => entry.id !== item.id))}
                        type="button"
                        className="research-paper-link-button">
                        Remove
                      </Button>
                    </div>
                  )}
                </div>
              ))}
              <QueuedCount pending={pending} />
            </div>
            <div className="research-paper-modal-actions">
              <Button
                variant="outline"
                onClick={() => setUploadOpen(false)}
                type="button"
                className="research-paper-button">
                Done
              </Button>
            </div>
          </DialogContent>
        </Dialog>
      )}

      {replacePaper && (
        <Dialog onOpenChange={(open) => {
            if (!open && !replacing) setReplacePaper(null);
          }} open>
          <DialogContent aria-describedby={undefined} className={cn("research-paper-modal-panel", "w-[min(720px,calc(100%-2rem))] max-w-none sm:max-w-none max-h-[calc(100dvh-48px)] overflow-y-auto p-[34px]")} showCloseButton={false}>
            <p className="research-paper-label">Replace paper file</p>
            <DialogTitle>Replace “{displayTitle(replacePaper)}”</DialogTitle>
            <p className="research-paper-modal-copy">
              Choose a replacement DOCX or PDF file (up to 20 MB). The position and numbering of this paper
              will remain unchanged, and metadata extraction will run on the new file.
            </p>
            {replaceError && <p className="research-paper-error" role="alert">{replaceError}</p>}
            <div className="research-paper-dropzone">
              <h3>Select replacement document</h3>
              <p>DOCX or PDF up to 20 MB</p>
              <input
                ref={replaceInputRef}
                accept=".pdf,.docx"
                hidden
                onChange={(event) => {
                  const file = event.target.files?.[0];
                  if (file) void executeReplace(file);
                  event.target.value = "";
                }}
                type="file"
              />
              <Button
                variant="default"
                loading={replacing}
                disabled={replacing}
                onClick={() => replaceInputRef.current?.click()}
                type="button"
                className="research-paper-button is-primary">
                {replacing ? "Replacing & Extracting…" : "Browse replacement file"}
              </Button>
            </div>
            <div className="research-paper-modal-actions">
              <Button
                variant="outline"
                disabled={replacing}
                onClick={() => setReplacePaper(null)}
                type="button"
                className="research-paper-button">
                Cancel
              </Button>
            </div>
          </DialogContent>
        </Dialog>
      )}

      {insertAfterPaper && (
        <Dialog onOpenChange={(open) => {
            if (!open && !inserting) setInsertAfterPaper(null);
          }} open>
          <DialogContent aria-describedby={undefined} className={cn("research-paper-modal-panel", "w-[min(720px,calc(100%-2rem))] max-w-none sm:max-w-none max-h-[calc(100dvh-48px)] overflow-y-auto p-[34px]")} showCloseButton={false}>
            <p className="research-paper-label">Insert manuscript</p>
            <DialogTitle>Insert after Paper {String(papers.findIndex((p) => p.id === insertAfterPaper.id) + 1).padStart(2, "0")}</DialogTitle>
            <p className="research-paper-modal-copy">
              The uploaded file will be inserted directly after “{displayTitle(insertAfterPaper)}”.
              All subsequent papers and page numbers will shift automatically.
            </p>
            {insertError && <p className="research-paper-error" role="alert">{insertError}</p>}
            <div className="research-paper-dropzone">
              <h3>Select manuscript to insert</h3>
              <p>DOCX or PDF up to 20 MB</p>
              <input
                ref={insertInputRef}
                accept=".pdf,.docx"
                hidden
                onChange={(event) => {
                  const file = event.target.files?.[0];
                  if (file) void executeInsert(file);
                  event.target.value = "";
                }}
                type="file"
              />
              <Button
                variant="default"
                loading={inserting}
                disabled={inserting}
                onClick={() => insertInputRef.current?.click()}
                type="button"
                className="research-paper-button is-primary">
                {inserting ? "Uploading & Extracting…" : "Browse file to insert"}
              </Button>
            </div>
            <div className="research-paper-modal-actions">
              <Button
                variant="outline"
                disabled={inserting}
                onClick={() => setInsertAfterPaper(null)}
                type="button"
                className="research-paper-button">
                Cancel
              </Button>
            </div>
          </DialogContent>
        </Dialog>
      )}

      {deletePaper && (
        <Dialog onOpenChange={(open) => {
            if (!open && !deleting) setDeletePaper(null);
          }} open>
          <DialogContent aria-describedby={undefined} className={cn("research-paper-modal-panel is-delete", "w-[min(480px,calc(100%-2rem))] max-w-none sm:max-w-none p-[34px]")} showCloseButton={false}>
            <p className="research-paper-label">Remove from this volume</p>
            <DialogTitle>Remove paper {String(papers.findIndex((paper) => paper.id === deletePaper.id) + 1).padStart(2, "0")}?</DialogTitle>
            <p>
              “{displayTitle(deletePaper)}” and its uploaded file will be permanently removed.
              This cannot be undone.
            </p>
            <div className="research-paper-modal-actions">
              <Button
                variant="outline"
                disabled={deleting}
                onClick={() => setDeletePaper(null)}
                type="button"
                className="research-paper-button">
                Keep paper
              </Button>
              <Button
                variant="destructive"
                loading={deleting}
                disabled={deleting}
                onClick={() => void removePaper()}
                type="button"
                className="research-paper-button is-primary">
                {deleting ? "Removing…" : "Remove paper"}
              </Button>
            </div>
          </DialogContent>
        </Dialog>
      )}

      {previewPaper && (
        <Dialog onOpenChange={(open) => {
            if (!open) setPreviewPaper(null);
          }} open>
          <DialogContent aria-describedby={undefined} className={cn("research-paper-modal-panel is-preview", "w-[min(760px,calc(100%-2rem))] max-w-none sm:max-w-none max-h-[calc(100dvh-48px)] overflow-y-auto p-[34px]")} showCloseButton={false}>
            <div className="research-paper-preview-heading">
              <div>
                <p className="research-paper-label">Paper {String(papers.findIndex((paper) => paper.id === previewPaper.id) + 1).padStart(2, "0")}, one-page entry</p>
                <DialogTitle>{displayTitle(previewPaper)}</DialogTitle>
              </div>
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label="Close preview"
                onClick={() => setPreviewPaper(null)}
                type="button"
                className="research-paper-icon-button">
                ×
              </Button>
            </div>
            <PaperPagePreview paper={previewPaper} conference={conference} />
          </DialogContent>
        </Dialog>
      )}

      {notice && <div className="research-paper-toast" role="status">{notice}</div>}
    </main>
  );
}

type PaperRecordProps = {
  paper: ResearchPaper;
  number: number;
  totalCount: number;
  conferenceId: string;
  onPreview: () => void;
  onReplace: () => void;
  onInsert: () => void;
  onRemove: () => void;
  onMoveUp: () => void;
  onMoveDown: () => void;
  onDragStart: () => void;
  onDrop: () => void;
  canEdit: boolean;
  canDelete: boolean;
};

function PaperRecord({
  paper,
  number,
  totalCount,
  conferenceId,
  onPreview,
  onReplace,
  onInsert,
  onRemove,
  onMoveUp,
  onMoveDown,
  onDragStart,
  onDrop,
  canEdit,
  canDelete,
}: PaperRecordProps) {
  const metadata = metadataFor(paper);
  const authors = metadata?.authors.length ? metadata.authors.join(", ") : "Authors not yet extracted";
  const affiliations = metadata?.affiliations.length
    ? `${metadata.affiliations[0]}${metadata.affiliations.length > 1 ? ` and ${metadata.affiliations.length - 1} more` : ""}`
    : "Affiliations not yet extracted";
  const abstractState = paper.processing_status === "uploaded" || paper.processing_status === "processing"
    ? "Pending"
    : paper.extraction_error
      ? "Check"
      : metadata?.abstract?.trim()
        ? "Available"
        : "Missing";
  const keywords = metadata ? String(metadata.keywords.length) : "—";
  const isFirst = number === 1;
  const isLast = number === totalCount;

  return (
    <article
      className="research-paper-row"
      draggable={canEdit}
      onDragOver={(event) => {
        if (canEdit) event.preventDefault();
      }}
      onDragStart={() => {
        if (canEdit) onDragStart();
      }}
      onDrop={(event) => {
        if (canEdit) {
          event.preventDefault();
          onDrop();
        }
      }}
    >
      <span
        aria-hidden="true"
        className="research-paper-grip"
        style={{ cursor: canEdit ? "grab" : "default" }}
        title="Drag to reorder"
      >
        <GripIcon />
      </span>
      <span className="research-paper-number">{String(number).padStart(2, "0")}</span>
      <div className="research-paper-record-main">
        <h2>{displayTitle(paper)}</h2>
        <p className={`research-paper-authors${metadata?.authors.length ? "" : " is-missing"}`}>{authors}</p>
        <p className="research-paper-affiliations">{affiliations}</p>
        <div className="research-paper-actions">
          <Button asChild variant="brand" size="sm"><Link
              href={`/university/conferences/${encodeURIComponent(conferenceId)}/books/research-paper/papers/${encodeURIComponent(paper.id)}/review`}
            >
              Open
            </Link></Button>
          {canEdit && (
            <>
              {!isFirst && <Button variant="subtle" size="sm" onClick={onMoveUp} type="button">Move up</Button>}
              {!isLast && <Button variant="subtle" size="sm" onClick={onMoveDown} type="button">Move down</Button>}
              <Button variant="subtle" size="sm" onClick={onReplace} type="button">Replace</Button>
              <Button variant="subtle" size="sm" onClick={onInsert} type="button">Insert after</Button>
              {canDelete && <Button variant="subtle" size="sm" onClick={onRemove} type="button">Delete</Button>}
            </>
          )}
        </div>
      </div>
      <div className="research-paper-meta">
        <div><span className="research-paper-label">Abstract</span><b className={abstractState === "Check" || abstractState === "Missing" ? "is-warn" : ""}>{abstractState}</b></div>
        <div><span className="research-paper-label">Keywords</span><b>{keywords}</b></div>
        <div><span className="research-paper-label">Page</span><b>{String(number).padStart(2, "0")}</b></div>
        <div><span className="research-paper-label">Status</span><b>{paper.processing_status.replace("_", " ")}</b></div>
      </div>
      {/* The miniature page is a picture; the transparent button over it is what assistive tech sees. */}
      <div className="research-paper-thumb">
        <span aria-hidden="true">
          <PaperPagePreview paper={paper} />
        </span>
        <button aria-label={`Preview page ${number}`} className="research-paper-thumb-hit" onClick={onPreview} type="button" />
      </div>

      {paper.extraction_error && (
        <p className={`research-paper-extraction-note${paper.extraction_status === "failed" ? " is-error" : ""}`} role="status">
          {paper.extraction_error}
        </p>
      )}
    </article>
  );
}

function GripIcon() {
  return (
    <svg aria-hidden="true" className="research-paper-grip-icon" viewBox="0 0 16 16">
      <circle cx="5" cy="3" r="1" />
      <circle cx="11" cy="3" r="1" />
      <circle cx="5" cy="8" r="1" />
      <circle cx="11" cy="8" r="1" />
      <circle cx="5" cy="13" r="1" />
      <circle cx="11" cy="13" r="1" />
    </svg>
  );
}

function PaperPagePreview({ paper, conference }: { paper: ResearchPaper; conference?: Conference }) {
  const metadata = metadataFor(paper);
  const title = displayTitle(paper);
  return (
    <span className="research-paper-page-preview">
      <span className="research-paper-page-header">
        <b>{conference?.title ?? "Proceedings"}</b>
        {metadata?.affiliations[0] && <span>{metadata.affiliations[0]}</span>}
      </span>
      <strong>{title}</strong>
      {metadata?.authors.length ? <span className="research-paper-page-authors">{metadata.authors.join(", ")}</span> : null}
      {metadata?.abstract && <span className="research-paper-page-abstract">{metadata.abstract}</span>}
      {metadata?.keywords.length ? <span className="research-paper-page-keywords">Keywords: {metadata.keywords.join(", ")}</span> : null}
      <span className="research-paper-page-number">— 001</span>
    </span>
  );
}

function QueuedCount({ pending }: { pending: PendingUpload[] }) {
  const waiting = pending.filter((item) => item.status === "queued").length;
  if (waiting === 0) return null;
  return <p className="research-paper-queue-more">{plural(waiting, "more paper")} waiting</p>;
}

/** What a chosen folder contains, before anything is uploaded. */
function FolderPlanCard({ plan, busy, onAdd, onCancel }: { plan: FolderPlan; busy: boolean; onAdd: () => void; onCancel: () => void }) {
  const count = plan.papers.length;
  const left = plan.skipped.map((item) => pathInside(plan, item));
  return (
    <section aria-labelledby="folder-plan-title" className="research-paper-folder-plan">
      <h3 id="folder-plan-title">
        {count > 0 ? `${plural(count, "paper")} in “${plan.name}”` : `No PDF or DOCX files in “${plan.name}”`}
      </h3>
      {count > 0 && (
        <>
          <p>
            They are added after the papers already in this book, in file-name order (Paper 2 before Paper 10), folder by folder.
            You can reorder them afterwards.
          </p>
          <ol className="research-paper-folder-list">
            {plan.papers.map((item) => (
              <li key={item.path}>{pathInside(plan, item)}</li>
            ))}
          </ol>
        </>
      )}
      {(left.length > 0 || plan.systemFiles > 0) && (
        <p className="research-paper-folder-note">
          {left.length > 0 && `Left out because they are not PDF or DOCX: ${listNames(left)}.`}
          {left.length > 0 && plan.systemFiles > 0 && " "}
          {plan.systemFiles > 0 && `${plural(plan.systemFiles, "hidden or system file")} (such as Thumbs.db or Word lock files) ignored.`}
        </p>
      )}
      <div className="research-paper-folder-actions">
        {count > 0 && (
          <Button
            variant="default"
            disabled={busy}
            onClick={onAdd}
            type="button"
            className="research-paper-button is-primary">
            Add {plural(count, "paper")}
          </Button>
        )}
        <Button
          variant="outline"
          onClick={onCancel}
          type="button"
          className="research-paper-button">
          {count > 0 ? "Cancel" : "Close"}
        </Button>
      </div>
    </section>
  );
}

/** Progress of a folder upload, then what happened: added, not added, duplicates and files left out. */
function FolderBatchReport({ batch, onStop, onDismiss }: { batch: FolderBatch; onStop: () => void; onDismiss: () => void }) {
  const percent = batch.total ? Math.round((batch.done / batch.total) * 100) : 100;
  return (
    <section aria-live="polite" className={`research-paper-batch${batch.running ? " is-running" : ""}`}>
      {batch.running ? (
        <>
          <p className="research-paper-batch-title">
            Adding papers from “{batch.name}”: {batch.done} of {batch.total} done
            {batch.failed.length > 0 && `, ${batch.failed.length} not added`}
          </p>
          <div aria-hidden="true" className="research-paper-batch-bar">
            <i style={{ width: `${percent}%` }} />
          </div>
          <p className="research-paper-batch-note">Keep this page open until it finishes.</p>
          <Button
            variant="link-muted"
            size="sm"
            onClick={onStop}
            type="button"
            className="research-paper-link-button">
            Stop after this paper
          </Button>
        </>
      ) : (
        <>
          <p className="research-paper-batch-title">
            Added {batch.added} of {plural(batch.total, "paper")} from “{batch.name}”
            {batch.stopped && batch.done < batch.total && `; stopped before the last ${batch.total - batch.done}`}.
          </p>
          {batch.failed.length > 0 && (
            <p className="research-paper-batch-problem">
              Not added ({batch.failed.length}): {batch.failed.slice(0, 4).map((item) => `${item.name} (${item.error.replace(/\.+$/, "")})`).join("; ")}
              {batch.failed.length > 4 && ` and ${batch.failed.length - 4} more`}. Retry or remove {batch.failed.length === 1 ? "it" : "them"} in the list below.
            </p>
          )}
          {batch.duplicates.length > 0 && (
            <p className="research-paper-batch-note">
              Identical to a paper already in this book: {batch.duplicates.slice(0, 4).map((item) => `${item.name} (same as ${item.of})`).join("; ")}
              {batch.duplicates.length > 4 && ` and ${batch.duplicates.length - 4} more`}.{" "}
              {batch.duplicates.length === 1 ? "Delete one copy if it was added by mistake." : "Delete one copy of each if they were added by mistake."}
            </p>
          )}
          {batch.skipped.length > 0 && (
            <p className="research-paper-batch-note">Left out (not PDF or DOCX): {listNames(batch.skipped)}.</p>
          )}
          <Button
            variant="link-muted"
            size="sm"
            onClick={onDismiss}
            type="button"
            className="research-paper-link-button">
            Dismiss
          </Button>
        </>
      )}
    </section>
  );
}
