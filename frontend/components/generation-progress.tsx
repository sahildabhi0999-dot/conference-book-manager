"use client";

import type { GenerationJob } from "../lib/admin-api";
import { Button } from "@/components/ui/button";

const LABELS: Record<string, string> = {
  queued: "Waiting to start…",
  running: "Building the PDF…",
};

/** Accessible progress display for an active background generation job. */
export function GenerationProgress({
  job,
  canCancel,
  onCancel,
}: {
  job: GenerationJob;
  canCancel: boolean;
  onCancel: () => void;
}) {
  const percent = job.progress.percent;
  const label = job.cancel_requested ? "Cancelling…" : (LABELS[job.status] ?? job.status);
  const detail = job.progress.total ? `${percent}% (${job.progress.done} of ${job.progress.total} steps)` : "";
  return (
    <div className="generation-progress" role="status" aria-live="polite">
      <div className="generation-progress-row">
        <span>
          {label} {detail}
        </span>
        {canCancel && (
          <Button
            variant="outline"
            size="sm"
            disabled={job.cancel_requested}
            onClick={onCancel}
            type="button"
            className="generation-progress-cancel">
            Cancel
          </Button>
        )}
      </div>
      <div
        aria-label="PDF generation progress"
        aria-valuemax={100}
        aria-valuemin={0}
        aria-valuenow={percent}
        className="generation-progress-bar"
        role="progressbar"
      >
        <span style={{ width: `${Math.max(2, percent)}%` }} />
      </div>
      <p className="generation-progress-note">You can leave this page; the book keeps building and appears under the saved PDFs.</p>
    </div>
  );
}
