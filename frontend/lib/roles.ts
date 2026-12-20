export type UniversityRole = "owner" | "editor" | "viewer";

const UNIVERSITY_ROLES: readonly UniversityRole[] = ["owner", "editor", "viewer"];

export function isUniversityRole(value: string | null | undefined): value is UniversityRole {
  return UNIVERSITY_ROLES.includes(value as UniversityRole);
}

/**
 * Mirrors the server's permission matrix (backend/app/permissions.py) so people only see
 * controls they may use. The server remains the authority; this is a usability layer only.
 *
 * - Viewer: read and download.
 * - Editor: also upload, review, edit, reorder and generate.
 * - Owner: also delete papers, posters and saved PDFs, and manage staff.
 */
export function canEditBooks(role: string | null | undefined): boolean {
  return role === "owner" || role === "editor";
}

export function canDeleteContent(role: string | null | undefined): boolean {
  return role === "owner";
}

export function canManageStaff(role: string | null | undefined): boolean {
  return role === "owner";
}

export function roleLabel(role: string | null | undefined): string {
  if (role === "owner") return "Owner";
  if (role === "editor") return "Editor";
  if (role === "viewer") return "Viewer";
  return "Unknown";
}
