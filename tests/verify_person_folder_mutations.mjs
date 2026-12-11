import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createCoreLibraryService } from "../src/modules/fanhao/server/library/core-library-service.js";
import { createPersonFolderMutationService } from "../src/modules/fanhao/server/people/person-folder-mutation-service.js";
import { createPersonLibraryService } from "../src/modules/fanhao/server/people/person-library-service.js";
import { findIntakePersonRelink } from "../src/modules/fanhao/server/workflows/intake-catalog.js";
import { routeAdminApi } from "../src/modules/system/server/admin/routes.js";

function withinRoot(candidate, root) {
  const relative = path.relative(path.resolve(root), path.resolve(candidate));
  return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
}

function createDatabase() {
  const db = new DatabaseSync(":memory:");
  db.exec("ATTACH DATABASE ':memory:' AS fanhao_images");
  db.exec(`
    CREATE TABLE people (
      id INTEGER PRIMARY KEY,
      name TEXT,
      display_name TEXT,
      folder_path TEXT,
      updated_at TEXT
    );
    CREATE TABLE work_people (work_id INTEGER, person_id INTEGER, role TEXT);
    CREATE TABLE person_library_locations(id INTEGER PRIMARY KEY,person_id INTEGER,path TEXT,path_key TEXT UNIQUE,updated_at TEXT);
    CREATE TABLE local_works (
      id INTEGER PRIMARY KEY,
      work_id INTEGER,
      local_path TEXT,
      source_info_path TEXT,
      updated_at TEXT
    );
    CREATE TABLE local_files (
      id INTEGER PRIMARY KEY,
      local_work_id INTEGER,
      file_path TEXT,
      file_type TEXT,
      size INTEGER,
      relative_path TEXT,
      updated_at TEXT
    );
    CREATE TABLE video_probe_cache (
      file_id TEXT,
      file_path TEXT,
      updated_at TEXT,
      PRIMARY KEY(file_id, file_path)
    );
    CREATE TABLE work_move_path_reservations (
      job_id TEXT,
      old_path TEXT,
      new_path TEXT,
      released_at TEXT
    );
    CREATE TABLE fanhao_images.images (
      id INTEGER PRIMARY KEY,
      local_path TEXT,
      storage_path TEXT,
      updated_at TEXT
    );
    CREATE TABLE fanhao_images.local_image_cache (
      file_id TEXT PRIMARY KEY,
      file_path TEXT,
      relative_path TEXT,
      updated_at TEXT
    );
    CREATE TABLE fanhao_images.actor_profile_image_staging (
      operation_id TEXT PRIMARY KEY,
      local_path TEXT,
      updated_at TEXT
    );
  `);
  return db;
}

function seedDatabase(db, fixture) {
  const workPath = path.join(fixture.source, "WORK-001");
  const videoPath = path.join(workPath, "video.mp4");
  const infoPath = path.join(workPath, "info.txt");
  const similarPrefixPath = path.join(`${fixture.source}-archive`, "video.mp4");
  db.prepare("INSERT INTO people VALUES (1, 'Person', 'Person', ?, '')").run(fixture.source);
  db.prepare("INSERT INTO person_library_locations VALUES(1,1,?,?, '')").run(fixture.source, fixture.source.replaceAll("\\", "/").toLowerCase());
  db.prepare("INSERT INTO work_people VALUES (101, 1, 'actor')").run();
  db.prepare("INSERT INTO local_works VALUES (11, 101, ?, ?, '')").run(workPath, infoPath);
  const insertVideo = db.prepare("INSERT INTO local_files (id, local_work_id, file_path, file_type, size, relative_path, updated_at) VALUES (?, ?, ?, 'video', ?, ?, '')");
  insertVideo.run(21, 11, videoPath, Buffer.byteLength("fixture"), path.relative(fixture.root, videoPath).replaceAll(path.sep, "/"));
  insertVideo.run(22, 12, similarPrefixPath, null, path.relative(fixture.root, similarPrefixPath));
  db.prepare("INSERT INTO video_probe_cache VALUES ('video-1', ?, '')").run(videoPath);
  db.prepare("INSERT INTO fanhao_images.images VALUES (31, ?, ?, '')").run(
    path.join(workPath, "cover.jpg"),
    path.join(workPath, "stored-cover.jpg")
  );
  db.prepare("INSERT INTO fanhao_images.local_image_cache VALUES ('image-1', ?, ?, '')").run(
    path.join(workPath, "thumb.jpg"),
    path.relative(fixture.root, path.join(workPath, "thumb.jpg"))
  );
  db.prepare("INSERT INTO fanhao_images.actor_profile_image_staging VALUES ('stage-1', ?, '')").run(
    path.join(workPath, "avatar.jpg")
  );
}

