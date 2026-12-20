"use client";

import dynamic from "next/dynamic";
import {
  forwardRef,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import Link from "next/link";
import type {
  BookPreview as BookPreviewData,
  HeaderLogoPosition,
  ResearchPaper,
} from "../lib/admin-api";
import {
  errorMessage,
  getBookPreview,
  getFormattingCoverImage,
  getFormattingHeaderLogo,
  getResearchPaperFileUrl,
  SESSION_KEY,
  sessionHeaders,
} from "../lib/admin-api";
import { CoverPicture, coverFrame } from "./cover-picture";
import styles from "./book-preview.module.css";

import { parseCommittee, paperTitle, makePages, expandPdfPages, pagePreviewText } from "../lib/book-preview-pages";
import type { Page } from "../lib/book-preview-pages";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { Input } from "@/components/ui/input";
import { Loading } from "@/components/ui/loading";
import { Label } from "@/components/ui/label";
const HTMLFlipBook = dynamic(() => import("react-pageflip"), { ssr: false });

type FlipBookHandle = {
  pageFlip: () => {
    flipNext: () => void;
    flipPrev: () => void;
    turnToPage: (pageIndex: number) => void;
    getCurrentPageIndex: () => number;
  };
};
type PdfDocumentProxy = import("pdfjs-dist").PDFDocumentProxy;
type PdfDocumentLoadingTask = import("pdfjs-dist").PDFDocumentLoadingTask;
type PdfCacheEntry = {
  task: PdfDocumentLoadingTask;
  promise: Promise<PdfDocumentProxy>;
  references: number;
  lastUsed: number;
};

type LogoUrls = Partial<Record<HeaderLogoPosition, string>>;
const positions: HeaderLogoPosition[] = ["left", "center", "right"];
const pdfDocuments = new Map<string, PdfCacheEntry>();
let pdfJsModule: Promise<typeof import("pdfjs-dist")> | null = null;
let pdfCacheClock = 0;

async function loadPdfJs() {
  pdfJsModule ??= import("pdfjs-dist");
  const pdfjs = await pdfJsModule;
  pdfjs.GlobalWorkerOptions.workerSrc = new URL(
    "pdfjs-dist/build/pdf.worker.min.mjs",
    import.meta.url,
  ).toString();
  return pdfjs;
}

function prunePdfDocuments() {
  while (pdfDocuments.size > 6) {
    const candidate = [...pdfDocuments.entries()]
      .filter(([, entry]) => entry.references === 0)
      .sort((left, right) => left[1].lastUsed - right[1].lastUsed)[0];
    if (!candidate) return;
    pdfDocuments.delete(candidate[0]);
    void candidate[1].task.destroy();
  }
}

async function acquirePdfDocument(
  url: string,
  token: string,
): Promise<{ document: PdfDocumentProxy; release: () => void }> {
  const pdfjs = await loadPdfJs();
  let entry = pdfDocuments.get(url);
  if (!entry) {
    const task = pdfjs.getDocument({
      url,
      httpHeaders: sessionHeaders(token),
      withCredentials: true,
      rangeChunkSize: 64 * 1024,
    });
    entry = {
      task,
      promise: task.promise,
      references: 0,
      lastUsed: ++pdfCacheClock,
    };
    pdfDocuments.set(url, entry);
    void entry.promise.catch(() => {
      if (pdfDocuments.get(url) === entry) pdfDocuments.delete(url);
    });
  }
  entry.references += 1;
  entry.lastUsed = ++pdfCacheClock;
  try {
    const document = await entry.promise;
    let released = false;
    return {
      document,
      release: () => {
        if (released) return;
        released = true;
        entry!.references -= 1;
        entry!.lastUsed = ++pdfCacheClock;
        prunePdfDocuments();
      },
    };
  } catch (cause) {
    entry.references -= 1;
    throw cause;
  }
}

async function getPdfPageCount(url: string, token: string): Promise<number> {
  const lease = await acquirePdfDocument(url, token);
  try {
    return lease.document.numPages;
  } finally {
    lease.release();
  }
}

const FlipLeaf = forwardRef<
  HTMLDivElement,
  { children: ReactNode; className?: string; "data-page-index": number }
>(function FlipLeaf({ children, className, ...attributes }, ref) {
  return (
    <div {...attributes} className={`${styles.flipLeaf} ${className ?? ""}`} ref={ref}>
      {children}
    </div>
  );
});

function PdfPageCanvas({
  page,
  conferenceId,
  token,
  active,
}: {
  page: Page;
  conferenceId: string;
  token: string;
  active: boolean;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    if (!active || !page.paper || !page.pdfPage) return;
    let cancelled = false;
    let releaseDocument: (() => void) | null = null;
    let renderTask: import("pdfjs-dist").RenderTask | null = null;
    setError("");
    setLoading(true);
    const canvasElement = canvas.current;
    if (!canvasElement) return;

    void acquirePdfDocument(
      getResearchPaperFileUrl(conferenceId, page.paper.id),
      token,
    )
      .then(async (lease) => {
        releaseDocument = lease.release;
        if (cancelled) {
          releaseDocument();
          return;
        }
        const pdfPage = await lease.document.getPage(page.pdfPage!);
        if (cancelled) return;
        const context = canvasElement.getContext("2d");
        if (!context) throw new Error("Canvas rendering is unavailable.");
        const bounds = canvasElement.parentElement?.getBoundingClientRect();
        const baseViewport = pdfPage.getViewport({ scale: 1 });
        const pageScale = Math.min(
          (bounds?.width || 420) / baseViewport.width,
          (bounds?.height || 594) / baseViewport.height,
        );
        const pixelRatio = Math.min(window.devicePixelRatio || 1, 2);
        const viewport = pdfPage.getViewport({ scale: pageScale * pixelRatio });
        canvasElement.width = Math.ceil(viewport.width);
        canvasElement.height = Math.ceil(viewport.height);
        canvasElement.style.width = `${viewport.width / pixelRatio}px`;
        canvasElement.style.height = `${viewport.height / pixelRatio}px`;
        renderTask = pdfPage.render({
          canvas: canvasElement,
          canvasContext: context,
          viewport,
        });
        await renderTask.promise;
        if (!cancelled) setLoading(false);
      })
      .catch(() => {
        if (!cancelled) {
          setError("The original PDF page could not be rendered.");
          setLoading(false);
        }
      });

    return () => {
      cancelled = true;
      renderTask?.cancel();
      releaseDocument?.();
    };
  }, [active, conferenceId, page.paper, page.pdfPage, token]);

  return (
    <div className={styles.pdfCanvasPage}>
      {page.pdfError || error ? (
        <p role="status">{page.pdfError || error}</p>
      ) : (
        <>
          <canvas
            ref={canvas}
            role="img"
            aria-label={`Original PDF page ${page.pdfPage} of ${page.pdfPageCount}${page.paper?.original_filename ? ` from ${page.paper.original_filename}` : ""}`}
          />
          {loading && <span className={styles.pdfLoading}><Loading inline label="Loading original paper" /></span>}
        </>
      )}
      <small>
        {page.paper?.original_filename} · page {page.pdfPage} of {page.pdfPageCount}
      </small>
    </div>
  );
}

