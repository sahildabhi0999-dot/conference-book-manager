"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import type { KeyboardEvent } from "react";
import {
  errorMessage,
  listResearchPapers,
  savePaperOrder,
  SESSION_KEY,
} from "../lib/admin-api";
import type { Conference, ResearchPaper } from "../lib/admin-api";
import styles from "./book-workspace.module.css";
import { Button } from "@/components/ui/button";
import { Loading } from "@/components/ui/loading";

type Props = {
  conference: Conference;
};

type FrontMatterKey = "cover" | "title" | "committee" | "preface" | "contents";
type OpenPage =
  | { type: "cover" }
  | { type: "front"; key: Exclude<FrontMatterKey, "cover"> }
  | { type: "paper"; paperId: string };

const FRONT_MATTER: {
  key: FrontMatterKey;
  title: string;
  page: string;
  description: string;
}[] = [
  { key: "cover", title: "Cover", page: "—", description: "Typographic cover, no visible page number" },
  { key: "title", title: "Title page", page: "i", description: "Conference title, edition and organization" },
  { key: "committee", title: "Committee", page: "ii–iii", description: "Organizing and technical programme committees" },
  { key: "preface", title: "Preface", page: "iv–v", description: "Written by the editors, 2 pages" },
  { key: "contents", title: "Table of contents", page: "vi–vii", description: "Generated from the final paper order" },
];

function paperTitle(paper: ResearchPaper): string {
  const title = paper.reviewed_metadata?.title ?? paper.extracted_metadata?.title;
  if (title?.trim()) return title;
  return paper.original_filename.replace(/\.[^.]+$/, "").replace(/[_-]+/g, " ").trim();
}

function paperAuthors(paper: ResearchPaper): string[] {
  return (paper.reviewed_metadata ?? paper.extracted_metadata)?.authors ?? [];
}

function paperStatus(paper: ResearchPaper): string {
  switch (paper.processing_status) {
    case "reviewed":
      return "Reviewed";
    case "finalized":
      return "Finalized";
    case "needs_review":
      return "Needs review";
    case "processing":
      return "Processing";
    case "uploaded":
      return "Uploaded";
    case "failed":
      return "Failed";
    default:
      return paper.processing_status.replaceAll("_", " ");
  }
}

