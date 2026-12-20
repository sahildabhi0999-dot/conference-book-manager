export type MeResponse = {
  user_id: string;
  email: string;
  is_platform_admin: boolean;
  university_id: string | null;
  role: string | null;
  university_name?: string | null;
  organization_code?: string | null;
};

export type University = {
  id: string;
  name: string;
  slug: string;
  is_active: boolean;
  created_at: string;
};

export type Conference = {
  id: string;
  university_id: string;
  source_system: string | null;
  source_external_id: string | null;
  title: string;
  year: number;
  is_active: boolean;
  organization?: string | null;
  location?: string | null;
  dates?: string | null;
  start_date?: string | null;
  end_date?: string | null;
};

export type PaperMetadata = {
  title: string | null;
  authors: string[];
  author_emails: string[];
  author_affiliations: string[];
  affiliations: string[];
  abstract: string | null;
  keywords: string[];
  body_text: string | null;
  body_truncated: boolean;
};

export type ResearchPaper = {
  id: string;
  conference_id: string | null;
  book_position: number;
  original_filename: string;
  content_type: string;
  file_size: number;
  processing_status: "processing" | "needs_review" | "reviewed" | "finalized" | "failed" | string;
  extraction_status: "complete" | "no_text" | "failed" | string | null;
  extraction_error: string | null;
  extracted_metadata: PaperMetadata | null;
  reviewed_metadata: PaperMetadata | null;
  created_at: string;
  /** Present on an upload response when the identical file is already in this conference. */
  duplicate_of?: { id: string; original_filename: string } | null;
};

export type PaperReview = {
  title: string;
  authors: string[];
  author_emails: string[];
  author_affiliations: string[];
  affiliations: string[];
  abstract: string;
  keywords: string[];
};

export type PosterChanges = Partial<{ title: string; authors: string; department: string; abstract: string }> & { page?: number | null };

export const updatePoster = (conferenceId: string, posterId: string, changes: PosterChanges, token: string) =>
  apiRequest<Poster>(`/conferences/${encodeURIComponent(conferenceId)}/posters/${encodeURIComponent(posterId)}`, { method: "PATCH", body: JSON.stringify(changes) }, token);

export const reorderPosters = (conferenceId: string, posterIds: string[], token: string) =>
  apiRequest<Poster[]>(`/conferences/${encodeURIComponent(conferenceId)}/posters/order`, { method: "PUT", body: JSON.stringify({ poster_ids: posterIds }) }, token);

export type GeneratedDownload = {
  id: string;
  book_type: string;
  filename: string;
  size_bytes: number;
  page_count: number;
  created_at: string | null;
  created_by: string | null;
  options: { include_front_matter?: boolean; include_covers?: boolean; stamp_page_numbers?: boolean; posters?: number; papers?: number };
};

const conferencePath = (conferenceId: string) => `/conferences/${encodeURIComponent(conferenceId)}`;

export type GenerateOptions = { include_front_matter: boolean; include_covers: boolean; stamp_page_numbers?: boolean };

export const generateBook = (conferenceId: string, bookType: "poster" | "research-paper", options: GenerateOptions, token: string) =>
  apiRequest<GeneratedDownload & { warnings?: string[] }>(
    `${conferencePath(conferenceId)}/books/${bookType}/generate`,
    { method: "POST", body: JSON.stringify(options) },
    token,
  );

export type GenerationJob = {
  id: string;
  conference_id: string;
  book_type: "poster" | "research-paper" | string;
  status: "queued" | "running" | "succeeded" | "failed" | "cancelled";
  progress: { done: number; total: number; percent: number };
  cancel_requested: boolean;
  attempts: number;
  worker: string | null;
  error: string | null;
  warnings: string[];
  options: Partial<GenerateOptions>;
  download: GeneratedDownload | null;
  created_at: string | null;
  started_at: string | null;
  finished_at: string | null;
};

export const ACTIVE_JOB_STATUSES = ["queued", "running"] as const;

export const startGenerationJob = (conferenceId: string, bookType: string, options: GenerateOptions, token: string) =>
  apiRequest<GenerationJob>(
    `${conferencePath(conferenceId)}/books/${encodeURIComponent(bookType)}/generation-jobs`,
    { method: "POST", body: JSON.stringify(options) },
    token,
  );

