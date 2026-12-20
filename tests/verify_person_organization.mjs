import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import { attachCoreImageStore } from "../src/platform/server/core-image-store.js";
import { createWorkMoveReservationService } from "../src/modules/fanhao/server/works/work-move-reservation-service.js";
import { assertNoIntakeConflict } from "../src/modules/fanhao/server/workflows/intake-catalog.js";
import { createPersonOrganizationService, organizeGroup, reserveOrganizationPaths, releaseOrganizationPaths,
  organizationMetadataSnapshot, reserveOrganizationMetadata,
  organizationFolderName, publicPlan, saveOrganizationPlan, writeOrganizationSidecar, refreshOrganizationCatalogueSnapshot, syncOrganizationMetadata, cleanupOrganizationSidecars, cleanupOrganizationWorkCovers, setOrganizationFolderReleaseDate } from "../src/modules/fanhao/server/people/person-organization-service.js";
import { createVerifiedTempDir } from "./verified-temp-cleanup.mjs";
import { createAdminMaintenanceTaskService } from "../src/modules/fanhao/server/admin/admin-maintenance-task-service.js";

const temporary = createVerifiedTempDir("fanhao-person-organization-");
const root = temporary.tempDir;
const source = path.join(root, "Person");
const dbPath = path.join(root, "fixture.sqlite");
const imageDbPath = path.join(root, "images.sqlite");
const stateDir = path.join(root, "state");
fs.mkdirSync(source);
const db = new DatabaseSync(dbPath);
db.exec(`CREATE TABLE works(id INTEGER PRIMARY KEY,code TEXT,title TEXT,updated_at TEXT,
  raw_text TEXT,fields_json TEXT,release_date TEXT,duration_minutes INTEGER,rating REAL,rating_count INTEGER,director TEXT,
  code_search TEXT,description TEXT,javdb_tags_json TEXT,source TEXT,status TEXT,error TEXT);
  CREATE TABLE work_people(work_id INTEGER,person_id INTEGER,source TEXT,updated_at TEXT);
  CREATE TABLE work_external_refs(work_id INTEGER,provider TEXT,url TEXT,external_key TEXT,source TEXT,created_at TEXT,updated_at TEXT,
    UNIQUE(provider,external_key));
  CREATE TABLE local_works(id INTEGER PRIMARY KEY,work_id INTEGER,local_path TEXT,source_info_path TEXT,updated_at TEXT);
  CREATE TABLE local_files(id INTEGER PRIMARY KEY,local_work_id INTEGER,work_id INTEGER,file_path TEXT,file_type TEXT,relative_path TEXT,updated_at TEXT,name TEXT,size INTEGER,modified_at TEXT);
  CREATE TABLE video_probe_cache(file_path TEXT,updated_at TEXT);
  CREATE TABLE favorites(work_id INTEGER);
  CREATE TABLE progress(work_id INTEGER,position INTEGER);`);
attachCoreImageStore(db, { dbPath: imageDbPath });
createWorkMoveReservationService({ getCoreDb: () => db });
const person = { id: "1", name: "Person", sourcePaths: [source] };
const service = createPersonOrganizationService({ getCoreDb: () => db, resolvePerson: () => person,
  sourcePathToAbsolute: (p) => p, roots: [root], stateDir });
let fileId = 0;
function seed(id, code, title, directory, names) {
  fs.mkdirSync(directory, { recursive: true });
  db.prepare("INSERT INTO works(id,code,title,updated_at,raw_text) VALUES(?,?,?,'',?)")
    .run(id, code, title, `番号: ${code}\n标题: ${title}\n封面: https://c0.jdbstatic.com/covers/synthetic.jpg`);
  db.prepare("INSERT INTO work_people(work_id,person_id) VALUES(?,1)").run(id);
  db.prepare("INSERT INTO local_works VALUES(?,?,?,'','')").run(id, id, directory);
  for (const name of names) {
    const file = path.join(directory, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `synthetic:${name}`);
    const stat = fs.statSync(file);
    db.prepare("INSERT INTO local_files VALUES(?,?,?,?,?,?,'',?,?,?)").run(++fileId, id, id, file,
      name.endsWith(".mp4") ? "video" : name.endsWith(".txt") ? "info" : "image", file, path.basename(file), stat.size, stat.mtime.toISOString());
  }
}

