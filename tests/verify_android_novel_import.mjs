import assert from "node:assert/strict";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { createReaderHarness } from "./fixtures/android-novel-reader-harness.mjs";
import { reconcileLocalNovelEntry } from "../android-client/www/js/novel-chapter-identity.js";

// Run the actual complete novel module. Only the existing deterministic harness
// supplies DOM/native/network/storage boundaries; all split/identity/export and
// import-progress logic is production code (the UI now delegates reconciliation
// to the actual pure storage module). No real library or media is touched.
const sourcePath = fileURLToPath(new URL("../android-client/www/modules/novels/novel-views.js", import.meta.url));
const source = fs.readFileSync(sourcePath, "utf8");
const historical = JSON.parse(fs.readFileSync(new URL("./fixtures/android-novel-import-before-fix.json", import.meta.url), "utf8"));
const exposedSource = source.replace(/\n    renderNovelList,\r?\n/, `\n    renderNovelList,\n    __importTest: { createLocalBookEntry, saveLocalTextFile, composeLocalNovelText },\n`);

function makeHarness() {
  const h = createReaderHarness(exposedSource, { reconcileEntries: true });
  h.books.clear();
  h.imports = h.api.__importTest;
  return h;
}

const OLD_URI = "content://synthetic.provider/document/book-a";
const SECOND_URI = "content://synthetic.provider/document/book-b";
const PREAMBLE = "作者前言专属标记甲：这段文字不能消失。\n\n第二段前言专属标记乙，包含完整引言。";
const BODY_ONE = "第一章正文唯一标记丙。这是正文的第一段。";
const BODY_TWO = "第二章正文唯一标记丁。这是正文的第二段。";
const CHAPTER_TEXT = `第一章 起点\n${BODY_ONE}\n\n第二章 后续\n${BODY_TWO}`;
const WITH_PREAMBLE = `${PREAMBLE}\n\n${CHAPTER_TEXT}`;
const progress = (chapterIndex, scrollRatio = 0.42) => ({ chapterIndex, scrollRatio, updatedAt: "2026-01-02T03:04:05.000Z" });
const file = (patch = {}) => ({ fileName: "fixture-book.txt", text: CHAPTER_TEXT, sizeBytes: 300, lastModified: 1000, ...patch });
const body = (entry) => entry.chapters.map((chapter) => chapter.content).join("\n\n");
const plain = (value) => JSON.parse(JSON.stringify(value));
const noWhitespace = (value) => String(value).replace(/\s+/g, "");

function validChapterIndexes(entry) {
  assert.deepEqual(entry.chapters.map((chapter) => chapter.index), entry.chapters.map((_, index) => index + 1), "chapter indexes are contiguous and one-based");
  for (const chapter of entry.chapters) {
    assert.equal(chapter.bookId, entry.book.id);
    assert(!Object.hasOwn(chapter, "id"), "the parser must not mint ordinal-derived identities before storage reconciliation");
  }
  assert.equal(entry.book.chapterCount, entry.chapters.length);
  assert.equal(entry.book.charCount, entry.chapters.reduce((total, chapter) => total + chapter.content.length, 0));
}

function seed(h, entry, savedProgress = progress(1)) {
  let row = structuredClone(entry.chapters ? entry : h.books.get(entry.book.id));
  if (!row.book.catalogRevision) row = reconcileLocalNovelEntry(null, row);
  // This fixture knows the immutable synthetic snapshot being seeded; real
  // legacy migration is exercised separately, never inferred from title/index.
  const chapter = row.chapters.find((chapter) => Number(chapter.index) === Number(savedProgress?.chapterIndex));
  row.book.progress = savedProgress ? { ...savedProgress,
    chapterId: chapter?.id, catalogRevision: row.book.catalogRevision } : savedProgress;
  row.createdAt = "2025-01-01T00:00:00.000Z";
  h.books.set(row.book.id, row);
  return row;
}

