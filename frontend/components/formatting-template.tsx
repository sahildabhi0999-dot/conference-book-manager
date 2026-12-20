"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type {
  Conference,
  FormattingTemplateSettings,
  FrontMatterContent,
  FrontMatterMetadata,
  HeaderLogoPosition,
  Poster,
} from "../lib/admin-api";
import {
  errorMessage,
  getBookPreview,
  getFormattingCoverImage,
  getFormattingHeaderLogo,
  getFormattingTemplate,
  getFrontMatter,
  getPosterImage,
  listPosters,
  removeFormattingCoverImage,
  removeFormattingHeaderLogo,
  saveFormattingTemplate,
  SESSION_KEY,
  uploadFormattingCoverImage,
  uploadFormattingHeaderLogo,
} from "../lib/admin-api";
import { useUniversityIdentity } from "../lib/university-identity";
import { PosterInfoBody } from "./poster-info-page";
import styles from "./formatting-template.module.css";
import { ReadOnlyFence } from "./read-only-fence";
import { CoverPicture, COVER_ZOOM_MAX, COVER_ZOOM_MIN, DEFAULT_COVER_FRAME, coverFrame, sameFrame, useCoverAdjust, type CoverFrame } from "./cover-picture";

import { positions, defaults, pickAssets, logoField, pt, mm, defaultsFor } from "../lib/formatting-defaults";
import type { Props, LogoUrls, PageKind, BookData, BookPage, Notice } from "../lib/formatting-defaults";
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from "@/components/ui/accordion";
import { Button } from "@/components/ui/button";
import { FormActions, SaveButton } from "@/components/ui/confirm";
import { Slider } from "@/components/ui/slider";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { NativeSelect } from "@/components/ui/native-select";
import { Input } from "@/components/ui/input";
import { Loading, LoadingText } from "@/components/ui/loading";
import { Label } from "@/components/ui/label";
function Range({
  label,
  value,
  min,
  max,
  step = 1,
  unit,
  onChange,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  unit: string;
  onChange: (value: number) => void;
}) {
  const decimals = step < 1 ? (String(step).split(".")[1]?.length ?? 2) : 0;
  return (
    <div className={styles.rng}>
      <span>{label}</span>
      <Slider min={min} max={max} step={step} value={[value]} onValueChange={([next]) => onChange(next)} thumbLabel={label} />
      <b>
        {value.toFixed(decimals)}
        {unit}
      </b>
    </div>
  );
}

function Toggle({
  label,
  value,
  onChange,
}: {
  label: string;
  value: boolean;
  onChange: (value: boolean) => void;
}) {
  return (
    <div className={styles.switchrow}>
      <span>{label}</span>
      <button
        className={styles.sw}
        aria-label={label}
        aria-pressed={value}
        onClick={() => onChange(!value)}
        type="button"
      />
    </div>
  );
}

const pageLabels = (poster: boolean): Record<PageKind, string> => ({
  cover: "Cover",
  title: "Title page",
  contents: "Contents",
  paper: poster ? "Poster pages" : "Paper pages",
});

