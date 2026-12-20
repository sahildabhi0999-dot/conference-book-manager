"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
import { errorMessage, getConferenceHistory, UNIVERSITY_SESSION_KEY } from "../lib/admin-api";
import type { ConferenceHistory, HistoryEvent } from "../lib/admin-api";
import styles from "./history-view.module.css";
import { Button } from "@/components/ui/button";

const AREA_LABEL: Record<string, string> = {
  front_matter: "Front matter",
  formatting_template: "Formatting template",
  posters: "Posters",
};
const MAX_EVENTS = 200; // the API never returns more than this

function parse(value: string | null): Date | null {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

function dayKey(date: Date | null): string {
  return date ? `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}` : "unknown";
}

function dayHeading(date: Date | null): string {
  if (!date) return "Date unknown";
  const today = new Date();
  const yesterday = new Date();
  yesterday.setDate(today.getDate() - 1);
  if (dayKey(date) === dayKey(today)) return "Today";
  if (dayKey(date) === dayKey(yesterday)) return "Yesterday";
  return new Intl.DateTimeFormat(undefined, { dateStyle: "full" }).format(date);
}

function relative(date: Date | null): string {
  if (!date) return "";
  const seconds = Math.round((date.getTime() - Date.now()) / 1000);
  const units: [Intl.RelativeTimeFormatUnit, number][] = [
    ["year", 31536000],
    ["month", 2592000],
    ["day", 86400],
    ["hour", 3600],
    ["minute", 60],
  ];
  const formatter = new Intl.RelativeTimeFormat(undefined, { numeric: "auto" });
  for (const [unit, size] of units) {
    if (Math.abs(seconds) >= size) return formatter.format(Math.round(seconds / size), unit);
  }
  return "just now";
}

export function HistoryView({ conferenceId, bookType }: { conferenceId: string; bookType: string }) {
  const [data, setData] = useState<ConferenceHistory | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState("all");
  const [reload, setReload] = useState(0);

  const bookUrl = `/university/conferences/${encodeURIComponent(conferenceId)}/books/${encodeURIComponent(bookType)}`;

  const load = useCallback(() => setReload((value) => value + 1), []);

  useEffect(() => {
    let active = true;
    const token = window.sessionStorage.getItem(UNIVERSITY_SESSION_KEY);
    if (!token) {
      setError("Your university session is unavailable. Sign in again to continue.");
      setLoading(false);
      return;
    }
    setLoading(true);
    setError("");
    getConferenceHistory(conferenceId, bookType, token)
      .then((result) => active && setData(result))
      .catch((requestError: unknown) => active && setError(errorMessage(requestError)))
      .finally(() => active && setLoading(false));
    return () => {
      active = false;
    };
  }, [conferenceId, bookType, reload]);

  // Only areas that exist for this book are offered, each with its real count.
  const events = useMemo<HistoryEvent[]>(() => (data?.events ?? []).filter((event) => event.book_type === bookType || !event.book_type), [data, bookType]);
  const areas = useMemo(() => {
    const counts = new Map<string, number>();
    events.forEach((event) => counts.set(event.area, (counts.get(event.area) ?? 0) + 1));
    return Array.from(counts.entries());
  }, [events]);
  const shown = filter === "all" ? events : events.filter((event) => event.area === filter);
  const groups = useMemo(() => {
    const out: { key: string; heading: string; items: HistoryEvent[] }[] = [];
    shown.forEach((event) => {
      const date = parse(event.at);
      const key = dayKey(date);
      const last = out[out.length - 1];
      if (last && last.key === key) last.items.push(event);
      else out.push({ key, heading: dayHeading(date), items: [event] });
    });
    return out;
  }, [shown]);

  const newest = events.length ? parse(events[0].at) : null;
  const people = new Set(events.map((event) => event.actor).filter(Boolean)).size;

  if (loading && !data) {
    return (
      <p className={styles.state} role="status">
        Loading recorded history…
      </p>
    );
  }
  if (error && !data) {
    return (
      <div className={styles.state} role="alert">
        <p>{error}</p>
        <div className={styles.row}>
          <Button
            variant="outline"
            size="sm"
            onClick={load}
            type="button"
            className={styles.btn}>
            Try again
          </Button>
          <Link className={styles.link} href={bookUrl}>
            ← Back to book
          </Link>
        </div>
      </div>
    );
  }

  return (
    <div className={styles.wrap}>
      <p className={styles.lede}>
        A record of the saves and imports the application has logged for this book. Earlier versions cannot be restored from here.
      </p>

      <section className={styles.stats} aria-label="History summary">
        <div>
          <b>{events.length}</b>
          <span>Recorded changes</span>
        </div>
        <div>
          <b>{newest ? relative(newest) : "—"}</b>
          <span>Latest change</span>
        </div>
        <div>
          <b>{people}</b>
          <span>{people === 1 ? "Contributor" : "Contributors"}</span>
        </div>
      </section>

      <div className={styles.toolbar}>
        <div className={styles.chips} role="group" aria-label="Filter by area">
          <Button
            variant={(filter === "all" ? "brand" : "secondary")}
            size="sm"
            aria-pressed={filter === "all"}
            onClick={() => setFilter("all")}
            type="button"
            className={`${styles.chip} ${filter === "all" ? styles.on : "bg-[#e3f1f0] text-peacock-950 hover:bg-[#d4ebe9] hover:text-peacock-950"}`}>
            All ({events.length})
          </Button>
          {areas.map(([area, count]) => (
            <Button
              variant={(filter === area ? "brand" : "secondary")}
              size="sm"
              aria-pressed={filter === area}
              key={area}
              onClick={() => setFilter(area)}
              type="button"
              className={`${styles.chip} ${filter === area ? styles.on : "bg-[#e3f1f0] text-peacock-950 hover:bg-[#d4ebe9] hover:text-peacock-950"}`}>
              {AREA_LABEL[area] ?? area} ({count})
            </Button>
          ))}
        </div>
        <Button
          variant="outline"
          size="sm"
          loading={loading}
          disabled={loading}
          onClick={load}
          type="button"
          className={styles.btn}>
          {loading ? "Refreshing…" : "Refresh"}
        </Button>
      </div>

      {error && (
        <p className={styles.inlineError} role="alert">
          Could not refresh: {error}
        </p>
      )}

      {events.length === 0 ? (
        <p className={styles.empty}>No changes have been recorded for this book yet.</p>
      ) : shown.length === 0 ? (
        <p className={styles.empty}>No recorded changes in this area.</p>
      ) : (
        <ol className={styles.timeline}>
          {groups.map((group) => (
            <li key={group.key}>
              <h2 className={styles.day}>{group.heading}</h2>
              <ul className={styles.events}>
                {group.items.map((event) => {
                  const date = parse(event.at);
                  return (
                    <li className={styles.event} key={event.id}>
                      <time
                        className={styles.time}
                        dateTime={event.at ?? undefined}
                        title={date ? new Intl.DateTimeFormat(undefined, { dateStyle: "full", timeStyle: "medium" }).format(date) : undefined}
                      >
                        {date ? new Intl.DateTimeFormat(undefined, { timeStyle: "short" }).format(date) : "—"}
                      </time>
                      <div>
                        <h3>
                          {event.label}
                          {event.posters != null ? ` · ${event.posters} poster${event.posters === 1 ? "" : "s"}` : ""}
                        </h3>
                        <p>
                          {event.actor ?? "Unknown user"}
                          {date ? ` · ${relative(date)}` : ""}
                        </p>
                      </div>
                      <span className={styles.badge}>{AREA_LABEL[event.area] ?? event.area}</span>
                    </li>
                  );
                })}
              </ul>
            </li>
          ))}
        </ol>
      )}

      {data && data.events.length >= MAX_EVENTS && (
        <p className={styles.note}>Showing the latest {MAX_EVENTS} recorded changes.</p>
      )}

      {data && data.downloads.length > 0 && (
        <section className={styles.downloads} aria-label="Generated downloads">
          <h2>Generated downloads</h2>
          <ul>
            {data.downloads.map((item) => (
              <li key={item.id}>{item.label}</li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