function createFixture(label, { createSource = true, createTarget = false, completeTarget = true, fileSystem = fs } = {}) {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), `fanhao-person-folder-${label}-`));
  const root = path.join(temp, "library");
  const source = path.join(root, "Old Person");
  const target = path.join(root, "New Person");
  fs.mkdirSync(root, { recursive: true });
  if (createSource) {
    fs.mkdirSync(path.join(source, "WORK-001"), { recursive: true });
    fs.writeFileSync(path.join(source, "WORK-001", "video.mp4"), "fixture");
    fs.writeFileSync(path.join(source, "WORK-001", "info.txt"), "fixture");
  }
  if (createTarget) {
    fs.mkdirSync(completeTarget ? path.join(target, "WORK-001") : target, { recursive: true });
    if (completeTarget) {
      fs.writeFileSync(path.join(target, "WORK-001", "video.mp4"), "fixture");
      fs.writeFileSync(path.join(target, "WORK-001", "info.txt"), "fixture");
    }
  }
  const db = createDatabase();
  const fixture = { db, root, source, target, temp };
  seedDatabase(db, fixture);
  let refreshCount = 0;
  const service = createPersonFolderMutationService({
    fileSystem,
    ensureLibraryDirectoryPath(value, label) {
      const resolved = path.resolve(value);
      if (!withinRoot(resolved, root)) {
        const error = new Error(`${label}不在资料库根目录内`);
        error.statusCode = 400;
        throw error;
      }
      return resolved;
    },
    getCoreDb: () => db,
    hasCoreDb: () => true,
    refreshLibrary: () => { refreshCount += 1; },
    relativeFromRoot: (value) => path.relative(root, value).replaceAll(path.sep, "/"),
    resolveLibraryPersonByPublicId(personId) {
      const person = db.prepare("SELECT id, display_name, folder_path FROM people WHERE id = ?").get(Number(personId));
      return person ? {
        id: String(person.id),
        name: person.display_name,
        relativePath: person.folder_path,
        sourcePaths: [person.folder_path]
      } : null;
    },
    sourcePathToAbsolute: (value) => path.resolve(String(value || "").replaceAll("/", path.sep)),
    warn() {}
  });
  return { ...fixture, get refreshCount() { return refreshCount; }, service };
}

function assertDatabasePaths(fixture, targetPath) {
  assert.equal(fixture.db.prepare("SELECT path FROM person_library_locations WHERE id=1").get().path,targetPath);
  const expectedWork = path.join(targetPath, "WORK-001");
  assert.equal(fixture.db.prepare("SELECT folder_path FROM people WHERE id = 1").get().folder_path, targetPath);
  assert.equal(fixture.db.prepare("SELECT local_path FROM local_works WHERE id = 11").get().local_path, expectedWork);
  assert.equal(fixture.db.prepare("SELECT source_info_path FROM local_works WHERE id = 11").get().source_info_path, path.join(expectedWork, "info.txt"));
  assert.equal(fixture.db.prepare("SELECT file_path FROM local_files WHERE id = 21").get().file_path, path.join(expectedWork, "video.mp4"));
  assert.equal(
    fixture.db.prepare("SELECT file_path FROM local_files WHERE id = 22").get().file_path,
    path.join(`${fixture.source}-archive`, "video.mp4"),
    "a similar path prefix without a separator boundary must remain unchanged"
  );
  assert.equal(fixture.db.prepare("SELECT relative_path FROM local_files WHERE id = 21").get().relative_path, path.relative(fixture.root, path.join(expectedWork, "video.mp4")).replaceAll(path.sep, "/"));
  assert.equal(fixture.db.prepare("SELECT file_path FROM video_probe_cache WHERE file_id = 'video-1'").get().file_path, path.join(expectedWork, "video.mp4"));
  assert.equal(fixture.db.prepare("SELECT local_path FROM fanhao_images.images WHERE id = 31").get().local_path, path.join(expectedWork, "cover.jpg"));
  assert.equal(fixture.db.prepare("SELECT storage_path FROM fanhao_images.images WHERE id = 31").get().storage_path, path.join(expectedWork, "stored-cover.jpg"));
  assert.equal(fixture.db.prepare("SELECT file_path FROM fanhao_images.local_image_cache WHERE file_id = 'image-1'").get().file_path, path.join(expectedWork, "thumb.jpg"));
  assert.equal(fixture.db.prepare("SELECT local_path FROM fanhao_images.actor_profile_image_staging WHERE operation_id = 'stage-1'").get().local_path, path.join(expectedWork, "avatar.jpg"));
}