function makeLegacyEntry(input) {
  return createReaderHarness(exposedSource, { historical }).api.__importTest.createLocalBookEntry(input);
}

const tests = [];
const test = (name, run) => tests.push({ name, run });

test("non-empty text before the first chapter becomes a retained preamble", (h) => {
  const entry = h.imports.createLocalBookEntry(file({ text: WITH_PREAMBLE }));
  assert(body(entry).includes(PREAMBLE), "the text before the first matched chapter was discarded");
  assert.equal(entry.chapters.length, 3);
  assert.equal(entry.chapters[0].title, "序言");
  assert.equal(entry.chapters[0].preamble, true);
  assert.equal(entry.chapters[0].content, PREAMBLE);
  assert.equal(entry.chapters[1].content, BODY_ONE);
  assert.equal(entry.chapters[2].content, BODY_TWO);
  validChapterIndexes(entry);
});

test("chaptered TXT without a preamble keeps the original two chapters", (h) => {
  const entry = h.imports.createLocalBookEntry(file());
  assert.equal(entry.chapters.length, 2);
  assert(!entry.chapters.some((chapter) => chapter.preamble));
  assert.deepEqual(plain(entry.chapters.map((chapter) => chapter.title)), ["第一章 起点", "第二章 后续"]);
  assert.equal(entry.chapters[0].content, BODY_ONE);
  assert.equal(entry.chapters[1].content, BODY_TWO);
  validChapterIndexes(entry);
});

test("whitespace-only prefix does not create an empty preamble", (h) => {
  const entry = h.imports.createLocalBookEntry(file({ text: `\uFEFF \r\n\t\r\n${CHAPTER_TEXT}` }));
  assert.equal(entry.chapters.length, 2);
  assert(!entry.chapters.some((chapter) => chapter.preamble));
  validChapterIndexes(entry);
});

test("CRLF chaptered TXT preserves and normalizes the preamble", (h) => {
  const entry = h.imports.createLocalBookEntry(file({ text: WITH_PREAMBLE.replace(/\n/g, "\r\n") }));
  assert.equal(entry.chapters[0].content, PREAMBLE, "CRLF preamble was dropped or corrupted");
  assert(!body(entry).includes("\r"));
  validChapterIndexes(entry);
});

test("a single recognized chapter preserves its heading and preceding text", (h) => {
  const text = `${PREAMBLE}\n\n第一章 单章\n${BODY_ONE}`;
  const entry = h.imports.createLocalBookEntry(file({ text }));
  assert.equal(noWhitespace(body(entry)), noWhitespace(text));
  validChapterIndexes(entry);
});

test("unheaded TXT retains all paragraphs", (h) => {
  const text = `${PREAMBLE}\n\n${BODY_ONE}\n\n${BODY_TWO}`;
  const entry = h.imports.createLocalBookEntry(file({ text }));
  assert.equal(noWhitespace(body(entry)), noWhitespace(text));
  validChapterIndexes(entry);
});

test("large unheaded TXT is chunked without dropping or repeating paragraphs", (h) => {
  const paragraphs = Array.from({ length: 40 }, (_, index) => `段落-${String(index).padStart(3, "0")}-` + "分块正文测试。".repeat(300));
  const text = paragraphs.join("\n\n");
  const entry = h.imports.createLocalBookEntry(file({ text, sizeBytes: undefined }));
  assert(entry.chapters.length > 1, "large paragraph-based text should still use the chunking path");
  assert.equal(noWhitespace(body(entry)), noWhitespace(text));
  validChapterIndexes(entry);
});

test("a single very long paragraph is retained in full", (h) => {
  const text = "超长单段内容。".repeat(12000);
  const entry = h.imports.createLocalBookEntry(file({ text }));
  assert.equal(body(entry), text);
  validChapterIndexes(entry);
});

