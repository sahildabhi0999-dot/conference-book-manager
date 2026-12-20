"use client";

import Link from "next/link";
import { notFound, useParams } from "next/navigation";
import { PosterWorkspace } from "../../../../../../components/poster-workspace";
import { ResearchPaperWorkspace } from "../../../../../../components/research-paper-workspace";
import { useUniversityConference } from "../../../../../../lib/use-university-conference";
import { Loading } from "@/components/ui/loading";

const bookTypes = {
  "research-paper": {
    title: "Research Paper Book",
    description: "Import and review research papers, format the proceedings and generate a print-ready PDF.",
  },
  poster: {
    title: "Poster Book",
    description: "Import and arrange posters, format the edition and generate a print-ready PDF.",
  },
} as const;

function isBookType(value: string): value is keyof typeof bookTypes {
  return Object.hasOwn(bookTypes, value);
}

export default function UniversityBookWorkflowPage() {
  const params = useParams<{ conferenceId: string; bookType: string }>();
  const conferenceId = params.conferenceId;
  const bookType = params.bookType;
  const { conference, loading, error } = useUniversityConference(conferenceId);
  if (!isBookType(bookType)) notFound();
  const book = bookTypes[bookType];

  const conferenceUrl = `/university/conferences/${encodeURIComponent(conferenceId)}`;
  const booksUrl = `${conferenceUrl}/books`;

  return (
    <div className="university-book-workflow">
      {loading ? (
        <div className="loading-panel" aria-live="polite"><Loading inline label="Loading conference details" /></div>
      ) : error ? (
        <div className="error-panel" role="alert">{error}</div>
      ) : conference ? (
        <>
          {bookType === "research-paper" ? (
            <ResearchPaperWorkspace conference={conference} conferenceId={conferenceId} />
          ) : bookType === "poster" ? (
            <PosterWorkspace conference={conference} conferenceId={conferenceId} />
          ) : (
            <section className="university-book-workflow-placeholder" aria-labelledby="workflow-status">
              <p className="eyebrow">Workflow status</p>
              <h2 id="workflow-status">Not implemented yet</h2>
              <p>{book.description}</p>
              <div className="university-book-workflow-actions">
                <Link className="university-editorial-link" href={booksUrl}>Switch book</Link>
                <Link className="university-editorial-link" href={conferenceUrl}>Conference details</Link>
              </div>
            </section>
          )}
        </>
      ) : (
        <div className="university-detail-empty" role="status">
          <h2>Conference details are unavailable.</h2>
          <p>This record may no longer be active or accessible to your university.</p>
          <Link className="university-editorial-link" href="/university">Return to conferences</Link>
        </div>
      )}
    </div>
  );
}
