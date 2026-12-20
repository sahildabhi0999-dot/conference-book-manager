"use client";

import Link from "next/link";
import { FormEvent, useState } from "react";
import { AuthAside } from "../../components/auth-aside";
import { ApiError, apiRequest } from "../../lib/admin-api";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

export default function ForgotPasswordPage() {
  const [email, setEmail] = useState("");
  const [error, setError] = useState("");
  const [sent, setSent] = useState("");
  const [submitting, setSubmitting] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    const trimmed = email.trim();
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(trimmed)) {
      setError("Enter the email address of your account.");
      return;
    }
    setSubmitting(true);
    try {
      const result = await apiRequest<{ message: string }>("/auth/forgot-password", {
        method: "POST",
        body: JSON.stringify({ email: trimmed }),
      });
      setSent(result.message);
    } catch (requestError) {
      setError(
        requestError instanceof ApiError && requestError.status === 429
          ? "Too many requests. Wait a while before asking for another link."
          : requestError instanceof Error
            ? requestError.message
            : "The request could not be completed. Try again.",
      );
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <main className="login university-login">
      <AuthAside label="Forgot your password?" />
      <section className="lg-form login-panel">
        <div>
          <p className="lbl">Account recovery</p>
          <h1>Reset your password</h1>
          {sent ? (
            <>
              <div className="notice" role="status" aria-live="polite">{sent}</div>
              <p className="fine">Check your inbox (and spam folder). The link works once and expires after 30 minutes.</p>
            </>
          ) : (
            <>
              {error && <div className="error-panel form-error" role="alert" aria-live="polite">{error}</div>}
              <p className="fine">Enter the email address you sign in with. We will send you a link to choose a new password.</p>
              <form className="form-stack" noValidate onSubmit={submit}>
                <Label className="field" htmlFor="fpEmail">
                  <span className="lbl">Email</span>
                  <Input
                    autoComplete="username"
                    className="inp"
                    id="fpEmail"
                    name="email"
                    onChange={(event) => setEmail(event.target.value)}
                    placeholder="name@institution.edu"
                    required
                    type="email"
                    value={email}
                  />
                </Label>
                <Button
                  variant="brand"
                  size="lg"
                  loading={submitting}
                  disabled={submitting}
                  type="submit"
                  className="btn primary button button-primary">
                  {submitting ? "Sending…" : "Send reset link"}
                </Button>
              </form>
            </>
          )}
          <p className="login-footnote" style={{ marginTop: "24px" }}>
            <Link href="/university/login">Back to university sign in</Link> · <Link href="/admin/login">Administrator sign in</Link>
          </p>
        </div>
      </section>
    </main>
  );
}
