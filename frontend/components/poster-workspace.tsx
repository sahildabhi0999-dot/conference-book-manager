"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  clearAllPosters,
  commitPosterImport,
  createPosterImport,
  deletePoster,
  discardPosterImport,
  errorMessage,
  getPosterImage,
  getPosterImport,
  listPosters,
  reorderPosters,
  SESSION_KEY,
  updatePoster,
  uploadPosterCsv,
  uploadPosterImages,
} from "../lib/admin-api";
import type { Conference, Poster, PosterImportState } from "../lib/admin-api";
import { useUniversityIdentity } from "../lib/university-identity";
import { buildPosterChanges, CSV_TEMPLATE, departmentsOf, filterPosters, kb, moveId, PAGE_SIZE, readToken } from "../lib/poster-helpers";
import type { EditForm, SortKey } from "../lib/poster-helpers";
import { Thumb } from "./poster-thumb";
import styles from "./poster-workspace.module.css";
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Disclosure } from "@/components/ui/disclosure";
import { Card, CardContent } from "@/components/ui/card";
import { useViewMode, ViewToggle } from "@/components/ui/view-toggle";
import { SaveButton } from "@/components/ui/confirm";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Loading } from "@/components/ui/loading";
import { Label } from "@/components/ui/label";

type Props = { conference: Conference; conferenceId: string };
type Busy = "" | "images" | "csv" | "commit" | "discard" | "delete" | "clear" | "edit" | "move";
type Toast = { text: string; tone: "ok" | "error" } | null;

