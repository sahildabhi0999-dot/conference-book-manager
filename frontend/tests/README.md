# Frontend tests

Run with `npm test` (once: `npm install` to fetch vitest).

These suites cover the pure logic that was moved out of the large screens into `lib/`:

| File | Covers |
| --- | --- |
| `site-nav.test.ts` | path parsing, active tab, breadcrumb labels |
| `poster-book-pages.test.ts` | the page order shared by Preview, Structure and the PDF |
| `poster-book-checks.test.ts` | numbering and front matter checks (Structure, Preflight) |
| `poster-helpers.test.ts` | poster search/sort, edit validation, reordering |
| `front-matter-helpers.test.ts` | ISBN, committee and preface parsing, Word import review |
| `formatting-defaults.test.ts` | template defaults and unit helpers |
| `book-preview-pages.test.ts` | research book page helpers |

Screens themselves (React components) are not unit tested yet. `// @vitest-environment jsdom` plus
`@testing-library/react` (already in devDependencies) is the intended way to add that.
