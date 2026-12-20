import { apiRequest } from "./admin-api";

/** Shown on everything produced by the development payment simulator (never a real payment). */
export const MOCK_LABEL = "TEST / MOCK PAYMENT";

/** Where this tab keeps the private access to a registration (also sent by email). */
export const ACCESS_STORAGE_KEY = "cbm.registration.access";

export type Plan = {
  code: string;
  name: string;
  summary: string;
  price_minor: number;
  currency: string;
  duration_months: number;
  features: string[];
  limits: Record<string, number | null>;
  is_placeholder: boolean;
  is_featured: boolean;
};

export type PlansResponse = {
  plans: Plan[];
  payments_enabled: boolean;
  test_mode: boolean;
  /** Development-only payment simulator is active: payments are TEST / MOCK, no money moves. */
  mock_mode?: boolean;
  support_email: string | null;
};

export type OrganizationType = "university" | "independent_organizer";

export type RegistrationForm = {
  plan_code: string;
  organization_type: OrganizationType;
  organization_name: string;
  contact_name: string;
  designation: string;
  official_email: string;
  phone: string;
  website: string;
  address: string;
};

export type RegistrationState = "awaiting_payment" | "payment_failed" | "payment_issue" | "activated";

export type RegistrationStatus = {
  reference: string;
  state: RegistrationState;
  organization_name: string;
  organization_type: OrganizationType;
  contact_email: string;
  plan: Plan | null;
  payment: {
    status: string;
    provider?: string;
    /** Simulated by the development payment simulator (not a Razorpay payment). */
    is_mock?: boolean;
    transaction_reference: string | null;
    order_reference: string;
    amount_minor: number;
    currency: string;
    failure_reason: string | null;
    verified_at: string | null;
  } | null;
  organization_code: string | null;
  subscription: { starts_at: string; ends_at: string; status: string } | null;
  activation_email_status: "pending" | "sent" | "not_configured" | "failed" | null;
};

export type Access = { reference: string; access_key: string };

export type Checkout = {
  provider: "razorpay" | "mock";
  /** True for the development payment simulator: open the on-page simulator, not Razorpay Checkout. */
  mock?: boolean;
  key_id: string;
  test_mode: boolean;
  order_id: string;
  amount_minor: number;
  currency: string;
  description: string;
  prefill: { name: string; email: string; contact: string };
};

export type CheckoutResult = { razorpay_order_id: string; razorpay_payment_id: string; razorpay_signature: string };

const post = <T>(path: string, body: unknown) => apiRequest<T>(path, { method: "POST", body: JSON.stringify(body) });

export const getPlans = () => apiRequest<PlansResponse>("/subscriptions/plans");
export const createRegistration = (form: RegistrationForm) =>
  post<{ reference: string; access_key: string; status: RegistrationStatus }>("/subscriptions/registrations", {
    ...form,
    website: form.website.trim() || null,
  });
export const getRegistrationStatus = (access: Access) => post<RegistrationStatus>("/subscriptions/registrations/status", access);
export const startCheckout = (access: Access) => post<Checkout>("/subscriptions/registrations/checkout", access);
export const verifyPayment = (access: Access, result: CheckoutResult) =>
  post<{ outcome: string; status: RegistrationStatus }>("/subscriptions/payments/verify", { ...access, ...result });
export const resendActivation = (access: Access) => post<RegistrationStatus>("/subscriptions/registrations/resend-activation", access);

export type MockOutcome = "success" | "failure" | "cancel";
/** Development only: the API answers 404 unless MOCK_PAYMENTS_ENABLED is on in development or test. */
export const simulateMockPayment = (access: Access, orderId: string, outcome: MockOutcome) =>
  post<{ outcome: string; simulated: true; label: string; status: RegistrationStatus }>("/subscriptions/mock-payments/simulate", {
    ...access,
    order_id: orderId,
    outcome,
  });

/** "₹74,999" (Indian digit grouping) from an amount in paise. */
export function formatPrice(amountMinor: number, currency: string): string {
  const major = amountMinor / 100;
  return new Intl.NumberFormat(currency === "INR" ? "en-IN" : "en", {
    style: "currency",
    currency,
    maximumFractionDigits: Number.isInteger(major) ? 0 : 2,
  }).format(major);
}

export function durationLabel(months: number): string {
  if (months % 12 === 0) return months === 12 ? "12-month subscription" : `${months / 12}-year subscription`;
  return `${months}-month subscription`;
}

const LIMIT_LABELS: Record<string, [string, string]> = {
  conferences_per_year: ["conference a year", "conferences a year"],
  staff_seats: ["staff seat", "staff seats"],
};

/** Human-readable usage limits; null means unlimited. Unknown keys are shown as-is. */
export function limitLines(limits: Record<string, number | null>): string[] {
  return Object.entries(limits).map(([key, value]) => {
    const [one, many] = LIMIT_LABELS[key] ?? [key.replace(/_/g, " "), key.replace(/_/g, " ")];
    if (value === null) return `Unlimited ${many}`;
    return `Up to ${value} ${value === 1 ? one : many}`;
  });
}

export const ORGANIZATION_LABELS: Record<OrganizationType, string> = {
  university: "University",
  independent_organizer: "Independent conference organizer",
};
