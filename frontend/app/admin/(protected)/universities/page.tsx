"use client";

import { FormEvent, useCallback, useEffect, useState } from "react";
import { ApiError, apiRequest, errorMessage, fieldErrors, University } from "../../../../lib/admin-api";
import StatusPill from "../../../../components/status-pill";
import { Button } from "@/components/ui/button";
import { SaveButton } from "@/components/ui/confirm";
import { Input } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Loading } from "@/components/ui/loading";
import { Label } from "@/components/ui/label";

type UniversityFields = {
  name: string;
  slug: string;
  is_active: boolean;
  owner_email: string;
  owner_password: string;
};

const emptyFields: UniversityFields = {
  name: "",
  slug: "",
  is_active: true,
  owner_email: "",
  owner_password: "",
};

export default function UniversitiesPage() {
  const [universities, setUniversities] = useState<University[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [formError, setFormError] = useState("");
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [fields, setFields] = useState<UniversityFields>(emptyFields);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [formOpen, setFormOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [selected, setSelected] = useState<University | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);

  const loadUniversities = useCallback(async () => {
    const token = window.sessionStorage.getItem("cbm.admin.session");
    if (!token) return;
    setError("");
    setLoading(true);
    try {
      setUniversities(await apiRequest<University[]>("/platform-admin/universities", {}, token));
    } catch (requestError) {
      setError(errorMessage(requestError));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadUniversities();
  }, [loadUniversities]);

  function openCreateForm() {
    setEditingId(null);
    setFields(emptyFields);
    setErrors({});
    setFormError("");
    setFormOpen(true);
  }

  function openEditForm(university: University) {
    setEditingId(university.id);
    setFields({
      name: university.name,
      slug: university.slug,
      is_active: university.is_active,
      owner_email: "",
      owner_password: "",
    });
    setErrors({});
    setFormError("");
    setFormOpen(true);
    setSelected(null);
  }

  async function showDetails(universityId: string) {
    const token = window.sessionStorage.getItem("cbm.admin.session");
    if (!token) return;
    setSelected(null);
    setDetailLoading(true);
    try {
      setSelected(
        await apiRequest<University>(
          `/platform-admin/universities/${encodeURIComponent(universityId)}`,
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
    const ownerEmail = fields.owner_email.trim();
    if (!editingId && Boolean(ownerEmail) !== Boolean(fields.owner_password)) {
      setFormError("Enter both the first owner's email and temporary password, or leave both blank.");
      setErrors({});
      return;
    }
    setSaving(true);
    setFormError("");
    setErrors({});
    const token = window.sessionStorage.getItem("cbm.admin.session");
    if (!token) {
      setSaving(false);
      setFormError("Your session has expired. Sign in again to continue.");
      return;
    }
    try {
      const path = editingId
        ? `/platform-admin/universities/${encodeURIComponent(editingId)}`
        : "/platform-admin/universities";
      const updated = await apiRequest<University>(
        path,
        {
          method: editingId ? "PATCH" : "POST",
          body: JSON.stringify({
            name: fields.name,
            slug: fields.slug,
            is_active: fields.is_active,
            ...(!editingId && ownerEmail
              ? { owner_email: ownerEmail, owner_password: fields.owner_password }
              : {}),
          }),
        },
        token,
      );
      setUniversities((current) =>
        editingId
          ? current.map((item) => (item.id === updated.id ? updated : item))
          : [...current, updated].sort((a, b) => a.name.localeCompare(b.name)),
      );
      setFormOpen(false);
      setFields(emptyFields);
    } catch (requestError) {
      setFormError(errorMessage(requestError));
      setErrors(fieldErrors(requestError));
    } finally {
      setSaving(false);
    }
  }

  async function toggleStatus(university: University) {
    const token = window.sessionStorage.getItem("cbm.admin.session");
    if (!token) return;
    setBusyId(university.id);
    setError("");
    try {
      const updated = await apiRequest<University>(
        `/platform-admin/universities/${encodeURIComponent(university.id)}`,
        {
          method: "PATCH",
          body: JSON.stringify({ is_active: !university.is_active }),
        },
        token,
      );
      setUniversities((current) =>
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
          <h1>Universities</h1>
          <p className="page-lede">Manage institution profiles and access status.</p>
        </div>
        <Button
          variant="default"
          onClick={openCreateForm}
          type="button"
          className="button button-primary">
          Add university
        </Button>
      </div>

      {error && <div className="error-panel" role="alert">{error}</div>}
      {formOpen && (
        <section className="form-panel" aria-labelledby="university-form-title">
          <div className="section-heading">
            <div>
              <p className="eyebrow">{editingId ? "Update record" : "New record"}</p>
              <h2 id="university-form-title">{editingId ? "Edit university" : "Add a university"}</h2>
            </div>
            <Button
              variant="link"
              size="sm"
              onClick={() => setFormOpen(false)}
              type="button"
              className="text-button">
              Cancel
            </Button>
          </div>
          {formError && <div className="form-error" role="alert">{formError}</div>}
          <form className="record-form" onSubmit={submit}>
            <Label className="field-label" htmlFor="university-name">
              Name
              <Input
                aria-describedby={errors.name ? "university-name-error" : undefined}
                aria-invalid={Boolean(errors.name)}
                id="university-name"
                maxLength={255}
                minLength={2}
                onChange={(event) => setFields({ ...fields, name: event.target.value })}
                required
                value={fields.name}
              />
              {errors.name && <span className="field-error" id="university-name-error">{errors.name}</span>}
            </Label>
            <Label className="field-label" htmlFor="university-slug">
              Slug
              <Input
                aria-describedby={errors.slug ? "university-slug-error" : "university-slug-help"}
                aria-invalid={Boolean(errors.slug)}
                id="university-slug"
                maxLength={100}
                onChange={(event) => setFields({ ...fields, slug: event.target.value })}
                pattern="[a-z0-9\-]{2,100}"
                required
                value={fields.slug}
              />
              <span className="field-hint" id="university-slug-help">Lowercase letters, numbers and hyphens.</span>
              {errors.slug && <span className="field-error" id="university-slug-error">{errors.slug}</span>}
            </Label>
            {!editingId && (
              <>
                <Label className="field-label" htmlFor="university-owner-email">
                  First owner's email (optional)
                  <Input
                    aria-describedby={errors.owner_email ? "university-owner-email-error" : undefined}
                    aria-invalid={Boolean(errors.owner_email)}
                    autoComplete="email"
                    id="university-owner-email"
                    maxLength={320}
                    onChange={(event) => setFields({ ...fields, owner_email: event.target.value })}
                    type="email"
                    value={fields.owner_email}
                  />
                  {errors.owner_email && (
                    <span className="field-error" id="university-owner-email-error">{errors.owner_email}</span>
                  )}
                </Label>
                <Label className="field-label" htmlFor="university-owner-password">
                  Temporary password (optional)
                  <Input
                    aria-describedby={errors.owner_password ? "university-owner-password-error" : "university-owner-password-help"}
                    aria-invalid={Boolean(errors.owner_password)}
                    autoComplete="new-password"
                    id="university-owner-password"
                    maxLength={128}
                    minLength={12}
                    onChange={(event) => setFields({ ...fields, owner_password: event.target.value })}
                    type="password"
                    value={fields.owner_password}
                  />
                  <span className="field-hint" id="university-owner-password-help">
                    Use 12 to 128 characters. Both owner fields are required to create an account.
                  </span>
                  {errors.owner_password && (
                    <span className="field-error" id="university-owner-password-error">{errors.owner_password}</span>
                  )}
                </Label>
              </>
            )}
            <Label className="check-label">
              <Checkbox
                checked={fields.is_active}
                onCheckedChange={(value) => setFields({ ...fields, is_active: value === true })} />
              Active university
            </Label>
            <div className="form-actions">
              <SaveButton
                className="button button-primary"
                confirmDescription={editingId ? "The changes to this university will be saved." : "A new university will be created with these details."}
                confirmLabel={editingId ? "Yes, save" : "Yes, create"}
                disabled={saving}
                loading={saving}
              >
                {saving ? "Saving…" : editingId ? "Save changes" : "Create university"}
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
        <section className="detail-panel" aria-labelledby="university-detail-title">
          <div className="section-heading">
            <div>
              <p className="eyebrow">University details</p>
              <h2 id="university-detail-title">{selected.name}</h2>
            </div>
            <Button
              variant="link"
              size="sm"
              onClick={() => setSelected(null)}
              type="button"
              className="text-button">Close</Button>
          </div>
          <dl className="detail-grid">
            <div><dt>Slug</dt><dd>{selected.slug}</dd></div>
            <div><dt>Status</dt><dd><StatusPill active={selected.is_active} /></dd></div>
            <div><dt>Record ID</dt><dd className="mono">{selected.id}</dd></div>
            <div><dt>Created</dt><dd>{new Date(selected.created_at).toLocaleString()}</dd></div>
          </dl>
          <Button
            variant="outline"
            onClick={() => openEditForm(selected)}
            type="button"
            className="button">Edit university</Button>
        </section>
      )}

      {detailLoading && <div className="loading-panel" aria-live="polite"><Loading inline label="Loading university details" /></div>}

      <section className="table-panel" aria-label="University records">
        {loading ? (
          <div className="loading-panel" aria-live="polite"><Loading inline label="Loading universities" /></div>
        ) : universities.length === 0 ? (
          <div className="empty-state">
            <p className="eyebrow">No records</p>
            <h2>There are no universities yet.</h2>
            <p>Create the first university to start organizing platform records.</p>
            <Button
              variant="default"
              onClick={openCreateForm}
              type="button"
              className="button button-primary">Add university</Button>
          </div>
        ) : (
          <div className="table-scroll">
            <Table>
              <TableHeader>
                <TableRow><TableHead scope="col">University</TableHead><TableHead scope="col">Slug</TableHead><TableHead scope="col">Status</TableHead><TableHead scope="col">Created</TableHead><TableHead scope="col"><span className="visually-hidden">Actions</span></TableHead></TableRow>
              </TableHeader>
              <TableBody>
                {universities.map((university) => (
                  <TableRow key={university.id}>
                    <TableCell className="primary-cell">{university.name}</TableCell>
                    <TableCell className="mono">{university.slug}</TableCell>
                    <TableCell><StatusPill active={university.is_active} /></TableCell>
                    <TableCell>{new Date(university.created_at).toLocaleDateString()}</TableCell>
                    <TableCell className="row-actions">
                      <Button
                        variant="link"
                        size="sm"
                        onClick={() => void showDetails(university.id)}
                        type="button"
                        className="text-button">View</Button>
                      <Button
                        variant="link"
                        size="sm"
                        onClick={() => openEditForm(university)}
                        type="button"
                        className="text-button">Edit</Button>
                      <Button
                        variant="link"
                        size="sm"
                        loading={busyId === university.id}
                        disabled={busyId === university.id}
                        onClick={() => void toggleStatus(university)}
                        type="button"
                        className="text-button">
                        {busyId === university.id ? "Updating…" : university.is_active ? "Deactivate" : "Activate"}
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
