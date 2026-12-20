"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { FormEvent, Suspense, useState } from "react";
import { AuthAside } from "../../components/auth-aside";
import { apiRequest } from "../../lib/admin-api";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

const MIN_LENGTH = 12;

function ResetPasswordForm() {
  const token = useSearchParams().get("token") ?? "";
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState("");
  const [done, setDone] = useState("");
  const [submitting, setSubmitting] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    if (password.length < MIN_LENGTH) {
      setError(`Use at least ${MIN_LENGTH} characters.`);
      return;
    }
    if (password !== confirm) {
      setError("The two passwords do not match.");
      return;
    }
    setSubmitting(true);
    try {
      const result = await apiRequest<{ message: string }>("/auth/reset-password", {
        method: "POST",
        body: JSON.stringify({ token, password }),
      });
      setDone(result.message);
      setPassword("");
      setConfirm("");
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "The password could not be changed. Try again.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <main className="login university-login">
      <AuthAside label="Choose a new password" />
      <section className="lg-form login-panel">
        <div>
          <p className="lbl">Account recovery</p>
          <h1>New password</h1>
          {done ? (
            <>
              <div className="notice" role="status" aria-live="polite">{done}</div>
              <p className="login-footnote" style={{ marginTop: "24px" }}>
                <Button asChild variant="link" size="sm"><Link href="/university/login">Sign in to the university portal</Link></Button> · <Button asChild variant="link" size="sm"><Link href="/admin/login">Administrator sign in</Link></Button>
              </p>
            </>
          ) : !token ? (
            <>
              <div className="error-panel form-error" role="alert">This reset link is incomplete. Open the link from your email again, or request a new one.</div>
              <p className="login-footnote" style={{ marginTop: "24px" }}>
                <Button asChild variant="link" size="sm"><Link href="/forgot-password">Request a new link</Link></Button>
              </p>
            </>
          ) : (
            <>
              {error && <div className="error-panel form-error" role="alert" aria-live="polite">{error}</div>}
              <form className="form-stack" noValidate onSubmit={submit}>
                <Label className="field" htmlFor="rpPw">
                  <span className="lbl">New password</span>
                  <span className="pwrow">
                    <Input
                      autoComplete="new-password"
                      className="inp"
                      id="rpPw"
                      minLength={MIN_LENGTH}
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
                <Label className="field" htmlFor="rpConfirm">
                  <span className="lbl">Repeat the password</span>
                  <Input
                    autoComplete="new-password"
                    className="inp"
                    id="rpConfirm"
                    onChange={(event) => setConfirm(event.target.value)}
                    required
                    type={showPassword ? "text" : "password"}
                    value={confirm}
                  />
                </Label>
                <p className="fine">At least {MIN_LENGTH} characters. A long phrase is better than a short complicated one.</p>
                <Button
                  variant="brand"
                  size="lg"
                  loading={submitting}
                  disabled={submitting}
                  type="submit"
                  className="btn primary button button-primary">
                  {submitting ? "Saving…" : "Change password"}
                </Button>
              </form>
            </>
          )}
        </div>
      </section>
    </main>
  );
}

export default function ResetPasswordPage() {
  return (
    <Suspense fallback={null}>
      <ResetPasswordForm />
    </Suspense>
  );
}