test("preamble export and re-import preserve original content without generated title growth", (h) => {
  let entry = h.imports.createLocalBookEntry(file({ text: WITH_PREAMBLE }));
  let exported = h.imports.composeLocalNovelText(entry);
  assert(exported.includes(PREAMBLE), "export cannot recover discarded preamble content");
  assert(!exported.includes("序言"), "generated preamble label must not be inserted into TXT content");
  const initial = exported;
  for (let cycle = 0; cycle < 4; cycle += 1) {
    entry = h.imports.createLocalBookEntry(file({ text: exported }));
    exported = h.imports.composeLocalNovelText(entry);
    assert.equal(exported, initial, `import/export cycle ${cycle + 1} changed or duplicated text`);
    for (const marker of ["作者前言专属标记甲", "第二段前言专属标记乙", "第一章正文唯一标记丙", "第二章正文唯一标记丁"]) {
      assert.equal(exported.split(marker).length - 1, 1, `cycle repeated/dropped ${marker}`);
    }
  }
});

test("an author-written preamble heading is preserved once", (h) => {
  let entry = h.imports.createLocalBookEntry(file({ text: `序言\n${PREAMBLE}\n\n${CHAPTER_TEXT}` }));
  const first = h.imports.composeLocalNovelText(entry);
  assert.equal(first.split("序言").length - 1, 1, "author-written preamble heading was duplicated or removed");
  entry = h.imports.createLocalBookEntry(file({ text: first }));
  assert.equal(h.imports.composeLocalNovelText(entry), first);
});

test("remote-cache export retains the remote book title header", (h) => {
  const entry = h.imports.createLocalBookEntry(file());
  entry.book.sourceType = "remote-cache";
  entry.book.title = "远端缓存书名";
  assert(h.imports.composeLocalNovelText(entry).startsWith("远端缓存书名\n\n"));
});

test("canonical sourceUri identity does not depend on import timestamps", (h) => {
  const first = h.imports.createLocalBookEntry(file({ sourceUri: OLD_URI, sourceType: "system-picker", lastModified: 1000 }));
  const later = h.imports.createLocalBookEntry(file({ sourceUri: OLD_URI, sourceType: "system-picker", lastModified: 999999 }));
  assert.equal(first.book.id, later.book.id, "the same URI received a timestamp-derived new book ID");
  assert.equal(first.book.sourceUri, OLD_URI);
  assert.equal(first.book.sourceKey, `uri:${OLD_URI}`);
});

test("different source URIs do not merge identical names and content", (h) => {
  const first = h.imports.createLocalBookEntry(file({ sourceUri: OLD_URI }));
  const second = h.imports.createLocalBookEntry(file({ sourceUri: SECOND_URI }));
  assert.notEqual(first.book.id, second.book.id, "distinct selected documents were merged by file metadata");
});

test("legacy uri alias and canonical sourceUri produce the same stable identity", (h) => {
  const alias = h.imports.createLocalBookEntry(file({ uri: OLD_URI, lastModified: 1 }));
  const canonical = h.imports.createLocalBookEntry(file({ sourceUri: OLD_URI, lastModified: 2 }));
  assert.equal(alias.book.id, canonical.book.id, "existing external-intent URI IDs became incompatible");
  assert.equal(canonical.book.sourceUri, OLD_URI);
});

test("canonical sourceUri wins over a conflicting legacy uri alias", (h) => {
  const entry = h.imports.createLocalBookEntry(file({ sourceUri: `  ${OLD_URI}  `, uri: SECOND_URI }));
  assert.equal(entry.book.sourceUri, OLD_URI, "canonical URI was ignored in favour of the legacy alias");
});

test("blank canonical sourceUri falls back to a trimmed legacy uri alias", (h) => {
  const entry = h.imports.createLocalBookEntry(file({ sourceUri: "  ", uri: `  ${OLD_URI}  ` }));
  assert.equal(entry.book.sourceUri, OLD_URI);
});

