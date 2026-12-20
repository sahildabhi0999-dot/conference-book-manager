"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { errorMessage, getFrontMatter, getPosterImage, listPosters, SESSION_KEY } from "../lib/admin-api";
import type { Conference, FrontMatterContent, FrontMatterMetadata, Poster } from "../lib/admin-api";
import { frontMatterChecks, numberingChecks, plural, rangeText } from "../lib/poster-book-checks";
import type { Check } from "../lib/poster-book-checks";
import styles from "./poster-preflight.module.css";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Loading } from "@/components/ui/loading";
import { Label } from "@/components/ui/label";

type Severity = "blocker" | "warning" | "note" | "pass";
type Item = { severity: Severity; title: string; detail: string; affected?: string[]; fix?: { label: string; href: string } };
type Section = { id: string; title: string; summary: string; items: Item[] };
type ImageInfo = { width: number; height: number; bytes: number } | { error: string };

const CONCURRENCY = 4;
const LOW_RES_LONG_EDGE = 1754; // under 150 dpi when the poster fills an A4 page height
const SEVERITY_LABEL: Record<Severity, string> = { blocker: "Blocker", warning: "Warning", note: "Note", pass: "Passed" };

function fromCheck(check: Check, fix: Item["fix"]): Item {
  return {
    severity: check.tone === "ok" ? "pass" : check.tone === "warn" ? "warning" : "note",
    title: check.title,
    detail: check.detail,
    fix: check.tone === "ok" ? undefined : fix,
  };
}

function measure(blob: Blob): Promise<ImageInfo> {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(blob);
    const image = new Image();
    image.onload = () => {
      resolve({ width: image.naturalWidth, height: image.naturalHeight, bytes: blob.size });
      URL.revokeObjectURL(url);
    };
    image.onerror = () => {
      resolve({ error: "The file could not be decoded as an image." });
      URL.revokeObjectURL(url);
    };
    image.src = url;
  });
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

