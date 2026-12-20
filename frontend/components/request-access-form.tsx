"use client";

import { AuthAside } from "./auth-aside";
import Link from "next/link";
import { FormEvent, useState } from "react";
import { ApiError, errorMessage, fieldErrors, submitUniversityRegistration } from "../lib/admin-api";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

/** The original request-access form (reviewed by a platform admin, no payment). Unchanged behaviour. */
export function RequestAccessForm() {
  const [universityName, setUniversityName] = useState("");
  const [contactName, setContactName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [done, setDone] = useState("");

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    setErrors({});
    if (password !== confirm) {
      setErrors({ confirm: "Passwords do not match." });
      return;
    }
    setSubmitting(true);
    try {
      const response = await submitUniversityRegistration({
        university_name: universityName,
        contact_name: contactName,
        contact_email: email,
        password,
      });
      setDone(response.message);
      setPassword("");
      setConfirm("");
    } catch (requestError) {
      setErrors(fieldErrors(requestError));
      setError(requestError instanceof ApiError ? requestError.message : errorMessage(requestError));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <main className="login university-login">
      <AuthAside label="Request access" foot={["Reviewed by a platform administrator", "No payment needed"]} />
      <section className="login-panel">
        <div className="login-form-wrap">
          <p className="eyebrow">University registration</p>
          <h2>Request access for your university.</h2>
          <p className="muted">
            A platform administrator reviews every request. You will be able to sign in with the
            email and password below once your university is approved.
          </p>
          {done ? (
            <div className="notice" role="status" aria-live="polite">
              {done}
            </div>
          ) : (
            <>
              {error && <div className="form-error" role="alert" aria-live="polite">{error}</div>}
              <form className="form-stack" onSubmit={submit}>
                <Label className="field-label" htmlFor="reg-university">
                  University name
                  <Input id="reg-university" maxLength={255} minLength={2} onChange={(e) => setUniversityName(e.target.value)} required value={universityName} />
                  {errors.university_name && <span className="field-error">{errors.university_name}</span>}
                </Label>
                <Label className="field-label" htmlFor="reg-contact">
                  Your name
                  <Input autoComplete="name" id="reg-contact" maxLength={255} minLength={2} onChange={(e) => setContactName(e.target.value)} required value={contactName} />
                  {errors.contact_name && <span className="field-error">{errors.contact_name}</span>}
                </Label>
                <Label className="field-label" htmlFor="reg-email">
                  Email address
                  <Input autoComplete="username" id="reg-email" onChange={(e) => setEmail(e.target.value)} required type="email" value={email} />
                  {errors.contact_email && <span className="field-error">{errors.contact_email}</span>}
                </Label>
                <Label className="field-label" htmlFor="reg-password">
                  Password
                  <Input autoComplete="new-password" id="reg-password" maxLength={128} minLength={12} onChange={(e) => setPassword(e.target.value)} required type="password" value={password} />
                  <span className="field-hint">At least 12 characters.</span>
                  {errors.password && <span className="field-error">{errors.password}</span>}
                </Label>
                <Label className="field-label" htmlFor="reg-confirm">
                  Confirm password
                  <Input autoComplete="new-password" id="reg-confirm" maxLength={128} onChange={(e) => setConfirm(e.target.value)} required type="password" value={confirm} />
                  {errors.confirm && <span className="field-error">{errors.confirm}</span>}
                </Label>
                <Button
                  variant="default"
                  size="lg"
                  loading={submitting}
                  disabled={submitting}
                  type="submit"
                  className={cn("button button-primary button-wide", "w-full")}>
                  {submitting ? "Submitting…" : "Submit request"}
                </Button>
              </form>
            </>
          )}
          <p className="login-footnote">
            Already approved? <Link href="/university/login">Sign in</Link>
          </p>
        </div>
      </section>
    </main>
  );
}
