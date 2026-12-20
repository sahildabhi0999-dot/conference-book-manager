"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Suspense, useCallback, useEffect, useRef, useState } from "react";
import { SiteFooter, SiteHeader } from "../../../../components/site/site-chrome";
import styles from "../../../../components/site/site.module.css";
import { ApiError, errorMessage } from "../../../../lib/admin-api";
import {
  ACCESS_STORAGE_KEY,
  durationLabel,
  formatPrice,
  getPlans,
  getRegistrationStatus,
  MOCK_LABEL,
  ORGANIZATION_LABELS,
  resendActivation,
  simulateMockPayment,
  startCheckout,
  verifyPayment,
  type Access,
  type Checkout,
  type CheckoutResult,
  type MockOutcome,
  type RegistrationStatus,
} from "../../../../lib/subscriptions-api";
import { Button } from "@/components/ui/button";
import { Loading } from "@/components/ui/loading";

type RazorpayFailure = { error?: { description?: string; reason?: string } };
type RazorpayInstance = { open: () => void; on: (event: "payment.failed", handler: (failure: RazorpayFailure) => void) => void };
declare global {
  interface Window {
    Razorpay?: new (options: Record<string, unknown>) => RazorpayInstance;
  }
}

const CHECKOUT_SCRIPT = "https://checkout.razorpay.com/v1/checkout.js";
const POLL_MS = 3000;
const POLL_LIMIT_MS = 120_000;

/** Local, not-yet-authoritative moments in the checkout. The backend's status is always shown alongside. */
type Phase =
  | { kind: "idle" }
  | { kind: "opening" }
  | { kind: "cancelled" }
  | { kind: "failed"; reason: string }
  | { kind: "verifying" }
  | { kind: "pending" }
  | { kind: "error"; message: string };

function loadCheckoutScript(): Promise<void> {
  if (window.Razorpay) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const existing = document.querySelector<HTMLScriptElement>(`script[src="${CHECKOUT_SCRIPT}"]`);
    const script = existing ?? document.createElement("script");
    script.addEventListener("load", () => resolve(), { once: true });
    script.addEventListener("error", () => reject(new Error("The payment window could not be loaded. Check your connection and try again.")), { once: true });
    if (!existing) {
      script.src = CHECKOUT_SCRIPT;
      script.async = true;
      document.body.appendChild(script);
    }
  });
}

function readAccess(params: URLSearchParams): Access | null {
  const reference = params.get("ref");
  const key = params.get("key");
  if (reference && key) {
    const access = { reference, access_key: key };
    try {
      window.sessionStorage.setItem(ACCESS_STORAGE_KEY, JSON.stringify(access));
    } catch {
      /* ignore */
    }
    // Keep the private key out of the address bar, history and screenshots.
    window.history.replaceState(null, "", `${window.location.pathname}?ref=${encodeURIComponent(reference)}`);
    return access;
  }
  try {
    const stored = JSON.parse(window.sessionStorage.getItem(ACCESS_STORAGE_KEY) || "null") as Access | null;
    if (stored && (!reference || stored.reference === reference)) return stored;
  } catch {
    /* ignore */
  }
  return null;
}

/** Development payment simulator: shown on every screen where a simulated payment can appear. */
function MockBanner() {
  return (
    <p className={styles.mockBanner} role="note">
      <strong>{MOCK_LABEL}</strong>
      <span>Development payment simulator. Payments on this page are simulated: no money is charged and none of them is a Razorpay payment.</span>
    </p>
  );
}

