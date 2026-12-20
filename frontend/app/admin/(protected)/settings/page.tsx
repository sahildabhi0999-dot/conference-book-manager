"use client";

import { DeviceSessions, PasswordForm, SettingsSection } from "../../../../components/account-settings";
import { useAdminUser } from "../../../../components/admin-shell";
import { ADMIN_SESSION_KEY } from "../../../../lib/admin-api";

export default function AdminSettingsPage() {
  const user = useAdminUser();
  return (
    <div className="content-wrap settings-page admin-settings">
      <div className="page-heading">
        <div>
          <p className="eyebrow">Platform</p>
          <h1>Settings</h1>
          <p className="page-lede">Your administrator account, password and signed-in devices.</p>
        </div>
      </div>

      <SettingsSection description="The account you are signed in with." id="account" title="Account">
        <dl className="settings-facts">
          <div>
            <dt>Email</dt>
            <dd>{user.email}</dd>
          </div>
          <div>
            <dt>Access level</dt>
            <dd>Platform Admin</dd>
          </div>
        </dl>
      </SettingsSection>

      <SettingsSection description="Changing it signs you out on every other device." id="password" title="Password">
        <PasswordForm sessionKey={ADMIN_SESSION_KEY} />
      </SettingsSection>

      <SettingsSection
        description="End a session you no longer use, for example on a shared computer."
        id="devices"
        title="Signed-in devices">
        <DeviceSessions loginPath="/admin/login" sessionKey={ADMIN_SESSION_KEY} />
      </SettingsSection>
    </div>
  );
}