test("renaming or editing the same source document does not change its ID", (h) => {
  const original = h.imports.createLocalBookEntry(file({ sourceUri: OLD_URI }));
  const changed = h.imports.createLocalBookEntry(file({ sourceUri: OLD_URI, fileName: "renamed.txt", sizeBytes: 9876, text: CHAPTER_TEXT + "\n附记", lastModified: 2000 }));
  assert.equal(changed.book.id, original.book.id, "the URI-backed identity depended on mutable document metadata");
});

test("repeated native import reuses its stored ID and exact valid progress", async (h) => {
  const first = await h.imports.saveLocalTextFile(file({ sourceUri: OLD_URI, sourceType: "system-picker" }));
  const old = seed(h, first, progress(2));
  const next = await h.imports.saveLocalTextFile(file({ sourceUri: OLD_URI, sourceType: "document-tree", lastModified: 999999 }));
  assert.equal(next.book.id, first.book.id, "duplicate native import added a second book");
  assert.equal(h.books.size, 1);
  assert.equal(next.book.progress.chapterId, old.book.progress.chapterId);
  assert.equal(next.book.progress.chapterIndex, old.book.progress.chapterIndex);
  assert.equal(next.book.progress.scrollRatio, old.book.progress.scrollRatio);
  assert.equal(next.book.progress.catalogRevision, next.book.catalogRevision);
  assert.notEqual(next.book.catalogRevision, old.book.catalogRevision);
  assert.equal(next.createdAt, old.createdAt);
  assert.equal(next.book.sourceType, "document-tree", "progress preservation must not overwrite freshly imported metadata");
});

test("native import remains compatible with an already-stored legacy uri ID", async (h) => {
  const legacy = makeLegacyEntry(file({ uri: OLD_URI }));
  seed(h, legacy, progress(2, 0.61));
  const imported = await h.imports.saveLocalTextFile(file({ sourceUri: OLD_URI, lastModified: 99999 }));
  assert.equal(imported.book.id, legacy.book.id, "old uri-backed book was duplicated under canonical sourceUri");
  assert.equal(h.books.size, 1);
  assert.equal(imported.book.progress.chapterIndex, 2);
  assert.equal(imported.book.progress.scrollRatio, 0.61);
});

test("adding the retained preamble remaps old first-chapter progress to the actual chapter", async (h) => {
  const legacy = makeLegacyEntry(file({ uri: OLD_URI, text: WITH_PREAMBLE }));
  assert.equal(legacy.chapters[0].title, "第一章 起点", "fixture must reproduce old discarded preamble indexing");
  seed(h, legacy, progress(1));
  const imported = await h.imports.saveLocalTextFile(file({ uri: OLD_URI, text: WITH_PREAMBLE }));
  const current = h.books.get(imported.book.id).chapters.find((chapter) => chapter.title === "第一章 起点");
  assert.equal(h.books.get(imported.book.id).chapters[0].preamble, true, "preamble was not retained before progress remapping");
  assert.equal(current.index, 2);
  assert.equal(imported.book.progress.chapterIndex, current.index, "old first-chapter progress was moved onto the new preamble");
  assert.equal(imported.book.progress.scrollRatio, 0.42);
});

test("adding the retained preamble remaps old later-chapter progress", async (h) => {
  const legacy = makeLegacyEntry(file({ uri: OLD_URI, text: WITH_PREAMBLE }));
  seed(h, legacy, progress(2, 0.81));
  const imported = await h.imports.saveLocalTextFile(file({ uri: OLD_URI, text: WITH_PREAMBLE }));
  assert.equal(imported.book.progress.chapterIndex, 3, "old chapter-two progress did not follow chapter two after preamble insertion");
  assert.equal(h.books.get(imported.book.id).chapters[2].title, "第二章 后续");
  assert.equal(imported.book.progress.scrollRatio, 0.81);
});