export const listGenerationJobs = (conferenceId: string, bookType: string, token: string, limit = 1) =>
  apiRequest<GenerationJob[]>(
    `${conferencePath(conferenceId)}/generation-jobs?book_type=${encodeURIComponent(bookType)}&limit=${limit}`,
    {},
    token,
  );

export const getGenerationJob = (conferenceId: string, jobId: string, token: string) =>
  apiRequest<GenerationJob>(`${conferencePath(conferenceId)}/generation-jobs/${encodeURIComponent(jobId)}`, {}, token);

export const cancelGenerationJob = (conferenceId: string, jobId: string, token: string) =>
  apiRequest<GenerationJob>(`${conferencePath(conferenceId)}/generation-jobs/${encodeURIComponent(jobId)}/cancel`, { method: "POST" }, token);

export const generatePosterBook = (conferenceId: string, options: GenerateOptions, token: string) => generateBook(conferenceId, "poster", options, token);

export const listDownloads = (conferenceId: string, token: string, bookType = "poster") =>
  apiRequest<GeneratedDownload[]>(`${conferencePath(conferenceId)}/downloads?book_type=${encodeURIComponent(bookType)}`, {}, token);

export const downloadGeneratedFile = (conferenceId: string, downloadId: string, token: string) =>
  apiRequest<Blob>(`${conferencePath(conferenceId)}/downloads/${encodeURIComponent(downloadId)}`, {}, token, "blob");

export const deleteDownload = (conferenceId: string, downloadId: string, token: string) =>
  apiRequest<void>(`${conferencePath(conferenceId)}/downloads/${encodeURIComponent(downloadId)}`, { method: "DELETE" }, token);

/** Ends the session on the server. Best effort: the caller clears the local session either way. */
export async function revokeSession(token: string, everywhere = false): Promise<void> {
  try {
    await apiRequest<void>(everywhere ? "/auth/logout-all" : "/auth/logout", { method: "POST" }, token);
  } catch {
    // The token may already be expired or revoked; there is nothing more to do.
  }
}

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly fields?: Record<string, string>,
    /** The parsed error body, for callers that need structured details (e.g. a 409 with the existing job). */
    readonly payload?: unknown,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

/**
 * The API address. Production builds always set NEXT_PUBLIC_API_BASE_URL. Without it (local
 * development) the API is on port 8000 of the same host name as the page: browsers treat localhost
 * and 127.0.0.1 as different sites, so a page on one calling the API on the other would never get the
 * SameSite=Strict session cookie, and sign-in would silently fail.
 */
export function apiBaseUrl(): string {
  const configured = process.env.NEXT_PUBLIC_API_BASE_URL?.replace(/\/$/, "");
  if (configured) return configured;
  if (typeof window !== "undefined" && window.location?.hostname) return `http://${window.location.hostname}:8000`;
  return "http://127.0.0.1:8000";
}

export const UNIVERSITY_SESSION_KEY = "cbm.university.session";
export const ADMIN_SESSION_KEY = "cbm.admin.session";
export const SESSION_KEY = UNIVERSITY_SESSION_KEY;

export function clearAdminSession(): void {
  window.sessionStorage.removeItem(ADMIN_SESSION_KEY);
  window.dispatchEvent(new Event("cbm:session-expired"));
}

/**
 * Browser sessions live in httpOnly cookies set by the API, so page scripts never hold the real
 * token. What the app keeps in sessionStorage is only a marker ("cookie:university" or
 * "cookie:admin") that says which session a tab uses. Any other value is treated as a bearer token,
 * which keeps API scripts and older sessions working.
 */
export type SessionScope = "admin" | "university";
const COOKIE_PREFIX = "cookie:";

export function cookieSession(scope: SessionScope): string {
  return `${COOKIE_PREFIX}${scope}`;
}

function readCookie(name: string): string {
  if (typeof document === "undefined") return "";
  const match = document.cookie.split("; ").find((part) => part.startsWith(`${name}=`));
  return match ? decodeURIComponent(match.slice(name.length + 1)) : "";
}