function cleanup(fixture) {
  fixture.db.close();
  assert.equal(path.dirname(path.resolve(fixture.temp)), path.resolve(os.tmpdir()));
  fs.rmSync(fixture.temp, { recursive: true, force: true });
}

function addMissingRelinkVideo(fixture) {
  const sourceFile = path.join(fixture.source, "WORK-001", "missing.mp4");
  fixture.db.prepare(`INSERT INTO local_files (id, local_work_id, file_path, file_type, size, relative_path, updated_at)
    VALUES (23, 11, ?, 'video', 12, ?, '')`)
    .run(sourceFile, path.relative(fixture.root, sourceFile).replaceAll(path.sep, "/"));
  return path.join(fixture.target, "WORK-001", "missing.mp4");
}

{
  const fixture = createFixture("rename");
  try {
    fixture.db.prepare("UPDATE local_files SET file_path=? WHERE id=21").run(path.join(fixture.source,"WORK-001","video.mp4").replaceAll("\\", "/"));
    const result = fixture.service.renamePersonFolder({
      personId: "1",
      sourcePath: fixture.source,
      folderName: path.basename(fixture.target)
    });
    assert.equal(result.mode, "rename");
    assert.equal(fs.existsSync(fixture.source), false);
    assert.equal(fs.statSync(fixture.target).isDirectory(), true);
    assertDatabasePaths(fixture, fixture.target);
    assert.equal(fixture.db.prepare("SELECT status FROM person_folder_operations").get().status, "completed");
    assert.equal(fixture.refreshCount, 1);
  } finally {
    cleanup(fixture);
  }
}

{
  const fixture = createFixture("relink", { createSource: false, createTarget: true });
  try {
    const result = fixture.service.relinkPersonFolder({
      personId: "1",
      sourcePath: fixture.source,
      targetPath: fixture.target
    });
    assert.equal(result.mode, "relink");
    assertDatabasePaths(fixture, fixture.target);
    assert.equal(fixture.db.prepare("SELECT status FROM person_folder_operations").get().status, "completed");
  } finally {
    cleanup(fixture);
  }
}

{
  const fixture = createFixture("incomplete", { createSource: false, createTarget: true, completeTarget: false });
  try {
    for (const allowMissingVideos of [false, true]) {
      assert.throws(
        () => fixture.service.relinkPersonFolder({ personId: "1", sourcePath: fixture.source, targetPath: fixture.target, allowMissingVideos }),
        (error) => error?.code === "PERSON_FOLDER_RELINK_INCOMPLETE"
      );
    }
    assert.equal(fixture.db.prepare("SELECT folder_path FROM people WHERE id = 1").get().folder_path, fixture.source);
    assert.equal(fixture.db.prepare("SELECT COUNT(*) AS count FROM person_folder_operations").get().count, 0);
  } finally {
    cleanup(fixture);
  }
}

{
  const fixture = createFixture("missing-indexed-video", { createSource: false, createTarget: true });
  try {
    const targetVideo = path.join(fixture.target, "WORK-001", "video.mp4");
    fs.unlinkSync(targetVideo);
    assert.equal(fs.readFileSync(path.join(fixture.target, "WORK-001", "info.txt"), "utf8"), "fixture");
    assert.throws(
      () => fixture.service.relinkPersonFolder({ personId: "1", sourcePath: fixture.source, targetPath: fixture.target }),
      (error) => error?.code === "PERSON_FOLDER_RELINK_INCOMPLETE" && error.message.includes("视频")
    );
    fs.writeFileSync(targetVideo, "fix");
    assert.throws(
      () => fixture.service.relinkPersonFolder({ personId: "1", sourcePath: fixture.source, targetPath: fixture.target }),
      (error) => error?.code === "PERSON_FOLDER_RELINK_INCOMPLETE" && error.message.includes("大小")
    );
    assertDatabasePaths(fixture, fixture.source);
    assert.equal(fixture.db.prepare("SELECT COUNT(*) AS count FROM person_folder_operations").get().count, 0);
    assert.equal(fixture.refreshCount, 0);

    const timestamp = new Date().toISOString();
    fixture.db.prepare(`INSERT INTO person_folder_operations(
      operation_id, person_id, mode, source_path, target_path, status, error, created_at, updated_at, completed_at
    ) VALUES ('recover-relink', '1', 'relink', ?, ?, 'prepared', '', ?, ?, '')`)
      .run(fixture.source, fixture.target, timestamp, timestamp);
    assert.deepEqual(fixture.service.recoverPendingOperations(), [], "replay must verify the same videos before rewriting paths");
    const blocked = fixture.db.prepare("SELECT status,error FROM person_folder_operations").get();
    assert.equal(blocked.status, "blocked");
    assert.match(blocked.error, /大小/);
    assertDatabasePaths(fixture, fixture.source);
    assert.equal(fixture.refreshCount, 0);

    fs.writeFileSync(targetVideo, "fixture");
    const [result] = fixture.service.recoverPendingOperations();
    assert.equal(result.recovered, true);
    assertDatabasePaths(fixture, fixture.target);
    assert.equal(fixture.refreshCount, 1);
  } finally {
    cleanup(fixture);
  }
}