export function FormattingTemplate({ conference, conferenceId, bookType = "research-paper" }: Props) {
  const { canEdit } = useUniversityIdentity();
  const isPoster = bookType === "poster";
  const noun = isPoster ? "poster" : "paper";
  const PAGE_LABEL = pageLabels(isPoster);
  const [settings, setSettings] = useState<FormattingTemplateSettings>(() => defaultsFor(conference));
  const [saved, setSaved] = useState<FormattingTemplateSettings | null>(null);
  const [book, setBook] = useState<BookData | null>(null);
  const [posterUrl, setPosterUrl] = useState("");
  const posterCache = useRef<Record<string, string>>({});
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [busy, setBusy] = useState("");
  const [notice, setNotice] = useState<Notice>(null);
  const [coverUrl, setCoverUrl] = useState("");
  const [logoUrls, setLogoUrls] = useState<LogoUrls>({});
  const [pageIndex, setPageIndex] = useState(0);
  const fileRef = useRef<HTMLInputElement>(null);
  const logoInputs = useRef<Record<HeaderLogoPosition, HTMLInputElement | null>>({
    left: null,
    center: null,
    right: null,
  });
  const coverObjectUrl = useRef("");
  const logoObjectUrls = useRef<LogoUrls>({});

  const say = useCallback((text: string, tone: "ok" | "error" = "ok") => setNotice({ text, tone }), []);

  useEffect(() => {
    if (!notice || notice.tone === "error") return;
    const timer = window.setTimeout(() => setNotice(null), 5000);
    return () => window.clearTimeout(timer);
  }, [notice]);

  const setCoverObjectUrl = (blob: Blob) => {
    if (coverObjectUrl.current) URL.revokeObjectURL(coverObjectUrl.current);
    coverObjectUrl.current = URL.createObjectURL(blob);
    setCoverUrl(coverObjectUrl.current);
  };

  const setLogoObjectUrl = (position: HeaderLogoPosition, blob: Blob) => {
    const previous = logoObjectUrls.current[position];
    if (previous) URL.revokeObjectURL(previous);
    const next = URL.createObjectURL(blob);
    logoObjectUrls.current = { ...logoObjectUrls.current, [position]: next };
    setLogoUrls(logoObjectUrls.current);
  };

  useEffect(() => {
    let active = true;
    const token = window.sessionStorage.getItem(SESSION_KEY);
    if (!token) {
      say("Your university session is unavailable. Sign in again.", "error");
      setLoading(false);
      return;
    }

    const load = async () => {
      try {
        const loadBook = async (): Promise<BookData> => {
          if (isPoster) {
            const [posters, front] = await Promise.all([
              listPosters(conferenceId, token),
              getFrontMatter(conferenceId, token, "poster").catch(() => null),
            ]);
            const ordered = [...posters].sort((a, b) => a.position - b.position);
            return {
              front: front ? { fm: front.fm, meta: front.meta } : null,
              entries: ordered.map((poster, index) => ({
                id: poster.id,
                posterId: poster.id,
                title: poster.title,
                authors: poster.authors ? [poster.authors] : [],
                affiliations: poster.department ? [poster.department] : [],
                department: poster.department || undefined,
                body: poster.abstract || "",
                truncated: false,
                number: poster.page ?? index + 1,
              })),
            };
          }
          const preview = await getBookPreview(conferenceId, "research-paper", token);
          return {
            front: { fm: preview.front_matter.fm, meta: preview.front_matter.meta },
            entries: preview.papers.map((paper) => {
              const reviewed = paper.reviewed_metadata;
              const extracted = paper.extracted_metadata;
              return {
                id: paper.id,
                title: reviewed?.title || extracted?.title || paper.original_filename.replace(/\.[^.]+$/, ""),
                authors: reviewed?.authors.length ? reviewed.authors : (extracted?.authors ?? []),
                affiliations: reviewed?.affiliations.length ? reviewed.affiliations : (extracted?.affiliations ?? []),
                body:
                  extracted?.body_text ||
                  reviewed?.body_text ||
                  reviewed?.abstract ||
                  extracted?.abstract ||
                  "No paper text has been extracted or saved.",
                truncated: Boolean(reviewed?.body_truncated || extracted?.body_truncated),
                number: paper.book_position + 1,
              };
            }),
          };
        };
        const [template, bookData] = await Promise.all([getFormattingTemplate(conferenceId, token, bookType), loadBook()]);
        if (!active) return;
        setSettings(template.settings);
        setSaved(template.settings);
        setBook(bookData);

        if (template.settings.cover_image_id) {
          try {
            const image = await getFormattingCoverImage(conferenceId, token, bookType);
            if (active) setCoverObjectUrl(image);
          } catch {
            if (active) say("The saved cover image is unavailable.", "error");
          }
        }
        for (const position of positions) {
          if (!template.settings[logoField(position, "id")]) continue;
          try {
            const image = await getFormattingHeaderLogo(conferenceId, position, token, bookType);
            if (active) setLogoObjectUrl(position, image);
          } catch {
            if (active) say(`The saved ${position} header logo is unavailable.`, "error");
          }
        }
      } catch (error) {
        if (active) say(errorMessage(error), "error");
      } finally {
        if (active) setLoading(false);
      }
    };
    void load();

    return () => {
      active = false;
      if (coverObjectUrl.current) URL.revokeObjectURL(coverObjectUrl.current);
      Object.values(logoObjectUrls.current).forEach((url) => {
        if (url) URL.revokeObjectURL(url);
      });
      coverObjectUrl.current = "";
      logoObjectUrls.current = {};
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [conferenceId, bookType]);

  const set = <K extends keyof FormattingTemplateSettings>(key: K, value: FormattingTemplateSettings[K]) =>
    setSettings((current) => ({ ...current, [key]: value }));

  const dirty = useMemo(
    () => saved !== null && JSON.stringify(saved) !== JSON.stringify(settings),
    [saved, settings],
  );

  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  const sessionToken = () => {
    const token = window.sessionStorage.getItem(SESSION_KEY);
    if (!token) say("Your university session is unavailable. Sign in again.", "error");
    return token;
  };

  const save = async () => {
    if (!canEdit || saving) return;
    const token = sessionToken();
    if (!token) return;
    setSaving(true);
    setNotice(null);
    try {
      const response = await saveFormattingTemplate(conferenceId, settings, token, bookType);
      setSettings(response.settings);
      setSaved(response.settings);
      say("Template saved. Every page in this book now uses it.");
    } catch (error) {
      say(`Template was not saved. ${errorMessage(error)}`, "error");
    } finally {
      setSaving(false);
    }
  };

  const resetToDefault = () => {
    // Uploaded images are stored separately, so a reset keeps them attached.
    setSettings((current) => ({ ...defaultsFor(conference), ...pickAssets(current) }));
    say("Settings reset to the defaults. Select Save template to keep them.");
  };

  /** Merge only the uploaded-file fields so unsaved edits in the sliders and text boxes survive. */
  const adoptAssets = (response: FormattingTemplateSettings) => {
    setSettings((current) => ({ ...current, ...pickAssets(response) }));
    setSaved((current) => (current ? { ...current, ...pickAssets(response) } : response));
  };

  /** The server centres a newly uploaded picture and saves that, so the editor follows. */
  const adoptFrame = (next: CoverFrame) => {
    const fields = { cover_image_x: next.x, cover_image_y: next.y, cover_image_zoom: next.zoom };
    setSettings((current) => ({ ...current, ...fields }));
    setSaved((current) => (current ? { ...current, ...fields } : current));
  };

  const uploadCover = async (file: File) => {
    const token = sessionToken();
    if (!token) return;
    if (!["image/png", "image/jpeg", "image/webp"].includes(file.type) || file.size > 10 * 1024 * 1024) {
      say("Choose a PNG, JPG or WebP image up to 10 MB.", "error");
      return;
    }
    setBusy("cover");
    try {
      const response = await uploadFormattingCoverImage(conferenceId, file, token, bookType);
      adoptAssets(response.settings);
      adoptFrame(coverFrame(response.settings));
      setCoverObjectUrl(await getFormattingCoverImage(conferenceId, token, bookType));
      setPageIndex(0);
      say("Cover image saved.");
    } catch (error) {
      say(errorMessage(error), "error");
    } finally {
      setBusy("");
    }
  };

  const removeCover = async () => {
    const token = sessionToken();
    if (!token) return;
    setBusy("cover");
    try {
      await removeFormattingCoverImage(conferenceId, token, bookType);
      const cleared = {
        cover_image_id: null,
        cover_image_name: "",
        cover_image_content_type: "",
        cover_image_x: DEFAULT_COVER_FRAME.x,
        cover_image_y: DEFAULT_COVER_FRAME.y,
        cover_image_zoom: DEFAULT_COVER_FRAME.zoom,
      };
      setSettings((current) => ({ ...current, ...cleared }));
      setSaved((current) => (current ? { ...current, ...cleared } : current));
      if (coverObjectUrl.current) URL.revokeObjectURL(coverObjectUrl.current);
      coverObjectUrl.current = "";
      setCoverUrl("");
      say("Background image removed. The cover is back to its default.");
    } catch (error) {
      say(errorMessage(error), "error");
    } finally {
      setBusy("");
    }
  };

  const uploadLogo = async (position: HeaderLogoPosition, file: File) => {
    const token = sessionToken();
    if (!token) return;
    if (!["image/png", "image/jpeg"].includes(file.type) || file.size > 5 * 1024 * 1024) {
      say("Choose a PNG or JPEG logo image up to 5 MiB.", "error");
      return;
    }
    setBusy(position);
    try {
      const response = await uploadFormattingHeaderLogo(conferenceId, position, file, token, bookType);
      adoptAssets(response.settings);
      setLogoObjectUrl(position, await getFormattingHeaderLogo(conferenceId, position, token, bookType));
      say(`${position[0].toUpperCase()}${position.slice(1)} header logo saved.`);
    } catch (error) {
      say(errorMessage(error), "error");
    } finally {
      setBusy("");
    }
  };

  const removeLogo = async (position: HeaderLogoPosition) => {
    const token = sessionToken();
    if (!token) return;
    setBusy(position);
    try {
      await removeFormattingHeaderLogo(conferenceId, position, token, bookType);
      const cleared = {
        [logoField(position, "id")]: null,
        [logoField(position, "name")]: "",
        [logoField(position, "content_type")]: "",
      };
      setSettings((current) => ({ ...current, ...cleared }));
      setSaved((current) => (current ? { ...current, ...cleared } : current));
      const oldUrl = logoObjectUrls.current[position];
      if (oldUrl) URL.revokeObjectURL(oldUrl);
      const next = { ...logoObjectUrls.current };
      delete next[position];
      logoObjectUrls.current = next;
      setLogoUrls(next);
      say(`${position[0].toUpperCase()}${position.slice(1)} logo removed.`);
    } catch (error) {
      say(errorMessage(error), "error");
    } finally {
      setBusy("");
    }
  };

  // ---- Book pages: cover, title page, contents, then every paper or poster ----
  const papers = useMemo(() => book?.entries ?? [], [book?.entries]);
  const pages = useMemo<BookPage[]>(
    () => [
      { kind: "cover" },
      { kind: "title" },
      { kind: "contents" },
      ...papers.flatMap((entry): BookPage[] =>
        isPoster
          ? [
              { kind: "paper", entry, side: "image" },
              { kind: "paper", entry, side: "info" },
            ]
          : [{ kind: "paper", entry }],
      ),
    ],
    [papers],
  );
  const lastIndex = pages.length - 1;
  const safeIndex = Math.min(pageIndex, lastIndex);
  const page = pages[safeIndex];
  const go = useCallback(
    (delta: number) => setPageIndex((current) => Math.max(0, Math.min(lastIndex, current + delta))),
    [lastIndex],
  );
  const jump = (kind: PageKind) => {
    const target = pages.findIndex((item) => item.kind === kind);
    if (target >= 0) setPageIndex(target);
  };

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (target && (target.closest("input, select, textarea, [contenteditable='true'], [role='slider'], [role='tab'], [role='radio'], [role='menuitem']") || event.altKey || event.ctrlKey || event.metaKey)) return;
      if (event.key === "ArrowRight") go(1);
      if (event.key === "ArrowLeft") go(-1);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [go]);

  const entry = page.entry;
  const title = entry ? entry.title : `No ${noun}s in this book yet`;
  const authorsList = entry?.authors ?? [];
  const affiliationsList = entry?.affiliations ?? [];
  const authors = authorsList.join(", ") || "Author details have not been saved.";
  const bodyText = entry?.body || "";
  const sans = settings.paper_font_family === "sans";
  useEffect(() => {
    const id = page.kind === "paper" ? page.entry?.posterId : undefined;
    if (!id) {
      setPosterUrl("");
      return;
    }
    if (posterCache.current[id]) {
      setPosterUrl(posterCache.current[id]);
      return;
    }
    setPosterUrl("");
    const token = window.sessionStorage.getItem(SESSION_KEY);
    if (!token) return;
    let active = true;
    getPosterImage(conferenceId, id, token)
      .then((blob) => {
        const url = URL.createObjectURL(blob);
        posterCache.current[id] = url;
        if (active) setPosterUrl(url);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [page.kind, page.entry?.posterId, conferenceId]);

  useEffect(() => {
    const cache = posterCache.current;
    return () => Object.values(cache).forEach((url) => URL.revokeObjectURL(url));
  }, []);

  const showCoverImage = page.kind === "cover" && Boolean(coverUrl);
  const frame = coverFrame(settings);
  const setFrame = useCallback(
    (next: CoverFrame) =>
      setSettings((current) => ({ ...current, cover_image_x: next.x, cover_image_y: next.y, cover_image_zoom: next.zoom })),
    [],
  );
  const coverAdjust = useCoverAdjust({ src: coverUrl, enabled: showCoverImage && canEdit, frame, onChange: setFrame });
  // Poster pages are numbered by their place in the book (image = odd, information = even).
  const pageNumber = !entry ? 0 : isPoster ? safeIndex - 2 : entry.number;
  const numberSide =
    settings.footer_position === "outer" ? (pageNumber % 2 === 0 ? "left" : "right") : settings.footer_position;
  const anyLogo = positions.some(
    (position) => settings.header_logos && settings[`header_${position}_logo`] && logoUrls[position],
  );
  const pageName =
    page.kind === "paper"
      ? isPoster
        ? `Poster ${entry?.number ?? ""}, ${page.side === "info" ? "information" : "image"}`
        : `Paper ${pageNumber}`
      : page.kind === "cover"
        ? "Cover"
        : page.kind === "title"
          ? "Title page"
          : "Contents";

  const renderHeader = () => (
    <>
      <header className={styles.paperHeader} style={{ minHeight: anyLogo ? mm(settings.header_logo_size) : undefined }}>
        {positions.map((position) => {
          const enabled = settings[`header_${position}_logo`];
          const logo = logoUrls[position];
          const show = settings.header_logos && enabled && logo;
          return (
            <span className={styles.logoSlot} key={position}>
              {show ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={logo} alt={`${position} conference logo`} style={{ height: mm(settings.header_logo_size) }} />
              ) : position === "left" ? (
                settings.header_conf
              ) : position === "center" ? (
                settings.header_org
              ) : (
                settings.header_year
              )}
            </span>
          );
        })}
      </header>
      {settings.header_rule && <hr className={styles.rule} />}
    </>
  );

  return (
    <main className={styles.page}>
      <section className={styles.head}>
        <div>
          <p>Formatting template</p>
          <h1>Proceedings Standard</h1>
          <small>
            One template sets every page of this book. Changes apply to the cover, front matter and all {noun}s.
          </small>
        </div>
        <div className={styles.tools}>
          {canEdit && (
            <span className={`${styles.status} ${dirty ? styles.statusDirty : ""}`} role="status">
              {loading ? <LoadingText>Loading</LoadingText> : dirty ? "Unsaved changes" : "All changes saved"}
            </span>
          )}
          <Button asChild variant="outline">
            <Link
              className={styles.previewLink}
              href={`/university/conferences/${encodeURIComponent(conferenceId)}/books/${bookType}/preview`}
            >
              Preview in book
            </Link>
          </Button>
          {!canEdit && <span className={styles.status}>View only</span>}
        </div>
      </section>
      {notice && (
        <p className={`${styles.notice} ${notice.tone === "error" ? styles.noticeError : ""}`} role={notice.tone === "error" ? "alert" : "status"}>
          <span>{notice.text}</span>
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label="Dismiss message"
            onClick={() => setNotice(null)}
            type="button">
            ×
          </Button>
        </p>
      )}
      <div className={styles.grid}>
        <aside className={styles.left} aria-label="Template controls">
          {/* Panel headings stay clickable for viewers; the fields inside each panel are read-only for them. */}
            <Accordion defaultValue={["page"]} type="multiple">
            <AccordionItem value="page">
              <AccordionTrigger>Page</AccordionTrigger>
              <AccordionContent>
              <ReadOnlyFence disabled={!canEdit}>
              <div>
                <Label>
                  Page size
                  <NativeSelect disabled>
                    <option>A4, 210 × 297 mm</option>
                  </NativeSelect>
                </Label>
                <p>A4 is fixed for this edition.</p>
                <Range label="Top margin" value={settings.page_top} min={8} max={30} unit=" mm" onChange={(v) => set("page_top", v)} />
                <Range label="Bottom margin" value={settings.page_bottom} min={18} max={42} unit=" mm" onChange={(v) => set("page_bottom", v)} />
                <Range label="Side margins" value={settings.page_side} min={12} max={32} unit=" mm" onChange={(v) => set("page_side", v)} />
              </div>
              </ReadOnlyFence>
              </AccordionContent>
            </AccordionItem>
            <AccordionItem value="panel-2">
              <AccordionTrigger>{isPoster ? "Caption typography" : "Paper typography"}</AccordionTrigger>
              <AccordionContent>
              <ReadOnlyFence disabled={!canEdit}>
              <div>
                <Label>
                  Typeface
                  <NativeSelect
                    value={settings.paper_font_family}
                    onChange={(event) => set("paper_font_family", event.target.value as FormattingTemplateSettings["paper_font_family"])}
                  >
                    <option value="serif">Serif</option>
                    <option value="sans">Sans serif</option>
                  </NativeSelect>
                </Label>
                <Range label={isPoster ? "Caption title size" : "Paper title size"} value={settings.paper_title_size} min={12} max={30} step={0.5} unit=" pt" onChange={(v) => set("paper_title_size", v)} />
                <Range label={isPoster ? "Caption text size" : "Body text size"} value={settings.paper_body_size} min={8} max={14} step={0.5} unit=" pt" onChange={(v) => set("paper_body_size", v)} />
                <Range label={isPoster ? "Caption line spacing" : "Body line spacing"} value={settings.paper_line_spacing} min={1.1} max={2} step={0.05} unit="" onChange={(v) => set("paper_line_spacing", Math.round(v * 100) / 100)} />
              </div>
              </ReadOnlyFence>
              </AccordionContent>
            </AccordionItem>
            <AccordionItem value="panel-3">
              <AccordionTrigger>Header and logos</AccordionTrigger>
              <AccordionContent>
              <ReadOnlyFence disabled={!canEdit}>
              <div>
                <Toggle label="Show header" value={settings.header_on} onChange={(v) => set("header_on", v)} />
                {settings.header_on && (
                  <>
                    <Label>
                      Conference name
                      <Input maxLength={500} value={settings.header_conf} onChange={(event) => set("header_conf", event.target.value)} />
                    </Label>
                    <Label>
                      Organization
                      <Input maxLength={500} value={settings.header_org} onChange={(event) => set("header_org", event.target.value)} />
                    </Label>
                    <Label>
                      Conference year
                      <Input maxLength={20} value={settings.header_year} onChange={(event) => set("header_year", event.target.value)} />
                    </Label>
                    <Toggle label="Rule under the header" value={settings.header_rule} onChange={(v) => set("header_rule", v)} />
                    <Toggle label="Show logos in the header" value={settings.header_logos} onChange={(v) => set("header_logos", v)} />
                    {settings.header_logos && (
                      <>
                        {positions.map((position) => {
                          const hasLogo = Boolean(settings[logoField(position, "id")]);
                          const name = `${position[0].toUpperCase()}${position.slice(1)}`;
                          return (
                            <div className={styles.logoControls} key={position}>
                              <Toggle
                                label={`${name} logo`}
                                value={Boolean(settings[`header_${position}_logo`])}
                                onChange={(v) => set(`header_${position}_logo`, v)}
                              />
                              <input
                                ref={(element) => {
                                  logoInputs.current[position] = element;
                                }}
                                hidden
                                type="file"
                                accept="image/png,image/jpeg"
                                onChange={(event) => {
                                  const file = event.currentTarget.files?.[0];
                                  if (file) void uploadLogo(position, file);
                                  event.currentTarget.value = "";
                                }}
                              />
                              <div className={styles.coverActions}>
                                <Button
                                  variant="outline"
                                  size="sm"
                                  loading={busy === position}
                                  disabled={busy === position}
                                  type="button"
                                  onClick={() => logoInputs.current[position]?.click()}>
                                  {busy === position ? "Working…" : hasLogo ? `Replace ${position} logo` : `Upload ${position} logo`}
                                </Button>
                                {hasLogo && (
                                  <Button
                                    variant="link"
                                    size="sm"
                                    disabled={busy === position}
                                    type="button"
                                    onClick={() => void removeLogo(position)}>
                                    Use built-in
                                  </Button>
                                )}
                              </div>
                              {hasLogo && <small>{String(settings[logoField(position, "name")])}</small>}
                            </div>
                          );
                        })}
                        <Range label="Logo size" value={settings.header_logo_size} min={10} max={26} unit=" mm" onChange={(v) => set("header_logo_size", v)} />
                      </>
                    )}
                  </>
                )}
              </div>
              </ReadOnlyFence>
              </AccordionContent>
            </AccordionItem>
            <AccordionItem value="panel-4">
              <AccordionTrigger>Footer and numbering</AccordionTrigger>
              <AccordionContent>
              <ReadOnlyFence disabled={!canEdit}>
              <div>
                <Toggle label="Show footer" value={settings.footer_on} onChange={(v) => set("footer_on", v)} />
                {settings.footer_on && (
                  <>
                    <Label>
                      Footer text
                      <Input maxLength={500} value={settings.footer_text} onChange={(event) => set("footer_text", event.target.value)} />
                    </Label>
                    <Label>
                      Page number position
                      <NativeSelect
                        value={settings.footer_position}
                        onChange={(event) => set("footer_position", event.target.value as FormattingTemplateSettings["footer_position"])}
                      >
                        <option value="left">Left</option>
                        <option value="center">Center</option>
                        <option value="right">Right</option>
                        <option value="outer">Outer edge</option>
                      </NativeSelect>
                    </Label>
                    <Toggle label="Rule above the footer" value={settings.footer_rule} onChange={(v) => set("footer_rule", v)} />
                  </>
                )}
                <p>
                  Numbering is locked for this book: no number on the cover, Roman numerals through the contents,
                  Arabic numerals from {noun} 1.
                </p>
              </div>
              </ReadOnlyFence>
              </AccordionContent>
            </AccordionItem>
            <AccordionItem value="panel-5">
              <AccordionTrigger>Contents page</AccordionTrigger>
              <AccordionContent>
              <ReadOnlyFence disabled={!canEdit}>
              <div>
                <Toggle label="Dot leaders" value={settings.toc_leaders} onChange={(v) => set("toc_leaders", v)} />
                <Toggle label="Show paper numbers" value={settings.toc_numbers} onChange={(v) => set("toc_numbers", v)} />
                <Range label="Entry size" value={settings.toc_size} min={7} max={11} step={0.5} unit=" pt" onChange={(v) => set("toc_size", v)} />
              </div>
              </ReadOnlyFence>
              </AccordionContent>
            </AccordionItem>
            <AccordionItem value="panel-6">
              <AccordionTrigger>
                Cover design <em>Optional image</em>
              </AccordionTrigger>
              <AccordionContent>
              <ReadOnlyFence disabled={!canEdit}>
              <div>
                <Range label="Cover title size" value={settings.cover_title_size} min={18} max={42} unit=" pt" onChange={(v) => set("cover_title_size", v)} />
                <Range label="Cover text size" value={settings.cover_text_size} min={8} max={20} step={0.5} unit=" pt" onChange={(v) => set("cover_text_size", v)} />
                <Label>
                  Cover text alignment
                  <NativeSelect
                    value={settings.cover_text_align}
                    onChange={(event) => set("cover_text_align", event.target.value as FormattingTemplateSettings["cover_text_align"])}
                  >
                    <option value="left">Left</option>
                    <option value="center">Centered</option>
                  </NativeSelect>
                </Label>
                <p>Optional. Add a background image to the cover while keeping all conference information visible.</p>
                <input
                  ref={fileRef}
                  hidden
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  onChange={(event) => {
                    const file = event.currentTarget.files?.[0];
                    if (file) void uploadCover(file);
                    event.currentTarget.value = "";
                  }}
                />
                {settings.cover_image_id ? (
                  <>
                    <b>{settings.cover_image_name}</b>
                    <div className={styles.coverActions}>
                      <Button
                        variant="outline"
                        size="sm"
                        disabled={busy === "cover"}
                        type="button"
                        onClick={() => fileRef.current?.click()}>
                        Replace image
                      </Button>
                      <Button
                        variant="link-destructive"
                        size="sm"
                        disabled={busy === "cover"}
                        type="button"
                        onClick={() => void removeCover()}>
                        Remove image
                      </Button>
                    </div>
                  </>
                ) : (
                  <div className={styles.coverActions}>
                    <Button
                      variant="outline"
                      size="sm"
                      loading={busy === "cover"}
                      disabled={busy === "cover"}
                      type="button"
                      onClick={() => fileRef.current?.click()}>
                      {busy === "cover" ? "Working…" : "Upload image"}
                    </Button>
                  </div>
                )}
                <Range label="Overlay" value={settings.cover_overlay} min={0} max={85} step={5} unit="%" onChange={(v) => set("cover_overlay", v)} />
                {settings.cover_image_id && (
                  <>
                    <Range label="Picture zoom" value={frame.zoom} min={COVER_ZOOM_MIN} max={COVER_ZOOM_MAX} step={1} unit="%" onChange={(v) => setFrame({ ...frame, zoom: v })} />
                    <Range label="Picture left–right" value={frame.x} min={0} max={100} step={1} unit="%" onChange={(v) => setFrame({ ...frame, x: v })} />
                    <Range label="Picture up–down" value={frame.y} min={0} max={100} step={1} unit="%" onChange={(v) => setFrame({ ...frame, y: v })} />
                    <div className={styles.coverActions}>
                      <Button
                        variant="outline"
                        size="sm"
                        disabled={sameFrame(frame, DEFAULT_COVER_FRAME)}
                        type="button"
                        onClick={() => setFrame(DEFAULT_COVER_FRAME)}>
                        Reset picture
                      </Button>
                    </div>
                    <p>Or drag the picture on the cover preview to move it. Hold Ctrl (⌘ on Mac) and scroll, or pinch, to zoom.</p>
                  </>
                )}
                <p>PNG, JPG or WebP, up to 10 MB. Used on the cover only. Without an image the cover stays exactly as it is.</p>
              </div>
              </ReadOnlyFence>
              </AccordionContent>
            </AccordionItem>
            </Accordion>
        </aside>

        <Tabs asChild onValueChange={(value) => jump(value as PageKind)} plain value={page.kind}>
        <section className={styles.center}>
          <TabsList aria-label="Page type" className={styles.tabs} variant="plain">
            {(["cover", "title", "contents", "paper"] as const).map((value) => (
              <TabsTrigger
                className={page.kind === value ? styles.active : ""}
                disabled={value === "paper" && papers.length === 0}
                key={value}
                plain
                value={value}
              >
                {PAGE_LABEL[value]}
              </TabsTrigger>
            ))}
          </TabsList>
          <div className={styles.pager}>
            <Button
              variant="outline"
              size="sm"
              className="text-[#1d3336] hover:text-[#1d3336]"
              aria-label="Previous page"
              disabled={safeIndex === 0}
              onClick={() => go(-1)}
              type="button">
              ‹ Previous
            </Button>
            <div aria-live="polite">
              <strong>{pageName}</strong>
              <span>
                Page {safeIndex + 1} of {pages.length}
              </span>
            </div>
            <Button
              variant="outline"
              size="sm"
              className="text-[#1d3336] hover:text-[#1d3336]"
              aria-label="Next page"
              disabled={safeIndex === lastIndex}
              onClick={() => go(1)}
              type="button">
              Next ›
            </Button>
          </div>
          <TabsContent asChild value={page.kind}>
          <div aria-label="Page preview" className={styles.stage} tabIndex={0}>
            <div className={styles.pageWrap}>
              <div className={styles.rulerTop} aria-hidden="true">
                {[0, 50, 100, 150, 200].map((value) => (
                  <span key={value} style={{ left: `${(value / 210) * 100}%` }}>
                    {value}
                  </span>
                ))}
              </div>
              <div className={styles.rulerLeft} aria-hidden="true">
                {[0, 50, 100, 150, 200, 250].map((value) => (
                  <span key={value} style={{ top: `${(value / 297) * 100}%` }}>
                    {value}
                  </span>
                ))}
              </div>
              <div className={styles.sheetBox}>
                <article
                  {...coverAdjust.hostProps}
                  aria-label={showCoverImage && canEdit ? "Cover preview. Drag the picture to move it." : undefined}
                  className={`${styles.paper} ${sans ? styles.sans : ""} ${showCoverImage ? "cbm-cover-host" : ""}`}
                  style={{
                    padding: `${mm(settings.page_top)} ${mm(settings.page_side)} ${mm(settings.page_bottom)}`,
                    color: showCoverImage ? "#fff" : undefined,
                  }}
                >
                  {showCoverImage && <CoverPicture frame={frame} overlay={settings.cover_overlay} src={coverUrl} />}
                  {page.kind === "contents" ? (
                    <div className={styles.body}>
                      <h2 style={{ fontSize: pt(settings.paper_title_size) }}>
                        {book?.front?.fm.toc.heading || "Contents"}
                      </h2>
                      {papers.length ? (
                        papers.map((item) => (
                          <p className={styles.contentsEntry} key={item.id} style={{ fontSize: pt(settings.toc_size) }}>
                            <span className={styles.tocTitle}>{item.title}</span>
                            {settings.toc_leaders && settings.toc_numbers && <i className={styles.leader} aria-hidden="true" />}
                            {settings.toc_numbers && <span>{item.number}</span>}
                          </p>
                        ))
                      ) : (
                        <p>No saved {noun}s are assigned to this book.</p>
                      )}
                    </div>
                  ) : page.kind === "title" ? (
                    <div className={styles.body}>
                      <h2 style={{ fontSize: pt(settings.paper_title_size) }}>
                        {book?.front?.fm.title.title || conference.title}
                      </h2>
                      <p style={{ fontSize: pt(settings.paper_body_size) }}>
                        {book?.front?.fm.title.org || book?.front?.fm.cover.org || conference.organization}
                      </p>
                      <p style={{ fontSize: pt(settings.paper_body_size) }}>
                        {book?.front?.fm.title.year || conference.year}
                      </p>
                    </div>
                  ) : page.kind === "cover" ? (
                    <div className={styles.coverPreview} style={{ textAlign: settings.cover_text_align }}>
                      <small>
                        {book?.front?.fm.title.pre || "Proceedings of"} {conference.title}
                      </small>
                      <h2 style={{ fontSize: pt(settings.cover_title_size) }}>
                        {book?.front?.fm.cover.title || conference.title}
                      </h2>
                      <p style={{ fontSize: pt(settings.cover_text_size) }}>
                        {[
                          book?.front?.meta.venue,
                          book?.front?.meta.date,
                          book?.front?.meta.publisher,
                          book?.front?.fm.cover.year || String(conference.year),
                          book?.front?.fm.cover.org || conference.organization,
                          book?.front?.meta.isbn ? `ISBN ${book.front.meta.isbn}` : "",
                        ]
                          .filter(Boolean)
                          .join("\n")}
                      </p>
                    </div>
                  ) : (
                    <>
                      {settings.header_on && renderHeader()}
                      <div className={styles.body}>
                        {entry?.posterId ? (
                          page.side === "info" ? (
                            <div
                              className={styles.posterInfo}
                              style={{ fontSize: pt(settings.paper_body_size * 1.4), lineHeight: settings.paper_line_spacing }}
                            >
                              <PosterInfoBody
                                conference={conference}
                                meta={book?.front?.meta ?? null}
                                poster={
                                  {
                                    id: entry.id,
                                    title: entry.title,
                                    authors: entry.authors.join("; "),
                                    department: entry.department ?? "",
                                    abstract: entry.body,
                                    page: entry.number,
                                    position: entry.number,
                                    filename: "",
                                  } as unknown as Poster
                                }
                                position={entry.number}
                              />
                            </div>
                          ) : (
                            <div className={styles.posterBody}>
                              <div className={styles.posterImg} style={{ marginBottom: 0 }}>
                                {posterUrl ? (
                                  // eslint-disable-next-line @next/next/no-img-element
                                  <img alt={title} src={posterUrl} />
                                ) : (
                                  <small><Loading inline label="Loading poster image" /></small>
                                )}
                              </div>
                            </div>
                          )
                        ) : (
                          <>
                            <h2 style={{ fontSize: pt(settings.paper_title_size) }}>{title}</h2>
                            <p className={styles.authors} style={{ fontSize: pt(settings.paper_body_size) }}>
                              {authors}
                            </p>
                            {affiliationsList.length ? (
                              <p className={styles.affiliations} style={{ fontSize: pt(settings.paper_body_size) }}>
                                {affiliationsList.join("; ")}
                              </p>
                            ) : null}
                            <p className={styles.text} style={{ fontSize: pt(settings.paper_body_size), lineHeight: settings.paper_line_spacing }}>
                              {bodyText}
                            </p>
                            {entry?.truncated && (
                              <small className={styles.affiliations}>
                                Extracted text is truncated; the original paper remains unchanged.
                              </small>
                            )}

                          </>
                        )}
                      </div>
                      {settings.footer_on && (
                        <footer className={`${styles.paperFooter} ${settings.footer_rule ? styles.footerRule : ""}`}>
                          <span className={styles.footLeft}>{numberSide === "left" ? pageNumber : settings.footer_text}</span>
                          <span className={styles.footMid}>{numberSide === "center" ? pageNumber : ""}</span>
                          <span className={styles.footRight}>
                            {numberSide === "right" ? pageNumber : numberSide === "left" ? settings.footer_text : ""}
                          </span>
                        </footer>
                      )}
                    </>
                  )}
                </article>
                {coverAdjust.ghost}
              </div>
              {showCoverImage && canEdit && (
                <div className={styles.coverTools} role="group" aria-label="Cover picture">
                  <span>{coverAdjust.dragging ? "Moving picture…" : "Drag the picture to move it"}</span>
                  <div className={styles.coverZoom}>
                    <span id="coverZoomLabel">Zoom</span>
                    <Slider
                      aria-labelledby="coverZoomLabel"
                      max={COVER_ZOOM_MAX}
                      min={COVER_ZOOM_MIN}
                      onValueChange={([zoom]) => setFrame({ ...frame, zoom })}
                      step={1}
                      thumbLabel="Picture zoom"
                      value={[frame.zoom]}
                    />
                    <b>{Math.round(frame.zoom)}%</b>
                  </div>
                  <Button
                    disabled={sameFrame(frame, DEFAULT_COVER_FRAME)}
                    onClick={() => setFrame(DEFAULT_COVER_FRAME)}
                    size="sm"
                    type="button"
                    variant="outline">
                    Reset
                  </Button>
                </div>
              )}
            </div>
          </div>
          </TabsContent>
        </section>
        </Tabs>

        <aside className={styles.right}>
          <p>Selected page</p>
          <h3>{pageName}</h3>
          <small>
            {loading
              ? "Loading saved book content…"
              : page.kind === "paper"
                ? `The template shapes every ${noun} page. Use Previous and Next to check them all.`
                : "Use the controls at left to adjust this template."}
          </small>
          <dl>
            <div>
              <dt>Paper size</dt>
              <dd>A4</dd>
            </div>
            <div>
              <dt>Margins</dt>
              <dd>
                {settings.page_top} / {settings.page_bottom} / {settings.page_side} mm
              </dd>
            </div>
            <div>
              <dt>Typeface</dt>
              <dd>{sans ? "Sans serif" : "Serif"}</dd>
            </div>
            <div>
              <dt>{isPoster ? "Saved posters" : "Saved papers"}</dt>
              <dd>{papers.length}</dd>
            </div>
          </dl>
          <p className={styles.hint}>Tip: use the ← and → keys to move between pages.</p>
        </aside>
      </div>
      {canEdit && (
        <FormActions className="mt-0 rounded-none bg-white/95 px-10 py-3 max-md:px-5">
          <span className={`${styles.status} ${dirty ? styles.statusDirty : ""} mr-auto`}>
            {dirty ? "You have unsaved changes to this template." : "No unsaved changes."}
          </span>
          <Button disabled={loading || saving} onClick={resetToDefault} type="button" variant="outline">
            Reset to default
          </Button>
          <SaveButton
            className={styles.primary}
            confirmDescription="The template will be applied to the cover, front matter and every page of this book."
            disabled={saving || loading || !dirty}
            loading={saving}
            onSave={() => save()}
            variant="brand"
          >
            {saving ? "Saving…" : "Save template"}
          </SaveButton>
        </FormActions>
      )}
    </main>
  );
}