/** Headers that identify the session for a request (used by apiRequest and the PDF viewer). */
export function sessionHeaders(token: string | null | undefined, method = "GET"): Record<string, string> {
  if (!token) return {};
  if (token.startsWith(COOKIE_PREFIX)) {
    const headers: Record<string, string> = { "X-CBM-Session": token.slice(COOKIE_PREFIX.length) };
    if (!["GET", "HEAD", "OPTIONS"].includes(method.toUpperCase())) headers["X-CSRF-Token"] = readCookie("cbm_csrf");
    return headers;
  }
  return { Authorization: `Bearer ${token}` };
}

/** Changes the signed-in user's password; other devices are signed out, this one stays signed in. */
export async function changePassword(token: string, currentPassword: string, newPassword: string): Promise<void> {
  await apiRequest<{ access_token: string; token_type: string }>(
    "/auth/change-password",
    { method: "POST", body: JSON.stringify({ current_password: currentPassword, new_password: newPassword }) },
    token,
  );
}

/** Signs in and starts a cookie session; returns the marker to keep in sessionStorage. */
export async function signIn(email: string, password: string, scope: SessionScope): Promise<string> {
  await apiRequest<{ access_token: string; token_type: string }>("/auth/login", {
    method: "POST",
    headers: { "X-CBM-Session": scope },
    body: JSON.stringify({ email, password }),
  });
  return cookieSession(scope);
}

/**
 * What to say when a request never reached the API (offline, server stopped, or the browser blocked
 * it because this site's address is not allowed by the API's FRONTEND_ORIGIN / FRONTEND_ORIGINS).
 */
export function networkErrorMessage(): string {
  if (typeof navigator !== "undefined" && navigator.onLine === false) {
    return "You're offline. Check your internet connection, then try again.";
  }
  let server = "the server";
  try {
    server = new URL(apiBaseUrl()).host;
  } catch {
    // keep the generic wording
  }
  return `Can't connect to ${server}. Check your internet connection and that the server is running, then try again.`;
}

export async function apiRequest<T>(
  path: string,
  init: RequestInit = {},
  token?: string,
  responseType: "json" | "blob" = "json",
): Promise<T> {
  const headers = new Headers(init.headers);
  const isFormData = typeof FormData !== "undefined" && init.body instanceof FormData;
  if (init.body !== undefined && !isFormData && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }
  for (const [name, value] of Object.entries(sessionHeaders(token, init.method ?? "GET"))) headers.set(name, value);

  let response: Response;
  try {
    response = await fetch(`${apiBaseUrl()}${path}`, { ...init, headers, cache: "no-store", credentials: "include" });
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") throw error;
    throw new ApiError(networkErrorMessage(), 0);
  }

  if (response.status === 204) return undefined as T;

  if (!response.ok) {
    let payload: unknown;
    try {
      payload = await response.json();
    } catch {
      payload = null;
    }

    if (response.status === 401 && token) clearAdminSession();
    const serverDetail =
      payload && typeof payload === "object" && "detail" in payload && typeof payload.detail === "string" ? payload.detail : "";
    if (response.status === 503 && serverDetail) {
      // Deliberate "busy, try again" answers (for example while another book is being generated).
      throw new ApiError(serverDetail, response.status);
    }
    if (response.status >= 500) {
      throw new ApiError("The server could not complete this request. Try again later.", response.status);
    }

    const fields: Record<string, string> = {};
    let message =
      response.status === 401
        ? token
          ? "Your session has expired. Sign in again."
          : "Invalid email or password."
        : response.status === 403
          ? forbiddenMessage(serverDetail)
          : "The request was not accepted.";
    if (payload && typeof payload === "object" && "detail" in payload) {
      const detail = payload.detail;
      const structured =
        detail && typeof detail === "object" && !Array.isArray(detail) ? (detail as { message?: unknown; field?: unknown }) : null;
      if (response.status === 401 && !token && structured && typeof structured.message === "string") {
        // A failed sign-in that says which box is wrong: {"message": "...", "field": "email" | "password"}.
        message = structured.message;
        if (typeof structured.field === "string") fields[structured.field] = structured.message;
      } else if (typeof detail === "string" && response.status !== 401 && response.status !== 403) {
        message = detail;
      } else if (
        detail &&
        typeof detail === "object" &&
        !Array.isArray(detail) &&
        "message" in detail &&
        typeof (detail as { message: unknown }).message === "string" &&
        response.status !== 401 &&
        response.status !== 403
      ) {
        message = (detail as { message: string }).message;
        if (typeof structured?.field === "string") fields[structured.field] = message;
      } else if (Array.isArray(detail)) {
        for (const issue of detail) {
          if (
            issue &&
            typeof issue === "object" &&
            "loc" in issue &&
            "msg" in issue &&
            Array.isArray(issue.loc)
          ) {
            const field = issue.loc.at(-1);
            if (typeof field === "string" && typeof issue.msg === "string") {
              fields[field] = issue.msg;
            }
          }
        }
        if (Object.keys(fields).length > 0) message = "Check the highlighted fields.";
      }
    }
    throw new ApiError(message, response.status, fields, payload);
  }

  if (responseType === "blob") return (await response.blob()) as T;
  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    payload = null;
  }
  return payload as T;
}

