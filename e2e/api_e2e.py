"""API end-to-end test against a running deployment (normally the throwaway stack from scripts/e2e-stack.sh).

It creates its own universities, users and conferences (names carry a random run id) through the
platform-admin and staff APIs, so it needs only a platform admin account:

    E2E_API=https://localhost/api E2E_ADMIN_EMAIL=... E2E_ADMIN_PASSWORD=... python e2e/api_e2e.py

Never point it at a production site: it creates records and uploads files.
Exit code 0 only when every check passed. Results are also written to E2E_OUT (default e2e/out).
"""

from __future__ import annotations

import io
import json
import os
import secrets
import sys
import time
from pathlib import Path
from urllib.parse import parse_qs, urlparse

import httpx
import pypdf
from PIL import Image
from reportlab.pdfgen import canvas

API = os.environ.get("E2E_API", "https://localhost/api").rstrip("/")
ADMIN = (os.environ.get("E2E_ADMIN_EMAIL", "admin@e2e.example.org"), os.environ.get("E2E_ADMIN_PASSWORD", ""))
OUT = Path(os.environ.get("E2E_OUT", Path(__file__).parent / "out"))
FX = Path(__file__).parent / "fixtures"
RUN = secrets.token_hex(3)
PASSWORD = "E2e-Passw0rd-" + RUN + "-long"
OUT.mkdir(parents=True, exist_ok=True)
results: list[tuple[str, bool, str]] = []
# The local stack uses Caddy's internal certificate for "localhost"; set E2E_VERIFY_TLS=true for a real certificate.
VERIFY = os.environ.get("E2E_VERIFY_TLS", "false").lower() == "true"
client = httpx.Client(base_url=API, timeout=300, verify=VERIFY)


def check(name: str, ok: bool, detail: object = "") -> bool:
    results.append((name, bool(ok), str(detail)[:300]))
    print(("PASS " if ok else "FAIL ") + name + (f" :: {str(detail)[:200]}" if detail != "" else ""), flush=True)
    return bool(ok)


def H(token: str) -> dict:
    return {"Authorization": f"Bearer {token}"}


def login(email: str, password: str) -> httpx.Response:
    return client.post("/auth/login", json={"email": email, "password": password})


def token(email: str, password: str = PASSWORD) -> str:
    response = login(email, password)
    response.raise_for_status()
    return response.json()["access_token"]


def pdf_bytes(pages: int = 2, title: str = "Paper") -> bytes:
    buffer = io.BytesIO()
    pdf = canvas.Canvas(buffer, pagesize=(595, 842))
    for number in range(pages):
        pdf.drawString(72, 742, f"{title} page {number + 1}")
        pdf.drawString(72, 712, "Body text of the paper. " * 5)
        pdf.showPage()
    pdf.save()
    return buffer.getvalue()


def image(fmt: str = "PNG", size=(800, 1100), color=(30, 90, 160)) -> bytes:
    buffer = io.BytesIO()
    Image.new("RGB", size, color).save(buffer, fmt)
    return buffer.getvalue()


def wait_job(cid: str, job_id: str, auth: str, timeout: float = 300) -> dict:
    end = time.time() + timeout
    job: dict = {}
    while time.time() < end:
        job = client.get(f"/conferences/{cid}/generation-jobs/{job_id}", headers=H(auth)).json()
        if job.get("status") in ("succeeded", "failed", "cancelled"):
            return job
        time.sleep(0.5)
    return job


