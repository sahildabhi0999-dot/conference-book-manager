# Public site, annual subscriptions and Razorpay payments

The public site at `/` introduces ConferenceBookManager and lists the annual plans. A visitor chooses a
plan, registers their organization (a university or an independent conference organizer) at
`/university/register`, and pays at `/university/register/payment`. The account is activated only
after the server has verified the payment with Razorpay. The contact person then receives an email
with a one-time link to set their password (`/activate`).

The original admin-reviewed request form is still available at `/university/register?mode=request`,
and administrators can still create universities by hand.

## How payment is verified

The browser is never trusted. A payment counts only when one of these happens:

1. **Checkout callback.** The server checks `razorpay_signature` (HMAC-SHA256 of
   `<stored order id>|<payment id>` with the key secret). It then fetches the payment from Razorpay's
   API and requires that it is `captured`, belongs to that order, and has exactly the stored amount
   and currency.
2. **Webhook** (`payment.captured`, `order.paid`, `payment.failed`). The server checks
   `X-Razorpay-Signature` (HMAC-SHA256 of the raw body with the webhook secret). Each
   `x-razorpay-event-id` is stored once, so a repeated delivery is acknowledged without being
   processed again.

Both paths lock the payment row and activate the organization at most once. These cases never
activate anything; they are recorded on the payment and alerted to operators (`ALERT_WEBHOOK_URL`):

- the amount or currency does not match;
- a second payment arrives after activation;
- the signature is invalid.

Amounts always come from the plan stored in the database, never from the browser.

## Setting it up

1. **Razorpay account.** Create API keys (Dashboard → Account & Settings → API Keys). Start with
   **test mode** keys (`rzp_test_…`). In Payment capture settings, choose **automatic capture**.
   Payments that are only `authorized` are treated as pending until Razorpay captures them.
2. **Webhook.** Dashboard → Webhooks → Add:
   - URL: `https://<SITE_ADDRESS>/api/subscriptions/payments/razorpay/webhook`
   - Events: `payment.captured`, `order.paid`, `payment.failed`
   - Secret: a long random value. This is `RAZORPAY_WEBHOOK_SECRET`, not the key secret.
3. **Environment** (`.env.production`):

   | Variable | Purpose |
   |---|---|
   | `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET` | API keys. Empty = online payment off; registration still works. |
   | `RAZORPAY_WEBHOOK_SECRET` | Webhook signing secret. Without it, webhooks are rejected and only the checkout callback can confirm payments. |
   | `ACTIVATION_LINK_HOURS` | Lifetime of the "set your password" link (default 72). |
   | `SUPPORT_EMAIL` | Shown in the public site's contact section. |
   | `SMTP_*` | Required for the registration and activation emails (see [EMAIL.md](EMAIL.md)). |

4. **Real prices.** Migration `0015` installs three plans with **sample prices**. The site labels
   them "Sample prices", and they cannot be charged with live (`rzp_live_…`) keys. Set the real
   values as a platform admin, prices in paise (₹74,999 = `7499900`):

   ```bash
   curl -s https://<site>/api/platform-admin/subscription-plans -H "Authorization: Bearer <admin token>"
   curl -s -X PATCH https://<site>/api/platform-admin/subscription-plans/<plan id> \
        -H "Authorization: Bearer <admin token>" -H "Content-Type: application/json" \
        -d '{"price_minor": 7499900, "is_placeholder": false}'
   ```

   You can also change `name`, `summary`, `features`, `limits`, `duration_months`, `is_active`,
   `is_featured` and `sort_order`. Recent payments are listed at
   `GET /api/platform-admin/payments` for reconciliation.

5. **Go live.** Once a test payment works end to end, switch to live keys and a live webhook.

## States a registrant can see

| State | Meaning |
|---|---|
| Awaiting payment | Registered, not paid. The private link in the "Continue your registration" email reopens it at any time. |
| Payment cancelled | The checkout window was closed. Nothing was charged; pay again whenever ready. |
| Payment failed | Razorpay declined the payment. The reason is shown; retrying reuses the same registration and order. |
| Payment pending verification | Paid, but Razorpay has not confirmed the capture yet. The page keeps checking; the webhook finishes it. |
| Payment needs checking | Amount mismatch or duplicate payment. Nothing is activated; operators are alerted; the page asks not to pay again. |
| Payment received | Organization activated: organization ID, transaction reference, subscription dates. |
| Email delivery pending | Activated, but the activation email could not be sent (for example SMTP not configured). "Send the activation email again" issues a new link. |

## Rules worth knowing

- **One organization per email.** A second registration with an email that is already waiting for
  payment is refused, and a fresh private link is emailed to that address instead. An email that
  already has an account is refused, with a pointer to sign in or reset the password.
- **No passwords by email.** The owner account is created without a usable password. The
  activation link is a single-use, expiring token, and only its hash is stored.
- **Subscriptions run for the plan's duration** from the verified payment. Renewal, expiry
  enforcement, refunds and invoices (GST) are **not implemented**. Plan limits (conferences, staff
  seats) are shown on the site but **not enforced** by the application yet.
