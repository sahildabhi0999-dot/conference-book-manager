"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { apiRequest, Conference, errorMessage, listRegistrationRequests, University } from "../../../lib/admin-api";
import StatusPill from "../../../components/status-pill";
import { Loading } from "@/components/ui/loading";

export default function DashboardPage() {
  const [universities, setUniversities] = useState<University[]>([]);
  const [conferences, setConferences] = useState<Conference[]>([]);
  const [pendingRequests, setPendingRequests] = useState<number | null | undefined>(undefined);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  useEffect(() => {
    const token = window.sessionStorage.getItem("cbm.admin.session");
    if (!token) return;
    Promise.all([
      apiRequest<University[]>("/platform-admin/universities", {}, token),
      apiRequest<Conference[]>("/platform-admin/conferences", {}, token),
    ])
      .then(([universityRows, conferenceRows]) => {
        setUniversities(universityRows);
        setConferences(conferenceRows);
      })
      .catch((requestError: unknown) => setError(errorMessage(requestError)))
      .finally(() => setLoading(false));
    // The request count is extra: if it cannot be loaded, the card says so and the rest still works.
    listRegistrationRequests(token, "pending")
      .then((rows) => setPendingRequests(rows.length))
      .catch(() => setPendingRequests(null));
  }, []);

  return (
    <div className="content-wrap">
      <div className="page-heading">
        <div>
          <p className="eyebrow">Administration</p>
          <h1>Overview</h1>
          <p className="page-lede">A clear view of universities and conference records across the platform.</p>
        </div>
      </div>

      {loading ? (
        <div className="loading-panel" aria-live="polite"><Loading inline label="Loading platform summary" /></div>
      ) : error ? (
        <div className="error-panel" role="alert">{error}</div>
      ) : (
        <>
          <section className="summary-grid" aria-label="Platform summary">
            <article className="summary-card">
              <span className="eyebrow">Universities</span>
              <strong>{universities.length}</strong>
              <span className="summary-note">{universities.filter((item) => item.is_active).length} active</span>
            </article>
            <article className="summary-card">
              <span className="eyebrow">Conferences</span>
              <strong>{conferences.length}</strong>
              <span className="summary-note">{conferences.filter((item) => item.is_active).length} active</span>
            </article>
            <article className={`summary-card${pendingRequests ? " summary-card-attention" : ""}`}>
              <span className="eyebrow">Access requests</span>
              <strong>{typeof pendingRequests === "number" ? pendingRequests : "–"}</strong>
              <span className="summary-note">
                {pendingRequests === undefined ? (
                  <Loading inline label="Counting pending requests" />
                ) : pendingRequests === null ? (
                  "Could not load pending requests"
                ) : (
                  <Link className="text-link" href="/admin/registrations">
                    {pendingRequests === 1 ? "1 request waiting for review" : `${pendingRequests} requests waiting for review`}
                  </Link>
                )}
              </span>
            </article>
          </section>

          <section className="dashboard-sections">
            <article className="dashboard-panel">
              <div className="section-heading">
                <div>
                  <p className="eyebrow">Institutions</p>
                  <h2>Universities</h2>
                </div>
                <Link className="text-link" href="/admin/universities">View all</Link>
              </div>
              {universities.length === 0 ? (
                <p className="empty-inline">No universities have been added yet.</p>
              ) : (
                <ul className="compact-list">
                  {universities.slice(0, 5).map((university) => (
                    <li key={university.id}>
                      <span>{university.name}<small>{university.slug}</small></span>
                      <StatusPill active={university.is_active} />
                    </li>
                  ))}
                </ul>
              )}
            </article>
            <article className="dashboard-panel">
              <div className="section-heading">
                <div>
                  <p className="eyebrow">Records</p>
                  <h2>Conferences</h2>
                </div>
                <Link className="text-link" href="/admin/conferences">View all</Link>
              </div>
              {conferences.length === 0 ? (
                <p className="empty-inline">No conferences have been added yet.</p>
              ) : (
                <ul className="compact-list">
                  {conferences.slice(0, 5).map((conference) => (
                    <li key={conference.id}>
                      <span>{conference.title}<small>{conference.year}</small></span>
                      <StatusPill active={conference.is_active} />
                    </li>
                  ))}
                </ul>
              )}
            </article>
          </section>
        </>
      )}
    </div>
  );
}
