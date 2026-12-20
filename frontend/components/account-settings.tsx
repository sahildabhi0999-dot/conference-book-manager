"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { FormEvent, useRef, useState } from "react";
import { KeyRoundIcon, LaptopIcon, LogOutIcon } from "lucide-react";
import { ApiError, changePassword, revokeSession } from "../lib/admin-api";
import { Button } from "@/components/ui/button";
import { FormActions, SaveButton, useConfirm } from "@/components/ui/confirm";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

/** Shared pieces of the Settings pages (university and platform admin). */

const MIN_PASSWORD_LENGTH = 12;

export function SettingsSection({
  id,
  title,
  description,
  children,
}: {
  id: string;
  title: string;
  description: string;
  children: React.ReactNode;
}) {
  return (
    <section aria-labelledby={`${id}-title`} className="settings-section" id={id}>
      <div className="settings-section-intro">
        <h2 id={`${id}-title`}>{title}</h2>
        <p>{description}</p>
      </div>
      <div className="settings-section-body">{children}</div>
    </section>
  );
}

export function PasswordForm({ sessionKey }: { sessionKey: string }) {
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [repeat, setRepeat] = useState("");
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState("");
  const [done, setDone] = useState("");
  const [saving, setSaving] = useState(false);
  const fields = {
    current_password: useRef<HTMLInputElement>(null),
    new_password: useRef<HTMLInputElement>(null),
    repeat_password: useRef<HTMLInputElement>(null),
  };

  const show = (found: Record<string, string>) => {
    setErrors(found);
    const first = (["current_password", "new_password", "repeat_password"] as const).find((name) => found[name]);
    if (first) window.requestAnimationFrame(() => fields[first].current?.focus());
  };

  /** Runs before the "Change your password?" question, so problems show first. */
  const validate = () => {
    setFormError("");
    setDone("");
    const found: Record<string, string> = {};
    if (!current) found.current_password = "Enter your current password.";
    if (next.length < MIN_PASSWORD_LENGTH) found.new_password = `Use at least ${MIN_PASSWORD_LENGTH} characters.`;
    if (repeat !== next) found.repeat_password = "This does not match the new password.";
    show(found);
    return Object.keys(found).length === 0;
  };

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!validate()) return;
    const token = window.sessionStorage.getItem(sessionKey);
    if (!token) return;
    setSaving(true);
    try {
      await changePassword(token, current, next);
      setErrors({});
      setCurrent("");
      setNext("");
      setRepeat("");
      setDone("Password changed. You're still signed in here; every other device has been signed out.");
    } catch (error) {
      if (error instanceof ApiError && error.fields && Object.keys(error.fields).length) {
        show(error.fields);
      } else {
        setFormError(error instanceof Error ? error.message : "Your password could not be changed. Try again.");
      }
    } finally {
      setSaving(false);
    }
  }

  const field = (
    name: keyof typeof fields,
    label: string,
    value: string,
    onChange: (value: string) => void,
    autoComplete: string,
    hint?: string,
  ) => (
    <div className="settings-field">
      <Label htmlFor={`settings-${name}`}>{label}</Label>
      <Input
        aria-describedby={errors[name] ? `settings-${name}-error` : hint ? `settings-${name}-hint` : undefined}
        aria-invalid={errors[name] ? "true" : undefined}
        autoComplete={autoComplete}
        id={`settings-${name}`}
        name={name}
        onChange={(event) => {
          onChange(event.target.value);
          if (errors[name]) setErrors(({ [name]: _cleared, ...rest }) => rest);
        }}
        ref={fields[name]}
        type="password"
        value={value}
      />
      {errors[name] ? (
        <small className="settings-error" id={`settings-${name}-error`} role="alert">
          {errors[name]}
        </small>
      ) : hint ? (
        <small id={`settings-${name}-hint`}>{hint}</small>
      ) : null}
    </div>
  );

  return (
    <form className="settings-form" noValidate onSubmit={submit}>
      {field("current_password", "Current password", current, setCurrent, "current-password")}
      {field("new_password", "New password", next, setNext, "new-password", `At least ${MIN_PASSWORD_LENGTH} characters. A short sentence is easy to remember.`)}
      {field("repeat_password", "Repeat new password", repeat, setRepeat, "new-password")}
      <div aria-live="polite" role="status">
        {done && <p className="notice">{done}</p>}
      </div>
      {formError && (
        <p className="error-panel" role="alert">
          {formError}
        </p>
      )}
      <FormActions className="settings-actions mt-1" sticky={false}>
        <Button asChild size="sm" variant="link">
          <Link href="/forgot-password">Forgot your current password?</Link>
        </Button>
        <SaveButton
          confirmDescription="You'll stay signed in on this device. Every other device will be signed out and need the new password."
          confirmLabel="Yes, change password"
          confirmTitle="Change your password?"
          disabled={saving}
          loading={saving}
          validate={validate}>
          {saving ? "Changing password…" : "Change password"}
        </SaveButton>
      </FormActions>
    </form>
  );
}

/** Sign out here or everywhere, each after a confirmation. */
export function DeviceSessions({
  sessionKey,
  loginPath,
  onSignedOut,
}: {
  sessionKey: string;
  loginPath: string;
  onSignedOut?: () => void;
}) {
  const router = useRouter();
  const [confirm, confirmDialog] = useConfirm();
  const [busy, setBusy] = useState<"" | "here" | "everywhere">("");

  async function signOut(everywhere: boolean) {
    const ok = await confirm(
      everywhere
        ? {
            title: "Sign out on all devices?",
            description: "Every browser signed in to this account, including this one, will need to sign in again.",
            confirmLabel: "Yes, sign out everywhere",
            tone: "destructive",
          }
        : {
            title: "Sign out on this device?",
            description: "Other devices stay signed in.",
            confirmLabel: "Yes, sign out",
            tone: "default",
          },
    );
    if (!ok) return;
    setBusy(everywhere ? "everywhere" : "here");
    const token = window.sessionStorage.getItem(sessionKey);
    if (token) await revokeSession(token, everywhere);
    window.sessionStorage.removeItem(sessionKey);
    onSignedOut?.();
    router.replace(loginPath);
  }

  return (
    <div className="settings-rows">
      <div className="settings-row">
        <LaptopIcon aria-hidden="true" />
        <div>
          <strong>This device</strong>
          <span>Sign out here only. Other devices stay signed in.</span>
        </div>
        <Button
          disabled={busy !== ""}
          loading={busy === "here"}
          onClick={() => void signOut(false)}
          size="sm"
          type="button"
          variant="outline">
          <LogOutIcon aria-hidden="true" />
          Sign out
        </Button>
      </div>
      <div className="settings-row">
        <KeyRoundIcon aria-hidden="true" />
        <div>
          <strong>All devices</strong>
          <span>Use this if you signed in somewhere you no longer trust.</span>
        </div>
        <Button
          disabled={busy !== ""}
          loading={busy === "everywhere"}
          onClick={() => void signOut(true)}
          size="sm"
          type="button"
          variant="destructive">
          Sign out on all devices
        </Button>
      </div>
      {confirmDialog}
    </div>
  );
}