function PageSheet({
  page,
  pageIndex,
  data,
  logoUrls,
  coverUrl,
  conferenceId,
  token,
  active,
  overflow = false,
  overflowHeight = 0,
  paperScale = 1,
  pageElementRef,
  renderOriginalPdf = true,
}: {
  page: Page;
  pageIndex: number;
  data: BookPreviewData;
  logoUrls: LogoUrls;
  coverUrl: string;
  conferenceId: string;
  token: string;
  active: boolean;
  overflow?: boolean;
  overflowHeight?: number;
  paperScale?: number;
  pageElementRef?: (element: HTMLElement | null) => void;
  renderOriginalPdf?: boolean;
}) {
  const settings = {
    ...data.template,
    toc_size: data.template.toc_size ?? 9,
    paper_title_size: data.template.paper_title_size ?? 22,
    paper_body_size: data.template.paper_body_size ?? 10,
    paper_line_spacing: data.template.paper_line_spacing ?? 1.5,
    cover_title_size: data.template.cover_title_size ?? 28,
    cover_text_size: data.template.cover_text_size ?? 12,
    cover_text_align: data.template.cover_text_align ?? "center",
  };
  const paper = page.paper;
  const reviewed = paper?.reviewed_metadata;
  const extracted = paper?.extracted_metadata;
  const authors =
    reviewed?.authors.length ? reviewed.authors : extracted?.authors ?? [];
  const affiliations =
    reviewed?.affiliations.length
      ? reviewed.affiliations
      : extracted?.affiliations ?? [];
  const abstract = reviewed?.abstract || extracted?.abstract || "";
  const keywords =
    reviewed?.keywords.length ? reviewed.keywords : extracted?.keywords ?? [];
  const rawPaperText = extracted?.body_text || reviewed?.body_text || "";
  const repeatedPaperLines = new Set(
    [
      page.title,
      ...authors,
      ...affiliations,
      abstract,
      ...keywords,
      "abstract",
      "keywords",
    ].map((value) => value.trim().toLocaleLowerCase()),
  );
  const paperText = rawPaperText
    .split(/\r?\n/)
    .filter((line) => !repeatedPaperLines.has(line.trim().toLocaleLowerCase()))
    .join("\n")
    .trim();
  const isCover = page.kind === "cover" || page.kind === "back-cover";
  const committeeGroups =
    page.kind === "front-matter" && page.title !== "Preface"
      ? parseCommittee(page.body)
      : [];
  const pageNumberSlot =
    page.kind !== "paper"
      ? "center"
      : settings.footer_position === "outer"
        ? pageIndex % 2 === 0
          ? "right"
          : "left"
        : settings.footer_position;
  const footerTextSlot = pageNumberSlot === "left" ? "right" : "left";

  return (
    <article
      ref={pageElementRef}
      className={`${styles.sheet} ${styles[page.kind]} ${
        page.kind === "paper" && settings.paper_font_family === "sans"
          ? styles.sans
          : ""
      } ${page.kind === "back-cover" ? styles.backCover : ""} ${
        overflow ? styles.overflow : ""
      } ${page.kind === "cover" && coverUrl ? "cbm-cover-host" : ""}`}
      data-page-index={pageIndex}
      style={{
        "--page-top": `${settings.page_top}mm`,
        "--page-side": `${settings.page_side}mm`,
        "--page-bottom": `${settings.page_bottom}mm`,
        "--paper-title-size": `${settings.paper_title_size * paperScale}pt`,
        "--paper-body-size": `${settings.paper_body_size * paperScale}pt`,
        "--paper-copy-size": `${settings.paper_body_size * 0.85 * paperScale}pt`,
        marginBottom: overflowHeight ? `${overflowHeight}px` : undefined,
      } as CSSProperties}
    >
      {page.kind === "cover" && coverUrl && (
        <CoverPicture frame={coverFrame(settings)} overlay={settings.cover_overlay} src={coverUrl} />
      )}
      {isCover ? (
        <div
          className={styles.coverContent}
          data-layout-content
          data-page-index={pageIndex}
        >
          {page.kind === "cover" ? (
            <>
              <small>{page.subtitle} {data.conference.title}</small>
              <h1 style={{ fontSize: `${settings.cover_title_size}pt` }}>{page.title}</h1>
              <p
                style={{
                  fontSize: `${settings.cover_text_size}pt`,
                  textAlign: settings.cover_text_align,
                }}
              >
                {page.body}
              </p>
            </>
          ) : (
            <>
              <small>{data.front_matter.meta.publisher || "Proceedings"}</small>
              <h1>{page.title}</h1>
              <p>{page.body}</p>
            </>
          )}
        </div>
      ) : (
        <>
          {renderOriginalPdf && page.paper?.content_type === "application/pdf" ? (
            <PdfPageCanvas
              page={page}
              conferenceId={conferenceId}
              token={token}
              active={active}
            />
          ) : (
          <>
          {settings.header_on && page.kind === "paper" && (
            <header className={settings.header_rule ? styles.headerRule : ""}>
              <div className={styles.logoRow}>
                {positions.map((position) => {
                  const enabled = settings[`header_${position}_logo`];
                  const image = settings.header_logos && enabled ? logoUrls[position] : null;
                  const builtInText =
                    position === "left"
                      ? settings.header_conf
                      : position === "center"
                        ? settings.header_org
                        : settings.header_year;
                  return (
                    <span className={styles.logoSlot} key={position}>
                      {image ? (
                        <img
                          src={image}
                          alt={`${position} conference logo`}
                          style={{ maxHeight: `${settings.header_logo_size}mm` }}
                        />
                      ) : (
                        builtInText
                      )}
                    </span>
                  );
                })}
              </div>
            </header>
          )}
          <div
            className={`${styles.pageContent} ${
              page.kind === "title"
                ? styles.titlePageContent
                : page.kind === "paper"
                  ? styles.paperContent
                  : page.kind === "contents"
                    ? styles.contentsContent
                    : styles.frontMatterContent
            }`}
            data-layout-content
            data-page-index={pageIndex}
          >
            {page.kind === "title" ? (
              <div className={styles.titlePageInner}>
                <small>{data.front_matter.fm.title.pre}</small>
                <h1>{page.title}</h1>
                <strong>{data.front_matter.fm.title.year || data.conference.year}</strong>
                <span className={styles.titleRule} />
                <p>
                  {data.front_matter.fm.title.by}
                  {data.front_matter.fm.title.org && (
                    <>
                      <br />
                      {data.front_matter.fm.title.org}
                    </>
                  )}
                </p>
                <p className={styles.titlePublication}>
                  {[
                    data.front_matter.meta.publisher,
                    data.front_matter.meta.venue,
                    data.front_matter.meta.date,
                    data.front_matter.meta.editors,
                  ]
                    .filter(Boolean)
                    .join("\n")}
                </p>
              </div>
            ) : page.kind === "contents" ? (
              <>
                <h1>{page.title}</h1>
                <ol className={styles.contentsList}>
                  {data.papers.length ? (
                    data.papers.map((entry) => (
                      <li key={entry.id} style={{ fontSize: `${settings.toc_size}pt` }}>
                        <span className={styles.contentsTitle}>
                          {paperTitle(entry)}
                        </span>
                        {settings.toc_leaders && (
                          <span className={styles.contentsLeaders} aria-hidden="true">
                            {".".repeat(36)}
                          </span>
                        )}
                        {settings.toc_numbers && (
                          <span>{entry.book_position + 1}</span>
                        )}
                      </li>
                    ))
                  ) : (
                    <li>No papers are assigned to this book.</li>
                  )}
                </ol>
              </>
            ) : page.kind === "paper" ? (
              <>
                <h1>{page.title}</h1>
                <p className={styles.authors}>
                  {authors.length
                    ? authors.join(", ")
                    : "Author details have not been saved."}
                </p>
                {affiliations.length > 0 && (
                  <ul className={styles.affiliations}>
                    {affiliations.map((affiliation) => (
                      <li key={affiliation}>{affiliation}</li>
                    ))}
                  </ul>
                )}
                {abstract && (
                  <section className={styles.abstract}>
                    <h2>Abstract</h2>
                    <p>{abstract}</p>
                  </section>
                )}
                {keywords.length > 0 && (
                  <p className={styles.keywords}>
                    <strong>Keywords:</strong> {keywords.join("; ")}
                  </p>
                )}
                {paperText && (
                  <p
                    className={styles.paperText}
                    style={{ lineHeight: settings.paper_line_spacing }}
                  >
                    {paperText}
                  </p>
                )}
                {!abstract && !paperText && (
                  <p className={styles.paperText}>No paper text has been saved.</p>
                )}
                {(reviewed?.body_truncated || extracted?.body_truncated) && (
                  <small className={styles.truncatedText}>
                    Extracted text is truncated; the original paper remains unchanged.
                  </small>
                )}
              </>
            ) : (
              <>
                <small className={styles.pageLabel}>{page.label}</small>
                <h1>{page.title}</h1>
                {page.title === "Preface" ? (
                  <div className={styles.prefaceText}>
                    {page.body
                      .split(/\n\s*\n/)
                      .map((paragraph) => paragraph.trim())
                      .filter(Boolean)
                      .map((paragraph, paragraphIndex) => (
                        <p key={`${paragraphIndex}-${paragraph.slice(0, 24)}`}>
                          {paragraph}
                        </p>
                      ))}
                  </div>
                ) : (
                  <div className={styles.committeeGroups}>
                    {committeeGroups.map((group, groupIndex) => (
                      <section key={`${group.heading}-${groupIndex}`}>
                        {group.heading && <h2>{group.heading}</h2>}
                        <div className={styles.committeeEntries}>
                          {group.entries.map((entry, entryIndex) => (
                            <div key={`${entry.name}-${entryIndex}`}>
                              <strong>{entry.name}</strong>
                              {entry.role && <span>{entry.role}</span>}
                            </div>
                          ))}
                        </div>
                      </section>
                    ))}
                    {!committeeGroups.length && (
                      <p className={styles.frontMatterText}>{page.body}</p>
                    )}
                  </div>
                )}
              </>
            )}
          </div>
          </>
          )}
          {overflow && (
            <p className={styles.pageWarning} role="status">
              Content exceeds this A4 page. Adjust the formatting before printing.
            </p>
          )}
          {settings.footer_on &&
            !(renderOriginalPdf && page.paper?.content_type === "application/pdf") && (
            <footer
              className={`${styles.pageFooter} ${
                settings.footer_rule ? styles.footerRule : ""
              }`}
            >
              <span className={styles.footerLeft}>
                {footerTextSlot === "left" && settings.footer_text}
                {pageNumberSlot === "left" && <b>{paper ? paper.book_position + 1 : page.label}</b>}
              </span>
              <span className={styles.footerCenter}>
                {pageNumberSlot === "center" && <b>{paper ? paper.book_position + 1 : page.label}</b>}
              </span>
              <span className={styles.footerRight}>
                {footerTextSlot === "right" && settings.footer_text}
                {pageNumberSlot === "right" && <b>{paper ? paper.book_position + 1 : page.label}</b>}
              </span>
            </footer>
          )}
        </>
      )}
    </article>
  );
}

