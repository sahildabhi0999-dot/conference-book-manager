"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { ADMIN_SESSION_KEY, apiRequest, errorMessage } from "../lib/admin-api";
import { Button } from "@/components/ui/button";
import { Disclosure } from "@/components/ui/disclosure";

type Counts = Record<"create" | "update" | "deactivate" | "reactivate" | "unchanged" | "kept_inactive" | "invalid" | "unmatched", number>;
type Item = { university: string; external_id: string | null; title?: string; year?: number; reason?: string; changes?: Record<string, [unknown, unknown]> };
type Run = { id: string; status: string; counts: Partial<Counts>; error: string | null; started_at: string | null; finished_at: string | null };
type SourceStatus = { configured: boolean; url_configured: boolean; query_configured: boolean; source_system: string; recent_runs: Run[] };
type Preview = {
  source_system: string;
  rows_read: number;
  counts: Counts;
  create: Item[];
  update: Item[];
  deactivate: Item[];
  reactivate: Item[];
  kept_inactive: Item[];
  invalid: (Item & { row: number; problems: string[] })[];
  unmatched_keys: Record<string, number>;
  warnings: string[];
  plan_hash: string;
  can_sync: boolean;
};

const LABELS: [keyof Counts, string][] = [
  ["create", "New"],
  ["update", "Changed"],
  ["deactivate", "Deactivated"],
  ["reactivate", "Re-activated"],
  ["unchanged", "Unchanged"],
  ["kept_inactive", "Kept hidden"],
  ["invalid", "Invalid rows"],
  ["unmatched", "No matching university"],
];

const REASONS: Record<string, string> = {
  missing_from_source: "no longer in the source",
  inactive_in_source: "inactive in the source",
};

function describe(item: Item): string {
  const name = `${item.title ?? item.external_id ?? "(no id)"}${item.year ? ` (${item.year})` : ""} · ${item.university}`;
  if (item.changes) return `${name}: ${Object.entries(item.changes).map(([field, [from, to]]) => `${field} “${from}” → “${to}”`).join(", ")}`;
  if (item.reason) return `${name}: ${REASONS[item.reason] ?? item.reason}`;
  return name;
}

