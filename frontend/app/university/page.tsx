"use client";

import Link from "next/link";
import { ChangeEvent, useEffect, useMemo, useState } from "react";
import { apiRequest, Conference, errorMessage, UNIVERSITY_SESSION_KEY } from "../../lib/admin-api";
import { roleLabel } from "../../lib/roles";
import { useUniversityIdentity } from "../../lib/university-identity";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { Loading, LoadingDots } from "@/components/ui/loading";
import { Table, TableBody, TableCaption, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useViewMode, ViewToggle } from "@/components/ui/view-toggle";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";

type SortOption = "newest" | "title" | "status";

const sortLabels: Record<SortOption, string> = {
  newest: "Newest first",
  title: "Title, A to Z",
  status: "Book status",
};

export default function UniversityDashboardPage() {
  const { user } = useUniversityIdentity();
  const [conferences, setConferences] = useState<Conference[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [query, setQuery] = useState("");
  const [view, setView] = useViewMode("conferences", "grid");
  const [year, setYear] = useState("");
  const [sort, setSort] = useState<SortOption>("newest");

  useEffect(() => {
    let active = true;
    const token = window.sessionStorage.getItem(UNIVERSITY_SESSION_KEY);
    if (!token) return;

    apiRequest<Conference[]>("/conferences", {}, token)
      .then((items) => {
        if (active) setConferences(items);
      })
      .catch((requestError: unknown) => {
        if (active) setError(errorMessage(requestError));
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
    };
  }, []);

  const years = useMemo(
    () => [...new Set(conferences.map((conference) => conference.year))].sort((a, b) => b - a),
    [conferences],
  );

  const sourceSystems = useMemo(
    () => [...new Set(conferences.flatMap((conference) => conference.source_system ? [conference.source_system] : []))],
    [conferences],
  );

  const filteredConferences = useMemo(() => {
    const normalizedQuery = query.trim().toLowerCase();
    return conferences
      .filter(
        (conference) =>
          (!year || String(conference.year) === year) &&
          (!normalizedQuery ||
            [
              conference.title,
              conference.organization,
              conference.location,
              conference.dates,
              conference.source_system,
              conference.source_external_id,
            ].some((value) => value?.toLowerCase().includes(normalizedQuery))),
      )
      .sort((a, b) => {
        if (sort === "title") {
          return a.title.localeCompare(b.title);
        }
        if (sort === "status") {
          const statusA = a.is_active ? 1 : 0;
          const statusB = b.is_active ? 1 : 0;
          return statusB - statusA || b.year - a.year || a.title.localeCompare(b.title);
        }
        return b.year - a.year || a.title.localeCompare(b.title);
      });
  }, [conferences, query, sort, year]);

  function updateYear(event: ChangeEvent<HTMLSelectElement>) {
    setYear(event.target.value);
  }

  const activeCount = conferences.filter((conference) => conference.is_active).length;
  const latestYear = years[0];
  const organizationName = user.university_name || "Your conferences";

  return (
    <div className="dash">
      <section className="dash-hero" aria-labelledby="university-dashboard-heading">
        <div className="dash-hero-copy">
          <p className="dash-kicker">Proceedings workspace</p>
          <h1 id="university-dashboard-heading">{organizationName}</h1>
          <p className="dash-lede">
            Choose a conference to prepare its Research Paper Book and Poster Book: import papers, arrange them, check the
            front matter and create the print-ready PDF.
          </p>
        </div>
        <dl className="dash-stats">
          <div>
            <dt>Conferences</dt>
            <dd>{loading ? <LoadingDots /> : conferences.length}</dd>
          </div>
          <div>
            <dt>In progress</dt>
            <dd>{loading ? <LoadingDots /> : activeCount}</dd>
          </div>
          <div>
            <dt>Latest year</dt>
            <dd>{loading ? <LoadingDots /> : latestYear ?? "—"}</dd>
          </div>
          <div>
            <dt>Your role</dt>
            <dd>{roleLabel(user.role)}</dd>
          </div>
        </dl>
      </section>

      <section className="dash-toolbar" aria-label="Conference filters">
        <Label className="dash-field dash-search" htmlFor="q">
          <span>Search</span>
          <Input
            autoComplete="off"
            id="q"
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Title, organization or venue"
            type="search"
            value={query}
          />
        </Label>
        <Label className="dash-field" htmlFor="yr">
          <span>Year</span>
          <NativeSelect id="yr" onChange={updateYear} value={year}>
            <option value="">All years</option>
            {years.map((availableYear) => (
              <option key={availableYear} value={availableYear}>{availableYear}</option>
            ))}
          </NativeSelect>
        </Label>
        <Label className="dash-field" htmlFor="sort">
          <span>Sort by</span>
          <NativeSelect id="sort" onChange={(event) => setSort(event.target.value as SortOption)} value={sort}>
            <option value="newest">Newest first</option>
            <option value="title">Title, A to Z</option>
            <option value="status">Book status</option>
          </NativeSelect>
        </Label>
        <ViewToggle label="Show conferences as" onChange={setView} value={view} />
        <p className="dash-count" aria-live="polite">
          <strong id="count">
            {loading
              ? "Loading conferences"
              : `${filteredConferences.length} ${filteredConferences.length === 1 ? "conference" : "conferences"}`}
          </strong>
          <span id="sortnote">{sortLabels[sort]}</span>
        </p>
      </section>

      <p className="dash-source">
        <span aria-hidden="true" className="dash-source-dot" />
        {sourceSystems.length > 0
          ? `From ${sourceSystems.join(", ")}. `
          : ""}
        Conference details are maintained in your conference database or by the platform team, not here.
      </p>
      <p className="dash-table-row">
        <Link className="dash-table-link" href="/university/conferences">
          See all conferences as a table
        </Link>
      </p>

      <section aria-label="Available conferences">
        {loading ? (
          <div className="loading-panel dash-state" aria-live="polite"><Loading inline label="Preparing your conference collection" /></div>
        ) : error ? (
          <div className="error-panel dash-state" role="alert">{error}</div>
        ) : filteredConferences.length === 0 ? (
          <div className="dash-empty" role="status">
            <h2>{conferences.length === 0 ? "No conferences are available yet" : "No conference matches your search"}</h2>
            <p>{conferences.length === 0 ? "When conference records are available to your organization, they will appear here." : "Try another title, venue or year."}</p>
          </div>
        ) : view === "list" ? (
          <div className="table-panel dash-list" id="rows">
            <div className="table-scroll">
              <Table>
                <TableCaption className="visually-hidden">Conferences you can open</TableCaption>
                <TableHeader>
                  <TableRow>
                    <TableHead scope="col">Conference</TableHead>
                    <TableHead scope="col">Year</TableHead>
                    <TableHead scope="col">Organization and venue</TableHead>
                    <TableHead scope="col">Status</TableHead>
                    <TableHead scope="col">
                      <span className="visually-hidden">Open</span>
                    </TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {filteredConferences.map((conference) => {
                    const booksUrl = `/university/conferences/${encodeURIComponent(conference.id)}/books`;
                    const organization = conference.organization || conference.source_system;
                    const venueAndDates = [conference.location, conference.dates].filter(Boolean).join(", ");
                    return (
                      <TableRow key={conference.id}>
                        <TableCell className="primary-cell">
                          <Link className="dash-list-title" href={booksUrl}>
                            {conference.title}
                          </Link>
                        </TableCell>
                        <TableCell>{conference.year}</TableCell>
                        <TableCell>{[organization, venueAndDates].filter(Boolean).join(" · ") || "—"}</TableCell>
                        <TableCell>
                          <span className={`dash-status${conference.is_active ? "" : " dash-status-archived"}`}>{conference.is_active ? "In progress" : "Archived"}</span>
                        </TableCell>
                        <TableCell className="row-actions">
                          <Button asChild size="sm" variant="outline">
                            <Link aria-label={`Choose a book for ${conference.title}`} href={booksUrl}>
                              Choose a book
                            </Link>
                          </Button>
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </div>
          </div>
        ) : (
          <div className="dash-grid" id="rows">
            {filteredConferences.map((conference, index) => {
              const booksUrl = `/university/conferences/${encodeURIComponent(conference.id)}/books`;
              const organization = conference.organization || conference.source_system;
              const venueAndDates = [conference.location, conference.dates].filter(Boolean).join(", ");

              return (
                <article className="dash-card" key={conference.id}>
                  <Link className="university-book-cover-link dash-cover" href={booksUrl}>
                    {/* The cover's own text names the link, so speech and voice control match what is shown. */}
                    <div className={`university-book-cover cover university-book-cover-${index % 3}`}>
                      <span className="university-book-cover-kicker">Proceedings</span>
                      <span className="university-book-cover-title">{conference.title}</span>
                      <span className="university-book-cover-footer">
                        <strong>{conference.year}</strong>
                        <span>{organization || "Proceedings volume"}</span>
                      </span>
                    </div>
                  </Link>
                  <div className="dash-card-body">
                    <div className="dash-card-meta">
                      <span className="dash-year">{conference.year}</span>
                      <span className={`dash-status${conference.is_active ? "" : " dash-status-archived"}`}>
                        {conference.is_active ? "In progress" : "Archived"}
                      </span>
                    </div>
                    <h2>{conference.title}</h2>
                    <p className="dash-caption">
                      {[organization, venueAndDates].filter(Boolean).join(" · ") ||
                        (conference.source_external_id ? `Source ID ${conference.source_external_id}` : "Conference record ready")}
                    </p>
                    <div className="dash-card-foot">
                      <span>
                        Your access: <b>{roleLabel(user.role)}</b>
                      </span>
                      <Button asChild size="sm">
                        <Link className="dash-open" href={booksUrl}>
                          Choose a book
                        </Link>
                      </Button>
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
        )}
        {!loading && !error && <p className="dash-endnote" id="endnote">Missing a conference? It has to be added to the conference database or by the platform team first.</p>}
      </section>
    </div>
  );
}
