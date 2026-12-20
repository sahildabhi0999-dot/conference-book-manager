"use client";

import Link from "next/link";
import { notFound, useParams } from "next/navigation";
import { PosterPreflight } from "../../../../../../../components/poster-preflight";
import { useUniversityConference } from "../../../../../../../lib/use-university-conference";
import { Loading } from "@/components/ui/loading";

export default function PosterPreflightPage() {
  const params = useParams<{ conferenceId: string; bookType: string }>();
  const { conference, loading, error } = useUniversityConference(params.conferenceId);
  if (params.bookType !== "poster") notFound();
  const base = `/university/conferences/${encodeURIComponent(params.conferenceId)}/books/poster`;

  return (
    <div className="university-book-workflow">
      <p className="eyebrow">Poster Book</p>
      <h1>Preflight</h1>
      <div className="university-book-workflow-rule" />
      {loading ? (
        <div className="loading-panel" aria-live="polite"><Loading inline label="Loading conference details" /></div>
      ) : error ? (
        <div className="error-panel" role="alert">{error}</div>
      ) : conference ? (
        <PosterPreflight conference={conference} conferenceId={params.conferenceId} />
      ) : (
        <div className="university-detail-empty" role="status">
          <h2>Conference details are unavailable.</h2>
          <p>This record may no longer be active or accessible to your university.</p>
        </div>
      )}
      <div className="university-book-workflow-actions">
        <Link className="university-editorial-link" href={base}>Back to book</Link>
      </div>
    </div>
  );
}
