"use client";

import Link from "next/link";
import styles from "./poster-nav.module.css";

export type PosterNavKey = "Book" | "Structure" | "Posters" | "Formatting" | "Preflight" | "Preview" | "History" | "Generate Book";

/** Items mirror the prototype's poster navigation. `href: null` = screen exists in the prototype but is not built here. */
export function PosterNav({ conferenceId, active }: { conferenceId: string; active: PosterNavKey }) {
  const base = `/university/conferences/${encodeURIComponent(conferenceId)}/books/poster`;
  const items: { key: PosterNavKey; href: string | null }[] = [
    { key: "Book", href: base },
    { key: "Structure", href: `${base}/structure` },
    { key: "Posters", href: base },
    { key: "Formatting", href: `${base}/formatting-template` },
    { key: "Preflight", href: `${base}/preflight` },
    { key: "Preview", href: `${base}/preview` },
    { key: "History", href: `${base}/history` },
    { key: "Generate Book", href: `${base}/generate` },
  ];
  return (
    <nav className={styles.nav} aria-label="Poster Book sections">
      {items.map((item) =>
        item.href ? (
          <Link key={item.key} href={item.href} className={item.key === active ? `${styles.item} ${styles.on}` : styles.item} aria-current={item.key === active ? "page" : undefined}>
            {item.key}
          </Link>
        ) : (
          <span key={item.key} className={`${styles.item} ${styles.soon}`} aria-disabled="true" title={`${item.key} is not built yet`}>
            {item.key}
          </span>
        ),
      )}
    </nav>
  );
}