test("duplicate chapter titles are disambiguated by unchanged content", async (h) => {
  const text = `第一章 重名\n内容甲唯一标记\n\n第一章 重名\n内容乙唯一标记`;
  const legacy = makeLegacyEntry(file({ uri: OLD_URI, text }));
  seed(h, legacy, progress(2, 0.55));
  const imported = await h.imports.saveLocalTextFile(file({ uri: OLD_URI, text: `${PREAMBLE}\n\n${text}` }));
  const target = h.books.get(imported.book.id).chapters.find((chapter) => chapter.content === "内容乙唯一标记");
  assert.equal(target.index, 3);
  assert.equal(imported.book.progress.chapterIndex, target.index, "duplicate title matching picked the wrong chapter body");
  assert.equal(imported.book.progress.scrollRatio, 0.55);
});

test("a unique chapter title offers an explicit changed-body candidate without active progress", async (h) => {
  const legacy = makeLegacyEntry(file({ uri: OLD_URI }));
  seed(h, legacy, progress(2, 0.36));
  const updated = `${PREAMBLE}\n\n${CHAPTER_TEXT.replace(BODY_TWO, BODY_TWO + " 新增修订内容。")}`;
  const imported = await h.imports.saveLocalTextFile(file({ uri: OLD_URI, text: updated }));
  assert.equal(imported.book.progress, null, "title-only matching must not create automatically resumable progress");
  assert.equal(imported.book.progressRecovery?.status, "needs_review");
  assert.equal(imported.book.progressRecovery.candidate.chapterIndex, 3);
  assert.equal(imported.book.progressRecovery.candidate.scrollRatio, 0);
  assert.equal(imported.book.progressRecovery.previous.scrollRatio, 0.36);
  assert(h.books.get(imported.book.id).chapters[2].content.includes("新增修订内容"));
});

test("ambiguous repeated titles and bodies clear progress instead of guessing", async (h) => {
  const text = "第一章 重复\n完全相同的正文\n\n第一章 重复\n完全相同的正文";
  const legacy = makeLegacyEntry(file({ uri: OLD_URI, text }));
  seed(h, legacy, progress(2, 0.69));
  const imported = await h.imports.saveLocalTextFile(file({ uri: OLD_URI, text: `${PREAMBLE}\n\n${text}` }));
  assert(!imported.book.progress, "ambiguous old progress was guessed onto a potentially different chapter");
});

test("unchanged duplicate chapter structure is still ambiguous and keeps an unresolved anchor", async (h) => {
  const text = "第一章 重复\n完全相同的正文\n\n第一章 重复\n完全相同的正文";
  const existing = h.imports.createLocalBookEntry(file({ uri: OLD_URI, text }));
  seed(h, existing, progress(2, 0.69));
  const imported = await h.imports.saveLocalTextFile(file({ uri: OLD_URI, text }));
  assert.equal(imported.book.progress, null, "unchanged order is not proof of duplicate chapter identity");
  assert.equal(imported.book.progressRecovery?.status, "unresolved");
  assert.equal(imported.book.progressRecovery.previous.chapterIndex, 2);
  assert.equal(imported.book.progressRecovery.previous.scrollRatio, 0.69);
});

test("a removed old progress chapter does not transfer to an unrelated new chapter", async (h) => {
  const legacy = makeLegacyEntry(file({ uri: OLD_URI }));
  seed(h, legacy, progress(2));
  const replacement = `第一章 起点\n${BODY_ONE}\n\n第三章 新篇\n全新的无关正文`;
  const imported = await h.imports.saveLocalTextFile(file({ uri: OLD_URI, text: replacement }));
  assert(!imported.book.progress, "same numeric index transferred removed-chapter progress onto unrelated text");
});

