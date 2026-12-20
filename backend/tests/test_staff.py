"""Staff management: invitations, acceptance, role changes, removal, last-owner guard, isolation."""

from datetime import UTC, datetime, timedelta
from urllib.parse import parse_qs, urlparse

from sqlalchemy import select

from app.models import AuditEvent, Role, StaffInvitation
from factories import DEFAULT_PASSWORD, add_member, auth_headers, email_for, login, register_university, university_id_for

NEW_PASSWORD = "A-brand-new-password-42"


def _invite(client, token, email, role="editor"):
    return client.post("/staff/invitations", headers=auth_headers(token), json={"email": email, "role": role})


def _token_from(response) -> str:
    return parse_qs(urlparse(response.json()["invite_url"]).query)["token"][0]


def test_owner_invites_and_new_person_accepts(client, db) -> None:
    owner = register_university(client, "staff-a")
    invited = _invite(client, owner, "New.Editor@staff-a.example.com")
    assert invited.status_code == 201, invited.text
    body = invited.json()
    assert body["invitation"]["email"] == "new.editor@staff-a.example.com" and body["email_queued"] is False
    token = _token_from(invited)
    # Only the digest is stored, never the token itself.
    stored = db.scalar(select(StaffInvitation))
    assert token not in stored.token_hash and len(stored.token_hash) == 64

    listing = client.get("/staff", headers=auth_headers(owner)).json()
    assert [i["email"] for i in listing["invitations"]] == ["new.editor@staff-a.example.com"]
    assert "invite_url" not in str(listing) and token not in str(listing)

    info = client.post("/invitations/inspect", json={"token": token}).json()
    assert info == {**info, "role": "editor", "account_exists": False, "university": "University of Staff-A"}
    short = client.post("/invitations/accept", json={"token": token, "password": "short"})
    assert short.status_code == 422
    accepted = client.post("/invitations/accept", json={"token": token, "password": NEW_PASSWORD})
    assert accepted.status_code == 200, accepted.text
    me = client.get("/auth/me", headers=auth_headers(accepted.json()["access_token"])).json()
    assert me["role"] == "editor" and me["university_id"] == university_id_for(client, owner)
    # Single use.
    assert client.post("/invitations/accept", json={"token": token, "password": NEW_PASSWORD}).status_code == 400
    assert login(client, "new.editor@staff-a.example.com", NEW_PASSWORD)
    actions = set(db.scalars(select(AuditEvent.action).where(AuditEvent.entity_type == "staff")))
    assert {"staff.invite", "staff.accept"} <= actions


def test_only_owners_manage_staff(client, db) -> None:
    owner = register_university(client, "staff-b")
    uid = university_id_for(client, owner)
    add_member(db, university_id=uid, slug="staff-b", role=Role.EDITOR, local="editor")
    add_member(db, university_id=uid, slug="staff-b", role=Role.VIEWER, local="viewer")
    for local in ("editor", "viewer"):
        token = login(client, email_for("staff-b", local))
        assert client.get("/staff", headers=auth_headers(token)).status_code == 403
        assert _invite(client, token, "x@staff-b.example.com").status_code == 403
    assert client.get("/staff").status_code == 401


def test_invitation_conflicts(client, db) -> None:
    owner = register_university(client, "staff-c")
    register_university(client, "staff-other")
    assert _invite(client, owner, email_for("staff-c")).status_code == 409  # already a member
    assert _invite(client, owner, email_for("staff-other")).status_code == 409  # other university
    assert _invite(client, owner, "p@staff-c.example.com").status_code == 201
    assert _invite(client, owner, "P@staff-c.example.com").status_code == 409  # pending
    assert _invite(client, owner, "q@staff-c.example.com", role="admin").status_code == 422


def test_revoked_and_expired_invitations_cannot_be_used(client, db) -> None:
    owner = register_university(client, "staff-d")
    first = _invite(client, owner, "r@staff-d.example.com")
    revoke = client.delete(f"/staff/invitations/{first.json()['invitation']['id']}", headers=auth_headers(owner))
    assert revoke.status_code == 204
    assert client.post("/invitations/accept", json={"token": _token_from(first), "password": NEW_PASSWORD}).status_code == 400
    # After revoking, the address can be invited again.
    second = _invite(client, owner, "r@staff-d.example.com")
    assert second.status_code == 201
    row = db.get(StaffInvitation, second.json()["invitation"]["id"])
    row.expires_at = datetime.now(UTC) - timedelta(minutes=1)
    db.commit()
    assert client.post("/invitations/inspect", json={"token": _token_from(second)}).status_code == 400
    assert client.get("/staff", headers=auth_headers(owner)).json()["invitations"] == []