{
  let deniedFile;
  const fixture = createFixture("allow-missing-indexed-video", {
    createSource: false, createTarget: true,
    fileSystem: {
      ...fs,
      lstatSync(file, options) {
        if (file === deniedFile) throw Object.assign(new Error("fixture permission denied"), { code: "EACCES" });
        return fs.lstatSync(file, options);
      }
    }
  });
  try {
    const missingFile = addMissingRelinkVideo(fixture);
    const retainedFile = path.join(fixture.target, "WORK-001", "video.mp4");
    const relink = { personId: "1", sourcePath: fixture.source, targetPath: fixture.target };
    const incomplete = (error) => error?.code === "PERSON_FOLDER_RELINK_INCOMPLETE";
    assert.throws(() => fixture.service.relinkPersonFolder(relink), incomplete);
    assert.throws(() => fixture.service.relinkPersonFolder({ ...relink, allowMissingVideos: "true" }), incomplete);
    const acceptMissing = () => fixture.service.relinkPersonFolder({ ...relink, allowMissingVideos: true });
    fs.writeFileSync(missingFile, "wrong size");
    assert.throws(acceptMissing, (error) => incomplete(error) && error.message.includes("大小"));
    fs.writeFileSync(missingFile, "");
    assert.throws(acceptMissing, incomplete, "a zero-byte file is not missing");
    fs.unlinkSync(missingFile);
    fs.mkdirSync(missingFile);
    assert.throws(acceptMissing, incomplete, "a directory at the indexed path is not missing");
    fs.rmdirSync(missingFile);
    fs.symlinkSync(fixture.root, missingFile, process.platform === "win32" ? "junction" : "dir");
    assert.throws(acceptMissing, incomplete, "a link at the indexed path is not missing");
    fs.unlinkSync(missingFile);
    deniedFile = missingFile;
    assert.throws(acceptMissing, incomplete, "an inaccessible path is not confirmed missing");
    deniedFile = undefined;
    fs.unlinkSync(retainedFile);
    assert.throws(acceptMissing, incomplete, "the destination must still hold at least one verified video");
    assertDatabasePaths(fixture, fixture.source);
    assert.equal(fixture.db.prepare("SELECT COUNT(*) AS count FROM person_folder_operations").get().count, 0);
    assert.equal(fixture.refreshCount, 0);

    fs.writeFileSync(retainedFile, "fixture");
    const result = acceptMissing();
    assert.deepEqual(result.missingVideos, ["WORK-001/missing.mp4"]);
    assertDatabasePaths(fixture, fixture.target);
    const missing = fixture.db.prepare("SELECT local_work_id, file_path, size, relative_path FROM local_files WHERE id=23").get();
    assert.equal(missing.local_work_id, 11);
    assert.equal(missing.file_path, missingFile);
    assert.equal(missing.size, 12);
    assert.equal(missing.relative_path, path.relative(fixture.root, missingFile).replaceAll(path.sep, "/"));
    assert.equal(fs.existsSync(missingFile), false);
    assert.equal(fs.readFileSync(retainedFile, "utf8"), "fixture");
    const operation = fixture.db.prepare("SELECT status, allow_missing_videos FROM person_folder_operations").get();
    assert.equal(operation.status, "completed");
    assert.equal(operation.allow_missing_videos, 1);
    assert.equal(fixture.refreshCount, 1);
  } finally {
    cleanup(fixture);
  }
}