/** Plain-language text for a 403. Server details here never contain sensitive data. */
export function forbiddenMessage(detail: string): string {
  if (detail === "Insufficient role") return "Your role does not allow this action. Ask your university's owner.";
  if (detail === "Platform administrator required") return "This area is only for platform administrators.";
  return detail || "You do not have permission to do this.";
}

function conferencePapersPath(conferenceId: string): string {
  return `/conferences/${encodeURIComponent(conferenceId)}/papers`;
}

export function listResearchPapers(
  conferenceId: string,
  token: string,
): Promise<ResearchPaper[]> {
  return apiRequest(conferencePapersPath(conferenceId), {}, token);
}

export function getResearchPaper(
  conferenceId: string,
  paperId: string,
  token: string,
): Promise<ResearchPaper> {
  return apiRequest(
    `${conferencePapersPath(conferenceId)}/${encodeURIComponent(paperId)}`,
    {},
    token,
  );
}

export function getResearchPaperFile(
  conferenceId: string,
  paperId: string,
  token: string,
): Promise<Blob> {
  return apiRequest(
    `${conferencePapersPath(conferenceId)}/${encodeURIComponent(paperId)}/file`,
    {},
    token,
    "blob",
  );
}

export function getResearchPaperFileUrl(
  conferenceId: string,
  paperId: string,
): string {
  return `${apiBaseUrl()}${conferencePapersPath(conferenceId)}/${encodeURIComponent(paperId)}/file`;
}

export function uploadResearchPaper(
  conferenceId: string,
  file: File,
  token: string,
  options?: { insertAfterId?: string; bookPosition?: number },
): Promise<ResearchPaper> {
  const form = new FormData();
  form.append("file", file);
  const params = new URLSearchParams();
  if (options?.insertAfterId) params.set("insert_after_id", options.insertAfterId);
  if (options?.bookPosition !== undefined) params.set("book_position", String(options.bookPosition));
  const queryString = params.toString() ? `?${params.toString()}` : "";
  return apiRequest(`${conferencePapersPath(conferenceId)}${queryString}`, { method: "POST", body: form }, token);
}

export function replaceResearchPaper(
  conferenceId: string,
  paperId: string,
  file: File,
  token: string,
): Promise<ResearchPaper> {
  const form = new FormData();
  form.append("file", file);
  return apiRequest(
    `${conferencePapersPath(conferenceId)}/${encodeURIComponent(paperId)}/replace`,
    { method: "POST", body: form },
    token,
  );
}

export function savePaperOrder(
  conferenceId: string,
  bookType: string,
  paperIds: string[],
  token: string,
): Promise<ResearchPaper[]> {
  return apiRequest(
    `/conferences/${encodeURIComponent(conferenceId)}/books/${encodeURIComponent(bookType)}/papers/order`,
    {
      method: "PUT",
      body: JSON.stringify({ paper_ids: paperIds }),
    },
    token,
  );
}

export function savePaperReview(
  conferenceId: string,
  paperId: string,
  review: PaperReview,
  token: string,
): Promise<ResearchPaper> {
  return apiRequest(
    `${conferencePapersPath(conferenceId)}/${encodeURIComponent(paperId)}`,
    { method: "PATCH", body: JSON.stringify(review) },
    token,
  );
}

/** Marks a reviewed paper as final. Saving its details again reopens it for review. */
export function finalizeResearchPaper(conferenceId: string, paperId: string, token: string): Promise<ResearchPaper> {
  return apiRequest(`${conferencePapersPath(conferenceId)}/${encodeURIComponent(paperId)}/finalize`, { method: "POST" }, token);
}

