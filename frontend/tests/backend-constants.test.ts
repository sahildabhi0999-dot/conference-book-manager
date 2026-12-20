import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { CONTENTS_PER_PAGE, MAX_PREFACE_PAGES, PREFACE_CHARS } from "../lib/poster-book-pages";

// The on-screen preview and the server-side PDF must paginate the same way. These limits are
// duplicated in backend/app/poster_book_pdf.py; this test fails if the two ever drift apart.
const backendSource = readFileSync(resolve(__dirname, "../../backend/app/poster_book_pdf.py"), "utf8");

function backendConstant(name: string): number {
  const match = backendSource.match(new RegExp(`^${name}\\s*=\\s*(\\d+)`, "m"));
  if (!match) throw new Error(`${name} not found in poster_book_pdf.py`);
  return Number(match[1]);
}

describe("preview and PDF pagination constants", () => {
  it("match the backend renderer", () => {
    expect(PREFACE_CHARS).toBe(backendConstant("PREFACE_CHARS"));
    expect(CONTENTS_PER_PAGE).toBe(backendConstant("CONTENTS_PER_PAGE"));
    expect(MAX_PREFACE_PAGES).toBe(backendConstant("MAX_PREFACE_PAGES"));
  });
});
