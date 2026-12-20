"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { apiRequest, errorMessage, UNIVERSITY_SESSION_KEY } from "../lib/admin-api";
import type { Conference } from "../lib/admin-api";
import { BOOKS, bookPath, booksPath, conferencePath, parseUniversityPath } from "../lib/site-nav";
import type { BookKey } from "../lib/site-nav";
import { Loading } from "@/components/ui/loading";

/** "Go to" menu: every page of the current conference, and a list of conferences to switch to. */
export function JumpMenu() {
  const pathname = usePathname();
  const { conferenceId } = parseUniversityPath(pathname);
  const [open, setOpen] = useState(false);
  const [conferences, setConferences] = useState<Conference[] | null>(null);
  const [error, setError] = useState("");
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => setOpen(false), [pathname]);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => event.key === "Escape" && setOpen(false);
    const onClick = (event: MouseEvent) => {
      if (box.current && !box.current.contains(event.target as Node)) setOpen(false);
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("mousedown", onClick);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("mousedown", onClick);
    };
  }, [open]);

  useEffect(() => {
    if (!open || conferences) return;
    const token = window.sessionStorage.getItem(UNIVERSITY_SESSION_KEY);
    if (!token) return;
    let active = true;
    apiRequest<Conference[]>("/conferences", {}, token)
      .then((items) => active && setConferences(items))
      .catch((failure: unknown) => active && setError(errorMessage(failure)));
    return () => {
      active = false;
    };
  }, [open, conferences]);

  const others = (conferences ?? []).filter((item) => item.id !== conferenceId).sort((a, b) => b.year - a.year);

  return (
    <div className="cbm-jump" ref={box}>
      <button aria-expanded={open} aria-haspopup="true" className="cbm-jump-button" onClick={() => setOpen((value) => !value)} type="button">
        Go to <span aria-hidden="true">▾</span>
      </button>
      {open && (
        <div className="cbm-jump-panel" role="menu">
          <div className="cbm-jump-col">
            <p>Workspace</p>
            <Link href="/university" role="menuitem">All conferences</Link>
            <Link href="/university/conferences" role="menuitem">Conference records</Link>
            {conferenceId && (
              <>
                <p>This conference</p>
                <Link href={conferencePath(conferenceId)} role="menuitem">Conference details</Link>
                <Link href={booksPath(conferenceId)} role="menuitem">Choose a book</Link>
              </>
            )}
          </div>
          {conferenceId &&
            (Object.keys(BOOKS) as BookKey[]).map((key) => (
              <div className="cbm-jump-col" key={key}>
                <p>{BOOKS[key].title}</p>
                {BOOKS[key].pages.map((page) => (
                  <Link href={`${bookPath(conferenceId, key)}${page.path}`} key={page.label} role="menuitem" title={page.hint}>
                    {page.label}
                  </Link>
                ))}
              </div>
            ))}
          <div className="cbm-jump-col">
            <p>{conferenceId ? "Switch conference" : "Open a conference"}</p>
            {error && <span className="cbm-jump-note">{error}</span>}
            {!conferences && !error && <span className="cbm-jump-note"><Loading inline label="Loading" /></span>}
            {conferences && others.length === 0 && <span className="cbm-jump-note">No other conferences.</span>}
            {others.slice(0, 8).map((item) => (
              <Link href={booksPath(item.id)} key={item.id} role="menuitem" title={item.title}>
                {item.title} <small>{item.year}</small>
              </Link>
            ))}
            {others.length > 8 && <Link href="/university" role="menuitem">All {conferences?.length} conferences →</Link>}
          </div>
        </div>
      )}
    </div>
  );
}
