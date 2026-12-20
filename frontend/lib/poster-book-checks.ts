import type { FrontMatterContent, FrontMatterMetadata, Poster } from "./admin-api";

export type Tone = "ok" | "warn" | "info";
export type Check = { tone: Tone; title: string; detail: string };

export function plural(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

export function rangeText(numbers: number[]): string {
  const shown = numbers.slice(0, 8).join(", ");
  return numbers.length > 8 ? `${shown} and ${numbers.length - 8} more` : shown;
}

export function numberingChecks(posters: Poster[]): Check[] {
  const checks: Check[] = [];
  const numbered = posters.filter((poster) => poster.page !== null && poster.page !== undefined);

  // ---- Poster page numbers (from the CSV page column) ----
  const missing = posters.length - numbered.length;
  if (missing > 0) {
    checks.push({
      tone: "info",
      title: `${plural(missing, "poster")} without a poster number`,
      detail: "They are numbered by their position in the book. Add a page column to the CSV to set the poster number shown on the information page.",
    });
  }

  const seen = new Map<number, string[]>();
  numbered.forEach((poster) => seen.set(poster.page as number, [...(seen.get(poster.page as number) ?? []), poster.title]));
  const duplicates = Array.from(seen.entries()).filter(([, titles]) => titles.length > 1);
  if (duplicates.length) {
    checks.push({
      tone: "warn",
      title: `${plural(duplicates.length, "poster number")} used by more than one poster`,
      detail: `Poster ${rangeText(duplicates.map(([number]) => number))} appear${duplicates.length === 1 ? "s" : ""} more than once. Poster numbers should be unique.`,
    });
  }

  let highest = -Infinity;
  const backwards: string[] = [];
  numbered.forEach((poster) => {
    const page = poster.page as number;
    if (page < highest) backwards.push(`${poster.title} (page ${page})`);
    highest = Math.max(highest, page);
  });
  if (backwards.length) {
    checks.push({
      tone: "warn",
      title: `${plural(backwards.length, "poster")} out of poster-number order`,
      detail: `${backwards.slice(0, 3).join("; ")}${backwards.length > 3 ? "; …" : ""}. Their poster number is lower than the poster before them.`,
    });
  }

  const unique = Array.from(seen.keys()).sort((a, b) => a - b);
  if (unique.length > 1) {
    const gaps: number[] = [];
    for (let value = unique[0]; value <= unique[unique.length - 1]; value += 1) if (!seen.has(value)) gaps.push(value);
    if (gaps.length) {
      checks.push({
        tone: "info",
        title: `Poster numbers skip ${plural(gaps.length, "number")}`,
        detail: `No poster is numbered ${rangeText(gaps)}.`,
      });
    }
  }

  const offset = posters.filter((poster, index) => poster.page !== null && poster.page !== undefined && poster.page !== index + 1).length;
  if (posters.length && !missing && !duplicates.length && !backwards.length && !offset) {
    checks.push({ tone: "ok", title: "Poster numbers match the poster sequence", detail: `Posters run 1 to ${posters.length} in order, each with an image page and an information page.` });
  } else if (offset && !duplicates.length && !backwards.length) {
    checks.push({
      tone: "info",
      title: `${plural(offset, "poster")} shown with a poster number different from their position`,
      detail: "This is fine when the numbering continues from another volume. The contents page lists printed page numbers, which always follow the book order.",
    });
  }
  return checks;
}

export function frontMatterChecks(posters: Poster[], fm: FrontMatterContent | null, meta: FrontMatterMetadata | null): Check[] {
  const checks: Check[] = [];
  // ---- Front matter ----
  if (!fm) {
    checks.push({ tone: "warn", title: "Front matter could not be loaded", detail: "The page map below shows posters only. Open Front matter to confirm it is saved." });
    return checks;
  }
  if (!fm.cover.title.trim()) {
    checks.push({ tone: "warn", title: "Cover title is empty", detail: "Add one under Front matter, Cover." });
  }
  if (!fm.title.title.trim()) {
    checks.push({ tone: "warn", title: "Title page title is empty", detail: "Add one under Front matter, Title page." });
  }
  if (!fm.org.text.trim() && !fm.tpc.text.trim()) {
    checks.push({ tone: "info", title: "No committee page", detail: "The committee section is empty, so it is left out of the book." });
  }
  if (!fm.preface.text.trim()) {
    checks.push({ tone: "info", title: "No preface", detail: "The preface is empty, so it is left out of the book." });
  }
  const overrides = Object.keys(fm.toc.ovr);
  const stale = overrides.filter((key) => Number(key) > posters.length || Number(key) < 1);
  if (stale.length) {
    checks.push({
      tone: "warn",
      title: `${plural(stale.length, "contents title override")} for posters that no longer exist`,
      detail: `Overrides for entries ${rangeText(stale.map(Number))} are ignored. Restore them under Front matter, Contents.`,
    });
  }
  if (meta && !meta.isbn.trim()) {
    checks.push({ tone: "info", title: "No ISBN or ISSN", detail: "Add one under Front matter, Book metadata if the volume needs it." });
  }
  return checks;
}


export function buildChecks(posters: Poster[], fm: FrontMatterContent | null, meta: FrontMatterMetadata | null): Check[] {
  return [...numberingChecks(posters), ...frontMatterChecks(posters, fm, meta)];
}