export function retryPaperExtraction(
  conferenceId: string,
  paperId: string,
  token: string,
): Promise<ResearchPaper> {
  return apiRequest(
    `${conferencePapersPath(conferenceId)}/${encodeURIComponent(paperId)}/retry`,
    { method: "POST" },
    token,
  );
}

export function processUploadedPaper(
  conferenceId: string,
  paperId: string,
  token: string,
): Promise<ResearchPaper> {
  return apiRequest(
    `${conferencePapersPath(conferenceId)}/${encodeURIComponent(paperId)}/process`,
    { method: "POST" },
    token,
  );
}

export function deleteResearchPaper(
  conferenceId: string,
  paperId: string,
  token: string,
): Promise<void> {
  return apiRequest(
    `${conferencePapersPath(conferenceId)}/${encodeURIComponent(paperId)}`,
    { method: "DELETE" },
    token,
  );
}

export function fieldErrors(error: unknown): Record<string, string> {
  return error instanceof ApiError ? error.fields ?? {} : {};
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : "Something went wrong. Try again.";
}

export type FrontMatterMetadata = {
  name: string;
  yearEd: string;
  isbn: string;
  publisher: string;
  venue: string;
  date: string;
  editors: string;
};

export type FrontMatterCover = {
  title: string;
  year: string;
  org: string;
};

export type FrontMatterTitle = {
  pre: string;
  title: string;
  year: string;
  by: string;
  org: string;
};

export type FrontMatterText = {
  text: string;
};

export type FrontMatterToc = {
  heading: string;
  ovr: Record<string, string>;
};

export type FrontMatterContent = {
  cover: FrontMatterCover;
  title: FrontMatterTitle;
  org: FrontMatterText;
  tpc: FrontMatterText;
  preface: FrontMatterText;
  toc: FrontMatterToc;
  imported_sections: Record<string, Record<string, unknown>[]>;
  committee_image_enabled: boolean;
};

export type FrontMatterAsset = { id: string; section: string; position: number; kind: string; original_filename: string; content_type: string };

export type FrontMatterResponse = {
  meta: FrontMatterMetadata;
  fm: FrontMatterContent;
  updated_at?: string | null;
  assets: FrontMatterAsset[];
};

export type FrontMatterPayload = {
  meta: FrontMatterMetadata;
  fm: FrontMatterContent;
};

export function getFrontMatter(
  conferenceId: string,
  token: string,
  bookType = "research-paper",
): Promise<FrontMatterResponse> {
  return apiRequest(`/conferences/${encodeURIComponent(conferenceId)}/front-matter?book_type=${encodeURIComponent(bookType)}`, {}, token);
}

export function saveFrontMatter(
  conferenceId: string,
  payload: FrontMatterPayload,
  token: string,
  bookType = "research-paper",
): Promise<FrontMatterResponse> {
  return apiRequest(
    `/conferences/${encodeURIComponent(conferenceId)}/front-matter?book_type=${encodeURIComponent(bookType)}`,
    { method: "PUT", body: JSON.stringify(payload) },
    token,
  );
}

export function importFrontMatterSection(conferenceId: string, section: string, file: File, token: string, bookType = "research-paper") {
  const body = new FormData(); body.append("file", file);
  return apiRequest(`/conferences/${encodeURIComponent(conferenceId)}/front-matter/import/${encodeURIComponent(section)}?book_type=${encodeURIComponent(bookType)}`, { method: "POST", body }, token);
}

export function uploadCommitteeImage(conferenceId: string, file: File, token: string, bookType = "research-paper") {
  const body = new FormData(); body.append("file", file);
  return apiRequest<FrontMatterAsset>(`/conferences/${encodeURIComponent(conferenceId)}/front-matter/committee-image?book_type=${encodeURIComponent(bookType)}`, { method: "POST", body }, token);
}

/** The committee photo (or another front matter image) as a blob, for previews. */
export function getFrontMatterAsset(conferenceId: string, assetId: string, token: string, bookType = "research-paper"): Promise<Blob> {
  return apiRequest<Blob>(
    `/conferences/${encodeURIComponent(conferenceId)}/front-matter/assets/${encodeURIComponent(assetId)}?book_type=${encodeURIComponent(bookType)}`,
    {},
    token,
    "blob",
  );
}