export function PosterPreflight({ conference, conferenceId }: { conference: Conference; conferenceId: string }) {
  const [posters, setPosters] = useState<Poster[]>([]);
  const [fm, setFm] = useState<FrontMatterContent | null>(null);
  const [meta, setMeta] = useState<FrontMatterMetadata | null>(null);
  const [frontError, setFrontError] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [reload, setReload] = useState(0);
  const [images, setImages] = useState<Record<string, ImageInfo>>({});
  const [scanning, setScanning] = useState(false);
  const [scanned, setScanned] = useState(0);
  const [hidePassed, setHidePassed] = useState(false);
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const run = useRef(0);

  const base = `/university/conferences/${encodeURIComponent(conferenceId)}/books/poster`;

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
    Promise.all([
      listPosters(conferenceId, token),
      getFrontMatter(conferenceId, token, "poster").then(
        (saved) => ({ saved }),
        (failure: unknown) => ({ failure: errorMessage(failure) }),
      ),
    ])
      .then(([items, front]) => {
        if (!active) return;
        setPosters([...items].sort((a, b) => a.position - b.position));
        if ("saved" in front) {
          setFm(front.saved.fm);
          setMeta(front.saved.meta);
          setFrontError("");
        } else {
          setFm(null);
          setMeta(null);
          setFrontError(front.failure);
        }
      })
      .catch((failure: unknown) => active && setError(errorMessage(failure)))
      .finally(() => active && setLoading(false));
    return () => {
      active = false;
    };
  }, [conferenceId, reload]);

  // Open every poster image once and record its real pixel size.
  const scan = useCallback(
    async (list: Poster[]) => {
      const token = window.sessionStorage.getItem(SESSION_KEY);
      const id = ++run.current;
      setImages({});
      setScanned(0);
      if (!token || list.length === 0) {
        setScanning(false);
        return;
      }
      setScanning(true);
      let next = 0;
      const worker = async () => {
        while (next < list.length && run.current === id) {
          const poster = list[next++];
          let info: ImageInfo;
          try {
            info = await measure(await getPosterImage(conferenceId, poster.id, token));
          } catch (failure) {
            info = { error: errorMessage(failure) };
          }
          if (run.current !== id) return;
          setImages((current) => ({ ...current, [poster.id]: info }));
          setScanned((count) => count + 1);
        }
      };
      await Promise.all(Array.from({ length: Math.min(CONCURRENCY, list.length) }, worker));
      if (run.current === id) setScanning(false);
    },
    [conferenceId],
  );

  useEffect(() => {
    if (!loading && !error) void scan(posters);
    return () => {
      run.current += 1;
    };
  }, [loading, error, posters, scan]);

  const sections = useMemo<Section[]>(() => {
    const out: Section[] = [];
    const frontFix = { label: "Open Front matter", href: `${base}/front-matter` };
    const postersFix = { label: "Open posters", href: base };
    const structureFix = { label: "Open Structure", href: `${base}/structure` };

    // ---- Posters ----
    const poster: Item[] = [];
    if (posters.length === 0) {
      poster.push({ severity: "blocker", title: "No posters imported", detail: "The book has nothing to print.", fix: postersFix });
    } else {
      poster.push({ severity: "pass", title: `${plural(posters.length, "poster")} imported`, detail: "Every poster has a title, authors and an image file." });
      const noAbstract = posters.filter((item) => !item.abstract?.trim());
      if (noAbstract.length) {
        poster.push({ severity: "note", title: `${plural(noAbstract.length, "poster")} without an abstract`, detail: "Abstracts are optional. When present they appear on the poster’s information page.", affected: noAbstract.map((item) => item.title) });
      }
      const noDept = posters.filter((item) => !item.department?.trim());
      if (noDept.length) {
        poster.push({ severity: "note", title: `${plural(noDept.length, "poster")} without a department`, detail: "They are grouped under “No department”, and their information page has no department line.", affected: noDept.map((item) => item.title) });
      }
      const byTitle = new Map<string, Poster[]>();
      posters.forEach((item) => byTitle.set(item.title.trim().toLowerCase(), [...(byTitle.get(item.title.trim().toLowerCase()) ?? []), item]));
      const dupes = Array.from(byTitle.values()).filter((group) => group.length > 1);
      if (dupes.length) {
        poster.push({
          severity: "warning",
          title: `${plural(dupes.length, "title")} ${dupes.length === 1 ? "appears" : "appear"} on more than one poster`,
          detail: "Repeated titles make the contents page confusing. Check they are not accidental duplicates.",
          affected: dupes.map((group) => `${group[0].title} (${group.length} times)`),
          fix: postersFix,
        });
      }
      const longTitles = posters.filter((item) => item.title.length > 160);
      if (longTitles.length) {
        poster.push({ severity: "warning", title: `${plural(longTitles.length, "very long title")}`, detail: "Titles over 160 characters wrap to many lines on the contents page.", affected: longTitles.map((item) => item.title.slice(0, 80) + "…") });
      }
    }
    out.push({ id: "posters", title: "Posters", summary: posters.length ? plural(posters.length, "poster") : "None imported", items: poster });

    // ---- Images (measured in the browser) ----
    const imageItems: Item[] = [];
    const results = posters.map((item) => ({ item, info: images[item.id] })).filter((entry) => entry.info);
    const failed = results.filter((entry) => "error" in entry.info);
    const measured = results.filter((entry) => !("error" in entry.info)) as { item: Poster; info: { width: number; height: number; bytes: number } }[];
    if (scanning) {
      imageItems.push({ severity: "note", title: `Checking images… ${scanned} of ${posters.length}`, detail: "Each image is opened to read its real size." });
    }
    if (failed.length) {
      imageItems.push({
        severity: "blocker",
        title: `${plural(failed.length, "image")} could not be opened`,
        detail: "These posters would print blank. Clear and re-import them with working image files.",
        affected: failed.map((entry) => `${entry.item.title}: ${(entry.info as { error: string }).error}`),
        fix: postersFix,
      });
    }
    if (measured.length) {
      const low = measured.filter((entry) => Math.max(entry.info.width, entry.info.height) < LOW_RES_LONG_EDGE);
      if (low.length) {
        imageItems.push({
          severity: "warning",
          title: `${plural(low.length, "image")} below 150 dpi at full page size`,
          detail: `Their long edge is under ${LOW_RES_LONG_EDGE} px, so they may look soft in print.`,
          affected: low.map((entry) => `${entry.item.title} (${entry.info.width} × ${entry.info.height} px)`),
          fix: postersFix,
        });
      }
      const ratios = measured.map((entry) => entry.info.width / entry.info.height);
      const typical = median(ratios);
      const odd = measured.filter((entry) => Math.abs(entry.info.width / entry.info.height - typical) / typical > 0.25);
      if (odd.length) {
        imageItems.push({
          severity: "warning",
          title: `${plural(odd.length, "poster")} with an unusual shape`,
          detail: `Most posters have a width-to-height ratio near ${typical.toFixed(2)}. Others are shown smaller on the page so they fit whole.`,
          affected: odd.map((entry) => `${entry.item.title} (${entry.info.width} × ${entry.info.height} px)`),
        });
      }
      if (!scanning && !failed.length && !imageItems.some((entry) => entry.severity === "warning")) {
        imageItems.push({ severity: "pass", title: "All images open and are print-sized", detail: `${plural(measured.length, "image")} checked, none below 150 dpi, shapes consistent.` });
      }
    }
    out.push({ id: "images", title: "Images", summary: scanning ? `Checking ${scanned} of ${posters.length}` : `${plural(measured.length, "image")} checked`, items: imageItems });

    // ---- Front matter and metadata ----
    const front: Item[] = [];
    if (!fm) {
      front.push({ severity: "warning", title: "Front matter could not be loaded", detail: frontError || "Open Front matter to confirm it is saved.", fix: frontFix });
    } else {
      frontMatterChecks(posters, fm, meta).forEach((check) => front.push(fromCheck(check, frontFix)));
      if (!front.some((entry) => entry.severity === "warning")) {
        front.unshift({ severity: "pass", title: "Cover and title page are filled in", detail: "Both have a title, so nothing falls back to the conference name." });
      }
      if (meta) {
        const blanks = [
          ["publisher", meta.publisher],
          ["venue", meta.venue],
          ["date", meta.date],
        ].filter(([, value]) => !value.trim()).map(([name]) => name);
        if (blanks.length) {
          front.push({ severity: "note", title: `Book metadata is missing the ${rangeText(blanks as unknown as number[])}`.replace(/,(?=[^,]*$)/, " and"), detail: "These appear on the back cover.", fix: frontFix });
        }
      }
    }
    out.push({ id: "front", title: "Front matter", summary: fm ? "Loaded" : "Unavailable", items: front });

    // ---- Page numbering ----
    const numbering = numberingChecks(posters).map((check) => fromCheck(check, structureFix));
    out.push({ id: "numbering", title: "Page numbering", summary: posters.length ? "From the poster CSV" : "No posters", items: numbering });
    return out.filter((section) => section.items.length > 0);
  }, [posters, fm, meta, frontError, images, scanning, scanned, base]);

  const counts = useMemo(() => {
    const tally = { blocker: 0, warning: 0, note: 0, pass: 0 };
    sections.forEach((section) => section.items.forEach((item) => (tally[item.severity] += 1)));
    return tally;
  }, [sections]);

  if (loading) return <p className={styles.state} role="status"><Loading inline label="Loading preflight data" /></p>;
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

  const verdict = scanning
    ? { tone: "run", title: "Checking…", text: `Reading poster images (${scanned} of ${posters.length}).` }
    : counts.blocker
      ? { tone: "bad", title: "Not ready", text: `${plural(counts.blocker, "blocker")} must be fixed first.` }
      : counts.warning
        ? { tone: "warn", title: "Ready with warnings", text: `${plural(counts.warning, "warning")} to review before you finalise.` }
        : { tone: "ok", title: "Ready", text: "No problems found." };

  return (
    <div className={styles.wrap}>
      <section className={`${styles.verdict} ${styles[verdict.tone]}`} aria-live="polite">
        <div>
          <span>Preflight for {conference.title}</span>
          <h2>{verdict.title}</h2>
          <p>{verdict.text}</p>
        </div>
        <div className={styles.verdictActions}>
          <Button
            variant="outline"
            loading={scanning}
            disabled={scanning}
            onClick={() => setReload((value) => value + 1)}
            type="button"
            className={styles.btn}>
            {scanning ? "Checking…" : "Run checks again"}
          </Button>
          <Button asChild variant="outline"><Link href={`${base}/preview`} className={styles.btn}>
              Open preview
            </Link></Button>
        </div>
        {scanning && posters.length > 0 && (
          <div className={styles.progress} role="progressbar" aria-valuemin={0} aria-valuemax={posters.length} aria-valuenow={scanned}>
            <i style={{ width: `${Math.round((scanned / posters.length) * 100)}%` }} />
          </div>
        )}
      </section>

      <section className={styles.stats} aria-label="Preflight summary">
        <div>
          <b>{counts.blocker}</b>
          <span>Blockers</span>
        </div>
        <div>
          <b>{counts.warning}</b>
          <span>Warnings</span>
        </div>
        <div>
          <b>{counts.note}</b>
          <span>Notes</span>
        </div>
        <div>
          <b>{counts.pass}</b>
          <span>Passed</span>
        </div>
      </section>

      <Label className={styles.toggle}>
        <Checkbox
          checked={hidePassed}
          onCheckedChange={(value) => setHidePassed(value === true)} />
        Hide passed checks
      </Label>

      {sections.map((section) => {
        const items = hidePassed ? section.items.filter((item) => item.severity !== "pass") : section.items;
        return (
          <section className={styles.panel} key={section.id} aria-labelledby={`pf-${section.id}`}>
            <div className={styles.head}>
              <h2 id={`pf-${section.id}`}>{section.title}</h2>
              <span className={styles.hint}>{section.summary}</span>
            </div>
            {items.length === 0 ? (
              <p className={styles.hint}>Everything in this section passed.</p>
            ) : (
              <ul className={styles.items}>
                {items.map((item, index) => {
                  const key = `${section.id}-${index}`;
                  const expanded = Boolean(open[key]);
                  const affected = item.affected ?? [];
                  return (
                    <li className={styles[item.severity]} key={key}>
                      <span className={styles.dot} aria-hidden="true" />
                      <div>
                        <b>{item.title}</b>
                        <p>{item.detail}</p>
                        {affected.length > 0 && (
                          <>
                            <ul className={styles.affected}>
                              {(expanded ? affected : affected.slice(0, 5)).map((text, i) => (
                                <li key={i}>{text}</li>
                              ))}
                            </ul>
                            {affected.length > 5 && (
                              <Button
                                variant="link"
                                size="sm"
                                onClick={() => setOpen((current) => ({ ...current, [key]: !expanded }))}
                                type="button"
                                className={styles.link}>
                                {expanded ? "Show fewer" : `Show all ${affected.length}`}
                              </Button>
                            )}
                          </>
                        )}
                        {item.fix && (
                          <Button asChild size="sm" variant="link">
                            <Link className={styles.link} href={item.fix.href}>
                              {item.fix.label} →
                            </Link>
                          </Button>
                        )}
                      </div>
                      <span className={styles.tag}>{SEVERITY_LABEL[item.severity]}</span>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
        );
      })}

      <p className={styles.hint}>
        Preflight reads your saved posters, front matter and the image files themselves. Final book generation is not available yet, so this page tells you whether the book is ready for it.
      </p>
    </div>
  );
}
