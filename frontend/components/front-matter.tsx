"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import {
  apiRequest,
  errorMessage,
  getBookPreview,
  getFrontMatter,
  importFrontMatterSection,
  listPosters,
  listResearchPapers,
  removeCommitteeImage,
  saveFrontMatter,
  SESSION_KEY,
  uploadCommitteeImage,
} from "../lib/admin-api";
import type {
  Conference,
  FrontMatterContent,
  FrontMatterMetadata,
  FrontMatterResponse,
  FrontMatterAsset,
  ResearchPaper,
} from "../lib/admin-api";
import { useUniversityIdentity } from "../lib/university-identity";
import styles from "./front-matter.module.css";
import { ReadOnlyFence } from "./read-only-fence";

import { NAV_ITEMS, isbnOK, prefaceSplit, IMP_GROUPS, clone, withValue, buildImportItems, sectionFromParam } from "../lib/front-matter-helpers";
import { CommitteeSheet } from "./committee-sheet";
import type { FrontMatterSectionKey, ImportSection, ImportResult, ImportItem } from "../lib/front-matter-helpers";
import { Button } from "@/components/ui/button";
import { FormActions, SaveButton, useConfirm } from "@/components/ui/confirm";
import { LoadingText } from "@/components/ui/loading";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
type Props = {
  conference: Conference;
  conferenceId: string;
  bookType?: string;
};

const SAVE_QUESTION = "The front matter will be saved and used in the next book you create.";