def test_existing_account_without_university_must_prove_its_password(client, db) -> None:
    from app.models import User
    from app.security import hash_password

    db.add(User(email="loner@staff-e.example.com", password_hash=hash_password(DEFAULT_PASSWORD)))
    db.commit()
    owner = register_university(client, "staff-e")
    token = _token_from(_invite(client, owner, "loner@staff-e.example.com", role="viewer"))
    assert client.post("/invitations/inspect", json={"token": token}).json()["account_exists"] is True
    wrong = client.post("/invitations/accept", json={"token": token, "password": "not-the-password-at-all"})
    assert wrong.status_code == 401
    ok = client.post("/invitations/accept", json={"token": token, "password": DEFAULT_PASSWORD})
    assert ok.status_code == 200
    assert client.get("/auth/me", headers=auth_headers(ok.json()["access_token"])).json()["role"] == "viewer"


def test_role_changes_and_last_owner_guard(client, db) -> None:
    owner = register_university(client, "staff-f")
    uid = university_id_for(client, owner)
    editor = add_member(db, university_id=uid, slug="staff-f", role=Role.EDITOR, local="editor")
    owner_id = client.get("/auth/me", headers=auth_headers(owner)).json()["user_id"]
    # The only owner cannot step down or be removed.
    assert client.patch(f"/staff/members/{owner_id}", headers=auth_headers(owner), json={"role": "editor"}).status_code == 409
    assert client.delete(f"/staff/members/{owner_id}", headers=auth_headers(owner)).status_code == 409
    # Promote the editor; now the first owner may step down.
    promoted = client.patch(f"/staff/members/{editor.id}", headers=auth_headers(owner), json={"role": "owner"})
    assert promoted.status_code == 200 and promoted.json()["role"] == "owner"
    assert client.patch(f"/staff/members/{owner_id}", headers=auth_headers(owner), json={"role": "viewer"}).status_code == 200
    # The former owner is now a viewer and lost staff access.
    assert client.get("/staff", headers=auth_headers(owner)).status_code == 403


def test_removal_revokes_access_immediately_and_keeps_the_account(client, db) -> None:
    owner = register_university(client, "staff-g")
    uid = university_id_for(client, owner)
    viewer = add_member(db, university_id=uid, slug="staff-g", role=Role.VIEWER, local="viewer")
    viewer_token = login(client, email_for("staff-g", "viewer"))
    assert client.get("/auth/me", headers=auth_headers(viewer_token)).status_code == 200
    assert client.delete(f"/staff/members/{viewer.id}", headers=auth_headers(owner)).status_code == 204
    assert client.get("/auth/me", headers=auth_headers(viewer_token)).status_code == 401  # old session ended
    db.expire_all()
    from app.models import User

    assert db.get(User, viewer.id) is not None  # account kept
    members = client.get("/staff", headers=auth_headers(owner)).json()["members"]
    assert [m["email"] for m in members] == [email_for("staff-g")]


def test_owners_cannot_reach_another_universitys_staff(client, db) -> None:
    owner_a = register_university(client, "staff-h")
    owner_b = register_university(client, "staff-i")
    uid_b = university_id_for(client, owner_b)
    member_b = add_member(db, university_id=uid_b, slug="staff-i", role=Role.EDITOR, local="editor")
    invite_b = _invite(client, owner_b, "z@staff-i.example.com").json()["invitation"]["id"]
    assert client.patch(f"/staff/members/{member_b.id}", headers=auth_headers(owner_a), json={"role": "viewer"}).status_code == 404
    assert client.delete(f"/staff/members/{member_b.id}", headers=auth_headers(owner_a)).status_code == 404
    assert client.delete(f"/staff/invitations/{invite_b}", headers=auth_headers(owner_a)).status_code == 404
    assert all(m["email"].endswith("staff-h.example.com") for m in client.get("/staff", headers=auth_headers(owner_a)).json()["members"])


def test_guessing_invitation_tokens_is_rate_limited(client, db) -> None:
    codes = [client.post("/invitations/inspect", json={"token": f"guess-{i:030d}"}).status_code for i in range(12)]
    assert codes[0] == 400 and codes[-1] == 429
