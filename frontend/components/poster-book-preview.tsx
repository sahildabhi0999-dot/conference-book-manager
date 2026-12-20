"use client";

import dynamic from "next/dynamic";
import Link from "next/link";
import { forwardRef, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import {
  errorMessage,
  getFormattingCoverImage,
  getFormattingHeaderLogo,
  getFormattingTemplate,
  getFrontMatter,
  getFrontMatterAsset,
  getPosterImage,
  listPosters,
  SESSION_KEY,
} from "../lib/admin-api";
import type {
  Conference,
  FormattingTemplateSettings,
  FrontMatterContent,
  FrontMatterMetadata,
  HeaderLogoPosition,
  Poster,
} from "../lib/admin-api";
import { buildPages } from "../lib/poster-book-pages";
import type { Page } from "../lib/poster-book-pages";
import { CommitteeSheet, COMMITTEE_TITLES } from "./committee-sheet";
import { PosterInfoBody } from "./poster-info-page";
import { CoverPicture, coverFrame } from "./cover-picture";
import styles from "./poster-book-preview.module.css";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { Input } from "@/components/ui/input";
import { Loading } from "@/components/ui/loading";
import { Label } from "@/components/ui/label";

const SLOT_W = 360;
const SLOT_H = 510;
// The flip book works on 460 x 650 pages (same as the research paper preview); page content is drawn at 360 x 510 and scaled up.
const BOOK_W = 460;
const BOOK_H = 650;
const CONTENT_SCALE = BOOK_W / SLOT_W;

const HTMLFlipBook = dynamic(() => import("react-pageflip"), { ssr: false });
type FlipBookHandle = { pageFlip: () => { flipNext: () => void; flipPrev: () => void; turnToPage: (page: number) => void } };

/** One leaf of the book. Covers are rigid (they do not bend), inner pages are flexible paper. */
const FlipLeaf = forwardRef<HTMLDivElement, { children: ReactNode; hard?: boolean; "data-page-index": number }>(function FlipLeaf(
  { children, hard, ...attributes },
  ref,
) {
  return (
    <div {...attributes} className={styles.flipLeaf} data-density={hard ? "hard" : "soft"} ref={ref}>
      <div className={styles.scaleBox}>{children}</div>
    </div>
  );
});
const MM = SLOT_W / 210; // px per millimetre on the A4-proportioned page
const PT = (MM * 25.4) / 72; // px per typographic point
const LOGO_POSITIONS: HeaderLogoPosition[] = ["left", "center", "right"];
const pad2 = (n: number) => String(n).padStart(2, "0");

export function PosterBookPreview({ conference, conferenceId }: { conference: Conference; conferenceId: string }) {
  const [posters, setPosters] = useState<Poster[]>([]);
  const [fm, setFm] = useState<FrontMatterContent | null>(null);
  const [meta, setMeta] = useState<FrontMatterMetadata | null>(null);
  const [frontError, setFrontError] = useState("");
  const [tpl, setTpl] = useState<FormattingTemplateSettings | null>(null);
  const [tplError, setTplError] = useState("");
  const [coverUrl, setCoverUrl] = useState("");
  const [committeePhotoId, setCommitteePhotoId] = useState("");
  const [committeePhotoUrl, setCommitteePhotoUrl] = useState("");
  const [logoUrls, setLogoUrls] = useState<Partial<Record<HeaderLogoPosition, string>>>({});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [reload, setReload] = useState(0);
  const [index, setIndex] = useState(0); // current page (the left page of an open spread)
  const [single, setSingle] = useState(false);
  const [portrait, setPortrait] = useState(false);
  const [stageW, setStageW] = useState(0);
  const flipBook = useRef<FlipBookHandle>(null);
  const [zoom, setZoom] = useState<number | "fit">("fit");
  const [fitScale, setFitScale] = useState(1);
  const [query, setQuery] = useState("");
  const [jump, setJump] = useState("");
  const [jumpMissed, setJumpMissed] = useState(false);
  const [images, setImages] = useState<Record<string, string>>({});
  const [failed, setFailed] = useState<Record<string, boolean>>({});
  const [isFull, setIsFull] = useState(false);
  const requested = useRef(new Set<string>());
  const root = useRef<HTMLElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const imagesRef = useRef<Record<string, string>>({});
  imagesRef.current = images;

  useEffect(() => {
    let active = true;
    const token = window.sessionStorage.getItem(SESSION_KEY);
    if (!token) {
      setError("Your university session is unavailable. Sign in again.");
      setLoading(false);
      return;
    }
    setLoading(true);
    setError("");
    setFrontError("");
    setTplError("");
    Promise.all([
      listPosters(conferenceId, token),
      getFrontMatter(conferenceId, token, "poster").then(
        (saved) => ({ saved }),
        (frontMatterError: unknown) => ({ failure: errorMessage(frontMatterError) }),
      ),
      getFormattingTemplate(conferenceId, token, "poster").then(
        (saved) => ({ settings: saved.settings }),
        (templateError: unknown) => ({ failure: errorMessage(templateError) }),
      ),
    ])
      .then(([items, front, template]) => {
        if (!active) return;
        if ("settings" in template) setTpl(template.settings);
        else {
          setTpl(null);
          setTplError(template.failure);
        }
        setPosters([...items].sort((a, b) => a.position - b.position));
        if ("saved" in front) {
          setFm(front.saved.fm);
          setMeta(front.saved.meta);
          const photo = front.saved.fm.committee_image_enabled ? front.saved.assets.find((asset) => asset.kind === "optional_image") : undefined;
          setCommitteePhotoId(photo?.id ?? "");
        } else {
          setFm(null);
          setMeta(null);
          setCommitteePhotoId("");
          setFrontError(front.failure);
        }
      })
      .catch((requestError: unknown) => active && setError(errorMessage(requestError)))
      .finally(() => active && setLoading(false));
    return () => {
      active = false;
    };
  }, [conferenceId, reload]);

  useEffect(() => () => Object.values(imagesRef.current).forEach((url) => URL.revokeObjectURL(url)), []);

  // Cover background and header logos come from the saved formatting template.
  const coverId = tpl?.cover_image_id ?? null;
  const logoIds = LOGO_POSITIONS.map((position) => (tpl ? tpl[`header_${position}_logo_asset_id`] : null) ?? "").join("|");
  useEffect(() => {
    const token = window.sessionStorage.getItem(SESSION_KEY);
    if (!token || !tpl) {
      setCoverUrl("");
      setLogoUrls({});
      return;
    }
    let active = true;
    const created: string[] = [];
    const keep = (blob: Blob) => {
      const url = URL.createObjectURL(blob);
      created.push(url);
      return url;
    };
    setCoverUrl("");
    setLogoUrls({});
    if (coverId) {
      getFormattingCoverImage(conferenceId, token, "poster")
        .then((blob) => active && setCoverUrl(keep(blob)))
        .catch(() => undefined);
    }
    LOGO_POSITIONS.forEach((position) => {
      if (!tpl[`header_${position}_logo_asset_id`]) return;
      getFormattingHeaderLogo(conferenceId, position, token, "poster")
        .then((blob) => active && setLogoUrls((current) => ({ ...current, [position]: keep(blob) })))
        .catch(() => undefined);
    });
    return () => {
      active = false;
      created.forEach((url) => URL.revokeObjectURL(url));
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [conferenceId, coverId, logoIds, Boolean(tpl)]);

  // The committee photo, printed after the last committee list.
  useEffect(() => {
    const token = window.sessionStorage.getItem(SESSION_KEY);
    setCommitteePhotoUrl("");
    if (!token || !committeePhotoId) return;
    let active = true;
    let url = "";
    getFrontMatterAsset(conferenceId, committeePhotoId, token, "poster")
      .then((blob) => {
        if (!active) return;
        url = URL.createObjectURL(blob);
        setCommitteePhotoUrl(url);
      })
      .catch(() => undefined);
    return () => {
      active = false;
      if (url) URL.revokeObjectURL(url);
    };
  }, [conferenceId, committeePhotoId]);

  const pages = useMemo(() => buildPages(posters, fm), [posters, fm]);
  const lastCommittee = useMemo(() => pages.reduce((found, page, i) => (page.k === "committee" ? i : found), -1), [pages]);
  const last = pages.length;

  const wide = !single && stageW >= 900;
  const landscape = wide && !portrait;
  const flipBookWidth = wide && index > 0 ? BOOK_W * 2 : BOOK_W;
  const visible = useMemo(() => {
    if (!landscape) return [index];
    return index === 0 ? [0] : [index, index + 1].filter((i) => i < last);
  }, [landscape, index, last]);

  const ensureImage = useCallback(
    (poster: Poster, force = false) => {
      if (!force && requested.current.has(poster.id)) return;
      requested.current.add(poster.id);
      const token = window.sessionStorage.getItem(SESSION_KEY);
      if (!token) return;
      setFailed((current) => ({ ...current, [poster.id]: false }));
      getPosterImage(conferenceId, poster.id, token)
        .then((blob) => setImages((current) => ({ ...current, [poster.id]: URL.createObjectURL(blob) })))
        .catch(() => {
          requested.current.delete(poster.id);
          setFailed((current) => ({ ...current, [poster.id]: true }));
        });
    },
    [conferenceId],
  );

  // Load the poster images of the open pages and a few on either side, so turning a page never shows a blank.
  useEffect(() => {
    for (let i = Math.max(0, index - 3); i <= Math.min(last - 1, index + 5); i += 1) {
      const page = pages[i];
      if (page?.k === "poster") ensureImage(page.poster);
    }
  }, [index, last, pages, ensureImage]);

  // Fit the open pages inside the stage.
  const slotsShown = flipBookWidth === BOOK_W * 2 ? 2 : 1;
  useEffect(() => {
    const node = stage.current;
    if (!node) return;
    const measure = () => {
      setStageW(node.clientWidth);
      const availW = node.clientWidth - 150;
      const availH = node.clientHeight - 56;
      if (availW <= 0 || availH <= 0) return;
      setFitScale(Math.max(0.3, Math.min(availW / (BOOK_W * slotsShown), availH / BOOK_H, 1.4)));
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [slotsShown, loading, isFull]);
  const scale = zoom === "fit" ? fitScale : zoom;

  /** Index of the left page of the spread that holds page i. */
  const leftOf = useCallback((i: number) => (landscape ? (i <= 0 ? 0 : i % 2 === 1 ? i : i - 1) : i), [landscape]);

  const goTo = useCallback(
    (i: number) => {
      if (i < 0 || i >= last) return;
      const target = leftOf(i);
      if (target === index) return;
      setIndex(target);
      flipBook.current?.pageFlip().turnToPage(target);
    },
    [last, index, leftOf],
  );
  const turn = useCallback(
    (dir: number) => {
      if (dir > 0 && index < last - 1) flipBook.current?.pageFlip().flipNext();
      if (dir < 0 && index > 0) flipBook.current?.pageFlip().flipPrev();
    },
    [index, last],
  );
  const atFirst = index <= 0;
  const atLast = landscape ? index >= last - 2 && (index === 0 ? last <= 1 : index + 1 >= last - 1) : index >= last - 1;
  const handleFlip = useCallback((event: { data: number }) => setIndex(Math.max(0, Math.min(last - 1, event.data))), [last]);
  const handleOrientation = useCallback((event: { data: "portrait" | "landscape" }) => setPortrait(event.data === "portrait"), []);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (target?.closest("input, textarea, select, [contenteditable='true'], [role='slider'], [role='tab'], [role='radio'], [role='menuitem']") || event.altKey || event.ctrlKey || event.metaKey) return;
      if (event.key === "ArrowRight") turn(1);
      if (event.key === "ArrowLeft") turn(-1);
      if (event.key === "Home") goTo(0);
      if (event.key === "End") goTo(last - 1);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [turn, goTo, last]);

  useEffect(() => {
    const onChange = () => setIsFull(document.fullscreenElement === root.current);
    document.addEventListener("fullscreenchange", onChange);
    return () => document.removeEventListener("fullscreenchange", onChange);
  }, []);
  const toggleFullscreen = () => {
    if (document.fullscreenElement) void document.exitFullscreen();
    else void root.current?.requestFullscreen?.();
  };

  const matches = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!needle) return [];
    return pages
      .map((page, i) => ({ page, i }))
      .filter(({ page }) => page.k === "poster" && `${page.poster.title} ${page.poster.authors} ${page.poster.filename}`.toLowerCase().includes(needle))
      .slice(0, 8);
  }, [query, pages]);

  const submitJump = () => {
    const value = jump.trim().toLowerCase();
    if (!value) return;
    const found = pages.findIndex((page) => page.label && page.label.toLowerCase() === value);
    setJumpMissed(found < 0);
    if (found >= 0) goTo(found);
  };

  const describe = (i: number): string => {
    const page = pages[i];
    if (!page) return "";
    switch (page.k) {
      case "cover":
        return "Front cover";
      case "back":
        return "Back cover";
      case "blank":
        return "";
      case "title":
        return `Title page, page ${page.label}`;
      case "committee":
        return `${COMMITTEE_TITLES[page.section]}, page ${page.label}`;
      case "preface":
        return `Preface, page ${page.label}`;
      case "contents":
        return `Contents, page ${page.label}`;
      case "info":
        return `Poster ${pad2(page.pos)} of ${pad2(posters.length)}, information, page ${page.label}`;
      default:
        return `Poster ${pad2(page.pos)} of ${pad2(posters.length)}, image, page ${page.label}`;
    }
  };
  const labels = visible.map(describe).filter(Boolean);
  const label = labels.length ? labels.join(" and ") : "Blank page";

  const base = `/university/conferences/${encodeURIComponent(conferenceId)}/books/poster`;

  if (loading) return <p className={styles.state} role="status"><Loading inline label="Loading poster preview" /></p>;
  if (error) {
    return (
      <div className={styles.state} role="alert">
        <p>{error}</p>
        <Button
          variant="outline"
          onClick={() => setReload((value) => value + 1)}
          type="button"
          className={styles.btn}>
          Try again
        </Button>
      </div>
    );
  }
  if (posters.length === 0) {
    return (
      <div className={styles.state} role="status">
        <p>This Poster Book has no posters to preview yet.</p>
        <Button asChild variant="outline"><Link href={base} className={styles.btn}>
            Import posters
          </Link></Button>
      </div>
    );
  }

  const renderPage = (i: number | null) => {
    if (i === null) return <div className={`${styles.slot} ${styles.none}`} />;
    const page = pages[i];
    if (page.k === "blank") return <div className={`${styles.slot} ${styles.blank}`} aria-hidden="true" />;
    if (page.k === "cover") {
      const title = fm?.cover.title || conference.title;
      const year = fm?.cover.year || String(conference.year);
      const org = fm?.cover.org || conference.organization || "";
      return (
        <div
          className={`${styles.slot} ${styles.cover} ${coverUrl ? "cbm-cover-host" : ""}`}
          style={{ textAlign: tpl?.cover_text_align }}
        >
          {coverUrl && <CoverPicture frame={coverFrame(tpl)} overlay={tpl ? tpl.cover_overlay : 0} src={coverUrl} />}
          <div>
            {fm?.title.pre && <small>{fm.title.pre}</small>}
            <h3 style={tpl ? { fontSize: tpl.cover_title_size * PT } : undefined}>{title}</h3>
            <small style={tpl ? { fontSize: tpl.cover_text_size * PT } : undefined}>{year}</small>
            {org && <small style={tpl ? { fontSize: tpl.cover_text_size * PT } : undefined}>{org}</small>}
          </div>
        </div>
      );
    }
    if (page.k === "back") {
      const lines = [meta?.publisher, meta?.venue, meta?.date, meta?.isbn ? `ISBN ${meta.isbn}` : ""].filter(Boolean) as string[];
      return (
        <div className={`${styles.slot} ${styles.cover}`}>
          <div>
            <h3>{fm?.cover.title || conference.title}</h3>
            {lines.length ? lines.map((line) => <small key={line}>{line}</small>) : <small>{fm?.cover.year || conference.year}</small>}
          </div>
        </div>
      );
    }
    if (page.k === "title" && fm) {
      return (
        <div className={`${styles.slot} ${styles.text} ${styles.centered}`}>
          <div>
            {fm.title.pre && <small>{fm.title.pre}</small>}
            <h4>{fm.title.title || conference.title}</h4>
            {fm.title.by && <p>{fm.title.by}</p>}
            {fm.title.org && <p className={styles.pre}>{fm.title.org}</p>}
            {fm.title.year && <small>{fm.title.year}</small>}
          </div>
          <span className={styles.folio}>{page.label}</span>
        </div>
      );
    }
    if (page.k === "committee" && fm) {
      return (
        <div className={`${styles.slot} ${styles.text}`}>
          <div className={styles.fill}>
            <CommitteeSheet
              className={styles.committee}
              photoUrl={i === lastCommittee ? committeePhotoUrl : undefined}
              section={page.section}
              text={fm[page.section].text}
            />
          </div>
          <span className={styles.folio}>{page.label}</span>
        </div>
      );
    }
    if (page.k === "preface") {
      return (
        <div className={`${styles.slot} ${styles.text}`}>
          <div className={styles.fill}>
            <h4>Preface{page.parts > 1 ? ` (${page.part} of ${page.parts})` : ""}</h4>
            {page.text.split("\n\n").map((paragraph, index) => (
              <p key={index}>{paragraph}</p>
            ))}
          </div>
          <span className={styles.folio}>{page.label}</span>
        </div>
      );
    }
    if (page.k === "contents") {
      return (
        <div className={`${styles.slot} ${styles.text}`}>
          <div className={styles.fill}>
            <h4>{fm?.toc.heading || "Contents"}</h4>
            <ol className={styles.toc}>
              {page.items.map((item) => (
                <li key={item.n} style={tpl ? { fontSize: tpl.toc_size * PT } : undefined}>
                  <span>{item.title}</span>
                  {(!tpl || (tpl.toc_leaders && tpl.toc_numbers)) && <i aria-hidden="true" />}
                  {(!tpl || tpl.toc_numbers) && <b>{item.label}</b>}
                </li>
              ))}
            </ol>
          </div>
          <span className={styles.folio}>{page.label}</span>
        </div>
      );
    }
    if (page.k !== "poster" && page.k !== "info") return <div className={`${styles.slot} ${styles.blank}`} aria-hidden="true" />;

    // Margins, header and footer follow the saved formatting template (plain layout until it loads).
    const sans = tpl?.paper_font_family === "sans";
    const logoShown = (position: HeaderLogoPosition) => Boolean(tpl && tpl.header_logos && tpl[`header_${position}_logo`] && logoUrls[position]);
    const anyLogo = LOGO_POSITIONS.some((position) => logoShown(position));
    const headerText: Record<HeaderLogoPosition, string> = { left: tpl?.header_conf ?? "", center: tpl?.header_org ?? "", right: tpl?.header_year ?? "" };
    const side = !tpl ? "right" : tpl.footer_position === "outer" ? (i % 2 === 0 ? "right" : "left") : tpl.footer_position;
    const framed = (body: ReactNode) => (
      <div
        className={`${styles.slot} ${styles.tplPage}`}
        style={{
          padding: tpl ? `${tpl.page_top * MM}px ${tpl.page_side * MM}px ${tpl.page_bottom * MM}px` : `${14 * MM}px ${14 * MM}px ${18 * MM}px`,
          fontFamily: sans ? '"Hanken Grotesk Variable", "Hanken Grotesk", Arial, sans-serif' : '"Newsreader Variable", "Newsreader", Georgia, serif',
        }}
      >
        {tpl?.header_on && (
          <>
            <div className={styles.tplHeader} style={{ minHeight: anyLogo ? tpl.header_logo_size * MM : undefined }}>
              {LOGO_POSITIONS.map((position) => (
                <span key={position}>
                  {logoShown(position) ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img alt="" src={logoUrls[position]} style={{ height: (tpl?.header_logo_size ?? 14) * MM }} />
                  ) : (
                    headerText[position]
                  )}
                </span>
              ))}
            </div>
            {tpl.header_rule && <hr className={styles.tplRule} />}
          </>
        )}
        {body}
        {tpl ? (
          tpl.footer_on && (
            <div className={`${styles.tplFooter} ${tpl.footer_rule ? styles.tplFooterRule : ""}`}>
              <span>{side === "left" ? page.label : tpl.footer_text}</span>
              <span style={{ textAlign: "center" }}>{side === "center" ? page.label : ""}</span>
              <span style={{ textAlign: "right" }}>{side === "right" ? page.label : side === "left" ? tpl.footer_text : ""}</span>
            </div>
          )
        ) : (
          <span className={styles.folio}>{page.label}</span>
        )}
      </div>
    );

    if (page.k === "info") {
      return framed(
        <div className={styles.infoWrap} style={{ fontSize: (tpl?.paper_body_size ?? 10) * PT * 1.4, lineHeight: tpl?.paper_line_spacing }}>
          <PosterInfoBody conference={conference} meta={meta} poster={page.poster} position={page.pos} />
        </div>,
      );
    }

    const url = images[page.poster.id];
    return framed(
      <div className={styles.imgBox}>
        {url ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img className={styles.img} src={url} alt={page.poster.title} />
        ) : failed[page.poster.id] ? (
          <div className={styles.imgFail}>
            <p>Image unavailable</p>
            <Button
              variant="outline"
              size="sm"
              onClick={() => ensureImage(page.poster, true)}
              type="button"
              className={styles.btn}>
              Retry
            </Button>
          </div>
        ) : (
          <div className={styles.imgPending}><Loading inline label="Loading" /></div>
        )}
      </div>,
    );
  };

  const thumbLabel = (page: Page) => (page.k === "cover" ? "Cover" : page.k === "back" ? "Back" : page.label);

  return (
    <section ref={root} className={`${styles.viewer} ${isFull ? styles.full : ""}`} aria-label="Poster Book preview">
      <div className={styles.top}>
        <div className={styles.ttl}>
          <small>Poster Book preview</small>
          <span>{fm?.cover.title || conference.title}</span>
        </div>
        <div className={styles.find}>
          <Label className={styles.field}>
            Search posters
            <Input
              autoComplete="off"
              className={styles.inp}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Poster title, author or file"
              type="search"
              value={query}
            />
            {matches.length > 0 && (
              <div className={styles.results}>
                {matches.map(({ page, i }) => (
                  <button
                    key={i}
                    onClick={() => {
                      goTo(i);
                      setQuery("");
                    }}
                    type="button"
                  >
                    {page.k === "poster" ? `${page.poster.title} · p. ${page.label}` : ""}
                  </button>
                ))}
              </div>
            )}
          </Label>
          <Label className={`${styles.field} ${styles.jump}`}>
            Go to page
            <Input
              aria-invalid={jumpMissed}
              autoComplete="off"
              className={styles.inp}
              onChange={(event) => {
                setJump(event.target.value);
                setJumpMissed(false);
              }}
              onKeyDown={(event) => event.key === "Enter" && submitJump()}
              placeholder="12 or vi"
              value={jump}
            />
            {jumpMissed && <em className={styles.miss}>No page “{jump}”</em>}
          </Label>
        </div>
      </div>

      {frontError && (
        <p className={styles.warning} role="status">
          Front matter could not be loaded ({frontError}). The cover uses the conference details and the front pages are left out.
        </p>
      )}

      {tplError && (
        <p className={styles.warning} role="status">
          The formatting template could not be loaded ({tplError}). The default page layout is shown.
        </p>
      )}

      <div className={styles.stage} ref={stage}>
        <Button
          variant="stage"
          size="icon-lg"
          aria-label="Previous page"
          disabled={atFirst}
          onClick={() => turn(-1)}
          type="button"
          className={cn(
            styles.nav,
            "rounded-full border-[#3a5478] bg-[rgb(6_47_51/60%)] text-[#e6e6e2] hover:bg-[rgb(6_47_51/85%)] hover:text-white text-[26px]"
          )}>
          ‹
        </Button>
        <div className={styles.bookFrame}>
          <div
            className={`${styles.flipBookFrame} ${flipBookWidth === BOOK_W * 2 ? "" : styles.singleBook}`}
            style={{ width: flipBookWidth, height: BOOK_H, transform: `scale(${scale})` }}
          >
            {landscape && index > 0 && (
              <span className={`${styles.stack} ${styles.stackL}`} style={{ width: Math.max(2, (index / Math.max(1, last - 1)) * 16) }} aria-hidden="true" />
            )}
            {index < last - 1 && (
              <span
                className={`${styles.stack} ${styles.stackR}`}
                style={{ width: landscape ? Math.max(2, (1 - index / Math.max(1, last - 1)) * 16) : 5 }}
                aria-hidden="true"
              />
            )}
            <HTMLFlipBook
              key={`${flipBookWidth}-${last}`}
              ref={flipBook}
              className={styles.pageFlipBook}
              style={index === 0 ? { visibility: "hidden" } : {}}
              width={BOOK_W}
              height={BOOK_H}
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
              {pages.map((page, i) => (
                <FlipLeaf data-page-index={i} hard={page.k === "cover" || page.k === "back"} key={`${page.k}-${i}`}>
                  {renderPage(i)}
                </FlipLeaf>
              ))}
            </HTMLFlipBook>
            {index === 0 && (
              <div className={styles.standaloneCover}>
                <div className={styles.scaleBox}>{renderPage(0)}</div>
              </div>
            )}
          </div>
        </div>
        <Button
          variant="stage"
          size="icon-lg"
          aria-label="Next page"
          disabled={atLast}
          onClick={() => turn(1)}
          type="button"
          className={cn(
            styles.nav,
            "rounded-full border-[#3a5478] bg-[rgb(6_47_51/60%)] text-[#e6e6e2] hover:bg-[rgb(6_47_51/85%)] hover:text-white text-[26px]"
          )}>
          ›
        </Button>
      </div>

      <div className={styles.bar}>
        <div className={styles.grp}>
          <Button
            variant="outline"
            size="sm"
            disabled={atFirst}
            onClick={() => turn(-1)}
            type="button"
            className={cn(styles.btn, "text-[14px]")}>
            Previous
          </Button>
          <Button
            variant="outline"
            size="sm"
            disabled={atLast}
            onClick={() => turn(1)}
            type="button"
            className={cn(styles.btn, "text-[14px]")}>
            Next
          </Button>
        </div>
        <div className={styles.mid}>
          <span>{label}</span>
          <small>{labels.some((text) => text.startsWith("Poster")) ? "Poster image on the left, its details on the right" : ""}</small>
        </div>
        <div className={styles.grp}>
          <Button
            variant="outline"
            size="icon-xs"
            aria-label="Zoom out"
            onClick={() => setZoom(Math.max(0.3, +(scale - 0.1).toFixed(2)))}
            type="button"
            className={cn(styles.btn, "size-9 text-[14px]")}>
            −
          </Button>
          <output>{Math.round(scale * 100)}%</output>
          <Button
            variant="outline"
            size="icon-xs"
            aria-label="Zoom in"
            onClick={() => setZoom(Math.min(2, +(scale + 0.1).toFixed(2)))}
            type="button"
            className={cn(styles.btn, "size-9 text-[14px]")}>
            +
          </Button>
          <Button
            variant={(zoom === "fit" ? "brand" : "outline")}
            size="xs"
            onClick={() => setZoom("fit")}
            type="button"
            className={cn(
              `${styles.btn} ${zoom === "fit" ? styles.on : ""}`,
              "text-[14px]"
            )}>
            Fit
          </Button>
          <span className={styles.sep} aria-hidden="true" />
          <Button
            variant={(single ? "brand" : "outline")}
            size="xs"
            onClick={() => {
              setSingle(true);
            }}
            type="button"
            className={cn(`${styles.btn} ${single ? styles.on : ""}`, "text-[14px]")}>
            Single
          </Button>
          <Button
            variant={(single ? "outline" : "brand")}
            size="xs"
            onClick={() => {
              setSingle(false);
              setIndex((current) => (current <= 0 ? 0 : current % 2 === 1 ? current : current - 1));
            }}
            type="button"
            className={cn(`${styles.btn} ${single ? "" : styles.on}`, "text-[14px]")}>
            Spread
          </Button>
          <span className={styles.sep} aria-hidden="true" />
          <Button
            variant="outline"
            size="sm"
            onClick={toggleFullscreen}
            type="button"
            className={cn(styles.btn, "text-[14px]")}>
            {isFull ? "Exit fullscreen" : "Fullscreen"}
          </Button>
        </div>
      </div>

      <div className={styles.thumbs} aria-label="Page thumbnails">
        {pages.map((page, i) =>
          page.k === "blank" ? null : (
            <button
              aria-label={`Go to ${describe(i)}`}
              aria-current={visible.includes(i) ? "page" : undefined}
              className={`${styles.th} ${visible.includes(i) ? styles.act : ""}`}
              key={i}
              onClick={() => goTo(i)}
              ref={(node) => {
                // Centre the current thumbnail inside the strip only. scrollIntoView also scrolled the
                // whole page down to the strip on load, hiding the header and title.
                if (!node || !visible.includes(i) || isFull) return;
                const strip = node.parentElement;
                if (!strip) return;
                const offset = node.getBoundingClientRect().left - strip.getBoundingClientRect().left;
                strip.scrollLeft += offset - (strip.clientWidth - node.offsetWidth) / 2;
              }}
              type="button"
            >
              {page.k === "poster" && images[page.poster.id] ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img alt="" src={images[page.poster.id]} />
              ) : null}
              <span>{thumbLabel(page)}</span>
            </button>
          ),
        )}
      </div>

      <p className={styles.note}>
        Preview only. Cover and front pages come from this book’s{" "}
        <Link href={`${base}/front-matter`}>front matter</Link>, and the layout follows the saved{" "}
        <Link href={`${base}/formatting-template`}>formatting template</Link>. Each poster is a spread: the image on the left page and its CSV details on the right. Generate the PDF from the Generate Book page.
      </p>
    </section>
  );
}
