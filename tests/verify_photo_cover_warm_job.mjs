import assert from "node:assert/strict";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createImageGalleryDbService } from "../src/modules/content-index/server/image-gallery-db-service.js";
import { createPhotoCoverWarmJob } from "../src/modules/photos/server/photo-cover-warm-job.js";
import { createPhotoSetService } from "../src/modules/photos/server/photo-set-service.js";
import { routePhotosApi } from "../src/modules/photos/server/routes.js";

const db = new DatabaseSync(":memory:");
db.exec("CREATE TABLE photo_cover_warm_job (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
const started = [];
const firstBatch = Promise.withResolvers();
const shutdownBatch = Promise.withResolvers();
const plan = [
  { title: "第一辑", albums: ["a", "b", "c"] },
  { title: "第二辑", albums: ["d", "e"] }
];
const config = {
  getDb: () => db,
  buildPlan: () => plan,
  async warmCover(id, signal) {
    started.push(id);
    if (id === "a" || id === "b") await firstBatch.promise;
    if (id === "d") {
      shutdownBatch.resolve();
      await new Promise(resolve => signal.addEventListener("abort", resolve, { once: true }));
    }
    return { a: "cached", b: "generated", c: "skipped", d: "generated", e: "missing" }[id];
  }
};
const first = createPhotoCoverWarmJob(config);

async function request(job, action = "", allowed = true) {
  let result;
  const url = new URL(`http://fixture/api/photo-cover-warm${action ? `/${action}` : ""}`);
  const handled = await routePhotosApi({ method: action ? "POST" : "GET" }, {}, url, {
    coverWarmJob: job,
    requireLocalAdmin: () => allowed,
    sendJson: (_res, status, payload) => {
      assert.equal(status, 200);
      result = payload;
    }
  });
  assert.equal(handled, true);
  return result;
}

try {
  assert.equal(await request(first, "start", false), undefined);
  assert.deepEqual(await request(first), { status: "idle" });
  const running = await request(first, "start");
  assert.equal(running.total, 5);
  assert.equal(running.collection.title, "第一辑");
  assert.equal((await request(first, "start")).status, "running");
  assert.deepEqual(started, ["a", "b"], "starting twice must not dispatch another batch");
  db.exec(`CREATE TEMP TRIGGER refuse_pause_checkpoint BEFORE INSERT ON photo_cover_warm_job
    WHEN NEW.key = 'progress' AND json_extract(NEW.value, '$.status') = 'pausing'
    BEGIN SELECT RAISE(ABORT, 'fixture rejected pause checkpoint'); END`);
  await assert.rejects(request(first, "pause"), /fixture rejected pause checkpoint/);
  assert.deepEqual(await request(first), running, "a failed pause must leave the live job running");
  const progress = db.prepare("SELECT value FROM photo_cover_warm_job WHERE key = 'progress'").get();
  assert.equal(JSON.parse(progress.value).status, "running");
  db.exec("DROP TRIGGER temp.refuse_pause_checkpoint");
  const pausing = await request(first, "pause");
  assert.equal(pausing.status, "pausing");
  assert.equal(pausing.done, 0);
  assert.equal((await request(first, "resume")).status, "pausing");
  firstBatch.resolve();
  await first.stop();
  assert.deepEqual(started, ["a", "b"], "pause drains only the already dispatched batch");

  const reopened = createPhotoCoverWarmJob(config);
  const paused = await request(reopened);
  assert.equal(paused.status, "paused");
  assert.equal(paused.done, 2);
  assert.equal(paused.remaining, 3);
  assert.deepEqual(paused.collection, { title: "第一辑", index: 1, done: 2, total: 3 });
  await request(reopened, "resume");
  await shutdownBatch.promise;
  reopened.beginStop();
  await reopened.stop();

  const afterShutdown = createPhotoCoverWarmJob({ ...config, warmCover: async id => {
    started.push(id);
    return id === "d" ? "generated" : "missing";
  } });
  const interrupted = await request(afterShutdown);
  assert.equal(interrupted.status, "paused");
  assert.equal(interrupted.done, 3);
  assert.equal(interrupted.collection.title, "第二辑");
  await request(afterShutdown, "resume");
  await afterShutdown.stop();
  const complete = await request(afterShutdown);
  assert.equal(complete.status, "complete");
  assert.equal(complete.done, 5);
  assert.equal(complete.remaining, 0);
  assert.deepEqual(complete.counts, { cached: 1, generated: 2, skipped: 1, missing: 1, failed: 0 });
  assert.deepEqual(started, ["a", "b", "c", "d", "e", "d", "e"]);
  await verifyWarmCoverPresence();
  console.log("Photo cover warm job passed (admin access, pause, resume, checkpoint and restart)");
} finally {
  first.beginStop();
  firstBatch.resolve();
  await first.stop();
  db.close();
}

async function verifyWarmCoverPresence() {
  const gallery = createImageGalleryDbService({ dbPath: ":memory:", ensureDataDir() {} });
  const native = gallery.getDb();
  const prepare = native.prepare;
  const coverBytes = Buffer.alloc(128 * 1024, 65);
  const sourceRoot = path.resolve("synthetic-photo-warm");
  const inputs = [
    ["wide", coverBytes], ["empty-blob", Buffer.alloc(0)], ["legacy-text", "saved"],
    ["empty-text", ""], ["zero", 0], ["absent", null], ["error", coverBytes, "error", "broken"],
    ["retry", coverBytes, "error", "Archive reader queue is full"], ["stale", coverBytes],
    ["official", coverBytes, "ok", "", 1, '{"revision":"fixture"}']
  ];
  const albums = new Map([...inputs.map(([id]) => id), "override"].map(id => [id, {
    id, sourceRoot, relativePath: `${id}.zip`, archiveIdentity: `fixture:${id}`, size: 20
  }]));
  const archiveReads = [];
  const service = createPhotoSetService({ getImageGalleryDb: gallery.getDb, publishedPhotoSetById: id => albums.get(id),
    safeChildPath: path.join, coverGeneratorVersion: 2, async archiveImageSignature(archive) {
      archiveReads.push(path.basename(archive, ".zip"));
      return null;
    }
  });
  let forceOriginal = false, bytes = 0, readPresence = 0, addedColumnRead = false;
  try {
    const seed = native.prepare(`INSERT INTO photo_set_covers(album_id,archive_path,archive_identity,
      archive_size, archive_mtime_ms, status, error, generator_version, official_source, cover_blob, updated_at)
      VALUES (?,?,?,20,100,?,?,?,?,?,'fixture')`);
    for (const [id, blob, status = "ok", error = "", version = 2, official = null] of inputs) {
      seed.run(id, path.join(sourceRoot, `${id}.zip`), id === "stale" ? "old" : albums.get(id).archiveIdentity,
        status, error, version, official, blob);
    }
    native.prepare(`INSERT INTO photo_set_cover_overrides(album_id,archive_path,archive_size,
      archive_mtime_ms,archive_identity,member_path,image_index,cover_blob,revision)
      VALUES ('override',?,20,100,?,'cover.jpg',1,?,'fixture')`)
      .run(path.join(sourceRoot, "override.zip"), albums.get("override").archiveIdentity, coverBytes);
    native.prepare = function (sql, ...args) {
      const presence = sql.includes("FROM eligible LEFT JOIN main.photo_set_covers");
      const raw = sql === "SELECT * FROM photo_set_covers WHERE album_id = ?";
      if (presence && forceOriginal) throw new Error("fixture unavailable presence projection");
      const statement = prepare.call(this, sql, ...args);
      if (!raw && !presence) return statement;
      return { get(...parameters) {
        const row = statement.get(...parameters);
        bytes += row?.cover_blob?.byteLength || 0;
        if (presence && row) {
          readPresence++;
          addedColumnRead = Object.hasOwn(row, "fixture_note");
        }
        return row;
      } };
    };
    const job = createPhotoCoverWarmJob({ getDb: gallery.getDb, warmCover: service.warmImageCover,
      buildPlan: () => [{ title: "Fixture", albums: [...albums.keys(), "missing"] }] });
    async function run(original) {
      forceOriginal = original;
      bytes = 0;
      readPresence = 0;
      archiveReads.length = 0;
      await request(job, "start");
      await job.stop();
      return { status: await request(job), bytes, readPresence, archives: [...archiveReads].sort() };
    }
    const baseline = await run(true);
    const current = await run(false);
    assert.equal(JSON.stringify(current.status), JSON.stringify(baseline.status));
    assert.deepEqual(current.status.counts, { cached: 5, generated: 0, skipped: 0, missing: 7, failed: 0 });
    assert.deepEqual(current.archives, baseline.archives);
    assert.deepEqual(current.archives, ["absent", "empty-text", "retry", "stale", "zero"]);
    assert.equal(baseline.bytes - current.bytes, coverBytes.length * 5, "warm checks stop reading stored image bytes");
    assert.equal(current.readPresence, inputs.length);

    native.exec("ALTER TABLE photo_set_covers ADD COLUMN fixture_note TEXT");
    assert.equal(await service.warmImageCover("wide"), "cached");
    assert.equal(addedColumnRead, true, "a main schema change rebuilds the warm projection");
    native.exec("CREATE TEMP VIEW photo_set_covers AS SELECT * FROM main.photo_set_covers WHERE album_id <> 'wide'");
    await assert.rejects(() => service.warmImageCover("wide"), { statusCode: 404 });
    native.exec("DROP VIEW temp.photo_set_covers");
    assert.equal(await service.warmImageCover("wide"), "cached", "projection recovers after the temporary shadow is removed");

    let delivered;
    bytes = 0;
    await service.serveCover({ writeHead(status, headers) {
      assert.equal(status, 200);
      assert.equal(headers["Content-Length"], coverBytes.length);
    }, end(body) { delivered = body; } }, "wide");
    assert.deepEqual(delivered, coverBytes);
    assert.equal(bytes, coverBytes.length, "the cover response still selects the original bytes");
  } finally {
    native.prepare = prepare;
    await service.stop();
    gallery.close();
  }
}
