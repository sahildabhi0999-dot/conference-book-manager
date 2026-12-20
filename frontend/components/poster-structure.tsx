"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { errorMessage, getFrontMatter, listPosters, SESSION_KEY } from "../lib/admin-api";
import type { Conference, FrontMatterContent, FrontMatterMetadata, Poster } from "../lib/admin-api";
import { buildPages } from "../lib/poster-book-pages";
import { buildChecks } from "../lib/poster-book-checks";
import type { Page } from "../lib/poster-book-pages";
import { COMMITTEE_TITLES } from "./committee-sheet";
import styles from "./poster-structure.module.css";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Loading } from "@/components/ui/loading";
import { Label } from "@/components/ui/label";

type Row = { index: number; sheet: number; side: "Right" | "Left"; page: Page };

const PAGE_SIZE = 40;

function pageTitle(page: Page): string {
  switch (page.k) {
    case "cover":
      return "Front cover";
    case "title":
      return "Title page";
    case "committee":
      return COMMITTEE_TITLES[page.section];
    case "preface":
      return page.parts > 1 ? `Preface (${page.part} of ${page.parts})` : "Preface";
    case "contents":
      return page.parts > 1 ? `Contents (${page.part} of ${page.parts})` : "Contents";
    case "poster":
      return `Poster image: ${page.poster.title}`;
    case "info":
      return `Poster information: ${page.poster.title}`;
    case "blank":
      return "Blank page";
    case "back":
      return "Back cover";
  }
}

