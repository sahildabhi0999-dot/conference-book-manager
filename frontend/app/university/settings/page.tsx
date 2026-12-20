"use client";

import Link from "next/link";
import { UsersIcon } from "lucide-react";
import { UNIVERSITY_SESSION_KEY } from "../../../lib/admin-api";
import { roleLabel } from "../../../lib/roles";
import { useUniversityIdentity } from "../../../lib/university-identity";
import { forgetUniversityConferences } from "../../../lib/use-university-conference";
import { DeviceSessions, PasswordForm, SettingsSection } from "../../../components/account-settings";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";

const ROLE_ABOUT: Record<string, string> = {
  owner: "You can edit every book, delete papers, posters and PDFs, and manage staff.",
  editor: "You can upload, review, edit and generate books. Owners delete content and manage staff.",
  viewer: "You can open books and download PDFs. Owners and editors make changes.",
};

export default function UniversitySettingsPage() {
  const { user, canManageStaff } = useUniversityIdentity();
  const organization = user.university_name || "Your organization";

  return (
    <div className="content-wrap settings-page">
      <div className="page-heading">
        <div>
          <p className="eyebrow">University</p>
          <h1>Settings</h1>
          <p className="page-lede">Your account, password and signed-in devices.</p>
        </div>
      </div>

      <SettingsSection description="Who you are signed in as, and what you can do here." id="account" title="Account">
        <dl className="settings-facts">
          <div>
            <dt>Email</dt>
            <dd>{user.email}</dd>
          </div>
          <div>
            <dt>Role</dt>
            <dd>
              <Badge className="settings-role">{roleLabel(user.role)}</Badge>
              <span>{ROLE_ABOUT[user.role ?? ""] ?? ""}</span>
            </dd>
          </div>
          <div>
            <dt>University</dt>
            <dd>{organization}</dd>
          </div>
          {user.organization_code && (
            <div>
              <dt>Organization code</dt>
              <dd>{user.organization_code}</dd>
            </div>
          )}
        </dl>
        <p className="settings-note">
          {canManageStaff
            ? "To change someone's role or email, use Staff."
            : "To change your role or email, ask your university's owner."}
        </p>
      </SettingsSection>

      <SettingsSection description="Changing it signs you out on every other device." id="password" title="Password">
        <PasswordForm sessionKey={UNIVERSITY_SESSION_KEY} />
      </SettingsSection>

      <SettingsSection
        description="End a session you no longer use, for example on a shared computer."
        id="devices"
        title="Signed-in devices">
        <DeviceSessions loginPath="/university/login" onSignedOut={forgetUniversityConferences} sessionKey={UNIVERSITY_SESSION_KEY} />
      </SettingsSection>

      {canManageStaff && (
        <SettingsSection description="Invite colleagues and choose what each person can do." id="staff" title="Staff and access">
          <div className="settings-rows">
            <div className="settings-row">
              <UsersIcon aria-hidden="true" />
              <div>
                <strong>Staff</strong>
                <span>Invite people, change roles and remove access.</span>
              </div>
              <Button asChild size="sm" variant="outline">
                <Link href="/university/staff">Manage staff</Link>
              </Button>
            </div>
          </div>
        </SettingsSection>
      )}
    </div>
  );
}
