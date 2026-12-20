"use client";

import Link from "next/link";
import { PosterWall } from "../../../components/site/poster-wall";
import { useRouter, useSearchParams } from "next/navigation";
import { FormEvent, Suspense, useRef, useState } from "react";
import { ApiError, apiRequest, MeResponse, revokeSession, signIn, UNIVERSITY_SESSION_KEY } from "../../../lib/admin-api";
import { isUniversityRole } from "../../../lib/roles";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Loading } from "@/components/ui/loading";
import { Label } from "@/components/ui/label";

function UniversityLoginForm() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [emailError, setEmailError] = useState("");
  const [passwordError, setPasswordError] = useState("");
  const [error, setError] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const emailRef = useRef<HTMLInputElement>(null);
  const passwordRef = useRef<HTMLInputElement>(null);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");

    const trimmedEmail = email.trim();
    const emailValid = /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(trimmedEmail);
    const passwordValid = password.length > 0;

    let hasValidationError = false;
    if (!emailValid) {
      setEmailError("Enter a valid institutional email address.");
      hasValidationError = true;
    } else {
      setEmailError("");
    }

    if (!passwordValid) {
      setPasswordError("Enter your password.");
      hasValidationError = true;
    } else {
      setPasswordError("");
    }

    if (hasValidationError) {
      return;
    }

    setSubmitting(true);
    let credentialsAccepted = false;
    try {
      const session = await signIn(trimmedEmail, password, "university");
      credentialsAccepted = true;
      const identity = await apiRequest<MeResponse>("/auth/me", {}, session);
      if (identity.is_platform_admin || !identity.university_id || !isUniversityRole(identity.role)) {
        await revokeSession(session);
        setError("This account does not have university access.");
        return;
      }
      window.sessionStorage.setItem(UNIVERSITY_SESSION_KEY, session);
      const redirectParam = searchParams.get("redirect");
      const destination = redirectParam && redirectParam.startsWith("/university") ? redirectParam : "/university";
      router.replace(destination);
    } catch (requestError) {
      if (requestError instanceof ApiError && requestError.status === 401) {
        const fieldErrors = credentialsAccepted ? {} : requestError.fields ?? {};
        if (fieldErrors.email) {
          setEmailError(fieldErrors.email);
          window.requestAnimationFrame(() => emailRef.current?.focus());
        } else if (fieldErrors.password) {
          setPasswordError(fieldErrors.password);
          window.requestAnimationFrame(() => passwordRef.current?.focus());
        } else {
          setError(
            credentialsAccepted
              ? "Your sign-in session could not be verified. Please try again."
              : requestError.message || "Invalid email or password.",
          );
        }
      } else if (requestError instanceof ApiError && requestError.status === 403) {
        setError("This account does not have active university access.");
      } else {
        setError(
          requestError instanceof Error
            ? requestError.message
            : "Sign in could not be completed. Try again.",
        );
      }
    } finally {
      setPassword("");
      setSubmitting(false);
    }
  }

  const reason = searchParams.get("reason");
  const notice =
    reason === "session"
      ? "Your session has expired. Sign in again to continue."
      : reason === "forbidden"
        ? "This account does not have university access."
        : reason === "activated"
          ? "Your password is set and your account is active. Sign in with your official email address."
          : "";

  return (
    <main className="login university-login">
      <section className="lg-art login-aside" aria-label="ConferenceBookManager introduction">
        <Link className="auth-brand" href="/">
          ConferenceBookManager
        </Link>
        <div className="auth-copy">
          <p className="auth-title">The whole conference, bound in two books.</p>
          <p className="lg-line">Turn accepted papers and posters into a typeset proceedings volume, ready for print.</p>
        </div>
        <PosterWall count={6} className="auth-wall" />
        <div className="lg-foot login-aside-footer">
          <span>Research Paper Book</span>
          <span>Poster Book</span>
        </div>
      </section>

      <section className="lg-form login-panel">
        <div>
          <p className="lbl">Editorial desk</p>
          <h1>Sign in</h1>
          {notice && <div className="notice" role="status" aria-live="polite">{notice}</div>}
          {error && <div className="error-panel form-error" role="alert" aria-live="polite">{error}</div>}
          <form className="form-stack" noValidate onSubmit={submit}>
            <Label className="field" htmlFor="lgEmail">
              <span className="lbl">Email</span>
              <Input
                aria-describedby={emailError ? "lgEmailMsg" : undefined}
                aria-invalid={emailError ? "true" : undefined}
                autoComplete="username"
                className={`inp ${emailError ? "bad" : ""}`}
                id="lgEmail"
                ref={emailRef}
                name="email"
                onChange={(event) => {
                  setEmail(event.target.value);
                  if (emailError) setEmailError("");
                }}
                placeholder="name@institution.edu"
                required
                type="email"
                value={email}
              />
              {emailError && (
                <div className="msg field-error" id="lgEmailMsg" role="alert">
                  {emailError}
                </div>
              )}
            </Label>

            <Label className="field" htmlFor="lgPw">
              <span className="lbl">Password</span>
              <span className="pwrow">
                <Input
                  aria-describedby={passwordError ? "lgPwMsg" : undefined}
                  aria-invalid={passwordError ? "true" : undefined}
                  autoComplete="current-password"
                  className={`inp ${passwordError ? "bad" : ""}`}
                  id="lgPw"
                  ref={passwordRef}
                  name="password"
                  onChange={(event) => {
                    setPassword(event.target.value);
                    if (passwordError) setPasswordError("");
                  }}
                  required
                  type={showPassword ? "text" : "password"}
                  value={password}
                />
                <Button
                  variant="link"
                  size="sm"
                  aria-label={showPassword ? "Hide password" : "Show password"}
                  id="lgShow"
                  onClick={() => setShowPassword((visible) => !visible)}
                  type="button">
                  {showPassword ? "Hide" : "Show"}
                </Button>
              </span>
              {passwordError && (
                <div className="msg field-error" id="lgPwMsg" role="alert">
                  {passwordError}
                </div>
              )}
            </Label>

            <div className="opts">
              <Button asChild variant="link" size="sm"><Link href="/forgot-password">Forgot password?</Link></Button>
            </div>

            <Button
              variant="brand"
              size="lg"
              loading={submitting}
              disabled={submitting}
              id="lgGo"
              type="submit"
              className="btn primary button button-primary">
              {submitting ? "Signing in…" : "Sign in"}
            </Button>
            <p className="fine">Sign in with an approved university account.</p>
          </form>
          <p className="login-footnote" style={{ marginTop: "24px" }}>
            New university? <Button asChild variant="link" size="sm"><Link href="/university/register">Request access</Link></Button>
          </p>
          <p className="login-footnote">
            Platform administrator? <Button asChild variant="link" size="sm"><Link href="/admin/login">Sign in to platform administration</Link></Button>
          </p>
        </div>
      </section>
    </main>
  );
}

export default function UniversityLoginPage() {
  return (
    <Suspense fallback={<main className="center-state"><Loading inline label="Loading sign in" /></main>}>
      <UniversityLoginForm />
    </Suspense>
  );
}
