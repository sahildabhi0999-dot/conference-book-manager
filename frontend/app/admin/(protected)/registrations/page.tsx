"use client";

import { useCallback, useEffect, useState } from "react";
import {
  approveRegistrationRequest,
  errorMessage,
  listRegistrationRequests,
  RegistrationRequest,
  RegistrationStatus,
  rejectRegistrationRequest,
  ADMIN_SESSION_KEY,
} from "../../../../lib/admin-api";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Loading } from "@/components/ui/loading";

const filters: { value: RegistrationStatus; label: string }[] = [
  { value: "pending", label: "Pending" },
  { value: "approved", label: "Approved" },
  { value: "rejected", label: "Rejected" },
];

export default function RegistrationsPage() {
  const [filter, setFilter] = useState<RegistrationStatus>("pending");
  const [items, setItems] = useState<RegistrationRequest[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busyId, setBusyId] = useState<string | null>(null);
  const [rejectingId, setRejectingId] = useState<string | null>(null);
  const [reason, setReason] = useState("");
  const [slugOverrides, setSlugOverrides] = useState<Record<string, string>>({});

  const load = useCallback(async () => {
    const token = window.sessionStorage.getItem(ADMIN_SESSION_KEY);
    if (!token) return;
    setLoading(true);
    setError("");
    try {
      setItems(await listRegistrationRequests(token, filter));
    } catch (requestError) {
      setError(errorMessage(requestError));
    } finally {
      setLoading(false);
    }
  }, [filter]);

  useEffect(() => {
    void load();
  }, [load]);

  async function approve(item: RegistrationRequest) {
    const token = window.sessionStorage.getItem(ADMIN_SESSION_KEY);
    if (!token) return;
    setBusyId(item.id);
    setError("");
    setNotice("");
    try {
      await approveRegistrationRequest(item.id, token, slugOverrides[item.id]?.trim() || undefined);
      setNotice(`${item.university_name} approved. The owner can now sign in.`);
      await load();
    } catch (requestError) {
      setError(errorMessage(requestError));
    } finally {
      setBusyId(null);
    }
  }

  async function reject(item: RegistrationRequest) {
    const token = window.sessionStorage.getItem(ADMIN_SESSION_KEY);
    if (!token) return;
    setBusyId(item.id);
    setError("");
    setNotice("");
    try {
      await rejectRegistrationRequest(item.id, reason.trim(), token);
      setNotice(`${item.university_name} rejected.`);
      setRejectingId(null);
      setReason("");
      await load();
    } catch (requestError) {
      setError(errorMessage(requestError));
    } finally {
      setBusyId(null);
    }
  }

  return (
    <div className="content-wrap">
      <div className="page-heading">
        <div>
          <p className="eyebrow">Platform records</p>
          <h1>Registration requests</h1>
          <p className="page-lede">Review universities asking for access. Nothing is created until you approve.</p>
        </div>
      </div>
      <Tabs onValueChange={(value) => setFilter(value as RegistrationStatus)} plain value={filter}>
      <TabsList aria-label="Request status" className="form-actions" variant="plain">
        {filters.map((entry) => (
          <TabsTrigger asChild key={entry.value} plain value={entry.value}>
            <Button className={`button${filter === entry.value ? " button-primary" : ""}`} size="sm" type="button" variant={filter === entry.value ? "default" : "outline"}>
              {entry.label}
            </Button>
          </TabsTrigger>
        ))}
      </TabsList>
      {error && <div className="error-panel" role="alert">{error}</div>}
      {notice && <div className="notice" role="status">{notice}</div>}
      <TabsContent asChild value={filter}>
      <section className="table-panel" aria-label="Registration requests">
        {loading ? (
          <div className="loading-panel" aria-live="polite"><Loading inline label="Loading requests" /></div>
        ) : items.length === 0 ? (
          <div className="empty-state">
            <p className="eyebrow">No requests</p>
            <h2>No {filter} registration requests.</h2>
          </div>
        ) : (
          <div className="table-scroll">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead scope="col">University</TableHead>
                  <TableHead scope="col">Contact</TableHead>
                  <TableHead scope="col">Requested</TableHead>
                  <TableHead scope="col">Decision</TableHead>
                  <TableHead scope="col"><span className="visually-hidden">Actions</span></TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {items.map((item) => (
                  <TableRow key={item.id}>
                    <TableCell>
                      <strong>{item.university_name}</strong>
                      <div className="mono">{item.requested_slug}</div>
                    </TableCell>
                    <TableCell>
                      {item.contact_name}
                      <div>{item.contact_email}</div>
                    </TableCell>
                    <TableCell>{new Date(item.created_at).toLocaleDateString()}</TableCell>
                    <TableCell>
                      {item.status === "pending" ? "Pending" : item.status === "approved" ? "Approved" : `Rejected: ${item.decision_reason ?? ""}`}
                    </TableCell>
                    <TableCell className="row-actions">
                      {item.status === "pending" && rejectingId !== item.id && (
                        <>
                          <Input
                            aria-label={`Slug override for ${item.university_name}`}
                            onChange={(event) => setSlugOverrides((old) => ({ ...old, [item.id]: event.target.value }))}
                            pattern="[a-z0-9\-]{2,100}"
                            placeholder="slug (optional)"
                            value={slugOverrides[item.id] ?? ""}
                          />
                          <Button
                            variant="link"
                            size="sm"
                            disabled={busyId === item.id}
                            onClick={() => void approve(item)}
                            type="button"
                            className="text-button">
                            Approve
                          </Button>
                          <Button
                            variant="link-destructive"
                            size="sm"
                            disabled={busyId === item.id}
                            onClick={() => { setRejectingId(item.id); setReason(""); }}
                            type="button"
                            className="text-button">
                            Reject
                          </Button>
                        </>
                      )}
                      {item.status === "pending" && rejectingId === item.id && (
                        <>
                          <Input
                            aria-label={`Rejection reason for ${item.university_name}`}
                            maxLength={500}
                            onChange={(event) => setReason(event.target.value)}
                            placeholder="Reason (required)"
                            value={reason}
                          />
                          <Button
                            variant="link-destructive"
                            size="sm"
                            disabled={busyId === item.id || reason.trim().length < 3}
                            onClick={() => void reject(item)}
                            type="button"
                            className="text-button">
                            Confirm reject
                          </Button>
                          <Button
                            variant="link"
                            size="sm"
                            onClick={() => setRejectingId(null)}
                            type="button"
                            className="text-button">Cancel</Button>
                        </>
                      )}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        )}
      </section>
      </TabsContent>
      </Tabs>
    </div>
  );
}
