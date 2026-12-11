import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import { createJavdbPrefixMetadata } from "../src/modules/fanhao/server/catalog/javdb-prefix-metadata.js";
import { createCodePrefixRefreshService } from "../src/modules/fanhao/server/catalog/prefix-refresh.js";
import { createLtxCatalogService } from "../src/modules/fanhao/server/catalog/ltx-catalog-service.js";
import { createVerifiedTempDir } from "./verified-temp-cleanup.mjs";

const temporary = createVerifiedTempDir("fanhao-javdb-prefix-");
const cover = "https://c0.jdbstatic.com/covers/fixture.jpg";
const detail = "https://javdb.com/v/fixture";
const original = "https://c0.jdbstatic.com/covers/existing.jpg";
const proxy = (url) => url ? `/media/remote-image?url=${encodeURIComponent(url)}` : "";

async function finished(service, prefix) {
  for (let round = 0; round < 100; round++) {
    const job = service.status(prefix);
    if (job?.state !== "running") return job;
    await delay(5);
  }
  assert.fail("prefix refresh did not finish");
}

try {
  const metadata = createJavdbPrefixMetadata({ databaseFile: path.join(temporary.tempDir, "metadata.sqlite") });
  const snapshotPath = path.join(temporary.tempDir, "ltx.json");
  const storedLtx = path.join(temporary.tempDir, "stored-ltx.json");
  await writeFile(storedLtx, JSON.stringify({ schema_version: 1, items: [
    { code: "SONE-001", actors: ["Cached name"] },
    { code: "SONE-002", actors: [" Stored actor ", "Stored actor"] },
    { code: "SONE-003", actors: ["Duplicate one"] },
    { code: "sone-003", actors: ["Duplicate two"] }
  ] }));
  const ltx = createLtxCatalogService({ snapshotPath: storedLtx });
  await writeFile(snapshotPath, JSON.stringify({ schema_version: 1, clm: {}, items: [
    { code: "SONE-001", title: "Seed title", links: [] },
    { code: "SONE-002", cover: original, links: [] },
    { code: "SONE-003", links: [] },
    { code: "SONE-004", url: "https://www.javbus.com/SONE-004", links: [] }
  ] }));
  const catalog = createLtxCatalogService({ snapshotPath, getDb: () => null, getLibraryStamp: () => "fixture",
    coverUrl: proxy, incomingRoots: [], remoteMetadata: metadata, readStoredActors: ltx.readStoredActors });
  const cached = (await catalog.read()).items;
  assert.equal(cached[0].coverUrl, "");
  assert.deepEqual(cached.map(({ actors }) => actors), [["Cached name"], ["Stored actor"], [], []],
    "only an exact unambiguous LTX snapshot match supplies missing names");

  const fetchGate = Promise.withResolvers();
  const refresh = createCodePrefixRefreshService({ metadata, async fetchSeries(prefix, { showBrowser, onProgress }) {
    assert.equal(prefix, "SONE");
    assert.equal(showBrowser, true);
    onProgress({ phase: "search", current: 1 });
    return fetchGate.promise;
  } });
  assert.equal(refresh.status("SONE"), null);
  assert.throws(() => refresh.start("SONE/OTHER"), { statusCode: 400 });
  assert.throws(() => refresh.start("SONE", { showBrowser: "yes" }), { statusCode: 400 });
  const first = refresh.start("sone", { showBrowser: true });
  assert.equal(first.state, "running");
  assert.equal(refresh.start("SONE").id, first.id);
  assert.throws(() => refresh.start("SNOS"), { statusCode: 409 });
  first.progress.current = -1;
  assert.equal(refresh.status("SONE").progress.current, 1);
  fetchGate.resolve({ complete: true, pagesFetched: 1, reportedPages: 1, items: [
    { code: "SONE-001", title: "JavDB title", coverUrl: cover, detailUrl: detail, date: "2025-01-01", actors: ["Fixture actor"] },
    { code: "SONE-002", coverUrl: cover },
    { code: "SONEA-001", coverUrl: cover },
    { code: "SONE-003", coverUrl: "https://untrusted.example/cover.jpg", detailUrl: "https://untrusted.example/v/x" }
  ] });
  const done = await finished(refresh, "SONE");
  assert.equal(done.state, "succeeded");
  assert.match(done.message, /2 部有封面/);
  assert.equal(metadata.read(new Set(["sonea001", "sone003"])).size, 0);
  const projected = (await catalog.read()).items;
  assert.equal(projected[0].coverUrl, proxy(cover));
  assert.equal(projected[0].title, "JavDB title");
  assert.equal(projected[0].detailUrl, detail);
  assert.deepEqual(projected[0].actors, ["Fixture actor"]);
  assert.equal(projected[1].coverUrl, proxy(original), "existing catalogue covers keep priority");

  const partial = createCodePrefixRefreshService({ metadata, fetchSeries: async () => ({ complete: false, pagesFetched: 1,
    reportedPages: 2, items: [{ code: "SONE-001", title: "Updated title" }] }) });
  partial.start("SONE");
  assert.equal((await finished(partial, "SONE")).state, "partial");
  const saved = metadata.read(new Set(["sone001"])).get("sone001");
  assert.equal(saved.title, "Updated title");
  assert.equal(saved.coverUrl, cover, "a partial update without a cover keeps the previous one");

  const actorRefresh = createCodePrefixRefreshService({ metadata,
    missingActorKeys: async () => new Set(["sone003"]),
    async fetchSeries(_prefix, { actorDetailKeys }) {
      assert.deepEqual([...actorDetailKeys], ["sone003"]);
      return { complete: true, pagesFetched: 1, items: [{ code: "SONE-003", detailUrl: detail, actors: ["Verified name"] }],
        actorDetails: { filled: 1, warnings: ["另有作品详情暂不可读。"] } };
    }
  });
  actorRefresh.start("SONE");
  const updatedActors = await finished(actorRefresh, "SONE");
  assert.equal(updatedActors.state, "succeeded");
  assert.match(updatedActors.message, /补全 1 部的人物资料.*作品详情暂不可读/);
  assert.deepEqual((await catalog.read()).items[2].actors, ["Verified name"]);

  await metadata.save("SONE", [{ code: "SONE-004", detailUrl: detail }]);
  const alternate = (await catalog.read()).items[3];
  assert.equal(alternate.detailUrl, "https://www.javbus.com/SONE-004");
  assert.equal(alternate.javdbDetailUrl, detail, "the JavDB destination remains available even with a stored Javbus source");

  const legacyFile = path.join(temporary.tempDir, "legacy-metadata.sqlite");
  const legacyDb = new DatabaseSync(legacyFile);
  try {
    legacyDb.exec(`CREATE TABLE javdb_prefix_metadata (
      code_key TEXT PRIMARY KEY, title TEXT, cover_url TEXT, detail_url TEXT, release_date TEXT, actors TEXT, updated_at TEXT NOT NULL
    )`);
    const insert = legacyDb.prepare("INSERT INTO javdb_prefix_metadata VALUES (?, 'Legacy', ?, ?, NULL, ?, '2026-01-01')");
    insert.run("midv013", cover, detail, '["Stored performer"]');
    insert.run("midva002", cover, detail, null);
    insert.run("fc2ppv1234567", cover, detail, null);
  } finally { legacyDb.close(); }
  const legacy = createJavdbPrefixMetadata({ databaseFile: legacyFile });
  assert.deepEqual(legacy.readPrefix("MIDV").map(({ code, actors }) => [code, actors]), [["MIDV-013", ["Stored performer"]]]);
  assert.deepEqual(legacy.readPrefix("FC2", { family: true }).map(({ code }) => code), ["FC2-PPV-1234567"]);
  assert.deepEqual(legacy.readPrefix("FC2"), []);
  await legacy.save("MIDV", [{ code: "MIDV-014", coverUrl: cover, detailUrl: detail }]);
  assert.deepEqual(legacy.readPrefix("MIDV").map(({ code }) => code).sort(), ["MIDV-013", "MIDV-014"]);
  assert.equal(legacy.read(new Set(["midv013"])).get("midv013").coverUrl, cover);

  const stopping = createCodePrefixRefreshService({ metadata, fetchSeries: (_prefix, { signal }) =>
    new Promise((_resolve, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true })) });
  stopping.start("SNOS");
  await stopping.stop();
  assert.equal(stopping.status("SNOS").state, "failed");
  assert.throws(() => stopping.start("SNOS"), { statusCode: 503 });
  console.log("JavDB prefix refresh, persistent cover fallback, partial retention and shutdown passed");
} finally {
  temporary.cleanup();
}
