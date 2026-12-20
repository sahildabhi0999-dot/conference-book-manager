"use client";

import { FormEvent, useCallback, useEffect, useRef, useState } from "react";
import { CheckIcon, CopyIcon, UserPlusIcon } from "lucide-react";
import {
  ApiError,
  changeStaffRole,
  CreatedInvitation,
  errorMessage,
  inviteStaff,
  listStaff,
  removeStaffMember,
  revokeStaffInvitation,
  StaffMember,
  StaffOverview,
  StaffRole,
  UNIVERSITY_SESSION_KEY,
} from "../../../lib/admin-api";
import { roleLabel } from "../../../lib/roles";
import { useUniversityIdentity } from "../../../lib/university-identity";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { useConfirm } from "@/components/ui/confirm";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Loading } from "@/components/ui/loading";
import { NativeSelect } from "@/components/ui/native-select";
import { Separator } from "@/components/ui/separator";
import { Table, TableBody, TableCaption, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useViewMode, ViewToggle } from "@/components/ui/view-toggle";

const ROLE_HELP: Record<StaffRole, string> = {
  viewer: "Viewer: sees books and downloads PDFs.",
  editor: "Editor: also uploads, reviews, edits and generates PDFs.",
  owner: "Owner: also deletes content and manages staff.",
};

function formatDate(value: string | null): string {
  return value ? new Date(value).toLocaleDateString() : "—";
}

/** Two letters for the round avatar, from the part of the address before the @. */
function initials(email: string): string {
  const name = email.split("@")[0].replace(/[^A-Za-z0-9]+/g, " ").trim();
  const parts = name.split(" ").filter(Boolean);
  return ((parts[0]?.[0] ?? "?") + (parts[1]?.[0] ?? parts[0]?.[1] ?? "")).toUpperCase();
}

function Avatar({ email, muted = false }: { email: string; muted?: boolean }) {
  return (
    <span
      aria-hidden="true"
      className={`grid size-9 shrink-0 place-items-center rounded-full text-[13px] font-bold ${muted ? "bg-[#e5ebf0] text-[#3e5457]" : "bg-peacock-50 text-peacock"}`}
    >
      {initials(email)}
    </span>
  );
}