export function BookWorkspace({ conference }: Props) {
  const router = useRouter();
  const [papers, setPapers] = useState<ResearchPaper[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [openPage, setOpenPage] = useState<OpenPage>({ type: "cover" });
  const [notice, setNotice] = useState("");
  const draggedPaperId = useRef<string | null>(null);
  const noticeTimeout = useRef<number | null>(null);

  const conferenceId = conference.id;
  const booksUrl = `/university/conferences/${encodeURIComponent(conferenceId)}/books`;
  const papersUrl = `/university/conferences/${encodeURIComponent(conferenceId)}/books/research-paper`;
  const previewUrl = `${papersUrl}/preview`;

  const loadPapers = useCallback(async () => {
    const token = window.sessionStorage.getItem(SESSION_KEY);
    if (!token) {
      setError("Your university session is unavailable. Sign in again to continue.");
      setLoading(false);
      return;
    }

    setLoading(true);
    setError("");
    try {
      setPapers(await listResearchPapers(conferenceId, token));
    } catch (loadError: unknown) {
      setError(errorMessage(loadError));
    } finally {
      setLoading(false);
    }
  }, [conferenceId]);

  useEffect(() => {
    void loadPapers();
  }, [loadPapers]);

  useEffect(
    () => () => {
      if (noticeTimeout.current !== null) window.clearTimeout(noticeTimeout.current);
    },
    [],
  );

  const showNotice = (message: string) => {
    setNotice(message);
    if (noticeTimeout.current !== null) window.clearTimeout(noticeTimeout.current);
    noticeTimeout.current = window.setTimeout(() => setNotice(""), 2600);
  };

  const visiblePapers = papers.slice(0, 3);
  const reviewedCount = papers.filter((paper) => paper.processing_status === "reviewed" || paper.processing_status === "finalized").length;
  const needsReviewCount = papers.filter(
    (paper) => paper.processing_status === "needs_review",
  ).length;
  const uploadedCount = papers.filter(
    (paper) => paper.processing_status === "uploaded" || paper.processing_status === "processing",
  ).length;
  const failedCount = papers.filter((paper) => paper.processing_status === "failed").length;
  const needsAttention = needsReviewCount + uploadedCount + failedCount;
  const totalPages = 8 + papers.length;

  const selectFrontMatter = (key: FrontMatterKey) => {
    setOpenPage(key === "cover" ? { type: "cover" } : { type: "front", key });
  };

  const selectPaper = (paper: ResearchPaper) => {
    setOpenPage({ type: "paper", paperId: paper.id });
  };

  const movePaper = async (targetPaperId: string) => {
    const sourcePaperId = draggedPaperId.current;
    draggedPaperId.current = null;
    if (!sourcePaperId || sourcePaperId === targetPaperId) return;

    const from = papers.findIndex((paper) => paper.id === sourcePaperId);
    const to = papers.findIndex((paper) => paper.id === targetPaperId);
    if (from < 0 || to < 0 || from === to) return;
    const reordered = [...papers];
    const [moved] = reordered.splice(from, 1);
    reordered.splice(to, 0, moved);
    setPapers(reordered);

    const token = window.sessionStorage.getItem(SESSION_KEY);
    if (token) {
      try {
        await savePaperOrder(conferenceId, "research-paper", reordered.map((p) => p.id), token);
        showNotice("Paper order saved.");
      } catch (err) {
        showNotice(`Could not save paper order: ${errorMessage(err)}`);
      }
    }
  };

  const onPaperKeyDown = (event: KeyboardEvent<HTMLLIElement>, paper: ResearchPaper) => {
    if (event.target !== event.currentTarget || (event.key !== "Enter" && event.key !== " ")) return;
    event.preventDefault();
    selectPaper(paper);
  };

  const goToPapers = () => router.push(papersUrl);

  const unavailable = (feature: string) => {
    showNotice(`${feature} is not available in the application yet.`);
  };

  const exportBookManifest = () => {
    const manifest = {
      conference: {
        id: conference.id,
        title: conference.title,
        year: conference.year,
        organization: conference.organization,
      },
      papers: papers.map((paper, index) => ({
        position: index + 1,
        id: paper.id,
        title: paperTitle(paper),
        authors: paperAuthors(paper),
        status: paper.processing_status,
        original_filename: paper.original_filename,
      })),
      exported_at: new Date().toISOString(),
    };
    const blob = new Blob([JSON.stringify(manifest, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${conference.title.replace(/[^a-zA-Z0-9_-]/g, "_")}_manifest.json`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    showNotice("Book manifest exported as JSON.");
  };

  const handleEditStructure = () => {
    showNotice("Volume structure order is fixed: Front matter (Roman) followed by Papers (Arabic). Reorder papers by dragging below.");
  };

  const currentPaper =
    openPage.type === "paper"
      ? papers.find((paper) => paper.id === openPage.paperId) ?? null
      : null;
  const currentPaperIndex = currentPaper
    ? papers.findIndex((paper) => paper.id === currentPaper.id)
    : -1;
  const previousPaper = currentPaperIndex > 0 ? papers[currentPaperIndex - 1] : null;
  const activeFrontMatter =
    openPage.type === "front"
      ? FRONT_MATTER.find((entry) => entry.key === openPage.key) ?? null
      : null;

  const stageCaption = (() => {
    if (openPage.type === "cover") {
      return (
        <>
          <b>Book preview.</b> A4, {totalPages} planned pages: cover, 7 front matter, {papers.length} papers.
        </>
      );
    }
    if (openPage.type === "front" && activeFrontMatter) {
      const captions: Record<Exclude<FrontMatterKey, "cover">, string> = {
        title: "Page i, Title page. Roman numerals begin here.",
        committee: "Pages ii and iii, Committee.",
        preface: "Pages iv and v, Preface.",
        contents: "Pages vi and vii, Table of contents. Built from the paper order.",
      };
      return captions[openPage.key];
    }
    return (
      <>
        Page {currentPaperIndex + 1}, <b>Paper {String(currentPaperIndex + 1).padStart(2, "0")}.</b>{" "}
        One paper per A4 page.
      </>
    );
  })();

  return (
    <main className={styles.page}>
      <section className={styles.mast}>
        <div>
          <p className={styles.kicker}>
            Proceedings volume, research paper book{" "}
            <Link href={booksUrl} className={styles.switchBook}>Switch book</Link>
          </p>
          <h1>{conference.title}</h1>
        </div>
        <div className={styles.edition}>
          <span className={styles.year}>{conference.year}</span>
          <p>Book edition status is not exposed by the API</p>
        </div>
      </section>
      <div className={styles.mastRule}><hr /></div>

      <div className={styles.workspace}>
        <section aria-label="Book" className={styles.stageColumn}>
          <div aria-label={openPage.type === "cover" ? "Closed proceedings book" : "Open proceedings book"} className={styles.stage}>
            <div className={`${styles.layer} ${openPage.type === "cover" ? "" : styles.off}`}>
              <div className={styles.ground} />
              <div className={styles.book3d}>
                <div className={styles.back} />
                <div className={styles.leftSpine}>
                  <span>Proceedings, {conference.year}</span>
                </div>
                <div className={styles.topEdge} />
                <div className={styles.rightEdge} />
                <div className={styles.frontCover}>
                  <CoverPage conference={conference} />
                </div>
              </div>
            </div>
            <div className={`${styles.layer} ${openPage.type === "cover" ? styles.off : ""}`}>
              <div className={styles.spread}>
                {openPage.type === "front" && activeFrontMatter ? (
                  <FrontMatterSpread conference={conference} papers={papers} section={openPage.key} />
                ) : currentPaper ? (
                  <>
                    {previousPaper ? (
                      <PaperPage conference={conference} page={currentPaperIndex} paper={previousPaper} />
                    ) : (
                      <article aria-hidden="true" className={`${styles.pageSheet} ${styles.blankPage}`} />
                    )}
                    <PaperPage conference={conference} page={currentPaperIndex + 1} paper={currentPaper} />
                  </>
                ) : null}
              </div>
            </div>
          </div>
          <div className={styles.stageCaption}>
            <span>{stageCaption}</span>
            {openPage.type !== "cover" && (
              <Button
                variant="outline"
                size="sm"
                onClick={() => setOpenPage({ type: "cover" })}
                type="button">Close book</Button>
            )}
          </div>
        </section>

        <section aria-label="Book structure" className={styles.structure}>
          <h2>Book structure</h2>
          <p className={styles.structureIntro}>
            The order is fixed. Front matter is numbered in Roman numerals, research papers in Arabic. Papers can be reordered.
          </p>

          <div className={styles.groupHeading}>
            <span>Front matter</span><i /><small>Roman numerals</small>
          </div>
          <ul className={styles.outline}>
            {FRONT_MATTER.map((entry) => (
              <li
                aria-current={openPage.type === "cover" && entry.key === "cover" || openPage.type === "front" && openPage.key === entry.key ? "true" : undefined}
                className={`${styles.outlineRow}${openPage.type === "cover" && entry.key === "cover" || openPage.type === "front" && openPage.key === entry.key ? ` ${styles.selected}` : ""}`}
                key={entry.key}
                onClick={() => selectFrontMatter(entry.key)}
                onKeyDown={(event) => {
                  if (event.target === event.currentTarget && (event.key === "Enter" || event.key === " ")) {
                    event.preventDefault();
                    selectFrontMatter(entry.key);
                  }
                }}
                tabIndex={0}
              >
                <span aria-label="Position is fixed" className={styles.grip} role="img"><Icon kind="lock" /></span>
                <span className={styles.pageNumber}>{entry.page}</span>
                <span className={styles.outlineText}>
                  <b>{entry.title}</b>
                  <small>{entry.description}</small>
                </span>
                <span className={styles.rowActions}>
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-label="Edit"
                    onClick={(event) => {
                      event.stopPropagation();
                      router.push(`/university/conferences/${encodeURIComponent(conferenceId)}/books/research-paper/front-matter?section=${entry.key}`);
                    }}
                    title="Edit"
                    type="button"
                    className={styles.iconButton}>
                    <Icon kind="edit" />
                  </Button>
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-label="Preview page"
                    onClick={(event) => {
                      event.stopPropagation();
                      selectFrontMatter(entry.key);
                    }}
                    title="Preview page"
                    type="button"
                    className={styles.iconButton}>
                    <Icon kind="eye" />
                  </Button>
                </span>
              </li>
            ))}
          </ul>

          <div className={styles.groupHeading}>
            <span>Research papers</span><i /><small>Arabic, from 1</small>
          </div>
          <ul className={styles.outline}>
            {loading ? (
              <li className={styles.outlineMessage} role="status"><Loading inline label="Loading papers" /></li>
            ) : error ? (
              <li className={`${styles.outlineMessage} ${styles.outlineError}`} role="alert">{error}</li>
            ) : visiblePapers.length ? (
              visiblePapers.map((paper, index) => (
                <li
                  aria-current={openPage.type === "paper" && openPage.paperId === paper.id ? "true" : undefined}
                  className={`${styles.outlineRow} ${styles.paperRow}${openPage.type === "paper" && openPage.paperId === paper.id ? ` ${styles.selected}` : ""}`}
                  draggable
                  key={paper.id}
                  onClick={() => selectPaper(paper)}
                  onDragEnd={() => {
                    draggedPaperId.current = null;
                  }}
                  onDragOver={(event) => event.preventDefault()}
                  onDragStart={(event) => {
                    draggedPaperId.current = paper.id;
                    event.dataTransfer.effectAllowed = "move";
                  }}
                  onDrop={(event) => {
                    event.preventDefault();
                    movePaper(paper.id);
                  }}
                  onKeyDown={(event) => onPaperKeyDown(event, paper)}
                  tabIndex={0}
                >
                  <span role="img" aria-label="Drag to reorder" className={`${styles.grip} ${styles.paperGrip}`} title="Drag to reorder">
                    <Icon kind="grip" />
                  </span>
                  <span className={styles.pageNumber}>{index + 1}</span>
                  <span className={styles.outlineText}>
                    <b>{paperTitle(paper)}</b>
                    <small>
                      {paperAuthors(paper).length ? `${paperAuthors(paper).join(", ")}. ` : ""}
                      {paperStatus(paper)}
                    </small>
                  </span>
                  <span className={styles.rowActions}>
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      aria-label="Edit"
                      onClick={(event) => {
                        event.stopPropagation();
                        router.push(`/university/conferences/${encodeURIComponent(conferenceId)}/books/research-paper/papers/${encodeURIComponent(paper.id)}/review`);
                      }}
                      title="Edit"
                      type="button"
                      className={styles.iconButton}>
                      <Icon kind="edit" />
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      aria-label="Preview page"
                      onClick={(event) => {
                        event.stopPropagation();
                        selectPaper(paper);
                      }}
                      title="Preview page"
                      type="button"
                      className={styles.iconButton}>
                      <Icon kind="eye" />
                    </Button>
                  </span>
                </li>
              ))
            ) : (
              <li className={styles.outlineMessage}>No research papers have been uploaded.</li>
            )}
          </ul>
          <div className={styles.more}>
            <span>
              {loading ? "Loading paper count…" : error ? "" : papers.length > visiblePapers.length
                ? `${papers.length - visiblePapers.length} more papers in order`
                : papers.length === 0 ? "No other papers in this volume" : "All papers shown"}
            </span>
            <Button asChild variant="outline" size="sm"><Link href={papersUrl}>Open all papers</Link></Button>
          </div>

          <div className={styles.nextStep}>
            <p className={styles.kicker}>Next step</p>
            <p>
              {loading
                ? "Loading book contents…"
                : error
                  ? "Book contents could not be loaded."
                  : papers.length === 0
                    ? "Upload research papers to begin preparing this volume."
                    : needsAttention > 0
                      ? `Review ${needsAttention} paper${needsAttention === 1 ? "" : "s"} that need attention before a final book can be generated.`
                      : `${reviewedCount} paper${reviewedCount === 1 ? " has" : "s have"} reviewed metadata. Review the A4 preview and use Generate / Save PDF to produce the print-ready book.`}
            </p>
            <div aria-hidden="true" className={styles.pipeline}>
              <i className={styles.pipeReviewed} style={{ flex: reviewedCount }} />
              <i className={styles.pipeNeedsReview} style={{ flex: needsReviewCount }} />
              <i className={styles.pipeUploaded} style={{ flex: uploadedCount }} />
              <i className={styles.pipeFailed} style={{ flex: failedCount }} />
            </div>
            <div className={styles.pipelineKey}>
              <span className={styles.keyReviewed}>{reviewedCount} reviewed</span>
              <span className={styles.keyNeedsReview}>{needsReviewCount} needs review</span>
              <span className={styles.keyUploaded}>{uploadedCount} uploaded</span>
              <span className={styles.keyFailed}>{failedCount} failed</span>
            </div>
          </div>

          <div className={styles.actions}>
            <Button asChild variant="default"><Link href={previewUrl} className={`${styles.actionButton} ${styles.primaryButton}`}>
                Generate final book <Icon kind="right" />
              </Link></Button>
            <Button asChild variant="outline"><Link href={previewUrl} className={styles.actionButton}>
                Preview book
              </Link></Button>
            <Button asChild variant="outline"><Link href={`/university/conferences/${encodeURIComponent(conference.id)}/books/research-paper/formatting-template`} className={styles.actionButton}>
                Formatting template
              </Link></Button>
            <Button
              variant="outline"
              onClick={handleEditStructure}
              type="button"
              className={`${styles.actionButton} ${styles.quietButton}`}>
              Edit structure
            </Button>
            <Button asChild variant="outline"><Link href={`/university/conferences/${encodeURIComponent(conference.id)}/books/research-paper/history`} className={`${styles.actionButton} ${styles.quietButton}`}>
                Version history
              </Link></Button>
            <Button
              variant="outline"
              onClick={exportBookManifest}
              type="button"
              className={`${styles.actionButton} ${styles.quietButton}`}>
              Backup &amp; export
            </Button>
          </div>
        </section>
      </div>
      {notice && <div className={styles.toast} role="status">{notice}</div>}
    </main>
  );
}

function CoverPage({ conference }: { conference: Conference }) {
  return (
    <div className={styles.cover}>
      <div className={styles.coverKicker}>Proceedings</div>
      <div className={styles.coverTitle}>{conference.title}</div>
      <div className={styles.coverFooter}>
        <div className={styles.coverYear}>{conference.year}</div>
        {conference.organization && <div className={styles.coverOrganization}>{conference.organization}</div>}
      </div>
    </div>
  );
}

function FrontMatterSpread({
  conference,
  papers,
  section,
}: {
  conference: Conference;
  papers: ResearchPaper[];
  section: Exclude<FrontMatterKey, "cover">;
}) {
  if (section === "title") {
    return (
      <>
        <article aria-hidden="true" className={`${styles.pageSheet} ${styles.blankPage}`} />
        <article className={styles.pageSheet}>
          <div className={styles.pageInterior}>
            <p className={styles.titleOverline}>Proceedings of the</p>
            <h3>{conference.title}</h3>
            <p className={styles.titleYear}>{conference.year}</p>
            <div className={styles.pageRule} />
            {conference.organization && <p>{conference.organization}</p>}
            {conference.location && <p>{conference.location}</p>}
          </div>
          <span className={styles.sheetNumber}>i</span>
        </article>
      </>
    );
  }

  if (section === "committee" || section === "preface") {
    const firstLabel = section === "committee" ? "Organizing Committee" : "Preface";
    const secondLabel = section === "committee" ? "Technical Programme Committee" : "";
    const firstPage = section === "committee" ? "ii" : "iv";
    const secondPage = section === "committee" ? "iii" : "v";
    return (
      <>
        <article className={styles.pageSheet}>
          <div className={styles.pageInterior}>
            <h3 className={styles.pageHeading}>{firstLabel}</h3>
            <p className={styles.unavailableContent}>
              {section === "committee"
                ? "Committee details are not available in the conference record."
                : "No preface text has been saved for this book."}
            </p>
          </div>
          <span className={styles.sheetNumber}>{firstPage}</span>
        </article>
        <article className={styles.pageSheet}>
          <div className={styles.pageInterior}>
            {secondLabel && <h3 className={styles.pageHeading}>{secondLabel}</h3>}
            {section === "preface" && (
              <p className={styles.unavailableContent}>No preface text has been saved for this book.</p>
            )}
          </div>
          <span className={styles.sheetNumber}>{secondPage}</span>
        </article>
      </>
    );
  }

  return (
    <>
      <ContentsPage papers={papers.slice(0, 26)} start={1} pageNumber="vi" />
      <ContentsPage papers={papers.slice(26)} start={27} pageNumber="vii" />
    </>
  );
}

function ContentsPage({
  papers,
  start,
  pageNumber,
}: {
  papers: ResearchPaper[];
  start: number;
  pageNumber: string;
}) {
  return (
    <article className={styles.pageSheet}>
      <div className={styles.pageInterior}>
        {pageNumber === "vi" && <h3 className={styles.pageHeading}>Contents</h3>}
        <ol className={styles.contentsList}>
          {papers.map((paper, index) => (
            <li key={paper.id}>
              <span>{String(start + index).padStart(2, "0")}</span>
              <b>{paperTitle(paper)}</b>
              <i />
              <span>—</span>
            </li>
          ))}
        </ol>
      </div>
      <span className={styles.sheetNumber}>{pageNumber}</span>
    </article>
  );
}

function PaperPage({
  conference,
  paper,
  page,
}: {
  conference: Conference;
  paper: ResearchPaper;
  page: number;
}) {
  const metadata = paper.reviewed_metadata ?? paper.extracted_metadata;
  return (
    <article className={styles.pageSheet}>
      <div className={styles.paperHeader}>
        <b>{conference.title}</b>
        <span>{conference.year}{conference.organization ? `, ${conference.organization}` : ""}</span>
      </div>
      <div className={styles.pageInterior}>
        <h3 className={styles.paperTitle}>{paperTitle(paper)}</h3>
        {metadata?.authors.length ? (
          <p className={styles.paperAuthors}>{metadata.authors.join(", ")}</p>
        ) : (
          <p className={styles.unavailableContent}>Author details are not available.</p>
        )}
        {metadata?.affiliations.length ? (
          <ol className={styles.affiliations}>
            {metadata.affiliations.map((affiliation, index) => (
              <li key={`${index}-${affiliation}`}>{affiliation}</li>
            ))}
          </ol>
        ) : null}
        {metadata?.abstract && (
          <section className={styles.paperAbstract}>
            <h4>Abstract</h4>
            <p>{metadata.abstract}</p>
          </section>
        )}
        {metadata?.keywords.length ? (
          <p className={styles.paperKeywords}><b>Keywords:</b> {metadata.keywords.join("; ")}</p>
        ) : null}
      </div>
      <span className={styles.sheetNumber}>{page}</span>
    </article>
  );
}

function Icon({ kind }: { kind: "edit" | "eye" | "lock" | "grip" | "right" }) {
  if (kind === "edit") {
    return (
      <svg aria-hidden="true" viewBox="0 0 16 16">
        <path d="m2.5 13.5.7-3.2 7.6-7.6 2.5 2.5-7.6 7.6zM9.6 3.9l2.5 2.5" />
      </svg>
    );
  }
  if (kind === "eye") {
    return (
      <svg aria-hidden="true" viewBox="0 0 16 16">
        <path d="M1 8s2.5-4.5 7-4.5S15 8 15 8s-2.5 4.5-7 4.5S1 8 1 8z" />
        <circle cx="8" cy="8" r="2" />
      </svg>
    );
  }
  if (kind === "lock") {
    return (
      <svg aria-hidden="true" viewBox="0 0 16 16">
        <rect x="3" y="7" width="10" height="7" />
        <path d="M5 7V4.8A3 3 0 0 1 8 2a3 3 0 0 1 3 2.8V7" />
      </svg>
    );
  }
  if (kind === "grip") {
    return (
      <svg aria-hidden="true" viewBox="0 0 16 16">
        <path d="M6 3.5h.01M10 3.5h.01M6 8h.01M10 8h.01M6 12.5h.01M10 12.5h.01" />
      </svg>
    );
  }
  return (
    <svg aria-hidden="true" viewBox="0 0 16 16">
      <path d="M6 3l5 5-5 5" />
    </svg>
  );
}
