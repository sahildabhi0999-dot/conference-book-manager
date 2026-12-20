"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Conference, PaperMetadata, PaperReview, ResearchPaper } from "../lib/admin-api";
import { useUniversityIdentity } from "../lib/university-identity";
import { ReadOnlyFence } from "./read-only-fence";
import {
  errorMessage,
  fieldErrors,
  getResearchPaper,
  getResearchPaperFile,
  listResearchPapers,
  processUploadedPaper,
  retryPaperExtraction,
  finalizeResearchPaper,
  savePaperReview,
  SESSION_KEY,
} from "../lib/admin-api";
import styles from "./paper-review.module.css";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { FormActions, SaveButton, useConfirm } from "@/components/ui/confirm";
import { Slider } from "@/components/ui/slider";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Checkbox } from "@/components/ui/checkbox";
import { Loading } from "@/components/ui/loading";
import { Label } from "@/components/ui/label";

type Props = {
  conference: Conference;
  conferenceId: string;
  paperId: string;
};

type ReviewTab = "meta" | "final" | "format";

type PaperStyle = {
  title: number;
  abstract: number;
  lineHeight: number;
  sideMargin: number;
};

const DEFAULT_STYLE: PaperStyle = {
  title: 18,
  abstract: 11.3,
  lineHeight: 1.58,
  sideMargin: 20,
};
const EMAIL_PATTERN = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

function metadataToReview(metadata: PaperMetadata | null, fallbackTitle: string): PaperReview {
  return {
    title: metadata?.title ?? fallbackTitle,
    authors: metadata?.authors ?? [],
    author_emails: metadata?.author_emails ?? [],
    author_affiliations: metadata?.author_affiliations ?? [],
    affiliations: metadata?.affiliations ?? [],
    abstract: metadata?.abstract ?? "",
    keywords: metadata?.keywords ?? [],
  };
}

function displayTitle(paper: ResearchPaper): string {
  const title = paper.reviewed_metadata?.title ?? paper.extracted_metadata?.title;
  if (title?.trim()) return title;
  return paper.original_filename.replace(/\.[^.]+$/, "").replace(/[_-]+/g, " ").trim();
}

function stageClass(done: boolean, current: boolean): string {
  if (current) return styles.stageCurrent;
  return done ? styles.stageDone : "";
}