try {
  seed(1, "ABC-123", "ABC-123 Synthetic", source, ["ABC-123-CD1-U.mp4", "ABC-123-CD2 TV 1730.mp4"]);
  seed(2, "DEF-456", "DEF-456 Nested", path.join(source, "Old DEF-456"),
    ["disc/DEF-456.mp4", "cover.jpg", "1def456pl.jpg", "synthetic.jpg", "scene.jpg", "poster.png", "info.txt"]);
  seed(3, "GHI-789", "GHI-789 Conflict", path.join(source, "Old GHI-789"), ["GHI-789.mp4"]);
  fs.mkdirSync(path.join(source, "GHI-789 Conflict"));
  seed(4, "JKL-111", "JKL-111 Pending", path.join(source, "JKL-111"), ["JKL-111.mp4", "download.aria2"]);
  seed(5, "MNO-222", "MNO-222 Mixed", path.join(source, "MNO-222"), ["MNO-222.mp4", "PQR-333.mp4"]);
  seed(7, "TABC-555", "TABC-555 Synthetic 生写真3枚付き", path.join(source, "TABC-555 Synthetic 生写真3枚付き"),
    ["ABC-555 Synthetic.mp4", "h_1681abc555pl.jpg"]);
  seed(8, "TDEF-556", "TDEF-556 Ordinary", path.join(source, "TDEF-556 Ordinary"), ["DEF-556.mp4"]);
  db.prepare("INSERT INTO works(id,code,title,updated_at,release_date) VALUES(9,'ABC-555','ABC-555 Synthetic','','2023-12-28')").run();
  db.prepare("INSERT INTO work_people(work_id,person_id) VALUES(9,1)").run();
  db.prepare("UPDATE works SET release_date = '2024-01-05' WHERE id = 7").run();
  seed(10, "UVW-555", "[A].UVW-555 Marked VR", path.join(source, "UVW-555 [A].UVW-555 Marked VR"), ["UVW-555-1.mp4", "UVW-555-2.mp4", "cover.jpg", "info.txt"]);
  seed(11, "WXY-556", "WXY-556 Plain title", path.join(source, "[A].WXY-556 Legacy"), ["WXY-556.mp4"]);
  seed(12, "XYZ-557", "[A].XYZ-557 Title flag", path.join(source, "XYZ-557 Unmarked"), ["XYZ-557.mp4"]);
  db.prepare("DELETE FROM local_files WHERE file_path = ?").run(path.join(source, "MNO-222", "PQR-333.mp4"));
  fs.writeFileSync(path.join(source, "cover.jpg"), "person-cover");
  fs.writeFileSync(path.join(source, "info.txt"), "person-info");
  db.exec("INSERT INTO favorites VALUES(1);INSERT INTO progress VALUES(1,123)");
  const videoPath = path.join(source, "ABC-123-CD1-U.mp4");
  db.prepare("INSERT INTO video_probe_cache VALUES(?,'')").run(videoPath);
  db.prepare(`INSERT INTO fanhao_images.images(owner_type,owner_id,kind,source_type,local_path)
    VALUES('work',2,'cover','local',?)`).run(path.join(source, "Old DEF-456", "cover.jpg"));
  db.prepare(`INSERT INTO fanhao_images.images(owner_type,owner_id,kind,source_type,local_path)
    VALUES('work',2,'cover','local',?)`).run(path.join(source, "Old DEF-456", "synthetic.jpg"));
  db.prepare(`INSERT INTO fanhao_images.images(owner_type,owner_id,kind,source_type,local_path)
    VALUES('person',99,'portrait','local',?)`).run(path.join(source, "Old DEF-456", "poster.png"));

  assert.equal(organizationFolderName("ABC-123", "ABC-123 Synthetic.mp4"), "ABC-123 Synthetic");
  assert.equal(organizationFolderName("FC2-PPV-1234567", "FC2-1234567 Title"), "FC2-PPV-1234567 Title");
  assert.equal(organizationFolderName("FC2-PPV-1234567", "FC2 PPV 1234567 Title"), "FC2-PPV-1234567 Title");
  assert.equal(organizationFolderName("ABC-123", "A title mentioning ABC-123"), "ABC-123 A title mentioning ABC-123");
  assert.equal(organizationFolderName("TKWA-269", "491TKWA-269.mp4"), "TKWA-269");
  assert.equal(organizationFolderName("UVW-555", "[A].UVW-555 Marked VR"), "[A].UVW-555 Marked VR");
  assert.equal(organizationFolderName("UVW-555", "UVW-555 [A].UVW-555 Marked VR"), "[A].UVW-555 Marked VR");
  assert.equal(organizationFolderName("UVW-555", "[A] UVW-555 Marked VR.mp4"), "[A].UVW-555 Marked VR");
  assert.equal(organizationFolderName("UVW-555", "[A].[A.]UVW-555 [A.]UVW-555 Marked VR"), "[A].UVW-555 Marked VR");
  assert.equal(organizationFolderName("XYZ-557", "[A].XYZ-557 Title flag", "XYZ-557 Unmarked"), "XYZ-557 Title flag");
  const preview = service.preview("1");
  assert.equal(preview.workCount, 6);
  assert.equal(preview.skipped.length, 4);
  assert(preview.groups.some((g) => g.code === "TABC-555"), "explicit bonus edition retains its indexed base video");
  assert(preview.skipped.some((g) => g.code === "TDEF-556"), "a prefix mismatch without edition evidence stays blocked");
  const editionVideo = path.join(source, "TABC-555 Synthetic 生写真3枚付き", "ABC-555 Synthetic.mp4");
  db.prepare("UPDATE local_files SET size = size + 1 WHERE file_path = ?").run(editionVideo);
  assert(service.preview("1").skipped.some((g) => g.code === "TABC-555"), "edition compatibility requires unchanged indexed video identity");
  db.prepare("UPDATE local_files SET size = size - 1 WHERE file_path = ?").run(editionVideo);
  const unindexedEditionVideo = path.join(path.dirname(editionVideo), "ABC-555 extra.mp4");
  fs.writeFileSync(unindexedEditionVideo, "synthetic-unindexed-video");
  assert(service.preview("1").skipped.some((g) => g.code === "TABC-555"), "an unindexed base-code video cannot use edition compatibility");
  fs.unlinkSync(unindexedEditionVideo);
  assert(fs.existsSync(videoPath), "preview never moves files");
  const plan = service.read(preview.id);
  assert.equal(plan.groups.find((g) => g.code === "TABC-555").obsoleteCovers.length, 1, "vendor-prefixed edition cover is recognized");
  assert.equal(path.basename(plan.groups.find((g) => g.workId === 10).target), "[A].UVW-555 Marked VR", "repair the duplicated prefix and preserve A");
  assert.equal(path.basename(plan.groups.find((g) => g.workId === 11).target), "[A].WXY-556 Plain title", "the local marker survives an unmarked database title");
  assert.equal(path.basename(plan.groups.find((g) => g.workId === 12).target), "XYZ-557 Title flag", "a stale database title cannot enable a removed local marker");
  plan.status = "running";
  saveOrganizationPlan(service.planPath(plan.id), plan);
  reserveOrganizationPaths(db, plan);
  assert.throws(() => assertNoIntakeConflict(db, plan.groups[0].target, 1), /人物目录正在重新整理/);
  assert.throws(() => db.prepare("UPDATE local_works SET updated_at = 'other' WHERE id = 1").run(), /reserved/);
  assert.throws(() => service.assertIdle("1"), /尚未完成/);
  for (const group of plan.groups) await organizeGroup(db, group, plan, service.planPath(plan.id));
  assert.equal(publicPlan(plan).moveCount, 0, "a metadata retry does not report completed directory moves as pending");
  const target = path.join(source, "ABC-123 Synthetic");
  assert.equal(fs.readFileSync(path.join(target, "ABC-123-CD1-U.mp4"), "utf8"), "synthetic:ABC-123-CD1-U.mp4");
  assert.equal(fs.readFileSync(path.join(target, "ABC-123-CD2 TV 1730.mp4"), "utf8"), "synthetic:ABC-123-CD2 TV 1730.mp4");
  assert.equal(db.prepare("SELECT file_path FROM video_probe_cache").get().file_path, path.join(target, "ABC-123-CD1-U.mp4"));
  assert.equal(db.prepare("SELECT local_path FROM fanhao_images.images").get().local_path, path.join(source, "DEF-456 Nested", "cover.jpg"));
  assert(fs.existsSync(path.join(source, "DEF-456 Nested", "disc", "DEF-456.mp4")));
  const markedTarget = path.join(source, "[A].UVW-555 Marked VR");
  assert.equal(db.prepare("SELECT local_path FROM local_works WHERE id = 10").get().local_path, markedTarget);
  assert.equal(db.prepare("SELECT count(*) n FROM local_files WHERE local_work_id = 10 AND file_path LIKE ?").get(`${markedTarget}%`).n, 4, "all multipart video and sidecar paths follow the corrected marked directory");
  assert.equal(fs.readFileSync(path.join(markedTarget, "UVW-555-2.mp4"), "utf8"), "synthetic:UVW-555-2.mp4");
  assert.equal(fs.readFileSync(path.join(source, "cover.jpg"), "utf8"), "person-cover");
  assert.equal(fs.readFileSync(path.join(source, "info.txt"), "utf8"), "person-info");
  assert.equal(db.prepare("SELECT work_id FROM favorites").get().work_id, 1);
  assert.equal(db.prepare("SELECT position FROM progress").get().position, 123);
  // A crash after commit but before marking the group done must be safe to replay.
  plan.groups[0].done = false;
  await organizeGroup(db, plan.groups[0], plan, service.planPath(plan.id));
  releaseOrganizationPaths(db, plan);
  const group = plan.groups[1], info = path.join(group.target, "info.txt");
  writeOrganizationSidecar(group, info, "fresh-info");
  assert.equal(fs.readFileSync(info, "utf8"), "fresh-info");
  writeOrganizationSidecar(group, info, "second-info");
  assert(!fs.existsSync(path.join(root, "backups")), "no backup requested or created");
  assert.throws(() => writeOrganizationSidecar(group, path.join(root, "escape.txt"), "bad"), /根目录/);
  plan.refreshMetadata = true;
  assert.equal(cleanupOrganizationSidecars(db, plan).removed.length, 0, "failed metadata retains obsolete files");
  assert.equal(cleanupOrganizationWorkCovers(db, group, plan).removed.length, 0, "failed cover download retains old covers");
  for (const g of plan.groups) g.metadataDone = true;
  writeOrganizationSidecar(group, path.join(group.target, "cover.jpg"), "fresh-cover");
  const covers = cleanupOrganizationWorkCovers(db, group, plan);
  assert.equal(covers.removed.length, 2, "old catalogue filename and stored cover URL basename are removed");
  assert.equal(covers.retained.length, 1, "a portrait reference protects the file");
  assert(fs.existsSync(path.join(group.target, "scene.jpg")), "samples remain untouched");
  assert.equal(db.prepare("SELECT count(*) n FROM local_files WHERE file_path LIKE '%synthetic.jpg'").get().n, 0);
  assert.equal(db.prepare("SELECT local_path FROM fanhao_images.images WHERE owner_type='work' AND owner_id=2 ORDER BY id DESC LIMIT 1").get().local_path, path.join(group.target, "cover.jpg"));
  assert.equal(cleanupOrganizationWorkCovers(db, group, plan).removed.length, 0, "cover cleanup is idempotent");
  const editionGroup = plan.groups.find((g) => g.workId === 7);
  writeOrganizationSidecar(editionGroup, path.join(editionGroup.target, "cover.jpg"), "fresh-edition-cover");
  assert.equal(cleanupOrganizationWorkCovers(db, editionGroup, plan).removed.length, 1, "vendor-prefixed base cover is cleaned after the edition cover succeeds");
  assert.equal(publicPlan(plan).obsoleteCoverCount, 1, "retry preview excludes removed covers and retains the protected existing portrait");
  group.releaseDate = "2023-10-27";
  const video = path.join(group.target, "disc", "DEF-456.mp4"), videoMtime = fs.statSync(video).mtimeMs;
  assert.equal(setOrganizationFolderReleaseDate(group), true);
  assert.equal(fs.statSync(group.target).mtimeMs, new Date("2023-10-27T00:00:00").getTime());
  assert.equal(fs.statSync(video).mtimeMs, videoMtime, "only the folder date changes");
  for (const invalid of ["", "2023-02-30"]) {
    group.releaseDate = invalid;
    assert.equal(setOrganizationFolderReleaseDate(group), false);
    assert.equal(fs.statSync(group.target).mtimeMs, new Date("2023-10-27T00:00:00").getTime());
  }
  const cleanup = cleanupOrganizationSidecars(db, plan);
  assert.equal(cleanup.removed.length, 2);
  assert(!fs.existsSync(path.join(source, "cover.jpg")));
  plan.status = "done";
  saveOrganizationPlan(service.planPath(plan.id), plan);
  assert.equal(service.preview("1").groups.find((g) => g.code === "UVW-555").target, markedTarget, "repeated organization keeps one marker and one code");

  // Check both pre-preview conflict and drift after a valid preview.
  seed(6, "STU-444", "STU-444 Drift", source, ["STU-444.mp4"]);
  const driftPlan = service.read(service.preview("1").id);
  const driftGroup = driftPlan.groups.find((g) => g.workId === 6);
  fs.appendFileSync(path.join(source, "STU-444.mp4"), "changed");
  reserveOrganizationPaths(db, driftPlan);
  await assert.rejects(organizeGroup(db, driftGroup, driftPlan, service.planPath(driftPlan.id)), /发生变化/);
  assert(fs.existsSync(path.join(source, "STU-444.mp4")));
  assert.equal(db.prepare("SELECT local_path FROM local_works WHERE id = 6").get().local_path, source);
  releaseOrganizationPaths(db, driftPlan);

  // Exercise the actual task executable against the same isolated database.
  const cliPlan = service.read(service.preview("1").id);
  cliPlan.refreshMetadata = false;
  saveOrganizationPlan(service.planPath(cliPlan.id), cliPlan);
  const child = spawnSync(process.execPath, ["tools/organize_person_library.mjs", "--plan", service.planPath(cliPlan.id),
    "--db", dbPath, "--image-db", imageDbPath], { encoding: "utf8" });
  assert.equal(child.status, 0, child.stdout + child.stderr);
  assert.equal(service.read(cliPlan.id).status, "done");
  assert.equal(db.prepare("SELECT work_id FROM local_works WHERE id = 7").get().work_id, 7, "edition binding is preserved");
  assert.equal(db.prepare("SELECT count(*) n FROM works WHERE id IN (7,9)").get().n, 2, "ordinary and bonus catalogue entries remain separate");
  assert.equal(fs.statSync(editionGroup.target).mtimeMs, new Date("2024-01-05T00:00:00").getTime(), "the bound edition's release date is used");
  assert.equal(db.prepare("SELECT count(*) n FROM work_move_path_reservations WHERE released_at = ''").get().n, 0);
  reserveOrganizationPaths(db, cliPlan);
  assert.throws(() => db.prepare("UPDATE local_works SET updated_at='other' WHERE id=1").run(), /reserved/, "metadata-only retries reacquire the path reservation");
  releaseOrganizationPaths(db, cliPlan);
  const afterMoves = service.read(cliPlan.id);
  const [first, second, third, fourth] = afterMoves.groups;
  const beforeFetch = organizationMetadataSnapshot(db, first);
  assert.doesNotThrow(() => assertNoIntakeConflict(db, first.target, first.workId));
  reserveOrganizationMetadata(db, afterMoves, first, beforeFetch);
  assert.throws(() => assertNoIntakeConflict(db, first.target, first.workId), /正在写入该作品/);
  assert.doesNotThrow(() => assertNoIntakeConflict(db, second.target, second.workId));
  assert.throws(() => db.prepare("UPDATE local_works SET updated_at='other' WHERE id=?").run(first.localWorkId), /reserved/);
  releaseOrganizationPaths(db, afterMoves);
  db.exec(`CREATE TABLE media_intake_jobs(id TEXT PRIMARY KEY,plan_json TEXT,state TEXT,owner TEXT);
    CREATE TABLE media_intake_queue(job_id TEXT PRIMARY KEY);`);
  db.prepare("INSERT INTO media_intake_jobs VALUES('busy',?,'prepared','')").run(JSON.stringify({ folder: first.target, workId: first.workId }));
  db.exec("INSERT INTO media_intake_queue VALUES('busy')");
  assert.throws(() => reserveOrganizationMetadata(db, afterMoves, first, beforeFetch), /排队的入库任务/);
  db.exec("DELETE FROM media_intake_queue; UPDATE media_intake_jobs SET state='working',owner='fixture'");
  assert.throws(() => reserveOrganizationMetadata(db, afterMoves, first, beforeFetch), /入库任务/);
  db.exec("UPDATE media_intake_jobs SET state='completed',owner=''");
  db.prepare("UPDATE local_works SET local_path=? WHERE id=?").run(second.target, first.localWorkId);
  assert.throws(() => reserveOrganizationMetadata(db, afterMoves, first, beforeFetch), /归属已改变/);
  db.prepare("UPDATE local_works SET local_path=? WHERE id=?").run(first.target, first.localWorkId);
  for (const schema of ["main", "fanhao_images"]) {
    assert.equal(db.prepare(`SELECT count(*) n FROM ${schema}.work_move_path_reservations WHERE released_at=''`).get().n, 0);
  }

  // Run the actual CLI with a synthetic network process in an isolated cwd.
  // It must see no locks and cannot overwrite an edit made during the fetch.
  const mockTools = path.join(root, "tools");
  fs.mkdirSync(mockTools);
  fs.writeFileSync(path.join(mockTools, "fetch_person_organization_metadata.py"), `
import json, sqlite3, sys
from pathlib import Path
plan = json.loads(Path(sys.argv[sys.argv.index("--plan")+1]).read_text(encoding="utf-8"))
out = Path(sys.argv[sys.argv.index("--output")+1])
for file in ("fixture.sqlite", "images.sqlite"):
    with sqlite3.connect(file) as conn:
        assert not conn.execute("SELECT 1 FROM work_move_path_reservations WHERE released_at=''").fetchone()
for i, group in enumerate(plan["groups"]):
    if group["metadataDone"]:
        continue
    target = Path(group["target"])
    if i == 0:
        (target / "info.txt").write_text("concurrent edit", encoding="utf-8")
    result = {"skipped": True} if i == 3 else dict(group["metadata"], metadataError="", coverError="")
    if i == 1:
        result["detailUrl"] = "https://javdb.com/v/foreign"
    (out / (str(group["localWorkId"]) + ".json")).write_text(json.dumps(result), encoding="utf-8")
    (out / (str(group["localWorkId"]) + ".jpg")).write_bytes(b"synthetic download")
`);
  const retryFile = path.join(root, "retry.json");
  db.prepare("INSERT INTO work_external_refs(work_id,provider,external_key) VALUES(9,'javdb-video','foreign')").run();
  const retry = { ...afterMoves, refreshMetadata: true, metadataVersion: 2, groups: [first, fourth, second, third] };
  saveOrganizationPlan(retryFile, retry);
  const runRetry = () => spawnSync(process.execPath, [path.resolve("tools/organize_person_library.mjs"), "--plan", retryFile,
    "--db", dbPath, "--image-db", imageDbPath], { cwd: root, encoding: "utf8" });
  const partialRetry = runRetry();
  assert.equal(partialRetry.status, 1, partialRetry.stdout + partialRetry.stderr);
  assert.match(partialRetry.stdout, /下载期间作品目录或资料已改变/);
  assert.match(partialRetry.stdout, /详情已关联其他作品/);
  assert.match(partialRetry.stdout, /暂停剩余 1 部/);
  assert.equal(fs.readFileSync(path.join(first.target, "info.txt"), "utf8"), "concurrent edit");
  assert.equal(fs.readFileSync(path.join(second.target, "cover.jpg"), "utf8"), "synthetic download");
  assert.deepEqual(JSON.parse(fs.readFileSync(retryFile, "utf8")).groups.map((g) => g.metadataDone), [false, false, true, false]);
  assert.doesNotThrow(() => assertNoIntakeConflict(db, second.target, second.workId));

  // Only an unbound, exact catalogue duplicate may supply descriptive facts.
  const detailUrl = "https://javdb.com/v/catalogue";
  const imageUrl = "https://c0.jdbstatic.com/covers/synthetic.jpg";
  const title = db.prepare("SELECT title FROM works WHERE id=?").get(fourth.workId).title;
  const rawText = `番号: ${fourth.code}\n标题: ${title}\n日期: 2024-01-02\n时长: 117 分钟\n封面: ${imageUrl}\nJavDB: ${detailUrl}\n评分: 4.6`;
  const exactMeta = { rawText, detailUrl, imageUrl };
  db.prepare("UPDATE works SET release_date='2024-01-02',duration_minutes=117 WHERE id=?").run(fourth.workId);
  db.prepare("INSERT INTO works(id,code,title,release_date) VALUES(999,?,?,'2024-01-02')").run(fourth.code, title);
  db.prepare(`INSERT INTO work_external_refs(work_id,provider,external_key,url,source)
    VALUES(999,'javdb-video','catalogue',?,'actor_movies')`).run(detailUrl);
  const syncCopy = (meta) => syncOrganizationMetadata(db, fourth, retry, meta, Buffer.from("fresh local cover"));
  assert.throws(() => syncCopy({ ...exactMeta, rawText: rawText.replace("117 分钟", "116 分钟") }), /已关联其他作品/);
  assert.throws(() => syncCopy({ ...exactMeta, imageUrl: "https://c0.jdbstatic.com/covers/unrelated.jpg" }), /已关联其他作品/);
  db.prepare("INSERT INTO local_works VALUES(999,999,?,'','')").run(path.join(root, "other edition"));
  assert.throws(() => syncCopy(exactMeta), /已关联其他作品/);
  db.exec("DELETE FROM local_works WHERE id=999");
  syncCopy(exactMeta);
  assert.equal(db.prepare("SELECT work_id FROM work_external_refs WHERE external_key='catalogue'").get().work_id, 999);
  assert.equal(db.prepare("SELECT count(*) n FROM work_external_refs WHERE work_id=?").get(fourth.workId).n, 0);
  assert.equal(db.prepare("SELECT rating FROM works WHERE id=?").get(fourth.workId).rating, 4.6);
  assert(!fs.readFileSync(path.join(fourth.target, "info.txt"), "utf8").includes(detailUrl));
  // The real completion hook must contain reload/read failures and refuse false success.
  let captured, reloads = 0, syncs = 0, readFailure = false;
  const maintenance = createAdminMaintenanceTaskService({
    resolveLibraryPersonByPublicId: () => person, nodeCommand: process.execPath, coreDbPath: dbPath, coreImageDbPath: imageDbPath,
    personOrganizationService: { ...service, read: (id) => { if (readFailure) throw new Error("fixture read failure"); return service.read(id); } },
    adminTaskService: { list: () => [], publicTask: (task) => task, startProcessTask: (options) => { captured = options; return { id: "fixture", logs: [] }; } },
    setLocalWorkCachesDirty: () => {}, clearSearchSourceCaches: () => {}, setWorkInfoCache: () => {},
    refreshLibrary: () => { reloads++; return {}; }, syncPersonLocal: () => { syncs++; return {}; }
  });
  Object.assign(cliPlan, service.read(cliPlan.id));
  cliPlan.status = "preview";
  saveOrganizationPlan(service.planPath(cliPlan.id), cliPlan);
  maintenance.organizePersonPayload({ personId: "1", planId: cliPlan.id, refreshMetadata: false });
  const completed = { status: "done", logs: [] };
  captured.onStdout(completed, "PERSON_ORGANIZATION_PATHS_");
  captured.onStdout(completed, "SYNCED\n");
  assert.equal(reloads, 1, "split stdout marker reloads paths before metadata finishes");
  captured.onDone(completed);
  assert.equal(syncs, 1);
  db.exec("UPDATE media_intake_jobs SET state='working',owner='fixture'");
  const activeIntake = { status: "done", logs: [] };
  captured.onDone(activeIntake);
  assert.equal(activeIntake.status, "error");
  assert.match(activeIntake.logs.at(-1), /入库任务/);
  assert.equal(syncs, 1, "do not recreate local file ids while another job owns them");
  db.exec("UPDATE media_intake_jobs SET state='completed',owner=''");
  readFailure = true;
  assert.doesNotThrow(() => captured.onDone(completed));
  assert.equal(completed.status, "error");
  assert(completed.logs.some((line) => line.includes("fixture read failure")));
  readFailure = false;
  const failedPlan = service.read(cliPlan.id);
  failedPlan.status = "error";
  failedPlan.refreshMetadata = true;
  failedPlan.groups[0].metadataDone = false;
  saveOrganizationPlan(service.planPath(failedPlan.id), failedPlan);
  const partial = { status: "error", logs: [] };
  captured.onDone(partial);
  assert.equal(partial.status, "error");
  assert(!partial.logs.includes("目录、封面、info 与本地索引已同步"), "metadata failures cannot announce full success");

  const freshGroup = failedPlan.groups[0];
  const freshMeta = { rawText: `番号: ${freshGroup.code}\n标题: ${freshGroup.code} Fresh title\n日期: 2026-10-16\n评分: 4.8分, 由123人评价`,
    detailUrl: "https://javdb.com/v/fixture123", imageUrl: "https://c0.jdbstatic.com/covers/fresh.jpg", metadataError: "", coverError: "" };
  db.prepare("DELETE FROM fanhao_images.images WHERE owner_type='work' AND owner_id=?").run(freshGroup.workId);
  db.prepare("UPDATE works SET source='actor_movies',rating=3,description='Keep local notes' WHERE id=?").run(freshGroup.workId);
  syncOrganizationMetadata(db, freshGroup, failedPlan, freshMeta, Buffer.from("fresh-fixture-cover"));
  syncOrganizationMetadata(db, freshGroup, failedPlan, freshMeta, Buffer.from("fresh-fixture-cover"));
  const refreshed = db.prepare("SELECT * FROM works WHERE id=?").get(freshGroup.workId);
  assert.equal(refreshed.title, `${freshGroup.code} Fresh title`, "explicit refresh replaces existing external metadata");
  assert.equal(refreshed.rating, 4.8);
  assert.equal(refreshed.rating_count, 123);
  assert.equal(refreshed.description, "Keep local notes", "missing fetched fields preserve existing values");
  assert.equal(freshGroup.releaseDate, "2026-10-16");
  assert.equal(db.prepare("SELECT count(*) n FROM fanhao_images.images WHERE owner_type='work' AND owner_id=?").get(freshGroup.workId).n, 1, "first missing cover is registered and replay is idempotent");
  assert.equal(db.prepare("SELECT work_id FROM work_external_refs WHERE external_key='fixture123'").get().work_id, freshGroup.workId);
  const infoBeforeFailure = fs.readFileSync(path.join(freshGroup.target, "info.txt"), "utf8");
  syncOrganizationMetadata(db, freshGroup, failedPlan, { ...freshMeta, rawText: "bad response", metadataError: "network failed" });
  assert.equal(fs.readFileSync(path.join(freshGroup.target, "info.txt"), "utf8"), infoBeforeFailure);
  assert.throws(() => syncOrganizationMetadata(db, freshGroup, failedPlan, { ...freshMeta, rawText: "番号: ZZZ-999\n标题: Wrong" }), /番号/);
  db.prepare("INSERT INTO work_external_refs(work_id,provider,external_key) VALUES(9,'javdb-video','otherWork')").run();
  assert.throws(() => syncOrganizationMetadata(db, freshGroup, failedPlan, { ...freshMeta, detailUrl: "https://javdb.com/v/otherWork" }), /其他作品/);
  failedPlan.actorRefreshDone = true;
  failedPlan.actorRefreshStartedAt = "2026-10-17T10:00:00Z";
  db.prepare("UPDATE work_people SET source='actor_movies',updated_at='2026-10-17T18:00:01+08:00' WHERE work_id=?").run(freshGroup.workId);
  db.prepare("UPDATE works SET rating=4.9 WHERE id=?").run(freshGroup.workId);
  refreshOrganizationCatalogueSnapshot(db, failedPlan);
  assert.equal(freshGroup.catalogueRefreshed, true, "actor-card freshness compares timestamps across timezone formats");
  assert(freshGroup.metadata.rawText.includes("4.9"), "fresh DB facts replace a preview snapshot before sidecars are written");
  assert(failedPlan.groups.some((group) => !group.catalogueRefreshed), "unrefreshed works still require an exact lookup");
  assert.equal(db.prepare("SELECT work_id FROM favorites").get().work_id, 1);
  assert.equal(db.prepare("SELECT position FROM progress").get().position, 123);
  // A final rescan may discover a local record after the original plan was made.
  failedPlan.groups[1].metadataDone = true;
  saveOrganizationPlan(service.planPath(failedPlan.id), failedPlan);
  const savedGroup = JSON.stringify(failedPlan.groups[1]);
  const discoveredFolder = path.join(source, "NMSL-033 Synthetic tapestry set");
  seed(13, "NMSL-033", "NMSL-033 Synthetic tapestry set", discoveredFolder,
    ["NMSL-033.restored.mp4", "info.txt", "synthetic-cover.jpg"]);
  const resumed = service.preview("1");
  assert.equal(resumed.id, failedPlan.id, "metadata retry retains its existing plan identity");
  const resumedPlan = service.read(resumed.id);
  assert.equal(resumedPlan.groups.length, failedPlan.groups.length + 1);
  assert.equal(resumedPlan.groups.find((group) => group.code === "NMSL-033").items.filter((item) => item.source.endsWith(".mp4")).length, 1,
    "a restored video in a newly indexed directory participates in the retry");
  assert.equal(JSON.stringify(resumedPlan.groups[1]), savedGroup, "already completed work and metadata checkpoints are preserved");
  assert(fs.existsSync(path.join(discoveredFolder, "NMSL-033.restored.mp4")), "preview only registers the proposal");
  assert.equal(service.preview("1").groups.filter((group) => group.code === "NMSL-033").length, 1, "reopening preview does not append a duplicate");
  seed(14, "NEW-014", "NEW-014 Synthetic", path.join(source, "NEW-014 Synthetic"), ["NEW-014.mp4"]);
  assert(!service.preview("1").groups.some((group) => group.code === "NEW-014"), "an unfinished path plan is resumed intact before another rescan");

  const order = [];
  let pendingPaths = null;
  const previewMaintenance = createAdminMaintenanceTaskService({
    resolveLibraryPersonByPublicId: () => person,
    adminTaskService: { list: () => [] },
    personOrganizationService: { pending: () => pendingPaths, preview: () => { order.push("preview"); return {}; } },
    syncPersonLocal: () => { order.push("scan"); return {}; }
  });
  previewMaintenance.organizePersonPayload({ personId: "1", preview: true });
  assert.deepEqual(order.splice(0), ["scan", "preview"], "persist the local scan before creating a plan");
  pendingPaths = { status: "error", groups: [{ done: true }] };
  previewMaintenance.organizePersonPayload({ personId: "1", preview: true });
  assert.deepEqual(order.splice(0), ["scan", "preview"], "metadata-only retries can discover newly indexed works");
  pendingPaths.groups[0].done = false;
  previewMaintenance.organizePersonPayload({ personId: "1", preview: true });
  assert.deepEqual(order, ["preview"], "do not rescan while interrupted path work remains");

  const sharedPersonPath = path.join(root, "Shared owner fixtures étage");
  const sharedWorkPath = path.join(sharedPersonPath, "Old folder");
  const sharedService = createPersonOrganizationService({ getCoreDb: () => db,
    resolvePerson: () => ({ ...person, sourcePaths: [sharedPersonPath] }), sourcePathToAbsolute: (p) => p,
    roots: [root], stateDir: path.join(root, "shared-owner-state") });
  const localIndex = () => ({
    works: db.prepare("SELECT * FROM local_works ORDER BY id").all(),
    files: db.prepare("SELECT * FROM local_files ORDER BY id").all()
  });
  async function assertRejectedOrganization(planId, code, conflict) {
    const stored = sharedService.read(planId);
    const group = stored.groups.find((entry) => entry.code === code);
    const file = sharedService.planPath(planId);
    reserveOrganizationPaths(db, stored);
    try {
      const before = localIndex();
      const journal = fs.readFileSync(file, "utf8");
      const files = fs.readdirSync(sharedPersonPath, { recursive: true }).sort();
      const sources = group.items.map((item) => fs.readFileSync(item.source, "utf8"));
      await assert.rejects(organizeGroup(db, group, stored, file), { statusCode: 409, message: conflict });
      assert.deepEqual(localIndex(), before);
      assert.equal(fs.readFileSync(file, "utf8"), journal);
      assert.deepEqual(fs.readdirSync(sharedPersonPath, { recursive: true }).sort(), files);
      assert.deepEqual(group.items.map((item) => fs.readFileSync(item.source, "utf8")), sources);
      assert(!fs.existsSync(group.target));
    } finally {
      releaseOrganizationPaths(db, stored);
    }
  }
  seed(90, "SHR-900", "SHR-900 Synthetic A", sharedWorkPath, ["intro scene.mp4"]);
  const olderPlan = sharedService.preview("1");
  assert(olderPlan.groups.some((entry) => entry.code === "SHR-900"), "a single owner can organize its folder");
  seed(91, "SHR-901", "SHR-901 Synthetic B", sharedWorkPath, ["closing scene.mp4"]);
  const beforeSharedPreview = localIndex();
  const sharedPreview = sharedService.preview("1");
  assert.deepEqual(sharedPreview.groups, [], "neither owner may organize the shared folder");
  assert.deepEqual(sharedPreview.skipped.map((entry) => entry.code), ["SHR-900", "SHR-901"]);
  assert(sharedPreview.skipped.every((entry) => /目录与其他本地作品共用/.test(entry.reason)));
  assert.deepEqual(localIndex(), beforeSharedPreview);
  await assertRejectedOrganization(olderPlan.id, "SHR-900", /目录与其他本地作品共用/);
  assert.equal(fs.readFileSync(path.join(sharedWorkPath, "closing scene.mp4"), "utf8"), "synthetic:closing scene.mp4");

  seed(92, "LSE-920", "LSE-920 Synthetic A", sharedPersonPath, ["LSE-920.mp4", "LSE-920.txt"]);
  seed(93, "LSE-921", "LSE-921 Synthetic B", sharedPersonPath, ["LSE-921.mp4"]);
  const loosePreview = sharedService.preview("1");
  assert.deepEqual(loosePreview.groups.map((entry) => entry.code), ["LSE-920", "LSE-921"], "independent loose works may share the person root");
  const looseItem = sharedService.read(loosePreview.id).groups[0].items[0];
  for (const affectedPath of [looseItem.source, looseItem.target]) {
    // Another catalogue entry can claim a video via an equivalent path spelling
    // without a local-work binding.
    const foreignId = ++fileId;
    const alias = `${path.dirname(affectedPath)}/spelling/../${path.basename(affectedPath)}`.replaceAll("\\", "/").toUpperCase();
    db.prepare("INSERT INTO local_files(id,local_work_id,work_id,file_path,file_type) VALUES(?,NULL,91,?,'video')")
      .run(foreignId, alias);
    const fileConflict = sharedService.preview("1");
    assert.deepEqual(fileConflict.groups.map((entry) => entry.code), ["LSE-921"]);
    assert(fileConflict.skipped.some((entry) => entry.code === "LSE-920" && /文件路径已被其他作品引用/.test(entry.reason)));
    await assertRejectedOrganization(loosePreview.id, "LSE-920", /文件路径已被其他作品引用/);
    db.prepare("DELETE FROM local_files WHERE id = ?").run(foreignId);
  }
  const infoReference = db.prepare("UPDATE local_works SET source_info_path = ? WHERE id = 91");
  infoReference.run(path.join(sharedPersonPath, "LSE-920.txt"));
  await assertRejectedOrganization(loosePreview.id, "LSE-920", /文件路径已被其他作品引用/);
  infoReference.run("");
  const looseTarget = path.dirname(looseItem.target);
  db.prepare("INSERT INTO local_works(id,work_id,local_path) VALUES(94,91,?)").run(`${looseTarget}/./nested`.toUpperCase());
  assert(sharedService.preview("1").skipped.some((entry) => entry.code === "LSE-920" && /目录与其他本地作品共用/.test(entry.reason)));
  await assertRejectedOrganization(loosePreview.id, "LSE-920", /目录与其他本地作品共用/);
  db.prepare("UPDATE local_works SET local_path = ? WHERE id = 94").run(`${looseTarget} nearby`);
  assert(sharedService.preview("1").groups.some((entry) => entry.code === "LSE-920"), "a common path prefix alone is no conflict");

  console.log("person-organization: preview, multipart, nested folders, shared ownership, incomplete downloads, mixed codes, path reservations, replay, drift, no-backup replacement, safe obsolete cleanup, identities and real task executable passed (synthetic files only)");
} finally { db.close(); temporary.cleanup(); }