export default function StaffPage() {
  const { canManageStaff, user } = useUniversityIdentity();
  const universityName = user.university_name;
  const [data, setData] = useState<StaffOverview | null>(null);
  const [loadError, setLoadError] = useState("");
  const [notice, setNotice] = useState("");
  const [actionError, setActionError] = useState("");
  const [busy, setBusy] = useState("");
  const [inviteOpen, setInviteOpen] = useState(false);
  const [view, setView] = useViewMode("staff");
  const [confirm, confirmDialog] = useConfirm();

  const token = () => window.sessionStorage.getItem(UNIVERSITY_SESSION_KEY) ?? "";

  const reload = useCallback(async () => {
    try {
      setData(await listStaff(token()));
      setLoadError("");
    } catch (failure) {
      setLoadError(errorMessage(failure));
    }
  }, []);

  useEffect(() => {
    if (canManageStaff) void reload();
  }, [canManageStaff, reload]);

  async function run(key: string, action: () => Promise<string>) {
    setBusy(key);
    setActionError("");
    setNotice("");
    try {
      const message = await action();
      await reload();
      setNotice(message);
    } catch (failure) {
      setActionError(errorMessage(failure));
    } finally {
      setBusy("");
    }
  }

  const owners = data?.members.filter((member) => member.role === "owner").length ?? 0;

  async function changeRole(member: StaffMember, next: StaffRole) {
    if (member.is_you && next !== "owner") {
      const ok = await confirm({
        title: "Change your own role?",
        description: "You will lose staff management and go back to the conference list.",
        confirmLabel: "Change my role",
        tone: "destructive",
      });
      if (!ok) return;
    }
    void run(`role-${member.user_id}`, async () => {
      await changeStaffRole(member.user_id, next, token());
      if (member.is_you) window.location.assign("/university");
      return `${member.email} is now ${roleLabel(next).toLowerCase()}.`;
    });
  }

  async function removeMember(member: StaffMember) {
    const ok = await confirm({
      title: member.is_you ? "Remove your own access?" : `Remove ${member.email}?`,
      description: member.is_you
        ? "You will be signed out of this university."
        : "They are signed out at once. Their account and the work they did stay.",
      confirmLabel: "Remove",
      tone: "destructive",
    });
    if (!ok) return;
    void run(`remove-${member.user_id}`, async () => {
      await removeStaffMember(member.user_id, token());
      if (member.is_you) window.location.assign("/university/login");
      return `${member.email} no longer has access.`;
    });
  }

  async function revoke(invitationId: string, email: string) {
    const ok = await confirm({
      title: `Revoke the invitation for ${email}?`,
      description: "The link stops working. You can invite them again later.",
      confirmLabel: "Revoke",
      tone: "destructive",
    });
    if (!ok) return;
    void run(`revoke-${invitationId}`, async () => {
      await revokeStaffInvitation(invitationId, token());
      return `The invitation for ${email} was revoked.`;
    });
  }

  if (!canManageStaff) {
    return (
      <div className="content-wrap">
        <div className="page-heading">
          <div>
            <p className="eyebrow">University</p>
            <h1>Staff</h1>
          </div>
        </div>
        <div className="error-panel" role="alert">
          Only university owners can manage staff. Ask an owner if you need a different role.
        </div>
      </div>
    );
  }

  const roleSelect = (member: StaffMember, className?: string) => {
    const lastOwner = member.role === "owner" && owners <= 1;
    return (
      <NativeSelect
        aria-label={`Role for ${member.email}`}
        className="staff-role-select"
        disabled={Boolean(busy) || lastOwner}
        id={`role-${member.user_id}`}
        onChange={(event) => void changeRole(member, event.target.value as StaffRole)}
        size="sm"
        title={lastOwner ? "A university needs at least one owner" : undefined}
        value={member.role}
        wrapperClassName={className}
      >
        <option value="viewer">Viewer</option>
        <option value="editor">Editor</option>
        <option value="owner">Owner</option>
      </NativeSelect>
    );
  };

  const removeButton = (member: StaffMember) =>
    member.role === "owner" && owners <= 1 ? null : (
      <Button
        aria-label={`Remove ${member.email}`}
        className="text-button"
        disabled={Boolean(busy)}
        onClick={() => void removeMember(member)}
        size="sm"
        type="button"
        variant="link-destructive"
      >
        Remove
      </Button>
    );

  return (
    <div className="content-wrap">
      <div className="page-heading">
        <div>
          <p className="eyebrow">University</p>
          <h1>Staff</h1>
          <p className="page-lede">Invite colleagues, choose what they can do and remove access when they leave.</p>
        </div>
        <div className="page-heading-actions">
          <Button onClick={() => setInviteOpen(true)} type="button">
            <UserPlusIcon aria-hidden="true" />
            Invite someone
          </Button>
        </div>
      </div>

      <div aria-live="polite" role="status">
        {notice && <div className="notice">{notice}</div>}
      </div>
      {actionError && (
        <div className="error-panel" role="alert">
          {actionError}
        </div>
      )}

      {loadError ? (
        <div className="error-panel" role="alert">
          {loadError}{" "}
          <Button className="text-button" onClick={() => void reload()} size="sm" type="button" variant="link">
            Try again
          </Button>
        </div>
      ) : !data ? (
        <div className="loading-panel">
          <Loading inline label="Loading staff" />
        </div>
      ) : (
        <>
          <section aria-labelledby="members-title" className="table-panel">
            <div className="section-heading staff-pending-head flex flex-wrap items-center justify-between gap-3">
              <h2 id="members-title">People with access</h2>
              <ViewToggle label="Show people as" onChange={setView} value={view} />
            </div>
            {view === "list" ? (
              <div className="table-scroll">
                <Table>
                  <TableCaption className="visually-hidden">University members and their roles</TableCaption>
                  <TableHeader>
                    <TableRow>
                      <TableHead scope="col">Member</TableHead>
                      <TableHead scope="col">Role</TableHead>
                      <TableHead className="staff-joined" scope="col">Joined</TableHead>
                      <TableHead scope="col">
                        <span className="visually-hidden">Actions</span>
                      </TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {data.members.map((member) => (
                      <TableRow key={member.user_id}>
                        <TableCell className="primary-cell">
                          {member.email}
                          {member.is_you && <span className="table-sub">You</span>}
                          {!member.active && <span className="table-sub">Account disabled</span>}
                        </TableCell>
                        <TableCell>{roleSelect(member, "w-auto")}</TableCell>
                        <TableCell className="staff-joined">{formatDate(member.joined_at)}</TableCell>
                        <TableCell className="row-actions">{removeButton(member)}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            ) : (
              <ul aria-label="University members" className="m-0 grid list-none grid-cols-[repeat(auto-fill,minmax(240px,1fr))] gap-3.5 px-5 pt-3 pb-2">
                {data.members.map((member) => (
                  <li key={member.user_id}>
                    <Card className="h-full gap-3 rounded-2xl border-border py-4 shadow-xs">
                      <CardContent className="grid gap-3 px-4">
                        <div className="flex min-w-0 items-center gap-3">
                          <Avatar email={member.email} muted={!member.active} />
                          <div className="min-w-0">
                            <p className="m-0 truncate text-[14.5px] font-semibold text-foreground" title={member.email}>
                              {member.email}
                            </p>
                            <p className="m-0 text-[12.5px] text-muted-foreground">
                              {member.is_you ? "You · " : ""}
                              {member.active ? `Joined ${formatDate(member.joined_at)}` : "Account disabled"}
                            </p>
                          </div>
                        </div>
                        <div className="flex items-center justify-between gap-2">
                          {roleSelect(member, "w-[150px]")}
                          {removeButton(member)}
                        </div>
                      </CardContent>
                    </Card>
                  </li>
                ))}
              </ul>
            )}
            {owners <= 1 && <p className="field-hint staff-footnote">The only owner cannot be removed or demoted. Make someone else an owner first.</p>}
          </section>

          <section aria-labelledby="pending-title" className="table-panel staff-pending">
            <div className="section-heading staff-pending-head">
              <h2 id="pending-title">Pending invitations</h2>
            </div>
            {data.invitations.length === 0 ? (
              <p className="field-hint staff-footnote">No pending invitations.</p>
            ) : (
              <div className="table-scroll">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead scope="col">Email</TableHead>
                      <TableHead scope="col">Role</TableHead>
                      <TableHead scope="col">Expires</TableHead>
                      <TableHead scope="col">
                        <span className="visually-hidden">Actions</span>
                      </TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {data.invitations.map((invitation) => (
                      <TableRow key={invitation.id}>
                        <TableCell className="primary-cell">
                          {invitation.email}
                          {invitation.invited_by && <span className="table-sub">Invited by {invitation.invited_by}</span>}
                        </TableCell>
                        <TableCell>{roleLabel(invitation.role)}</TableCell>
                        <TableCell>{formatDate(invitation.expires_at)}</TableCell>
                        <TableCell className="row-actions">
                          <Button
                            aria-label={`Revoke the invitation for ${invitation.email}`}
                            className="text-button"
                            disabled={Boolean(busy)}
                            onClick={() => void revoke(invitation.id, invitation.email)}
                            size="sm"
                            type="button"
                            variant="link-destructive"
                          >
                            Revoke
                          </Button>
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            )}
          </section>
        </>
      )}

      <InviteDialog
        data={data}
        onChangeRole={(member, next) => void changeRole(member, next)}
        onInvited={reload}
        onOpenChange={setInviteOpen}
        onRevoke={(id, email) => void revoke(id, email)}
        open={inviteOpen}
        organization={universityName || "your university"}
        roleBusy={Boolean(busy)}
        owners={owners}
      />
      {confirmDialog}
    </div>
  );
}

/** "Share"-style pop-up, as in Google Docs or Canva: add an email and a role, then see everyone who has access. */
function InviteDialog({
  open,
  onOpenChange,
  data,
  organization,
  owners,
  roleBusy,
  onInvited,
  onChangeRole,
  onRevoke,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  data: StaffOverview | null;
  organization: string;
  owners: number;
  roleBusy: boolean;
  onInvited: () => Promise<void>;
  onChangeRole: (member: StaffMember, next: StaffRole) => void;
  onRevoke: (invitationId: string, email: string) => void;
}) {
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<StaffRole>("editor");
  const [emailError, setEmailError] = useState("");
  const [error, setError] = useState("");
  const [sending, setSending] = useState(false);
  const [created, setCreated] = useState<CreatedInvitation | null>(null);
  const [copied, setCopied] = useState(false);
  const linkRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    // Keyboard and screen-reader users land on the new link, ready to copy.
    if (created) linkRef.current?.focus();
  }, [created]);

  useEffect(() => {
    if (open) return;
    // Start clean the next time the pop-up opens.
    setEmail("");
    setEmailError("");
    setError("");
    setCreated(null);
    setCopied(false);
  }, [open]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setEmailError("");
    setError("");
    setCreated(null);
    setCopied(false);
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) {
      setEmailError("Enter a valid email address.");
      return;
    }
    setSending(true);
    try {
      const token = window.sessionStorage.getItem(UNIVERSITY_SESSION_KEY) ?? "";
      const result = await inviteStaff(email.trim(), role, token);
      setCreated(result);
      setEmail("");
      await onInvited();
    } catch (failure) {
      if (failure instanceof ApiError && failure.fields?.email) setEmailError(failure.fields.email);
      else setError(errorMessage(failure));
    } finally {
      setSending(false);
    }
  }

  async function copyLink() {
    if (!created) return;
    try {
      await navigator.clipboard.writeText(created.invite_url);
      setCopied(true);
    } catch {
      linkRef.current?.select();
      setCopied(false);
    }
  }

  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogContent className="max-h-[calc(100dvh-2rem)] w-[min(560px,calc(100%-2rem))] max-w-none gap-5 overflow-y-auto sm:max-w-none">
        <DialogHeader>
          <DialogTitle>Invite people</DialogTitle>
          <DialogDescription>Give colleagues access to {organization}. Each invitation link works once.</DialogDescription>
        </DialogHeader>

        <form className="grid gap-2" noValidate onSubmit={submit}>
          <div className="flex flex-wrap items-start gap-2 sm:flex-nowrap">
            <div className="grid min-w-0 flex-1 gap-1">
              <Label className="sr-only" htmlFor="invite-email">
                Email address
              </Label>
              <Input
                aria-describedby={emailError ? "invite-email-error" : undefined}
                aria-invalid={Boolean(emailError)}
                autoComplete="off"
                autoFocus
                id="invite-email"
                maxLength={320}
                onChange={(event) => setEmail(event.target.value)}
                placeholder="Add an email address"
                required
                type="email"
                value={email}
              />
            </div>
            <Label className="sr-only" htmlFor="invite-role">
              Role
            </Label>
            <NativeSelect
              aria-describedby="invite-role-help"
              id="invite-role"
              onChange={(event) => setRole(event.target.value as StaffRole)}
              value={role}
              wrapperClassName="w-[132px] max-sm:w-[calc(100%-110px)]"
            >
              <option value="viewer">Viewer</option>
              <option value="editor">Editor</option>
              <option value="owner">Owner</option>
            </NativeSelect>
            <Button loading={sending} type="submit" variant="brand">
              {sending ? "Inviting…" : "Invite"}
            </Button>
          </div>
          {emailError && (
            <span className="text-[13px] font-semibold text-destructive" id="invite-email-error">
              {emailError}
            </span>
          )}
          <span className="text-[13px] text-muted-foreground" id="invite-role-help">
            {ROLE_HELP[role]}
          </span>
          {error && (
            <p className="m-0 text-[13.5px] font-semibold text-destructive" role="alert">
              {error}
            </p>
          )}
        </form>

        {created && (
          <div aria-labelledby="invite-link-title" className="grid gap-2 rounded-xl border border-border bg-peacock-50 p-3.5" role="region">
            <p className="m-0 text-[14px] font-semibold text-peacock-950" id="invite-link-title">
              Invitation for {created.invitation.email}
            </p>
            <p className="m-0 text-[13px] text-muted-foreground">
              {created.email_queued ? "An email with this link is on its way. " : "Email is not configured, so send this link yourself. "}
              The link is shown only once and expires on {formatDate(created.invitation.expires_at)}.
            </p>
            <div className="flex gap-2">
              <Label className="sr-only" htmlFor="invite-link">
                Invitation link
              </Label>
              <Input className="h-9 text-[13px]" id="invite-link" onFocus={(event) => event.currentTarget.select()} readOnly ref={linkRef} value={created.invite_url} />
              <Button onClick={() => void copyLink()} size="sm" type="button" variant="outline">
                {copied ? <CheckIcon aria-hidden="true" /> : <CopyIcon aria-hidden="true" />}
                {copied ? "Copied" : "Copy link"}
              </Button>
            </div>
          </div>
        )}

        <Separator />

        <section aria-labelledby="access-title" className="grid gap-2.5">
          <h3 className="m-0 text-[14px] font-semibold text-foreground" id="access-title">
            People with access
          </h3>
          {!data ? (
            <Loading inline label="Loading people" />
          ) : (
            <ul className="m-0 grid list-none gap-1 p-0">
              {data.members.map((member) => {
                const lastOwner = member.role === "owner" && owners <= 1;
                return (
                  <li className="flex items-center gap-3 rounded-lg px-1 py-1.5" key={member.user_id}>
                    <Avatar email={member.email} muted={!member.active} />
                    <div className="min-w-0 flex-1">
                      <p className="m-0 truncate text-[14px] font-semibold text-foreground" title={member.email}>
                        {member.email}
                        {member.is_you && <span className="font-normal text-muted-foreground"> (you)</span>}
                      </p>
                      {!member.active && <p className="m-0 text-[12.5px] text-muted-foreground">Account disabled</p>}
                    </div>
                    <NativeSelect
                      aria-label={`Role for ${member.email}`}
                      disabled={roleBusy || lastOwner}
                      onChange={(event) => onChangeRole(member, event.target.value as StaffRole)}
                      size="sm"
                      title={lastOwner ? "A university needs at least one owner" : undefined}
                      value={member.role}
                      wrapperClassName="w-[118px]"
                    >
                      <option value="viewer">Viewer</option>
                      <option value="editor">Editor</option>
                      <option value="owner">Owner</option>
                    </NativeSelect>
                  </li>
                );
              })}
              {data.invitations.map((invitation) => (
                <li className="flex items-center gap-3 rounded-lg px-1 py-1.5" key={invitation.id}>
                  <Avatar email={invitation.email} muted />
                  <div className="min-w-0 flex-1">
                    <p className="m-0 truncate text-[14px] font-semibold text-foreground" title={invitation.email}>
                      {invitation.email}
                    </p>
                    <p className="m-0 text-[12.5px] text-muted-foreground">
                      {roleLabel(invitation.role)} · expires {formatDate(invitation.expires_at)}
                    </p>
                  </div>
                  <Badge variant="secondary">Pending</Badge>
                  <Button
                    aria-label={`Revoke the invitation for ${invitation.email}`}
                    disabled={roleBusy}
                    onClick={() => onRevoke(invitation.id, invitation.email)}
                    size="sm"
                    type="button"
                    variant="link-destructive"
                  >
                    Revoke
                  </Button>
                </li>
              ))}
            </ul>
          )}
        </section>

        <DialogFooter>
          <Button onClick={() => onOpenChange(false)} type="button" variant="outline">
            Done
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
