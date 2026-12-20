"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  ACTIVE_JOB_STATUSES,
  ApiError,
  cancelGenerationJob,
  getGenerationJob,
  listGenerationJobs,
  SESSION_KEY,
  startGenerationJob,
  type GenerateOptions,
  type GenerationJob,
} from "./admin-api";

const POLL_MS = 1000;

export function isActive(job: GenerationJob | null): boolean {
  return Boolean(job && (ACTIVE_JOB_STATUSES as readonly string[]).includes(job.status));
}

/**
 * Starts and follows a background book-generation job.
 *
 * - On mount it picks up a job that is already queued or running (for example after a page
 *   reload, or one started by a colleague), so progress is never lost.
 * - While the job is active it polls once a second; `onFinished` runs once when it ends.
 * - Starting while a job is already active adopts that job instead of failing.
 */
export function useGenerationJob(
  conferenceId: string,
  bookType: "poster" | "research-paper",
  onFinished: (job: GenerationJob) => void,
) {
  const [job, setJob] = useState<GenerationJob | null>(null);
  const [error, setError] = useState("");
  const [starting, setStarting] = useState(false);
  const finishedRef = useRef(onFinished);
  finishedRef.current = onFinished;
  const reportedRef = useRef<string | null>(null);

  // Pick up an active job when the page opens.
  useEffect(() => {
    const token = window.sessionStorage.getItem(SESSION_KEY);
    if (!token) return;
    let alive = true;
    listGenerationJobs(conferenceId, bookType, token, 1)
      .then((jobs) => {
        if (alive && jobs[0] && isActive(jobs[0])) setJob(jobs[0]);
      })
      .catch(() => {
        /* the page still works without it; the next start will report problems */
      });
    return () => {
      alive = false;
    };
  }, [conferenceId, bookType]);

  // Poll while active; report the end exactly once.
  useEffect(() => {
    if (!job) return;
    if (!isActive(job)) {
      if (reportedRef.current !== job.id) {
        reportedRef.current = job.id;
        finishedRef.current(job);
      }
      return;
    }
    const token = window.sessionStorage.getItem(SESSION_KEY);
    if (!token) return;
    const timer = window.setTimeout(() => {
      getGenerationJob(conferenceId, job.id, token)
        .then(setJob)
        .catch((failure: unknown) => setError(failure instanceof Error ? failure.message : "The job status could not be read."));
    }, POLL_MS);
    return () => window.clearTimeout(timer);
  }, [conferenceId, job]);

  const start = useCallback(
    async (options: GenerateOptions) => {
      const token = window.sessionStorage.getItem(SESSION_KEY);
      if (!token || starting || isActive(job)) return;
      setStarting(true);
      setError("");
      try {
        setJob(await startGenerationJob(conferenceId, bookType, options, token));
      } catch (failure: unknown) {
        const existing =
          failure instanceof ApiError && failure.status === 409
            ? ((failure.payload as { detail?: { job?: GenerationJob } } | undefined)?.detail?.job ?? null)
            : null;
        if (existing) setJob(existing);
        else setError(failure instanceof Error ? failure.message : "The book could not be started.");
      } finally {
        setStarting(false);
      }
    },
    [bookType, conferenceId, job, starting],
  );

  const cancel = useCallback(async () => {
    const token = window.sessionStorage.getItem(SESSION_KEY);
    if (!token || !job || !isActive(job)) return;
    try {
      setJob(await cancelGenerationJob(conferenceId, job.id, token));
    } catch (failure: unknown) {
      setError(failure instanceof Error ? failure.message : "The job could not be cancelled.");
    }
  }, [conferenceId, job]);

  return { job, active: isActive(job), starting, error, start, cancel };
}