export function FrontMatter({ conference, conferenceId, bookType = "research-paper" }: Props) {
  const [confirm, confirmDialog] = useConfirm();
  const { canEdit } = useUniversityIdentity();
  const searchParams = useSearchParams();
  const sectionParam = searchParams.get("section");

  const [activeKey, setActiveKey] = useState<FrontMatterSectionKey>(() => sectionFromParam(sectionParam));

  // Neutral placeholders only. The real values always come from the server before the editor is shown.
  const [meta, setMeta] = useState<FrontMatterMetadata>({
    name: conference.title,
    yearEd: "",
    isbn: "",
    publisher: "",
    venue: "",
    date: "",
    editors: "",
  });
  const [fm, setFm] = useState<FrontMatterContent>({
    cover: { title: conference.title, year: String(conference.year), org: conference.organization ?? "" },
    title: { pre: "", title: conference.title, year: String(conference.year), by: "", org: "" },
    org: { text: "" },
    tpc: { text: "" },
    preface: { text: "" },
    toc: { heading: "Contents", ovr: {} },
    imported_sections: {},
    committee_image_enabled: false,
  });
  const [assets, setAssets] = useState<FrontMatterAsset[]>([]);
  const [papers, setPapers] = useState<ResearchPaper[]>([]);
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
  const [loadError, setLoadError] = useState("");
  const [reloadKey, setReloadKey] = useState(0);
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const editRev = useRef(0);
  const [toastMessage, setToastMessage] = useState("");
  const [toastVisible, setToastVisible] = useState(false);
  const [toastError, setToastError] = useState(false);
  const toastTimeoutRef = useRef<number | null>(null);

  // Import from Word view state
  const [importMode, setImportMode] = useState(false);
  const [impSection, setImpSection] = useState<ImportSection>("cover");
  const [impPhase, setImpPhase] = useState<"upload" | "extract" | "error" | "review">("upload");
  const [impFile, setImpFile] = useState("");
  const [impErr, setImpErr] = useState<"invalid" | "extract" | "empty">("invalid");
  const [impErrMsg, setImpErrMsg] = useState("");
  const [impItems, setImpItems] = useState<ImportItem[]>([]);
  const [impBusy, setImpBusy] = useState(false);
  const impBefore = useRef<{ meta: FrontMatterMetadata; fm: FrontMatterContent } | null>(null);
  const impServerFm = useRef<FrontMatterContent | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const [committeeImgUrl, setCommitteeImgUrl] = useState("");

  const showToast = useCallback((msg: string, isError = false) => {
    setToastMessage(msg);
    setToastError(isError);
    setToastVisible(true);
    if (toastTimeoutRef.current !== null) window.clearTimeout(toastTimeoutRef.current);
    toastTimeoutRef.current = window.setTimeout(() => setToastVisible(false), isError ? 7000 : 2600);
  }, []);

  const sessionToken = useCallback(() => {
    const token = window.sessionStorage.getItem(SESSION_KEY);
    if (!token) showToast("Your university session is unavailable. Sign in again.", true);
    return token;
  }, [showToast]);

  const touch = () => {
    editRev.current += 1;
    setDirty(true);
  };

  // Load the saved front matter (required) and the book's papers (for the contents page).
  useEffect(() => {
    let active = true;
    const token = window.sessionStorage.getItem(SESSION_KEY);
    if (!token) {
      setLoadError("Your university session is unavailable. Sign in again.");
      setStatus("error");
      return;
    }
    setStatus("loading");
    setLoadError("");

    const loadPapers = async (): Promise<ResearchPaper[]> => {
      if (bookType === "poster") {
        // A poster book's contents lists its posters, not research papers.
        try {
          const posters = await listPosters(conferenceId, token);
          return posters.map(
            (poster) =>
              ({
                id: poster.id,
                book_position: poster.position,
                original_filename: poster.filename,
                reviewed_metadata: { title: poster.title },
                extracted_metadata: null,
              }) as unknown as ResearchPaper,
          );
        } catch {
          return [];
        }
      }
      try {
        const book = await getBookPreview(conferenceId, bookType, token);
        return book.papers;
      } catch {
        try {
          return await listResearchPapers(conferenceId, token);
        } catch {
          return [];
        }
      }
    };

    (async () => {
      try {
        const [saved, paperList] = await Promise.all([getFrontMatter(conferenceId, token, bookType), loadPapers()]);
        if (!active) return;
        setMeta(saved.meta);
        setFm(saved.fm);
        setAssets(saved.assets ?? []);
        setPapers([...paperList].sort((x, y) => x.book_position - y.book_position));
        setDirty(false);
        setStatus("ready");
      } catch (error) {
        if (!active) return;
        setLoadError(errorMessage(error));
        setStatus("error");
      }
    })();

    return () => {
      active = false;
    };
  }, [conferenceId, bookType, reloadKey]);

  // Keep the visible section in step with ?section= (links, back/forward).
  useEffect(() => {
    setActiveKey(sectionFromParam(sectionParam));
  }, [sectionParam]);

  const selectSection = (key: FrontMatterSectionKey) => {
    setActiveKey(key);
    const url = new URL(window.location.href);
    url.searchParams.set("section", key);
    window.history.replaceState(window.history.state, "", url.toString());
  };

  // ---- Saving ----
  const save = useCallback(async () => {
    if (!canEdit || saving || status !== "ready") return;
    if (!isbnOK(meta.isbn)) {
      setActiveKey("meta");
      showToast("Fix the ISBN or ISSN before saving.", true);
      return;
    }
    const token = sessionToken();
    if (!token) return;
    const rev = editRev.current;
    setSaving(true);
    try {
      const saved = await saveFrontMatter(conferenceId, { meta, fm }, token, bookType);
      setAssets(saved.assets ?? []);
      if (editRev.current === rev) setDirty(false);
      showToast("Front matter saved.");
    } catch (error) {
      showToast(`Not saved. ${errorMessage(error)}`, true);
    } finally {
      setSaving(false);
    }
  }, [bookType, canEdit, conferenceId, fm, meta, saving, sessionToken, showToast, status]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") {
        event.preventDefault();
        // The shortcut asks first, like the Save front matter button.
        void confirm({ description: SAVE_QUESTION }).then((ok) => {
          if (ok) void save();
        });
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [confirm, save]);

  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  useEffect(() => {
    return () => {
      if (toastTimeoutRef.current !== null) window.clearTimeout(toastTimeoutRef.current);
    };
  }, []);

  // ---- Field handlers (all edits are local until Save) ----
  const handleMetaChange = (field: keyof FrontMatterMetadata, value: string) => {
    setMeta((current) => ({ ...current, [field]: value }));
    touch();
  };

  const handleFmTextChange = (section: "org" | "tpc" | "preface", value: string) => {
    setFm((current) => ({ ...current, [section]: { text: value } }));
    touch();
  };

  const handleCoverChange = (field: "title" | "year" | "org", value: string) => {
    setFm((current) => ({ ...current, cover: { ...current.cover, [field]: value } }));
    touch();
  };

  const handleTitleChange = (field: "pre" | "title" | "year" | "by" | "org", value: string) => {
    setFm((current) => ({ ...current, title: { ...current.title, [field]: value } }));
    touch();
  };

  const handleTocHeadingChange = (heading: string) => {
    setFm((current) => ({ ...current, toc: { ...current.toc, heading } }));
    touch();
  };

  const getPaperTitle = useCallback(
    (n: number) => {
      const paper = papers[n - 1];
      if (!paper) return "";
      const t = paper.reviewed_metadata?.title ?? paper.extracted_metadata?.title;
      if (t && t.trim()) return t.trim();
      return paper.original_filename.replace(/\.[^.]+$/, "").replace(/[_-]+/g, " ").trim();
    },
    [papers],
  );

  const handleTocTitleChange = (n: number, value: string) => {
    const defaultTitle = getPaperTitle(n);
    setFm((current) => {
      const ovr = { ...current.toc.ovr };
      if (value.trim() && value !== defaultTitle) ovr[String(n)] = value;
      else delete ovr[String(n)];
      return { ...current, toc: { ...current.toc, ovr } };
    });
    touch();
  };

  const handleTocRestore = (n: number) => {
    setFm((current) => {
      const ovr = { ...current.toc.ovr };
      delete ovr[String(n)];
      return { ...current, toc: { ...current.toc, ovr } };
    });
    touch();
  };

  // "Update cover and title page" copies the book metadata into both pages (still needs Save).
  const handleMetaApply = () => {
    const yrMatch = meta.yearEd.match(/\d{4}/);
    const yr = yrMatch ? yrMatch[0] : fm.cover.year || String(conference.year);
    const editorsLine = meta.editors.trim() ? "Edited by " + meta.editors.trim() : fm.title.by;
    setFm((current) => ({
      ...current,
      cover: { ...current.cover, title: meta.name || conference.title, year: yr, org: meta.publisher || current.cover.org },
      title: {
        ...current.title,
        title: meta.name || conference.title,
        year: yr,
        by: editorsLine,
        org: meta.publisher ? `${meta.publisher}\n${meta.venue || ""}`.trim() : current.title.org,
      },
    }));
    touch();
    showToast("Cover and title page updated from the book metadata. Select Save to keep the changes.");
  };

  // ---- Committee image (uploaded straight to the server) ----
  const committeeImage = assets.find((asset) => asset.kind === "optional_image") ?? null;

  useEffect(() => {
    if (!committeeImage || status !== "ready") {
      setCommitteeImgUrl("");
      return;
    }
    const token = window.sessionStorage.getItem(SESSION_KEY);
    if (!token) return;
    let active = true;
    let objectUrl = "";
    apiRequest<Blob>(
      `/conferences/${encodeURIComponent(conferenceId)}/front-matter/assets/${encodeURIComponent(committeeImage.id)}?book_type=${encodeURIComponent(bookType)}`,
      {},
      token,
      "blob",
    )
      .then((blob) => {
        if (!active) return;
        objectUrl = URL.createObjectURL(blob);
        setCommitteeImgUrl(objectUrl);
      })
      .catch(() => {
        if (active) setCommitteeImgUrl("");
      });
    return () => {
      active = false;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [committeeImage?.id, conferenceId, bookType, status]); // eslint-disable-line react-hooks/exhaustive-deps

  const uploadCommittee = async (file: File) => {
    const token = sessionToken();
    if (!token) return;
    try {
      const asset = await uploadCommitteeImage(conferenceId, file, token, bookType);
      setAssets((old) => [...old.filter((value) => value.kind !== "optional_image"), asset]);
      setFm((current) => ({ ...current, committee_image_enabled: true }));
      showToast("Committee image uploaded.");
    } catch (error) {
      showToast(errorMessage(error), true);
    }
  };

  const removeCommittee = async () => {
    const token = sessionToken();
    if (!token) return;
    try {
      await removeCommitteeImage(conferenceId, token, bookType);
      setAssets((old) => old.filter((value) => value.kind !== "optional_image"));
      setFm((current) => ({ ...current, committee_image_enabled: false }));
      showToast("Committee image removed.");
    } catch (error) {
      showToast(errorMessage(error), true);
    }
  };

  const chooseNoCommitteeImage = async () => {
    if (committeeImage) {
      await removeCommittee();
      return;
    }
    setFm((current) => ({ ...current, committee_image_enabled: false }));
    touch();
  };

  // ---- Contents + preface helpers ----
  const paperCount = papers.length;

  const getEffectiveTocTitle = useCallback(
    (n: number) => {
      const ovr = fm.toc.ovr[String(n)];
      if (ovr !== undefined && ovr.trim()) return ovr;
      return getPaperTitle(n);
    },
    [fm.toc.ovr, getPaperTitle],
  );

  const prefaceWordCount = useMemo(() => {
    const trimmed = fm.preface.text.trim();
    return trimmed ? trimmed.split(/\s+/).length : 0;
  }, [fm.preface.text]);
  const prefaceRatio = fm.preface.text.length / 6600;
  const prefacePct = Math.round(prefaceRatio * 100);
  const prefaceIsOver = prefaceRatio > 1;
  const [prefPage1, prefPage2] = useMemo(() => prefaceSplit(fm.preface.text), [fm.preface.text]);

  // ---- Import from Word ----
  // The API stores an imported section immediately, so the page keeps a copy of what was in the book
  // before the import. "Apply" saves the chosen items on top of that copy; skipping or cancelling restores it.
  const openImport = (section?: ImportSection) => {
    const fallback: ImportSection =
      activeKey === "cover" || activeKey === "title" || activeKey === "committee" || activeKey === "preface"
        ? activeKey
        : "cover";
    setImpSection(section ?? fallback);
    setImpPhase("upload");
    setImpItems([]);
    setImpErrMsg("");
    setImportMode(true);
  };

  const restoreBeforeImport = async (token: string) => {
    const before = impBefore.current;
    if (!before) return;
    const saved = await saveFrontMatter(conferenceId, { meta: before.meta, fm: before.fm }, token, bookType);
    setAssets(saved.assets ?? []);
  };

  const leaveImport = async () => {
    if (impBusy) return;
    if (impPhase === "review") {
      const token = sessionToken();
      if (!token) return;
      setImpBusy(true);
      try {
        await restoreBeforeImport(token);
        showToast("Import cancelled. Nothing in your book changed.");
      } catch (error) {
        showToast(`Could not undo the import. ${errorMessage(error)}`, true);
        setImpBusy(false);
        return;
      }
      setImpBusy(false);
    }
    impBefore.current = null;
    setImportMode(false);
    setImpPhase("upload");
  };

  const startWordImport = async (file: File) => {
    setImpFile(file.name);
    setImpErrMsg("");
    if (!/\.docx$/i.test(file.name)) {
      setImpErr("invalid");
      setImpPhase("error");
      return;
    }
    const token = sessionToken();
    if (!token) return;
    impBefore.current = { meta: clone(meta), fm: clone(fm) };
    setImpPhase("extract");
    let imported = false;
    try {
      const result = (await importFrontMatterSection(conferenceId, impSection, file, token, bookType)) as ImportResult;
      imported = true;
      const server = await getFrontMatter(conferenceId, token, bookType);
      impServerFm.current = server.fm;
      const items = buildImportItems(impSection, result.content ?? {}, impBefore.current.fm, file.name);
      if (!items.length) {
        await restoreBeforeImport(token);
        setImpErr("empty");
        setImpPhase("error");
        return;
      }
      setImpItems(items);
      setImpPhase("review");
    } catch (error) {
      if (imported) {
        try {
          await restoreBeforeImport(token);
        } catch {
          /* the message below tells the person what happened */
        }
      }
      setImpErr("extract");
      setImpErrMsg(errorMessage(error));
      setImpPhase("error");
    }
  };

  const impNewCount = impItems.filter((i) => i.state === "new").length;
  const impConflictCount = impItems.filter((i) => i.state === "conflict").length;
  const impSameCount = impItems.filter((i) => i.state === "same").length;
  const impSelectedCount = impItems.filter((i) => i.apply).length;

  const handleApplyImport = async () => {
    const before = impBefore.current;
    if (!before || impBusy) return;
    const token = sessionToken();
    if (!token) return;
    const selected = impItems.filter((i) => i.apply);
    let nextFm = clone(before.fm);
    selected.forEach((item) => {
      nextFm = withValue(nextFm, item.g, item.k, item.imp);
    });
    if (selected.length && impServerFm.current) {
      nextFm = { ...nextFm, imported_sections: impServerFm.current.imported_sections ?? {} };
    }
    setImpBusy(true);
    try {
      const saved = await saveFrontMatter(conferenceId, { meta: before.meta, fm: nextFm }, token, bookType);
      setMeta(before.meta);
      setFm(nextFm);
      setAssets(saved.assets ?? []);
      setDirty(false);
      impBefore.current = null;
      setImportMode(false);
      setImpPhase("upload");
      selectSection(impSection);
      showToast(
        `Applied ${selected.length} ${selected.length === 1 ? "item" : "items"} from ${impFile}. Skipped items kept their current text.`,
      );
    } catch (error) {
      showToast(`Not applied. ${errorMessage(error)}`, true);
    } finally {
      setImpBusy(false);
    }
  };

  // URL paths
  const workspaceUrl = `/university/conferences/${encodeURIComponent(conferenceId)}/books/${bookType}/workspace`;
  const booksUrl = `/university/conferences/${encodeURIComponent(conferenceId)}/books`;

  const stageCaption: ReactNode = (() => {
    switch (activeKey) {
      case "meta":
        return <><b>Book metadata</b> feeds the cover, title page and footer. Use the button to push it to them. This is how the page prints.</>;
      case "cover":
        return <><b>Cover.</b> It carries no visible page number. This is how the page prints.</>;
      case "title":
        return <>Page i, <b>Title page.</b> This is how the page prints.</>;
      case "committee":
        return <>Pages ii and iii, <b>Committee.</b> This is how the page prints.</>;
      case "preface":
        return <>Pages iv and v, <b>Preface.</b> This is how the page prints.</>;
      case "contents":
        return <>Pages vi and vii, <b>Table of contents.</b> This is how the page prints.</>;
    }
  })();

  if (status !== "ready") {
    return (
      <div className={styles.page}>
        <nav aria-label="Breadcrumb" className={styles.topBreadcrumb}>
          <Link href="/university">Conferences</Link>
          <i>/</i>
          <Link href={workspaceUrl}>{conference.title}</Link>
          <i>/</i>
          <b>Front matter</b>
        </nav>
        {status === "loading" ? (
          <p className={styles.sub} role="status" style={{ padding: "40px 28px" }}>
            Loading saved front matter…
          </p>
        ) : (
          <div role="alert" style={{ padding: "40px 28px", display: "grid", gap: 16, justifyItems: "start" }}>
            <p className={styles.sub} style={{ margin: 0 }}>
              The saved front matter could not be loaded, so editing is turned off to protect it. {loadError}
            </p>
            <Button
              variant="outline"
              onClick={() => setReloadKey((value) => value + 1)}
              type="button"
              className={styles.btn}>
              Try again
            </Button>
          </div>
        )}
      </div>
    );
  }

  return (
    <div className={styles.page}>
      <nav aria-label="Breadcrumb" className={styles.topBreadcrumb}>
        <Link href="/university">Conferences</Link>
        <i>/</i>
        <Link href={workspaceUrl}>{conference.title}</Link>
        <i>/</i>
        {importMode ? (
          <>
            <Button
              variant="link-muted"
              size="sm"
              onClick={() => void leaveImport()}
              style={{ border: "none", background: "none", padding: 0, font: "inherit", cursor: "pointer", color: "var(--g7)" }}
              type="button">
              Front matter
            </Button>
            <i>/</i>
            <b>Import from Word</b>
          </>
        ) : (
          <b>Front matter</b>
        )}
        {!importMode && (
          <span className={styles.saveGroup}>
            {canEdit ? (
              <>
                <span aria-live="polite" className={`${styles.saveState} ${dirty ? styles.saveDirty : ""}`}>
                  {saving ? <LoadingText>Saving</LoadingText> : dirty ? "Unsaved changes" : "All changes saved"}
                </span>
              </>
            ) : (
              <span className={styles.saveState}>View only</span>
            )}
          </span>
        )}
      </nav>

      {/* Main Front Matter or Import from Word View */}
      {importMode ? (
        <main className={styles.imp} id="s-import">
          <header className={styles.imphead}>
            <Button
              variant="link-muted"
              size="sm"
              id="impBack"
              onClick={() => void leaveImport()}
              type="button"
              className={styles.back}>
              <svg aria-hidden="true" style={{ width: 14, height: 14, stroke: "currentColor", fill: "none", strokeWidth: 2 }} viewBox="0 0 16 16">
                <path d="M10 3L5 8l5 5" />
              </svg>
              Front matter
            </Button>
            <p className={styles.lbl}>Import from Word</p>
            <h1>
              {impPhase === "upload"
                ? "Import conference information"
                : impPhase === "extract"
                ? "Reading your document"
                : impPhase === "error"
                ? "Import did not finish"
                : "Review imported information"}
            </h1>
            <p className={styles.sub}>
              {impPhase === "upload"
                ? "Upload a Word file that already holds your conference details. We find the book information, title page, committee and preface, and you decide what to use."
                : impPhase === "extract"
                ? impFile
                : impPhase === "error"
                ? impFile
                : `${impItems.length} items found in ${impFile}. Choose what to apply. Edit any imported text before you accept it.`}
            </p>
          </header>

          <div className={styles.impbody}>
            {impPhase === "upload" && (
              <div className={styles.impdz}>
                <div className={styles.btns} role="radiogroup" aria-label="Section to import into" style={{ marginBottom: 16 }}>
                  {(Object.keys(IMP_GROUPS) as ImportSection[]).map((key) => (
                    <Button
                      variant={(impSection === key ? "brand" : "outline")}
                      size="sm"
                      aria-checked={impSection === key}
                      key={key}
                      onClick={() => setImpSection(key)}
                      role="radio"
                      type="button"
                      className={`${styles.btn} ${impSection === key ? "" : styles.quiet}`}>
                      {IMP_GROUPS[key]}
                    </Button>
                  ))}
                </div>
                <div
                  className={styles.dz}
                  id="impDz"
                  onDragOver={(e) => {
                    e.preventDefault();
                    e.currentTarget.classList.add(styles.over);
                  }}
                  onDragLeave={(e) => {
                    e.currentTarget.classList.remove(styles.over);
                  }}
                  onDrop={(e) => {
                    e.preventDefault();
                    e.currentTarget.classList.remove(styles.over);
                    const f = e.dataTransfer.files[0];
                    if (f) void startWordImport(f);
                  }}
                >
                  <h4>Drop a Word file here</h4>
                  <p>A Word .docx file</p>
                  <Button
                    variant="outline"
                    id="impBrowse"
                    onClick={() => fileInputRef.current?.click()}
                    type="button"
                    className={styles.btn}>
                    Browse files
                  </Button>
                  <input
                    accept=".docx"
                    hidden
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      e.target.value = "";
                      if (f) void startWordImport(f);
                    }}
                    ref={fileInputRef}
                    type="file"
                  />
                </div>
                <p className={styles.impnote}>
                  You review everything before it is applied. Items you skip keep their current text.
                </p>
              </div>
            )}

            {impPhase === "extract" && (
              <ol className={`${styles.checks} ${styles.impsteps}`} id="impSteps">
                <li className={styles.run}>
                  <span className={styles.mk}>
                    <svg viewBox="0 0 12 12">
                      <path d="M2 6.2l2.6 2.6L10 3.4" />
                    </svg>
                  </span>
                  <div>
                    <b>Reading {impFile || "the document"} and finding the {IMP_GROUPS[impSection].toLowerCase()} text</b>
                  </div>
                </li>
              </ol>
            )}

            {impPhase === "error" && (
              <div className={styles.imperr}>
                <p className={styles.lbl}>
                  {impErr === "invalid"
                    ? "Invalid file"
                    : impErr === "empty"
                    ? "Nothing found"
                    : "Extraction failed"}
                </p>
                <h3>
                  {impErr === "invalid"
                    ? "This is not a Word document"
                    : impErr === "empty"
                    ? "No conference details found"
                    : "We could not read this document"}
                </h3>
                <p>
                  {impErr === "invalid"
                    ? "ConferenceBookManager imports .docx files. Choose a Word file, or type the details yourself. Your book has not been changed."
                    : impErr === "empty"
                    ? "We opened the document but could not find a title page, committee or preface in it. Try a different version of the file, or enter the details yourself."
                    : impErrMsg || "It may be password protected or damaged. Your book has not been changed. Try again, choose another copy, or enter the details by hand."}
                </p>
                <div className={styles.btns}>
                  {impErr === "extract" && (
                    <Button
                      variant="outline"
                      id="impRetry"
                      onClick={() => { setImpPhase("upload"); }}
                      type="button"
                      className={styles.btn}>
                      Try again
                    </Button>
                  )}
                  <Button
                    variant="outline"
                    id="impAgain"
                    onClick={() => {
                      setImpPhase("upload");
                    }}
                    type="button"
                    className={styles.btn}>
                    Choose another file
                  </Button>
                  <Button
                    variant="link"
                    size="sm"
                    id="impManual"
                    onClick={() => {
                      setImportMode(false);
                      selectSection("meta");
                    }}
                    type="button"
                    className={`${styles.btn} ${styles.quiet}`}>
                    Enter details manually
                  </Button>
                </div>
              </div>
            )}

            {impPhase === "review" && (
              <div>
                <p className={styles.impsum}>
                  {impNewCount} new, {impConflictCount} that replace existing text, and {impSameCount} that already match your book. Skip any
                  you want to keep as they are.
                </p>
                {(Object.keys(IMP_GROUPS) as ImportSection[]).map((g) => {
                  const groupItems = impItems.filter((i) => i.g === g);
                  if (!groupItems.length) return null;
                  return (
                    <section className={styles.impg} data-g={g} key={g}>
                      <div className={styles.imph}>
                        <h3>{IMP_GROUPS[g]}</h3>
                        <span className={styles.cnt}>{groupItems.length} found</span>
                        <div className={styles.gb}>
                          <Button
                            variant="link"
                            size="sm"
                            data-gall={g}
                            onClick={() => {
                              setImpItems((prev) =>
                                prev.map((item) => (item.g === g && item.state === "new" ? { ...item, apply: true } : item)),
                              );
                            }}
                            type="button">
                            Select new items
                          </Button>
                          <Button
                            variant="link"
                            size="sm"
                            data-gnone={g}
                            onClick={() => {
                              setImpItems((prev) =>
                                prev.map((item) => (item.g === g ? { ...item, apply: false } : item)),
                              );
                            }}
                            type="button">
                            Skip all
                          </Button>
                        </div>
                      </div>
                      {groupItems.map((item) => {
                        const idx = impItems.indexOf(item);
                        const tag =
                          item.state === "new"
                            ? "New"
                            : item.state === "conflict"
                            ? "Replaces current"
                            : "Same as current";
                        return (
                          <div
                            className={`${styles.impr} ${item.state === "same" ? styles.same : ""} ${!item.apply ? styles.skip : ""}`}
                            data-i={idx}
                            key={`${item.g}-${item.k}`}
                          >
                            <div>
                              <b className={styles.l}>{item.label}</b>
                              <small>Found in: {item.src}</small>
                              <span className={styles.tagx}>{tag}</span>
                            </div>
                            <div className={styles.iv}>
                              <span className={styles.lbl}>Imported, editable</span>
                              {item.type === "line" ? (
                                <Input
                                  className={styles.inp}
                                  onChange={(e) => {
                                    const val = e.target.value;
                                    setImpItems((prev) =>
                                      prev.map((it, i) => (i === idx ? { ...it, imp: val } : it)),
                                    );
                                  }}
                                  value={item.imp}
                                />
                              ) : (
                                <Textarea
                                  className={styles.ta}
                                  onChange={(e) => {
                                    const val = e.target.value;
                                    setImpItems((prev) =>
                                      prev.map((it, i) => (i === idx ? { ...it, imp: val } : it)),
                                    );
                                  }}
                                  rows={item.type === "big" ? 8 : item.imp.split("\n").length > 3 ? 7 : 2}
                                  value={item.imp}
                                />
                              )}
                            </div>
                            <div className={styles.cu}>
                              <span className={styles.lbl}>Currently in the book</span>
                              {item.cur.trim() ? <p>{item.cur}</p> : <p className={styles.none}>Empty</p>}
                            </div>
                            <div className={styles.seg} data-i={idx}>
                              <Button
                                variant={(item.apply ? "brand" : "outline")}
                                size="xs"
                                disabled={item.state === "same"}
                                onClick={() => {
                                  setImpItems((prev) =>
                                    prev.map((it, i) => (i === idx ? { ...it, apply: true } : it)),
                                  );
                                }}
                                type="button"
                                className={item.apply ? styles.on : ""}>
                                Apply
                              </Button>
                              <Button
                                variant={(!item.apply ? "brand" : "outline")}
                                size="xs"
                                onClick={() => {
                                  setImpItems((prev) =>
                                    prev.map((it, i) => (i === idx ? { ...it, apply: false } : it)),
                                  );
                                }}
                                type="button"
                                className={!item.apply ? styles.on : ""}>
                                Skip
                              </Button>
                            </div>
                          </div>
                        );
                      })}
                    </section>
                  );
                })}

                <div className={styles.impfoot}>
                  <span id="impFootTxt">
                    <b>{impSelectedCount}</b> of {impItems.length} items selected. Anything you skip keeps its current text.
                  </span>
                  <div className={styles.btns}>
                    <Button
                      variant="outline"
                      id="impCancel"
                      disabled={impBusy}
                      onClick={() => void leaveImport()}
                      type="button"
                      className={styles.btn}>
                      Cancel
                    </Button>
                    <Button
                      variant="default"
                      loading={impBusy}
                      disabled={impSelectedCount === 0 || impBusy}
                      id="impApply"
                      onClick={() => void handleApplyImport()}
                      type="button"
                      className={`${styles.btn} ${styles.primary}`}>
                      {impBusy ? "Applying…" : `Apply selected (${impSelectedCount})`}
                    </Button>
                  </div>
                </div>
              </div>
            )}
          </div>
        </main>
      ) : (
        <main className={styles.fm} id="s-frontmatter">
          {/* Column 1: Front Matter List */}
          <aside className={styles.fmList} id="fmList">
            <h2>Front matter</h2>
            <p className={styles.sub}>Five pages in a fixed order. Roman numerals begin at the title page.</p>

            {NAV_ITEMS.map((item, idx) => {
              const prev = idx > 0 ? NAV_ITEMS[idx - 1] : null;
              const showGroup = item.g && (!prev || prev.g !== item.g);
              const isActive = activeKey === item.k;

              return (
                <div key={item.k}>
                  {showGroup && <p className={`${styles.lbl} ${styles.glab}`}>{item.g}</p>}
                  <button
                    aria-current={isActive ? "true" : undefined}
                    className={`${styles.fmi} ${isActive ? styles.on : ""}`}
                    data-k={item.k}
                    onClick={() => selectSection(item.k)}
                    type="button"
                  >
                    <span className={styles.pgno}>{item.pg || "—"}</span>
                    <div>
                      <b>{item.t}</b>
                      <small>{item.s}</small>
                    </div>
                  </button>
                </div>
              );
            })}
          </aside>

          {/* Column 2: Stage */}
          <section className={styles.fmStage}>
            <div className={styles.fmCanvas} id="fmCanvas">
              {activeKey === "meta" || activeKey === "cover" ? (
                <div className={styles.fmcover}>
                  <div className={`${styles.cover} ${styles.tDark}`}>
                    <div className={styles.ck}>Proceedings</div>
                    <div className={styles.ct}>{fm.cover.title || conference.title}</div>
                    <div className={styles.cb}>
                      <div className={styles.cy}>{fm.cover.year || conference.year}</div>
                      <div className={styles.co}>
                        {fm.cover.org || conference.organization || ""}
                      </div>
                    </div>
                  </div>
                </div>
              ) : activeKey === "title" ? (
                <div className={styles.spread}>
                  <div className={`${styles.pp} ${styles.blank}`} />
                  <div className={styles.pp}>
                    <div className={`${styles.in} ${styles.tp}`}>
                      <div className={styles.a}>{fm.title.pre}</div>
                      <h4>{fm.title.title}</h4>
                      <div className={styles.y}>{fm.title.year}</div>
                      <div className={styles.r} />
                      <p>
                        {fm.title.by}
                        <br />
                        {fm.title.org.split("\n").map((line, idx, arr) => (
                          <span key={idx}>
                            {line}
                            {idx < arr.length - 1 && <br />}
                          </span>
                        ))}
                      </p>
                    </div>
                    <div className={styles.pn}>i</div>
                  </div>
                </div>
              ) : activeKey === "committee" ? (
                // The same committee pages the PDF prints (shared with the book previews); the photo follows the last list.
                <div className={styles.spread}>
                  <div className={styles.pp}>
                    <div className={styles.in}>
                      <CommitteeSheet
                        className={styles.cmSheet}
                        photoUrl={!fm.tpc.text.trim() && fm.committee_image_enabled ? committeeImgUrl || undefined : undefined}
                        section="org"
                        text={fm.org.text}
                      />
                    </div>
                    <div className={styles.pn}>ii</div>
                  </div>
                  <div className={styles.pp}>
                    <div className={styles.in}>
                      <CommitteeSheet
                        className={styles.cmSheet}
                        photoUrl={fm.tpc.text.trim() && fm.committee_image_enabled ? committeeImgUrl || undefined : undefined}
                        section="tpc"
                        text={fm.tpc.text}
                      />
                    </div>
                    <div className={styles.pn}>iii</div>
                  </div>
                </div>
              ) : activeKey === "preface" ? (
                <div className={styles.spread}>
                  <div className={styles.pp}>
                    <div className={styles.in}>
                      <h5>Preface</h5>
                      <div className={styles.prose}>
                        {prefPage1.map((p, idx) => (
                          <p key={idx}>{p}</p>
                        ))}
                      </div>
                    </div>
                    <div className={styles.pn}>iv</div>
                  </div>
                  <div className={styles.pp}>
                    <div className={styles.in}>
                      <div className={styles.prose}>
                        {prefPage2.map((p, idx) => (
                          <p key={idx}>{p}</p>
                        ))}
                      </div>
                    </div>
                    <div className={styles.pn}>v</div>
                  </div>
                </div>
              ) : (
                <div className={styles.spread}>
                  <div className={styles.pp}>
                    <div className={styles.in}>
                      <h5>{fm.toc.heading || "Contents"}</h5>
                      <ul className={styles.toc}>
                        {Array.from({ length: Math.min(24, paperCount) }).map((_, i) => {
                          const n = i + 1;
                          return (
                            <li key={n}>
                              <span className={styles.n}>{String(n).padStart(2, "0")}</span>
                              <span className={styles.t}>{getEffectiveTocTitle(n)}</span>
                              <span className={styles.d} />
                              <span className={styles.p}>—</span>
                            </li>
                          );
                        })}
                      </ul>
                    </div>
                    <div className={styles.pn}>vi</div>
                  </div>
                  <div className={styles.pp}>
                    <div className={styles.in}>
                      <ul className={styles.toc}>
                        {Array.from({ length: Math.max(0, paperCount - 24) }).map((_, i) => {
                          const n = i + 25;
                          return (
                            <li key={n}>
                              <span className={styles.n}>{String(n).padStart(2, "0")}</span>
                              <span className={styles.t}>{getEffectiveTocTitle(n)}</span>
                              <span className={styles.d} />
                              <span className={styles.p}>—</span>
                            </li>
                          );
                        })}
                      </ul>
                    </div>
                    <div className={styles.pn}>vii</div>
                  </div>
                </div>
              )}
            </div>

            <div className={styles.fmCap} id="fmCap">
              {stageCaption}
            </div>
          </section>

          {/* Column 3: Edit Pane */}
          <aside className={styles.fmEdit} id="fmEdit">
            <ReadOnlyFence disabled={!canEdit}>
            {(["cover", "title", "committee", "preface"] as FrontMatterSectionKey[]).includes(activeKey) && (
              <Button
                variant="outline"
                size="sm"
                onClick={() => openImport()}
                style={{ marginBottom: 16 }}
                type="button"
                className={`${styles.btn} ${styles.sm}`}>
                Import this section from Word
              </Button>
            )}
            {activeKey === "meta" && (
              <div>
                <div className={styles.mhead}>
                  <div>
                    <p className={styles.lbl}>Editing</p>
                    <h3>Book metadata</h3>
                  </div>
                  <Button
                    variant="outline"
                    size="sm"
                    id="impBtn"
                    onClick={() => openImport()}
                    type="button"
                    className={`${styles.btn} ${styles.sm}`}>
                    Import from Word
                  </Button>
                </div>
                <p className={styles.inote}>
                  Details shared by the cover, title page and footer. Type them, or import them from an existing Word document and review before anything is applied.
                </p>

                <Label className={styles.field}>
                  <span className={styles.lbl}>Conference name</span>
                  <Textarea
                    className={styles.ta}
                    data-k="name"
                    onChange={(e) => handleMetaChange("name", e.target.value)}
                    rows={2}
                    value={meta.name}
                  />
                </Label>

                <Label className={styles.field}>
                  <span className={styles.lbl}>Year and edition</span>
                  <Input
                    className={styles.inp}
                    data-k="yearEd"
                    onChange={(e) => handleMetaChange("yearEd", e.target.value)}
                    value={meta.yearEd}
                  />
                </Label>

                <Label className={styles.field}>
                  <span className={styles.lbl}>ISBN or ISSN</span>
                  <Input
                    className={styles.inp}
                    data-k="isbn"
                    onChange={(e) => handleMetaChange("isbn", e.target.value)}
                    placeholder="978-0-00-000000-0"
                    value={meta.isbn}
                  />
                  {!isbnOK(meta.isbn) && (
                    <div className={styles.msg} id="isbnMsg">
                      This does not look like an ISBN or ISSN. Check the digits.
                    </div>
                  )}
                </Label>

                <Label className={styles.field}>
                  <span className={styles.lbl}>Publisher or department</span>
                  <Input
                    className={styles.inp}
                    data-k="publisher"
                    onChange={(e) => handleMetaChange("publisher", e.target.value)}
                    value={meta.publisher}
                  />
                </Label>

                <Label className={styles.field}>
                  <span className={styles.lbl}>Venue</span>
                  <Input
                    className={styles.inp}
                    data-k="venue"
                    onChange={(e) => handleMetaChange("venue", e.target.value)}
                    value={meta.venue}
                  />
                </Label>

                <Label className={styles.field}>
                  <span className={styles.lbl}>Date</span>
                  <Input
                    className={styles.inp}
                    data-k="date"
                    onChange={(e) => handleMetaChange("date", e.target.value)}
                    value={meta.date}
                  />
                </Label>

                <Label className={styles.field}>
                  <span className={styles.lbl}>Editors and organizers</span>
                  <Textarea
                    className={styles.ta}
                    data-k="editors"
                    onChange={(e) => handleMetaChange("editors", e.target.value)}
                    placeholder="Names as they should print"
                    rows={2}
                    value={meta.editors}
                  />
                </Label>

                <Button
                  variant="outline"
                  id="metaApply"
                  onClick={handleMetaApply}
                  type="button"
                  className={styles.btn}>
                  Update cover and title page
                </Button>
              </div>
            )}

            {activeKey === "cover" && (
              <div>
                <p className={styles.lbl}>Editing</p>
                <h3>Cover</h3>
                <p className={styles.inote}>
                  Conference title and year come from the source database. Change them here only to alter how they print.
                </p>

                <Label className={styles.field}>
                  <span className={styles.lbl}>Title</span>
                  <Textarea
                    className={styles.ta}
                    data-k="cover.title"
                    onChange={(e) => handleCoverChange("title", e.target.value)}
                    rows={3}
                    value={fm.cover.title}
                  />
                </Label>

                <Label className={styles.field}>
                  <span className={styles.lbl}>Edition year</span>
                  <Input
                    className={styles.inp}
                    data-k="cover.year"
                    onChange={(e) => handleCoverChange("year", e.target.value)}
                    value={fm.cover.year}
                  />
                </Label>

                <Label className={styles.field}>
                  <span className={styles.lbl}>Organization</span>
                  <Input
                    className={styles.inp}
                    data-k="cover.org"
                    onChange={(e) => handleCoverChange("org", e.target.value)}
                    value={fm.cover.org}
                  />
                </Label>
              </div>
            )}

            {activeKey === "title" && (
              <div>
                <p className={styles.lbl}>Editing</p>
                <h3>Title page</h3>
                <p className={styles.inote}>Right-hand page, numbered i.</p>

                <Label className={styles.field}>
                  <span className={styles.lbl}>Opening line</span>
                  <Input
                    className={styles.inp}
                    data-k="title.pre"
                    onChange={(e) => handleTitleChange("pre", e.target.value)}
                    value={fm.title.pre}
                  />
                </Label>

                <Label className={styles.field}>
                  <span className={styles.lbl}>Title</span>
                  <Textarea
                    className={styles.ta}
                    data-k="title.title"
                    onChange={(e) => handleTitleChange("title", e.target.value)}
                    rows={3}
                    value={fm.title.title}
                  />
                </Label>

                <Label className={styles.field}>
                  <span className={styles.lbl}>Year</span>
                  <Input
                    className={styles.inp}
                    data-k="title.year"
                    onChange={(e) => handleTitleChange("year", e.target.value)}
                    value={fm.title.year}
                  />
                </Label>

                <Label className={styles.field}>
                  <span className={styles.lbl}>Editors line</span>
                  <Input
                    className={styles.inp}
                    data-k="title.by"
                    onChange={(e) => handleTitleChange("by", e.target.value)}
                    value={fm.title.by}
                  />
                </Label>

                <Label className={styles.field}>
                  <span className={styles.lbl}>Organization</span>
                  <Textarea
                    className={styles.ta}
                    data-k="title.org"
                    onChange={(e) => handleTitleChange("org", e.target.value)}
                    rows={2}
                    value={fm.title.org}
                  />
                </Label>
              </div>
            )}

            {activeKey === "committee" && (
              <div>
                <p className={styles.lbl}>Editing</p>
                <h3>Committee</h3>
                <p className={styles.inote}>Pages ii and iii.</p>

                <Label className={styles.field}>
                  <span className={styles.lbl}>Organizing committee</span>
                  <Textarea
                    className={`${styles.ta} ${styles.mono}`}
                    data-k="org.text"
                    onChange={(e) => handleFmTextChange("org", e.target.value)}
                    rows={12}
                    value={fm.org.text}
                  />
                  <p className={styles.helpx}>Start a group with #. Write each person as Name | Role. Each committee gets its own page; a very long list continues on the next page.</p>
                </Label>

                <Label className={styles.field}>
                  <span className={styles.lbl}>Technical programme committee</span>
                  <Textarea
                    className={`${styles.ta} ${styles.mono}`}
                    data-k="tpc.text"
                    onChange={(e) => handleFmTextChange("tpc", e.target.value)}
                    rows={8}
                    value={fm.tpc.text}
                  />
                  <p className={styles.helpx}>One name per line. You can add an affiliation as Name | Affiliation, and groups with #.</p>
                </Label>

                <div className={styles.field}>
                  <span className={styles.lbl}>Do you want to add an image after the committee names?</span>
                  <div className={styles.btns}>
                    <Button
                      variant={(fm.committee_image_enabled ? "brand" : "outline")}
                      size="sm"
                      onClick={() => {
                        setFm((current) => ({ ...current, committee_image_enabled: true }));
                        touch();
                      }}
                      type="button"
                      className={`${styles.btn} ${fm.committee_image_enabled ? "" : styles.quiet}`}>
                      Yes
                    </Button>
                    <Button
                      variant={(!fm.committee_image_enabled ? "brand" : "outline")}
                      size="sm"
                      onClick={() => void chooseNoCommitteeImage()}
                      type="button"
                      className={`${styles.btn} ${!fm.committee_image_enabled ? "" : styles.quiet}`}>
                      No
                    </Button>
                  </div>
                  {fm.committee_image_enabled && (
                    <Label className={styles.field} style={{ marginTop: 12 }}>
                      <span className={styles.lbl}>Committee image</span>
                      <input
                        accept="image/png,image/jpeg,image/gif,image/webp"
                        onChange={(event) => {
                          const image = event.target.files?.[0];
                          event.target.value = "";
                          if (image) void uploadCommittee(image);
                        }}
                        type="file"
                      />
                      {committeeImage && (
                        <>
                          {committeeImgUrl && (
                            // eslint-disable-next-line @next/next/no-img-element
                            <img alt="Committee" src={committeeImgUrl} style={{ maxWidth: "100%", maxHeight: 140, objectFit: "contain", marginTop: 10 }} />
                          )}
                          <small>{committeeImage.original_filename}</small>
                          <Button
                            variant="link"
                            size="sm"
                            onClick={() => void removeCommittee()}
                            style={{ marginTop: 8 }}
                            type="button"
                            className={`${styles.btn} ${styles.quiet}`}>
                            Remove image
                          </Button>
                        </>
                      )}
                    </Label>
                  )}
                </div>
              </div>
            )}
            {activeKey === "preface" && (
              <div>
                <p className={styles.lbl}>Editing</p>
                <h3>Preface</h3>
                <p className={styles.inote}>Pages iv and v. Separate paragraphs with a blank line.</p>

                <Label className={styles.field}>
                  <span className={styles.lbl}>Text</span>
                  <Textarea
                    className={`${styles.ta} ${styles.big}`}
                    data-k="preface.text"
                    onChange={(e) => handleFmTextChange("preface", e.target.value)}
                    value={fm.preface.text}
                  />
                </Label>

                <div className={`${styles.pfmeter} ${prefaceIsOver ? styles.over : ""}`} id="pfMeter">
                  <div className={styles.t}>
                    <b style={{ fontWeight: 600 }}>{prefaceWordCount} words.</b>{" "}
                    {prefaceIsOver
                      ? `The text runs about ${prefacePct - 100}% past the two pages available. Shorten it.`
                      : `Fills ${prefacePct}% of the two preface pages.`}
                  </div>
                  <div className={styles.m}>
                    <i style={{ width: `${Math.min(100, prefacePct)}%` }} />
                  </div>
                </div>
              </div>
            )}

            {activeKey === "contents" && (
              <div>
                <p className={styles.lbl}>Editing</p>
                <h3>Table of contents</h3>
                <p className={styles.inote}>
                  Order is automatic. Final page numbers are filled only by the final book renderer; this editing preview never estimates them. You can edit the heading and shorten how a title appears in the contents. The paper itself is never changed.
                </p>

                <Label className={styles.field}>
                  <span className={styles.lbl}>Heading</span>
                  <Input
                    className={styles.inp}
                    data-k="toc.heading"
                    onChange={(e) => handleTocHeadingChange(e.target.value)}
                    value={fm.toc.heading}
                  />
                </Label>

                <span className={styles.lbl}>Entry titles in the contents</span>
                <div className={styles.toclist} id="tocList">
                  {Array.from({ length: paperCount }).map((_, i) => {
                    const n = i + 1;
                    const defaultTitle = getPaperTitle(n);
                    const ovrVal = fm.toc.ovr[String(n)];
                    const isEdited = ovrVal !== undefined && ovrVal.trim() !== "" && ovrVal !== defaultTitle;
                    const curVal = isEdited ? ovrVal : defaultTitle;

                    return (
                      <div
                        className={`${styles.tocin} ${isEdited ? styles.ed : ""}`}
                        data-n={n}
                        key={n}
                      >
                        <span>{String(n).padStart(2, "0")}</span>
                        <Input
                          aria-label={`Contents title for paper ${n}`}
                          onChange={(e) => handleTocTitleChange(n, e.target.value)}
                          value={curVal}
                        />
                        <Button
                          variant="link"
                          size="sm"
                          onClick={() => handleTocRestore(n)}
                          type="button">
                          Restore
                        </Button>
                      </div>
                    );
                  })}
                </div>
                <p className={styles.helpx} style={{ marginTop: 12 }}>
                  Numbers on the left are the paper order. Change the order under Research papers.
                </p>
              </div>
            )}
            </ReadOnlyFence>
          </aside>
        </main>
      )}

      {!importMode && canEdit && (
        <FormActions className="mt-0 rounded-none bg-white/95 px-10 py-3 max-md:px-5">
          <span className={`${styles.saveState} ${dirty ? styles.saveDirty : ""} mr-auto`}>
            {dirty ? "You have unsaved changes to the front matter." : "No unsaved changes."}
          </span>
          <SaveButton
            className={`${styles.btn} ${styles.primary}`}
            confirmDescription={SAVE_QUESTION}
            disabled={saving || !dirty}
            loading={saving}
            onSave={() => save()}
          >
            {saving ? "Saving…" : "Save front matter"}
          </SaveButton>
        </FormActions>
      )}

      {/* Floating Toast Notification */}
      <div
        className={`${styles.toast} ${toastVisible ? styles.on : ""}`}
        id="toast"
        role={toastError ? "alert" : "status"}
        style={toastError ? { background: "#8a1c1c" } : undefined}
      >
        {toastMessage}
      </div>
      {confirmDialog}
    </div>
  );
}
