"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { parseCommittee } from "../lib/front-matter-helpers";
import type { CommitteeSection } from "../lib/poster-book-pages";
import styles from "./committee-sheet.module.css";

export const COMMITTEE_TITLES: Record<CommitteeSection, string> = {
  org: "Organizing Committee",
  tpc: "Technical Programme Committee",
};

/** Size steps tried until the page fits: the same steps as COMMITTEE_SCALES in backend/app/poster_book_pdf.py. */
export const COMMITTEE_SCALES = [1, 0.93, 0.86, 0.8, 0.74, 0.68];

/** Columns for one committee group, chosen as the PDF chooses them (_committee_paginate in poster_book_pdf.py). */
export function committeeColumns(people: { role: string }[]): number {
  if (people.length <= 1) return 1;
  return !people.some((person) => person.role) && people.length > 20 ? 3 : 2;
}

// useLayoutEffect warns during server rendering; these pages only ever measure in the browser.
const useBrowserLayoutEffect = typeof window === "undefined" ? useEffect : useLayoutEffect;

/**
 * One committee page as the PDF prints it: the page title, each "# Group" under a rule, then names
 * (bold) with their roles beneath, in columns. The parent sets the name size as --cm-size; like the
 * PDF, a long list is set in smaller steps until it fits the page.
 */
export function CommitteeSheet({ section, text, photoUrl, className }: { section: CommitteeSection; text: string; photoUrl?: string; className?: string }) {
  const groups = parseCommittee(text).filter((group) => group.header || group.people.length);
  const root = useRef<HTMLDivElement>(null);
  const [box, setBox] = useState(0); // the page area's height: a new size means fitting again
  const [loaded, setLoaded] = useState(""); // the photo changes the height once it loads
  const key = `${section}|${text}|${box}|${photoUrl ?? ""}|${loaded}`;
  const [fit, setFit] = useState({ key, step: 0 });
  const step = fit.key === key ? fit.step : 0;

  useEffect(() => {
    const element = root.current;
    if (!element || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(([entry]) => {
      const height = Math.round(entry.contentRect.height);
      if (height > 0) setBox(height); // hidden (0) keeps the last fit
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  useBrowserLayoutEffect(() => {
    const element = root.current;
    if (!element || element.clientHeight === 0) return;
    if (element.scrollHeight > element.clientHeight + 1 && step < COMMITTEE_SCALES.length - 1) setFit({ key, step: step + 1 });
  }, [key, step]);

  return (
    <div
      className={`${styles.sheet}${className ? ` ${className}` : ""}`}
      data-fit-step={step}
      ref={root}
      style={{ fontSize: `calc(var(--cm-size, 1em) * ${COMMITTEE_SCALES[step]})` }}
    >
      <h4 className={styles.title}>{COMMITTEE_TITLES[section]}</h4>
      {groups.map((group, index) => (
        <section className={styles.group} key={index}>
          {group.header && <h5 className={styles.heading}>{group.header}</h5>}
          {group.people.length > 0 && (
            <ul className={styles.people} style={{ columnCount: committeeColumns(group.people) }}>
              {group.people.map((person, personIndex) => (
                <li key={personIndex}>
                  <b>{person.name}</b>
                  {person.role && <span>{person.role}</span>}
                </li>
              ))}
            </ul>
          )}
        </section>
      ))}
      {photoUrl && (
        // eslint-disable-next-line @next/next/no-img-element
        <img alt="Committee photo" className={styles.photo} onLoad={() => setLoaded(photoUrl)} src={photoUrl} />
      )}
    </div>
  );
}