export function removeCommitteeImage(conferenceId: string, token: string, bookType = "research-paper"): Promise<void> {
  return apiRequest(`/conferences/${encodeURIComponent(conferenceId)}/front-matter/committee-image?book_type=${encodeURIComponent(bookType)}`, { method: "DELETE" }, token);
}


export type FormattingTemplateSettings = {
  page_top: number; page_bottom: number; page_side: number;
  paper_font_family: "serif" | "sans"; paper_title_size: number; paper_body_size: number; paper_line_spacing: number;
  header_on: boolean; header_conf: string; header_org: string; header_year: string; header_rule: boolean;
  header_logos: boolean; header_left_logo: boolean; header_center_logo: boolean; header_right_logo: boolean; header_logo_size: number;
  header_left_logo_asset_id: string | null; header_left_logo_asset_name: string; header_left_logo_asset_content_type: string;
  header_center_logo_asset_id: string | null; header_center_logo_asset_name: string; header_center_logo_asset_content_type: string;
  header_right_logo_asset_id: string | null; header_right_logo_asset_name: string; header_right_logo_asset_content_type: string;
  footer_on: boolean; footer_text: string; footer_position: "left" | "center" | "right" | "outer"; footer_rule: boolean;
  toc_leaders: boolean; toc_numbers: boolean; toc_size: number; cover_title_size: number; cover_text_size: number; cover_text_align: "left" | "center"; cover_overlay: number; cover_image_x: number; cover_image_y: number; cover_image_zoom: number; cover_image_id: string | null; cover_image_name: string; cover_image_content_type: string;
};
export type FormattingTemplateResponse = { name: string; settings: FormattingTemplateSettings; updated_at: string | null };
export function getFormattingTemplate(conferenceId: string, token: string, bookType = "research-paper"): Promise<FormattingTemplateResponse> {
  return apiRequest(`/conferences/${encodeURIComponent(conferenceId)}/formatting-template?book_type=${encodeURIComponent(bookType)}`, {}, token);
}
export function saveFormattingTemplate(conferenceId: string, settings: FormattingTemplateSettings, token: string, bookType = "research-paper"): Promise<FormattingTemplateResponse> {
  return apiRequest(`/conferences/${encodeURIComponent(conferenceId)}/formatting-template?book_type=${encodeURIComponent(bookType)}`, { method: "PUT", body: JSON.stringify(settings) }, token);
}export function uploadFormattingCoverImage(conferenceId: string, file: File, token: string, bookType = "research-paper"): Promise<FormattingTemplateResponse> {
  const body = new FormData(); body.append("file", file);
  return apiRequest(`/conferences/${encodeURIComponent(conferenceId)}/formatting-template/cover-image?book_type=${encodeURIComponent(bookType)}`, { method: "POST", body }, token);
}
export function getFormattingCoverImage(conferenceId: string, token: string, bookType = "research-paper"): Promise<Blob> {
  return apiRequest(`/conferences/${encodeURIComponent(conferenceId)}/formatting-template/cover-image?book_type=${encodeURIComponent(bookType)}`, {}, token, "blob");
}
export function removeFormattingCoverImage(conferenceId: string, token: string, bookType = "research-paper"): Promise<void> {
  return apiRequest(`/conferences/${encodeURIComponent(conferenceId)}/formatting-template/cover-image?book_type=${encodeURIComponent(bookType)}`, { method: "DELETE" }, token);
}
export type HeaderLogoPosition = "left" | "center" | "right";
export function uploadFormattingHeaderLogo(conferenceId: string, position: HeaderLogoPosition, file: File, token: string, bookType = "research-paper"): Promise<FormattingTemplateResponse> {
  const body = new FormData(); body.append("file", file);
  return apiRequest(`/conferences/${encodeURIComponent(conferenceId)}/formatting-template/header-logo/${position}?book_type=${encodeURIComponent(bookType)}`, { method: "POST", body }, token);
}
export function getFormattingHeaderLogo(conferenceId: string, position: HeaderLogoPosition, token: string, bookType = "research-paper"): Promise<Blob> {
  return apiRequest(`/conferences/${encodeURIComponent(conferenceId)}/formatting-template/header-logo/${position}?book_type=${encodeURIComponent(bookType)}`, {}, token, "blob");
}
export function removeFormattingHeaderLogo(conferenceId: string, position: HeaderLogoPosition, token: string, bookType = "research-paper"): Promise<void> {
  return apiRequest(`/conferences/${encodeURIComponent(conferenceId)}/formatting-template/header-logo/${position}?book_type=${encodeURIComponent(bookType)}`, { method: "DELETE" }, token);
}
export type BookPreview = { book_id:string; book_type:string; conference:Conference; front_matter:FrontMatterResponse; template:FormattingTemplateSettings; papers:ResearchPaper[] };
export function getBookPreview(conferenceId:string, bookType:string, token:string):Promise<BookPreview>{return apiRequest(`/conferences/${encodeURIComponent(conferenceId)}/books/${encodeURIComponent(bookType)}/preview`,{},token);}

