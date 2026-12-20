"use client";

import { notFound, useParams } from "next/navigation";
import { FrontMatter } from "../../../../../../../components/front-matter";
import { useUniversityConference } from "../../../../../../../lib/use-university-conference";
import { Loading } from "@/components/ui/loading";

export default function UniversityFrontMatterPage() {
  const params = useParams<{ conferenceId: string; bookType: string }>();
  const conferenceId = params.conferenceId;
  const bookType = params.bookType;
  const { conference, loading, error } = useUniversityConference(conferenceId);

  if (bookType !== "research-paper" && bookType !== "poster") {
    notFound();
  }

  return (
    <div>
      {loading ? (
        <div className="loading-panel" aria-live="polite"><Loading inline label="Loading conference details" /></div>
      ) : error ? (
        <div className="error-panel" role="alert">{error}</div>
      ) : conference ? (
        <FrontMatter
          bookType={bookType}
          conference={conference}
          conferenceId={conferenceId}
        />
      ) : (
        <div className="university-detail-empty" role="status">
          <h2>Conference details are unavailable.</h2>
          <p>This record may no longer be active or accessible to your university.</p>
        </div>
      )}
    </div>
  );
}

