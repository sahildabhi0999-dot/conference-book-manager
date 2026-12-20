"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { FormEvent, Suspense, useEffect, useState } from "react";
import { AuthAside } from "../../components/auth-aside";
import { acceptInvitation, ApiError, inspectInvitation, InvitationInfo, UNIVERSITY_SESSION_KEY } from "../../lib/admin-api";
import { roleLabel } from "../../lib/roles";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Loading } from "@/components/ui/loading";
import { Label } from "@/components/ui/label";

const MIN_LENGTH = 12;

function InvitationForm() {
  const router = useRouter();
  const token = useSearchParams().get("token") ?? "";
  const [info, setInfo] = useState<InvitationInfo | null>(null);
  const [loadError, setLoadError] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState("");
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!token) return;
    let active = true;
    inspectInvitation(token)
      .then((result) => active && setInfo(result))
      .catch((failure: unknown) => active && setLoadError(failure instanceof Error ? failure.message : "This invitation could not be opened."));
    return () => {
      active = false;
    };
  }, [token]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!info) return;
    setError("");
    if (!info.account_exists) {
      if (password.length < MIN_LENGTH) {
        setError(`Use at least ${MIN_LENGTH} characters.`);
        return;
      }
      if (password !== confirm) {
        setError("The two passwords do not match.");
        return;
      }
    } else if (!password) {
      setError("Enter the password of your existing account.");
      return;
    }
    setSubmitting(true);
    try {
      const session = await acceptInvitation(token, password);
      window.sessionStorage.setItem(UNIVERSITY_SESSION_KEY, session);
      router.replace("/university");
    } catch (failure) {
      setError(
        failure instanceof ApiError && failure.status === 401
          ? "The password does not match the existing account for this address."
          : failure instanceof Error
            ? failure.message
            : "The invitation could not be accepted. Try again.",
      );
      setSubmitting(false);
    }
  }

  return (
    <main className="login university-login">
      <AuthAside label="Join your university" />
      <section className="lg-form login-panel">
        <div>
          <p className="lbl">Staff invitation</p>
          <h1>Join {info ? info.university : "your university"}</h1>
          {!token ? (
            <div className="error-panel form-error" role="alert">
              This invitation link is incomplete. Open the link you received again, or ask your university owner for a new one.
            </div>
          ) : loadError ? (
            <>
              <div className="error-panel form-error" role="alert">
                {loadError}
              </div>
              <p className="login-footnote" style={{ marginTop: "24px" }}>
                <Button asChild variant="link" size="sm"><Link href="/university/login">Go to sign in</Link></Button>
              </p>
            </>
          ) : !info ? (
            <p aria-live="polite"><Loading inline label="Checking the invitation" /></p>
          ) : (
            <>
              <p className="fine">
                You are invited as <strong>{roleLabel(info.role)}</strong> with the address <strong>{info.email}</strong>. The invitation expires on{" "}
                {new Date(info.expires_at).toLocaleDateString()}.
              </p>
              {error && (
                <div aria-live="polite" className="error-panel form-error" role="alert">
                  {error}
                </div>
              )}
              <form className="form-stack" noValidate onSubmit={submit}>
                <Input autoComplete="username" hidden readOnly type="email" value={info.email} />
                <Label className="field" htmlFor="invPw">
                  <span className="lbl">{info.account_exists ? "Your current password" : "Choose a password"}</span>
                  <span className="pwrow">
                    <Input
                      autoComplete={info.account_exists ? "current-password" : "new-password"}
                      className="inp"
                      id="invPw"
                      onChange={(event) => setPassword(event.target.value)}
                      required
                      type={showPassword ? "text" : "password"}
                      value={password}
                    />
                    <Button
                      variant="link"
                      size="sm"
                      aria-label={showPassword ? "Hide password" : "Show password"}
                      onClick={() => setShowPassword((value) => !value)}
                      type="button">
                      {showPassword ? "Hide" : "Show"}
                    </Button>
                  </span>
                </Label>
                {!info.account_exists && (
                  <>
                    <Label className="field" htmlFor="invConfirm">
                      <span className="lbl">Repeat the password</span>
                      <Input
                        autoComplete="new-password"
                        className="inp"
                        id="invConfirm"
                        onChange={(event) => setConfirm(event.target.value)}
                        required
                        type={showPassword ? "text" : "password"}
                        value={confirm}
                      />
                    </Label>
                    <p className="fine">At least {MIN_LENGTH} characters. A long phrase is better than a short complicated one.</p>
                  </>
                )}
                <Button
                  variant="brand"
                  size="lg"
                  loading={submitting}
                  disabled={submitting}
                  type="submit"
                  className="btn primary button button-primary">
                  {submitting ? "Joining…" : "Accept invitation"}
                </Button>
              </form>
            </>
          )}
        </div>
      </section>
    </main>
  );
}

export default function InvitationPage() {
  return (
    <Suspense fallback={null}>
      <InvitationForm />
    </Suspense>
  );
}
