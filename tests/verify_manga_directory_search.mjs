import assert from "node:assert/strict";
import fs from "node:fs";
import { runMangaReaderFixture } from "./verify_manga_reader_requests.mjs";

// Actual standalone manga host, local synthetic thousand-chapter metadata,
// native keyboard and simulated composition. No real library/API/media.
const pattern = process.argv.find(value => value.startsWith("--case="))?.slice(7) || "";
const negativeOnly = process.argv.includes("--negative-only");
assert(!(negativeOnly && pattern), "--case and --negative-only cannot be combined");
if (!negativeOnly) {
  const current = await runMangaReaderFixture({ casePattern: pattern || "directory search:" });
  if (!pattern) assert.equal(current.checks, 8);
}
if (!pattern) {
  const pagePath = "/modules/photos/manga-page.js";
  const pickerPath = "/modules/photos/manga-chapter-picker.js";
  const sources = new Map([pagePath, pickerPath].map(path => [path,
    fs.readFileSync(new URL(`../public${path}`, import.meta.url), "utf8").replaceAll("\r\n", "\n")]));
  for (const negative of [
    {
      name: "retained directory during progress polling",
      marker: "if (view.catalogChapters === chapters && view.catalogCurrentChapter === currentChapter) return;",
      replacement: "// Negative control: run the directory update on every poll.",
      casePattern: "directory search: update progress leaves",
      failure: /update progress polls must leave the mounted chapter directory untouched/
    },
    {
      name: "normalized title and chapter identity",
      path: pickerPath,
      marker: 'return String(value || "").normalize("NFKC").toLocaleLowerCase().trim();',
      replacement: 'return String(value || "").toLocaleLowerCase().trim();',
      casePattern: "directory search: a thousand",
      failure: /directory search must match normalized titles and the real chapter index/
    },
    {
      name: "reused match order",
      marker: "const { matches } = view;",
      replacement: "const matches = [...list.children].filter(row => !row.hidden).map(row => view.rows.get(String(Number(row.dataset.chapterIndex))));",
      casePattern: "directory search: a large catalog",
      failure: /match navigation must reuse queried rows without walking the chapter DOM/
    },
    {
      name: "refinement candidate reuse",
      marker: "const candidates = query.includes(view.query) ? view.matches : view.catalogRows;",
      replacement: "const candidates = view.catalogRows;",
      casePattern: "directory search: a large catalog",
      failure: /query refinement must examine only prior matches/
    },
    {
      name: "composition confirmation submit ownership",
      marker: "if (view.candidateSubmit) { view.candidateSubmit = false; return; }",
      replacement: "// Negative control: process the submit belonging to IME confirmation.",
      casePattern: "directory search: composition confirmation",
      failure: /compositionend followed by browser submit must not move focus or open a chapter/
    },
    {
      name: "live directory input ancestry",
      marker: "function refreshDetailKeepingCatalog() {",
      replacement: "function refreshDetailKeepingCatalog() {\n    return false;",
      casePattern: "directory search: background metadata",
      failure: /background directory metadata must retain the complete live input ancestry, raw text, selection and focus/
    },
    {
      name: "retired directory row ownership",
      marker: "if (!currentDetailView(view) || view.rows.get(key) !== record || row.hidden) return;",
      replacement: "// Negative control: allow an old directory row to act in a newer comic.",
      casePattern: "directory search: retired controls",
      failure: /retired directory search and row controls must preserve the new route, reader, progress and focus/
    }
  ]) {
    const path = negative.path || pagePath, source = sources.get(path);
    assert.equal(source.split(negative.marker).length, 2, `negative must alter only ${negative.name}`);
    await assert.rejects(() => runMangaReaderFixture({ casePattern: negative.casePattern,
      sourceOverrides: { [path]: source.replace(negative.marker, negative.replacement) }
    }), { name: "AssertionError", message: negative.failure });
    console.log(`PASS negative control detects missing ${negative.name}`);
  }
  console.log(`Manga directory search passed (${negativeOnly ? 0 : 8} private Chromium scenarios + 7 independent behavior negative controls; synthetic metadata and composition)`);
}
