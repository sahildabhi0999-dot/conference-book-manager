"use client";

import { notFound, useParams } from "next/navigation";
import { PaperReview } from "../../../../../../../../../components/paper-review";
import { useUniversityConference } from "../../../../../../../../../lib/use-university-conference";
import { Loading } from "@/components/ui/loading";

export default function UniversityPaperReviewPage() {
  const params = useParams<{ conferenceId: string; bookType: string; paperId: string }>();
  if (params.bookType !== "research-paper") notFound();

  const { conference, loading, error } = useUniversityConference(params.conferenceId);
  if (loading) return <p className="loading-panel" aria-live="polite"><Loading inline label="Loading conference details" /></p>;
  if (error) return <p className="error-panel" role="alert">{error}</p>;
  if (!conference) {
    return (
      <section className="university-detail-empty" role="status">
        <h2>Conference details are unavailable.</h2>
        <p>This record may no longer be active or accessible to your university.</p>
      </section>
    );
  }

  return (
    <PaperReview
      conference={conference}
      conferenceId={params.conferenceId}
      paperId={params.paperId}
    />
  );
}
