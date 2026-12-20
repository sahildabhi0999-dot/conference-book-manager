import { UNIVERSITY_SESSION_KEY } from "./admin-api";
import type { Poster, PosterChanges } from "./admin-api";

/** Pure helpers for the Posters screen: list filtering, edit validation, reordering and formatting. */

export type SortKey = "order" | "title" | "page";
export type EditForm = { title: string; authors: string; department: string; abstract: string; page: string };

export const PAGE_SIZE = 50;
export const MAX_POSTER_NUMBER = 100000;
export const CSV_TEMPLATE =
  'title,authors,filename,page,abstract,department\n"Sample poster title","A. Author; B. Author",poster-01.png,1,"One-line abstract of the poster.","Computer Engineering"\n';

export function readToken(): string | null {
  return window.sessionStorage.getItem(UNIVERSITY_SESSION_KEY);
}

export function kb(bytes: number): string {
  return bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

/** The distinct, non-empty departments, A to Z. */
export function departmentsOf(posters: Poster[]): string[] {
  const set = new Set<string>();
  posters.forEach((poster) => poster.department?.trim() && set.add(poster.department.trim()));
  return Array.from(set).sort((a, b) => a.localeCompare(b));
}

/** Search, department filter and sort. `ordered` must already be in book order. */
export function filterPosters(ordered: Poster[], options: { query: string; department: string; sort: SortKey }): Poster[] {
  const needle = options.query.trim().toLowerCase();
  const list = ordered.filter((poster) => {
    if (options.department && (poster.department ?? "").trim() !== options.department) return false;
    if (!needle) return true;
    return `${poster.title} ${poster.authors} ${poster.department ?? ""} ${poster.filename}`.toLowerCase().includes(needle);
  });
  if (options.sort === "title") list.sort((a, b) => a.title.localeCompare(b.title));
  if (options.sort === "page") list.sort((a, b) => (a.page ?? Infinity) - (b.page ?? Infinity) || a.position - b.position);
  return list;
}

/** Turns the edit dialog's text boxes into the smallest change to send, or an error message. */
export function buildPosterChanges(form: EditForm, target: Poster): { error: string } | { changes: PosterChanges } {
  const title = form.title.trim();
  const authors = form.authors.trim();
  const pageText = form.page.trim();
  if (!title) return { error: "The title cannot be empty." };
  if (!authors) return { error: "The authors cannot be empty." };
  if (pageText && !(/^\d+$/.test(pageText) && Number(pageText) >= 1 && Number(pageText) <= MAX_POSTER_NUMBER)) {
    return { error: `The poster number must be a whole number from 1 to ${MAX_POSTER_NUMBER}, or left empty.` };
  }
  const changes: PosterChanges = {};
  if (title !== target.title) changes.title = title;
  if (authors !== target.authors) changes.authors = authors;
  if (form.department.trim() !== (target.department ?? "")) changes.department = form.department.trim();
  if (form.abstract.trim() !== (target.abstract ?? "")) changes.abstract = form.abstract.trim();
  const page = pageText ? Number(pageText) : null;
  if (page !== (target.page ?? null)) changes.page = page;
  return { changes };
}

/** The ids with `id` moved to `toIndex`, or null when there is nothing to do. */
export function moveId(ids: string[], id: string, toIndex: number): string[] | null {
  const from = ids.indexOf(id);
  if (from < 0 || toIndex < 0 || toIndex >= ids.length || from === toIndex) return null;
  const next = [...ids];
  next.splice(toIndex, 0, next.splice(from, 1)[0]);
  return next;
}
