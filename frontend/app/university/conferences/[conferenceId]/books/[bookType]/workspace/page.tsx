"use client";

import { notFound, useParams } from "next/navigation";
import { BookWorkspace } from "../../../../../../../components/book-workspace";
import { useUniversityConference } from "../../../../../../../lib/use-university-conference";
import { Loading } from "@/components/ui/loading";

export default function UniversityBookWorkspacePage() {
  const params = useParams<{ conferenceId: string; bookType: string }>();
  const { conference, loading, error } = useUniversityConference(params.conferenceId);
  if (params.bookType !== "research-paper") notFound();

  return (
    <div>
      {loading ? (
        <div className="loading-panel" aria-live="polite"><Loading inline label="Loading conference details" /></div>
      ) : error ? (
        <div className="error-panel" role="alert">{error}</div>
      ) : conference ? (
        <BookWorkspace conference={conference} />
      ) : (
        <div className="university-detail-empty" role="status">
          <h2>Conference details are unavailable.</h2>
          <p>This record may no longer be active or accessible to your university.</p>
        </div>
      )}
    </div>
  );
}
