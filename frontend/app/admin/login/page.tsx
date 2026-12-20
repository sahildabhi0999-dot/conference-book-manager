"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { FormEvent, Suspense, useRef, useState } from "react";
import { ApiError, apiRequest, MeResponse, ADMIN_SESSION_KEY, revokeSession, signIn } from "../../../lib/admin-api";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { Input } from "@/components/ui/input";
import { Loading } from "@/components/ui/loading";
import { Label } from "@/components/ui/label";

function LoginForm() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [emailError, setEmailError] = useState("");
  const [passwordError, setPasswordError] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const emailRef = useRef<HTMLInputElement>(null);
  const passwordRef = useRef<HTMLInputElement>(null);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    setEmailError("");
    setPasswordError("");
    setSubmitting(true);
    try {
      const session = await signIn(email, password, "admin");
      const identity = await apiRequest<MeResponse>("/auth/me", {}, session);
      if (!identity.is_platform_admin) {
        await revokeSession(session);
        setError("This account does not have Platform Admin access.");
        return;
      }
      window.sessionStorage.setItem(ADMIN_SESSION_KEY, session);
      router.replace("/admin");
    } catch (requestError) {
      const fieldErrors = requestError instanceof ApiError && requestError.status === 401 ? requestError.fields ?? {} : {};
      if (requestError instanceof ApiError && requestError.status === 403) {
        setError("This account does not have Platform Admin access.");
      } else if (fieldErrors.email) {
        setEmailError(fieldErrors.email);
        window.requestAnimationFrame(() => emailRef.current?.focus());
      } else if (fieldErrors.password) {
        setPasswordError(fieldErrors.password);
        setPassword("");
        window.requestAnimationFrame(() => passwordRef.current?.focus());
      } else {
        setError(
          requestError instanceof ApiError && requestError.status === 401
            ? requestError.message || "Invalid email or password."
            : requestError instanceof Error
              ? requestError.message
              : "Sign in could not be completed. Try again.",
        );
      }
    } finally {
      setSubmitting(false);
    }
  }

  const reason = searchParams.get("reason");
  const notice =
    reason === "session"
      ? "Your session has expired. Sign in again to continue."
      : reason === "forbidden"
        ? "This account does not have Platform Admin access."
        : reason === "unavailable"
          ? "We could not verify your account. Check the API connection and sign in again."
          : "";

  return (
    <main className="admin-login admin-theme">
      <section className="login-aside" aria-label="Platform administration">
        <Link className="brand brand-inverse admin-login-brand" href="/admin/login">
          <span aria-hidden="true" className="app-brand-mark">CB</span>
          ConferenceBookManager
        </Link>
        <div>
          <p className="eyebrow">Platform administration</p>
          <h1>Conference records, managed with care.</h1>
        </div>
        <p className="login-aside-note">Secure access for authorized administrators.</p>
      </section>
      <section className="login-panel">
        <div className="login-form-wrap">
          <p className="eyebrow">Administrator sign in</p>
          <h2>Welcome back.</h2>
          <p className="muted">Use your Platform Admin account to continue.</p>
          {notice && <div className="notice" role="status">{notice}</div>}
          {error && <div className="form-error" role="alert">{error}</div>}
          <form className="form-stack" onSubmit={submit}>
            <Label className="field-label" htmlFor="admin-email">
              Email address
              <Input
                aria-describedby={emailError ? "admin-email-error" : undefined}
                aria-invalid={emailError ? "true" : undefined}
                autoComplete="username"
                id="admin-email"
                name="email"
                onChange={(event) => {
                  setEmail(event.target.value);
                  if (emailError) setEmailError("");
                }}
                ref={emailRef}
                required
                type="email"
                value={email}
              />
              {emailError && (
                <span className="field-error text-destructive" id="admin-email-error" role="alert">
                  {emailError}
                </span>
              )}
            </Label>
            <Label className="field-label" htmlFor="admin-password">
              Password
              <Input
                aria-describedby={passwordError ? "admin-password-error" : undefined}
                aria-invalid={passwordError ? "true" : undefined}
                autoComplete="current-password"
                id="admin-password"
                name="password"
                onChange={(event) => {
                  setPassword(event.target.value);
                  if (passwordError) setPasswordError("");
                }}
                ref={passwordRef}
                required
                type="password"
                value={password}
              />
              {passwordError && (
                <span className="field-error text-destructive" id="admin-password-error" role="alert">
                  {passwordError}
                </span>
              )}
            </Label>
            <Button
              variant="default"
              loading={submitting}
              disabled={submitting}
              type="submit"
              className={cn("button button-primary button-wide", "w-full")}>
              {submitting ? "Verifying…" : "Sign in"}
            </Button>
          </form>
          <p className="login-footnote">
            Access is restricted to Platform Admins.{" "}
            <Link href="/admin/login">Return to sign in</Link>
          </p>
          <p className="login-footnote">
            <Link href="/forgot-password">Forgot your password?</Link>
          </p>
          <p className="login-footnote">
            University member?{" "}
            <Link href="/university/login">Sign in to your university workspace</Link>
          </p>
        </div>
      </section>
    </main>
  );
}

export default function LoginPage() {
  return (
    <Suspense fallback={<main className="center-state"><Loading inline label="Loading sign in" /></main>}>
      <LoginForm />
    </Suspense>
  );
}
