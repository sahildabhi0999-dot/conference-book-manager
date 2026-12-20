"use client";

import { useEffect, useState } from "react";
import { apiRequest, Conference, errorMessage, UNIVERSITY_SESSION_KEY } from "./admin-api";

// Every page of a book shows the same conference twice (the book bar and the page itself), and moving
// between pages asks for it again. Requests for the same conference share one call, and the last answer
// is shown at once on the next page while a fresh copy loads, so switching pages has no loading flash.
const latest = new Map<string, Conference>();
const pending = new Map<string, Promise<Conference>>();

function fetchConference(conferenceId: string, token: string): Promise<Conference> {
  const running = pending.get(conferenceId);
  if (running) return running;
  const request = apiRequest<Conference>(`/conferences/${encodeURIComponent(conferenceId)}`, {}, token)
    .then((item) => {
      latest.set(conferenceId, item);
      return item;
    })
    .finally(() => pending.delete(conferenceId));
  pending.set(conferenceId, request);
  return request;
}

/** Drops remembered conferences: called when the university session ends, so the next account starts clean. */
export function forgetUniversityConferences(): void {
  latest.clear();
  pending.clear();
}

export function useUniversityConference(conferenceId: string) {
  const [conference, setConference] = useState<Conference | null>(() => latest.get(conferenceId) ?? null);
  const [loading, setLoading] = useState(() => !latest.has(conferenceId));
  const [error, setError] = useState("");

  useEffect(() => {
    let active = true;
    const known = latest.get(conferenceId) ?? null;
    setConference(known);
    setLoading(!known);
    setError("");

    const token = window.sessionStorage.getItem(UNIVERSITY_SESSION_KEY);
    if (!token) {
      setConference(null);
      setError("Your university session is unavailable. Sign in again to continue.");
      setLoading(false);
      return () => {
        active = false;
      };
    }

    fetchConference(conferenceId, token)
      .then((item) => {
        if (active) setConference(item);
      })
      .catch((requestError: unknown) => {
        if (!active) return;
        setConference(null);
        setError(errorMessage(requestError));
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
    };
  }, [conferenceId]);

  return { conference, loading, error };
}
