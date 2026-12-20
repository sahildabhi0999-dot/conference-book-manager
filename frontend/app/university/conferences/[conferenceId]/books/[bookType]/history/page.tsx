"use client";

import Link from "next/link";
import { notFound, useParams } from "next/navigation";
import { HistoryView } from "../../../../../../../components/history-view";

export default function HistoryPage() {
  const params = useParams<{ conferenceId: string; bookType: string }>();
  if (params.bookType !== "research-paper" && params.bookType !== "poster") notFound();
  const base = `/university/conferences/${encodeURIComponent(params.conferenceId)}/books/${params.bookType}`;
  return (
    <div className="university-book-workflow">
      <p className="eyebrow">{params.bookType === "poster" ? "Poster Book" : "Research Paper Book"}</p>
      <h1>Version history</h1>
      <div className="university-book-workflow-rule" />
      <HistoryView conferenceId={params.conferenceId} bookType={params.bookType} />
      <div className="university-book-workflow-actions">
        <Link className="university-editorial-link" href={base}>Back to book</Link>
      </div>
    </div>
  );
}