{
  const fixture = createFixture("allow-missing-recovery", { createSource: false, createTarget: true });
  try {
    const missingFile = addMissingRelinkVideo(fixture);
    fixture.db.exec(`CREATE TABLE person_folder_operations (
      operation_id TEXT PRIMARY KEY,
      person_id TEXT NOT NULL,
      mode TEXT NOT NULL,
      source_path TEXT NOT NULL,
      target_path TEXT NOT NULL,
      status TEXT NOT NULL,
      error TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      completed_at TEXT NOT NULL DEFAULT ''
    )`);
    const timestamp = new Date().toISOString();
    fixture.db.prepare(`INSERT INTO person_folder_operations VALUES ('relink-recovery', '1', 'relink', ?, ?, 'prepared', '', ?, ?, '')`)
      .run(fixture.source, fixture.target, timestamp, timestamp);
    assert.deepEqual(fixture.service.recoverPendingOperations(), [], "legacy operations still require every indexed video");
    const legacy = fixture.db.prepare("SELECT status, allow_missing_videos FROM person_folder_operations").get();
    assert.equal(legacy.status, "blocked");
    assert.equal(legacy.allow_missing_videos, 0);
    assertDatabasePaths(fixture, fixture.source);
    assert.equal(fixture.refreshCount, 0);

    fixture.db.exec("UPDATE person_folder_operations SET status='prepared', allow_missing_videos=1 WHERE operation_id='relink-recovery'");
    const [result] = fixture.service.recoverPendingOperations();
    assert.equal(result.recovered, true);
    assert.deepEqual(result.missingVideos, ["WORK-001/missing.mp4"]);
    assert.equal(fixture.db.prepare("SELECT file_path FROM local_files WHERE id=23").get().file_path, missingFile);
    assertDatabasePaths(fixture, fixture.target);
    assert.equal(fixture.refreshCount, 1);
  } finally {
    cleanup(fixture);
  }
}

for (const size of [null, 0]) {
  const fixture = createFixture(`legacy-size-${size}`, { createSource: false, createTarget: true });
  try {
    const targetVideo = path.join(fixture.target, "WORK-001", "video.mp4");
    fixture.db.prepare("UPDATE local_files SET size=? WHERE id=21").run(size);
    fs.writeFileSync(targetVideo, "");
    assert.throws(() => fixture.service.relinkPersonFolder({ personId: "1", sourcePath: fixture.source, targetPath: fixture.target }),
      (error) => error?.code === "PERSON_FOLDER_RELINK_INCOMPLETE");
    fs.writeFileSync(targetVideo, "legacy complete copy");
    assert.equal(fixture.service.relinkPersonFolder({ personId: "1", sourcePath: fixture.source, targetPath: fixture.target }).ok, true);
    assertDatabasePaths(fixture, fixture.target);
  } finally {
    cleanup(fixture);
  }
}

{
  const fixture = createFixture("rollback");
  try {
    fixture.db.exec(`
      CREATE TRIGGER reject_person_folder_update
      BEFORE UPDATE OF local_path ON local_works
      BEGIN
        SELECT RAISE(ABORT, 'fixture metadata failure');
      END;
    `);
    assert.throws(() => fixture.service.renamePersonFolder({
      personId: "1",
      sourcePath: fixture.source,
      folderName: path.basename(fixture.target)
    }), /fixture metadata failure/);
    assert.equal(fs.statSync(fixture.source).isDirectory(), true);
    assert.equal(fs.existsSync(fixture.target), false);
    assert.equal(fixture.db.prepare("SELECT folder_path FROM people WHERE id = 1").get().folder_path, fixture.source);
    assert.equal(fixture.db.prepare("SELECT status FROM person_folder_operations").get().status, "failed");
  } finally {
    cleanup(fixture);
  }
}

{
  const fixture = createFixture("recovery");
  try {
    fixture.service.recoverPendingOperations();
    fs.renameSync(fixture.source, fixture.target);
    const timestamp = new Date().toISOString();
    fixture.db.prepare(`
      INSERT INTO person_folder_operations(
        operation_id, person_id, mode, source_path, target_path, status, error, created_at, updated_at, completed_at
      ) VALUES ('recover-1', '1', 'rename', ?, ?, 'filesystem_moved', '', ?, ?, '')
    `).run(fixture.source, fixture.target, timestamp, timestamp);
    const recovered = fixture.service.recoverPendingOperations();
    assert.equal(recovered.length, 1);
    assert.equal(recovered[0].recovered, true);
    assertDatabasePaths(fixture, fixture.target);
    assert.equal(fixture.db.prepare("SELECT status FROM person_folder_operations WHERE operation_id = 'recover-1'").get().status, "completed");
  } finally {
    cleanup(fixture);
  }
}