/** Platform-admin panel: preview the external conference source, then apply exactly that plan. */
export function ConferenceSourcePanel({ onSynced }: { onSynced: () => void }) {
  const [status, setStatus] = useState<SourceStatus | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [busy, setBusy] = useState<"" | "preview" | "sync">("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const resultRef = useRef<HTMLDivElement>(null);
  const token = () => window.sessionStorage.getItem(ADMIN_SESSION_KEY) ?? "";

  const loadStatus = useCallback(async () => {
    try {
      setStatus(await apiRequest<SourceStatus>("/platform-admin/conference-source", {}, token()));
    } catch (failure) {
      setError(errorMessage(failure));
    }
  }, []);

  useEffect(() => {
    void loadStatus();
  }, [loadStatus]);

  // Move keyboard and screen-reader focus to the result once it is on screen.
  useEffect(() => {
    if (preview) resultRef.current?.focus();
  }, [preview]);

  async function runPreview() {
    setBusy("preview");
    setError("");
    setNotice("");
    setPreview(null);
    try {
      setPreview(await apiRequest<Preview>("/platform-admin/conference-source/preview", { method: "POST" }, token()));
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setBusy("");
    }
  }

  async function runSync() {
    if (!preview) return;
    setBusy("sync");
    setError("");
    try {
      const run = await apiRequest<Run>("/platform-admin/conference-source/sync", { method: "POST", body: JSON.stringify({ plan_hash: preview.plan_hash }) }, token());
      const c = run.counts;
      setNotice(`Sync finished: ${c.create ?? 0} new, ${c.update ?? 0} changed, ${c.deactivate ?? 0} deactivated, ${c.reactivate ?? 0} re-activated. Nothing was deleted.`);
      setPreview(null);
      onSynced();
      await loadStatus();
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setBusy("");
    }
  }

  if (!status && !error) return null;
  const lastRun = status?.recent_runs[0];

  return (
    <section aria-labelledby="source-title" className="form-panel source-panel">
      <div className="section-heading">
        <div>
          <p className="eyebrow">Conference source · {status?.source_system ?? "—"}</p>
          <h2 id="source-title">Import from the conference database</h2>
        </div>
        {status?.configured && (
          <Button
            variant="outline"
            loading={busy === "preview"}
            disabled={Boolean(busy)}
            onClick={() => void runPreview()}
            type="button"
            className="button">
            {busy === "preview" ? "Reading source…" : "Preview sync"}
          </Button>
        )}
      </div>

      {status && !status.configured ? (
        <p className="field-hint source-text">
          Not connected. Conferences are managed by hand below. To connect, set CONFERENCE_SOURCE_URL and CONFERENCE_SOURCE_QUERY on the server (see
          docs/CONFERENCE_SOURCE.md).
        </p>
      ) : (
        <p className="field-hint source-text">
          Read-only. Preview first; Sync applies exactly the previewed plan. Conferences are never deleted, and ones added by hand are never changed.
          {lastRun && ` Last sync: ${lastRun.status} on ${lastRun.finished_at ? new Date(lastRun.finished_at).toLocaleString() : "—"}.`}
        </p>
      )}

      <div aria-live="polite" role="status">
        {notice && <div className="notice">{notice}</div>}
      </div>
      {error && (
        <div className="error-panel" role="alert">
          {error}
        </div>
      )}

      {preview && (
        <div aria-labelledby="source-preview-title" className="source-preview" ref={resultRef} role="region" tabIndex={-1}>
          <h3 id="source-preview-title">
            Preview: {preview.rows_read} row{preview.rows_read === 1 ? "" : "s"} read
          </h3>
          <dl className="source-counts">
            {LABELS.map(([key, label]) => (
              <div key={key}>
                <dt>{label}</dt>
                <dd>{preview.counts[key]}</dd>
              </div>
            ))}
          </dl>
          {preview.warnings.map((warning) => (
            <p className="source-warning" key={warning}>
              {warning}
            </p>
          ))}
          {(["create", "update", "deactivate", "reactivate", "kept_inactive"] as const).map((key) =>
            preview[key].length ? (
              <Disclosure key={key} label={<>{LABELS.find(([name]) => name === key)?.[1]} ({preview.counts[key]})</>}>
                <ul>
                  {preview[key].map((item, index) => (
                    <li key={index}>{describe(item)}</li>
                  ))}
                </ul>
              </Disclosure>
            ) : null,
          )}
          {preview.invalid.length > 0 && (
            <Disclosure label={<>Invalid rows ({preview.counts.invalid})</>}>
              <ul>
                {preview.invalid.map((item) => (
                  <li key={item.row}>
                    Row {item.row} ({item.external_id ?? "no id"}): {item.problems.join("; ")}
                  </li>
                ))}
              </ul>
            </Disclosure>
          )}
          {Object.keys(preview.unmatched_keys).length > 0 && (
            <Disclosure label={<>Unmatched university keys ({preview.counts.unmatched})</>}>
              <ul>
                {Object.entries(preview.unmatched_keys).map(([key, count]) => (
                  <li key={key}>
                    {key}: {count} row{count === 1 ? "" : "s"}
                  </li>
                ))}
              </ul>
            </Disclosure>
          )}
          <div className="form-actions">
            <Button
              variant="default"
              loading={busy === "sync"}
              disabled={!preview.can_sync || Boolean(busy)}
              onClick={() => void runSync()}
              type="button"
              className="button button-primary">
              {busy === "sync" ? "Syncing…" : "Sync now"}
            </Button>
            {!preview.can_sync && <span className="field-hint">Nothing to apply.</span>}
          </div>
        </div>
      )}
    </section>
  );
}