export function PosterStructure({ conference, conferenceId }: { conference: Conference; conferenceId: string }) {
  const [posters, setPosters] = useState<Poster[]>([]);
  const [fm, setFm] = useState<FrontMatterContent | null>(null);
  const [meta, setMeta] = useState<FrontMatterMetadata | null>(null);
  const [frontError, setFrontError] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [reload, setReload] = useState(0);
  const [shown, setShown] = useState(PAGE_SIZE);
  const [onlyIssues, setOnlyIssues] = useState(false);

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

  const pages = useMemo(() => buildPages(posters, fm), [posters, fm]);
  const rows = useMemo<Row[]>(
    () => pages.map((page, index) => ({ index, sheet: index + 1, side: index % 2 === 0 ? "Right" : "Left", page })),
    [pages],
  );
  const checks = useMemo(() => buildChecks(posters, fm, meta), [posters, fm, meta]);
  const warnings = checks.filter((check) => check.tone === "warn").length;

  const frontPages = rows.filter((row) => ["title", "committee", "preface", "contents"].includes(row.page.k));
  const posterRows = rows.filter((row) => row.page.k === "poster" || row.page.k === "info");
  const posterCount = posters.length;
  const fillerPages = rows.filter((row) => row.page.k === "blank").length;
  const spreads = useMemo(() => {
    const out: { key: number; left: Row | null; right: Row | null }[] = [];
    out.push({ key: 0, left: null, right: rows[0] ?? null });
    for (let i = 1; i < rows.length; i += 2) out.push({ key: i, left: rows[i], right: rows[i + 1] ?? null });
    return out;
  }, [rows]);

  const departments = useMemo(() => {
    const counts = new Map<string, number>();
    posters.forEach((poster) => {
      const name = poster.department?.trim() || "No department";
      counts.set(name, (counts.get(name) ?? 0) + 1);
    });
    return Array.from(counts.entries()).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  }, [posters]);

  const flaggedPosters = useMemo(() => {
    const seen = new Map<number, number>();
    posters.forEach((poster) => poster.page != null && seen.set(poster.page, (seen.get(poster.page) ?? 0) + 1));
    let highest = -Infinity;
    const flagged = new Set<string>();
    posters.forEach((poster) => {
      if (poster.page == null) return;
      if ((seen.get(poster.page) ?? 0) > 1 || poster.page < highest) flagged.add(poster.id);
      highest = Math.max(highest, poster.page);
    });
    return flagged;
  }, [posters]);

  const visiblePosterRows = (onlyIssues ? posterRows.filter((row) => (row.page.k === "poster" || row.page.k === "info") && flaggedPosters.has(row.page.poster.id)) : posterRows).slice(0, shown);
  const totalPosterRows = onlyIssues ? posterRows.filter((row) => (row.page.k === "poster" || row.page.k === "info") && flaggedPosters.has(row.page.poster.id)).length : posterRows.length;

  if (loading) return <p className={styles.state} role="status"><Loading inline label="Loading book structure" /></p>;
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
        <p>This Poster Book has no posters yet, so there is no structure to show.</p>
        <Button asChild variant="outline"><Link href={base} className={styles.btn}>
            Import posters
          </Link></Button>
      </div>
    );
  }

  const cell = (row: Row | null) => {
    if (!row) return <span className={`${styles.cell} ${styles.empty}`} aria-hidden="true" />;
    const kind = row.page.k;
    const text = kind === "cover" ? "Cover" : kind === "back" ? "Back" : kind === "blank" ? "Blank" : row.page.label;
    return (
      <span className={`${styles.cell} ${styles[`k_${kind}`] ?? ""}`} title={`${pageTitle(row.page)}, sheet ${row.sheet}`}>
        {text}
      </span>
    );
  };

  const renderRow = (row: Row) => {
    const page = row.page;
    const printed = page.label || "—";
    const flagged = (page.k === "poster" || page.k === "info") && flaggedPosters.has(page.poster.id);
    return (
      <TableRow className={flagged ? styles.flag : ""} key={row.index}>
        <TableCell className={styles.num}>{row.sheet}</TableCell>
        <TableCell>{row.side}</TableCell>
        <TableCell className={styles.num}>{printed}</TableCell>
        <TableCell>
          <b>{pageTitle(page)}</b>
          {(page.k === "poster" || page.k === "info") && (
            <small>
              {page.k === "poster" ? "Left page" : "Right page"} · {page.poster.authors}
              {page.poster.department ? ` · ${page.poster.department}` : ""}
              {page.poster.page != null && page.poster.page !== page.pos ? ` · poster no. ${page.poster.page}, position ${page.pos}` : ""}
            </small>
          )}
          {page.k === "blank" && <small>Added so the back cover lands on a left-hand page.</small>}
        </TableCell>
      </TableRow>
    );
  };

  const totalSheets = rows.length;

  return (
    <div className={styles.wrap}>
      <p className={styles.lede}>
        How {conference.title} is laid out, page by page, built from the saved front matter and the imported posters. Each poster is a spread: the image on the left page, its CSV details on the right.
      </p>

      {frontError && (
        <p className={styles.warning} role="status">
          Front matter could not be loaded ({frontError}). Only the cover, posters and back cover are listed.
        </p>
      )}

      <section className={styles.stats} aria-label="Structure summary">
        <div>
          <b>{totalSheets}</b>
          <span>Pages in total</span>
        </div>
        <div>
          <b>{frontPages.length}</b>
          <span>Front matter pages</span>
        </div>
        <div>
          <b>{posterRows.length}</b>
          <span>Poster pages ({posterCount} spreads)</span>
        </div>
        <div>
          <b>{fillerPages}</b>
          <span>Blank filler</span>
        </div>
        <div>
          <b>{warnings}</b>
          <span>{warnings === 1 ? "Warning" : "Warnings"}</span>
        </div>
      </section>

      <section className={styles.panel} aria-labelledby="checks-title">
        <h2 id="checks-title">Structure checks</h2>
        <ul className={styles.checks}>
          {checks.map((check, index) => (
            <li className={styles[check.tone]} key={index}>
              <span className={styles.dot} aria-hidden="true" />
              <div>
                <b>{check.title}</b>
                <p>{check.detail}</p>
              </div>
              <span className={styles.tag}>{check.tone === "ok" ? "OK" : check.tone === "warn" ? "Check" : "Note"}</span>
            </li>
          ))}
        </ul>
      </section>

      <section className={styles.panel} aria-labelledby="spreads-title">
        <div className={styles.head}>
          <h2 id="spreads-title">Spreads</h2>
          <span className={styles.hint}>Left and right page of each opening. The cover stands alone on the right.</span>
        </div>
        <ol aria-labelledby="spreads-title" className={styles.spreads} tabIndex={0}>
          {spreads.map((spread) => (
            <li key={spread.key}>
              {cell(spread.left)}
              {cell(spread.right)}
            </li>
          ))}
        </ol>
      </section>

      <section className={styles.panel} aria-labelledby="map-title">
        <div className={styles.head}>
          <h2 id="map-title">Page map</h2>
          <span className={styles.hint}>Sheet = position in the printed book. Printed = the number shown on the page.</span>
        </div>

        <h3 className={styles.group}>Cover and front matter</h3>
        <div aria-label="Cover and front matter pages" className={styles.tableScroll} role="region" tabIndex={0}>
          <Table className={styles.table}>
            <TableHeader>
              <TableRow>
                <TableHead>Sheet</TableHead>
                <TableHead>Side</TableHead>
                <TableHead>Printed</TableHead>
                <TableHead>Content</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {[rows[0], ...frontPages].filter(Boolean).map((row) => renderRow(row))}
            </TableBody>
          </Table>
        </div>

        <div className={styles.head}>
          <h3 className={styles.group}>Posters ({posterCount})</h3>
          {flaggedPosters.size > 0 && (
            <Label className={styles.toggle}>
              <Checkbox
                checked={onlyIssues}
                onCheckedChange={(value) => { setOnlyIssues(value === true); setShown(PAGE_SIZE); }} />
              Only posters with a numbering warning ({flaggedPosters.size})
            </Label>
          )}
        </div>
        <div aria-label="Poster pages" className={styles.tableScroll} role="region" tabIndex={0}>
          <Table className={styles.table}>
            <TableHeader>
              <TableRow>
                <TableHead>Sheet</TableHead>
                <TableHead>Side</TableHead>
                <TableHead>Printed</TableHead>
                <TableHead>Poster</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>{visiblePosterRows.map((row) => renderRow(row))}</TableBody>
          </Table>
        </div>
        {totalPosterRows > shown && (
          <Button
            variant="outline"
            onClick={() => setShown((value) => value + PAGE_SIZE)}
            type="button"
            className={styles.btn}>
            Show {Math.min(PAGE_SIZE, totalPosterRows - shown)} more
          </Button>
        )}

        <h3 className={styles.group}>Closing pages</h3>
        <div aria-label="Closing pages" className={styles.tableScroll} role="region" tabIndex={0}>
          <Table className={styles.table}>
            <TableBody>{rows.filter((row) => row.page.k === "blank" || row.page.k === "back").map((row) => renderRow(row))}</TableBody>
          </Table>
        </div>
      </section>

      <section className={styles.panel} aria-labelledby="dept-title">
        <h2 id="dept-title">Posters by department</h2>
        <ul className={styles.depts}>
          {departments.map(([name, count]) => (
            <li key={name}>
              <span>{name}</span>
              <span className={styles.bar}>
                <i style={{ width: `${Math.max(4, Math.round((count / posters.length) * 100))}%` }} />
              </span>
              <b>{count}</b>
            </li>
          ))}
        </ul>
      </section>

      <section className={styles.panel} aria-labelledby="order-title">
        <h2 id="order-title">Changing the order</h2>
        <p className={styles.hint}>
          Open the Posters page to reorder posters (drag a row or use the arrows) and to edit a poster’s title, authors, department, abstract or poster number.
          Changes are saved at once; select Refresh here to see the updated page map.
        </p>
        <div className={styles.row}>
          <Button asChild variant="outline"><Link href={base} className={styles.btn}>
              Reorder or edit posters
            </Link></Button>
          <Button asChild variant="outline"><Link href={`${base}/front-matter`} className={styles.btn}>
              Edit front matter
            </Link></Button>
          <Button asChild variant="outline"><Link href={`${base}/preview`} className={styles.btn}>
              Open preview
            </Link></Button>
          <Button
            variant="outline"
            onClick={() => setReload((value) => value + 1)}
            type="button"
            className={styles.btn}>
            Refresh
          </Button>
        </div>
      </section>
    </div>
  );
}