{
  const missingRoot = path.join(os.tmpdir(), "fanhao-person-folder-disconnected-root");
  const missingSource = path.join(missingRoot, "Missing Person");
  const person = {
    id: "1",
    name: "Missing Person",
    relativePath: missingSource,
    sourcePaths: [missingSource],
    works: ["101"]
  };
  const library = {
    people: [person],
    peopleById: new Map([[person.id, person]]),
    worksById: new Map([["101", { id: "101", videos: [], images: [], infos: [] }]]),
    filesById: new Map(),
    totals: {}
  };
  const service = createPersonLibraryService({
    actorProfileSearchNames: () => [],
    compareNaturalTitle: () => 0,
    getLibrary: () => library,
    libraryIndexService: {},
    libraryOpenRoots: () => [missingRoot],
    libraryRoots: [missingRoot],
    normalizeSourcePath: (value) => String(value || "").toLowerCase(),
    pathWithinRoot: withinRoot,
    relativeFromRoot: (value) => value,
    rootLabel: () => "fixture",
    safeStat: () => null,
    scanPersonDirectory: () => [],
    sourcePathToAbsolute: (value) => path.resolve(value),
    warn() {}
  });
  assert.throws(
    () => service.refreshPerson("1"),
    (error) => error?.statusCode === 409 && error?.code === "PERSON_FOLDER_DISCONNECTED"
  );
  assert.equal(library.worksById.has("101"), true, "a disconnected person folder must not erase the previous local-work record");
}

{
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "fanhao-person-folder-identity-"));
  const root = path.join(temp, "library");
  const declaredFolder = path.join(root, "長谷川栞");
  const workPath = path.join(declaredFolder, "WORK-001");
  fs.mkdirSync(workPath, { recursive: true });
  const db = new DatabaseSync(":memory:");
  db.exec(`
    CREATE TABLE people (
      id INTEGER PRIMARY KEY,
      name TEXT,
      display_name TEXT,
      folder_path TEXT
    );
  `);
  db.prepare("INSERT INTO people VALUES (1, '[長谷川栞] Shiori Hasegawa', '[長谷川栞] Shiori Hasegawa', ?)").run(declaredFolder);
  db.prepare("INSERT INTO people VALUES (2, '長谷川栞', '長谷川栞', NULL)").run();
  db.prepare("INSERT INTO people VALUES (3, '長谷川栞', '長谷川栞', NULL)").run();
  const normalizeName = (value) => String(value || "").replace(/\s+/gu, "").toLowerCase();
  const coreLibraryService = createCoreLibraryService({
    getCoreDb: () => db,
    hasCoreDb: () => true,
    libraryRoots: [root],
    normalizePersonSearchValue: normalizeName,
    pathWithinRoot: withinRoot,
    sourcePathToAbsolute: (value) => value ? path.resolve(String(value)) : "",
    uniquePersonNames: (values) => [...new Set(values.map((value) => String(value || "").trim()).filter(Boolean))]
  });
  try {
    const peopleByFolder = coreLibraryService.peopleByFolderName(db);
    const matchedPerson = coreLibraryService.personFromLocalPath(peopleByFolder, workPath);
    assert.equal(String(matchedPerson?.id || ""), "1", "declared folder_path must win over ambiguous same-name people");
    // Indexed paths must not enumerate all declarations for every work.
    peopleByFolder.locations = new Proxy(peopleByFolder.locations, {
      get(target, property, receiver) {
        if (property === "filter" || property === Symbol.iterator) throw new Error("unexpected full directory scan");
        return Reflect.get(target, property, receiver);
      }
    });
    for (let index = 0; index < 1000; index++) {
      assert.equal(coreLibraryService.personFromLocalPath(peopleByFolder, workPath)?.id, 1);
    }
  } finally {
    db.close();
    assert.equal(path.dirname(path.resolve(temp)), path.resolve(os.tmpdir()));
    fs.rmSync(temp, { recursive: true, force: true });
  }
}

