import assert from "node:assert/strict";
import { mkdtemp, readdir, rm, rmdir } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { createClmCaptureService } from "../src/modules/fanhao/server/catalog/clm-capture-service.js";
import { fetchClmSearch } from "../tools/clm-catalog-source.mjs";
import { openClmCatalogStore } from "../tools/clm-catalog-store.mjs";

const directory = await mkdtemp(path.join(os.tmpdir(), "fanhao-clm-capture-"));
const databaseFile = path.join(directory, "seeds.sqlite");
const source = "https://clm50.top/search?word=dGVzdA&sort=time&p=34";
const visitedPages = [];
const visitedDetails = [];
let mode = "full";
const browserStarted = Promise.withResolvers();
const continueSearch = Promise.withResolvers();
const startedAbort = Promise.withResolvers();

const capture = createClmCaptureService({
  databaseFile,
  warn: () => {},
  async fetchSearch(url, options) {
    if (mode === "abort") {
      startedAbort.resolve();
      await delay(10_000, undefined, { signal: options.signal });
      assert.fail("shutdown should interrupt the pending request");
    }
    assert.equal(new URL(url).searchParams.get("p"), "1");
    return fetchClmSearch(url, { ...options, async loadPage(location, kind) {
      if (kind === "detail") {
        visitedDetails.push(location.pathname);
        const id = location.pathname.endsWith("fixture-two") ? "b" : "a";
        return { magnet: `magnet:?xt=urn:btih:${id.repeat(40)}` };
      }
      const page = Number(location.searchParams.get("p"));
      visitedPages.push(page);
      if (mode === "partial" && page === 2) throw new Error("private diagnostic");
      browserStarted.resolve();
      await continueSearch.promise;
      const row = page === 1 ? ["fixture-one", "ABC-001 4K"] : ["fixture-two", "ABC-002 1080p"];
      return {
        reportedTotal: 3, pageCount: 2,
        rows: [{ href: `/information/${row[0]}`, title: row[1], info: "文件大小： 3 GB" },
          ...(page === 1 ? [{ href: "/information/unknown-movie", title: "The End We Start From (2023) [4K]" }] : [])]
      };
    } });
  }
});

async function completion() {
  for (let attempt = 0; attempt < 100; attempt++) {
    const job = capture.status();
    if (job.state !== "running") return job;
    await delay(5);
  }
  assert.fail("capture did not finish");
}

try {
  assert.equal(capture.status(), null);
  assert.throws(() => capture.start({ query: "https://127.0.0.1/private" }), { statusCode: 400 });
  assert.throws(() => capture.start({ query: "test", showBrowser: "yes" }), { statusCode: 400 });
  const started = capture.start({ query: source, showBrowser: true });
  assert.equal(started.state, "running");
  await browserStarted.promise;
  assert.throws(() => capture.start({ query: "another" }), { statusCode: 409 });
  continueSearch.resolve();
  const finished = await completion();
  assert.equal(finished.id, started.id);
  assert.equal(finished.state, "succeeded");
  assert.deepEqual(visitedPages, [1, 2]);
  assert.deepEqual(visitedDetails, ["/information/fixture-one", "/information/fixture-two"], "unreliable codes are skipped before their magnet pages are read");
  assert.match(finished.message, /已读完 2 页.*2 条种子/);
  assert.match(finished.message, /已跳过 1 条无法识别可靠番号的结果/);

  mode = "partial";
  capture.start({ query: source });
  const partial = await completion();
  assert.equal(partial.state, "partial");
  assert.match(partial.message, /1\/2 页.*1 条种子/);
  const store = openClmCatalogStore(databaseFile);
  try {
    const saved = store.readAll();
    assert.equal(saved.totalStored, 2);
    assert.equal(saved.complete, false);
    assert.equal(saved.latestResourceCount, 1);
    assert.equal(saved.candidates.length, 1);
    assert(saved.completeFetchedAt);
    assert.doesNotMatch(saved.warnings.join(" "), /private diagnostic/);
  } finally {
    store.close();
  }

  mode = "full";
  const typedKeyword = "RUNBKK  4K";
  capture.start({ query: typedKeyword });
  assert.equal((await completion()).state, "succeeded");
  const reopened = openClmCatalogStore(databaseFile, { readOnly: true });
  try {
    const [typed, pasted, ...duplicates] = reopened.readHistory();
    assert.equal(typed.query, typedKeyword);
    assert.equal(typed.input, typedKeyword);
    assert.equal(typed.complete, true);
    assert.equal(pasted.query, "test");
    assert.equal(new URL(pasted.input).searchParams.get("sort"), "time");
    assert.equal(new URL(pasted.input).searchParams.get("p"), "1");
    assert.equal(pasted.pagesFetched, 1);
    assert.equal(pasted.reportedPages, 2);
    assert.equal(pasted.reportedTotal, 3);
    assert.equal(pasted.seedCount, 1);
    assert.equal(pasted.complete, false);
    assert.deepEqual(duplicates, [], "the latest capture replaces the repeated search in the history display");
  } finally {
    reopened.close();
  }

  mode = "abort";
  capture.start({ query: "RUNBKK 4K" });
  await startedAbort.promise;
  await capture.stop();
  assert.equal(capture.status().state, "failed");
  assert.throws(() => capture.start({ query: "another" }), { statusCode: 503 });
  console.log("CLM capture job covered complete and partial page traversal, concurrency, persistent query history and shutdown");
} finally {
  continueSearch.resolve();
  await capture.stop();
  for (const file of await readdir(directory)) await rm(path.join(directory, file), { force: true });
  await rmdir(directory);
}
