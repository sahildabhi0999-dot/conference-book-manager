from datetime import datetime

from pydantic import BaseModel, ConfigDict, EmailStr, Field, field_validator, model_validator

MIN_PASSWORD_LENGTH = 12
MAX_PASSWORD_LENGTH = 128


class RegisterRequest(BaseModel):
    """Local-development tenant bootstrap payload."""

    model_config = ConfigDict(extra="forbid")

    university_name: str = Field(min_length=2, max_length=255)
    university_slug: str = Field(pattern=r"^[a-z0-9-]{2,100}$")
    email: EmailStr
    password: str = Field(min_length=MIN_PASSWORD_LENGTH, max_length=MAX_PASSWORD_LENGTH)


class LoginRequest(BaseModel):
    email: EmailStr
    password: str = Field(min_length=1, max_length=MAX_PASSWORD_LENGTH)


class ForgotPasswordRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    email: EmailStr


class ResetPasswordRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    token: str = Field(min_length=20, max_length=200)
    password: str = Field(min_length=MIN_PASSWORD_LENGTH, max_length=MAX_PASSWORD_LENGTH)


class ChangePasswordRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    current_password: str = Field(min_length=1, max_length=MAX_PASSWORD_LENGTH)
    new_password: str = Field(min_length=MIN_PASSWORD_LENGTH, max_length=MAX_PASSWORD_LENGTH)


class MessageResponse(BaseModel):
    message: str


class TokenResponse(BaseModel):
    access_token: str
    token_type: str = "bearer"


class MeResponse(BaseModel):
    user_id: str
    email: EmailStr
    is_platform_admin: bool
    university_id: str | None = None
    role: str | None = None
    # Display only (sidebar, dashboard greeting); never used for authorization.
    university_name: str | None = None
    organization_code: str | None = None


class UniversityCreateRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: str = Field(min_length=2, max_length=255)
    slug: str = Field(pattern=r"^[a-z0-9-]{2,100}$")
    is_active: bool = True
    owner_email: EmailStr | None = Field(default=None, max_length=320)
    owner_password: str | None = Field(
        default=None, min_length=MIN_PASSWORD_LENGTH, max_length=MAX_PASSWORD_LENGTH
    )

    @field_validator("name")
    @classmethod
    def strip_name(cls, value: str) -> str:
        value = value.strip()
        if len(value) < 2:
            raise ValueError("Name must contain at least two non-whitespace characters")
        return value

    @model_validator(mode="after")
    def validate_owner_credentials(self) -> "UniversityCreateRequest":
        if (self.owner_email is None) != (self.owner_password is None):
            raise ValueError("Owner email and temporary password must be provided together")
        return self


class UniversityUpdateRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: str | None = Field(default=None, min_length=2, max_length=255)
    slug: str | None = Field(default=None, pattern=r"^[a-z0-9-]{2,100}$")
    is_active: bool | None = None

    @field_validator("name")
    @classmethod
    def strip_name(cls, value: str | None) -> str | None:
        if value is None:
            return value
        value = value.strip()
        if len(value) < 2:
            raise ValueError("Name must contain at least two non-whitespace characters")
        return value

    @model_validator(mode="after")
    def validate_changes(self) -> "UniversityUpdateRequest":
        if not self.model_fields_set:
            raise ValueError("At least one university field must be provided")
        if any(getattr(self, name) is None for name in self.model_fields_set):
            raise ValueError("University fields cannot be null")
        return self


class UniversityResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: str
    name: str
    slug: str
    is_active: bool
    created_at: datetime


class ConferenceCreateRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    university_id: str = Field(min_length=1, max_length=36)
    title: str = Field(min_length=1, max_length=500)
    year: int = Field(ge=1000, le=9999)
    source_system: str | None = Field(default=None, min_length=1, max_length=100)
    source_external_id: str | None = Field(default=None, min_length=1, max_length=255)
    is_active: bool = True

    @field_validator("title", "source_system", "source_external_id")
    @classmethod
    def strip_nonempty_text(cls, value: str | None) -> str | None:
        if value is None:
            return value
        value = value.strip()
        if not value:
            raise ValueError("Field cannot contain only whitespace")
        return value

    @model_validator(mode="after")
    def validate_source_pair(self) -> "ConferenceCreateRequest":
        if (self.source_system is None) != (self.source_external_id is None):
            raise ValueError("Source system and external ID must be provided together")
        return self


class ConferenceUpdateRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    university_id: str | None = Field(default=None, min_length=1, max_length=36)
    title: str | None = Field(default=None, min_length=1, max_length=500)
    year: int | None = Field(default=None, ge=1000, le=9999)
    source_system: str | None = Field(default=None, min_length=1, max_length=100)
    source_external_id: str | None = Field(default=None, min_length=1, max_length=255)
    is_active: bool | None = None

    @field_validator("title", "source_system", "source_external_id")
    @classmethod
    def strip_nonempty_text(cls, value: str | None) -> str | None:
        if value is None:
            return value
        value = value.strip()
        if not value:
            raise ValueError("Field cannot contain only whitespace")
        return value

    @model_validator(mode="after")
    def validate_changes(self) -> "ConferenceUpdateRequest":
        if not self.model_fields_set:
            raise ValueError("At least one conference field must be provided")
        if any(
            getattr(self, name) is None
            for name in self.model_fields_set & {"university_id", "title", "year", "is_active"}
        ):
            raise ValueError("Conference fields cannot be null")
        return self


class ConferenceResponse(BaseModel):
    """Read-only projection of a conference."""

    model_config = ConfigDict(from_attributes=True)

    id: str
    university_id: str
    source_system: str | None
    source_external_id: str | None
    title: str
    year: int
    is_active: bool


class UniversityConferenceDetailResponse(ConferenceResponse):
    """Conference details with only the source metadata safe for the university UI."""

    organization: str | None = None
    location: str | None = None
    dates: str | None = None
    start_date: str | None = None
    end_date: str | None = None


class PaperMetadataResponse(BaseModel):
    """Extracted paper fields shown as suggestions for owner review."""

    title: str | None = None
    authors: list[str] = Field(default_factory=list)
    author_emails: list[str] = Field(default_factory=list)
    author_affiliations: list[str] = Field(default_factory=list)
    affiliations: list[str] = Field(default_factory=list)
    abstract: str | None = None
    keywords: list[str] = Field(default_factory=list)
    body_text: str | None = None
    body_truncated: bool = False


class PaperReviewRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    title: str = Field(min_length=1, max_length=500)
    authors: list[str] = Field(default_factory=list, max_length=50)
    author_emails: list[str] = Field(default_factory=list, max_length=50)
    author_affiliations: list[str] = Field(default_factory=list, max_length=50)
    affiliations: list[str] = Field(default_factory=list, max_length=50)
    abstract: str = Field(default="", max_length=20_000)
    keywords: list[str] = Field(default_factory=list, max_length=100)

    @field_validator("title", "abstract")
    @classmethod
    def strip_text(cls, value: str) -> str:
        return value.strip()

    @field_validator("authors", "affiliations", "keywords")
    @classmethod
    def clean_entries(cls, values: list[str]) -> list[str]:
        return [item.strip() for item in values if item.strip()]

    @field_validator("author_emails", "author_affiliations")
    @classmethod
    def clean_author_details(cls, values: list[str]) -> list[str]:
        return [item.strip() for item in values]

    @model_validator(mode="after")
    def require_title(self) -> "PaperReviewRequest":
        if not self.title:
            raise ValueError("Paper title cannot be blank")
        return self


class DuplicatePaperRef(BaseModel):
    id: str
    original_filename: str


class PaperResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: str
    conference_id: str | None
    book_position: int
    original_filename: str
    content_type: str
    file_size: int
    processing_status: str
    extraction_status: str | None
    extraction_error: str | None
    extracted_metadata: PaperMetadataResponse | None
    reviewed_metadata: PaperMetadataResponse | None
    created_at: datetime
    # Set only on the upload response when the same file (by SHA-256) is already in this conference.
    duplicate_of: DuplicatePaperRef | None = None


class PaperOrderRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    paper_ids: list[str] = Field(max_length=5000)


class AuditEventResponse(BaseModel):
    """Read-only projection of an audit event, exposed to university owners only."""

    model_config = ConfigDict(from_attributes=True)

    id: str
    university_id: str
    action: str
    entity_type: str
    entity_id: str
    actor_user_id: str | None
    details: dict
    created_at: datetime


class FrontMatterMetadata(BaseModel):
    name: str = ""
    yearEd: str = ""
    isbn: str = ""
    publisher: str = ""
    venue: str = ""
    date: str = ""
    editors: str = ""


class FrontMatterCover(BaseModel):
    title: str = ""
    year: str = ""
    org: str = ""


class FrontMatterTitle(BaseModel):
    pre: str = ""
    title: str = ""
    year: str = ""
    by: str = ""
    org: str = ""


FRONT_MATTER_TEXT_MAX_CHARS = 60_000  # at most MAX_PREFACE_PAGES pages; longer text is rejected, never silently cut


class FrontMatterText(BaseModel):
    text: str = Field(default="", max_length=FRONT_MATTER_TEXT_MAX_CHARS)


class FrontMatterToc(BaseModel):
    heading: str = "Contents"
    ovr: dict[str, str] = Field(default_factory=dict)


class FrontMatterAssetResponse(BaseModel):
    id: str
    section: str
    position: int
    kind: str
    original_filename: str
    content_type: str


class FrontMatterImportResponse(BaseModel):
    section: str
    metadata: dict[str, str] = Field(default_factory=dict)
    content: dict[str, str] = Field(default_factory=dict)
    warnings: list[str] = Field(default_factory=list)
    assets: list[FrontMatterAssetResponse] = Field(default_factory=list)


class FrontMatterContent(BaseModel):
    cover: FrontMatterCover = Field(default_factory=FrontMatterCover)
    title: FrontMatterTitle = Field(default_factory=FrontMatterTitle)
    org: FrontMatterText = Field(default_factory=FrontMatterText)
    tpc: FrontMatterText = Field(default_factory=FrontMatterText)
    preface: FrontMatterText = Field(default_factory=FrontMatterText)
    toc: FrontMatterToc = Field(default_factory=FrontMatterToc)
    # These blocks are the loss-minimising representation produced by DOCX import.
    # The editable prototype fields above remain the print/template inputs.
    imported_sections: dict[str, list[dict]] = Field(default_factory=dict)
    committee_image_enabled: bool = False


class FrontMatterPayload(BaseModel):
    meta: FrontMatterMetadata = Field(default_factory=FrontMatterMetadata)
    fm: FrontMatterContent = Field(default_factory=FrontMatterContent)


class FrontMatterResponse(BaseModel):
    meta: FrontMatterMetadata
    fm: FrontMatterContent
    updated_at: datetime | None = None
    assets: list[FrontMatterAssetResponse] = Field(default_factory=list)