export function PaperReview({ conference, conferenceId, paperId }: Props) {
  const [confirm, confirmDialog] = useConfirm();
  const router = useRouter();
  const { canEdit } = useUniversityIdentity();
  const [paper, setPaper] = useState<ResearchPaper | null>(null);
  const [order, setOrder] = useState<ResearchPaper[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [orderError, setOrderError] = useState("");
  const [fileUrl, setFileUrl] = useState("");
  const [fileError, setFileError] = useState("");
  const [fileLoading, setFileLoading] = useState(false);
  const [review, setReview] = useState<PaperReview>({
    title: "",
    authors: [],
    author_emails: [],
    author_affiliations: [],
    affiliations: [],
    abstract: "",
    keywords: [],
  });
  const initialReview = useRef<PaperReview | null>(null);
  const [tab, setTab] = useState<ReviewTab>("meta");
  const [saving, setSaving] = useState(false);
  const [processing, setProcessing] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState("");
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [notice, setNotice] = useState("");
  const [zoom, setZoom] = useState(1);
  const [overrideOn, setOverrideOn] = useState(false);
  const [paperStyle, setPaperStyle] = useState<PaperStyle>(DEFAULT_STYLE);
  const measureRef = useRef<HTMLDivElement>(null);
  const previewContentRef = useRef<HTMLDivElement>(null);

  const currentIndex = order.findIndex((item) => item.id === paperId);
  const paperNumber = currentIndex >= 0 ? currentIndex + 1 : 1;
  const metadata = paper?.reviewed_metadata ?? paper?.extracted_metadata ?? null;
  const extracted = paper?.extracted_metadata ?? null;
  const titleWasEdited = Boolean(
    paper && review.title !== (extracted?.title ?? displayTitle(paper)),
  );
  const abstractWasEdited = Boolean(
    paper && review.abstract !== (extracted?.abstract ?? ""),
  );

  const isDirty = useMemo(() => {
    if (!initialReview.current) return false;
    return (
      review.title !== initialReview.current.title ||
      review.abstract !== initialReview.current.abstract ||
      JSON.stringify(review.authors) !== JSON.stringify(initialReview.current.authors) ||
      JSON.stringify(review.author_emails) !== JSON.stringify(initialReview.current.author_emails) ||
      JSON.stringify(review.author_affiliations) !== JSON.stringify(initialReview.current.author_affiliations) ||
      JSON.stringify(review.affiliations) !== JSON.stringify(initialReview.current.affiliations) ||
      JSON.stringify(review.keywords) !== JSON.stringify(initialReview.current.keywords)
    );
  }, [review]);

  const setField = <K extends keyof PaperReview>(key: K, value: PaperReview[K]) => {
    setReview((current) => ({ ...current, [key]: value }));
    setSaved(false);
    setErrors((current) => ({ ...current, [key]: "" }));
  };

  const loadPaper = useCallback(async () => {
    const token = window.sessionStorage.getItem(SESSION_KEY);
    if (!token) {
      setLoadError("Your university session is unavailable. Sign in again to continue.");
      setLoading(false);
      return;
    }
    setLoading(true);
    setLoadError("");
    try {
      const item = await getResearchPaper(conferenceId, paperId, token);
      setPaper(item);
      const rev = metadataToReview(item.reviewed_metadata ?? item.extracted_metadata, displayTitle(item));
      setReview(rev);
      initialReview.current = rev;
    } catch (requestError: unknown) {
      setLoadError(errorMessage(requestError));
    } finally {
      setLoading(false);
    }

    try {
      setOrder(await listResearchPapers(conferenceId, token));
      setOrderError("");
    } catch (requestError: unknown) {
      setOrderError(errorMessage(requestError));
    }
  }, [conferenceId, paperId]);

  useEffect(() => {
    void loadPaper();
  }, [loadPaper]);

  const loadOriginal = useCallback(async () => {
    const token = window.sessionStorage.getItem(SESSION_KEY);
    if (!token) {
      setFileError("Your university session is unavailable. Sign in again to continue.");
      return;
    }
    setFileLoading(true);
    setFileError("");
    setFileUrl("");
    try {
      const file = await getResearchPaperFile(conferenceId, paperId, token);
      setFileUrl(URL.createObjectURL(file));
    } catch (requestError: unknown) {
      setFileError(errorMessage(requestError));
    } finally {
      setFileLoading(false);
    }
  }, [conferenceId, paperId]);

  useEffect(() => {
    if (paper?.id) void loadOriginal();
  }, [loadOriginal, paper?.id]);

  useEffect(() => {
    if (!fileUrl) return;
    return () => URL.revokeObjectURL(fileUrl);
  }, [fileUrl]);

  const paperUrl = useMemo(
    () => `/university/conferences/${encodeURIComponent(conferenceId)}/books/research-paper`,
    [conferenceId],
  );
  const extractedComplete = Boolean(paper?.extracted_metadata) || paper?.extraction_status === "complete";
  const isFinalized = paper?.processing_status === "finalized";
  const isReviewed = Boolean(paper?.reviewed_metadata) || paper?.processing_status === "reviewed" || isFinalized;
  const [finalizing, setFinalizing] = useState(false);

  /** Saves the review; resolves to whether it was saved. */
  const save = async (): Promise<boolean> => {
    const token = window.sessionStorage.getItem(SESSION_KEY);
    if (!token) {
      setError("Your university session is unavailable. Sign in again to continue.");
      return false;
    }
    if (!review.title.trim()) {
      setErrors((current) => ({ ...current, title: "Paper title cannot be blank." }));
      return false;
    }

    setSaving(true);
    setError("");
    setErrors({});
    setSaved(false);
    const payload: PaperReview = {
      title: review.title,
      authors: review.authors.map((value) => value.trim()).filter(Boolean),
      author_emails: review.authors
        .map((value, index) => value.trim() ? review.author_emails[index]?.trim() ?? "" : "")
        .filter((_, index) => review.authors[index]?.trim()),
      author_affiliations: review.authors
        .map((value, index) => value.trim() ? review.author_affiliations[index]?.trim() ?? "" : "")
        .filter((_, index) => review.authors[index]?.trim()),
      affiliations: review.affiliations.map((value) => value.trim()).filter(Boolean),
      abstract: review.abstract,
      keywords: review.keywords.map((value) => value.trim()).filter(Boolean),
    };
    try {
      const updated = await savePaperReview(conferenceId, paperId, payload, token);
      setPaper(updated);
      const rev = metadataToReview(updated.reviewed_metadata, displayTitle(updated));
      setReview(rev);
      initialReview.current = rev;
      setSaved(true);
      setNotice("Changes saved. The original upload is unchanged.");
      window.setTimeout(() => setNotice(""), 3200);
      return true;
    } catch (requestError: unknown) {
      setError(errorMessage(requestError));
      setErrors(fieldErrors(requestError));
      return false;
    } finally {
      setSaving(false);
    }
  };

  const processPaper = async () => {
    const token = window.sessionStorage.getItem(SESSION_KEY);
    if (!token) {
      setError("Your university session is unavailable. Sign in again to continue.");
      return;
    }
    setProcessing(true);
    setError("");
    try {
      const isRetry = paper?.processing_status === "failed";
      const updated = isRetry
        ? await retryPaperExtraction(conferenceId, paperId, token)
        : await processUploadedPaper(conferenceId, paperId, token);
      setPaper(updated);
      const rev = metadataToReview(updated.reviewed_metadata ?? updated.extracted_metadata, displayTitle(updated));
      setReview(rev);
      initialReview.current = rev;
      setNotice(isRetry ? "Extraction retried successfully." : "Paper extraction complete.");
      window.setTimeout(() => setNotice(""), 3200);
    } catch (requestError: unknown) {
      setError(errorMessage(requestError));
    } finally {
      setProcessing(false);
    }
  };

  const updateAuthor = (
    key: "authors" | "author_emails" | "author_affiliations",
    index: number,
    value: string,
  ) => {
    const list = [...review[key]];
    while (list.length <= index) list.push("");
    list[index] = value;
    setField(key, list);
  };

  const removeAuthor = (index: number) => {
    setReview((current) => ({
      ...current,
      authors: current.authors.filter((_, entry) => entry !== index),
      author_emails: current.author_emails.filter((_, entry) => entry !== index),
      author_affiliations: current.author_affiliations.filter((_, entry) => entry !== index),
    }));
    setSaved(false);
  };

  const moveAuthor = (from: number, to: number) => {
    if (to < 0 || to >= authorCount) return;
    const move = (list: string[]) => {
      const next = [...list];
      while (next.length <= Math.max(from, to)) next.push("");
      const [item] = next.splice(from, 1);
      next.splice(to, 0, item);
      return next;
    };
    setReview((current) => ({
      ...current,
      authors: move(current.authors),
      author_emails: move(current.author_emails),
      author_affiliations: move(current.author_affiliations),
    }));
    setSaved(false);
  };

  const updateArray = (key: "affiliations" | "keywords", index: number, value: string) => {
    const values = [...review[key]];
    values[index] = value;
    setField(key, values);
  };

  const authorCount = Math.max(
    1,
    review.authors.length,
    review.author_emails.length,
    review.author_affiliations.length,
  );

  const addKeyword = (value: string) => {
    const keyword = value.trim();
    if (!keyword || review.keywords.includes(keyword)) return;
    setField("keywords", [...review.keywords, keyword]);
  };

  const previousPaper = currentIndex > 0 ? order[currentIndex - 1] : null;
  const nextPaper = currentIndex >= 0 && currentIndex < order.length - 1 ? order[currentIndex + 1] : null;

  const navigateToPaper = async (targetPaper: ResearchPaper | null) => {
    if (!targetPaper) return;
    if (isDirty) {
      const confirmLeave = await confirm({
        title: "Leave without saving?",
        description: "You have unsaved changes to this manuscript.",
        confirmLabel: "Leave without saving",
        cancelLabel: "Stay on this page",
        tone: "destructive",
      });
      if (!confirmLeave) return;
    }
    router.push(
      `/university/conferences/${encodeURIComponent(conferenceId)}/books/research-paper/papers/${encodeURIComponent(targetPaper.id)}/review`,
    );
  };

  const handleBackToPapers = async () => {
    if (isDirty) {
      const confirmLeave = await confirm({
        title: "Leave without saving?",
        description: "You have unsaved changes to this manuscript.",
        confirmLabel: "Leave without saving",
        cancelLabel: "Stay on this page",
        tone: "destructive",
      });
      if (!confirmLeave) return;
    }
    router.push(paperUrl);
  };

  const finalize = async () => {
    const invalidEmail = review.author_emails.some((email) => email && !EMAIL_PATTERN.test(email));
    if (invalidEmail) {
      setError("Fix the author email before finalizing.");
      return;
    }
    const token = window.sessionStorage.getItem(SESSION_KEY);
    if (!token) {
      setError("Your university session is unavailable. Sign in again to continue.");
      return;
    }
    // Unsaved edits (or a paper never reviewed) are saved first, so what is finalized is what is shown.
    if ((isDirty || !paper?.reviewed_metadata) && !(await save())) return;
    setFinalizing(true);
    setError("");
    try {
      const updated = await finalizeResearchPaper(conferenceId, paperId, token);
      setPaper(updated);
      setNotice("Paper finalized. Editing it again reopens it for review.");
      window.setTimeout(() => setNotice(""), 3200);
    } catch (requestError: unknown) {
      setError(errorMessage(requestError));
    } finally {
      setFinalizing(false);
    }
  };

  const setStyle = (key: keyof PaperStyle, value: number) => {
    setPaperStyle((current) => ({ ...current, [key]: value }));
  };

  const restoreStyle = () => {
    setPaperStyle(DEFAULT_STYLE);
    setOverrideOn(false);
    setNotice("This paper follows the Formatting Template again.");
    window.setTimeout(() => setNotice(""), 3200);
  };

  const fitToOnePage = () => {
    const source = measureRef.current?.querySelector("article");
    if (!source || !overrideOn) return;
    const fits = (candidate: PaperStyle) => {
      const clone = source.cloneNode(true) as HTMLElement;
      clone.style.paddingLeft = `${candidate.sideMargin}mm`;
      clone.style.paddingRight = `${candidate.sideMargin}mm`;
      const title = clone.querySelector("h2");
      if (title) title.style.fontSize = `${candidate.title}pt`;
      const abstractEl = clone.getElementsByClassName(styles.previewAbstract).item(0) as HTMLElement | null;
      if (abstractEl) {
        abstractEl.style.fontSize = `${candidate.abstract}pt`;
        abstractEl.style.lineHeight = String(candidate.lineHeight);
      }
      measureRef.current?.append(clone);
      const result = clone.scrollHeight <= clone.clientHeight + 1;
      clone.remove();
      return result;
    };

    const candidate = { ...paperStyle };
    let attempts = 0;
    while (!fits(candidate) && candidate.abstract > 9 && attempts++ < 40) {
      candidate.abstract = Math.max(9, +(candidate.abstract - 0.1).toFixed(1));
    }
    attempts = 0;
    while (!fits(candidate) && candidate.lineHeight > 1.3 && attempts++ < 20) {
      candidate.lineHeight = Math.max(1.3, +(candidate.lineHeight - 0.02).toFixed(2));
    }
    attempts = 0;
    while (!fits(candidate) && candidate.title > 14 && attempts++ < 8) {
      candidate.title = Math.max(14, +(candidate.title - 0.5).toFixed(1));
    }

    const fitsPage = fits(candidate);
    setPaperStyle(candidate);
    setNotice(fitsPage
      ? "Fitted to one page within the allowed limits."
      : "Still too long within the limits. Shorten the abstract in Extracted metadata.");
    window.setTimeout(() => setNotice(""), 3200);
  };

  if (loading) {
    return <p className={styles.state} role="status"><Loading inline label="Loading paper review" /></p>;
  }
  if (loadError || !paper) {
    return (
      <section className={styles.state} role="alert">
        <p>{loadError || "Paper not found."}</p>
        <Button
          variant="link"
          size="sm"
          onClick={() => void loadPaper()}
          type="button"
          className={styles.textButton}>Try again</Button>
        <Button asChild variant="link" size="sm"><Link href={paperUrl} className={styles.textButton}>Research papers</Link></Button>
      </section>
    );
  }

  const paperCount = order.length || 1;
  const currentPaperTitle = review.title || displayTitle(paper);

  return (
    <div className={styles.screen}>
      <header className={styles.heading}>
        <div className={styles.headingMain}>
          <nav aria-label="Breadcrumb" className={styles.breadcrumb}>
            <Link href="/university">Conferences</Link>
            <span aria-hidden="true">/</span>
            <Link href={`/university/conferences/${encodeURIComponent(conferenceId)}/books`}>{conference.title}</Link>
            <span aria-hidden="true">/</span>
            <Button
              variant="link-muted"
              size="sm"
              onClick={handleBackToPapers}
              type="button"
              className={styles.crumbButton}>Research papers</Button>
            <span aria-hidden="true">/</span>
            <b>Paper {String(paperNumber).padStart(2, "0")}</b>
          </nav>
          <h1>Paper {String(paperNumber).padStart(2, "0")} <span>of {paperCount}, one page in the final book</span></h1>
          <ol aria-label="Paper progress" className={styles.progress}>
            <li className={stageClass(true, false)}>Uploaded<small>{new Intl.DateTimeFormat(undefined, { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" }).format(new Date(paper.created_at))}</small></li>
            <li className={stageClass(extractedComplete, paper.processing_status === "processing")}>Extracted<small>{paper.extraction_status ?? "Automatic"}</small></li>
            <li aria-current={!isReviewed ? "step" : undefined} className={stageClass(isReviewed, !isReviewed)}>Edited<small>{isReviewed ? "Saved" : "You are here"}</small></li>
            <li className={stageClass(isFinalized, false)}>Finalized{isFinalized && <small>Done</small>}</li>
            <li>Included in book</li>
          </ol>
          {orderError && <p className={styles.orderNote} role="status">Paper order is unavailable: {orderError}</p>}
        </div>
        <div className={styles.tools}>
          <div className={styles.pager}>
            <Button
              variant="ghost"
              size="icon-xs"
              aria-label="Previous paper"
              disabled={!previousPaper}
              onClick={() => navigateToPaper(previousPaper)}
              title={previousPaper ? `Go to Paper ${paperNumber - 1}` : "This is the first paper"}
              type="button"
              className={cn(styles.iconButton, "text-[#3e5457] hover:bg-transparent hover:text-peacock")}>
              <ArrowIcon direction="left" />
            </Button>
            <b>{paperNumber} / {paperCount}</b>
            <Button
              variant="ghost"
              size="icon-xs"
              aria-label="Next paper"
              disabled={!nextPaper}
              onClick={() => navigateToPaper(nextPaper)}
              title={nextPaper ? `Go to Paper ${paperNumber + 1}` : "This is the last paper"}
              type="button"
              className={cn(styles.iconButton, "text-[#3e5457] hover:bg-transparent hover:text-peacock")}>
              <ArrowIcon direction="right" />
            </Button>
          </div>
          {canEdit && (paper.processing_status === "uploaded" || paper.processing_status === "failed" || paper.processing_status === "processing") && (
            <Button
              variant="outline"
              loading={processing}
              disabled={processing}
              onClick={() => void processPaper()}
              type="button"
              className={styles.button}>
              {processing ? "Processing…" : paper.processing_status === "uploaded" ? "Process paper" : "Retry extraction"}
            </Button>
          )}
          <Button
            variant="outline"
            onClick={handleBackToPapers}
            type="button"
            className={styles.button}>
            Back to papers
          </Button>
        </div>
      </header>

      {isDirty && (
        <div className={styles.unsavedAlert} role="status">
          <span>You have unsaved changes to this manuscript. Save them with Save changes at the bottom of the form.</span>
        </div>
      )}

      <div className={styles.split}>
        <section aria-label="Original document" className={styles.viewer}>
          <div className={styles.viewerBar}>
            <div className={styles.fileName}>
              <b title={paper.original_filename}>{paper.original_filename}</b>
              <span><LockIcon /> Original preserved</span>
            </div>
            <div className={styles.viewerControls}>
              <span>{paper.content_type === "application/pdf" ? "PDF" : "DOCX"}</span>
              <Button
                variant="ghost"
                size="icon-xs"
                aria-label="Zoom out"
                onClick={() => setZoom((value) => Math.max(0.7, +(value - 0.1).toFixed(1)))}
                type="button"
                className={cn(styles.iconButton, "text-[#3e5457] hover:bg-transparent hover:text-peacock")}>−</Button>
              <output>{Math.round(zoom * 100)}%</output>
              <Button
                variant="ghost"
                size="icon-xs"
                aria-label="Zoom in"
                onClick={() => setZoom((value) => Math.min(1.6, +(value + 0.1).toFixed(1)))}
                type="button"
                className={cn(styles.iconButton, "text-[#3e5457] hover:bg-transparent hover:text-peacock")}>+</Button>
            </div>
          </div>
          <div className={styles.sourceScroll}>
            {fileLoading ? (
              <p role="status"><Loading inline label="Loading original document" /></p>
            ) : fileError ? (
              <div className={styles.sourceMessage} role="alert">
                <p>{fileError}</p>
                <Button
                  variant="link"
                  size="sm"
                  onClick={() => void loadOriginal()}
                  type="button"
                  className={styles.textButton}>Try loading again</Button>
              </div>
            ) : fileUrl && paper.content_type === "application/pdf" ? (
              <iframe
                className={styles.pdfFrame}
                src={`${fileUrl}#toolbar=1&navpanes=0`}
                style={{ transform: `scale(${zoom})`, width: `${100 / zoom}%`, height: `${100 / zoom}%` }}
                title={`Original PDF: ${paper.original_filename}`}
              />
            ) : fileUrl ? (
              <>
                <p className={styles.sourceNotice}>DOCX text preview; formatting is not represented. Download the original to view the uploaded document.</p>
                <article className={styles.documentText} style={{ transform: `scale(${zoom})` }}>
                  <p className={styles.documentRunningHead}>Extracted manuscript text</p>
                  <h2>{metadata?.title || paper.original_filename}</h2>
                  {metadata?.authors.length ? <p className={styles.documentAuthors}>{metadata.authors.join(", ")}</p> : null}
                  {metadata?.affiliations.map((affiliation, index) => (
                    <p className={styles.documentAffiliation} key={`${index}-${affiliation}`}>{affiliation}</p>
                  ))}
                  {metadata?.abstract && <p className={styles.documentAbstract}><b>Abstract—</b> {metadata.abstract}</p>}
                  {metadata?.keywords.length ? <p className={styles.documentKeywords}><b>Index Terms—</b> {metadata.keywords.join(", ")}</p> : null}
                  {paper.extracted_metadata?.body_text ? (
                    <div className={styles.documentBody}>{paper.extracted_metadata.body_text}</div>
                  ) : (
                    <p>No text was extracted from this document.</p>
                  )}
                  {paper.extracted_metadata?.body_truncated && <p>Text preview is truncated.</p>}
                </article>
              </>
            ) : null}
            {fileUrl && (
              <a className={styles.originalDownload} download={paper.original_filename} href={fileUrl}>
                Download original
              </a>
            )}
          </div>
        </section>

        <Tabs asChild onValueChange={(value) => setTab(value as ReviewTab)} plain value={tab}>
        <section aria-label="Paper metadata review" className={styles.editor}>
          <TabsList aria-label="Review views" className={styles.tabs} variant="plain">
            <TabsTrigger className={tab === "meta" ? styles.tabOn : ""} plain value="meta">Extracted metadata</TabsTrigger>
            <TabsTrigger className={tab === "final" ? styles.tabOn : ""} plain value="final">Final page</TabsTrigger>
            <TabsTrigger className={tab === "format" ? styles.tabOn : ""} plain value="format">Page formatting</TabsTrigger>
          </TabsList>

          <TabsContent asChild value="meta">
            <div className={styles.formScroll}>
              <ReadOnlyFence disabled={!canEdit}>
                <section className={styles.section}>
                  <Label className={styles.field}>
                    <span className={styles.label}>Paper ID</span>
                    <Input className={styles.idInput} maxLength={36} readOnly value={paper.id} />
                  </Label>
                </section>
                <section className={styles.section}>
                  <div className={styles.sectionHeading}>
                    <h2>Paper title</h2>
                    {titleWasEdited && <span className={styles.edited}>Edited<Button
                      variant="link"
                      size="sm"
                      onClick={() => setField("title", extracted?.title ?? displayTitle(paper))}
                      type="button">Restore extracted</Button></span>}
                  </div>
                  <Textarea
                    aria-invalid={Boolean(errors.title)}
                    aria-label="Paper title"
                    className={`${styles.titleInput}${errors.title ? ` ${styles.invalid}` : ""} min-h-24 px-3.5 py-2.5 font-display text-[24px] leading-[1.2] text-peacock`}
                    maxLength={500}
                    onChange={(event) => setField("title", event.target.value)}
                    rows={3}
                    value={review.title}
                  />
                  {errors.title && <p className={styles.fieldError}>{errors.title}</p>}
                </section>
                <section className={styles.section}>
                  <div className={styles.sectionHeading}>
                    <h2>Authors</h2>
                    <span className={styles.note}>Order here is the order on the page</span>
                  </div>
                  <div className={`${styles.authorRow} ${styles.authorHeader}`}>
                    <span />
                    <span />
                    <span>Name</span>
                    <span>Email</span>
                    <span>Affil.</span>
                    <span>Order</span>
                    <span />
                  </div>
                  <div>
                    {Array.from({ length: authorCount }, (_, index) => (
                      <div className={styles.authorRow} key={`author-${index}`}>
                        <GripIcon />
                        <span className={styles.rowNumber}>{index + 1}</span>
                        <Input
                          aria-label={`Author ${index + 1} name`}
                          className={styles.input}
                          maxLength={500}
                          onChange={(event) => updateAuthor("authors", index, event.target.value)}
                          placeholder="Author name"
                          value={review.authors[index] ?? ""}
                        />
                        <Input
                          aria-label={`Author ${index + 1} email`}
                          aria-invalid={Boolean(review.author_emails[index] && !EMAIL_PATTERN.test(review.author_emails[index]))}
                          className={`${styles.input}${review.author_emails[index] && !EMAIL_PATTERN.test(review.author_emails[index]) ? ` ${styles.invalid}` : ""}`}
                          onChange={(event) => updateAuthor("author_emails", index, event.target.value)}
                          placeholder="email@domain.com"
                          type="email"
                          value={review.author_emails[index] ?? ""}
                        />
                        <Input
                          aria-label={`Author ${index + 1} affiliation index`}
                          className={styles.input}
                          inputMode="numeric"
                          maxLength={2}
                          onChange={(event) => updateAuthor("author_affiliations", index, event.target.value)}
                          placeholder="1"
                          value={review.author_affiliations[index] ?? ""}
                        />
                        <span className={styles.authorMoveButtons}>
                          <Button
                            variant="subtle"
                            size="icon-xs"
                            aria-label={`Move author ${index + 1} up`}
                            disabled={index === 0}
                            onClick={() => moveAuthor(index, index - 1)}
                            title="Move up"
                            type="button"
                            className={styles.iconButton}>
                            ↑
                          </Button>
                          <Button
                            variant="subtle"
                            size="icon-xs"
                            aria-label={`Move author ${index + 1} down`}
                            disabled={index === authorCount - 1}
                            onClick={() => moveAuthor(index, index + 1)}
                            title="Move down"
                            type="button"
                            className={styles.iconButton}>
                            ↓
                          </Button>
                        </span>
                        <Button
                          variant="ghost"
                          size="icon-xs"
                          aria-label={`Remove author ${index + 1}`}
                          onClick={() => removeAuthor(index)}
                          type="button"
                          className={cn(styles.iconButton, "text-[#3e5457] hover:bg-transparent hover:text-peacock")}><CloseIcon /></Button>
                      </div>
                    ))}
                  </div>
                  {review.author_emails.some((email) => email && !EMAIL_PATTERN.test(email)) && <p className={styles.fieldError}>Email looks incomplete. Add the @ and domain.</p>}
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => updateAuthor("authors", authorCount, "")}
                    type="button"
                    className={styles.quietButton}><PlusIcon />Add author</Button>
                </section>
                <section className={styles.section}>
                  <div className={styles.sectionHeading}><h2>Affiliations</h2><span className={styles.note}>Numbered to match the authors</span></div>
                  <div>
                    {(review.affiliations.length ? review.affiliations : [""]).map((affiliation, index) => (
                      <div className={styles.affiliationRow} key={`affiliation-${index}`}>
                        <span className={styles.rowNumber}>{index + 1}</span>
                        <Textarea
                          aria-label={`Affiliation ${index + 1}`}
                          className={styles.affiliationInput}
                          maxLength={500}
                          onChange={(event) => updateArray("affiliations", index, event.target.value)}
                          placeholder="Department, University / Institution, City, Country"
                          rows={2}
                          value={affiliation}
                        />
                        <Button
                          variant="ghost"
                          size="icon-xs"
                          aria-label={`Remove affiliation ${index + 1}`}
                          onClick={() => setField("affiliations", review.affiliations.filter((_, entry) => entry !== index))}
                          type="button"
                          className={cn(styles.iconButton, "text-[#3e5457] hover:bg-transparent hover:text-peacock")}><CloseIcon /></Button>
                      </div>
                    ))}
                  </div>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => setField("affiliations", [...review.affiliations, ""])}
                    type="button"
                    className={styles.quietButton}><PlusIcon />Add affiliation</Button>
                </section>
                <section className={styles.section}>
                  <div className={styles.sectionHeading}>
                    <h2>Abstract</h2>
                    <span className={styles.note}>
                      {review.abstract.trim() ? review.abstract.trim().split(/\s+/).length : 0} words
                      {abstractWasEdited && <span className={styles.edited}>Edited<Button
                        variant="link"
                        size="sm"
                        onClick={() => setField("abstract", extracted?.abstract ?? "")}
                        type="button">Restore extracted</Button></span>}
                    </span>
                  </div>
                  <Textarea
                    aria-invalid={Boolean(errors.abstract)}
                    aria-label="Abstract"
                    className={styles.abstractInput}
                    maxLength={20_000}
                    onChange={(event) => setField("abstract", event.target.value)}
                    rows={9}
                    value={review.abstract}
                  />
                  {errors.abstract && <p className={styles.fieldError}>{errors.abstract}</p>}
                </section>
                <section className={styles.section}>
                  <div className={styles.sectionHeading}><h2>Keywords</h2><span className={styles.note}>{review.keywords.length} keywords</span></div>
                  <div className={styles.keywords}>
                    {review.keywords.map((keyword, index) => (
                      <span className={styles.keyword} key={`${keyword}-${index}`}>
                        {keyword}
                        <Button
                          variant="ghost"
                          size="icon-xs"
                          aria-label={`Remove ${keyword}`}
                          className="size-5 text-[#3e5457] hover:bg-transparent hover:text-peacock"
                          onClick={() => setField("keywords", review.keywords.filter((_, entry) => entry !== index))}
                          type="button"><CloseIcon /></Button>
                      </span>
                    ))}
                  </div>
                  <Label className={styles.field}>
                    <span className={styles.label}>Add a keyword, then press Enter</span>
                    <Input
                      className={styles.input}
                      maxLength={200}
                      onKeyDown={(event) => {
                        if (event.key === "Enter") {
                          event.preventDefault();
                          addKeyword(event.currentTarget.value);
                          event.currentTarget.value = "";
                        }
                      }}
                      placeholder="e.g. distributed computing"
                    />
                  </Label>
                </section>
              </ReadOnlyFence>
            </div>
          </TabsContent>
          <TabsContent asChild value="final">
            <div className={styles.finalWrap}>
              <div className={styles.finalCaption}><span>Final standardized page, as printed</span><span>Page {paperNumber}</span></div>
              <PaperPage
                abstract={review.abstract}
                abstractSize={overrideOn ? paperStyle.abstract : DEFAULT_STYLE.abstract}
                bodyText={extracted?.body_text ?? ""}
                conference={conference}
                keywords={review.keywords}
                lineHeight={overrideOn ? paperStyle.lineHeight : DEFAULT_STYLE.lineHeight}
                margin={overrideOn ? paperStyle.sideMargin : DEFAULT_STYLE.sideMargin}
                title={currentPaperTitle}
                authors={review.authors}
                authorEmails={review.author_emails}
                authorAffiliations={review.author_affiliations}
                affiliations={review.affiliations}
                titleSize={overrideOn ? paperStyle.title : DEFAULT_STYLE.title}
              />
            </div>
          </TabsContent>
          <TabsContent asChild value="format">
            <div className={styles.formScroll}>
              <ReadOnlyFence disabled={!canEdit}>
                <div className={styles.formattingPanel}>
                  <h2>Page formatting override</h2>
                  <p>Change the look of this one paper only. The global Formatting Template and every other paper stay exactly as they are. Limits keep the page consistent with the book.</p>
                  <div className={styles.formatGrid}>
                    <div>
                      <Label className={styles.overrideToggle}>
                        <span>Use an override for this paper</span>
                        <Checkbox
                          checked={overrideOn}
                          onCheckedChange={(value) => setOverrideOn(value === true)} />
                      </Label>
                      <RangeField label="Title size" min={14} max={20} step={0.5} unit=" pt" value={paperStyle.title} onChange={(value) => setStyle("title", value)} />
                      <RangeField label="Abstract size" min={9} max={12.5} step={0.1} unit=" pt" value={paperStyle.abstract} onChange={(value) => setStyle("abstract", value)} />
                      <RangeField label="Abstract line spacing" min={1.3} max={1.7} step={0.02} value={paperStyle.lineHeight} onChange={(value) => setStyle("lineHeight", value)} />
                      <RangeField label="Side margins" min={14} max={24} step={1} unit=" mm" value={paperStyle.sideMargin} onChange={(value) => setStyle("sideMargin", value)} />
                      <div className={styles.formatActions}>
                        <Button
                          variant="outline"
                          disabled={!overrideOn}
                          onClick={fitToOnePage}
                          type="button"
                          className={styles.button}>Fit to one page</Button>
                        <Button
                          variant="outline"
                          size="sm"
                          disabled={!overrideOn}
                          onClick={restoreStyle}
                          type="button"
                          className={styles.quietButton}>Reset to template</Button>
                      </div>
                      <p className={styles.formatMessage}>{overrideOn ? "This paper uses its own formatting." : "This paper follows the Formatting Template."}</p>
                      <p className={styles.formatNote}>Formatting overrides are a local preview; the current backend does not persist them.</p>
                    </div>
                    <div className={styles.formatPreview}>
                      <PaperPage
                        abstract={review.abstract}
                        abstractSize={overrideOn ? paperStyle.abstract : DEFAULT_STYLE.abstract}
                        bodyText={extracted?.body_text ?? ""}
                        conference={conference}
                        keywords={review.keywords}
                        lineHeight={overrideOn ? paperStyle.lineHeight : DEFAULT_STYLE.lineHeight}
                        margin={overrideOn ? paperStyle.sideMargin : DEFAULT_STYLE.sideMargin}
                        title={currentPaperTitle}
                        authors={review.authors}
                        authorEmails={review.author_emails}
                        authorAffiliations={review.author_affiliations}
                        affiliations={review.affiliations}
                        titleSize={overrideOn ? paperStyle.title : DEFAULT_STYLE.title}
                      />
                    </div>
                  </div>
                </div>
              </ReadOnlyFence>
            </div>
          </TabsContent>

          {canEdit && (
            <FormActions className="mt-0 bg-white px-10 py-3 max-md:px-5" sticky={false}>
              <Button
                variant="outline"
                loading={finalizing}
                disabled={finalizing || saving || (isFinalized && !isDirty)}
                onClick={() => void finalize()}
                type="button"
                className={`${styles.button} ${styles.quiet}`}>
                {finalizing ? "Finalizing…" : isFinalized && !isDirty ? "Finalized" : "Mark as finalized"}
              </Button>
              <SaveButton
                confirmDescription="The reviewed title, authors, abstract and keywords for this paper will be saved and used in the book."
                disabled={saving}
                loading={saving}
                onSave={() => save()}
              >
                {saving ? "Saving…" : "Save changes"}
              </SaveButton>
            </FormActions>
          )}

          {error && <p className={styles.formError} role="alert">{error}</p>}
          {saved && <p className={styles.savedMessage} role="status">Reviewed metadata saved.</p>}
        </section>
        </Tabs>
      </div>

      <div aria-hidden="true" className={styles.measurement} ref={measureRef}>
        <PaperPage
          abstract={review.abstract}
          abstractSize={overrideOn ? paperStyle.abstract : DEFAULT_STYLE.abstract}
          bodyText={extracted?.body_text ?? ""}
          conference={conference}
          keywords={review.keywords}
          lineHeight={overrideOn ? paperStyle.lineHeight : DEFAULT_STYLE.lineHeight}
          margin={overrideOn ? paperStyle.sideMargin : DEFAULT_STYLE.sideMargin}
          title={currentPaperTitle}
          authors={review.authors}
          authorEmails={review.author_emails}
          authorAffiliations={review.author_affiliations}
          affiliations={review.affiliations}
          titleSize={overrideOn ? paperStyle.title : DEFAULT_STYLE.title}
        />
      </div>
      {notice && <div className={styles.toast} role="status">{notice}</div>}
      {confirmDialog}
    </div>
  );
}

function RangeField({
  label,
  value,
  min,
  max,
  step,
  unit = "",
  onChange,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  unit?: string;
  onChange: (value: number) => void;
}) {
  return (
    <div className={styles.range}>
      <span>{label}</span>
      <Slider max={max} min={min} onValueChange={([next]) => onChange(next)} step={step} thumbLabel={label} value={[value]} />
      <b>{value}{unit}</b>
    </div>
  );
}

function ArrowIcon({ direction }: { direction: "left" | "right" }) {
  return (
    <svg aria-hidden="true" className={styles.icon} viewBox="0 0 16 16">
      <path d={direction === "left" ? "M9.5 3.5 5 8l4.5 4.5" : "m6.5 3.5 4.5 4.5-4.5 4.5"} />
    </svg>
  );
}

function CloseIcon() {
  return (
    <svg aria-hidden="true" className={styles.icon} viewBox="0 0 12 12">
      <path d="m2.5 2.5 7 7m0-7-7 7" />
    </svg>
  );
}

function PlusIcon() {
  return (
    <svg aria-hidden="true" className={styles.icon} viewBox="0 0 12 12">
      <path d="M6 2v8M2 6h8" />
    </svg>
  );
}

function LockIcon() {
  return (
    <svg aria-hidden="true" className={styles.lockIcon} viewBox="0 0 14 14">
      <rect x="3" y="6" width="8" height="6" />
      <path d="M4.5 6V4a2.5 2.5 0 0 1 5 0v2" />
    </svg>
  );
}

function GripIcon() {
  return (
    <svg aria-hidden="true" className={styles.grip} viewBox="0 0 16 16">
      <circle cx="5" cy="3" r="1" />
      <circle cx="11" cy="3" r="1" />
      <circle cx="5" cy="8" r="1" />
      <circle cx="11" cy="8" r="1" />
      <circle cx="5" cy="13" r="1" />
      <circle cx="11" cy="13" r="1" />
    </svg>
  );
}

function PaperPage({
  conference,
  title,
  authors,
  authorEmails,
  authorAffiliations,
  affiliations,
  abstract,
  keywords,
  bodyText,
  titleSize = 18,
  abstractSize,
  lineHeight,
  margin,
}: {
  conference: Conference;
  title: string;
  authors: string[];
  authorEmails: string[];
  authorAffiliations: string[];
  affiliations: string[];
  abstract: string;
  keywords: string[];
  bodyText: string;
  titleSize?: number;
  abstractSize: number;
  lineHeight: number;
  margin: number;
}) {
  const paragraphs = bodyText.split(/\n{2,}/).map((value) => value.trim()).filter(Boolean);
  return (
    <article className={styles.paperPage} style={{ paddingLeft: `${margin}mm`, paddingRight: `${margin}mm` }}>
      <div className={styles.runningHead}><span>Camera-ready manuscript</span><span>{conference.title} {conference.year}</span></div>
      <h2 style={{ fontSize: `${titleSize}pt` }}>{title}</h2>
      {authors.length > 0 && (
        <p className={styles.previewAuthors}>
          {authors.map((author, index) => (
            <span key={`${index}-${author}`}>
              {index > 0 ? ", " : ""}
              {author}
              {authorAffiliations[index] && <sup>{authorAffiliations[index]}</sup>}
            </span>
          ))}
        </p>
      )}
      {affiliations.map((affiliation, index) => <p className={styles.previewAffiliation} key={`${index}-${affiliation}`}><sup>{index + 1}</sup> {affiliation}</p>)}
      {authorEmails.some(Boolean) && <p className={styles.previewEmails}>{authorEmails.filter(Boolean).join(", ")}</p>}
      {abstract && <p className={styles.previewAbstract} style={{ fontSize: `${abstractSize}pt`, lineHeight }}>{abstract}</p>}
      {keywords.length > 0 && <p className={styles.previewKeywords}>Index Terms— {keywords.join(", ")}</p>}
      {paragraphs.length > 0 && (
        <div className={styles.previewBody}>
          {paragraphs.map((paragraph, index) => <p key={`${index}-${paragraph.slice(0, 24)}`}>{paragraph}</p>)}
        </div>
      )}
      <span className={styles.previewPageNumber}>{conference.year}</span>
    </article>
  );
}