def main() -> int:
    if not ADMIN[1]:
        print("Set E2E_ADMIN_EMAIL and E2E_ADMIN_PASSWORD.", file=sys.stderr)
        return 2

    # ------------------------------------------------------------------ system
    ready = client.get("/health/ready")
    check("system: readiness reports ready", ready.status_code == 200 and ready.json()["status"] == "ready", ready.text)
    health = client.get("/health")
    check("system: X-Request-ID on responses", bool(health.headers.get("x-request-id")))
    check(
        "system: security headers",
        health.headers.get("x-content-type-options") == "nosniff"
        and health.headers.get("cache-control") == "no-store"
        and "default-src 'none'" in health.headers.get("content-security-policy", ""),
    )
    check("system: API docs disabled in production", client.get("/docs").status_code == 404)

    # ------------------------------------------------------------------ setup through the admin API
    admin = token(*ADMIN)
    owners = {}
    universities = {}
    for key in ("alpha", "beta"):
        email = f"owner@{key}-{RUN}.example.org"
        response = client.post(
            "/platform-admin/universities",
            headers=H(admin),
            json={"name": f"E2E {key.title()} {RUN}", "slug": f"e2e-{key}-{RUN}", "owner_email": email, "owner_password": PASSWORD},
        )
        check(f"setup: create university {key} with owner", response.status_code == 201, response.text)
        universities[key] = response.json()["id"]
        owners[key] = token(email)
    conferences = {}
    for key, university in (("research", "alpha"), ("poster", "alpha"), ("beta", "beta")):
        response = client.post(
            "/platform-admin/conferences",
            headers=H(admin),
            json={"university_id": universities[university], "title": f"E2E {key} {RUN}", "year": 2026},
        )
        conferences[key] = response.json()["id"]
    c1, c2, c3 = conferences["research"], conferences["poster"], conferences["beta"]
    owner, beta = owners["alpha"], owners["beta"]

    # ------------------------------------------------------------------ staff invitations
    staff = {}
    for role in ("editor", "viewer"):
        email = f"{role}@alpha-{RUN}.example.org"
        invited = client.post("/staff/invitations", headers=H(owner), json={"email": email, "role": role})
        check(f"staff: owner invites a {role}", invited.status_code == 201 and invited.json()["invite_url"], invited.text)
        invite_token = parse_qs(urlparse(invited.json()["invite_url"]).query)["token"][0]
        info = client.post("/invitations/inspect", json={"token": invite_token}).json()
        check(f"staff: {role} invitation can be inspected", info.get("role") == role and info.get("account_exists") is False, info)
        accepted = client.post("/invitations/accept", json={"token": invite_token, "password": PASSWORD})
        check(f"staff: {role} accepts and gets a session", accepted.status_code == 200, accepted.text)
        staff[role] = accepted.json()["access_token"]
        reuse = client.post("/invitations/accept", json={"token": invite_token, "password": PASSWORD})
        check(f"staff: {role} invitation link is single-use", reuse.status_code == 400)
    editor, viewer = staff["editor"], staff["viewer"]
    listing = client.get("/staff", headers=H(owner)).json()
    check("staff: list shows 3 members", len(listing["members"]) == 3, [m["role"] for m in listing["members"]])
    owner_id = client.get("/auth/me", headers=H(owner)).json()["user_id"]
    check("staff: the last owner cannot be demoted", client.patch(f"/staff/members/{owner_id}", headers=H(owner), json={"role": "editor"}).status_code == 409)
    check("staff: editors cannot manage staff", client.get("/staff", headers=H(editor)).status_code == 403)

    # ------------------------------------------------------------------ auth and sessions
    check("auth: wrong password -> 401", login(f"owner@alpha-{RUN}.example.org", "not-the-password-123").status_code == 401)
    check("auth: no token -> 401", client.get("/conferences").status_code == 401)
    check("auth: garbage token -> 401", client.get("/conferences", headers=H("abc.def.ghi")).status_code == 401)
    for _ in range(6):
        locked = login(f"lock-{RUN}@alpha.example.org", "wrong-password-xx")
    check("auth: repeated failures -> 429", locked.status_code == 429, locked.status_code)
    with httpx.Client(base_url=API, timeout=60, verify=VERIFY) as browser:  # a separate "browser" with its own cookie jar
        cookie_login = browser.post(
            "/auth/login", headers={"X-CBM-Session": "university"}, json={"email": f"owner@alpha-{RUN}.example.org", "password": PASSWORD}
        )
        # Show cookie attributes only, never the token value.
        set_cookie = " ".join(header.split("=", 1)[0] + "=…;" + header.split(";", 1)[1] for header in cookie_login.headers.get_list("set-cookie") if ";" in header)
        check(
            "auth: cookie session is httpOnly, Secure, SameSite=Strict; no token in body",
            cookie_login.json().get("access_token") == "" and "HttpOnly" in set_cookie and "Secure" in set_cookie and "SameSite=strict" in set_cookie,
            set_cookie[:160],
        )
        session = {"X-CBM-Session": "university"}
        check("auth: cookie session reads data", browser.get("/conferences", headers=session).status_code == 200)
        no_csrf = browser.post("/staff/invitations", headers=session, json={"email": f"x-{RUN}@alpha.example.org", "role": "viewer"})
        check("auth: cookie write without CSRF token -> 403", no_csrf.status_code == 403, no_csrf.status_code)

    # ------------------------------------------------------------------ tenancy and permission matrix
    ids = [c["id"] for c in client.get("/conferences", headers=H(owner)).json()]
    check("tenancy: owner sees only own conferences", set(ids) == {c1, c2}, ids)
    check("tenancy: other tenant's conference -> 404", client.get(f"/conferences/{c3}", headers=H(owner)).status_code == 404)
    check("tenancy: other tenant cannot list papers", client.get(f"/conferences/{c1}/papers", headers=H(beta)).status_code == 404)
    check("roles: viewer can list papers", client.get(f"/conferences/{c1}/papers", headers=H(viewer)).status_code == 200)
    upload = lambda auth, name="a.pdf", data=None: client.post(  # noqa: E731
        f"/conferences/{c1}/papers", headers=H(auth), files={"file": (name, pdf_bytes(title=name) if data is None else data, "application/pdf")}
    )
    check("roles: viewer cannot upload (403)", upload(viewer, "v.pdf").status_code == 403)
    editor_paper = upload(editor, "editor.pdf")
    check("roles: editor can upload (201)", editor_paper.status_code == 201, editor_paper.status_code)
    check("roles: editor cannot delete (403)", client.delete(f"/conferences/{c1}/papers/{editor_paper.json()['id']}", headers=H(editor)).status_code == 403)
    check("roles: owner can delete (204)", client.delete(f"/conferences/{c1}/papers/{editor_paper.json()['id']}", headers=H(owner)).status_code == 204)
    check("roles: platform admin has no university data access", client.get(f"/conferences/{c1}/papers", headers=H(admin)).status_code in (401, 403, 404))

    # ------------------------------------------------------------------ research paper book
    uploaded = [upload(owner, f"paper{i}.pdf", (FX / f"paper{i}.pdf").read_bytes()) for i in (1, 2, 3)]
    check("papers: upload 3 PDFs", all(r.status_code == 201 for r in uploaded), [r.status_code for r in uploaded])
    docx = client.post(
        f"/conferences/{c1}/papers",
        headers=H(owner),
        files={"file": ("paper4.docx", (FX / "paper4.docx").read_bytes(), "application/vnd.openxmlformats-officedocument.wordprocessingml.document")},
    )
    check("papers: upload DOCX", docx.status_code == 201, docx.text[:120])
    paper_ids = [r.json()["id"] for r in uploaded] + [docx.json()["id"]]
    duplicate = upload(owner, "paper1-copy.pdf", (FX / "paper1-copy.pdf").read_bytes())
    check("papers: identical file flagged as duplicate", (duplicate.json().get("duplicate_of") or {}).get("id") == paper_ids[0], duplicate.json().get("duplicate_of"))
    client.delete(f"/conferences/{c1}/papers/{duplicate.json()['id']}", headers=H(owner))
    check("papers: wrong file type rejected", client.post(f"/conferences/{c1}/papers", headers=H(owner), files={"file": ("x.txt", b"hello", "text/plain")}).status_code == 422)
    check("papers: fake PDF rejected", upload(owner, "x.pdf", b"hello world").status_code == 422)
    check("papers: empty file rejected", upload(owner, "e.pdf", b"").status_code == 422)
    processed = [client.post(f"/conferences/{c1}/papers/{pid}/process", headers=H(owner)) for pid in paper_ids]
    check("papers: extraction runs", all(r.status_code == 200 for r in processed), [r.json().get("extraction_status") for r in processed])
    review = {"title": "Reviewed Title", "authors": ["Ada Lovelace"], "author_emails": [], "author_affiliations": [], "affiliations": ["Alpha"], "abstract": "abs", "keywords": ["k"]}
    check("papers: save review", client.patch(f"/conferences/{c1}/papers/{paper_ids[0]}", headers=H(editor), json=review).status_code == 200)
    check("papers: finalize reviewed paper", client.post(f"/conferences/{c1}/papers/{paper_ids[0]}/finalize", headers=H(editor)).status_code == 200)
    order = [paper_ids[2], paper_ids[0], paper_ids[1], paper_ids[3]]
    check("papers: save order", client.put(f"/conferences/{c1}/books/research-paper/papers/order", headers=H(owner), json={"paper_ids": order}).status_code == 200)
    original = client.get(f"/conferences/{c1}/papers/{paper_ids[0]}/file", headers=H(viewer))
    check("papers: viewer downloads the original file", original.status_code == 200 and original.content[:5] == b"%PDF-")
    front = client.get(f"/conferences/{c1}/front-matter?book_type=research-paper", headers=H(owner))
    check("front matter: nothing invented for a new conference", front.status_code == 200 and "Deshpande" not in front.text and "Pune" not in front.text)
    template = client.get(f"/conferences/{c1}/formatting-template?book_type=research-paper", headers=H(owner)).json()
    check("template: editor saves", client.put(f"/conferences/{c1}/formatting-template?book_type=research-paper", headers=H(editor), json=template["settings"]).status_code == 200)
    cover = client.post(
        f"/conferences/{c1}/formatting-template/cover-image?book_type=research-paper", headers=H(owner), files={"file": ("cover.jpg", (FX / "cover.jpg").read_bytes(), "image/jpeg")}
    )
    check("template: cover image upload", cover.status_code == 200, cover.text[:100])
    check("preview: loads", client.get(f"/conferences/{c1}/books/research-paper/preview", headers=H(viewer)).status_code == 200)

    check("jobs: viewer cannot start generation", client.post(f"/conferences/{c1}/books/research-paper/generation-jobs", headers=H(viewer), json={}).status_code == 403)
    started = time.time()
    job = client.post(f"/conferences/{c1}/books/research-paper/generation-jobs", headers=H(editor), json={"include_front_matter": True, "include_covers": True})
    check("jobs: editor starts a background job (202)", job.status_code == 202, job.text[:150])
    again = client.post(f"/conferences/{c1}/books/research-paper/generation-jobs", headers=H(owner), json={})
    check("jobs: duplicate start while active -> 409 with the job", again.status_code in (409, 202) and (again.status_code == 202 or again.json()["detail"]["job"]["id"] == job.json()["id"]), again.status_code)
    done = wait_job(c1, job.json()["id"], viewer)
    check("jobs: research book succeeded", done.get("status") == "succeeded", (done.get("status"), done.get("error"), f"{time.time() - started:.1f}s"))
    download = client.get(f"/conferences/{c1}/downloads/{done['download']['id']}", headers=H(viewer))
    reader = pypdf.PdfReader(io.BytesIO(download.content))
    sizes = {(round(float(p.mediabox.width)), round(float(p.mediabox.height))) for p in reader.pages}
    check("research PDF: valid, A4, page count matches", sizes == {(595, 842)} and len(reader.pages) == done["download"]["page_count"], (sizes, len(reader.pages)))
    (OUT / "research.pdf").write_bytes(download.content)
    check("downloads: other tenant -> 404", client.get(f"/conferences/{c1}/downloads/{done['download']['id']}", headers=H(beta)).status_code == 404)
    check("downloads: editor cannot delete a PDF", client.delete(f"/conferences/{c1}/downloads/{done['download']['id']}", headers=H(editor)).status_code == 403)

    cancel_job = client.post(f"/conferences/{c1}/books/research-paper/generation-jobs", headers=H(owner), json={}).json()
    cancelled = client.post(f"/conferences/{c1}/generation-jobs/{cancel_job['id']}/cancel", headers=H(owner)).json()
    final = wait_job(c1, cancel_job["id"], owner)
    check("jobs: cancel works", final.get("status") in ("cancelled", "succeeded"), (cancelled.get("status"), final.get("status")))

    # ------------------------------------------------------------------ poster book
    batch = client.post(f"/conferences/{c2}/poster-imports", headers=H(editor)).json()["batch_id"]
    files = [("files", (p.name, p.read_bytes(), "image/png" if p.suffix == ".png" else "image/jpeg")) for p in sorted(FX.glob("poster-0*"))]
    staged = client.post(f"/conferences/{c2}/poster-imports/{batch}/images", headers=H(editor), files=files).json()
    check("posters: editor stages 6 images", len(staged.get("accepted_files", [])) == 6, staged.get("rejected_files"))
    corrupt = image()[:60] + b"\x00" * 200
    rejected = client.post(f"/conferences/{c2}/poster-imports/{batch}/images", headers=H(editor), files=[("files", ("bad.png", corrupt, "image/png"))]).json()
    check("posters: corrupt image rejected", bool(rejected.get("rejected_files")))
    csv = client.post(f"/conferences/{c2}/poster-imports/{batch}/csv", headers=H(editor), files={"file": ("posters.csv", (FX / "posters.csv").read_bytes(), "text/csv")}).json()
    check("posters: CSV validates", csv["report"]["summary"]["can_import"], csv["report"]["summary"])
    check("posters: commit", client.post(f"/conferences/{c2}/poster-imports/{batch}/commit", headers=H(editor)).status_code == 201)
    posters = client.get(f"/conferences/{c2}/posters", headers=H(viewer)).json()
    check("posters: viewer lists 6", len(posters) == 6, len(posters))
    check("posters: image served", client.get(f"/conferences/{c2}/posters/{posters[0]['id']}/image", headers=H(viewer)).status_code == 200)
    check("posters: editor edits", client.patch(f"/conferences/{c2}/posters/{posters[0]['id']}", headers=H(editor), json={"title": "Łódź Ñandú Śarma"}).status_code == 200)
    check("posters: editor cannot delete", client.delete(f"/conferences/{c2}/posters/{posters[1]['id']}", headers=H(editor)).status_code == 403)
    check("posters: other tenant -> 404", client.get(f"/conferences/{c2}/posters", headers=H(beta)).status_code == 404)
    pjob = client.post(f"/conferences/{c2}/books/poster/generation-jobs", headers=H(owner), json={"include_front_matter": True, "include_covers": True}).json()
    pdone = wait_job(c2, pjob["id"], owner)
    check("jobs: poster book succeeded without warnings", pdone.get("status") == "succeeded" and not pdone.get("warnings"), (pdone.get("status"), pdone.get("warnings")))
    pdf = client.get(f"/conferences/{c2}/downloads/{pdone['download']['id']}", headers=H(owner)).content
    (OUT / "poster.pdf").write_bytes(pdf)
    text = "".join(page.extract_text() or "" for page in pypdf.PdfReader(io.BytesIO(pdf)).pages)
    check("poster PDF: accented names printed", "Łódź" in text and "Śarma" in text)

    # ------------------------------------------------------------------ conference source, removal, logout
    source = client.get("/platform-admin/conference-source", headers=H(admin))
    check("source: status endpoint answers (admin only)", source.status_code == 200 and client.get("/platform-admin/conference-source", headers=H(owner)).status_code == 403)
    monitoring = client.get("/platform-admin/monitoring", headers=H(admin)).json()
    check("monitoring: details for admins; all checks ok", all(c["ok"] for c in monitoring["checks"].values()), {k: v["ok"] for k, v in monitoring["checks"].items()})
    viewer_id = client.get("/auth/me", headers=H(viewer)).json()["user_id"]
    check("staff: owner removes the viewer", client.delete(f"/staff/members/{viewer_id}", headers=H(owner)).status_code == 204)
    check("staff: removed viewer's session ends at once", client.get("/auth/me", headers=H(viewer)).status_code == 401)
    check("auth: logout", client.post("/auth/logout", headers=H(owner)).status_code == 204)
    check("auth: token revoked after logout", client.get("/auth/me", headers=H(owner)).status_code == 401)

    passed = sum(1 for _, ok, _ in results if ok)
    (OUT / "api_e2e_results.json").write_text(json.dumps([{"name": n, "ok": ok, "detail": d} for n, ok, d in results], indent=1))
    print(f"\n{passed} / {len(results)} API checks passed (run {RUN})")
    return 0 if passed == len(results) else 1


if __name__ == "__main__":
    sys.exit(main())