export type RegistrationStatus = "pending" | "approved" | "rejected";
export type RegistrationRequest = {
  id: string;
  university_name: string;
  requested_slug: string;
  contact_name: string;
  contact_email: string;
  status: RegistrationStatus;
  decision_reason: string | null;
  reviewed_by_user_id: string | null;
  reviewed_at: string | null;
  university_id: string | null;
  created_at: string;
};
export type RegistrationSubmission = {
  university_name: string;
  contact_name: string;
  contact_email: string;
  password: string;
};
export function submitUniversityRegistration(payload: RegistrationSubmission): Promise<{ message: string }> {
  return apiRequest("/university-registrations", { method: "POST", body: JSON.stringify(payload) });
}
export function listRegistrationRequests(token: string, status?: RegistrationStatus): Promise<RegistrationRequest[]> {
  const query = status ? `?status=${status}` : "";
  return apiRequest(`/platform-admin/university-registrations${query}`, {}, token);
}
export function approveRegistrationRequest(id: string, token: string, slug?: string): Promise<RegistrationRequest> {
  return apiRequest(
    `/platform-admin/university-registrations/${encodeURIComponent(id)}/approve`,
    { method: "POST", body: JSON.stringify(slug ? { slug } : {}) },
    token,
  );
}
export function rejectRegistrationRequest(id: string, reason: string, token: string): Promise<RegistrationRequest> {
  return apiRequest(
    `/platform-admin/university-registrations/${encodeURIComponent(id)}/reject`,
    { method: "POST", body: JSON.stringify({ reason }) },
    token,
  );
}

export type PosterIssue = { code: string; message: string; row: number | null; field: string | null };
export type PosterImportSummary = {
  rows_total: number; rows_accepted: number; rows_rejected: number; rows_skipped: number;
  errors: number; warnings: number; unreferenced_images: number; can_import: boolean;
};
export type PosterImportReport = {
  summary: PosterImportSummary; errors: PosterIssue[]; warnings: PosterIssue[]; unreferenced_images: string[];
};
export type PosterImportState = {
  batch_id: string;
  images: { name: string; size: number; width: number; height: number }[];
  csv_uploaded: boolean;
  report: PosterImportReport | null;
  accepted_files?: string[];
  rejected_files?: { name: string; reason: string }[];
};
export type Poster = {
  id: string; position: number; title: string; authors: string; filename: string;
  page: number | null; abstract: string; department: string;
};
const posterImportPath = (conferenceId: string) => `/conferences/${encodeURIComponent(conferenceId)}/poster-imports`;
export function createPosterImport(conferenceId: string, token: string): Promise<{ batch_id: string }> {
  return apiRequest(posterImportPath(conferenceId), { method: "POST" }, token);
}
export function getPosterImport(conferenceId: string, batchId: string, token: string): Promise<PosterImportState> {
  return apiRequest(`${posterImportPath(conferenceId)}/${batchId}`, {}, token);
}
export function uploadPosterImages(conferenceId: string, batchId: string, files: File[], token: string): Promise<PosterImportState> {
  const form = new FormData();
  for (const file of files) form.append("files", file, file.name);
  return apiRequest(`${posterImportPath(conferenceId)}/${batchId}/images`, { method: "POST", body: form }, token);
}
export function uploadPosterCsv(conferenceId: string, batchId: string, file: File, token: string): Promise<PosterImportState> {
  const form = new FormData();
  form.append("file", file);
  return apiRequest(`${posterImportPath(conferenceId)}/${batchId}/csv`, { method: "POST", body: form }, token);
}
export function discardPosterImport(conferenceId: string, batchId: string, token: string): Promise<void> {
  return apiRequest(`${posterImportPath(conferenceId)}/${batchId}`, { method: "DELETE" }, token);
}
export function commitPosterImport(conferenceId: string, batchId: string, token: string): Promise<{ summary: PosterImportSummary & { posters_created: number } }> {
  return apiRequest(`${posterImportPath(conferenceId)}/${batchId}/commit`, { method: "POST" }, token);
}
export function listPosters(conferenceId: string, token: string): Promise<Poster[]> {
  return apiRequest(`/conferences/${encodeURIComponent(conferenceId)}/posters`, {}, token);
}
export function getPosterImage(conferenceId: string, posterId: string, token: string): Promise<Blob> {
  return apiRequest(`/conferences/${encodeURIComponent(conferenceId)}/posters/${encodeURIComponent(posterId)}/image`, {}, token, "blob");
}