export function PosterWorkspace({ conference, conferenceId }: Props) {
  const { canEdit, canDelete } = useUniversityIdentity();
  const [posters, setPosters] = useState<Poster[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [batch, setBatch] = useState<PosterImportState | null>(null);
  const [busy, setBusy] = useState<Busy>("");
  const [toast, setToast] = useState<Toast>(null);
  const [rejectedFiles, setRejectedFiles] = useState<{ name: string; reason: string }[]>([]);
  const [drag, setDrag] = useState<"" | "images" | "csv">("");
  const [showAllImages, setShowAllImages] = useState(false);
  const [query, setQuery] = useState("");
  const [view, setView] = useViewMode("posters");
  const [department, setDepartment] = useState("");
  const [sort, setSort] = useState<SortKey>("order");
  const [shown, setShown] = useState(PAGE_SIZE);
  const [previewId, setPreviewId] = useState<string | null>(null);
  const [previewUrl, setPreviewUrl] = useState("");
  const [deleteTarget, setDeleteTarget] = useState<Poster | null>(null);
  const [editTarget, setEditTarget] = useState<Poster | null>(null);
  const [form, setForm] = useState<EditForm>({ title: "", authors: "", department: "", abstract: "", page: "" });
  const [formError, setFormError] = useState("");
  const [dragId, setDragId] = useState<string | null>(null);
  const [dropIndex, setDropIndex] = useState<number | null>(null);
  const [confirmClear, setConfirmClear] = useState(false);
  const imageInput = useRef<HTMLInputElement>(null);
  const csvInput = useRef<HTMLInputElement>(null);

  const base = `/university/conferences/${encodeURIComponent(conferenceId)}`;
  const booksUrl = `${base}/books`;
  const batchKey = `cbm.poster-batch.${conferenceId}`;

  const notify = useCallback((text: string, tone: "ok" | "error" = "ok") => setToast({ text, tone }), []);

  useEffect(() => {
    if (!toast || toast.tone === "error") return;
    const timer = window.setTimeout(() => setToast(null), 5000);
    return () => window.clearTimeout(timer);
  }, [toast]);

  const load = useCallback(async () => {
    const token = readToken();
    if (!token) {
      setLoadError("Your university session is unavailable. Sign in again.");
      setLoading(false);
      return;
    }
    setLoading(true);
    setLoadError("");
    try {
      setPosters(await listPosters(conferenceId, token));
    } catch (error) {
      setLoadError(errorMessage(error));
    } finally {
      setLoading(false);
    }
  }, [conferenceId]);

  useEffect(() => {
    void load();
  }, [load]);

  const hasPosters = posters.length > 0;

  // Resume a batch that was staged before a reload or navigation (the server keeps it).
  useEffect(() => {
    if (loading || loadError || hasPosters || !canEdit || batch) return;
    const saved = window.sessionStorage.getItem(batchKey);
    const token = readToken();
    if (!saved || !token) return;
    let active = true;
    getPosterImport(conferenceId, saved, token)
      .then((state) => {
        if (!active) return;
        setBatch(state);
        notify("Resumed your staged import. Nothing is saved until you import.");
      })
      .catch(() => window.sessionStorage.removeItem(batchKey));
    return () => {
      active = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loading, loadError, hasPosters, canEdit, conferenceId]);

  const ordered = useMemo(() => [...posters].sort((a, b) => a.position - b.position), [posters]);
  const departments = useMemo(() => departmentsOf(posters), [posters]);
  const filtered = useMemo(() => filterPosters(ordered, { query, department, sort }), [ordered, query, department, sort]);

  useEffect(() => setShown(PAGE_SIZE), [query, department, sort]);

  // ---- Poster preview dialog ----
  const previewIndex = previewId ? filtered.findIndex((poster) => poster.id === previewId) : -1;
  const previewPoster = previewIndex >= 0 ? filtered[previewIndex] : null;

  useEffect(() => {
    setPreviewUrl("");
    if (!previewPoster) return;
    const token = readToken();
    if (!token) return;
    let active = true;
    let created = "";
    getPosterImage(conferenceId, previewPoster.id, token)
      .then((blob) => {
        if (!active) return;
        created = URL.createObjectURL(blob);
        setPreviewUrl(created);
      })
      .catch(() => undefined);
    return () => {
      active = false;
      if (created) URL.revokeObjectURL(created);
    };
  }, [conferenceId, previewPoster?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const stepPreview = useCallback(
    (delta: number) => {
      if (previewIndex < 0) return;
      const next = filtered[previewIndex + delta];
      if (next) setPreviewId(next.id);
    },
    [filtered, previewIndex],
  );

  const dialogOpen = Boolean(previewPoster || deleteTarget || confirmClear || editTarget);
  // The pop-ups are shadcn dialogs (focus, Escape and outside clicks are handled there); arrow keys page the preview.
  useEffect(() => {
    if (!dialogOpen) return;
    const onKey = (event: KeyboardEvent) => {
      if (previewPoster && !deleteTarget && !confirmClear) {
        if (event.key === "ArrowRight") stepPreview(1);
        if (event.key === "ArrowLeft") stepPreview(-1);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [dialogOpen, busy, previewPoster, deleteTarget, confirmClear, stepPreview]);

  // ---- Import workflow (staged on the server; nothing is saved until Import) ----
  const run = async (kind: Busy, action: (token: string) => Promise<void>) => {
    const token = readToken();
    if (!token) {
      notify("Your university session is unavailable. Sign in again.", "error");
      return;
    }
    setBusy(kind);
    try {
      await action(token);
    } catch (error) {
      notify(errorMessage(error), "error");
    } finally {
      setBusy("");
    }
  };

  const ensureBatch = async (token: string): Promise<string> => {
    if (batch) return batch.batch_id;
    const created = await createPosterImport(conferenceId, token);
    window.sessionStorage.setItem(batchKey, created.batch_id);
    setBatch({ batch_id: created.batch_id, images: [], csv_uploaded: false, report: null });
    return created.batch_id;
  };

  const onImages = (list: FileList | File[] | null) => {
    const files = list ? Array.from(list) : [];
    if (imageInput.current) imageInput.current.value = "";
    if (!files.length) return;
    void run("images", async (token) => {
      const id = await ensureBatch(token);
      const state = await uploadPosterImages(conferenceId, id, files, token);
      setBatch(state);
      setRejectedFiles(state.rejected_files ?? []);
      const accepted = state.accepted_files?.length ?? 0;
      const rejected = state.rejected_files?.length ?? 0;
      notify(
        `${accepted} image${accepted === 1 ? "" : "s"} staged${rejected ? `, ${rejected} rejected` : ""}. Nothing is saved until you import.`,
        rejected && !accepted ? "error" : "ok",
      );
    });
  };

  const onCsv = (list: FileList | File[] | null) => {
    const file = list ? Array.from(list)[0] : undefined;
    if (csvInput.current) csvInput.current.value = "";
    if (!file) return;
    void run("csv", async (token) => {
      const id = await ensureBatch(token);
      const state = await uploadPosterCsv(conferenceId, id, file, token);
      setBatch(state);
      notify(`${file.name} checked. Nothing is saved until you import.`);
    });
  };

  const onDiscard = () => {
    if (!batch) return;
    const id = batch.batch_id;
    void run("discard", async (token) => {
      await discardPosterImport(conferenceId, id, token);
      window.sessionStorage.removeItem(batchKey);
      setBatch(null);
      setRejectedFiles([]);
      setShowAllImages(false);
      notify("Staged files discarded.");
    });
  };

  const onCommit = () => {
    if (!batch) return;
    const id = batch.batch_id;
    void run("commit", async (token) => {
      try {
        const result = await commitPosterImport(conferenceId, id, token);
        window.sessionStorage.removeItem(batchKey);
        setBatch(null);
        setRejectedFiles([]);
        setShowAllImages(false);
        notify(`Imported ${result.summary.posters_created} poster${result.summary.posters_created === 1 ? "" : "s"}.`);
        await load();
      } catch (error) {
        // Show the server's up-to-date problem list instead of a generic failure.
        try {
          setBatch(await getPosterImport(conferenceId, id, token));
        } catch {
          /* keep the current state */
        }
        throw error;
      }
    });
  };

  const canReorder = canEdit && sort === "order" && !query.trim() && !department && !busy;

  const openEdit = (poster: Poster) => {
    setForm({
      title: poster.title,
      authors: poster.authors,
      department: poster.department ?? "",
      abstract: poster.abstract ?? "",
      page: poster.page == null ? "" : String(poster.page),
    });
    setFormError("");
    setEditTarget(poster);
  };

  const onSaveEdit = () => {
    const target = editTarget;
    if (!target) return;
    const result = buildPosterChanges(form, target);
    if ("error" in result) return setFormError(result.error);
    const changes = result.changes;
    if (Object.keys(changes).length === 0) {
      setEditTarget(null);
      return;
    }
    void run("edit", async (token) => {
      try {
        const saved = await updatePoster(conferenceId, target.id, changes, token);
        setPosters((current) => current.map((item) => (item.id === saved.id ? saved : item)));
        setEditTarget(null);
        notify(`Saved “${saved.title}”.`);
      } catch (error) {
        setFormError(errorMessage(error));
        throw error;
      }
    });
  };

  /** Move one poster to a new place in the book. The list updates at once and is put back if the server refuses. */
  const movePoster = (posterId: string, toIndex: number) => {
    const ids = moveId(ordered.map((item) => item.id), posterId, toIndex);
    if (!ids) return;
    const previous = posters;
    const positionOf = new Map(ids.map((id, index) => [id, index + 1]));
    setPosters((current) => current.map((item) => ({ ...item, position: positionOf.get(item.id) ?? item.position })));
    void run("move", async (token) => {
      try {
        const saved = await reorderPosters(conferenceId, ids, token);
        setPosters(saved);
      } catch (error) {
        setPosters(previous);
        throw error;
      }
    });
  };

  const onDelete = () => {
    const target = deleteTarget;
    if (!target) return;
    void run("delete", async (token) => {
      await deletePoster(conferenceId, target.id, token);
      setDeleteTarget(null);
      setPreviewId((current) => (current === target.id ? null : current));
      notify(`Poster “${target.title}” deleted.`);
      await load();
    });
  };

  const onClear = () => {
    void run("clear", async (token) => {
      await clearAllPosters(conferenceId, token);
      setConfirmClear(false);
      setPreviewId(null);
      notify("All posters were cleared. You can import a new batch.");
      await load();
    });
  };

  const downloadTemplate = () => {
    const url = URL.createObjectURL(new Blob([CSV_TEMPLATE], { type: "text/csv" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = "poster-import-template.csv";
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const dropHandlers = (kind: "images" | "csv") => ({
    onDragOver: (event: React.DragEvent) => {
      event.preventDefault();
      setDrag(kind);
    },
    onDragLeave: () => setDrag(""),
    onDrop: (event: React.DragEvent) => {
      event.preventDefault();
      setDrag("");
      if (busy) return;
      if (kind === "images") onImages(event.dataTransfer.files);
      else onCsv(event.dataTransfer.files);
    },
  });

  const report = batch?.report ?? null;
  const canCommit = canEdit && !busy && Boolean(report?.summary.can_import);
  const stagedImages = batch?.images ?? [];
  const imageRows = showAllImages ? stagedImages : stagedImages.slice(0, 8);
  const pagesAssigned = posters.filter((poster) => poster.page !== null && poster.page !== undefined).length;

  return (
    <div className={styles.wrap}>
      <header className={styles.head}>
        <div>
          <p className={styles.kicker}>
            {conference.title}, {conference.year} · <Link href={booksUrl}>Choose a different book</Link>
          </p>
          <h1>Poster Book</h1>
          <p className={styles.lede}>
            Import the poster images and a CSV, check every row, then review the volume.
          </p>
        </div>
        <div className={styles.headActions}>
          <Button asChild variant="brand"><Link href={`${base}/books/poster/preview`} className={styles.primaryBtn}>
              Preview book
            </Link></Button>
          <Link href={`${base}/books/poster/front-matter`}>Front matter</Link>
          <Link href={`${base}/books/poster/history`}>History</Link>
        </div>
      </header>

      <section className={styles.stats} aria-label="Poster book summary">
        <div>
          <b>{loading ? "—" : posters.length}</b>
          <span>Posters</span>
        </div>
        <div>
          <b>{loading ? "—" : departments.length}</b>
          <span>Departments</span>
        </div>
        <div>
          <b>{loading ? "—" : `${pagesAssigned}/${posters.length}`}</b>
          <span>Page numbers set</span>
        </div>
        <div>
          <b>{batch ? "Staged" : hasPosters ? "Imported" : "Empty"}</b>
          <span>Import status</span>
        </div>
      </section>

      <section className={styles.panel} aria-labelledby="poster-import-title">
        <div className={styles.panelHead}>
          <h2 id="poster-import-title">Import posters</h2>
          {canEdit && !hasPosters && (
            <Button
              variant="link"
              size="sm"
              onClick={downloadTemplate}
              type="button"
              className={styles.linkBtn}>
              Download CSV template
            </Button>
          )}
        </div>

        {!canEdit ? (
          <p className={styles.hint}>Your role is read-only. Owners and editors import posters.</p>
        ) : hasPosters ? (
          <div className={styles.paused}>
            <p className={styles.hint}>
              {conference.title} already has {posters.length} poster{posters.length === 1 ? "" : "s"}. Import is paused: it never adds to, replaces or
              deletes existing posters by itself.
            </p>
            {canDelete ? (
              <Button
                variant="outline"
                disabled={Boolean(busy)}
                onClick={() => setConfirmClear(true)}
                type="button"
                className={`${styles.button} ${styles.quiet}`}>
                Clear all posters to re-import
              </Button>
            ) : (
              <p className={styles.hint}>Only a university owner can clear posters.</p>
            )}
          </div>
        ) : (
          <>
            <p className={styles.hint}>
              CSV columns: <code>title, authors, filename, page, abstract, department</code>. Each <code>filename</code> must exactly match an uploaded PNG or
              JPEG (case-sensitive). The whole file is checked first and nothing is imported unless every row is valid.
            </p>
            <ol className={styles.steps}>
              <li className={`${styles.step} ${stagedImages.length ? styles.done : ""}`}>
                <h3>
                  <span className={styles.num}>{stagedImages.length ? "✓" : "1"}</span> Upload images
                </h3>
                <div
                  className={`${styles.drop} ${drag === "images" ? styles.over : ""}`}
                  {...dropHandlers("images")}
                >
                  <input ref={imageInput} type="file" accept=".png,.jpg,.jpeg" multiple hidden onChange={(event) => onImages(event.target.files)} />
                  <p>Drop PNG or JPEG files here</p>
                  <Button
                    variant="default"
                    loading={busy === "images"}
                    type="button"
                    disabled={Boolean(busy)}
                    onClick={() => imageInput.current?.click()}
                    className={styles.button}>
                    {busy === "images" ? "Uploading…" : "Choose images"}
                  </Button>
                </div>
                <span className={styles.hint}>{stagedImages.length ? `${stagedImages.length} staged` : "None staged"}</span>
              </li>
              <li className={`${styles.step} ${batch?.csv_uploaded ? styles.done : ""}`}>
                <h3>
                  <span className={styles.num}>{batch?.csv_uploaded ? "✓" : "2"}</span> Upload CSV
                </h3>
                <div className={`${styles.drop} ${drag === "csv" ? styles.over : ""}`} {...dropHandlers("csv")}>
                  <input ref={csvInput} type="file" accept=".csv,text/csv" hidden onChange={(event) => onCsv(event.target.files)} />
                  <p>Drop the poster CSV here</p>
                  <Button
                    variant="default"
                    loading={busy === "csv"}
                    type="button"
                    disabled={Boolean(busy)}
                    onClick={() => csvInput.current?.click()}
                    className={styles.button}>
                    {busy === "csv" ? "Checking…" : batch?.csv_uploaded ? "Replace CSV" : "Choose CSV"}
                  </Button>
                </div>
                <span className={styles.hint}>{batch?.csv_uploaded ? "CSV staged and checked" : "No CSV yet"}</span>
              </li>
              <li className={`${styles.step} ${report?.summary.can_import ? styles.done : ""}`}>
                <h3>
                  <span className={styles.num}>{report?.summary.can_import ? "✓" : "3"}</span> Import
                </h3>
                <p className={styles.hint}>
                  {report ? (report.summary.can_import ? "Everything checks out." : "Resolve the problems below first.") : "Upload images and the CSV to check them."}
                </p>
                <div className={styles.row}>
                  <Button
                    variant="default"
                    loading={busy === "commit"}
                    type="button"
                    disabled={!canCommit}
                    onClick={onCommit}
                    className={styles.button}>
                    {busy === "commit" ? "Importing…" : "Import posters"}
                  </Button>
                  <Button
                    variant="outline"
                    loading={busy === "discard"}
                    type="button"
                    disabled={!batch || Boolean(busy)}
                    onClick={onDiscard}
                    className={`${styles.button} ${styles.quiet}`}>
                    {busy === "discard" ? "Discarding…" : "Discard staged files"}
                  </Button>
                </div>
              </li>
            </ol>

            {rejectedFiles.length > 0 && (
              <ul className={`${styles.issues} ${styles.bad}`} aria-label="Rejected image files">
                {rejectedFiles.map((item) => (
                  <li key={`${item.name}-${item.reason}`}>
                    {item.name || "(no name)"}: {item.reason}
                  </li>
                ))}
              </ul>
            )}

            {stagedImages.length > 0 && (
              <Disclosure className={styles.staged} label={<>{stagedImages.length} staged image{stagedImages.length === 1 ? "" : "s"}</>}>
                <Table className={styles.table}>
                  <TableHeader>
                    <TableRow>
                      <TableHead>File</TableHead>
                      <TableHead>Size</TableHead>
                      <TableHead>Dimensions</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {imageRows.map((image) => (
                      <TableRow key={image.name}>
                        <TableCell>{image.name}</TableCell>
                        <TableCell>{kb(image.size)}</TableCell>
                        <TableCell>
                          {image.width} × {image.height}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
                {stagedImages.length > 8 && (
                  <Button
                    variant="link"
                    size="sm"
                    onClick={() => setShowAllImages((value) => !value)}
                    type="button"
                    className={styles.linkBtn}>
                    {showAllImages ? "Show fewer" : `Show all ${stagedImages.length}`}
                  </Button>
                )}
              </Disclosure>
            )}

            {report && (
              <>
                <div className={styles.summary} aria-label="Import summary">
                  <span>
                    Rows <strong>{report.summary.rows_total}</strong>
                  </span>
                  <span className={styles.ok}>
                    Accepted <strong>{report.summary.rows_accepted}</strong>
                  </span>
                  <span className={report.summary.rows_rejected ? styles.bad : ""}>
                    Rejected <strong>{report.summary.rows_rejected}</strong>
                  </span>
                  <span>
                    Blank rows skipped <strong>{report.summary.rows_skipped}</strong>
                  </span>
                  <span>
                    Unused images <strong>{report.summary.unreferenced_images}</strong>
                  </span>
                </div>
                {report.errors.length > 0 && (
                  <ul className={`${styles.issues} ${styles.bad}`} aria-label="Errors">
                    {report.errors.map((issue, index) => (
                      <li key={`e${index}`}>
                        {issue.row ? `Row ${issue.row}: ` : ""}
                        {issue.message}
                      </li>
                    ))}
                  </ul>
                )}
                {report.warnings.length > 0 && (
                  <ul className={`${styles.issues} ${styles.warn}`} aria-label="Warnings">
                    {report.warnings.map((issue, index) => (
                      <li key={`w${index}`}>
                        {issue.row ? `Row ${issue.row}: ` : ""}
                        {issue.message}
                      </li>
                    ))}
                  </ul>
                )}
                <p className={report.summary.can_import ? styles.ok : styles.bad}>
                  {report.summary.can_import
                    ? "Ready to import."
                    : "Fix the problems above. Upload a corrected CSV or add the missing images to this batch and it is checked again."}
                </p>
              </>
            )}
          </>
        )}
      </section>

      <section className={styles.panel} aria-labelledby="poster-list-title">
        <div className={styles.panelHead}>
          <h2 id="poster-list-title">Posters ({posters.length})</h2>
          {hasPosters && (
            <span className={styles.hint}>
              Showing {Math.min(shown, filtered.length)} of {filtered.length}
            </span>
          )}
        </div>

        {hasPosters && (
          <div className={styles.filterBar}>
            <Label className={styles.searchField}>
              <span>Search</span>
              <Input onChange={(event) => setQuery(event.target.value)} placeholder="Title, author, department or filename" type="search" value={query} />
            </Label>
            {departments.length > 0 && (
              <Label className={styles.selectField}>
                <span>Department</span>
                <NativeSelect onChange={(event) => setDepartment(event.target.value)} value={department}>
                  <option value="">All departments</option>
                  {departments.map((dept) => (
                    <option key={dept} value={dept}>
                      {dept}
                    </option>
                  ))}
                </NativeSelect>
              </Label>
            )}
            <Label className={styles.selectField}>
              <span>Sort</span>
              <NativeSelect onChange={(event) => setSort(event.target.value as SortKey)} value={sort}>
                <option value="order">Book order</option>
                <option value="title">Title A–Z</option>
                <option value="page">Page number</option>
              </NativeSelect>
            </Label>
            <div className="poster-view-toggle ml-auto">
              <ViewToggle label="Show posters as" onChange={setView} value={view} />
            </div>
            {(query || department) && (
              <Button
                variant="link"
                size="sm"
                onClick={() => {
                  setQuery("");
                  setDepartment("");
                }}
                type="button"
                className={styles.linkBtn}>
                Clear filters
              </Button>
            )}
          </div>
        )}

        {loading ? (
          <p className={styles.hint} role="status">
            <Loading inline label="Loading posters" />
          </p>
        ) : loadError ? (
          <div className={styles.errorBox} role="alert">
            <p>{loadError}</p>
            <Button
              variant="outline"
              onClick={() => void load()}
              type="button"
              className={styles.button}>
              Try again
            </Button>
          </div>
        ) : !hasPosters ? (
          <p className={styles.empty}>No posters have been imported for this conference yet.</p>
        ) : filtered.length === 0 ? (
          <p className={styles.empty}>No posters match those filters.</p>
        ) : (
          <>
            {view === "grid" ? (
              <ul aria-label="Posters" className="m-0 grid list-none grid-cols-[repeat(auto-fill,minmax(min(100%,210px),1fr))] gap-4 p-0">
                {filtered.slice(0, shown).map((poster, rowIndex) => (
                  <li
                    className={`${dragId === poster.id ? "opacity-50" : ""} ${dropIndex === rowIndex && dragId && dragId !== poster.id ? "outline-2 outline-offset-2 outline-dashed outline-marigold" : ""} rounded-2xl`}
                    draggable={canReorder}
                    key={poster.id}
                    onDragEnd={() => {
                      setDragId(null);
                      setDropIndex(null);
                    }}
                    onDragOver={(event) => {
                      if (!canReorder || !dragId) return;
                      event.preventDefault();
                      setDropIndex(rowIndex);
                    }}
                    onDragStart={() => canReorder && setDragId(poster.id)}
                    onDrop={(event) => {
                      event.preventDefault();
                      if (dragId && canReorder) movePoster(dragId, rowIndex);
                      setDragId(null);
                      setDropIndex(null);
                    }}
                  >
                    <Card className="h-full gap-0 overflow-hidden rounded-2xl border-border p-0 shadow-xs">
                      <button
                        aria-label={`View ${poster.title}`}
                        className="block cursor-zoom-in border-0 bg-[#eef7f6] p-3"
                        onClick={() => setPreviewId(poster.id)}
                        title="View poster"
                        type="button"
                      >
                        <Thumb
                          alt=""
                          className="!mx-auto !block !aspect-[1/1.414] !h-auto !w-full !max-w-[180px] overflow-hidden rounded-md bg-white shadow-sm [&>img]:!size-full [&>img]:!object-cover"
                          conferenceId={conferenceId}
                          posterId={poster.id}
                        />
                      </button>
                      <CardContent className="grid flex-1 content-start gap-1.5 px-3.5 pt-3 pb-3.5">
                        <p className="m-0 text-[12px] font-semibold text-[#8a5a00]">
                          #{String(poster.position).padStart(2, "0")}
                          {poster.page ? ` · Page ${poster.page}` : ""}
                        </p>
                        <button
                          className="cursor-pointer border-0 bg-transparent p-0 text-left text-[14.5px] leading-snug font-semibold text-peacock hover:text-[#0f6169]"
                          onClick={() => setPreviewId(poster.id)}
                          type="button"
                        >
                          {poster.title}
                        </button>
                        <p className="m-0 line-clamp-2 text-[13px] text-muted-foreground">{poster.authors}</p>
                        {poster.department && <p className="m-0 truncate text-[12.5px] text-muted-foreground">{poster.department}</p>}
                      </CardContent>
                      {canEdit && (
                        <div className="flex items-center gap-1.5 border-t border-border px-3 py-2">
                          <Button
                            aria-label={`Move ${poster.title} up`}
                            disabled={!canReorder || rowIndex === 0}
                            onClick={() => movePoster(poster.id, rowIndex - 1)}
                            className="text-[#1d3336] hover:text-[#1d3336]"
                            size="icon-xs"
                            title={canReorder ? "Move up" : "Clear the search and filters and sort by book order to reorder"}
                            type="button"
                            variant="subtle"
                          >
                            ↑
                          </Button>
                          <Button
                            aria-label={`Move ${poster.title} down`}
                            disabled={!canReorder || rowIndex === filtered.length - 1}
                            onClick={() => movePoster(poster.id, rowIndex + 1)}
                            className="text-[#1d3336] hover:text-[#1d3336]"
                            size="icon-xs"
                            title={canReorder ? "Move down" : "Clear the search and filters and sort by book order to reorder"}
                            type="button"
                            variant="subtle"
                          >
                            ↓
                          </Button>
                          <span className="flex-1" />
                          <Button disabled={Boolean(busy)} onClick={() => openEdit(poster)} size="sm" type="button" variant="link-destructive">
                            Edit
                          </Button>
                          {canDelete && (
                            <Button disabled={Boolean(busy)} onClick={() => setDeleteTarget(poster)} size="sm" type="button" variant="link-destructive">
                              Delete
                            </Button>
                          )}
                        </div>
                      )}
                    </Card>
                  </li>
                ))}
              </ul>
            ) : (
            <div className={styles.tableScroll}>
              <Table className={styles.table}>
                <TableHeader>
                  <TableRow>
                    <TableHead>Poster</TableHead>
                    <TableHead>#</TableHead>
                    <TableHead>Title</TableHead>
                    <TableHead>Authors</TableHead>
                    <TableHead>Department</TableHead>
                    <TableHead>Page</TableHead>
                    <TableHead>File</TableHead>
                    {canEdit && <TableHead aria-label="Actions" />}
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {filtered.slice(0, shown).map((poster, rowIndex) => (
                    <TableRow
                      className={`${styles.draggableRow} ${dragId === poster.id ? styles.dragging : ""} ${dropIndex === rowIndex && dragId && dragId !== poster.id ? styles.dropHere : ""}`}
                      draggable={canReorder}
                      key={poster.id}
                      onDragEnd={() => {
                        setDragId(null);
                        setDropIndex(null);
                      }}
                      onDragOver={(event) => {
                        if (!canReorder || !dragId) return;
                        event.preventDefault();
                        setDropIndex(rowIndex);
                      }}
                      onDragStart={() => canReorder && setDragId(poster.id)}
                      onDrop={(event) => {
                        event.preventDefault();
                        if (dragId && canReorder) movePoster(dragId, rowIndex);
                        setDragId(null);
                        setDropIndex(null);
                      }}
                    >
                      <TableCell>
                        <button className={styles.thumbBtn} onClick={() => setPreviewId(poster.id)} title="View poster" type="button" aria-label={`View ${poster.title}`}>
                          <Thumb conferenceId={conferenceId} posterId={poster.id} alt="" />
                        </button>
                      </TableCell>
                      <TableCell className={styles.pos}>{String(poster.position).padStart(2, "0")}</TableCell>
                      <TableCell>
                        <button className={styles.titleBtn} onClick={() => setPreviewId(poster.id)} type="button">
                          {poster.title}
                        </button>
                        {poster.abstract && <p className={styles.abstract}>{poster.abstract}</p>}
                      </TableCell>
                      <TableCell>{poster.authors}</TableCell>
                      <TableCell>{poster.department || "—"}</TableCell>
                      <TableCell>{poster.page ?? "—"}</TableCell>
                      <TableCell>
                        <small>{poster.filename}</small>
                      </TableCell>
                      {canEdit && (
                        <TableCell className={styles.actions}>
                          <Button
                            variant="subtle"
                            size="icon-xs"
                            disabled={!canReorder || rowIndex === 0}
                            onClick={() => movePoster(poster.id, rowIndex - 1)}
                            title={canReorder ? "Move up" : "Clear the search and filters and sort by book order to reorder"}
                            type="button"
                            aria-label={`Move ${poster.title} up`}
                            className={cn(styles.iconBtn, "text-[#1d3336] hover:text-[#1d3336]")}>
                            ↑
                          </Button>
                          <Button
                            variant="subtle"
                            size="icon-xs"
                            disabled={!canReorder || rowIndex === filtered.length - 1}
                            onClick={() => movePoster(poster.id, rowIndex + 1)}
                            title={canReorder ? "Move down" : "Clear the search and filters and sort by book order to reorder"}
                            type="button"
                            aria-label={`Move ${poster.title} down`}
                            className={cn(styles.iconBtn, "text-[#1d3336] hover:text-[#1d3336]")}>
                            ↓
                          </Button>
                          <Button
                            variant="link-destructive"
                            size="sm"
                            disabled={Boolean(busy)}
                            onClick={() => openEdit(poster)}
                            type="button"
                            className={styles.textBtn}>
                            Edit
                          </Button>
                          {canDelete && (
                            <Button
                              variant="link-destructive"
                              size="sm"
                              disabled={Boolean(busy)}
                              onClick={() => setDeleteTarget(poster)}
                              type="button"
                              className={styles.textBtn}>
                              Delete
                            </Button>
                          )}
                        </TableCell>
                      )}
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
            )}
            {filtered.length > shown && (
              <Button
                variant="outline"
                onClick={() => setShown((value) => value + PAGE_SIZE)}
                type="button"
                className={`${styles.button} ${styles.quiet}`}>
                Show {Math.min(PAGE_SIZE, filtered.length - shown)} more
              </Button>
            )}
          </>
        )}
      </section>

      {previewPoster && !deleteTarget && !confirmClear && (
        <Dialog onOpenChange={(open) => !open && setPreviewId(null)} open>
          <DialogContent aria-describedby={undefined} className={cn(styles.modalDialog, styles.wide, "w-[min(820px,calc(100%-2rem))] max-w-none sm:max-w-none max-h-[92dvh] overflow-y-auto")} showCloseButton={false}>
            <div className={styles.modalTop}>
              <div>
                <DialogTitle className="text-[22px]">{previewPoster.title}</DialogTitle>
                <p className={styles.hint}>
                  {previewPoster.authors}
                  {previewPoster.department ? ` · ${previewPoster.department}` : ""} · Page {previewPoster.page ?? "—"}
                </p>
              </div>
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label="Close"
                onClick={() => setPreviewId(null)}
                type="button"
                className={styles.close}>
                ×
              </Button>
            </div>
            <div className={styles.imageBox}>
              {previewUrl ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img alt={previewPoster.title} src={previewUrl} />
              ) : (
                <p className={styles.hint}><Loading inline label="Loading poster image" /></p>
              )}
            </div>
            {previewPoster.abstract && (
              <div>
                <b className={styles.miniLabel}>Abstract</b>
                <p className={styles.abstractFull}>{previewPoster.abstract}</p>
              </div>
            )}
            <div className={styles.modalActions}>
              <span className={styles.hint}>
                {previewIndex + 1} of {filtered.length}
              </span>
              <Button
                variant="outline"
                disabled={previewIndex <= 0}
                onClick={() => stepPreview(-1)}
                type="button"
                className={`${styles.button} ${styles.quiet}`}>
                ← Previous
              </Button>
              <Button
                variant="outline"
                disabled={previewIndex >= filtered.length - 1}
                onClick={() => stepPreview(1)}
                type="button"
                className={`${styles.button} ${styles.quiet}`}>
                Next →
              </Button>
            </div>
          </DialogContent>
        </Dialog>
      )}

      {editTarget && (
        <Dialog onOpenChange={(open) => !open && busy !== "edit" && setEditTarget(null)} open>
          <DialogContent aria-describedby={undefined} className={cn(styles.modalDialog, styles.wide, "w-[min(820px,calc(100%-2rem))] max-w-none sm:max-w-none max-h-[92dvh] overflow-y-auto")} showCloseButton={false}>
            <DialogTitle>Edit poster</DialogTitle>
            <p className={styles.hint}>
              Changes apply to the book straight away: the contents page, preview and any new PDF. The image file ({editTarget.filename}) cannot be changed here.
            </p>
            {formError && (
              <p className={styles.formError} role="alert">
                {formError}
              </p>
            )}
            <div className={styles.formGrid}>
              <Label className={styles.formWide}>
                <span>Title</span>
                <Input maxLength={5000} onChange={(event) => setForm({ ...form, title: event.target.value })} value={form.title} />
              </Label>
              <Label className={styles.formWide}>
                <span>Authors (separate with ;)</span>
                <Input maxLength={5000} onChange={(event) => setForm({ ...form, authors: event.target.value })} value={form.authors} />
              </Label>
              <Label>
                <span>Department</span>
                <Input maxLength={5000} onChange={(event) => setForm({ ...form, department: event.target.value })} value={form.department} />
              </Label>
              <Label>
                <span>Poster number</span>
                <Input inputMode="numeric" onChange={(event) => setForm({ ...form, page: event.target.value })} placeholder="Optional" value={form.page} />
              </Label>
              <Label className={styles.formWide}>
                <span>Abstract</span>
                <Textarea maxLength={5000} onChange={(event) => setForm({ ...form, abstract: event.target.value })} rows={6} value={form.abstract} />
              </Label>
            </div>
            <div className={styles.modalActions}>
              <Button
                variant="outline"
                disabled={busy === "edit"}
                onClick={() => setEditTarget(null)}
                type="button"
                className={`${styles.button} ${styles.quiet}`}>
                Cancel
              </Button>
              <SaveButton
                confirmDescription="The poster's new details will be used on the contents page, in the preview and in any new PDF."
                loading={busy === "edit"}
                onSave={onSaveEdit}
              >
                {busy === "edit" ? "Saving…" : "Save changes"}
              </SaveButton>
            </div>
          </DialogContent>
        </Dialog>
      )}

      {deleteTarget && (
        <AlertDialog onOpenChange={(open) => !open && busy !== "delete" && setDeleteTarget(null)} open>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>Delete poster?</AlertDialogTitle>
              <AlertDialogDescription>
                Delete “{deleteTarget.title}” ({deleteTarget.filename}) from this volume? Its image file is removed too.
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <Button
                variant="outline"
                disabled={busy === "delete"}
                onClick={() => setDeleteTarget(null)}
                type="button"
                className={`${styles.button} ${styles.quiet}`}>
                Cancel
              </Button>
              <Button
                variant="destructive"
                loading={busy === "delete"}
                disabled={busy === "delete"}
                onClick={onDelete}
                type="button"
                className={`${styles.button} ${styles.danger}`}>
                {busy === "delete" ? "Deleting…" : "Delete poster"}
              </Button>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      )}

      {confirmClear && (
        <AlertDialog onOpenChange={(open) => !open && busy !== "clear" && setConfirmClear(false)} open>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>Clear all posters?</AlertDialogTitle>
              <AlertDialogDescription>
                This removes all {posters.length} posters and their image files from this conference so you can import a corrected batch. It cannot be undone.
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <Button
                variant="outline"
                disabled={busy === "clear"}
                onClick={() => setConfirmClear(false)}
                type="button"
                className={`${styles.button} ${styles.quiet}`}>
                Cancel
              </Button>
              <Button
                variant="destructive"
                loading={busy === "clear"}
                disabled={busy === "clear"}
                onClick={onClear}
                type="button"
                className={`${styles.button} ${styles.danger}`}>
                {busy === "clear" ? "Clearing…" : "Clear all"}
              </Button>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      )}

      {toast && (
        <div className={`${styles.toast} ${toast.tone === "error" ? styles.toastError : ""}`} role={toast.tone === "error" ? "alert" : "status"}>
          <span>{toast.text}</span>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="Dismiss message"
            onClick={() => setToast(null)}
            type="button">
            ×
          </Button>
        </div>
      )}
    </div>
  );
}
