"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { FormEvent, Suspense, useState } from "react";
import { SiteFooter, SiteHeader } from "../../components/site/site-chrome";
import styles from "../../components/site/site.module.css";
import { apiRequest, errorMessage } from "../../lib/admin-api";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

const MIN_LENGTH = 12;

/**
 * Account activation after a verified subscription payment. The emailed one-time token is a
 * password-reset token with a longer lifetime, so this page reuses POST /auth/reset-password.
 */
function ActivationForm() {
  const router = useRouter();
  const token = useSearchParams().get("token") ?? "";
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [show, setShow] = useState(false);
  const [error, setError] = useState("");
  const [submitting, setSubmitting] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    if (password.length < MIN_LENGTH) return setError(`Use at least ${MIN_LENGTH} characters.`);
    if (password !== confirm) return setError("The two passwords do not match.");
    setSubmitting(true);
    try {
      await apiRequest("/auth/reset-password", { method: "POST", body: JSON.stringify({ token, password }) });
      router.replace("/university/login?reason=activated");
    } catch (failure) {
      const message = errorMessage(failure);
      setError(
        /invalid or has expired/i.test(message)
          ? "This activation link has expired or was already used. Open your registration status page from the earlier email and choose “Send the activation email again”, or use Forgot password with your official email."
          : message,
      );
      setSubmitting(false);
    }
  }

  return (
    <main className={styles.formPage} id="main">
      <div className={`${styles.wrap} ${styles.formGrid}`}>
        <div>
          <h1 className={styles.pageTitle}>Activate your account</h1>
          <p className={styles.intro}>Choose the password for your organization&apos;s owner account. You will sign in with your official email address.</p>
        </div>
        <div className={styles.panel}>
          {!token ? (
            <p className={styles.alert} role="alert">
              This activation link is incomplete. Open the link from your activation email again.
            </p>
          ) : (
            <form noValidate onSubmit={submit}>
              {error && (
                <p className={styles.alert} role="alert">
                  {error}
                </p>
              )}
              <div className={styles.fields}>
                <div className={`${styles.field} ${styles.full}`}>
                  <Label htmlFor="act-password">New password</Label>
                  <Input aria-describedby="act-password-hint" autoComplete="new-password" id="act-password" onChange={(e) => setPassword(e.target.value)} type={show ? "text" : "password"} value={password} />
                  <span className={styles.hint} id="act-password-hint">
                    At least {MIN_LENGTH} characters. A long phrase is easier to remember than a short complicated one.
                  </span>
                </div>
                <div className={`${styles.field} ${styles.full}`}>
                  <Label htmlFor="act-confirm">Repeat the password</Label>
                  <Input autoComplete="new-password" id="act-confirm" onChange={(e) => setConfirm(e.target.value)} type={show ? "text" : "password"} value={confirm} />
                </div>
              </div>
              <div className={styles.formFoot} style={{ marginTop: 22 }}>
                <Button
                  variant="default"
                  size="lg"
                  loading={submitting}
                  disabled={submitting}
                  type="submit"
                  className={styles.button}>
                  {submitting ? "Activating…" : "Activate account"}
                </Button>
                <Button
                  variant="link"
                  size="sm"
                  onClick={() => setShow((value) => !value)}
                  type="button"
                  className={`${styles.buttonQuiet} ${styles.buttonSmall}`}>
                  {show ? "Hide passwords" : "Show passwords"}
                </Button>
              </div>
            </form>
          )}
          <p className={styles.formFoot} style={{ marginTop: 24 }}>
            <span>
              Already activated? <Link href="/university/login">Sign in</Link>
            </span>
          </p>
        </div>
      </div>
    </main>
  );
}

export default function ActivatePage() {
  return (
    <div className={styles.site}>
      <SiteHeader />
      <Suspense fallback={null}>
        <ActivationForm />
      </Suspense>
      <SiteFooter />
    </div>
  );
}
