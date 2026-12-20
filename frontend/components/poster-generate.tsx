"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  deleteDownload,
  downloadGeneratedFile,
  errorMessage,
  getFormattingCoverImage,
  getFormattingHeaderLogo,
  getFormattingTemplate,
  getFrontMatter,
  getFrontMatterAsset,
  getPosterImage,
  listDownloads,
  listPosters,
  SESSION_KEY,
} from "../lib/admin-api";
import type {
  Conference,
  GeneratedDownload,
  FormattingTemplateSettings,
  FrontMatterContent,
  FrontMatterMetadata,
  HeaderLogoPosition,
  GenerationJob,
  Poster,
} from "../lib/admin-api";
import { useGenerationJob } from "../lib/use-generation-job";
import { GenerationProgress } from "./generation-progress";
import { frontMatterChecks, numberingChecks } from "../lib/poster-book-checks";
import { buildPages } from "../lib/poster-book-pages";
import type { Page } from "../lib/poster-book-pages";
import { CommitteeSheet } from "./committee-sheet";
import { PosterInfoBody } from "./poster-info-page";
import { useUniversityIdentity } from "../lib/university-identity";
import { CoverPicture, coverFrame } from "./cover-picture";
import styles from "./poster-generate.module.css";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { useConfirm } from "@/components/ui/confirm";
import { Checkbox } from "@/components/ui/checkbox";
import { Loading } from "@/components/ui/loading";
import { Label } from "@/components/ui/label";

const LOGOS: HeaderLogoPosition[] = ["left", "center", "right"];
const CONCURRENCY = 4;

/** Used only when the saved template cannot be loaded, so the book can still be produced. */
const FALLBACK: FormattingTemplateSettings = {
  page_top: 18, page_bottom: 28, page_side: 20, paper_font_family: "serif", paper_title_size: 14, paper_body_size: 10, paper_line_spacing: 1.4,
  header_on: true, header_conf: "", header_org: "", header_year: "", header_rule: true, header_logos: true, header_left_logo: true, header_center_logo: true,
  header_right_logo: true, header_logo_size: 14, header_left_logo_asset_id: null, header_left_logo_asset_name: "", header_left_logo_asset_content_type: "",
  header_center_logo_asset_id: null, header_center_logo_asset_name: "", header_center_logo_asset_content_type: "", header_right_logo_asset_id: null,
  header_right_logo_asset_name: "", header_right_logo_asset_content_type: "", footer_on: true, footer_text: "", footer_position: "outer", footer_rule: true,
  toc_leaders: true, toc_numbers: true, toc_size: 10, cover_title_size: 28, cover_text_size: 12, cover_text_align: "center", cover_overlay: 45,
  cover_image_x: 50, cover_image_y: 50, cover_image_zoom: 100,
  cover_image_id: null, cover_image_name: "", cover_image_content_type: "",
};

type Assets = { posters: Record<string, string>; cover: string; logos: Partial<Record<HeaderLogoPosition, string>>; committee: string };

type SheetProps = {
  page: Page;
  tpl: FormattingTemplateSettings;
  fm: FrontMatterContent | null;
  meta: FrontMatterMetadata | null;
  conference: Conference;
  assets: Assets;
};