- **Rate limits.** Public registration is limited to 5 requests per hour per address (shared with the
  request-access form). Guessing private links is rate limited, and activation emails are limited
  to 3 per hour per registration.

## Development mock payment mode (no Razorpay account needed)

For local development and testing only. It replaces Razorpay with a payment simulator, so the
whole journey can be tried before a Razorpay account exists:

1. choose a plan;
2. register the organization;
3. open checkout;
4. simulate a successful, failed or cancelled payment;
5. check the registration status;
6. get the account activated.

No money moves and no keys of any kind are used. The Razorpay integration is unchanged, and switching
the simulator off brings it back exactly as before.

### Switching it on locally

Both settings are needed:

```bash
APP_ENVIRONMENT=development      # or test
MOCK_PAYMENTS_ENABLED=true
```

- **Docker development stack:** put both lines in `.env` (they are in `.env.example`, commented out),
  then `docker compose up --build`. Migrations, including `0016`, run on start.
- **Without Docker:** with `DATABASE_URL` and `JWT_SECRET` set as in `.env.example`, from `backend/`
  run `alembic upgrade head`, then
  `APP_ENVIRONMENT=development MOCK_PAYMENTS_ENABLED=true uvicorn app.main:app --port 8000`, and
  `npm run dev` in `frontend/`.

Then open the site, choose a plan, register, and press **Pay … (test)** on the payment page. An
amber **Test checkout (development only)** panel opens on the page instead of Razorpay's window, with
three buttons:

| Button | What happens on the server |
|---|---|
| Simulate successful payment | The payment is applied through the same `settle()` as a verified Razorpay payment. The organization, owner account, membership, subscription and organization ID are created, and the activation email is sent. Without SMTP in development, the email, with its set-password link, is written to the API log. |
| Simulate failed payment | The payment is marked failed with a labelled reason; "Pay again" retries the same test order. |
| Cancel payment | Nothing changes (like closing Razorpay's window); the registration stays open. |

The registration status (the payment page, or `POST /api/subscriptions/registrations/status`) shows
each outcome.

### How simulated payments are labelled

- **On screen:** a **TEST / MOCK PAYMENT** banner on the plans, payment and success pages.
  - The receipt shows "Payment type: TEST / MOCK PAYMENT", "Amount (simulated, not charged)" and a
    "Simulated transaction reference".
  - The success page says the payment was simulated and is not a Razorpay payment. It never says
    "confirmed with Razorpay".
- **In the database:**
  - `payments.provider = 'mock'` and `payments.environment = 'development'` (or `test`). A database
    rule refuses a `mock` payment with any other environment, including an empty one.
  - Ids start with `mock_order_` and `mock_pay_`, and `verified_via = 'mock'`.
  - Every simulated outcome is recorded in `payment_events` (`provider = 'mock'`, event types
    `mock.payment.captured`, `mock.payment.failed` and `mock.checkout.cancelled`).
  - The activation audit record has `"provider": "mock", "simulated": true`.
- **In email:** the subject starts with `[TEST / MOCK PAYMENT]` and the body says no money was charged.
- **For admins:** `GET /api/platform-admin/payments` shows `provider`, `environment`, `is_mock` and
  `label`.

Accounts activated this way are real accounts in your development database. They are labelled as
TEST / MOCK PAYMENT, but nothing expires them: delete or reset your development database as usual.

### Why it cannot run in production

1. **Startup refusal.** With `MOCK_PAYMENTS_ENABLED=true` and any `APP_ENVIRONMENT` other than
   `development` or `test` (including the default, `production`), the settings fail to load and the
   API does not start.
2. **No route.** The simulator endpoint (`POST /api/subscriptions/mock-payments/simulate`) is
   registered only in development or test. In production the path does not exist, so calling it by
   hand returns 404.
3. **Checked on every request.** Each request checks both settings again and answers 404 when the
   simulator is not active. The simulator class also refuses to be created.
4. **Separated from Razorpay:**
   - the simulator acts only on `mock` payments of the registration whose private link is used;
   - Razorpay's verify and webhook endpoints refuse `mock` payments;
   - checkout never reuses an order made by the other provider;
   - amounts always come from the plan in the database.

`tests/test_mock_payments.py` covers each of these, including a production API started in a
separate process (no simulator route, a manual call gets 404, and the flag is refused).
`e2e/mock_payment_e2e.js` runs the whole journey in a browser and checks that no request goes to
Razorpay.

## Testing without real money

- Backend: `tests/test_subscriptions.py` covers the full flow, forged signatures, duplicate
  webhooks, wrong amount or currency, a failed then retried payment, a second payment after
  activation, an expired activation link, duplicate registrations, and checkout without keys. It
  uses a fake Razorpay server.
- Mock payment mode: `tests/test_mock_payments.py` and `e2e/mock_payment_e2e.js` (see the section above).
- Browser: `e2e/subscription_e2e.js` with `e2e/razorpay_stub.py` (a local stand-in for Razorpay's
  API, for tests only). See the comments at the top of each file. Razorpay's own payment window
  is replaced by a scripted double, so a real Razorpay test-mode payment should still be made once
  before going live.
