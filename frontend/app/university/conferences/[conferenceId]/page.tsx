"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { bookPath } from "../../../../lib/site-nav";
import { useUniversityConference } from "../../../../lib/use-university-conference";
import { Loading } from "@/components/ui/loading";

export default function UniversityConferenceDetailPage() {
  const params = useParams<{ conferenceId: string }>();
  const conferenceId = params.conferenceId;
  const { conference, loading, error } = useUniversityConference(conferenceId);

  if (loading) {
    return (
      <div className="university-conference-page conf-page">
        <div className="loading-panel" aria-live="polite"><Loading inline label="Loading conference details" /></div>
      </div>
    );
  }
  if (error || !conference) {
    return (
      <div className="university-conference-page conf-page">
        {error ? (
          <div className="error-panel" role="alert">{error}</div>
        ) : (
          <div className="university-detail-empty" role="status">
            <h1>Conference details are unavailable.</h1>
            <p>This record may no longer be active or accessible to your university.</p>
            <Link className="university-editorial-link" href="/university">Return to conferences</Link>
          </div>
        )}
      </div>
    );
  }

  const dates = conference.dates || [conference.start_date, conference.end_date].filter(Boolean).join(" – ");
  const details: [string, string][] = [
    ["Year", String(conference.year)],
    ["Organization", conference.organization || "Not supplied by source"],
    ["Location", conference.location || "Not supplied by source"],
    ["Dates", dates || "Not supplied by source"],
  ];
  return (
    <div className="university-conference-page conf-page">
      <section aria-labelledby="conference-detail-title" className="conf-hero">
        <div className="conf-hero-copy">
          <p className="conf-kicker">Conference, {conference.year}</p>
          <h1 id="conference-detail-title">{conference.title}</h1>
          {(conference.source_system || conference.source_external_id) && (
            <p className="conf-source">
              {conference.source_system && <span>From {conference.source_system}</span>}
              {conference.source_external_id && <span>Source ID {conference.source_external_id}</span>}
            </p>
          )}
        </div>
        <dl className="conf-meta">
          {details.map(([term, value]) => (
            <div key={term}>
              <dt>{term}</dt>
              <dd>{value}</dd>
            </div>
          ))}
        </dl>
      </section>

      <section aria-labelledby="conference-books-title" className="conf-books">
        <h2 id="conference-books-title">Choose a book</h2>
        <p>Each conference has a Research Paper Book and a Poster Book, each with its own pages, formatting and PDF.</p>
        <div className="conf-book-grid">
          <Link className="conf-book conf-book-papers" href={bookPath(conference.id, "research-paper")}>
            <span aria-hidden="true" className="conf-book-cover">
              <small>Proceedings</small>
              <b>{conference.title}</b>
              <em>{conference.year}</em>
            </span>
            <span className="conf-book-text">
              <strong>Research Paper Book</strong>
              <span>Upload, review and order the accepted papers, add the front matter and create the proceedings PDF.</span>
              <span className="conf-book-go">Open the Research Paper Book</span>
            </span>
          </Link>
          <Link className="conf-book conf-book-posters" href={bookPath(conference.id, "poster")}>
            <span aria-hidden="true" className="conf-book-cover">
              <small>Poster Book</small>
              <b>{conference.title}</b>
              <em>{conference.year}</em>
            </span>
            <span className="conf-book-text">
              <strong>Poster Book</strong>
              <span>Import the poster images with a CSV of titles and authors, check every page and create the catalogue PDF.</span>
              <span className="conf-book-go">Open the Poster Book</span>
            </span>
          </Link>
        </div>
        <p className="conf-record">
          Record ID <code>{conference.id}</code>
        </p>
      </section>
    </div>
  );
}