/** One printed A4 sheet. Every length is in real millimetres or points. */
function Sheet({ page, tpl, fm, meta, conference, assets }: SheetProps) {
  const sans = tpl.paper_font_family === "sans";
  const family = sans ? '"Hanken Grotesk Variable", "Hanken Grotesk", Arial, sans-serif' : '"Newsreader Variable", "Newsreader", Georgia, serif';
  const content = { padding: `${tpl.page_top}mm ${tpl.page_side}mm ${tpl.page_bottom}mm`, fontFamily: family };

  if (page.k === "blank") return <section className={styles.sheet} aria-hidden="true" />;

  if (page.k === "cover" || page.k === "back") {
    const image = page.k === "cover" && assets.cover;
    const title = fm?.cover.title || conference.title;
    const year = fm?.cover.year || String(conference.year);
    const org = fm?.cover.org || conference.organization || "";
    const lines = [meta?.publisher, meta?.venue, meta?.date, meta?.isbn ? `ISBN ${meta.isbn}` : ""].filter(Boolean) as string[];
    return (
      <section
        className={`${styles.sheet} ${styles.cover} ${image ? "cbm-cover-host" : ""}`}
        style={{ textAlign: tpl.cover_text_align, fontFamily: family }}
      >
        {image && <CoverPicture frame={coverFrame(tpl)} overlay={tpl.cover_overlay} src={image} />}
        <div>
          {page.k === "cover" ? (
            <>
              {fm?.title.pre && <small>{fm.title.pre}</small>}
              <h1 style={{ fontSize: `${tpl.cover_title_size}pt` }}>{title}</h1>
              <p style={{ fontSize: `${tpl.cover_text_size}pt` }}>{year}</p>
              {org && <p style={{ fontSize: `${tpl.cover_text_size}pt` }}>{org}</p>}
            </>
          ) : (
            <>
              <h1 style={{ fontSize: `${tpl.cover_title_size * 0.7}pt` }}>{title}</h1>
              {(lines.length ? lines : [year]).map((line) => (
                <p key={line} style={{ fontSize: `${tpl.cover_text_size}pt` }}>
                  {line}
                </p>
              ))}
            </>
          )}
        </div>
      </section>
    );
  }

  if (page.k === "title" && fm) {
    return (
      <section className={`${styles.sheet} ${styles.centered}`} style={content}>
        <div>
          {fm.title.pre && <small>{fm.title.pre}</small>}
          <h2 style={{ fontSize: "26pt" }}>{fm.title.title || conference.title}</h2>
          {fm.title.by && <p>{fm.title.by}</p>}
          {fm.title.org && <p className={styles.pre}>{fm.title.org}</p>}
          {fm.title.year && <small>{fm.title.year}</small>}
        </div>
        <span className={styles.folio}>{page.label}</span>
      </section>
    );
  }

  if (page.k === "committee" && fm) {
    return (
      <section className={styles.sheet} style={content}>
        <div className={styles.text}>
          {/* The photo follows the last committee list, as in the server PDF. */}
          <CommitteeSheet
            className={styles.committee}
            photoUrl={page.section === (fm.tpc.text.trim() ? "tpc" : "org") ? assets.committee : undefined}
            section={page.section}
            text={fm[page.section].text}
          />
        </div>
        <span className={styles.folio}>{page.label}</span>
      </section>
    );
  }

  if (page.k === "preface") {
    return (
      <section className={styles.sheet} style={content}>
        <div className={styles.text}>
          <h2 style={{ fontSize: "20pt" }}>Preface{page.parts > 1 ? ` (${page.part} of ${page.parts})` : ""}</h2>
          {page.text.split("\n\n").map((paragraph, index) => (
            <p className={styles.body} key={index}>
              {paragraph}
            </p>
          ))}
        </div>
        <span className={styles.folio}>{page.label}</span>
      </section>
    );
  }

  if (page.k === "contents") {
    return (
      <section className={styles.sheet} style={content}>
        <div className={styles.text}>
          <h2 style={{ fontSize: "22pt" }}>{fm?.toc.heading || "Contents"}</h2>
          <ol className={styles.toc}>
            {page.items.map((item) => (
              <li key={item.n} style={{ fontSize: `${tpl.toc_size}pt` }}>
                <span>{item.title}</span>
                {tpl.toc_leaders && tpl.toc_numbers && <i aria-hidden="true" />}
                {tpl.toc_numbers && <b>{item.label}</b>}
              </li>
            ))}
          </ol>
        </div>
        <span className={styles.folio}>{page.label}</span>
      </section>
    );
  }

  if (page.k !== "poster" && page.k !== "info") return null;
  const logoShown = (position: HeaderLogoPosition) => tpl.header_logos && tpl[`header_${position}_logo`] && assets.logos[position];
  const anyLogo = LOGOS.some((position) => logoShown(position));
  const text: Record<HeaderLogoPosition, string> = { left: tpl.header_conf, center: tpl.header_org, right: tpl.header_year };
  // Image pages are left-hand (odd), information pages right-hand (even).
  const side = tpl.footer_position === "outer" ? (page.k === "poster" ? "left" : "right") : tpl.footer_position;
  const url = assets.posters[page.poster.id];
  return (
    <section className={`${styles.sheet} ${styles.posterSheet}`} style={content}>
      {tpl.header_on && (
        <>
          <div
            className={`${styles.header} ${logoShown("center") || text.center ? "" : styles.headerNoCentre}`}
            style={{ minHeight: anyLogo ? `${tpl.header_logo_size}mm` : undefined }}
          >
            {LOGOS.filter((position) => position !== "center" || logoShown("center") || text.center).map((position) => (
              <span key={position}>
                {logoShown(position) ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img alt="" src={assets.logos[position]} style={{ height: `${tpl.header_logo_size}mm` }} />
                ) : (
                  text[position]
                )}
              </span>
            ))}
          </div>
          {tpl.header_rule && <hr className={styles.rule} />}
        </>
      )}
      {page.k === "poster" ? (
        <div className={styles.imgBox}>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          {url ? <img alt={page.poster.title} src={url} /> : null}
        </div>
      ) : (
        <div className={styles.infoBox} style={{ fontSize: `${tpl.paper_body_size * 1.4}pt`, lineHeight: tpl.paper_line_spacing }}>
          <PosterInfoBody conference={conference} meta={meta} poster={page.poster} position={page.pos} />
        </div>
      )}
      {tpl.footer_on && (
        // As in the server PDF: the page number on its side, the footer text on the other, never overlapping.
        <div className={`${styles.footer} ${styles[`footer_${side}`] ?? ""} ${tpl.footer_rule ? styles.footerRule : ""}`}>
          {side === "left" && (
            <>
              <span className={styles.folioMark}>{page.label}</span>
              <span className={styles.footerText} style={{ textAlign: "right" }}>{tpl.footer_text}</span>
            </>
          )}
          {side === "right" && (
            <>
              <span className={styles.footerText}>{tpl.footer_text}</span>
              <span className={styles.folioMark}>{page.label}</span>
            </>
          )}
          {side === "center" && (
            <>
              <span className={styles.footerText}>{tpl.footer_text}</span>
              <span className={styles.folioMark}>{page.label}</span>
              <span />
            </>
          )}
        </div>
      )}
    </section>
  );
}

