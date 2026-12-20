"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { useEffect, useState } from "react";
import { getBookPreview, listPosters, listResearchPapers, UNIVERSITY_SESSION_KEY } from "../../../../../lib/admin-api";
import { useUniversityConference } from "../../../../../lib/use-university-conference";
import { Button } from "@/components/ui/button";
import { Loading } from "@/components/ui/loading";

type BookOption = {
  number: string;
  slug: "research-paper" | "poster";
  title: string;
  description: string;
  coverLabel: string;
  coverClass: string;
};

const books: BookOption[] = [
  {
    number: "01",
    slug: "research-paper",
    title: "Research Paper Book",
    description:
      "One A4 page per paper, with its own front matter, contents and page numbering.",
    coverLabel: "Research papers",
    coverClass: "university-book-option-cover-paper",
  },
  {
    number: "02",
    slug: "poster",
    title: "Poster Book",
    description:
      "A separate book for posters, with its own structure and its own formatting system.",
    coverLabel: "Poster edition",
    coverClass: "university-book-option-cover-poster",
  },
];

export default function UniversityBookSelectionPage() {
  const params = useParams<{ conferenceId: string }>();
  const conferenceId = params.conferenceId;
  const { conference, loading, error } = useUniversityConference(conferenceId);
  // Real counts only: null while loading or when the count could not be read.
  const [counts, setCounts] = useState<{ "research-paper": number | null; poster: number | null }>({
    "research-paper": null,
    poster: null,
  });

  useEffect(() => {
    const token = window.sessionStorage.getItem(UNIVERSITY_SESSION_KEY);
    if (!token) return;
    let active = true;
    const papers = getBookPreview(conferenceId, "research-paper", token)
      .then((book) => book.papers.length)
      .catch(() => listResearchPapers(conferenceId, token).then((list) => list.length))
      .catch(() => null);
    const posters = listPosters(conferenceId, token)
      .then((list) => list.length)
      .catch(() => null);
    void Promise.all([papers, posters]).then(([paperCount, posterCount]) => {
      if (active) setCounts({ "research-paper": paperCount, poster: posterCount });
    });
    return () => {
      active = false;
    };
  }, [conferenceId]);

  return (
    <div className="university-book-selection bks">
      {loading ? (
        <div className="loading-panel" aria-live="polite"><Loading inline label="Loading conference details" /></div>
      ) : error ? (
        <div className="error-panel" role="alert">{error}</div>
      ) : conference ? (
        <>
          <aside className="university-book-selection-intro bks-side">
            <p className="eyebrow lbl" id="bkYear">Conference, {conference.year}</p>
            <h1>Choose a book</h1>
            <p className="university-book-selection-conference confname" id="bkConf">{conference.title}</p>
            <p className="university-book-selection-note note2">
              One conference can have more than one book. Each book is produced separately, with
              its own structure and formatting, and they share the same conference record.
            </p>
            <Link className="university-editorial-link back" href="/university">
              <span aria-hidden="true">←</span> All conferences
            </Link>
          </aside>

          <section aria-label={`Books for ${conference.title}`} className="university-book-options">
            <div className="university-book-options-head list-head">
              <span><strong>2 books</strong> for this conference</span>
              <span>Research and poster</span>
            </div>
            <div id="bkRows">
              {books.map((book) => {
                const targetUrl =
                  book.slug === "research-paper"
                    ? `/university/conferences/${encodeURIComponent(conference.id)}/books/research-paper/workspace`
                    : `/university/conferences/${encodeURIComponent(conference.id)}/books/poster`;

                const organization = conference.organization || conference.source_system;
                const locationAndDates = [conference.location, conference.dates].filter(Boolean).join(", ");

                return (
                  <article className="university-book-option crow bkr" key={book.slug}>
                    <div className="university-book-option-number yr">{book.number}</div>
                    <div className="university-book-option-details">
                      <h2>{book.title}</h2>
                      <p className="university-book-option-description org">{book.description}</p>
                      <p className="university-book-option-metadata where">
                        {(() => {
                          const count = counts[book.slug];
                          const noun = book.slug === "research-paper" ? "paper" : "poster";
                          if (count === null) return "Counting…";
                          return `${count} ${noun}${count === 1 ? "" : "s"}`;
                        })()}
                      </p>
                      <div className="university-status-row st">
                        <b>
                          {counts[book.slug] === null
                            ? "Checking…"
                            : counts[book.slug] === 0
                              ? "Not started"
                              : "In progress"}
                        </b>
                        <span>
                          {counts[book.slug] === 0
                            ? book.slug === "research-paper"
                              ? "Upload papers to begin"
                              : "Import posters to begin"
                            : counts[book.slug] === null
                              ? ""
                              : book.slug === "research-paper"
                                ? "Research papers proceedings"
                                : "Poster proceedings"}
                        </span>
                      </div>
                      <Button asChild variant="link"><Link href={targetUrl} className="university-book-option-action university-editorial-link go">
                          Open book <span aria-hidden="true">→</span>
                        </Link></Button>
                    </div>
                    <Link className="university-book-option-cover-link" href={targetUrl}>
                      <span className="visually-hidden">{`Open ${book.title}: ${conference.title}`}</span>
                      <div aria-hidden="true" className={`university-book-option-cover cover ${book.coverClass}`}>
                        <span className="university-book-option-cover-kicker">{book.coverLabel}</span>
                        <span className="university-book-option-cover-title">{conference.title}</span>
                        <span className="university-book-option-cover-footer">
                          <strong>{conference.year}</strong>
                          {organization && <span>{organization}</span>}
                        </span>
                      </div>
                    </Link>
                  </article>
                );
              })}
            </div>
          </section>
        </>
      ) : (
        <div className="university-detail-empty" role="status">
          <h2>Conference details are unavailable.</h2>
          <p>This record may no longer be active or accessible to your university.</p>
          <Link className="university-editorial-link back" href="/university">Return to conferences</Link>
        </div>
      )}
    </div>
  );
}
