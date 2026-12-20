"use client";

import { FormEvent, useCallback, useEffect, useMemo, useState } from "react";
import {
  apiRequest,
  Conference,
  errorMessage,
  fieldErrors,
  University,
} from "../../../../lib/admin-api";
import StatusPill from "../../../../components/status-pill";
import { ConferenceSourcePanel } from "../../../../components/conference-source-panel";
import { Button } from "@/components/ui/button";
import { SaveButton } from "@/components/ui/confirm";
import { NativeSelect } from "@/components/ui/native-select";
import { Input } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Loading } from "@/components/ui/loading";
import { Label } from "@/components/ui/label";

type ConferenceFields = {
  university_id: string;
  title: string;
  year: string;
  source_system: string;
  source_external_id: string;
  is_active: boolean;
};

const blankFields = (universityId = ""): ConferenceFields => ({
  university_id: universityId,
  title: "",
  year: new Date().getFullYear().toString(),
  source_system: "",
  source_external_id: "",
  is_active: true,
});

export default function ConferencesPage() {
  const [conferences, setConferences] = useState<Conference[]>([]);
  const [universities, setUniversities] = useState<University[]>([]);
  const [filterUniversity, setFilterUniversity] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [formError, setFormError] = useState("");
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [fields, setFields] = useState<ConferenceFields>(blankFields());
  const [editingId, setEditingId] = useState<string | null>(null);
  const [formOpen, setFormOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [selected, setSelected] = useState<Conference | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);

  const loadRecords = useCallback(async () => {
    const token = window.sessionStorage.getItem("cbm.admin.session");
    if (!token) return;
    setLoading(true);
    setError("");
    try {
      const universityPath = "/platform-admin/universities";
      const conferencePath = filterUniversity
        ? `/platform-admin/conferences?university_id=${encodeURIComponent(filterUniversity)}`
        : "/platform-admin/conferences";
      const [universityRows, conferenceRows] = await Promise.all([
        apiRequest<University[]>(universityPath, {}, token),
        apiRequest<Conference[]>(conferencePath, {}, token),
      ]);
      setUniversities(universityRows);
      setConferences(conferenceRows);
    } catch (requestError) {
      setError(errorMessage(requestError));
    } finally {
      setLoading(false);
    }
  }, [filterUniversity]);

  useEffect(() => {
    void loadRecords();
  }, [loadRecords]);

  const universityNames = useMemo(
    () => new Map(universities.map((university) => [university.id, university.name])),
    [universities],
  );

  function openCreateForm() {
    setEditingId(null);
    setFields(blankFields(filterUniversity));
    setErrors({});
    setFormError("");
    setFormOpen(true);
    setSelected(null);
  }

  function openEditForm(conference: Conference) {
    setEditingId(conference.id);
    setFields({
      university_id: conference.university_id,
      title: conference.title,
      year: conference.year.toString(),
      source_system: conference.source_system ?? "",
      source_external_id: conference.source_external_id ?? "",
      is_active: conference.is_active,
    });
    setErrors({});
    setFormError("");
    setFormOpen(true);
    setSelected(null);
  }

  async function showDetails(conferenceId: string) {
    const token = window.sessionStorage.getItem("cbm.admin.session");
    if (!token) return;
    setSelected(null);
    setDetailLoading(true);
    try {
      setSelected(
        await apiRequest<Conference>(
          `/platform-admin/conferences/${encodeURIComponent(conferenceId)}`,
          {},
          token,
        ),
      );
    } catch (requestError) {
      setError(errorMessage(requestError));
    } finally {
      setDetailLoading(false);
    }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const sourceSystem = fields.source_system.trim();
    const sourceId = fields.source_external_id.trim();
    if (Boolean(sourceSystem) !== Boolean(sourceId)) {
      setFormError("Enter both source fields, or leave both empty.");
      setErrors({});
      return;
    }
    const token = window.sessionStorage.getItem("cbm.admin.session");
    if (!token) {
      setFormError("Your session has expired. Sign in again to continue.");
      return;
    }
    setSaving(true);
    setFormError("");
    setErrors({});
    const payload = {
      university_id: fields.university_id,
      title: fields.title.trim(),
      year: Number(fields.year),
      source_system: sourceSystem || null,
      source_external_id: sourceId || null,
      is_active: fields.is_active,
    };
    try {
      const path = editingId
        ? `/platform-admin/conferences/${encodeURIComponent(editingId)}`
        : "/platform-admin/conferences";
      const saved = await apiRequest<Conference>(
        path,
        { method: editingId ? "PATCH" : "POST", body: JSON.stringify(payload) },
        token,
      );
      if (filterUniversity && saved.university_id !== filterUniversity) {
        setConferences((current) => current.filter((item) => item.id !== saved.id));
      } else {
        setConferences((current) =>
          editingId
            ? current.map((item) => (item.id === saved.id ? saved : item))
            : [...current, saved].sort((a, b) => b.year - a.year || a.title.localeCompare(b.title)),
        );
      }
      setFormOpen(false);
      setFields(blankFields(filterUniversity));
    } catch (requestError) {
      setFormError(errorMessage(requestError));
      setErrors(fieldErrors(requestError));
    } finally {
      setSaving(false);
    }
  }

  async function toggleStatus(conference: Conference) {
    const token = window.sessionStorage.getItem("cbm.admin.session");
    if (!token) return;
    setBusyId(conference.id);
    setError("");
    try {
      const updated = await apiRequest<Conference>(
        `/platform-admin/conferences/${encodeURIComponent(conference.id)}`,
        {
          method: "PATCH",
          body: JSON.stringify({ is_active: !conference.is_active }),
        },
        token,
      );
      setConferences((current) =>
        current.map((item) => (item.id === updated.id ? updated : item)),
      );
      if (selected?.id === updated.id) setSelected(updated);
    } catch (requestError) {
      setError(errorMessage(requestError));
    } finally {
      setBusyId(null);
    }
  }

  return (
    <div className="content-wrap">
      <div className="page-heading page-heading-actions">
        <div>
          <p className="eyebrow">Platform records</p>
          <h1>Conferences</h1>
          <p className="page-lede">Create and maintain conference records across institutions.</p>
        </div>
        <Button
          variant="default"
          onClick={openCreateForm}
          type="button"
          className="button button-primary">
          Add conference
        </Button>
      </div>

      {error && <div className="error-panel" role="alert">{error}</div>}

      <ConferenceSourcePanel onSynced={() => void loadRecords()} />

      <section className="filter-bar" aria-label="Conference filters">
        <Label className="field-label filter-field" htmlFor="university-filter">
          Filter by university
          <NativeSelect
            id="university-filter"
            onChange={(event) => setFilterUniversity(event.target.value)}
            value={filterUniversity}
          >
            <option value="">All universities</option>
            {universities.map((university) => (
              <option key={university.id} value={university.id}>{university.name}</option>
            ))}
          </NativeSelect>
        </Label>
        <span className="filter-count">{conferences.length} {conferences.length === 1 ? "record" : "records"}</span>
      </section>

      {formOpen && (
        <section className="form-panel" aria-labelledby="conference-form-title">
          <div className="section-heading">
            <div>
              <p className="eyebrow">{editingId ? "Update record" : "New record"}</p>
              <h2 id="conference-form-title">{editingId ? "Edit conference" : "Add a conference"}</h2>
            </div>
            <Button
              variant="link"
              size="sm"
              onClick={() => setFormOpen(false)}
              type="button"
              className="text-button">Cancel</Button>
          </div>
          {formError && <div className="form-error" role="alert">{formError}</div>}
          <form className="record-form" onSubmit={submit}>
            <Label className="field-label" htmlFor="conference-title">
              Conference title
              <Input
                aria-invalid={Boolean(errors.title)}
                id="conference-title"
                maxLength={500}
                minLength={1}
                onChange={(event) => setFields({ ...fields, title: event.target.value })}
                required
                value={fields.title}
              />
              {errors.title && <span className="field-error">{errors.title}</span>}
            </Label>
            <Label className="field-label" htmlFor="conference-year">
              Year
              <Input
                aria-invalid={Boolean(errors.year)}
                id="conference-year"
                max={9999}
                min={1000}
                onChange={(event) => setFields({ ...fields, year: event.target.value })}
                required
                type="number"
                value={fields.year}
              />
              {errors.year && <span className="field-error">{errors.year}</span>}
            </Label>
            <Label className="field-label" htmlFor="conference-university">
              University
              <NativeSelect
                aria-invalid={Boolean(errors.university_id)}
                id="conference-university"
                onChange={(event) => setFields({ ...fields, university_id: event.target.value })}
                required
                value={fields.university_id}
              >
                <option disabled value="">Choose a university</option>
                {universities.map((university) => (
                  <option key={university.id} value={university.id}>
                    {university.name}{university.is_active ? "" : " (inactive)"}
                  </option>
                ))}
              </NativeSelect>
              {errors.university_id && <span className="field-error">{errors.university_id}</span>}
            </Label>
            <div className="form-section-label">
              <span className="eyebrow">External source (optional)</span>
              <span className="field-hint">Provide both identifiers or leave both blank for a platform-managed record.</span>
            </div>
            <Label className="field-label" htmlFor="conference-source">
              Source system
              <Input
                aria-invalid={Boolean(errors.source_system)}
                id="conference-source"
                maxLength={100}
                onChange={(event) => setFields({ ...fields, source_system: event.target.value })}
                value={fields.source_system}
              />
              {errors.source_system && <span className="field-error">{errors.source_system}</span>}
            </Label>
            <Label className="field-label" htmlFor="conference-source-id">
              External ID
              <Input
                aria-invalid={Boolean(errors.source_external_id)}
                id="conference-source-id"
                maxLength={255}
                onChange={(event) => setFields({ ...fields, source_external_id: event.target.value })}
                value={fields.source_external_id}
              />
              {errors.source_external_id && <span className="field-error">{errors.source_external_id}</span>}
            </Label>
            <Label className="check-label">
              <Checkbox
                checked={fields.is_active}
                onCheckedChange={(value) => setFields({ ...fields, is_active: value === true })} />
              Active conference
            </Label>
            <div className="form-actions">
              <SaveButton
                className="button button-primary"
                confirmDescription={editingId ? "The changes to this conference will be saved." : "A new conference will be created with these details."}
                confirmLabel={editingId ? "Yes, save" : "Yes, create"}
                disabled={saving}
                loading={saving}
              >
                {saving ? "Saving…" : editingId ? "Save changes" : "Create conference"}
              </SaveButton>
              <Button
                variant="outline"
                onClick={() => setFormOpen(false)}
                type="button"
                className="button">Cancel</Button>
            </div>
          </form>
        </section>
      )}

      {selected && (
        <section className="detail-panel" aria-labelledby="conference-detail-title">
          <div className="section-heading">
            <div>
              <p className="eyebrow">Conference details</p>
              <h2 id="conference-detail-title">{selected.title}</h2>
            </div>
            <Button
              variant="link"
              size="sm"
              onClick={() => setSelected(null)}
              type="button"
              className="text-button">Close</Button>
          </div>
          <dl className="detail-grid">
            <div><dt>University</dt><dd>{universityNames.get(selected.university_id) ?? "Unknown university"}</dd></div>
            <div><dt>Year</dt><dd>{selected.year}</dd></div>
            <div><dt>Status</dt><dd><StatusPill active={selected.is_active} /></dd></div>
            <div><dt>Source system</dt><dd>{selected.source_system ?? "Platform-managed"}</dd></div>
            <div><dt>External ID</dt><dd>{selected.source_external_id ?? "—"}</dd></div>
            <div><dt>Record ID</dt><dd className="mono">{selected.id}</dd></div>
          </dl>
          <Button
            variant="outline"
            onClick={() => openEditForm(selected)}
            type="button"
            className="button">Edit conference</Button>
        </section>
      )}

      {detailLoading && <div className="loading-panel" aria-live="polite"><Loading inline label="Loading conference details" /></div>}

      <section className="table-panel" aria-label="Conference records">
        {loading ? (
          <div className="loading-panel" aria-live="polite"><Loading inline label="Loading conferences" /></div>
        ) : conferences.length === 0 ? (
          <div className="empty-state">
            <p className="eyebrow">No records</p>
            <h2>{filterUniversity ? "No conferences for this university." : "There are no conferences yet."}</h2>
            <p>Add a conference and assign it to an existing university.</p>
            <Button
              variant="default"
              onClick={openCreateForm}
              type="button"
              className="button button-primary">Add conference</Button>
          </div>
        ) : (
          <div className="table-scroll">
            <Table>
              <TableHeader>
                <TableRow><TableHead scope="col">Conference</TableHead><TableHead scope="col">University</TableHead><TableHead scope="col">Year</TableHead><TableHead scope="col">Status</TableHead><TableHead scope="col"><span className="visually-hidden">Actions</span></TableHead></TableRow>
              </TableHeader>
              <TableBody>
                {conferences.map((conference) => (
                  <TableRow key={conference.id}>
                    <TableCell className="primary-cell">{conference.title}<small className="table-sub">{conference.source_system ? `${conference.source_system} · ${conference.source_external_id}` : "Platform-managed"}</small></TableCell>
                    <TableCell>{universityNames.get(conference.university_id) ?? "Unknown university"}</TableCell>
                    <TableCell>{conference.year}</TableCell>
                    <TableCell><StatusPill active={conference.is_active} /></TableCell>
                    <TableCell className="row-actions">
                      <Button
                        variant="link"
                        size="sm"
                        onClick={() => void showDetails(conference.id)}
                        type="button"
                        className="text-button">View</Button>
                      <Button
                        variant="link"
                        size="sm"
                        onClick={() => openEditForm(conference)}
                        type="button"
                        className="text-button">Edit</Button>
                      <Button
                        variant="link"
                        size="sm"
                        loading={busyId === conference.id}
                        disabled={busyId === conference.id}
                        onClick={() => void toggleStatus(conference)}
                        type="button"
                        className="text-button">
                        {busyId === conference.id ? "Updating…" : conference.is_active ? "Deactivate" : "Activate"}
                      </Button>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        )}
      </section>
    </div>
  );
}