export function deletePoster(conferenceId: string, posterId: string, token: string): Promise<void> {
  return apiRequest(`/conferences/${encodeURIComponent(conferenceId)}/posters/${encodeURIComponent(posterId)}`, { method: "DELETE" }, token);
}

export function clearAllPosters(conferenceId: string, token: string): Promise<void> {
  return apiRequest(`/conferences/${encodeURIComponent(conferenceId)}/posters`, { method: "DELETE" }, token);
}
export type HistoryEvent = { id: string; at: string | null; label: string; area: string; book_type: string; actor: string | null; posters: number | null };
export type ConferenceHistory = { events: HistoryEvent[]; downloads: { id: string; label: string }[] };
export function getConferenceHistory(conferenceId: string, bookType: string, token: string): Promise<ConferenceHistory> {
  return apiRequest(`/conferences/${encodeURIComponent(conferenceId)}/history?book_type=${encodeURIComponent(bookType)}`, {}, token);
}

// ---------------------------------------------------------------- staff management (owners)

export type StaffRole = "owner" | "editor" | "viewer";

export type StaffMember = {
  user_id: string;
  email: string;
  role: StaffRole;
  active: boolean;
  joined_at: string | null;
  is_you: boolean;
};

export type StaffInvitation = {
  id: string;
  email: string;
  role: StaffRole;
  invited_by: string | null;
  created_at: string | null;
  expires_at: string;
};

export type StaffOverview = { members: StaffMember[]; invitations: StaffInvitation[] };

export type CreatedInvitation = { invitation: StaffInvitation; invite_url: string; email_queued: boolean };

export type InvitationInfo = { university: string; email: string; role: StaffRole; account_exists: boolean; expires_at: string };

export function listStaff(token: string): Promise<StaffOverview> {
  return apiRequest<StaffOverview>("/staff", {}, token);
}

export function inviteStaff(email: string, role: StaffRole, token: string): Promise<CreatedInvitation> {
  return apiRequest<CreatedInvitation>("/staff/invitations", { method: "POST", body: JSON.stringify({ email, role }) }, token);
}

export function revokeStaffInvitation(invitationId: string, token: string): Promise<void> {
  return apiRequest<void>(`/staff/invitations/${encodeURIComponent(invitationId)}`, { method: "DELETE" }, token);
}

export function changeStaffRole(userId: string, role: StaffRole, token: string): Promise<{ user_id: string; role: StaffRole }> {
  return apiRequest(`/staff/members/${encodeURIComponent(userId)}`, { method: "PATCH", body: JSON.stringify({ role }) }, token);
}

export function removeStaffMember(userId: string, token: string): Promise<void> {
  return apiRequest<void>(`/staff/members/${encodeURIComponent(userId)}`, { method: "DELETE" }, token);
}

export function inspectInvitation(invitationToken: string): Promise<InvitationInfo> {
  return apiRequest<InvitationInfo>("/invitations/inspect", { method: "POST", body: JSON.stringify({ token: invitationToken }) });
}

/** Accepts an invitation and starts a university cookie session; returns the session marker. */
export async function acceptInvitation(invitationToken: string, password: string): Promise<string> {
  await apiRequest("/invitations/accept", {
    method: "POST",
    headers: { "X-CBM-Session": "university" },
    body: JSON.stringify({ token: invitationToken, password }),
  });
  return cookieSession("university");
}
