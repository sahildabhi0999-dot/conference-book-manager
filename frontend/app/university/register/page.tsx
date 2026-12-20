"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { FormEvent, Suspense, useEffect, useMemo, useState } from "react";
import { RequestAccessForm } from "../../../components/request-access-form";
import { SiteFooter, SiteHeader } from "../../../components/site/site-chrome";
import styles from "../../../components/site/site.module.css";
import { ApiError, errorMessage, fieldErrors } from "../../../lib/admin-api";
import {
  createRegistration,
  durationLabel,
  formatPrice,
  getPlans,
  limitLines,
  type OrganizationType,
  type PlansResponse,
  type RegistrationForm,
  ACCESS_STORAGE_KEY,
} from "../../../lib/subscriptions-api";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";

const EMPTY: RegistrationForm = {
  plan_code: "",
  organization_type: "university",
  organization_name: "",
  contact_name: "",
  designation: "",
  official_email: "",
  phone: "",
  website: "",
  address: "",
};

/** Draft kept in this tab so an interrupted registration does not lose what was typed. */
const DRAFT_KEY = "cbm.registration.draft";

function SubscriptionRegistration() {
  const router = useRouter();
  const params = useSearchParams();
  const [plans, setPlans] = useState<PlansResponse | null>(null);
  const [loadError, setLoadError] = useState("");
  const [form, setForm] = useState<RegistrationForm>(EMPTY);
  const [draftLoaded, setDraftLoaded] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState("");
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    let draft: Partial<RegistrationForm> = {};
    try {
      draft = JSON.parse(window.sessionStorage.getItem(DRAFT_KEY) || "{}");
    } catch {
      draft = {};
    }
    setForm((current) => ({ ...current, ...draft }));
    setDraftLoaded(true);
    getPlans()
      .then((data) => {
        setPlans(data);
        const requested = params.get("plan");
        setForm((current) => {
          const chosen = data.plans.find((plan) => plan.code === requested)?.code;
          const kept = data.plans.find((plan) => plan.code === current.plan_code)?.code;
          const fallback = data.plans.find((plan) => plan.is_featured)?.code ?? data.plans[0]?.code ?? "";
          return { ...current, plan_code: chosen ?? kept ?? fallback };
        });
      })
      .catch((failure: unknown) => setLoadError(errorMessage(failure)));
  }, [params]);

  useEffect(() => {
    if (!draftLoaded) return;
    try {
      window.sessionStorage.setItem(DRAFT_KEY, JSON.stringify(form));
    } catch {
      /* private mode: the form still works, it just isn't kept */
    }
  }, [form, draftLoaded]);

  const plan = useMemo(() => plans?.plans.find((item) => item.code === form.plan_code) ?? null, [plans, form.plan_code]);
  const set = (field: keyof RegistrationForm) => (event: { target: { value: string } }) => setForm({ ...form, [field]: event.target.value });
  const isOrganizer = form.organization_type === "independent_organizer";

  function validate(): Record<string, string> {
    const found: Record<string, string> = {};
    if (!form.plan_code) found.plan_code = "Choose a plan.";
    if (form.organization_name.trim().length < 2) found.organization_name = "Enter the organization's name.";
    if (form.contact_name.trim().length < 2) found.contact_name = "Enter the contact person's name.";
    if (form.designation.trim().length < 2) found.designation = "Enter their designation, for example Dean of Research.";
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(form.official_email.trim())) found.official_email = "Enter a valid email address.";
    if ((form.phone.match(/\d/g) ?? []).length < 6) found.phone = "Enter a phone number with at least 6 digits.";
    if (form.address.trim().length < 5) found.address = "Enter the postal address.";
    return found;
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    const found = validate();
    setErrors(found);
    if (Object.keys(found).length) {
      document.getElementById(`reg-${Object.keys(found)[0]}`)?.focus();
      return;
    }
    setSubmitting(true);
    try {
      const created = await createRegistration(form);
      try {
        window.sessionStorage.setItem(ACCESS_STORAGE_KEY, JSON.stringify({ reference: created.reference, access_key: created.access_key }));
        window.sessionStorage.removeItem(DRAFT_KEY);
      } catch {
        /* the emailed link still works */
      }
      router.push(`/university/register/payment?ref=${encodeURIComponent(created.reference)}`);
    } catch (failure) {
      const fields = fieldErrors(failure);
      setErrors(fields);
      setError(failure instanceof ApiError ? failure.message : errorMessage(failure));
      setSubmitting(false);
    }
  }

  const field = (name: keyof RegistrationForm, label: string, input: React.ReactNode, hint?: string, full = false) => (
    <div className={`${styles.field} ${full ? styles.full : ""}`}>
      <Label htmlFor={`reg-${name}`}>{label}</Label>
      {input}
      {hint && !errors[name] && (
        <span className={styles.hint} id={`reg-${name}-hint`}>
          {hint}
        </span>
      )}
      {errors[name] && (
        <span className={styles.error} id={`reg-${name}-error`}>
          {errors[name]}
        </span>
      )}
    </div>
  );
  const describedBy = (name: string, hint?: boolean) => (errors[name] ? `reg-${name}-error` : hint ? `reg-${name}-hint` : undefined);

  return (
    <main className={styles.formPage} id="main">
      <div className={`${styles.wrap} ${styles.formGrid}`}>
        <aside className={styles.aside}>
          <h1 className={styles.pageTitle}>Register your organization</h1>
          <p className={styles.intro}>
            Tell us who you are, then pay securely. Your account is activated as soon as the payment is confirmed, and we email the contact person a
            link to set their password.
          </p>
          {plan && (
            <div className={styles.summary} aria-live="polite">
              <p className={styles.sansLabel}>Selected plan</p>
              <p className={styles.h3} style={{ marginBottom: 8 }}>
                {plan.name}
              </p>
              <p className={styles.price}>
                {formatPrice(plan.price_minor, plan.currency)}
                <span>per year</span>
              </p>
              <p className={styles.planMeta}>{durationLabel(plan.duration_months)}, billed once.</p>
              <ul className={styles.ticks}>
                {limitLines(plan.limits).map((line) => (
                  <li key={line}>{line}</li>
                ))}
              </ul>
              {plan.is_placeholder && (
                <p className={styles.hint} style={{ marginTop: 14 }}>
                  Sample price: final pricing has not been published yet.
                </p>
              )}
            </div>
          )}
          <p className={styles.formFoot} style={{ marginTop: 22 }}>
            <span>
              Already registered? <Link href="/university/login">Sign in</Link>
            </span>
          </p>
        </aside>

        <div className={styles.panel}>
          {loadError && (
            <p className={styles.alert} role="alert">
              Plans could not be loaded: {loadError}
            </p>
          )}
          {error && (
            <p className={styles.alert} role="alert">
              {error}
            </p>
          )}
          <form noValidate onSubmit={submit}>
            <fieldset className={styles.fieldset}>
              <legend className={styles.legend}>Plan</legend>
              <RadioGroup
                className={styles.choices}
                aria-describedby={describedBy("plan_code")}
                aria-label="Plan"
                name="plan"
                onValueChange={(code) => setForm({ ...form, plan_code: code })}
                value={form.plan_code}
              >
                {plans?.plans.map((option) => (
                  <Label className={styles.choice} key={option.code}>
                    <RadioGroupItem id={option.code === form.plan_code ? "reg-plan_code" : undefined} value={option.code} />
                    <b>{option.name}</b>
                    <span>
                      {formatPrice(option.price_minor, option.currency)} per year
                      {option.is_placeholder ? " (sample price)" : ""}
                    </span>
                  </Label>
                ))}
              </RadioGroup>
              {errors.plan_code && <span className={styles.error}>{errors.plan_code}</span>}
            </fieldset>

            <fieldset className={styles.fieldset}>
              <legend className={styles.legend}>Organization</legend>
              <RadioGroup
                className={styles.choices}
                aria-label="Organization type"
                name="organization_type"
                onValueChange={(value) => setForm({ ...form, organization_type: value as OrganizationType })}
                style={{ marginBottom: 20 }}
                value={form.organization_type}
              >
                {(
                  [
                    ["university", "University", "A university, college, school or department."],
                    ["independent_organizer", "Independent conference organizer", "A society, association or organizing committee."],
                  ] as [OrganizationType, string, string][]
                ).map(([value, label, help]) => (
                  <Label className={styles.choice} key={value}>
                    <RadioGroupItem value={value} />
                    <b>{label}</b>
                    <span>{help}</span>
                  </Label>
                ))}
              </RadioGroup>
              <div className={styles.fields}>
                {field(
                  "organization_name",
                  isOrganizer ? "Organization or conference name" : "University name",
                  <Input aria-describedby={describedBy("organization_name")} aria-invalid={Boolean(errors.organization_name)} autoComplete="organization" id="reg-organization_name" maxLength={255} onChange={set("organization_name")} value={form.organization_name} />,
                  undefined,
                  true,
                )}
                {field(
                  "website",
                  "Website (optional)",
                  <Input aria-describedby={describedBy("website", true)} aria-invalid={Boolean(errors.website)} autoComplete="url" id="reg-website" inputMode="url" maxLength={500} onChange={set("website")} value={form.website} />,
                  "For example www.university.edu",
                )}
                {field(
                  "phone",
                  "Phone number",
                  <Input aria-describedby={describedBy("phone", true)} aria-invalid={Boolean(errors.phone)} autoComplete="tel" id="reg-phone" inputMode="tel" maxLength={40} onChange={set("phone")} type="tel" value={form.phone} />,
                  "With country code, for example +91 98765 43210",
                )}
                {field(
                  "address",
                  "Postal address",
                  <Textarea aria-describedby={describedBy("address")} aria-invalid={Boolean(errors.address)} autoComplete="street-address" id="reg-address" maxLength={1000} onChange={set("address")} rows={3} value={form.address} />,
                  undefined,
                  true,
                )}
              </div>
            </fieldset>

            <fieldset className={styles.fieldset}>
              <legend className={styles.legend}>Contact person</legend>
              <div className={styles.fields}>
                {field(
                  "contact_name",
                  "Full name",
                  <Input aria-describedby={describedBy("contact_name")} aria-invalid={Boolean(errors.contact_name)} autoComplete="name" id="reg-contact_name" maxLength={255} onChange={set("contact_name")} value={form.contact_name} />,
                )}
                {field(
                  "designation",
                  "Designation",
                  <Input aria-describedby={describedBy("designation", true)} aria-invalid={Boolean(errors.designation)} autoComplete="organization-title" id="reg-designation" maxLength={255} onChange={set("designation")} value={form.designation} />,
                  "For example Dean of Research or Conference Chair",
                )}
                {field(
                  "official_email",
                  "Official email",
                  <Input aria-describedby={describedBy("official_email", true)} aria-invalid={Boolean(errors.official_email)} autoComplete="email" id="reg-official_email" inputMode="email" maxLength={320} onChange={set("official_email")} type="email" value={form.official_email} />,
                  "This becomes the owner's sign-in. The activation link is sent here.",
                  true,
                )}
              </div>
            </fieldset>

            <div className={styles.formFoot}>
              <Button
                variant="default"
                size="lg"
                loading={submitting}
                disabled={submitting || !plans}
                type="submit"
                className={styles.button}>
                {submitting ? "Saving your registration…" : "Continue to payment"}
              </Button>
              <span>You will see the amount before paying. Nothing is charged yet.</span>
            </div>
          </form>
          <p className={styles.formFoot} style={{ marginTop: 28 }}>
            <span>
              Need access without an online subscription? <Link href="/university/register?mode=request">Request access for review</Link>.
            </span>
          </p>
        </div>
      </div>
    </main>
  );
}

function RegisterRouter() {
  const params = useSearchParams();
  if (params.get("mode") === "request") return <RequestAccessForm />;
  return (
    <div className={styles.site}>
      <SiteHeader />
      <SubscriptionRegistration />
      <SiteFooter />
    </div>
  );
}

export default function UniversityRegisterPage() {
  return (
    <Suspense fallback={null}>
      <RegisterRouter />
    </Suspense>
  );
}
