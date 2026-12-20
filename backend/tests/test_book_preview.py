from fastapi.testclient import TestClient
from sqlalchemy.orm import Session
from app.models import Book, Document
from factories import auth_headers, create_conference, register_university, university_id_for

def test_preview_returns_saved_front_matter_and_paper_order(client: TestClient, db: Session):
    token=register_university(client,"preview")
    university_id=university_id_for(client,token)
    conference=create_conference(db,university_id=university_id,external_id="preview-1")
    initial=client.get(f"/conferences/{conference.id}/books/research-paper/preview",headers=auth_headers(token))
    assert initial.status_code==200,initial.text
    book_id=initial.json()["book_id"]
    owner_id=client.get("/auth/me",headers=auth_headers(token)).json()["user_id"]
    poster_book=Book(conference_id=conference.id,kind="poster",version=1,status="draft",created_by_user_id=owner_id)
    db.add(poster_book)
    db.flush()
    for position,title in [(1,"Second"),(0,"First")]:
        db.add(Document(university_id=university_id,conference_id=conference.id,book_id=book_id,kind="research_paper",original_filename=f"{title}.pdf",storage_key=f"{title}.pdf",content_type="application/pdf",sha256=f"hash-{title}",file_size=1,book_position=position,processing_status="reviewed",reviewed_metadata={"title":title,"authors":["Saved Author"],"author_emails":[],"author_affiliations":[],"affiliations":["Saved Organization"],"abstract":"Saved abstract","keywords":[]} ,created_by_user_id=owner_id))
    db.add(Document(university_id=university_id,conference_id=conference.id,book_id=poster_book.id,kind="research_paper",original_filename="Poster.pdf",storage_key="Poster.pdf",content_type="application/pdf",sha256="hash-poster",file_size=1,book_position=0,processing_status="reviewed",reviewed_metadata={"title":"Poster-only paper","authors":[],"author_emails":[],"author_affiliations":[],"affiliations":[],"abstract":"Not in the research paper book","keywords":[]} ,created_by_user_id=owner_id))
    db.flush()
    db.commit()

    template=client.get(f"/conferences/{conference.id}/formatting-template",headers=auth_headers(token)).json()["settings"]
    template["page_top"]=25
    assert client.put(f"/conferences/{conference.id}/formatting-template",json=template,headers=auth_headers(token)).status_code==200
    response=client.get(f"/conferences/{conference.id}/books/research-paper/preview",headers=auth_headers(token))
    assert response.status_code==200,response.text
    data=response.json(); assert [paper["reviewed_metadata"]["title"] for paper in data["papers"]]==["First","Second"]
    assert data["front_matter"]["fm"]["cover"]["title"]
    assert data["template"]["page_top"]==25
    assert data["book_id"]==book_id
    assert all(paper["reviewed_metadata"]["title"] != "Poster-only paper" for paper in data["papers"])