{
  const db = new DatabaseSync(":memory:");
  const root = path.join(os.tmpdir(), "fanhao-folder-projection-fixture");
  const sourcePathToAbsolute = (value) => value ? path.resolve(root, value) : "";
  const coreLibrary = createCoreLibraryService({
    getCoreDb: () => db,
    hasCoreDb: () => true,
    libraryRoots: [root],
    normalizePersonSearchValue: (value) => String(value).toLowerCase(),
    pathWithinRoot: withinRoot,
    sourcePathToAbsolute,
    uniquePersonNames: (values) => [...new Set(values.filter(Boolean))]
  });
  try {
    db.exec(`
      CREATE TABLE people(id INTEGER PRIMARY KEY, name TEXT, display_name TEXT, folder_path TEXT);
      CREATE TABLE person_redirects(source_id INTEGER PRIMARY KEY, target_id INTEGER NOT NULL);
      CREATE TABLE person_library_locations(id INTEGER PRIMARY KEY, person_id INTEGER NOT NULL, path TEXT);
      CREATE INDEX person_locations_owner ON person_library_locations(person_id);
      WITH RECURSIVE numbers(id) AS (SELECT 1 UNION ALL SELECT id + 1 FROM numbers WHERE id < 1000)
      INSERT INTO people SELECT id, 'Person ' || id, NULL, 'legacy-' || id FROM numbers;
      INSERT INTO person_redirects VALUES (2, 1);
      INSERT INTO person_library_locations VALUES (30, 1, 'second'), (10, 1, 'first'), (20, 2, 'redirected');
    `);
    const prepare = db.prepare.bind(db);
    let prepares = 0;
    let failBulk = false;
    db.prepare = (sql) => {
      prepares += 1;
      if (failBulk && /FROM\s+main\.person_library_locations\b/i.test(sql)) throw new Error("bulk location read unavailable");
      return prepare(sql);
    };
    const folders = coreLibrary.peopleByFolderName(db);
    assert(prepares <= 8, `1,000 people must use bounded SQLite preparations, received ${prepares}`);
    assert.deepEqual(folders.locations.slice(0, 3).map((entry) => [entry.id, entry.path]), [
      [1, sourcePathToAbsolute("first")], [1, sourcePathToAbsolute("second")], [3, sourcePathToAbsolute("legacy-3")]
    ], "bound paths retain ID order, redirect sources are skipped, and unbound people use their declared path");

    failBulk = true;
    assert.deepEqual(coreLibrary.peopleByFolderName(db), folders, "bulk and original point reads build identical folder indexes");
    failBulk = false;
    db.exec("UPDATE person_library_locations SET path = 'updated' WHERE id = 10");
    const next = coreLibrary.peopleByFolderName(db);
    assert.equal(next.locations[0].path, sourcePathToAbsolute("updated"), "the next rebuild sees a changed binding");
    db.exec(`CREATE TEMP TABLE person_library_locations(id INTEGER PRIMARY KEY, person_id INTEGER, path TEXT);
      INSERT INTO temp.person_library_locations VALUES (1, 1, 'temp-override')`);
    assert.equal(coreLibrary.peopleByFolderName(db).locations[0].path, sourcePathToAbsolute("temp-override"));

    db.exec(`DROP TABLE temp.person_library_locations; DROP TABLE main.person_library_locations;
      CREATE TABLE person_library_locations(id INTEGER PRIMARY KEY, person_id TEXT, path TEXT);`);
    db.prepare("INSERT INTO person_library_locations VALUES (1, ?, 'text-owner')").run(1);
    assert.equal(coreLibrary.peopleByFolderName(db).locations[0].path, sourcePathToAbsolute("text-owner"),
      "legacy text owner IDs retain SQLite affinity in point lookups");
    db.exec(`DROP TABLE person_library_locations;
      CREATE TABLE person_library_locations(person_id INTEGER, path TEXT);
      INSERT INTO person_library_locations VALUES (1, 'invalid')`);
    assert.throws(() => coreLibrary.peopleByFolderName(db), /no such column: id/i, "a definitive point-read error is preserved");
  } finally {
    db.close();
  }
}

{
  const db = new DatabaseSync(":memory:");
  const root = path.resolve("synthetic-folder-name-index");
  const normalize = (value) => String(value || "").toLowerCase().replace(/\s+/g, "");
  const sourcePathToAbsolute = (value) => value ? path.resolve(root, value) : "";
  const coreLibrary = createCoreLibraryService({
    libraryRoots: [root], normalizePersonSearchValue: normalize, pathWithinRoot: withinRoot, sourcePathToAbsolute,
    uniquePersonNames: (values) => [...new Set(values.filter(Boolean))]
  });
  try {
    db.exec(`CREATE TABLE people(id, name, display_name, folder_path);
      WITH RECURSIVE numbers(id) AS (SELECT 1 UNION ALL SELECT id + 1 FROM numbers WHERE id < 600)
      INSERT INTO people SELECT id, 'Actor ' || id, 'Triage', NULL FROM numbers;
      INSERT INTO people VALUES ('10', 'Old alternate name', 'T r i a g e', 'nested/Triage');`);
    const nativeFind = Array.prototype.find;
    let comparisons = 0;
    let folders;
    Array.prototype.find = function (predicate, thisArg) {
      if (!Array.isArray(this[0]?.declaredFolderPaths)) return nativeFind.call(this, predicate, thisArg);
      return nativeFind.call(this, (...args) => { comparisons++; return predicate.call(thisArg, ...args); });
    };
    try { folders = coreLibrary.peopleByFolderName(db); }
    finally { Array.prototype.find = nativeFind; }
    const shared = folders.get("triage");
    assert.deepEqual(shared.map(({ id }) => id), Array.from({ length: 600 }, (_, index) => index + 1));
    assert.deepEqual(shared[9], { id: 10, name: "Actor 10", displayName: "Triage", declaredFolderPaths: [sourcePathToAbsolute("nested/Triage")] });
    assert.equal(coreLibrary.personFromLocalPath(folders, path.join(root, "Triage", "work")), null, "a shared name is still ambiguous");
    assert.equal(String(coreLibrary.personFromLocalPath(folders, path.join(root, "nested", "Triage", "work")).id), "10");
    assert(comparisons <= 500, `building a large shared-name bucket must keep its linear scans bounded, got ${comparisons}`);
  } finally { db.close(); }
}