test("old entries without URI metadata are never fuzzy-merged or overwritten", async (h) => {
  // Build the actual legacy bug's records: sourceUri was passed by callers but
  // ignored by createLocalBookEntry, leaving a file/timestamp identity.
  const exact = makeLegacyEntry(file({ sourceUri: OLD_URI, sourceType: "system-picker" }));
  const similar = makeLegacyEntry(file({ fileName: "fixture-book copy.txt", text: CHAPTER_TEXT + "\n不同版本", sourceUri: SECOND_URI }));
  const oldExact = seed(h, exact, progress(2, 0.31));
  const oldSimilar = seed(h, similar, progress(1, 0.72));
  const imported = await h.imports.saveLocalTextFile(file({ sourceUri: OLD_URI, lastModified: 123456 }));
  assert.notEqual(imported.book.id, exact.book.id);
  assert.notEqual(imported.book.id, similar.book.id);
  assert.equal(h.books.size, 3, "unsafe legacy match removed or overwrote an unrelated old record");
  assert.deepEqual(plain(h.books.get(exact.book.id)), plain(oldExact));
  assert.deepEqual(plain(h.books.get(similar.book.id)), plain(oldSimilar));
  assert(!imported.book.progress, "new URI-backed book inherited an unverified legacy record's progress");
});

test("different native documents retain independent progress during repeated import", async (h) => {
  const a = await h.imports.saveLocalTextFile(file({ sourceUri: OLD_URI }));
  const b = await h.imports.saveLocalTextFile(file({ sourceUri: SECOND_URI }));
  seed(h, a, progress(1, 0.2));
  seed(h, b, progress(2, 0.9));
  const nextA = await h.imports.saveLocalTextFile(file({ sourceUri: OLD_URI, lastModified: 7777 }));
  const nextB = await h.imports.saveLocalTextFile(file({ sourceUri: SECOND_URI, lastModified: 8888 }));
  assert.equal(h.books.size, 2, "timestamp changes duplicated native books");
  assert.equal(nextA.book.progress.chapterIndex, 1);
  assert.equal(nextA.book.progress.scrollRatio, 0.2);
  assert.equal(nextB.book.progress.chapterIndex, 2);
  assert.equal(nextB.book.progress.scrollRatio, 0.9);
});

test("import returns a new summary generation while full text stays in persistent storage", async (h) => {
  const saved = await h.imports.saveLocalTextFile(file({ sourceUri: OLD_URI, text: WITH_PREAMBLE }));
  assert(!Object.hasOwn(saved, "chapters"), "import returned an aggregate full-book entry");
  assert(saved.generation && saved.book.localGeneration === saved.generation);
  assert(body(h.books.get(saved.book.id)).includes(PREAMBLE));
  const storedChapters = h.books.get(saved.book.id).chapters;
  assert(storedChapters.every((chapter) => typeof chapter.id === "string" && chapter.id.length > 0));
  assert.equal(new Set(storedChapters.map((chapter) => chapter.id)).size, storedChapters.length);
  const updated = await h.imports.saveLocalTextFile(file({ sourceUri: OLD_URI, text: WITH_PREAMBLE + "\n修订" }));
  assert.notEqual(updated.generation, saved.generation);
});

test("same-order unique-title body revision requires review and preserves the old anchor", async (h) => {
  seed(h, h.imports.createLocalBookEntry(file({ uri: OLD_URI })), progress(2, 0.71));
  const saved = await h.imports.saveLocalTextFile(file({ uri: OLD_URI, text: CHAPTER_TEXT.replace(BODY_TWO, BODY_TWO + " 新正文") }));
  assert.equal(saved.book.progress, null, "title-only location silently remained automatically resumable");
  assert.equal(saved.book.progressRecovery?.status, "needs_review");
  assert.equal(saved.book.progressRecovery.candidate.chapterIndex, 2);
  assert.equal(saved.book.progressRecovery.candidate.scrollRatio, 0);
  assert.equal(saved.book.progressRecovery.previous.scrollRatio, 0.71);
});

let passed = 0;
const failures = [];
for (const item of tests) {
  try { await item.run(makeHarness()); passed += 1; console.log(`PASS ${item.name}`); }
  catch (error) { failures.push({ name: item.name, error }); console.error(`FAIL ${item.name}\n${error.stack}`); }
}
console.log(`Novel import verification: ${passed} current-source scenarios passed, ${failures.length} failures.`);
if (failures.length) process.exitCode = 1;