function Receipt({ status }: { status: RegistrationStatus }) {
  const plan = status.plan;
  const payment = status.payment;
  const simulated = Boolean(payment?.is_mock);
  const rows: [string, React.ReactNode][] = [];
  if (status.organization_code) rows.push(["Organization ID", <span className={styles.code} key="code">{status.organization_code}</span>]);
  rows.push(["Organization", status.organization_name]);
  rows.push(["Account type", ORGANIZATION_LABELS[status.organization_type]]);
  if (plan) rows.push(["Plan", `${plan.name}, ${durationLabel(plan.duration_months)}`]);
  const amount = payment ? formatPrice(payment.amount_minor, payment.currency) : plan ? formatPrice(plan.price_minor, plan.currency) : null;
  if (amount) rows.push([simulated ? "Amount (simulated, not charged)" : status.state === "activated" ? "Amount paid" : "Amount", amount]);
  if (simulated) rows.push(["Payment type", <strong key="mock">{MOCK_LABEL}</strong>]);
  if (payment?.transaction_reference) rows.push([simulated ? "Simulated transaction reference" : "Transaction reference", payment.transaction_reference]);
  if (status.subscription)
    rows.push([
      "Subscription",
      `${new Date(status.subscription.starts_at).toLocaleDateString()} to ${new Date(status.subscription.ends_at).toLocaleDateString()}`,
    ]);
  rows.push(["Contact email", status.contact_email]);
  rows.push(["Registration reference", status.reference]);
  return (
    <dl className={styles.receipt}>
      {rows.map(([label, value]) => (
        <div key={label}>
          <dt>{label}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  );
}

function PaymentPage() {
  const params = useSearchParams();
  const [access, setAccess] = useState<Access | null>(null);
  const [ready, setReady] = useState(false);
  const [status, setStatus] = useState<RegistrationStatus | null>(null);
  const [loadError, setLoadError] = useState("");
  const [phase, setPhase] = useState<Phase>({ kind: "idle" });
  const [testMode, setTestMode] = useState(false);
  // Development payment simulator (TEST / MOCK PAYMENT): known from the plans endpoint or the checkout.
  const [mockMode, setMockMode] = useState(false);
  const [mockOrder, setMockOrder] = useState<Checkout | null>(null);
  const mockRef = useRef<HTMLElement>(null);
  const [resendNote, setResendNote] = useState("");
  const pollStarted = useRef<number | null>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);

  const refresh = useCallback(async (current: Access) => {
    try {
      const next = await getRegistrationStatus(current);
      setStatus(next);
      return next;
    } catch (failure) {
      // 404: unknown or wrong key; 422: a damaged link (malformed reference or key).
      setLoadError(failure instanceof ApiError && (failure.status === 404 || failure.status === 422) ? "notfound" : errorMessage(failure));
      return null;
    }
  }, []);

  useEffect(() => {
    const found = readAccess(new URLSearchParams(params.toString()));
    setAccess(found);
    setReady(true);
    if (found) void refresh(found);
    getPlans()
      .then((data) => setMockMode(Boolean(data.mock_mode)))
      .catch(() => undefined);
  }, [params, refresh]);

  useEffect(() => {
    if (mockOrder) mockRef.current?.focus();
  }, [mockOrder]);

  // Keep asking the backend while the payment is being confirmed or the activation email is being sent.
  useEffect(() => {
    if (!access || !status) return;
    const waitingForPayment = (phase.kind === "verifying" || phase.kind === "pending") && status.state !== "activated" && status.state !== "payment_issue";
    const waitingForEmail = status.state === "activated" && status.activation_email_status === "pending";
    if (!waitingForPayment && !waitingForEmail) {
      pollStarted.current = null;
      return;
    }
    pollStarted.current ??= Date.now();
    if (Date.now() - pollStarted.current > POLL_LIMIT_MS) {
      if (waitingForPayment) setPhase({ kind: "pending" });
      return;
    }
    const timer = window.setTimeout(() => void refresh(access), POLL_MS);
    return () => window.clearTimeout(timer);
  }, [access, status, phase, refresh]);

  useEffect(() => {
    if (status?.state === "activated") headingRef.current?.focus();
  }, [status?.state]);

  async function pay() {
    if (!access || !status) return;
    setPhase({ kind: "opening" });
    try {
      const order = await startCheckout(access);
      setTestMode(order.test_mode);
      if (order.mock || order.provider === "mock") {
        // Development only: the on-page simulator replaces Razorpay Checkout. Nothing is loaded from Razorpay.
        setMockMode(true);
        setMockOrder(order);
        setPhase({ kind: "idle" });
        return;
      }
      await loadCheckoutScript();
      if (!window.Razorpay) throw new Error("The payment window could not be loaded.");
      const checkout = new window.Razorpay({
        key: order.key_id,
        order_id: order.order_id,
        amount: order.amount_minor,
        currency: order.currency,
        name: "ConferenceBookManager",
        description: order.description,
        prefill: order.prefill,
        notes: { registration: access.reference },
        theme: { color: "#14213d" },
        handler: async (result: CheckoutResult) => {
          // The browser only passes the result on. The server checks the signature and asks Razorpay.
          setPhase({ kind: "verifying" });
          try {
            const verified = await verifyPayment(access, result);
            setStatus(verified.status);
            if (verified.status.state !== "activated") setPhase({ kind: verified.outcome === "pending" ? "verifying" : "idle" });
          } catch (failure) {
            setPhase({ kind: "error", message: errorMessage(failure) });
            void refresh(access);
          }
        },
        modal: {
          ondismiss: () => setPhase((current) => (current.kind === "opening" || current.kind === "idle" ? { kind: "cancelled" } : current)),
        },
      });
      checkout.on("payment.failed", (failure) => {
        setPhase({ kind: "failed", reason: failure.error?.description || "The payment was declined." });
      });
      checkout.open();
      setPhase((current) => (current.kind === "opening" ? { kind: "idle" } : current));
    } catch (failure) {
      setPhase({ kind: "error", message: errorMessage(failure) });
    }
  }

  async function simulate(outcome: MockOutcome) {
    if (!access || !mockOrder) return;
    const orderId = mockOrder.order_id;
    setMockOrder(null);
    setPhase({ kind: "verifying" });
    try {
      const result = await simulateMockPayment(access, orderId, outcome);
      setStatus(result.status);
      if (outcome === "cancel") setPhase({ kind: "cancelled" });
      else if (outcome === "failure") setPhase({ kind: "failed", reason: result.status.payment?.failure_reason || "The simulated payment was declined." });
      else setPhase({ kind: "idle" });
    } catch (failure) {
      setPhase({ kind: "error", message: errorMessage(failure) });
      void refresh(access);
    }
  }

  async function resend() {
    if (!access) return;
    setResendNote("");
    try {
      setStatus(await resendActivation(access));
      setResendNote("A new activation email is on its way. Earlier links no longer work.");
    } catch (failure) {
      setResendNote(errorMessage(failure));
    }
  }

  if (!ready) return null;

  if (!access || loadError === "notfound") {
    return (
      <main className={styles.formPage} id="main">
        <div className={styles.wrap} style={{ maxWidth: 720 }}>
          <h1 className={styles.pageTitle}>Registration not found</h1>
          <p className={styles.intro}>
            Open the link from your “Continue your registration” email to pay or check your registration. If you have not registered yet, start
            with a plan.
          </p>
          <div className={styles.heroActions}>
            <Button asChild variant="default" size="lg"><Link href="/#plans" className={styles.button}>
                See plans
              </Link></Button>
            <Button asChild variant="outline" size="lg"><Link href="/university/register" className={styles.buttonQuiet}>
                Register
              </Link></Button>
          </div>
        </div>
      </main>
    );
  }

  if (!status) {
    return (
      <main className={styles.formPage} id="main">
        <div className={styles.wrap} style={{ maxWidth: 720 }}>
          {loadError ? (
            <p className={styles.alert} role="alert">
              {loadError}{" "}
              <Button
                variant="outline"
                size="sm"
                onClick={() => void refresh(access)}
                type="button"
                className={`${styles.buttonQuiet} ${styles.buttonSmall}`}>
                Try again
              </Button>
            </p>
          ) : (
            <p aria-live="polite"><Loading inline label="Loading your registration" /></p>
          )}
        </div>
      </main>
    );
  }

  const simulated = mockMode || Boolean(status.payment?.is_mock);

  if (status.state === "activated") {
    const emailState = status.activation_email_status;
    const mockPaid = Boolean(status.payment?.is_mock);
    return (
      <main className={styles.formPage} id="main">
        <div className={styles.wrap} style={{ maxWidth: 820 }}>
          {mockPaid && <MockBanner />}
          <div className={styles.statusTitle}>
            <span aria-hidden="true" className={styles.seal}>
              ✓
            </span>
            <h1 className={styles.pageTitle} ref={headingRef} style={{ margin: 0 }} tabIndex={-1}>
              {mockPaid ? "Test payment received" : "Payment received"}
            </h1>
          </div>
          <p className={styles.intro} style={{ marginTop: 16 }}>
            {mockPaid
              ? `${status.organization_name} is registered and its ${status.plan?.name ?? "annual"} subscription is active for testing. The payment was simulated by the development payment simulator: no money was charged and it is not a Razorpay payment.`
              : `${status.organization_name} is registered and its ${status.plan?.name ?? "annual"} subscription is active. Our server confirmed the payment with Razorpay.`}
          </p>
          <Receipt status={status} />
          <h2 className={styles.h3}>What happens next</h2>
          <ol className={styles.nextSteps}>
            <li>
              Open the email we sent to <strong>{status.contact_email}</strong> and choose the link to set your password. The link works once and expires
              after 72 hours.
            </li>
            <li>Sign in with that email address and your new password.</li>
            <li>Invite your colleagues from Staff, then open your first conference.</li>
          </ol>
          <div aria-live="polite" role="status" style={{ marginTop: 24 }}>
            {emailState === "pending" && <p className={styles.info}><Loading inline label="Sending the activation email" /></p>}
            {emailState === "sent" && <p className={styles.info}>Activation email sent. Check your spam folder if it has not arrived in a few minutes.</p>}
            {(emailState === "not_configured" || emailState === "failed") && (
              <p className={styles.alert}>
                Your account is active, but the activation email could not be sent yet. Try sending it again; if it still does not arrive, contact
                support with your organization ID.
              </p>
            )}
            {resendNote && <p className={styles.info}>{resendNote}</p>}
          </div>
          <div className={styles.heroActions}>
            <Button asChild variant="default" size="lg"><Link href="/university/login" className={styles.button}>
                Go to sign in
              </Link></Button>
            <Button
              variant="outline"
              size="lg"
              disabled={emailState === "pending"}
              onClick={() => void resend()}
              type="button"
              className={styles.buttonQuiet}>
              Send the activation email again
            </Button>
          </div>
        </div>
      </main>
    );
  }

  const amount = status.plan ? formatPrice(status.plan.price_minor, status.plan.currency) : "";
  const busy = phase.kind === "opening" || phase.kind === "verifying";
  return (
    <main className={styles.formPage} id="main">
      {simulated && (
        <div className={styles.wrap}>
          <MockBanner />
        </div>
      )}
      <div className={`${styles.wrap} ${styles.formGrid}`}>
        <div>
          <h1 className={styles.pageTitle}>{status.state === "payment_issue" ? "We are checking your payment" : "Complete your payment"}</h1>
          <p className={styles.intro}>
            {status.state === "payment_issue"
              ? "Razorpay reported a payment that does not match this registration, so nothing was activated automatically. Our team has been alerted and will contact you."
              : "Your registration is saved. Pay now, or come back later with the link we emailed you: nothing is lost if you stop here."}
          </p>
        </div>
        <div className={styles.panel}>
          <div aria-live="polite" role="status">
            {phase.kind === "cancelled" && <p className={styles.info}>Payment cancelled. Nothing was charged, and your registration is kept.</p>}
            {phase.kind === "failed" && (
              <p className={styles.alert}>
                Payment failed: {phase.reason} Nothing was charged. You can try again with another method.
              </p>
            )}
            {phase.kind === "verifying" && (
              <p className={styles.info}>
                {simulated ? `Recording the simulated ${MOCK_LABEL}…` : "Confirming your payment with Razorpay… Please keep this page open."}
              </p>
            )}
            {phase.kind === "pending" && (
              <p className={styles.info}>
                Your payment is waiting for confirmation from Razorpay. This can take a few minutes. We will email {status.contact_email} as soon as the
                account is active; you can close this page.
              </p>
            )}
            {phase.kind === "error" && <p className={styles.alert}>{phase.message}</p>}
            {phase.kind === "idle" && status.state === "payment_failed" && (
              <p className={styles.alert}>
                Your last payment attempt did not go through{status.payment?.failure_reason ? `: ${status.payment.failure_reason}` : "."} You can try
                again.
              </p>
            )}
            {status.state === "payment_issue" && (
              <p className={styles.alert}>Please do not pay again. Quote your registration reference if you contact us.</p>
            )}
          </div>
          {mockOrder && (
            <section aria-labelledby="mock-checkout-title" className={styles.mockCheckout} ref={mockRef} tabIndex={-1}>
              <p className={styles.mockTag}>{MOCK_LABEL}</p>
              <h2 className={styles.h3} id="mock-checkout-title">
                Test checkout (development only)
              </h2>
              <p>
                This stands in for the payment window. Choose what should happen. No money is charged, nothing is sent to Razorpay, and the result is
                recorded as a {MOCK_LABEL}.
              </p>
              <dl className={styles.receipt}>
                <div>
                  <dt>Amount (simulated)</dt>
                  <dd>{formatPrice(mockOrder.amount_minor, mockOrder.currency)}</dd>
                </div>
                <div>
                  <dt>Test order reference</dt>
                  <dd>{mockOrder.order_id}</dd>
                </div>
              </dl>
              <div className={styles.mockActions}>
                <Button
                  variant="default"
                  size="lg"
                  onClick={() => void simulate("success")}
                  type="button"
                  className={styles.button}>
                  Simulate successful payment
                </Button>
                <Button
                  variant="outline"
                  size="lg"
                  onClick={() => void simulate("failure")}
                  type="button"
                  className={styles.buttonQuiet}>
                  Simulate failed payment
                </Button>
                <Button
                  variant="outline"
                  size="lg"
                  onClick={() => void simulate("cancel")}
                  type="button"
                  className={styles.buttonQuiet}>
                  Cancel payment
                </Button>
              </div>
            </section>
          )}
          <Receipt status={status} />
          {status.state !== "payment_issue" && !mockOrder && (
            <div className={styles.formFoot}>
              <Button
                variant="default"
                size="lg"
                loading={phase.kind === "opening"}
                disabled={busy}
                onClick={() => void pay()}
                type="button"
                className={styles.button}>
                {phase.kind === "opening"
                  ? "Opening the payment window…"
                  : simulated
                    ? status.payment || phase.kind !== "idle"
                      ? `Pay ${amount} again (test)`
                      : `Pay ${amount} (test)`
                    : status.payment || phase.kind !== "idle"
                      ? `Pay ${amount} again`
                      : `Pay ${amount} securely`}
              </Button>
              <span>
                {simulated
                  ? `${MOCK_LABEL} mode: the payment is simulated on this page. No money is charged.`
                  : `UPI, cards and net banking through Razorpay. ${testMode ? "Test mode: no real money is charged." : ""}`}
              </span>
            </div>
          )}
        </div>
      </div>
    </main>
  );
}

export default function RegistrationPaymentPage() {
  return (
    <div className={styles.site}>
      <SiteHeader />
      <Suspense fallback={null}>
        <PaymentPage />
      </Suspense>
      <SiteFooter />
    </div>
  );
}
