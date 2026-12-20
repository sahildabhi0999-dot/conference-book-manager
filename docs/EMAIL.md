# Outgoing email (SMTP)

ConferenceBookManager sends four kinds of email, all plain text, through one SMTP account:

| Email | Sent when | Contains |
|---|---|---|
| Continue your registration | An organization registers for a plan | A private link to pay or check the registration |
| Your account is ready: set your password | A payment is verified (or a TEST / MOCK payment in development) | Organization ID and a one-time, expiring link to set the password |
| You are invited to … | An owner invites staff | A one-time invitation link |
| Reset your password | Someone uses "Forgot password" | A one-time reset link |

Passwords are never sent by email. Without `SMTP_HOST` nothing is sent:
- the registration and payment pages say so;
- owners can copy invitation links from the Staff page;
- in development, each email (with its link) is written to the API log instead.

## Setting it up

1. Get SMTP credentials from your provider (see [Choosing a provider](#choosing-a-provider)).
2. Fill in `.env.production`:

   | Variable | Value |
   |---|---|
   | `SMTP_HOST` | The provider's SMTP server, for example `smtp.gmail.com` |
   | `SMTP_PORT` | `587` (STARTTLS) or `465` (SSL from the first byte) |
   | `SMTP_SECURITY` | `auto` (default: `ssl` on port 465, otherwise `starttls`), or `starttls`, `ssl`, `none` |
   | `SMTP_USERNAME`, `SMTP_PASSWORD` | The SMTP credentials. Often an "app password" or "SMTP password", not your normal sign-in password |
   | `SMTP_FROM` | The sender, e.g. `ConferenceBookManager <no-reply@books.your-university.edu>`. Must be an address at your own domain that the provider lets you send as |
   | `SMTP_REPLY_TO` | Where replies go. Defaults to `SUPPORT_EMAIL`; leave both empty for no Reply-To |
   | `SMTP_TIMEOUT_SECONDS` | Network timeout (default 15) |

3. Restart, then send a test email:

   ```bash
   docker compose -f docker-compose.prod.yml --env-file .env.production up -d
   docker compose -f docker-compose.prod.yml --env-file .env.production exec api \
       python -m app.send_test_email you@your-university.edu
   ```

   The command prints each step (connecting, TLS, signing in, sending) and a clear reason if one
   fails. It never prints the password. "OK" means the provider accepted the message. Then check that
   it reached the inbox and not the spam folder (see [Reaching the inbox](#reaching-the-inbox)).

## Security

- **The mail server's certificate is always verified**, for STARTTLS and SSL alike, against the
  system's trusted certificate authorities (an internal authority can be added with `SSL_CERT_FILE`).
  If verification fails, nothing is sent and the password is not sent either. There is no fallback
  to an unencrypted connection.
- **The SMTP password is never sent unencrypted**: settings with a username or password and
  `SMTP_SECURITY=none` are refused at startup.
- **In production the API refuses to start** if:
  - email would go unencrypted to another machine (`SMTP_SECURITY=none` with a host other than
    `localhost`); or
  - `SMTP_FROM` is not an address at a real domain (for example the default `@localhost`).
- **Logs never contain the password.** Recipient addresses are masked, and email bodies (which hold
  one-time links) are logged only in development and only when no SMTP server is configured.
- A temporary failure (connection dropped, server busy, `4xx` answer) is retried once after 2 seconds.
  Permanent failures (wrong password, certificate, refused recipient) are not retried, and are
  logged with the reason.

## Choosing a provider

Any provider that offers SMTP submission over TLS works. Points to check for the common choices:

- **Google Workspace** (your institution's Google account): `smtp.gmail.com`, port 465 (`ssl`) or 587
  (`starttls`), the full account address as username, and an app password when 2-Step Verification
  is on. Google lists a limit of 2,000 messages per day for this route. Workspace administrators can
  instead set up Google's SMTP relay service (`smtp-relay.gmail.com`), which authenticates by IP
  address. ([Google: send email from a printer, scanner, or app](https://support.google.com/a/answer/176600))
- **Microsoft 365**: `smtp.office365.com`, port 587 (`starttls`), signing in with username and
  password ("SMTP AUTH Basic authentication"). Microsoft has announced that this is **disabled by
  default for existing tenants at the end of December 2026**. Administrators can re-enable it for
  now, and a final removal date will be announced in the second half of 2027. ConferenceBookManager
  signs in with a username and password, so on Microsoft 365 plan to use a dedicated sending
  service instead.
  ([Microsoft: updated SMTP AUTH Basic authentication deprecation timeline](https://techcommunity.microsoft.com/blog/Exchange/updated-exchange-online-smtp-auth-basic-authentication-deprecation-timeline/4489835))
- **A transactional email service** (for example Amazon SES, Brevo, Mailgun, Postmark or SendGrid):
  built for application email. Each one gives you an SMTP host, port and SMTP credentials, and walks
  you through verifying your sending domain. Use the values from its documentation.

## Reaching the inbox

Mail from an application is filtered strictly. Before going live, on the domain in `SMTP_FROM`:

1. **SPF**: publish the DNS record your provider gives you, so it may send for your domain.
2. **DKIM**: enable signing at the provider and publish its DKIM DNS record(s).
3. **DMARC**: publish a DMARC record (start with `p=none` and a reporting address, tighten later).

Then send a test email to a Gmail and an Outlook address and check that it arrives in the inbox.
Each message already carries `Date`, `Message-ID`, `Reply-To` (when set) and
`Auto-Submitted: auto-generated`, which stops out-of-office replies.

## In development

- **Default:** no `SMTP_HOST`, so emails (with their links) are written to the API log:
  `docker compose logs -f api`.
- **Local test inbox:** `docker-compose.yml` includes Mailpit, which catches every email; nothing
  leaves your computer. Set these in `.env` and restart:

  ```
  SMTP_HOST=mailpit      # localhost when the API runs outside Docker
  SMTP_PORT=1025
  SMTP_SECURITY=none
  ```

  Then read the emails at http://localhost:8025. Mailpit's ports listen only on your own computer.
  `docker compose exec api python -m app.send_test_email you@example.org` works here too.

## Troubleshooting (messages from `send_test_email` and the API log)

| Message | What to do |
|---|---|
| could not be reached | Wrong `SMTP_HOST`/`SMTP_PORT`, or a firewall blocks outgoing connections to that port (some hosting providers block 25/465/587 until you ask). |
| TLS certificate could not be verified (… mismatch …) | `SMTP_HOST` must be the name on the server's certificate. Use the provider's documented host name, not an IP address. |
| TLS certificate could not be verified (self-signed / unable to get local issuer) | The server's certificate is not from a trusted authority. Use the provider's public host; for an internal server, point `SSL_CERT_FILE` at a bundle that includes your authority. |
| TLS connection failed (check SMTP_SECURITY and SMTP_PORT) | Usually `ssl` on a STARTTLS port or the reverse: 465 goes with `ssl`, 587 with `starttls`. |
| does not offer STARTTLS or login on this port | Use the provider's submission port (587 or 465). Port 25 often offers neither. |
| rejected the username or password (535) | Wrong credentials, or the provider requires an app password / SMTP password, or has switched off password sign-in for SMTP (see Microsoft 365 above). |
| refused the recipient (550) | The address does not exist or the provider refuses it. |
| answered 4xx / closed the connection | Temporary; retried once automatically. If it persists, check the provider's status and sending limits. |