class FormattingTemplateSettings(BaseModel):
    model_config = ConfigDict(extra="forbid")
    page_top: int = Field(default=18, ge=8, le=30)
    page_bottom: int = Field(default=28, ge=18, le=42)
    page_side: int = Field(default=20, ge=12, le=32)
    paper_font_family: str = Field(default="serif", pattern="^(serif|sans)$")
    paper_title_size: float = Field(default=22, ge=12, le=30)
    paper_body_size: float = Field(default=10, ge=8, le=14)
    paper_line_spacing: float = Field(default=1.5, ge=1.1, le=2)
    header_on: bool = True
    header_conf: str = Field(default="", max_length=500)
    header_org: str = Field(default="", max_length=500)
    header_year: str = Field(default="", max_length=20)
    header_rule: bool = True
    header_logos: bool = True
    header_left_logo: bool = True
    header_center_logo: bool = True
    header_right_logo: bool = True
    header_logo_size: int = Field(default=16, ge=10, le=26)
    header_left_logo_asset_id: str | None = Field(default=None, max_length=36)
    header_left_logo_asset_name: str = Field(default="", max_length=512)
    header_left_logo_asset_content_type: str = Field(default="", max_length=255)
    header_center_logo_asset_id: str | None = Field(default=None, max_length=36)
    header_center_logo_asset_name: str = Field(default="", max_length=512)
    header_center_logo_asset_content_type: str = Field(default="", max_length=255)
    header_right_logo_asset_id: str | None = Field(default=None, max_length=36)
    header_right_logo_asset_name: str = Field(default="", max_length=512)
    header_right_logo_asset_content_type: str = Field(default="", max_length=255)
    footer_on: bool = True
    footer_text: str = Field(default="", max_length=500)
    footer_position: str = Field(default="outer", pattern="^(left|center|right|outer)$")
    footer_rule: bool = True
    toc_leaders: bool = True
    toc_numbers: bool = True
    toc_size: float = Field(default=9, ge=7, le=11)
    cover_title_size: float = Field(default=28, ge=18, le=42)
    cover_text_size: float = Field(default=12, ge=8, le=20)
    cover_text_align: str = Field(default="center", pattern="^(left|center)$")
    cover_overlay: int = Field(default=45, ge=0, le=85)
    # Where the cover picture sits, like a crop in a design tool: zoom is a percentage of the size that just
    # covers the page (100 = fill); x/y choose which part of the picture shows (0 = left/top edge, 50 = centre).
    cover_image_x: float = Field(default=50, ge=0, le=100)
    cover_image_y: float = Field(default=50, ge=0, le=100)
    cover_image_zoom: float = Field(default=100, ge=100, le=400)
    cover_image_id: str | None = Field(default=None, max_length=36)
    cover_image_name: str = Field(default="", max_length=512)
    cover_image_content_type: str = Field(default="", max_length=255)

    @field_validator("header_conf", "header_org", "header_year", "footer_text")
    @classmethod
    def trim_text(cls, value: str) -> str:
        return value.strip()


class BookPreviewResponse(BaseModel):
    book_id: str
    book_type: str
    conference: ConferenceResponse
    front_matter: FrontMatterResponse
    template: FormattingTemplateSettings
    papers: list[PaperResponse] = Field(default_factory=list)


class FormattingTemplateResponse(BaseModel):
    name: str = "Proceedings Standard"
    settings: FormattingTemplateSettings
    updated_at: datetime | None = None


class UniversityRegistrationCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    university_name: str = Field(min_length=2, max_length=255)
    contact_name: str = Field(min_length=2, max_length=255)
    contact_email: EmailStr = Field(max_length=320)
    password: str = Field(min_length=MIN_PASSWORD_LENGTH, max_length=MAX_PASSWORD_LENGTH)

    @field_validator("university_name", "contact_name")
    @classmethod
    def strip_text(cls, value: str) -> str:
        value = " ".join(value.split())
        if len(value) < 2:
            raise ValueError("Must contain at least two non-whitespace characters")
        return value


class UniversityRegistrationReceived(BaseModel):
    message: str


class UniversityRegistrationResponse(BaseModel):
    """Admin view of a request. Never includes the stored password hash."""

    model_config = ConfigDict(from_attributes=True)

    id: str
    university_name: str
    requested_slug: str
    contact_name: str
    contact_email: EmailStr
    status: str
    flow: str = "review"
    organization_type: str = "university"
    decision_reason: str | None
    reviewed_by_user_id: str | None
    reviewed_at: datetime | None
    university_id: str | None
    created_at: datetime


class UniversityRegistrationApprove(BaseModel):
    model_config = ConfigDict(extra="forbid")

    slug: str | None = Field(default=None, pattern=r"^[a-z0-9-]{2,100}$")


class UniversityRegistrationReject(BaseModel):
    model_config = ConfigDict(extra="forbid")

    reason: str = Field(min_length=3, max_length=500)

    @field_validator("reason")
    @classmethod
    def strip_reason(cls, value: str) -> str:
        value = value.strip()
        if len(value) < 3:
            raise ValueError("A reason of at least three characters is required")
        return value
