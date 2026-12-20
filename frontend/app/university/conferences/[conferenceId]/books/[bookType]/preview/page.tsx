"use client";
import { notFound, useParams } from "next/navigation";
import { BookPreview } from "../../../../../../../components/book-preview";
import { PosterBookPreview } from "../../../../../../../components/poster-book-preview";
import { useUniversityConference } from "../../../../../../../lib/use-university-conference";
import { Loading } from "@/components/ui/loading";

function PosterPreviewPage({ conferenceId }: { conferenceId: string }) {
  const { conference, loading, error } = useUniversityConference(conferenceId);
  return (
    <div className="university-book-workflow">
      {loading ? (
        <div className="loading-panel" aria-live="polite"><Loading inline label="Loading conference details" /></div>
      ) : error ? (
        <div className="error-panel" role="alert">{error}</div>
      ) : conference ? (
        <PosterBookPreview conference={conference} conferenceId={conferenceId} />
      ) : null}
    </div>
  );
}

export default function Page() {
  const p = useParams<{ conferenceId: string; bookType: string }>();
  if (p.bookType === "poster") return <PosterPreviewPage conferenceId={p.conferenceId} />;
  if (p.bookType !== "research-paper") notFound();
  return <BookPreview conferenceId={p.conferenceId} bookType={p.bookType} />;
}
