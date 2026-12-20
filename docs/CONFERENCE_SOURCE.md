# Connecting the conference database

ConferenceBookManager can read conferences from your institution's own database. The connection is
optional: without it, platform admins keep creating conferences by hand, exactly as before.

**Status:** the integration is built and tested against a stand-in PostgreSQL database. It has
**not** been tested against your real conference database, because its address, schema and a
read-only login have not been provided yet.

## What it does

1. A platform admin opens **Admin → Conferences → Import from the conference database** and clicks
   **Preview sync**. The app runs your query, compares the result with the conferences it already has
   and lists what would change. Nothing is written.
2. **Sync now** applies exactly that preview. If the source or the conferences changed in between, the
   sync stops and asks for a new preview.

Rules the sync always follows:

- The source is only read. The connection runs in a read-only transaction that is always rolled back,
  with a statement timeout and a row limit. Even a login that *could* write cannot write through it
  (tested with a `WITH … DELETE` query, which PostgreSQL rejected).
- Conferences are **never deleted**. A conference that disappears from the source, or that the source
  marks inactive, is deactivated (hidden from university staff); its papers, posters and PDFs stay.
- A conference the sync deactivated is re-activated if it returns. One that an administrator
  deactivated by hand stays hidden.
- Conferences created by hand, or by another source system, are never changed.
- If the query returns no usable rows, nothing is changed (this protects against a broken query
  hiding every conference). A warning also appears if more than half of the synchronised
  conferences would be deactivated.
- Every sync is recorded (sync history plus an audit event per university).

## What we need from you

| Setting | What to provide |
|---|---|
| `CONFERENCE_SOURCE_URL` | Connection URL with a **read-only** login, e.g. `postgresql+psycopg://reader:PASSWORD@db.example.edu:5432/events?sslmode=require`. Only PostgreSQL drivers are installed; other databases need their driver added to `backend/requirements.txt`. |
| `CONFERENCE_SOURCE_QUERY` | One `SELECT` (or `WITH … SELECT`) against your schema that returns the columns below, using aliases. |
| `CONFERENCE_SOURCE_UNIVERSITY_MAP` | Optional JSON that maps your university identifiers to university slugs in this app, e.g. `{"UNI-17": "alpha"}`. Without it, `university_key` must equal the slug. |
| `CONFERENCE_SOURCE_SYSTEM` | A short name for the source (default `conference-db`). Keep it stable once you have synced. |
| `CONFERENCE_SOURCE_TIMEOUT_SECONDS` | Query time limit (default 30). |

Put these in `.env.production` on the server, never in chat or in Git. In that file, write each `$` in
the query or password as `$$` (Docker Compose interpolation).

### Columns the query must return

| Alias | Required | Meaning |
|---|---|---|
| `external_id` | yes | Stable identifier of the conference in your database. |
| `title` | yes | Conference title (up to 500 characters). |
| `year` | yes | A four-digit year, or a date/datetime (its year is used). |
| `university_key` | yes | Which university the conference belongs to (see the map above). |
| `is_active` | no | true/false, 1/0, yes/no, active/inactive. Missing or NULL means active. |
| anything else | no | Stored as source details (for example venue or dates). |

Example, for an imaginary schema (replace every table and column name with yours):

```sql
SELECT e.event_code      AS external_id,
       e.event_title     AS title,
       e.start_date      AS year,
       o.org_code        AS university_key,
       e.status <> 'CANCELLED' AS is_active,
       e.venue
FROM   events e
JOIN   organisations o ON o.id = e.organisation_id
WHERE  e.kind = 'conference'
```

### A read-only login (PostgreSQL example)

```sql
CREATE ROLE cbm_reader LOGIN PASSWORD '…';
GRANT CONNECT ON DATABASE events TO cbm_reader;
GRANT USAGE ON SCHEMA public TO cbm_reader;
GRANT SELECT ON events, organisations TO cbm_reader;
ALTER ROLE cbm_reader SET default_transaction_read_only = on;
```

## Troubleshooting

| Message | Meaning |
|---|---|
| "not configured" | `CONFERENCE_SOURCE_URL` or `CONFERENCE_SOURCE_QUERY` is empty. |
| "Could not read the conference source" | Wrong address, credentials, firewall or SSL settings. The password is never shown or logged. |
| "The source rejected the query: …" | SQL error from your database, e.g. a misspelt table. |
| "missing these columns" | Add the listed aliases to the query. |
| "No matching university" rows | Their `university_key` matches no slug; add it to the map or create the university. |
| "changed since the preview" | Someone edited the source or a conference in between; preview again. |