function formatSize(bytes: number): string {
  return bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

export function PosterGenerate({ conference, conferenceId }: { conference: Conference; conferenceId: string }) {
  const [confirm, confirmDialog] = useConfirm();
  const { canEdit, canDelete } = useUniversityIdentity();
  const [downloads, setDownloads] = useState<GeneratedDownload[]>([]);
  const [serverBusy, setServerBusy] = useState<"" | "generate" | string>("");
  const [serverMessage, setServerMessage] = useState<{ text: string; tone: "ok" | "error"; notes?: string[] } | null>(null);
  const [posters, setPosters] = useState<Poster[]>([]);
  const [fm, setFm] = useState<FrontMatterContent | null>(null);
  const [committeePhotoId, setCommitteePhotoId] = useState("");
  const [meta, setMeta] = useState<FrontMatterMetadata | null>(null);
  const [tpl, setTpl] = useState<FormattingTemplateSettings | null>(null);
  const [notes, setNotes] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [reload, setReload] = useState(0);
  const [includeCovers, setIncludeCovers] = useState(true);
  const [includeFront, setIncludeFront] = useState(true);
  const [assets, setAssets] = useState<Assets | null>(null);
  const [progress, setProgress] = useState({ done: 0, total: 0 });
  const [preparing, setPreparing] = useState(false);
  const [failed, setFailed] = useState<string[]>([]);
  const run = useRef(0);
  const urls = useRef<string[]>([]);

  const base = `/university/conferences/${encodeURIComponent(conferenceId)}/books/poster`;
  const settings = tpl ?? FALLBACK;

  const release = useCallback(() => {
    urls.current.forEach((url) => URL.revokeObjectURL(url));
    urls.current = [];
  }, []);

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
    setAssets(null);
    Promise.all([
      listPosters(conferenceId, token),
      getFrontMatter(conferenceId, token, "poster").then((saved) => ({ saved }), (failure: unknown) => ({ failure: errorMessage(failure) })),
      getFormattingTemplate(conferenceId, token, "poster").then((saved) => ({ saved }), (failure: unknown) => ({ failure: errorMessage(failure) })),
    ])
      .then(([items, front, template]) => {
        if (!active) return;
        const messages: string[] = [];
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
          messages.push(`Front matter could not be loaded (${front.failure}). The book will contain the cover, posters and back cover only.`);
        }
        if ("saved" in template) setTpl(template.saved.settings);
        else {
          setTpl(null);
          messages.push(`The formatting template could not be loaded (${template.failure}). Default formatting will be used.`);
        }
        setNotes(messages);
      })
      .catch((failure: unknown) => active && setError(errorMessage(failure)))
      .finally(() => active && setLoading(false));
    return () => {
      active = false;
    };
  }, [conferenceId, reload]);

  useEffect(() => () => release(), [release]);

  const refreshDownloads = useCallback(async () => {
    const token = window.sessionStorage.getItem(SESSION_KEY);
    if (!token) return;
    try {
      setDownloads(await listDownloads(conferenceId, token));
    } catch (failure) {
      setServerMessage({ text: `The saved PDFs could not be listed. ${errorMessage(failure)}`, tone: "error" });
    }
  }, [conferenceId]);

  useEffect(() => {
    void refreshDownloads();
  }, [refreshDownloads]);

  const onGenerationFinished = useCallback(
    (finished: GenerationJob) => {
      if (finished.status === "succeeded" && finished.download) {
        setServerMessage({
          text: `PDF created: ${finished.download.page_count} pages, ${formatSize(finished.download.size_bytes)}.`,
          tone: "ok",
          notes: finished.warnings,
        });
      } else if (finished.status === "failed") {
        setServerMessage({ text: finished.error || "The PDF could not be generated. No file was saved.", tone: "error" });
      } else if (finished.status === "cancelled") {
        setServerMessage({ text: "Generation was cancelled. No file was saved.", tone: "ok" });
      }
      void refreshDownloads();
    },
    [refreshDownloads],
  );
  const generation = useGenerationJob(conferenceId, "poster", onGenerationFinished);

  const createOnServer = () => {
    if (serverBusy || generation.active) return;
    setServerMessage(null);
    void generation.start({ include_front_matter: includeFront, include_covers: includeCovers });
  };

  const saveFile = async (item: GeneratedDownload) => {
    const token = window.sessionStorage.getItem(SESSION_KEY);
    if (!token || serverBusy) return;
    setServerBusy(item.id);
    try {
      const blob = await downloadGeneratedFile(conferenceId, item.id, token);
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = item.filename;
      link.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 1500);
    } catch (failure) {
      setServerMessage({ text: errorMessage(failure), tone: "error" });
    } finally {
      setServerBusy("");
    }
  };

  const removeFile = async (item: GeneratedDownload) => {
    const token = window.sessionStorage.getItem(SESSION_KEY);
    if (!token || serverBusy) return;
    const ok = await confirm({ title: `Delete ${item.filename}?`, description: "The PDF is removed from the server. This cannot be undone.", confirmLabel: "Delete", tone: "destructive" });
    if (!ok) return;
    setServerBusy(item.id);
    try {
      await deleteDownload(conferenceId, item.id, token);
      await refreshDownloads();
    } catch (failure) {
      setServerMessage({ text: errorMessage(failure), tone: "error" });
    } finally {
      setServerBusy("");
    }
  };

  const pages = useMemo(() => {
    return buildPages(posters, includeFront ? fm : null).filter((page) => {
      if (!includeCovers && (page.k === "cover" || page.k === "back" || page.k === "blank")) return false;
      return true;
    });
  }, [posters, fm, includeFront, includeCovers]);

  const warnings = useMemo(
    () => [...numberingChecks(posters), ...frontMatterChecks(posters, fm, meta)].filter((check) => check.tone === "warn").length,
    [posters, fm, meta],
  );

  // Download every image once so the browser can lay the whole book out for printing.
  const prepare = async () => {
    const token = window.sessionStorage.getItem(SESSION_KEY);
    if (!token || posters.length === 0) return;
    const id = ++run.current;
    release();
    setAssets(null);
    setFailed([]);
    setPreparing(true);
    const jobs = posters.length + (settings.cover_image_id ? 1 : 0) + (committeePhotoId ? 1 : 0) + LOGOS.filter((position) => settings[`header_${position}_logo_asset_id`]).length;
    setProgress({ done: 0, total: jobs });
    const next: Assets = { posters: {}, cover: "", logos: {}, committee: "" };
    const missing: string[] = [];
    const keep = (blob: Blob) => {
      const url = URL.createObjectURL(blob);
      urls.current.push(url);
      return url;
    };
    const tick = () => run.current === id && setProgress((current) => ({ ...current, done: current.done + 1 }));
    const tasks: (() => Promise<void>)[] = [];
    if (settings.cover_image_id) {
      tasks.push(async () => {
        try {
          next.cover = keep(await getFormattingCoverImage(conferenceId, token, "poster"));
        } catch {
          missing.push("Cover background image");
        }
        tick();
      });
    }
    if (committeePhotoId) {
      tasks.push(async () => {
        try {
          next.committee = keep(await getFrontMatterAsset(conferenceId, committeePhotoId, token, "poster"));
        } catch {
          missing.push("Committee photo");
        }
        tick();
      });
    }
    LOGOS.forEach((position) => {
      if (!settings[`header_${position}_logo_asset_id`]) return;
      tasks.push(async () => {
        try {
          next.logos[position] = keep(await getFormattingHeaderLogo(conferenceId, position, token, "poster"));
        } catch {
          missing.push(`${position} header logo`);
        }
        tick();
      });
    });
    posters.forEach((poster) =>
      tasks.push(async () => {
        try {
          const url = keep(await getPosterImage(conferenceId, poster.id, token));
          await new Promise<void>((resolve, reject) => {
            const probe = new Image();
            probe.onload = () => resolve();
            probe.onerror = () => reject(new Error("not an image"));
            probe.src = url;
          });
          next.posters[poster.id] = url;
        } catch {
          missing.push(poster.title);
        }
        tick();
      }),
    );
    let cursor = 0;
    const worker = async () => {
      while (cursor < tasks.length && run.current === id) await tasks[cursor++]();
    };
    await Promise.all(Array.from({ length: Math.min(CONCURRENCY, tasks.length) }, worker));
    if (run.current !== id) return;
    setFailed(missing);
    setPreparing(false);
    if (!missing.length) setAssets(next);
  };

  const print = () => {
    document.body.classList.add("cbm-printing");
    const done = () => {
      document.body.classList.remove("cbm-printing");
      window.removeEventListener("afterprint", done);
    };
    window.addEventListener("afterprint", done);
    // The sheets are laid out off screen first, so committee pages can shrink to fit before printing.
    window.setTimeout(() => window.print(), 300);
  };

  if (loading) return <p className={styles.state} role="status"><Loading inline label="Loading the book" /></p>;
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
        <p>This Poster Book has no posters yet, so there is nothing to generate.</p>
        <Button asChild variant="outline"><Link href={base} className={styles.btn}>
            Import posters
          </Link></Button>
      </div>
    );
  }

  const percent = progress.total ? Math.round((progress.done / progress.total) * 100) : 0;

  return (
    <div className={styles.wrap}>
      <p className={styles.lede}>
        Produce a print-ready PDF of {conference.title}: the cover, front matter and every poster, laid out on A4 pages with your saved formatting. Use{" "}
        <b>Create PDF</b> to build and store it on the server (recommended), or the steps further down to print it from your browser.
      </p>

      {notes.map((note) => (
        <p className={styles.warning} key={note} role="status">
          {note}
        </p>
      ))}

      <section className={styles.stats} aria-label="Book summary">
        <div>
          <b>{pages.length}</b>
          <span>Pages</span>
        </div>
        <div>
          <b>{posters.length}</b>
          <span>Posters</span>
        </div>
        <div>
          <b>A4</b>
          <span>Page size</span>
        </div>
        <div>
          <b>{warnings}</b>
          <span>{warnings === 1 ? "Warning" : "Warnings"}</span>
        </div>
      </section>

      <section className={styles.server} aria-labelledby="server-pdf-title">
        <div className={styles.serverHead}>
          <div>
            <h2 id="server-pdf-title">Create the PDF on the server</h2>
            <p className={styles.hint}>
              Builds the finished book from your saved posters, front matter and formatting, stores it, and records it in History. Anyone in your university
              can download it later. The newest 10 files are kept.
            </p>
          </div>
          {canEdit ? (
            <Button
              variant="default"
              loading={generation.starting}
              disabled={Boolean(serverBusy) || generation.starting || generation.active}
              onClick={createOnServer}
              type="button"
              className={`${styles.btn} ${styles.primary}`}>
              {generation.starting ? "Starting…" : generation.active ? "Creating PDF…" : "Create PDF"}
            </Button>
          ) : (
            <span className={styles.hint}>Your role can view and download PDFs; owners and editors create them.</span>
          )}
        </div>
        {generation.job && generation.active && (
          <GenerationProgress canCancel={canEdit} job={generation.job} onCancel={() => void generation.cancel()} />
        )}
        {generation.error && (
          <div className={styles.errorBox} role="alert">
            <p style={{ margin: 0 }}>{generation.error}</p>
          </div>
        )}
        <div className={styles.serverOptions}>
          <Label className={styles.toggle}>
            <Checkbox
              checked={includeFront}
              disabled={!fm}
              onCheckedChange={(value) => setIncludeFront(value === true)} />
            Include front matter
          </Label>
          <Label className={styles.toggle}>
            <Checkbox
              checked={includeCovers}
              onCheckedChange={(value) => setIncludeCovers(value === true)} />
            Include front and back cover
          </Label>
        </div>
        {serverMessage && (
          <div className={serverMessage.tone === "error" ? styles.errorBox : styles.okBox} role={serverMessage.tone === "error" ? "alert" : "status"}>
            <p style={{ margin: 0 }}>{serverMessage.text}</p>
            {serverMessage.notes?.map((note) => (
              <p key={note} style={{ margin: "6px 0 0" }}>
                {note}
              </p>
            ))}
          </div>
        )}
        {downloads.length === 0 ? (
          <p className={styles.hint}>No PDF has been created yet.</p>
        ) : (
          <ul className={styles.files}>
            {downloads.map((item) => (
              <li key={item.id}>
                <div>
                  <b>{item.filename}</b>
                  <small>
                    {item.page_count} pages · {formatSize(item.size_bytes)} ·{" "}
                    {item.created_at ? new Date(item.created_at).toLocaleString() : "date unknown"}
                    {item.created_by ? ` · ${item.created_by}` : ""}
                  </small>
                </div>
                <div className={styles.fileActions}>
                  <Button
                    variant="subtle"
                    size="sm"
                    loading={serverBusy === item.id}
                    disabled={Boolean(serverBusy)}
                    onClick={() => void saveFile(item)}
                    type="button"
                    className={cn(styles.btn, "bg-transparent")}>
                    {serverBusy === item.id ? "Working…" : "Download"}
                  </Button>
                  {canDelete && (
                    <Button
                      variant="link"
                      size="sm"
                      disabled={Boolean(serverBusy)}
                      onClick={() => void removeFile(item)}
                      type="button"
                      className={styles.btn}>
                      Delete
                    </Button>
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      <h2 className={styles.altHead}>Or print it from your browser</h2>
      <ol className={styles.steps}>
        <li className={styles.step}>
          <h2>
            <span className={styles.num}>1</span> Check
          </h2>
          <p className={styles.hint}>
            {warnings
              ? `${warnings} numbering or front-matter ${warnings === 1 ? "warning needs" : "warnings need"} a look before you print.`
              : "No numbering or front-matter warnings."}{" "}
            <Link href={`${base}/preflight`}>Open Preflight</Link>
          </p>
          <Label className={styles.toggle}>
            <Checkbox
              checked={includeFront}
              disabled={!fm}
              onCheckedChange={(value) => setIncludeFront(value === true)} />
            Include front matter (title page, committee, preface, contents)
          </Label>
          <Label className={styles.toggle}>
            <Checkbox
              checked={includeCovers}
              onCheckedChange={(value) => setIncludeCovers(value === true)} />
            Include front and back cover
          </Label>
        </li>

        <li className={styles.step}>
          <h2>
            <span className={styles.num}>{assets ? "✓" : "2"}</span> Prepare pages
          </h2>
          <p className={styles.hint}>Downloads every poster image and logo so the whole book can be laid out. Large books take a moment.</p>
          <Button
            variant="outline"
            disabled={preparing}
            onClick={() => void prepare()}
            type="button"
            className={styles.btn}>
            {preparing ? `Preparing… ${percent}%` : assets ? "Prepare again" : "Prepare book"}
          </Button>
          {preparing && (
            <div className={styles.progress} role="progressbar" aria-valuemin={0} aria-valuemax={progress.total} aria-valuenow={progress.done}>
              <i style={{ width: `${percent}%` }} />
            </div>
          )}
          {failed.length > 0 && (
            <div className={styles.errorBox} role="alert">
              <b>{failed.length} file{failed.length === 1 ? "" : "s"} could not be loaded, so the book was not prepared:</b>
              <ul>
                {failed.slice(0, 8).map((name) => (
                  <li key={name}>{name}</li>
                ))}
              </ul>
              <p>Fix them under Posters (see Preflight), then prepare again.</p>
            </div>
          )}
        </li>

        <li className={styles.step}>
          <h2>
            <span className={styles.num}>3</span> Save as PDF
          </h2>
          <p className={styles.hint}>
            Opens your browser’s print dialog. Choose <b>Save as PDF</b> as the destination, <b>A4</b> paper, margins <b>None</b>, scale <b>100%</b>, and turn on{" "}
            <b>Background graphics</b>.
          </p>
          <Button
            variant="default"
            disabled={!assets || preparing}
            onClick={print}
            type="button"
            className={`${styles.btn} ${styles.primary}`}>
            Save as PDF
          </Button>
          {!assets && <span className={styles.hint}>Prepare the book first.</span>}
        </li>
      </ol>

      <p className={styles.hint}>
        Generating does not save a copy on the server, so it does not appear in History. Run it again whenever the posters, front matter or formatting change.
      </p>

      {assets &&
        createPortal(
          <div className={`cbm-print-root ${styles.printRoot}`} aria-hidden="true">
            {pages.map((page, index) => (
              <Sheet assets={assets} conference={conference} fm={includeFront ? fm : null} key={index} meta={meta} page={page} tpl={settings} />
            ))}
          </div>,
          document.body,
        )}
      {confirmDialog}
    </div>
  );
}
