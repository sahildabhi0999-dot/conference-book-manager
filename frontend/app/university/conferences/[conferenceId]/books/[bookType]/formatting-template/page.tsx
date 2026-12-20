"use client";

import { notFound, useParams } from "next/navigation";
import { FormattingTemplate } from "../../../../../../../components/formatting-template";
import { useUniversityConference } from "../../../../../../../lib/use-university-conference";
import { Loading } from "@/components/ui/loading";

export default function FormattingTemplatePage() {
  const params = useParams<{ conferenceId: string; bookType: string }>();
  const { conference, loading, error } = useUniversityConference(params.conferenceId);
  if (params.bookType !== "research-paper" && params.bookType !== "poster") notFound();
  const bookType = params.bookType;
  if (loading) return <div className="loading-panel"><Loading inline label="Loading conference details" /></div>;
  if (error || !conference) return <div className="error-panel" role="alert">{error || "Conference details are unavailable."}</div>;
  return (
    <>
      <FormattingTemplate bookType={bookType} conference={conference} conferenceId={params.conferenceId} />
    </>
  );
}
