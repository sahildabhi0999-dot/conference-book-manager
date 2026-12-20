# Conference Book Manager

![Next.js](https://img.shields.io/badge/Next.js-16-black?logo=next.js) ![React](https://img.shields.io/badge/React-19-149eca?logo=react) ![Python](https://img.shields.io/badge/Python-3.12-3776ab?logo=python) ![FastAPI](https://img.shields.io/badge/FastAPI-API-009688?logo=fastapi) ![PostgreSQL](https://img.shields.io/badge/PostgreSQL-16-4169e1?logo=postgresql) ![Docker](https://img.shields.io/badge/Docker-Compose-2496ed?logo=docker)

A multi-tenant web application for universities and conference organizers to prepare, review, and generate conference proceedings. It brings conference records, research papers, poster submissions, publication front matter, and downloadable book PDFs into one workflow.

## Overview

Conference Book Manager is a multi-tenant platform for universities and conference organizers to prepare, review, and generate conference proceedings. It brings conference records, research papers, poster submissions, publication front matter, and downloadable book PDFs into one workflow.

## Problem statement

Conference proceedings often require teams to collect accepted papers and poster submissions from separate sources, then manually coordinate review, ordering, front matter, and publication output. This creates extra work and makes it harder to produce consistent, reviewable books.

## Objectives

- Keep conference and publication work organized by university and conference.
- Support both research-paper and poster proceedings from intake through PDF generation.
- Provide role-based access for platform administrators and university staff.
- Preserve generated book history and give teams a preview and preflight review before generation.
- Support local development and production deployment with documented Docker Compose configurations.

## Features

- **Platform administration:** manage universities, registrations, and conferences.
- **University workspace:** select conferences and manage research-paper or poster books.
- **Paper workflow:** upload individual or multiple files, import a folder, extract content, review papers, and set their order.
- **Poster workflow:** stage poster files, import and edit poster records, and arrange their order.
- **Book preparation:** edit front matter and formatting templates, inspect structure, run preflight checks, and preview books.
- **PDF generation:** generate research-paper and poster books on the server; track background-job progress, retry, and view generation history.
- **Team access:** invite staff as editors or viewers, change roles, and remove access.
- **Conference sync:** preview and sync conference records from a configured read-only institutional data source; manual conference management is also supported.
- **Registration and subscriptions:** public university registration and Razorpay payment verification, with a development-only mock payment mode.
- **Operational safeguards:** cookie-based browser sessions with CSRF checks, API bearer tokens, request logging, readiness checks, and optional alerts.

## Screenshots

The gallery contains 26 of the supplied application captures. Personal account details, author names, email addresses, and record identifiers visible in the selected screens are covered with opaque masks. PNG dimensions are preserved, and the original files in `C:\conference photos` were not changed. Five publication-heavy captures were omitted because removing repeated names and contact details would obscure most of those pages.

### Public pages and access

![Conference Book Manager homepage with sample author names redacted](screenshots/homepage.png)

![Annual subscription plans](screenshots/subscription-plans.png)

![Organization registration form with the example phone number redacted](screenshots/organization-registration.png)

![Sign-in page with sample names in the artwork redacted](screenshots/sign-in.png)

![Sign-in validation state with account email redacted](screenshots/sign-in-validation.png)

### University conference workspace

![Conference dashboard](screenshots/conference-dashboard.png)

![Conference books with the internal record identifier redacted](screenshots/conference-books-redacted.png)

![Research papers list with author details redacted](screenshots/research-papers-redacted.png)

![Bulk paper upload dialog with background author details redacted](screenshots/paper-upload-redacted.png)

![Paper review with paper ID and author contact data redacted](screenshots/paper-review-redacted.png)

![Book workspace](screenshots/book-workspace.png)

![Front matter editor](screenshots/front-matter-editor.png)

![Cover designer](screenshots/cover-designer.png)

![Page template editor with embedded author details redacted](screenshots/page-template-editor-redacted.png)

![Book generation with account email details redacted](screenshots/book-generation-redacted.png)

![Version history with account email details redacted](screenshots/version-history-redacted.png)

![Poster book structure](screenshots/poster-book-structure.png)

![Poster book preflight checks](screenshots/poster-book-preflight.png)

![Staff management with staff email addresses redacted](screenshots/staff-management-redacted.png)

![Staff invitation dialog with email addresses redacted](screenshots/staff-invitation-redacted.png)

![Account settings with account email redacted](screenshots/account-settings-redacted.png)

![Mobile layouts for the conference workspace](screenshots/mobile-layouts.png)

### Platform administration

![Platform administration overview](screenshots/platform-admin-overview.png)

![University management](screenshots/platform-universities.png)

![Conference management](screenshots/platform-conferences.png)

![University registration requests with contact details redacted](screenshots/registration-requests-redacted.png)

## Technology

| Area | Technologies in this project |
| --- | --- |
| Frontend | TypeScript, Next.js App Router, React, Tailwind CSS v4, shadcn/ui components, CSS Modules |
| Backend | Python 3.12, FastAPI, Pydantic, SQLAlchemy, Alembic |
| Database | PostgreSQL 16; schema changes are managed by Alembic migrations |
| Document processing | ReportLab, pypdf, Pillow, python-docx |
| Payments | Razorpay adapter and a development-only mock provider |
| Local and production services | Docker Compose, Caddy for production HTTPS |
| Automation | pytest, Vitest, Playwright-based end-to-end workflows, GitHub Actions |

## Architecture

```text
Browser
  -> Next.js web app (frontend/)
      -> FastAPI JSON API (backend/app/)
          -> SQLAlchemy models and PostgreSQL
          -> Alembic schema migrations
          -> uploaded-paper and generated-book file storage
          -> background PDF generation jobs

Docker Compose runs PostgreSQL, the API, and the web app for local development.
```

### Repository layout

```text
backend/
  app/                  API routes, authentication, permissions, workflows, and PDF generation
  alembic/              Database migration environment and versioned migrations
  tests/                Backend unit and integration tests
  requirements.txt      Python runtime and test dependencies
frontend/
  app/                  Next.js routes for the public site, university workspace, and platform admin
  components/           Shared workspace, book, form, and UI components
  lib/                  Browser API client and supporting frontend helpers
  tests/                Frontend unit and component tests
e2e/                    API and browser end-to-end workflows and fixtures
docs/                   Deployment, email, subscriptions, and conference-source guides
deploy/                 Caddy and operational backup/monitoring scripts
.github/workflows/      GitHub Actions CI pipeline
docker-compose.yml      Local PostgreSQL, API, and web services
docker-compose.prod.yml Production stack configuration
.env.example            Local development placeholders
```

### Main modules

- `backend/app/main.py` composes the API, middleware, and feature routers.
- `backend/app/permissions.py`, `dependencies.py`, and `security.py` implement role checks and authentication support.
- `backend/app/papers.py`, `poster_imports.py`, and related storage modules handle publication inputs.
- `backend/app/front_matter.py` and `formatting_templates.py` manage book content and layout settings.
- `backend/app/book_generation.py`, `research_book_pdf.py`, `poster_book_pdf.py`, and `generation_jobs.py` build and track PDFs.
- `frontend/app/university/` contains the university workspace routes; `frontend/app/admin/` contains platform administration routes.

## Requirements

- Docker Desktop or Docker Engine with the Compose plugin for the complete local stack.
- Node.js 22 for running or building the frontend directly.
- Python 3.12 for backend development outside Docker.

## Run locally

From the repository root, create a local environment file and set a private signing secret:

```powershell
Copy-Item .env.example .env
```

Replace `JWT_SECRET` in `.env` with a long random value. The values in `.env.example` are local-development placeholders and must not be used in production.

Start the database, API, and web services:

```powershell
docker compose up --build
```

The API service applies the Alembic migrations before starting. Open the web app at [http://localhost:3001](http://localhost:3001). The API health endpoint is [http://127.0.0.1:8000/health](http://127.0.0.1:8000/health); interactive API docs are available at [http://127.0.0.1:8000/docs](http://127.0.0.1:8000/docs) in development. Stop the stack with `Ctrl+C`.

For frontend live reload, use the development Compose override:

```powershell
docker compose -f docker-compose.yml -f docker-compose.dev.yml up --build
```

To run only the frontend against an API already running on port 8000:

```powershell
cd frontend
npm ci
npm run dev -- --port 3001
```

Backend installation and migration details are in [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md). Available environment variables and their comments are listed in `.env.example` and `.env.production.example`.

## Environment configuration

The Compose stack reads `.env` from the repository root. Key settings include:

| Variable | Purpose |
| --- | --- |
| `POSTGRES_DB`, `POSTGRES_USER`, `POSTGRES_PASSWORD` | Local PostgreSQL database initialization |
| `DATABASE_URL` | SQLAlchemy connection string; Compose uses the `db` service hostname |
| `JWT_SECRET` | Token signing secret; replace the development placeholder |
| `FRONTEND_ORIGIN` | Frontend origin allowed by the API CORS configuration |
| `PAPER_STORAGE_DIR` | Local upload and generated-file storage directory |
| `SMTP_*` | Optional account, reset, and invitation email delivery |
| `CONFERENCE_SOURCE_*` | Optional read-only institutional conference source |
| `RAZORPAY_*` | Optional live subscription payment credentials |
| `MOCK_PAYMENTS_ENABLED` | Development/test-only payment simulator switch |

Do not commit `.env`, `.env.production`, credentials, tokens, or real database connection strings. `.env.example` and `.env.production.example` contain placeholders.

## Database

The application uses PostgreSQL. SQLAlchemy models are in `backend/app/models.py`; migration configuration is in `backend/alembic/`, with versioned schema changes under `backend/alembic/versions/`. The local Compose configuration starts PostgreSQL 16 and the API applies migrations on startup. For production database setup, upgrades, and backups, see [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md).

An optional external conference source is read-only and configured separately; details and query requirements are in [docs/CONFERENCE_SOURCE.md](docs/CONFERENCE_SOURCE.md). The application can also manage conference records manually.

## Tests and CI

The repository includes pytest backend tests, Vitest frontend tests, and API/browser end-to-end workflows. GitHub Actions runs backend and frontend checks and uses a throwaway Docker stack for end-to-end coverage. See `scripts/test-all.sh` and `e2e/` for the project workflows.

## Deployment and integrations

- Production Compose and HTTPS configuration: [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md)
- Email setup: [docs/EMAIL.md](docs/EMAIL.md)
- Subscription and payment configuration: [docs/SUBSCRIPTIONS.md](docs/SUBSCRIPTIONS.md)
- Institutional conference sync: [docs/CONFERENCE_SOURCE.md](docs/CONFERENCE_SOURCE.md)

## Future enhancements

- Add a repeatable local demo-data setup for reviewing the authenticated workspace.
- Add automated visual checks for the public, administration, and book-management flows.
- Configure and validate a deployment against an institutional data source and payment/email providers.

## Author

**Sahil Dabhi**
[GitHub profile](https://github.com/sahildabhi0999-dot)