{
  let response = null;
  let mutation = null;
  const handled = await routeAdminApi(
    { method: "POST" },
    {},
    new URL("http://127.0.0.1/api/admin/person-folder/relink"),
    {
      adminPersonService: {
        mutatePersonFolderPayload(body, mode) {
          mutation = { body, mode };
          return { ok: true };
        }
      },
      readJsonBody: async () => ({ personId: "1", sourcePath: "old", targetPath: "new" }),
      requireLocalAdmin: () => true,
      sendJson: (_res, statusCode, payload) => { response = { statusCode, payload }; }
    }
  );
  assert.equal(handled, true);
  assert.deepEqual(mutation, {
    body: { personId: "1", sourcePath: "old", targetPath: "new" },
    mode: "relink"
  });
  assert.deepEqual(response, { statusCode: 200, payload: { ok: true } });
}

{
  const profileSource = fs.readFileSync(path.resolve("public/modules/fanhao/person-profile.js"), "utf8");
  assert(profileSource.includes("/api/admin/person-folder/rename"));
  assert(profileSource.includes("/api/admin/person-folder/relink"));
  assert(profileSource.includes("重命名本地文件夹") && profileSource.includes("重新关联已有文件夹"));
}

{
  const fixture = createFixture("consolidated-location", { createSource: false, createTarget: true });
  try {
    const video = { path: path.join(fixture.source, "WORK-001", "video.mp4"), size: Buffer.byteLength("fixture"), workId: 101 };
    const relink = { personId: "1", sourcePath: fixture.source, targetPath: fixture.target };
    const findRelink = () => findIntakePersonRelink(fixture.db, video, [fixture.root]);
    assert.equal(findRelink(), null, "an unregistered directory must not be suggested");
    fixture.db.prepare("INSERT INTO person_library_locations VALUES(2,1,?,?, 'target-provenance')")
      .run(fixture.target, fixture.target.replaceAll("\\", "/").toLowerCase());
    assert.deepEqual(findRelink(), relink);
    assertDatabasePaths(fixture, fixture.source);
    const duplicate = path.join(fixture.root, "another-location");
    fs.mkdirSync(path.join(duplicate, "WORK-001"), { recursive: true });
    fs.writeFileSync(path.join(duplicate, "WORK-001", "video.mp4"), "fixture");
    fixture.db.prepare("INSERT INTO person_library_locations VALUES(3,1,?,?, '')")
      .run(duplicate, duplicate.replaceAll("\\", "/").toLowerCase());
    assert.equal(findRelink(), null, "two matching bound directories require manual disambiguation");
    fixture.db.prepare("DELETE FROM person_library_locations WHERE id=3").run();
    fs.mkdirSync(fixture.source);
    assert.equal(findRelink(), null, "an existing source may still contain other works");
    fs.rmdirSync(fixture.source);
    assert.equal(findIntakePersonRelink(fixture.db, { ...video, size: video.size + 1 }, [fixture.root]), null);
    const result = fixture.service.relinkPersonFolder({ personId: "1", sourcePath: fixture.source, targetPath: fixture.target });
    assert.equal(result.ok, true);
    const locations = fixture.db.prepare("SELECT id,path,updated_at FROM person_library_locations WHERE person_id=1").all();
    assert.equal(locations.length, 1, "one person must not retain duplicate registrations after consolidation");
    assert.equal(locations[0].id, 2, "retain the existing target location and its provenance");
    assert.equal(locations[0].path, fixture.target);
    assert.equal(locations[0].updated_at, "target-provenance");
    assert.equal(fixture.db.prepare("SELECT file_path FROM local_files WHERE id=21").get().file_path,
      path.join(fixture.target, "WORK-001", "video.mp4"));
    assert.equal(fixture.db.prepare("SELECT local_path FROM local_works WHERE id=11").get().local_path,
      path.join(fixture.target, "WORK-001"));
  } finally { cleanup(fixture); }
}

console.log("Person folder mutation verification passed.");