function Icon({ d }: { d: string }) {
  return (
    <svg className={styles.icon} viewBox="0 0 16 16" aria-hidden="true">
      <path d={d} />
    </svg>
  );
}

export function BookPreview({
  conferenceId,
  bookType,
}: {
  conferenceId: string;
  bookType: string;
}) {
  const [data, setData] = useState<BookPreviewData | null>(null);
  const [error, setError] = useState("");
  const [assetError, setAssetError] = useState("");
  const [token, setToken] = useState("");
  const [index, setIndex] = useState(0);
  const [spread, setSpread] = useState(true);
  const [portrait, setPortrait] = useState(false);
  const [stageWidth, setStageWidth] = useState(0);
  const [zoom, setZoom] = useState(100);
  const [query, setQuery] = useState("");
  const [pageQuery, setPageQuery] = useState("");
  const [full, setFull] = useState(false);
  const [fitIssues, setFitIssues] = useState<number[] | null>(null);
  const [overflowSpace, setOverflowSpace] = useState<Record<number, number>>({});
  const [paperScales, setPaperScales] = useState<Record<number, number>>({});
  const [logoUrls, setLogoUrls] = useState<LogoUrls>({});
  const [coverUrl, setCoverUrl] = useState("");
  const [pdfPageCounts, setPdfPageCounts] = useState<Record<string, number>>({});
  const [pdfErrors, setPdfErrors] = useState<Record<string, string>>({});
  const [pdfProgress, setPdfProgress] = useState({ done: 0, total: 0 });
  const [pdfReady, setPdfReady] = useState(false);
  const zoomOverride = useRef(false);
  const box = useRef<HTMLElement>(null);
  const stage = useRef<HTMLElement>(null);
  const flipBook = useRef<FlipBookHandle>(null);
  const objectUrls = useRef<string[]>([]);
  const layoutPages = useMemo(() => (data ? makePages(data) : []), [data]);

  useEffect(() => {
    let active = true;
    const token = window.sessionStorage.getItem(SESSION_KEY);
    if (!token) {
      setError("Your university session is unavailable. Sign in again.");
      return;
    }
    setToken(token);
    getBookPreview(conferenceId, bookType, token)
      .then(async (result) => {
        if (!active) return;
        setData(result);
        setPaperScales({});
        const fetchedLogos: LogoUrls = {};
        const requests = positions.map(async (position) => {
          if (!result.template[`header_${position}_logo_asset_id`]) return;
          try {
            const image = await getFormattingHeaderLogo(
              conferenceId,
              position,
              token,
              bookType,
            );
            if (!active) return;
            const url = URL.createObjectURL(image);
            objectUrls.current.push(url);
            fetchedLogos[position] = url;
          } catch {
            if (active) setAssetError(`The saved ${position} header logo is unavailable.`);
          }
        });
        if (result.template.cover_image_id) {
          requests.push(
            getFormattingCoverImage(conferenceId, token, bookType)
              .then((image) => {
                if (!active) return;
                const url = URL.createObjectURL(image);
                objectUrls.current.push(url);
                setCoverUrl(url);
              })
              .catch(() => {
                if (active) setAssetError("The saved cover image is unavailable.");
              }),
          );
        }
        await Promise.all(requests);
        if (active) setLogoUrls(fetchedLogos);
      })
      .catch((cause) => {
        if (active) setError(errorMessage(cause));
      });
    return () => {
      active = false;
      objectUrls.current.forEach(URL.revokeObjectURL);
      objectUrls.current = [];
    };
  }, [conferenceId, bookType]);

  useEffect(() => {
    if (!data) return;
    const pdfPapers = data.papers.filter(
      (paper) => paper.content_type === "application/pdf",
    );
    setPdfPageCounts({});
    setPdfErrors({});
    setPdfProgress({ done: 0, total: pdfPapers.length });
    setPdfReady(false);
    if (!pdfPapers.length) {
      setPdfReady(true);
      return;
    }

    let active = true;
    let nextPaper = 0;
    const counts: Record<string, number> = {};
    const failures: Record<string, string> = {};
    const loadNext = async () => {
      while (active) {
        const paper = pdfPapers[nextPaper];
        nextPaper += 1;
        if (!paper) return;
        try {
          const pageCount = await getPdfPageCount(
            getResearchPaperFileUrl(conferenceId, paper.id),
            token,
          );
          if (pageCount > 0) counts[paper.id] = pageCount;
          else failures[paper.id] = "This PDF does not contain any pages.";
        } catch {
          failures[paper.id] =
            "The original PDF is unavailable. Check the paper file and try again.";
        }
        if (active) {
          setPdfPageCounts({ ...counts });
          setPdfErrors({ ...failures });
          setPdfProgress((progress) => ({ ...progress, done: progress.done + 1 }));
        }
      }
    };
    void Promise.all(
      Array.from(
        { length: Math.min(3, pdfPapers.length) },
        () => loadNext(),
      ),
    ).then(() => {
      if (active) setPdfReady(true);
    });
    return () => {
      active = false;
    };
  }, [conferenceId, data, token]);

  const pages = useMemo(
    () => expandPdfPages(layoutPages, pdfPageCounts, pdfErrors),
    [layoutPages, pdfErrors, pdfPageCounts],
  );
  const current = pages[index];
  const matches = query.trim()
    ? layoutPages
        .map((page, layoutIndex) => ({
          page,
          pageIndex: page.paper
            ? pages.findIndex((expandedPage) => expandedPage.paper?.id === page.paper?.id)
            : layoutIndex,
        }))
        .filter(({ page }) => {
          const reviewed = page.paper?.reviewed_metadata;
          const extracted = page.paper?.extracted_metadata;
          const authors =
            reviewed?.authors.length ? reviewed.authors : extracted?.authors ?? [];
          return `${page.title} ${authors.join(" ")} ${
            reviewed?.abstract || extracted?.abstract || ""
          }`
            .toLowerCase()
            .includes(query.toLowerCase());
        })
    : [];
  const normalizeIndex = useCallback(
    (next: number) => Math.max(0, Math.min(pages.length - 1, next)),
    [pages.length],
  );
  const go = useCallback((next: number) => {
    const pageIndex = normalizeIndex(next);
    if (pageIndex !== index) {
      setIndex(pageIndex);
      flipBook.current?.pageFlip().turnToPage(pageIndex);
    }
  }, [index, normalizeIndex]);
  const wideBook = spread && stageWidth >= 900;
  const landscapeSpread = wideBook && !portrait;
  const nextIndex = Math.min(
    pages.length - 1,
    index + (landscapeSpread ? (index === 0 ? 1 : 2) : 1),
  );
  const previousIndex = Math.max(
    0,
    index - (landscapeSpread ? (index <= 2 ? index : 2) : 1),
  );
  const activeSpread = landscapeSpread
    ? index === 0
      ? [0]
      : [index, index + 1].filter((pageIndex) => pageIndex < pages.length)
    : [index];
  const changeLayout = useCallback((nextSpread: boolean) => {
    zoomOverride.current = false;
    if (nextSpread === spread) return;
    setSpread(nextSpread);
  }, [spread]);
  const next = useCallback(() => {
    if (index < pages.length - 1) flipBook.current?.pageFlip().flipNext();
  }, [index, pages.length]);
  const previous = useCallback(() => {
    if (index > 0) flipBook.current?.pageFlip().flipPrev();
  }, [index]);

  const handleFlip = useCallback((event: { data: number }) => {
    setIndex(normalizeIndex(event.data));
  }, [normalizeIndex]);
  const handleOrientation = useCallback(
    (event: { data: "portrait" | "landscape" }) => {
      setPortrait(event.data === "portrait");
    },
    [],
  );

  useEffect(() => {
    const element = stage.current;
    if (!element || !pdfReady) return;
    const setWidth = () => setStageWidth(element.clientWidth);
    const fit = () => {
      setWidth();
      const columns = spread && index > 0 && element.clientWidth >= 900 ? 2 : 1;
      const availableWidth = element.clientWidth - 120;
      const availableHeight = element.clientHeight - 64;
      const widthFit = (availableWidth / (460 * columns)) * 100;
      const heightFit = (availableHeight / 650) * 100;
      if (!zoomOverride.current) {
        setZoom(Math.max(20, Math.min(100, widthFit, heightFit)));
      }
    };
    const resize = new ResizeObserver(fit);
    fit();
    resize.observe(element);
    return () => resize.disconnect();
  }, [data, index, pdfReady, spread]);

  useEffect(() => {
    box.current
      ?.querySelector<HTMLButtonElement>(
        `.thumbs button[data-page-index="${activeSpread[0]}"]`,
      )
      ?.scrollIntoView({ behavior: "smooth", block: "nearest", inline: "center" });
  }, [activeSpread]);

  useEffect(() => {
    const printPages = box.current?.querySelector(`.${styles.printPages}`);
    if (!printPages || !layoutPages.length) return;
    setFitIssues(null);
    setOverflowSpace({});
    let frame = 0;
    void document.fonts.ready.then(() => {
      frame = requestAnimationFrame(() => {
        const issues: number[] = [];
        const spacing: Record<number, number> = {};
        const nextScales: Record<number, number> = {};
        printPages
          .querySelectorAll<HTMLElement>("[data-layout-content]")
          .forEach((content) => {
            const pageIndex = Number(content.dataset.pageIndex);
            if (!Number.isInteger(pageIndex)) return;
            if (content.clientHeight === 0) {
              issues.push(pageIndex);
              return;
            }
            const excess = content.scrollHeight - content.clientHeight;
            if (excess > 2) {
              if (layoutPages[pageIndex]?.kind === "paper") {
                const currentScale = paperScales[pageIndex] ?? 1;
                const fitRatio = content.clientHeight / content.scrollHeight;
                const nextScale = Math.max(
                  0.65,
                  currentScale * Math.pow(Math.min(1, fitRatio), 0.8),
                );
                if (nextScale < currentScale - 0.01) {
                  nextScales[pageIndex] = nextScale;
                } else {
                  issues.push(pageIndex);
                  spacing[pageIndex] = Math.ceil(excess) + 80;
                }
              } else {
                issues.push(pageIndex);
                spacing[pageIndex] = Math.ceil(excess) + 80;
              }
            }
          });
        if (Object.keys(nextScales).length) {
          setPaperScales((current) => ({ ...current, ...nextScales }));
          return;
        }
        setFitIssues(issues);
        setOverflowSpace(spacing);
      });
    });
    return () => cancelAnimationFrame(frame);
  }, [data, layoutPages, logoUrls, coverUrl, paperScales]);

  useEffect(() => {
    const syncFullScreen = () => setFull(document.fullscreenElement === box.current);
    document.addEventListener("fullscreenchange", syncFullScreen);
    return () => document.removeEventListener("fullscreenchange", syncFullScreen);
  }, []);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      const target = event.target;
      if (
        target instanceof HTMLElement &&
        (target.isContentEditable ||
          ["INPUT", "TEXTAREA", "SELECT", "BUTTON"].includes(target.tagName))
      ) {
        return;
      }
      if (event.key === "ArrowRight" || event.key === "PageDown") {
        event.preventDefault();
        next();
      } else if (event.key === "ArrowLeft" || event.key === "PageUp") {
        event.preventDefault();
        previous();
      } else if (event.key === "Home") {
        go(0);
      } else if (event.key === "End") {
        go(pages.length - 1);
      } else if (event.key === "+" || event.key === "=") {
        setZoom((value) => Math.min(180, value + 15));
        zoomOverride.current = true;
      } else if (event.key === "-") {
        setZoom((value) => Math.max(20, value - 15));
        zoomOverride.current = true;
      } else if (event.key === "0") {
        zoomOverride.current = false;
        const element = stage.current;
        if (element) {
          const columns = spread && element.clientWidth >= 900 ? 2 : 1;
          const availableWidth = element.clientWidth - 120;
          const availableHeight = element.clientHeight - 70;
          setZoom(
            Math.max(
              35,
              Math.min(
                100,
                (availableWidth / (460 * columns)) * 100,
                (availableHeight / 650) * 100,
              ),
            ),
          );
        }
      } else if (event.key.toLowerCase() === "s") {
        changeLayout(!spread);
      } else if (event.key.toLowerCase() === "f") {
        if (!document.fullscreenElement) {
          void box.current?.requestFullscreen().catch(() => {
            setError("Fullscreen mode is unavailable in this browser.");
          });
        } else {
          void document.exitFullscreen().catch(() => {
            setError("Fullscreen mode could not be closed.");
          });
        }
      } else if (event.key === "/") {
        event.preventDefault();
        box.current?.querySelector<HTMLInputElement>('input[type="search"]')?.focus();
      }
    };
    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [changeLayout, go, next, pages.length, previous, spread]);

  // The workspace top bar and the book bar above give the navigation; the preview keeps the page to itself.
  const chrome = (body: ReactNode) => <div className={styles.page}>{body}</div>;
  if (error && !data) {
    return chrome(
      <p className={styles.state} role="alert">
        {error}
      </p>,
    );
  }
  if (!data) {
    return chrome(<p className={styles.state}><Loading inline label="Loading book preview" /></p>);
  }
  if (!pdfReady) {
    return chrome(
      <p className={styles.state} role="status">
        Preparing original paper pages
        {pdfProgress.total
          ? ` (${pdfProgress.done} of ${pdfProgress.total} PDFs checked)…`
          : "…"}
      </p>,
    );
  }
  if (!current) {
    return chrome(<p className={styles.state}>This book has no pages to preview.</p>);
  }
  const fitLabels = (fitIssues ?? []).map((pageIndex) => {
    const page = layoutPages[pageIndex];
    return page?.kind === "paper"
      ? `Paper ${page.label}: ${page.title}`
      : `${page?.label || "Page"}: ${page?.title || "content"}`;
  });
  const incompletePages = layoutPages.flatMap((page) => {
    const paper = page.paper;
    if (
      paper?.reviewed_metadata?.body_truncated ||
      paper?.extracted_metadata?.body_truncated
    ) {
      return [`Paper ${page.label}: source text extraction is truncated`];
    }
    return [];
  });
  const autoFitCount = Object.keys(paperScales).length;
  const exportBlocked =
    fitIssues === null ||
    fitIssues.length > 0 ||
    incompletePages.length > 0 ||
    Boolean(assetError);
  const activePageIndexes = landscapeSpread
    ? index === 0
      ? [0]
      : [index, index + 1].filter((pageIndex) => pageIndex < pages.length)
    : [index];
  const flipBookWidth = wideBook && index > 0 ? 920 : 460;
  const thumbnailStart = Math.max(0, index - 20);
  const thumbnailEnd = Math.min(pages.length, index + 21);
  const thumbnailStep = 56;
  const progress = pages.length > 1 ? index / (pages.length - 1) : 0;
  const stackLeft = spread ? Math.max(2, progress * 16) : 0;
  const stackRight = spread ? Math.max(2, (1 - progress) * 16) : 5;
  const currentPageText = current.paper?.content_type === "application/pdf"
    ? `${current.title} · PDF page ${current.pdfPage || 1} of ${current.pdfPageCount || "?"}`
    : current.title;

  return chrome(
    <section ref={box} className={styles.viewer} aria-label="Book preview">
      <header className={styles.top}>
        <div className={styles.title}>
          <small>Publication preview</small>
          Proceedings of {data.conference.title}
        </div>
        <div className={styles.find}>
          <Label>
            Search papers
            <Input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Title or author"
              type="search"
            />
            {matches.length > 0 && (
              <div className={styles.results}>
                {matches.slice(0, 6).map(({ page, pageIndex }) => (
                  <button
                    key={`${page.label}-${pageIndex}`}
                    onClick={() => {
                      go(pageIndex);
                      setQuery("");
                    }}
                    type="button"
                  >
                    {page.title}
                    <small>{page.label}</small>
                  </button>
                ))}
              </div>
            )}
            {query.trim() && matches.length === 0 && (
              <div className={styles.results}>
                <p>No papers match that search.</p>
              </div>
            )}
          </Label>
          <Label>
            Go to page
            <Input
              value={pageQuery}
              onChange={(event) => setPageQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key !== "Enter") return;
                const value = pageQuery.trim().toLowerCase();
                if (!value) return;
                const pageIndex = pages.findIndex(
                  (page) =>
                    page.label.toLowerCase() === value ||
                    page.title.toLowerCase().includes(value),
                );
                if (pageIndex >= 0) go(pageIndex);
              }}
              placeholder="12 or vi"
            />
          </Label>
        </div>
      </header>
      <main
        ref={stage}
        className={styles.stage}
        aria-label="A4 book preview"
      >
        <Button
          variant="stage"
          size="icon-lg"
          aria-label="Previous page"
          disabled={index === 0}
          onClick={previous}
          type="button"
          className={cn(
            `${styles.stageNav} ${styles.stagePrevious}`,
            "rounded-full border-[#3a5478] bg-[rgb(6_47_51/60%)] text-white hover:bg-[rgb(6_47_51/85%)]"
          )}>
          <Icon d="M10 3L5 8l5 5" />
        </Button>
        <div
          className={`${styles.flipBookFrame} ${
            flipBookWidth === 920 ? "" : styles.singleBook
          }`}
          style={{
            width: flipBookWidth,
            height: 650,
            transform: `scale(${zoom / 100})`,
          }}
        >
          {spread && index > 0 && (
            <span className={`${styles.stack} ${styles.stackL}`} style={{ width: stackLeft }} aria-hidden="true" />
          )}
          {index < pages.length - 1 && (
            <span className={`${styles.stack} ${styles.stackR}`} style={{ width: stackRight }} aria-hidden="true" />
          )}
          <HTMLFlipBook
            key={flipBookWidth}
            ref={flipBook}
            className={styles.pageFlipBook}
            style={index === 0 ? { visibility: "hidden" } : {}}
            width={460}
            height={650}
            size="fixed"
            minWidth={260}
            maxWidth={560}
            minHeight={367}
            maxHeight={720}
            drawShadow
            maxShadowOpacity={0.42}
            flippingTime={900}
            usePortrait
            startPage={index}
            startZIndex={10}
            autoSize={false}
            showCover
            mobileScrollSupport={false}
            clickEventForward={false}
            useMouseEvents
            swipeDistance={30}
            showPageCorners
            disableFlipByClick
            onFlip={handleFlip}
            onChangeOrientation={handleOrientation}
          >
            {pages.map((page, pageIndex) => {
              const layoutPageIndex = page.paper
                ? layoutPages.findIndex(
                    (layoutPage) => layoutPage.paper?.id === page.paper?.id,
                  )
                : pageIndex;
              return (
                <FlipLeaf
                  key={`${page.paper?.id ?? page.kind}-${page.pdfPage ?? page.label}`}
                  data-page-index={pageIndex}
                >
                  <PageSheet
                    page={page}
                    pageIndex={layoutPageIndex}
                    data={data}
                    logoUrls={logoUrls}
                    coverUrl={coverUrl}
                    conferenceId={conferenceId}
                    token={token}
                    active={Math.abs(index - pageIndex) <= 3}
                    overflow={fitIssues?.includes(layoutPageIndex) ?? false}
                    overflowHeight={overflowSpace[layoutPageIndex] ?? 0}
                    paperScale={paperScales[layoutPageIndex] ?? 1}
                  />
                </FlipLeaf>
              );
            })}
          </HTMLFlipBook>
          {index === 0 && (
            <div className={styles.standaloneCover}>
              <PageSheet
                page={pages[0]}
                pageIndex={0}
                data={data}
                logoUrls={logoUrls}
                coverUrl={coverUrl}
                conferenceId={conferenceId}
                token={token}
                active
                overflow={fitIssues?.includes(0) ?? false}
                overflowHeight={overflowSpace[0] ?? 0}
                paperScale={paperScales[0] ?? 1}
              />
            </div>
          )}
        </div>
        <Button
          variant="stage"
          size="icon-lg"
          aria-label="Next page"
          disabled={nextIndex >= pages.length}
          onClick={next}
          type="button"
          className={cn(
            `${styles.stageNav} ${styles.stageNext}`,
            "rounded-full border-[#3a5478] bg-[rgb(6_47_51/60%)] text-white hover:bg-[rgb(6_47_51/85%)]"
          )}>
          <Icon d="M6 3l5 5-5 5" />
        </Button>
      </main>
      <footer className={styles.bar}>
        <div>
          <Button
            variant="stage"
            size="xs"
            disabled={index === 0}
            onClick={previous}
            type="button"
            className="min-h-8 px-3 text-[12px]">
            Previous
          </Button>
          <Button
            variant="stage"
            size="xs"
            disabled={nextIndex >= pages.length}
            onClick={next}
            type="button"
            className="min-h-8 px-3 text-[12px]">
            Next
          </Button>
        </div>
        <div className={styles.barMid}>
          <span>
            {index === 0
              ? "Front cover"
              : current.kind === "back-cover"
                ? "Back cover"
                : current.kind === "paper"
                  ? `Paper ${current.label}`
                  : `Front matter, page ${current.label}`}
          </span>
          <small>{index === 0 ? "No page number" : currentPageText}</small>
        </div>
        <div className={styles.barRight}>
          <Button
            variant="stage"
            size="icon-xs"
            aria-label="Zoom out"
            onClick={() => {
              zoomOverride.current = true;
              setZoom((value) => Math.max(20, value - 10));
            }}
            type="button"
            className={cn(styles.ibtn, "text-[#e6e6e2]")}>
            <Icon d="M3 8h10" />
          </Button>
          <output>{Math.round(zoom)}%</output>
          <Button
            variant="stage"
            size="icon-xs"
            aria-label="Zoom in"
            onClick={() => {
              zoomOverride.current = true;
              setZoom((value) => Math.min(180, value + 15));
            }}
            type="button"
            className={cn(styles.ibtn, "text-[#e6e6e2]")}>
            <Icon d="M8 3v10M3 8h10" />
          </Button>
          <Button
            variant="stage"
            size="xs"
            onClick={() => {
              zoomOverride.current = false;
              const element = stage.current;
              if (!element) return;
              const columns = spread && index > 0 && element.clientWidth >= 900 ? 2 : 1;
              const availableWidth = element.clientWidth - 120;
              const availableHeight = element.clientHeight - 70;
              const widthFit =
                (availableWidth / (460 * columns)) * 100;
              const heightFit = (availableHeight / 650) * 100;
              setZoom(Math.max(20, Math.min(100, widthFit, heightFit)));
            }}
            type="button"
            className="min-h-8 px-3 text-[12px]">
            Fit
          </Button>
          <span className={styles.sep} aria-hidden="true" />
          <Button
            variant={(!spread ? "stage-on" : "stage")}
            size="xs"
            onClick={() => changeLayout(false)}
            type="button"
            className={cn(!spread ? styles.on : "", "min-h-8 px-3 text-[12px]")}>
            Single
          </Button>
          <Button
            variant={(spread ? "stage-on" : "stage")}
            size="xs"
            onClick={() => changeLayout(true)}
            type="button"
            className={cn(spread ? styles.on : "", "min-h-8 px-3 text-[12px]")}>
            Spread
          </Button>
          <span className={styles.sep} aria-hidden="true" />
          <Button
            variant="stage"
            size="xs"
            onClick={() => {
              if (!document.fullscreenElement) {
                void box.current?.requestFullscreen().catch(() => {
                  setError("Fullscreen mode is unavailable in this browser.");
                });
              } else {
                void document.exitFullscreen().catch(() => {
                  setError("Fullscreen mode could not be closed.");
                });
              }
            }}
            type="button"
            className="min-h-8 px-3 text-[12px]">
            {full ? "Exit fullscreen" : "Fullscreen"}
          </Button>
        </div>
      </footer>
      {(error ||
        assetError ||
        fitIssues === null ||
        fitLabels.length > 0 ||
        incompletePages.length > 0 ||
        autoFitCount > 0) && (
        <div
          className={`${styles.notice} ${
            fitLabels.length || incompletePages.length ? styles.warning : ""
          }`}
          role={fitLabels.length || incompletePages.length || assetError ? "alert" : "status"}
        >
          {assetError
            ? `${assetError} PDF export is disabled until the asset can be loaded.`
            : error
              ? error
              : fitIssues === null
                ? "Checking each A4 page for overflow before PDF export…"
              : fitLabels.length || incompletePages.length
                ? [
                    autoFitCount
                      ? `Auto-fit reduced typography on ${autoFitCount} paper page${autoFitCount === 1 ? "" : "s"} (minimum 65% of the selected size).`
                      : "",
                    fitLabels.length
                      ? `${fitLabels.length} page${fitLabels.length === 1 ? "" : "s"} exceed the A4 content area. Adjust page margins or type size to fit. ${fitLabels.slice(0, 3).join("; ")}${fitLabels.length > 3 ? "; …" : ""}`
                      : "",
                    incompletePages.length
                      ? `${incompletePages.length} paper${incompletePages.length === 1 ? "" : "s"} have truncated source text; full paper output cannot be verified.`
                      : "",
                    "PDF export is disabled until every page and paper passes these checks.",
                  ]
                    .filter(Boolean)
                    .join(" ")
                : ""}
          {fitIssues?.length === 0 && autoFitCount > 0
            ? `Auto-fit reduced typography on ${autoFitCount} paper page${autoFitCount === 1 ? "" : "s"} (minimum 65% of the selected size).`
            : ""}
          {(fitLabels.length > 0 || incompletePages.length > 0) && (
            <Link href={`/university/conferences/${encodeURIComponent(conferenceId)}/books/${encodeURIComponent(bookType)}/formatting-template`}>
              Open formatting template
            </Link>
          )}
        </div>
      )}
      <nav className={styles.thumbs} aria-label="Book pages">
        {thumbnailStart > 0 && (
          <span
            className={styles.thumbSpacer}
            style={{ width: `${thumbnailStart * thumbnailStep}px` }}
            aria-hidden="true"
          />
        )}
        {pages.slice(thumbnailStart, thumbnailEnd).map((page, visibleIndex) => {
          const pageIndex = thumbnailStart + visibleIndex;
          return (
          <button
            className={
              activePageIndexes.includes(pageIndex)
                ? styles.active
                : ""
            }
            data-page-index={pageIndex}
            key={`${page.paper?.id ?? page.kind}-${page.pdfPage ?? page.label}`}
            onClick={() => go(pageIndex)}
            type="button"
          >
            <span
              aria-hidden="true"
              className={`${styles.thumbPage} ${styles[page.kind]} ${page.kind === "cover" && coverUrl ? "cbm-cover-host" : ""}`}
            >
              {page.kind === "cover" && coverUrl && (
                <CoverPicture frame={coverFrame(data.template)} overlay={data.template.cover_overlay} src={coverUrl} />
              )}
              <strong>{page.title}</strong>
              <small>{pagePreviewText(page).slice(0, 220)}</small>
            </span>
            <small>
              {page.label}
              {page.pdfPage ? ` · ${page.pdfPage}` : ""}
              {fitIssues?.includes(pageIndex) ? " · overflow" : ""}
            </small>
          </button>
          );
        })}
        {thumbnailEnd < pages.length && (
          <span
            className={styles.thumbSpacer}
            style={{ width: `${(pages.length - thumbnailEnd) * thumbnailStep}px` }}
            aria-hidden="true"
          />
        )}
      </nav>
      <div className={styles.printPages} aria-hidden="true">
        {layoutPages.map((page, pageIndex) => (
          <PageSheet
            key={`print-${page.kind}-${page.label}`}
            page={page}
            pageIndex={pageIndex}
            data={data}
            logoUrls={logoUrls}
            coverUrl={coverUrl}
            conferenceId={conferenceId}
            token={token}
            active={false}
            paperScale={paperScales[pageIndex] ?? 1}
            renderOriginalPdf={false}
          />
        ))}
      </div>
    </section>,
  );
}
