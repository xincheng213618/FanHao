import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { Worker } from "node:worker_threads";
import { chromium } from "playwright-core";
import { createStaticFileServer } from "../src/platform/server/static-files.js";
import { readJsonBody } from "../src/platform/server/request-io.js";
import { sendJson, notFound } from "../src/platform/server/responses.js";
import { createFrameOrderRuntime } from "../src/modules/fanhao/server/frame-order/runtime.js";
import { libraryRefreshStatus, markLibraryRefresh } from "../src/modules/fanhao/server/library/refresh-receipts.js";
import { inspect } from "../src/modules/fanhao/server/frame-order/probe.js";
import { driveOf, initStore, openStore, signature } from "../src/modules/fanhao/server/frame-order/store.js";
import { deleteDamaged, deletionLog } from "../src/modules/fanhao/server/frame-order/deletions.js";
import { missingIndex } from "../src/modules/fanhao/server/frame-order/unplayable.js";
import { replaceVerified } from "../src/modules/fanhao/server/frame-order/replace.js";
import { canRetryCopy, createRepairQueue } from "../src/modules/fanhao/server/frame-order/retry.js";
import { MEDIA_HASH_MISMATCH } from "../src/modules/fanhao/server/frame-order/mp4.js";
import { retryGroups } from "../public/modules/fanhao/frame-order/repair-retry.js";

const ffprobe = process.env.FFPROBE_PATH || "ffprobe";
const options = { windowsHide: true, timeout: 45000 };
test("batch retry paginates eligible failures, excluding active copies, duplicate files and unrelated errors", async () => {
  const scan = {kind:"scan",state:"done",id:1,folder:"test"};
  const repair = {kind:"repair",state:"done",id:2,parent:1};
  const row = {id:11,eligible:1,state:"risk",bytes:12,file:"a",repairError:MEDIA_HASH_MISMATCH};
  const pages = [];
  const groups = await retryGroups([scan,repair,{...repair,id:3}],async (parent,page) => {
    pages.push([parent,page]);
    return {total:51,rows:page ? [{...row,id:12,file:"b",repairError:"帧时长变化较大，跳过可变帧率文件"}] : [
      row,row,{...row,file:"c",repair:"pending"},{...row,file:"d",eligible:0},
      {...row,file:"e",repairError:"同名副本已存在，未覆盖"},{...row,file:"f",repairError:null},
      {...row,file:"g",repairError:"ENOENT: no such file or directory, lstat 'example'"}
    ]};
  });
  assert.deepEqual(pages,[[1,0],[1,1]]);
  assert.deepEqual(groups,[{parent:1,folder:"test",ids:[11,12],bytes:24,counts:{"副本":1,"帧时长":1}}]);
});

test("timeouts, I/O errors and text in a path cannot authorize cleanup", () => {
  const stderr = "[mov,mp4,m4a,3gp,3g2,mj2 @ 123] moov atom not found\r\n";
  assert(missingIndex({status:1,stderr:Buffer.from(stderr)}));
  assert(!missingIndex({code:1,stderr:stderr+"Input/output error"}));
  assert(!missingIndex({code:1,stderr,killed:true}));
  assert(!missingIndex({code:"ETIMEDOUT",stderr}));
  assert(!missingIndex({status:1,stderr:"C:\\moov atom not found.mp4: Invalid data"}));
});

test("a failed WAL setup closes the unpublished queue handle", t => {
  const setup = t.mock.method(DatabaseSync.prototype, "exec", () => { throw new Error("WAL fixture"); });
  assert.throws(() => openStore(":memory:"), /WAL fixture/);
  assert.equal(setup.mock.calls[0].this.isOpen, false);
});

test("a failed queue startup closes its handle and retries recovery on the next request", async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "frame-order-startup-"));
  const dbFile = path.join(root, "queue.sqlite"), seed = new DatabaseSync(dbFile);
  const app = createFrameOrderRuntime({ roots:[root], dbFile, requireLocalAdmin:()=>true,
    sendJson:(res,status,value)=>Object.assign(res,{status,value}) });
  t.after(async () => {
    await app.stop();
    seed.close();
    for (const file of [dbFile, dbFile+"-wal", dbFile+"-shm"]) if (fs.existsSync(file)) fs.unlinkSync(file);
    fs.rmdirSync(root);
  });
  seed.exec("PRAGMA journal_mode=WAL");
  initStore(seed);
  const id = seed.prepare("INSERT INTO jobs(kind,root,folder,drive,only4k,quick,created,state) VALUES('scan',?,?,'test',0,0,1,'running')")
    .run(root,root).lastInsertRowid;
  seed.exec(`CREATE TRIGGER startup_failure BEFORE UPDATE ON jobs
    WHEN NEW.state='paused' BEGIN SELECT RAISE(ABORT,'fixture startup failure'); END; BEGIN`);
  markLibraryRefresh(seed, "frame-order", id);
  seed.exec("COMMIT");

  async function get() {
    const res = {};
    await app.routeApi({method:"GET"},res,new URL("http://fixture/api/fanhao/frame-order"));
    return res;
  }
  const close = t.mock.method(DatabaseSync.prototype, "close");
  const first = await get();
  assert.equal(first.status, 503);
  assert.equal(close.mock.callCount(), 1, "the failed queue connection must be closed before returning");
  assert.equal(close.mock.calls[0].this.isOpen, false);
  close.mock.restore();
  seed.exec("DROP TRIGGER startup_failure");
  const next = await get();
  assert.equal(next.status, 200);
  assert.equal(next.value.jobs[0].state, "paused", "a job left running before a restart has no live Worker");
  assert.equal(next.value.libraryRefresh.state, "pending");
  assert.equal(next.value.libraryRefresh.reference, String(id));
});

test("scan cleanup rechecks damage and records only confirmed, indexed, inactive files", async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(),"frame-auto-clean-"));
  const dbFile = path.join(root,"queue.sqlite"), corePath = path.join(root,"core.sqlite");
  const media = path.join(root,"media");
  fs.mkdirSync(media);
  const core = new DatabaseSync(corePath);
  core.exec(`CREATE TABLE works(id INTEGER PRIMARY KEY,code TEXT,updated_at TEXT);
    CREATE TABLE local_works(id INTEGER PRIMARY KEY,work_id INTEGER,local_path TEXT);
    CREATE TABLE local_files(id INTEGER PRIMARY KEY,work_id INTEGER,local_work_id INTEGER,file_path TEXT,file_type TEXT,size INTEGER);
    CREATE TABLE video_probe_cache(file_path TEXT);`);
  const damaged = path.join(media,"damaged.mp4"), empty = path.join(media,"empty.mp4");
  const active = path.join(media,"active.mp4"), recent = path.join(media,"recent.mp4");
  const playable = path.join(media,"playable.mp4"), normal = path.join(media,"normal.mp4");
  const files = [damaged, empty, active, recent, playable, normal];
  let refreshed=0, app, failure="null", connected=true;
  const runtime = () => createFrameOrderRuntime({roots:[media],dbFile,corePath,getCoreDb:()=>connected ? core : null,ffprobePath:ffprobe,
    ffmpegPath:process.env.FFMPEG_PATH || "ffmpeg", requireLocalAdmin:()=>true,readJsonBody:req=>req.body,
    sendJson:(res,status,value)=>Object.assign(res,{status,value}),onIndexChanged:()=>{
      refreshed++;
      if (failure==="throw") throw new Error("fixture_private_reload");
      if (failure==="null") return null;
    }});
  t.after(async () => {
    await app?.stop();
    core.close();
    for (const file of [...files,active+".aria2",playable+".original",corePath,dbFile,dbFile+"-wal",dbFile+"-shm"]) {
      if (fs.existsSync(file)) fs.unlinkSync(file);
    }
    fs.rmdirSync(media); fs.rmdirSync(root);
  });
  const original = movie(playable,false);
  const good = fs.readFileSync(playable+".original");
  fs.writeFileSync(normal,good);
  for (const file of [damaged,active,recent]) fs.writeFileSync(file,good.subarray(0,32));
  fs.writeFileSync(empty,"");
  fs.writeFileSync(active+".aria2","partial");
  for (const [id,file] of files.entries()) {
    if (file!==recent) fs.utimesSync(file,1000000000,1000000000);
    core.prepare("INSERT INTO works VALUES(?,?,'')").run(id,"CODE-"+id);
    core.prepare("INSERT INTO local_works VALUES(?,?,?)").run(id,id,file);
    core.prepare("INSERT INTO local_files VALUES(?,?,?,?,'video',?)").run(id,id,id,file,fs.statSync(file).size);
    core.prepare("INSERT INTO video_probe_cache VALUES(?)").run(file);
  }
  app=runtime();
  async function call(suffix,body) {
    const res={};
    await app.routeApi({method:body?"POST":"GET",body},res,new URL("http://localhost/api/fanhao/frame-order"+suffix));
    assert(res.status<300,JSON.stringify(res.value));
    return res.value;
  }
  const scan = opts=>call("/create",{kind:"scan",root:media,quick:true,...opts});
  async function until(id,state) {
    for (let i=0;i<800;i++) {
      const data=await call("?id="+id),job=data.jobs.find(j=>j.id===id);
      if(job.state===state) return data;
      assert.notEqual(job.state,"failed",job.message);
      await wait(50);
    }
    assert.fail("timeout awaiting "+state);
  }
  const manual = await scan({autoDeleteDamaged:false});
  const first=await until(manual.id,"done");
  assert.equal(first.rows.filter(r=>r.state==="damaged").length,4,JSON.stringify(first.rows));
  assert(files.every(f=>fs.existsSync(f)));
  const limited=await scan({only4k:true,autoDeleteDamaged:true});
  await until(limited.id,"done");
  assert(files.every(f=>fs.existsSync(f)));
  // Re-check even a stale positive with a matching identity before acting on it.
  const queue = new DatabaseSync(dbFile);
  queue.prepare("UPDATE files SET state='damaged',eligible=0 WHERE file=? AND job=?").run(normal,manual.id);
  queue.close();
  const clean=await scan({autoDeleteDamaged:true,automatic:false});
  await call("/pause",clean);
  await until(clean.id,"paused");
  await app.stop();
  app=runtime();
  await call("/resume",clean);
  const done=await until(clean.id,"done");
  const state=file=>done.rows.find(r=>r.file===file).state;
  assert.equal(state(damaged),"deleted",JSON.stringify(done.rows));
  assert.equal(state(empty),"deleted");
  assert.equal(state(active),"review");
  assert.equal(state(recent),"review");
  assert.equal(state(normal),"review");
  assert.equal(state(playable),"risk");
  assert.deepEqual(fs.readFileSync(playable),original);
  assert.deepEqual(fs.readFileSync(normal),good);
  assert(!fs.existsSync(empty) && !fs.existsSync(damaged));
  assert(fs.existsSync(active) && fs.existsSync(recent));
  assert.equal(refreshed,1);
  assert.equal(done.libraryRefresh.state,"pending");
  assert.equal(done.libraryRefresh.revision,2);
  assert.equal(done.libraryRefresh.reference,String(clean.id));
  assert.equal(core.prepare("SELECT count(*) n FROM local_files").get().n,4);
  assert.equal(core.prepare("SELECT count(*) n FROM local_works").get().n,4);
  assert.equal(core.prepare("SELECT count(*) n FROM video_probe_cache").get().n,4);
  assert.equal((await call("?history=1")).deleted.length,2);
  fs.writeFileSync(damaged,good);
  await app.stop();
  app=runtime();
  const refresh = revision=>call("/refresh",{revision});
  failure="throw";
  assert.deepEqual((await refresh(1)).libraryRefresh,done.libraryRefresh);
  assert.equal(refreshed,1);
  assert.deepEqual(await refresh(2),{libraryRefresh:done.libraryRefresh});
  assert.equal(refreshed,2);
  assert.deepEqual((await call("")).libraryRefresh,done.libraryRefresh);
  failure=null;
  assert.equal((await refresh(2)).libraryRefresh.state,"current");
  assert.equal((await refresh(2)).libraryRefresh.state,"current");
  assert.equal(refreshed,3);
  assert.deepEqual(fs.readFileSync(damaged),good);
  assert.equal((await call("")).jobs.length,done.jobs.length);
  const repeat=await scan({autoDeleteDamaged:true});
  await until(repeat.id,"done");
  assert.deepEqual(fs.readFileSync(damaged),good);
  assert.equal((await call("?history=1")).deleted.length,2);

  // The catalog receipt survives both a post-commit display failure and a
  // failed reload. A new file at the old path must never be deleted on retry.
  const entry = first.rows.find(row=>row.file===active);
  fs.unlinkSync(active+".aria2");
  const working = new DatabaseSync(dbFile);
  try {
    working.exec(`CREATE TRIGGER history_busy BEFORE UPDATE OF state ON files WHEN NEW.state='deleted'
      BEGIN SELECT RAISE(ABORT,'fixture_private_history'); END`);
    failure="throw";
    const removed=await call("/delete-damaged",{id:entry.id,file:active,confirm:true});
    assert.equal(removed.historyPending,true);
    assert.equal(removed.libraryRefresh.state,"pending");
    assert.equal(removed.libraryRefresh.revision,3);
    assert.equal(removed.libraryRefresh.reference,String(manual.id));
    assert.doesNotMatch(JSON.stringify(removed),/fixture_private/);
    assert.equal(refreshed,4);
    assert(!fs.existsSync(active));
    assert.equal(core.prepare("SELECT count(*) n FROM frame_order_deletions").get().n,3);
    fs.writeFileSync(active,good);
    await app.stop();
    app=runtime();
    const restarted=await call("");
    assert.equal(restarted.historyPending,true);
    assert.deepEqual(restarted.libraryRefresh,removed.libraryRefresh);
    const historyError={};
    await app.routeApi({method:"GET"},historyError,new URL("http://localhost/api/fanhao/frame-order?history=1"));
    assert.equal(historyError.status,503);
    assert.doesNotMatch(JSON.stringify(historyError.value),/fixture_private/);
    failure=null;
    connected=false;
    assert.equal((await refresh(3)).libraryRefresh.state,"unavailable");
    connected=true;
    assert.equal((await refresh(2)).libraryRefresh.state,"pending");
    assert.equal(refreshed,4);
    assert.equal((await refresh(3)).libraryRefresh.state,"current");
    assert.equal(refreshed,5);
    assert.deepEqual(fs.readFileSync(active),good);
    working.exec("DROP TRIGGER history_busy");
    assert.equal((await call("?history=1")).deleted.length,3);
    assert(!(await call("")).historyPending);
    assert.equal(working.prepare("SELECT state FROM files WHERE id=?").get(entry.id).state,"deleted");
  } finally { working.close(); }
});

test("only an explicitly configured junction may be the scan root", t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(),"frame-volume-"));
  const target = path.join(root,"target"), mount = path.join(root,"[archive]");
  fs.mkdirSync(target);
  fs.symlinkSync(target, mount, process.platform === "win32" ? "junction" : "dir");
  t.after(() => { fs.unlinkSync(mount); fs.rmdirSync(target); fs.rmdirSync(root); });
  assert.equal(driveOf(mount),driveOf(target));
  assert.throws(() => driveOf(root,mount),/链接/);
  assert.throws(() => driveOf(target,root),/不在资料库/);
});

test("confirmed damage leaves a durable receipt and preserves sibling files", async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(),"frame-bad-"));
  const file = path.join(root,"TEST-01-C.mp4"), info = path.join(root,"info.txt"), corePath=path.join(root,"core.db");
  const db = new DatabaseSync(":memory:"), core = new DatabaseSync(corePath);
  t.after(() => {
    core.close();db.close();
    for (const f of [corePath,file,info]) if (fs.existsSync(f)) fs.unlinkSync(f);
    fs.rmdirSync(root);
  });
  fs.writeFileSync(file,Buffer.from("000000186674797069736f6d0000020069736f6d6d703431000000106d6461740000000000000000","hex"));
  fs.writeFileSync(info,"keep");
  fs.utimesSync(file,1000000000,1000000000);
  const stat = fs.statSync(file,{bigint:true}), bytes=Number(stat.size);
  initStore(db);
  db.prepare("INSERT INTO jobs(id,kind,root,folder,drive,only4k,quick,created,state) VALUES(1,'scan',?,?,?,0,1,0,'done')").run(root,root,driveOf(root));
  db.prepare("INSERT INTO files(id,job,file,signature,bytes,state) VALUES(1,1,?,?,?,'risk')").run(file,signature(stat),bytes);
  core.exec(`CREATE TABLE works(id INTEGER PRIMARY KEY,code TEXT,updated_at TEXT);
    INSERT INTO works VALUES(7,'TEST-01','');
    CREATE TABLE local_works(id INTEGER PRIMARY KEY,work_id INTEGER,local_path TEXT);
    CREATE TABLE local_files(id INTEGER PRIMARY KEY,work_id INTEGER,local_work_id INTEGER,file_path TEXT,file_type TEXT,size INTEGER);
    CREATE TABLE video_probe_cache(file_path TEXT);`);
  core.prepare("INSERT INTO local_works VALUES(1,7,?)").run(root);
  core.prepare("INSERT INTO local_files VALUES(1,7,1,?,'video',?)").run(file,bytes);
  core.prepare("INSERT INTO local_files VALUES(2,7,1,?,'info',4)").run(info);
  core.prepare("INSERT INTO video_probe_cache VALUES(?)").run(file);
  const remove = (expectedFile=file) => deleteDamaged({db,corePath,roots:[root],ffprobePath:ffprobe,entryId:1,expectedFile});
  await assert.rejects(remove(),/只能删除/);
  db.exec("UPDATE files SET state='damaged'");
  await assert.rejects(remove(info),/只能删除/);
  fs.utimesSync(file,1000000001,1000000001);
  await assert.rejects(remove(),/已改变/);
  fs.utimesSync(file,1000000000,1000000000);
  core.exec("CREATE TRIGGER fail_delete BEFORE DELETE ON local_files BEGIN SELECT RAISE(ABORT,'abort_demo'); END");
  await assert.rejects(remove(),/abort_demo/);
  assert(fs.existsSync(file));
  assert.deepEqual(deletionLog(corePath,db),[]);
  core.exec("DROP TRIGGER fail_delete");
  assert.equal((await remove()).code,"TEST-01");
  assert(!fs.existsSync(file));
  assert.equal(fs.readFileSync(info,"utf8"),"keep");
  assert.equal(deletionLog(corePath,db)[0].file,file);
  assert.equal(db.prepare("SELECT state FROM files").get().state,"deleted");
  assert.equal(core.prepare("SELECT count(*) n FROM works").get().n,1);
  for (const table of ["local_works","local_files","video_probe_cache","work_delete_journal"]) {
    assert.equal(core.prepare("SELECT count(*) n FROM "+table).get().n,0);
  }
  fs.writeFileSync(file,"redownloaded");
  await assert.rejects(remove(),/只能删除/);
  assert.equal(fs.readFileSync(file,"utf8"),"redownloaded");

  // A different scan may find a zero-byte standalone video without a code.
  // Keep the old receipt and any sibling's file and catalog entry intact.
  fs.writeFileSync(file,"");
  fs.utimesSync(file,1000000100,1000000100);
  core.exec("INSERT INTO works VALUES(8,'',''),(9,'KEEP','')");
  core.prepare("INSERT INTO local_works VALUES(2,8,?),(3,9,?)").run(file,info);
  core.prepare("INSERT INTO local_files VALUES(3,8,2,?,'video',0),(4,9,3,?,'info',4)").run(file,info);
  db.prepare("INSERT INTO jobs(id,kind,root,folder,drive,only4k,quick,created,state) VALUES(2,'scan',?,?,?,0,1,0,'done')").run(root,root,driveOf(root));
  db.prepare("INSERT INTO files(id,job,file,signature,bytes,state) VALUES(2,2,?,?,0,'damaged')").run(file,signature(fs.statSync(file,{bigint:true})));
  const removeSingle = () => deleteDamaged({db,corePath,roots:[root],ffprobePath:ffprobe,entryId:2,expectedFile:file});
  core.prepare("INSERT INTO local_files VALUES(5,8,2,?,'info',4)").run(info);
  await assert.rejects(removeSingle(),/还有其他关联文件/);
  assert(fs.existsSync(file));
  core.exec("DELETE FROM local_files WHERE id=5");
  assert.equal((await removeSingle()).code,"TEST-01-C");
  assert.equal(deletionLog(corePath,db).length,2);
  assert.match(deletionLog(corePath,db)[0].reason,/空文件/);
  assert(!fs.existsSync(file));
  assert.equal(core.prepare("SELECT id FROM local_files").get().id,4);
  assert.equal(core.prepare("SELECT id FROM local_works").get().id,3);
  assert.equal(fs.readFileSync(info,"utf8"),"keep");
});

test("a failed catalog commit restores the original; a crash after the swap rolls forward", t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(),"frame-swap-"));
  const file = path.join(root,"a.mp4"), dir = path.join(root,".fanhao-frame-order");
  fs.mkdirSync(dir);
  const output = path.join(dir,"a.mp4"), core = path.join(root,"catalog.sqlite");
  const backup = path.join(dir,"00000000-0000-0000-0000-000000000000.rollback");
  const db = new DatabaseSync(":memory:");
  initStore(db);
  const catalog = new DatabaseSync(core);
  t.after(() => {
    db.close();catalog.close();
    for (const p of [file,output,backup,core]) if (fs.existsSync(p)) fs.unlinkSync(p);
    if (fs.existsSync(dir)) fs.rmdirSync(dir);
    fs.rmdirSync(root);
  });
  fs.writeFileSync(file,"source");
  fs.writeFileSync(output,"repaired");
  catalog.exec("CREATE TABLE local_files(id INTEGER,local_work_id INTEGER,file_id TEXT,file_type TEXT,file_path TEXT,size INTEGER,modified_at TEXT,updated_at TEXT,work_id INTEGER);" +
    "CREATE TABLE local_works(id INTEGER,source_size INTEGER,source_mtime TEXT,updated_at TEXT,work_id INTEGER);" +
    "CREATE TABLE parents(id INTEGER PRIMARY KEY); CREATE TABLE deferred_failure(ref INTEGER REFERENCES parents(id) DEFERRABLE INITIALLY DEFERRED);" +
    "CREATE TRIGGER simulate_error AFTER UPDATE ON local_files BEGIN INSERT INTO deferred_failure VALUES(1); END");
  catalog.prepare("INSERT INTO local_files VALUES(1,1,'v','video',?,6,'','',1)").run(file);
  const sig = p => signature(fs.statSync(p,{bigint:true}));
  const row = {id:1,original:10,file,output,signature:sig(file),outputSig:sig(output),bytes:6};
  db.prepare("INSERT INTO files(id,job,file,state) VALUES(1,1,?,'verified')").run(file);
  const install = () => replaceVerified(db,core,{id:1,root,folder:root},row);
  assert.throws(install,/FOREIGN KEY/);
  assert.equal(libraryRefreshStatus(catalog,"frame-order").revision,0);
  assert.equal(fs.readFileSync(file,"utf8"),"source");
  assert.equal(fs.readFileSync(output,"utf8"),"repaired");
  assert.equal(catalog.prepare("SELECT size FROM local_files").get().size,6);
  catalog.exec("DROP TRIGGER simulate_error");
  db.prepare("INSERT INTO swaps VALUES(1,?,?,?)").run(backup,row.signature,row.outputSig);
  fs.linkSync(file,backup);
  fs.renameSync(output,file);
  install();
  assert.equal(libraryRefreshStatus(catalog,"frame-order").state,"pending");
  assert.equal(fs.readFileSync(file,"utf8"),"repaired");
  assert(!fs.existsSync(backup));
  assert.equal(catalog.prepare("SELECT size FROM local_files").get().size,8);
  assert.equal(db.prepare("SELECT count(*) n FROM swaps").get().n,0);
});

function movie(file, is4k) {
  const normal = file + ".original";
  execFileSync(process.env.FFMPEG_PATH || "ffmpeg", [
    "-nostdin", "-v", "error", "-n", "-f", "lavfi", "-i",
    is4k ? "color=c=blue:size=3840x2160:rate=24:duration=3" : "testsrc2=size=160x96:rate=30:duration=22",
    "-f", "lavfi", "-i", "sine=frequency=440:duration=" + (is4k ? 3 : 22),
    "-c:v", is4k ? "libx264" : "libx265", "-preset", "veryfast", "-threads", "3", "-g", "48", "-bf", "3",
    "-x265-params", "pools=2:log-level=error:repeat-headers=1", "-x264-params", "b-adapt=0", ...(is4k ? [] : ["-movflags", "+faststart"]), "-f", "mp4", normal
  ], options);
  const bytes = fs.readFileSync(normal);
  const offset = bytes.indexOf("ctts");
  assert(offset > 8 && (is4k ? offset > bytes.indexOf("mdat") : offset < bytes.indexOf("mdat")));
  bytes.write("free", offset);
  fs.writeFileSync(file,bytes);
  return bytes;
}

test("only hash mismatches and transient network writes get a retry in the same queue", t => {
  assert(canRetryCopy(new Error(MEDIA_HASH_MISMATCH)));
  assert(canRetryCopy({code:"ETIMEDOUT",syscall:"fsync"}));
  for (const syscall of ["read","unlink","rename","stat"]) assert(!canRetryCopy({code:"ECONNRESET",syscall}));
  for (const code of ["EIO","ENOSPC","EACCES"]) assert(!canRetryCopy({code,syscall:"write"}));
  assert(!canRetryCopy(new Error("副本校验失败：写入的索引不一致")));
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  initStore(db);
  db.exec("DROP TABLE repair_retries"); // server started before the worker upgrade
  const notes = [MEDIA_HASH_MISMATCH,"ECONNRESET: connection reset by peer, write",
    "ECONNRESET: connection reset by peer, read","帧头不支持或显示序号不连续，无法安全重建",
    MEDIA_HASH_MISMATCH, MEDIA_HASH_MISMATCH, MEDIA_HASH_MISMATCH];
  for (const [i,note] of notes.entries()) {
    const {lastInsertRowid} = db.prepare("INSERT INTO files(job,file,signature,state,eligible) VALUES(1,?,'sig','risk',1)").run(String(i));
    db.prepare("INSERT INTO files(job,file,signature,state,original,note) VALUES(2,?,'sig','error',?,?)")
      .run(String(i),lastInsertRowid,note);
  }
  db.exec("UPDATE files SET signature='changed' WHERE job=1 AND file='4';" +
    "INSERT INTO files(job,file,signature,state,original) SELECT 3,file,signature,'pending',original FROM files WHERE job=2 AND file='5';" +
    "INSERT INTO files(job,file,signature,state,original) SELECT 4,file,signature,'saved',original FROM files WHERE job=2 AND file='6';" +
    "INSERT INTO files(job,file,state) VALUES(2,'new','pending')");
  const queue = createRepairQueue(db,2);
  assert.equal(queue.next("pending").file,"new");
  assert.equal(db.prepare("SELECT count(*) n FROM repair_retries").get().n,0);
  db.exec("UPDATE files SET state='saved' WHERE file='new'");
  for (const file of ["0","1"]) {
    const row = queue.next("pending");
    assert.equal(row.file,file);
    assert.equal(row.retryReason,notes[Number(file)]);
    assert.equal(queue.defer(row,new Error(MEDIA_HASH_MISMATCH)),false);
    db.prepare("UPDATE files SET state='error' WHERE id=?").run(row.id);
  }
  assert.equal(createRepairQueue(db,2).next("pending"),undefined);
});

test("bad copies are discarded, retries survive a restart, and two failures leave the original untouched", async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(),"frame-order-retry-"));
  const dbFile = path.join(root,"queue.sqlite"), out = path.join(root,".fanhao-frame-order");
  const db = new DatabaseSync(dbFile);
  const files = ["bad.mp4","network.mp4","normal.mp4"].map(name => path.join(root,name));
  t.after(() => {
    db.close();
    for (const file of [...files,files[0]+".original",dbFile,dbFile+"-wal",dbFile+"-shm"]) {
      if (fs.existsSync(file)) fs.unlinkSync(file);
    }
    if (fs.existsSync(out)) fs.rmdirSync(out);
    fs.rmdirSync(root);
  });
  initStore(db);
  const original = movie(files[0],false);
  const job = {id:2,kind:"repair",root,folder:root,drive:driveOf(root),replaceSource:1};
  for (const file of files) {
    if (file !== files[0]) fs.writeFileSync(file,original);
    const sig = signature(fs.statSync(file,{bigint:true}));
    const {lastInsertRowid} = db.prepare("INSERT INTO files(job,file,signature,state,eligible) VALUES(1,?,?,'risk',1)").run(file,sig);
    db.prepare("INSERT INTO files(job,file,signature,bytes,state,original) VALUES(2,?,?,?,'pending',?)")
      .run(file,sig,original.length,lastInsertRowid);
  }
  const rows = () => db.prepare("SELECT * FROM files WHERE job=2 ORDER BY id").all();
  const before = rows()[0].signature;
  async function run(faults, pauseAtTail = false) {
    const control = new SharedArrayBuffer(4), flags = new Int32Array(control);
    const entry = new URL("../src/modules/fanhao/server/frame-order/worker.js",import.meta.url).href;
    // Patch only the test worker's private output descriptors. The real hash
    // check and the complete cleanup, inspection and replacement paths run.
    const worker = new Worker(`
      const {workerData} = require("node:worker_threads");
      const fs = require("node:fs");
      const {openSync,writeSync,fsyncSync} = fs;
      let target, fault;
      fs.openSync = function(file,mode,...args) {
        const fd = openSync(file,mode,...args);
        if (mode === "wx+" && file.endsWith(".part")) {
          target = fd;
          fault = workerData.faults.shift();
        }
        return fd;
      };
      fs.writeSync = function(fd,...args) {
        if (target === fd && fault === "network") {
          throw Object.assign(new Error("ECONNRESET: connection reset by peer, write"),{code:"ECONNRESET",syscall:"write"});
        }
        return writeSync(fd,...args);
      };
      fs.fsyncSync = function(fd) {
        if (target === fd && fault === "hash") writeSync(fd,Buffer.from([255]),0,1,0);
        return fsyncSync(fd);
      };
      import(workerData.entry);
    `, {eval:true,workerData:{job,dbFile,control,entry,ffprobePath:ffprobe,faults}});
    const attempts = [];
    let paused = false, finished = false, failed;
    await new Promise((resolve,reject) => {
      worker.on("message", event => {
        if (event.stage?.endsWith("核对原片")) attempts.push(event.file);
        if (pauseAtTail && event.stage?.includes("等待")) Atomics.store(flags,0,1);
        if (event.paused) {
          paused = true;
          Atomics.store(flags,0,2);
          Atomics.notify(flags,0);
        }
        if (event.finished) finished = true;
        if (event.failed) failed = event.failed;
      });
      worker.once("error",reject);
      worker.once("exit",resolve);
    });
    assert(!failed,failed);
    assert.equal(paused,pauseAtTail);
    assert.equal(finished,!pauseAtTail);
    return attempts;
  }
  assert.deepEqual(await run(["hash","network"],true),files);
  assert.deepEqual(rows().map(row => row.state),["pending","pending","saved"]);
  assert(rows().slice(0,2).every(row => row.note.includes("等待队尾重试") && !row.temp && !row.output));
  assert(!fs.existsSync(out) || !fs.readdirSync(out).length);
  for (const file of files.slice(0,2)) assert.deepEqual(fs.readFileSync(file),original);
  // Simulate a previous worker interrupted with a registered partial copy.
  if (!fs.existsSync(out)) fs.mkdirSync(out);
  const partial = path.join(out,"10000000-0000-0000-0000-000000000000.part");
  fs.writeFileSync(partial,"incomplete",{flag:"wx"});
  const stat = fs.statSync(partial,{bigint:true});
  db.prepare("UPDATE files SET temp=?,tempId=? WHERE id=?").run(partial,[stat.dev,stat.ino].join(":"),rows()[0].id);
  db.exec("UPDATE repair_retries SET readyAt=0"); // fast-forward the test queue's cooldown
  assert.deepEqual(await run(["hash"]),files.slice(0,2));
  assert(!fs.existsSync(partial));
  const [bad,network,normal] = rows();
  assert.equal(bad.state,"error");
  assert.match(bad.note,/重试 1 次仍失败.*SHA-256/);
  assert.equal(signature(fs.statSync(bad.file,{bigint:true})),before);
  assert.deepEqual(fs.readFileSync(bad.file),original);
  assert.equal(db.prepare("SELECT state FROM files WHERE id=?").get(bad.original).state,"risk");
  assert.equal(network.state,"saved");
  assert.match(network.note,/重试成功.*ECONNRESET/);
  assert.equal(normal.state,"saved");
  assert.deepEqual(await run([]),[]);
  assert(rows().every(row => !row.temp && !row.tempId));
  assert.equal(db.prepare("SELECT count(*) n FROM swaps").get().n,0);
  assert(!fs.existsSync(out) || !fs.readdirSync(out).length);
  assert(!fs.readdirSync(root).some(file => /\.(bak|part|rollback)$/i.test(file)));
});

async function verifyRefreshOrdering(browser, origin, snapshot) {
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  const posts = [], delayed = Promise.withResolvers(), pause = Promise.withResolvers(), poll = Promise.withResolvers();
  const unknown = { state:"unavailable", pending:false, revision:0 };
  let receipt = { state:"pending", pending:true, revision:2, reference:"previous" }, holdPoll = false;
  const job = { ...snapshot.jobs[0], state:"running" };
  await page.route(url => url.pathname.startsWith("/api/fanhao/frame-order"), async route => {
    const req = route.request(), action = new URL(req.url()).pathname.split("/").pop();
    if (req.method() === "GET") {
      const data = { ...snapshot, jobs:[job], libraryRefresh:receipt };
      if (holdPoll) {
        holdPoll = false;
        await poll.promise;
        Object.assign(data, { libraryRefresh:unknown, historyPending:true });
      }
      return route.fulfill({ json:data });
    }
    const body = req.postDataJSON();
    posts.push([action,body]);
    if (action === "pause") {
      await pause.promise;
      job.state = "paused";
      receipt = { ...receipt, revision:3 };
      return route.fulfill({ json:{ id:job.id } });
    }
    if (action !== "refresh") return route.abort();
    if (body.revision === 2) {
      await delayed.promise;
      return route.fulfill({ json:{ libraryRefresh:unknown } });
    }
    receipt = { ...receipt, state:"current", pending:false };
    return route.fulfill({ json:{ libraryRefresh:receipt } });
  });
  try {
    await page.goto(origin + "/fanhao/frame-order");
    const retry = page.locator("#retryLibrary"), control = page.locator("#control");
    await Promise.all([page.waitForRequest("**/frame-order/refresh"), retry.click()]);
    assert(await retry.isDisabled());
    await retry.dispatchEvent("click");
    assert(await control.isEnabled(), "a held refresh must not block pausing the active task");
    await Promise.all([page.waitForRequest("**/frame-order/pause"), control.click()]);
    await page.locator("#toggle").dispatchEvent("click"); // Mutating requests still exclude one another.
    pause.resolve();
    await control.filter({hasText:"继续"}).waitFor();
    assert(await retry.isDisabled(), "a different operation cannot release the in-flight refresh");
    delayed.resolve();
    await page.locator("#retryLibrary:enabled").waitFor();
    assert.equal(await page.locator("#refreshTitle").innerText(), "馆藏待刷新");
    assert.match(await page.locator("#refreshNote").innerText(), /不会再次修复或删除/);

    await page.evaluate(() => {
      const timeout = AbortSignal.timeout;
      AbortSignal.timeout = () => AbortSignal.abort(new DOMException("fixture timeout", "TimeoutError"));
      try { document.querySelector("#retryLibrary").click(); }
      finally { AbortSignal.timeout = timeout; }
    });
    await page.locator("#refreshNote").filter({hasText:"未收到馆藏刷新确认"}).waitFor();
    holdPoll = true;
    await Promise.all([page.waitForRequest(req => req.url().includes("/api/fanhao/frame-order?")),
      page.locator("#uhd").dispatchEvent("change")]);
    await retry.click();
    await page.locator("#libraryRefresh").waitFor({state:"hidden"});
    poll.resolve();
    await page.locator("#historyPending").waitFor();
    assert(await page.locator("#libraryRefresh").isHidden(), "an old unavailable poll must not replace a confirmed receipt");
    assert.deepEqual(posts, [["refresh",{revision:2}],["pause",{id:job.id}],["refresh",{revision:3}]]);
  } finally {
    delayed.resolve(); pause.resolve(); poll.resolve();
    await page.close();
  }
}

test("workbench separates discovery and copies, prioritizes 4K and persists paused tasks", async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(),"frame-order-ui-"));
  const dbFile = path.join(root,"queue.sqlite");
  const corePath = path.join(root,"core.sqlite");
  const catalog = new DatabaseSync(corePath);
  catalog.exec("CREATE TABLE local_files(id INTEGER,local_work_id INTEGER,file_id TEXT,file_type TEXT,file_path TEXT,size INTEGER,modified_at TEXT,updated_at TEXT,work_id INTEGER);" +
    "CREATE TABLE local_works(id INTEGER,source_size INTEGER,source_mtime TEXT,updated_at TEXT,work_id INTEGER); CREATE TABLE video_probe_cache(file_path TEXT)");
  const media = path.join(root, "测试库");
  fs.mkdirSync(media);
  const large = path.join(media,"Z-4K.mp4"), small = path.join(media,"A-HEVC.mp4");
  const out = path.join(media,".fanhao-frame-order");
  const fixed = file => path.join(out,path.basename(file));
  const web = createStaticFileServer({
    publicDir: fileURLToPath(new URL("../public/",import.meta.url)), notFound,
    normalizeExt: file => path.extname(file), mimeTypes: {".html":"text/html; charset=utf-8",".js":"text/javascript",".css":"text/css"}
  });
  let refreshCalls = 0;
  const missingCatalog = path.join(root,"missing.sqlite");
  const create = (catalogFile = corePath) => createFrameOrderRuntime({ roots:[media], dbFile, corePath:catalogFile, ffprobePath:ffprobe,
    onIndexChanged:()=> {
      if (++refreshCalls===1) return null;
      if (refreshCalls===2) throw new Error("fixture_private_reload");
      return {};
    },
    requireLocalAdmin(req,res) { if (req.headers["x-test-admin"] === "yes") return true;
      sendJson(res,403,{error:"forbidden"}); return false; }, readJsonBody, sendJson });
  let app = create(missingCatalog), browser;
  const server = http.createServer(async (req,res) => {
    const url = new URL(req.url,"http://localhost");
    if (!await app.routeApi(req,res,url)) await web.serveStatic(req,res,url.pathname);
  });
  t.after(async () => {
    await browser?.close();
    server.close();
    await web.stop();
    await app.stop();
    catalog.close();
    for (const file of [large, small, large+".original", small+".original", fixed(large), fixed(small),
      missingCatalog, corePath, dbFile, dbFile+"-wal", dbFile+"-shm"]) if (fs.existsSync(file)) fs.unlinkSync(file);
    if (fs.existsSync(out)) fs.rmdirSync(out);
    fs.rmdirSync(media);
    fs.rmdirSync(root);
  });
  const a = movie(large, true), b = movie(small, false);
  await new Promise(resolve => server.listen(0,"127.0.0.1",resolve));
  const origin = "http://127.0.0.1:" + server.address().port, base = origin + "/api/fanhao/frame-order";
  async function call(op = "", body, expected = body ? 202 : 200) {
    const response = await fetch(base+op,{method:body ? "POST" : "GET",headers:{"X-Test-Admin":"yes","Content-Type":"application/json"},body:JSON.stringify(body)});
    const data = await response.json();
    assert.equal(response.status,expected,JSON.stringify(data));
    return data;
  }
  async function until(id, state) {
    for (let i = 0; i < 500; i++) {
      const data = await call("?id="+id);
      const job = data.jobs.find(j => j.id === id);
      if (job.state === state) return data;
      if (job.state === "failed") assert.fail(job.message);
      await wait(50);
    }
    assert.fail("did not reach " + state);
  }
  assert.equal((await fetch(base)).status,403);
  // A cold retry must not initialize either the queue or a missing catalog.
  assert.equal((await call("/refresh",{revision:1},200)).libraryRefresh.state,"unavailable");
  assert(!fs.existsSync(missingCatalog) && !fs.existsSync(dbFile));
  await app.stop();
  app=create();
  assert.equal((await call("/refresh",{revision:1},200)).libraryRefresh.state,"current");
  assert(!fs.existsSync(dbFile));
  assert(!catalog.prepare("SELECT 1 FROM sqlite_schema WHERE name='library_refresh_receipts'").get());
  assert.equal(refreshCalls,0);
  await call("/create",{kind:"scan",root:media,folder:".."},400);
  const input = {kind:"scan",root:media,quick:true};
  const {id} = await call("/create",input);
  await call("/pause",{id});
  await until(id,"paused");
  await app.stop();
  app=create();
  await until(id,"paused");
  await call("/resume",{id});
  const results = await until(id,"done");
  assert.deepEqual(results.rows.map(r=>[r.file,r.state,r.eligible]),[[large,"risk",1],[small,"risk",1]]);
  await call("/delete-damaged",{id:results.rows[0].id,file:large,confirm:true},409);
  assert.deepEqual((await call("?history=1")).deleted,[]);
  assert(!fs.existsSync(out));
  const ids = results.rows.map(r=>r.id);
  const copy = {kind:"repair",parent:id,ids};
  await call("/create",copy,400);
  await call("/create",{...copy,confirm:true,ids:[ids[0],9999]},400);
  assert.equal((await call()).jobs.length,1);
  browser = await chromium.launch({headless:true,executablePath:process.env.CHROME_PATH || "C:/Program Files/Google/Chrome/Application/chrome.exe"});
  await verifyRefreshOrdering(browser, origin, results);
  const page = await browser.newPage({extraHTTPHeaders:{"X-Test-Admin":"yes"},viewport:{width:1360,height:850}});
  const issues=[];
  page.on("pageerror",err=>issues.push(err.message));
  page.setDefaultTimeout(12000);
  await page.goto(origin+"/fanhao/frame-order");
  await page.locator("#replace").uncheck();
  await page.locator("#all").check();
  assert.equal(await page.locator("#files input:checked").count(),2);
  if (process.env.FRAME_ORDER_SCREENSHOT) await page.screenshot({path:process.env.FRAME_ORDER_SCREENSHOT});
  await page.locator("#copy").click();
  await page.locator("#cancel").click();
  assert(!fs.existsSync(out));
  await page.locator("#copy").click();
  await page.locator("#submit").click();
  await page.locator("#repair[aria-pressed=true]").waitFor();
  const job = (await call()).jobs[0];
  assert.equal(job.kind,"repair");
  await call("/pause",{id:job.id});
  await until(job.id,"paused");
  await call("/create",{...copy,confirm:true},400);
  await page.reload();
  await page.locator("#repair").click();
  await page.getByRole("button",{name:"继续",exact:true}).click();
  const outputs = await until(job.id,"done");
  assert.deepEqual(outputs.rows.map(r=>r.state),["saved","saved"],JSON.stringify(outputs.rows));
  for (const [file,original,count] of [[large,a,72],[small,b,660]]) {
    assert.deepEqual(fs.readFileSync(file), original);
    const output = fs.readFileSync(fixed(file));
    const start = original.indexOf("mdat");
    const end = start-4+original.readUInt32BE(start-4);
    assert.deepEqual(output.subarray(start,end),original.subarray(start,end));
    if (file === large) assert.equal(output.indexOf("moov"),original.indexOf("moov"));
    const result = await inspect(fixed(file),ffprobe,true);
    assert.equal(result.frames,count);
    assert.equal(result.status,"未见异常");
    assert.equal((await app.playbackCopy({path:file})).path,fixed(file));
  }
  await page.locator("#scan").click();
  assert.equal((await page.locator("#automatic").isChecked()), true);
  assert(await page.locator("#autoDeleteDamaged").isChecked());
  await page.locator("#automatic").uncheck();
  assert.equal(await page.locator("#start").textContent(),"扫描并清理");
  await page.locator("#autoDeleteDamaged").uncheck();
  assert.equal(await page.locator("#start").textContent(),"只扫描");
  const again = await call("/create",{...input,only4k:true,automatic:true});
  const only = await until(again.id,"done");
  assert.deepEqual(only.rows.map(r=>r.state),["fixed","fixed"]);
  assert(only.rows.every(r=>r.reused));
  assert(!only.jobs.some(j=>j.parent===again.id));
  fs.unlinkSync(fixed(large));
  assert.equal((await app.playbackCopy({path:large})).path,large);
  const auto = await call("/create",{...input,automatic:true});
  const results2 = await until(auto.id,"done");
  const child = results2.jobs.find(j=>j.parent===auto.id);
  assert(child);
  const autoCopy = await until(child.id,"done");
  assert.deepEqual(autoCopy.rows.map(r=>r.state),["saved"]);
  assert.equal(autoCopy.rows[0].file,large);
  fs.appendFileSync(fixed(large),"modified");
  assert.equal((await app.playbackCopy({path:large})).path,large);
  const collision = await call("/create",{...input,automatic:true});
  const conflict = (await until(collision.id,"done")).jobs.find(j=>j.parent===collision.id);
  assert.match((await until(conflict.id,"done")).rows[0].note,/未覆盖/);
  fs.unlinkSync(fixed(small));
  const changed = await call("/create",input);
  const stale = await until(changed.id,"done");
  assert.equal(stale.rows[1].reused,1);
  fs.appendFileSync(small,"changed");
  const retry = await call("/create",{kind:"repair",parent:changed.id,ids:[stale.rows[1].id],confirm:true});
  assert.match((await until(retry.id,"done")).rows[0].note,/已变更/);
  fs.unlinkSync(fixed(large));
  const sameEntry = (await call("?id=" + collision.id)).rows.find(r=>r.file===large);
  const recovered = await call("/create",{kind:"repair",parent:collision.id,ids:[sameEntry.id],confirm:true});
  assert.equal((await until(recovered.id,"done")).rows[0].state,"saved");
  const afterRetry = await call("?id=" + conflict.id);
  assert.equal(afterRetry.jobs.find(j=>j.id===conflict.id).counts.error,0);
  assert.equal(afterRetry.rows[0].state,"saved");
  assert.match(afterRetry.rows[0].note,/重试成功.*未覆盖/);
  assert.equal((await call("?id=" + retry.id)).rows[0].state,"error");
  fs.unlinkSync(fixed(large));
  catalog.prepare("INSERT INTO local_files VALUES(1,5,'video-id','video',?,?,'','',2)").run(large,a.length);
  catalog.prepare("INSERT INTO local_works VALUES(5,?,'','',2)").run(a.length);
  catalog.prepare("INSERT INTO video_probe_cache VALUES(?)").run(large);
  const originalJob = await call("/create",{...input,automatic:true,only4k:true,replaceSource:true});
  const scheduled = (await until(originalJob.id,"done")).jobs.find(j=>j.parent===originalJob.id);
  const replaced = await until(scheduled.id,"done");
  assert.equal(replaced.rows[0].output,large);
  assert.equal(replaced.rows[0].state,"saved");
  assert.equal(fs.existsSync(fixed(large)),false);
  assert(!fs.existsSync(out) || fs.readdirSync(out).length===0);
  const updated = fs.readFileSync(large);
  assert.deepEqual(updated.subarray(0,a.indexOf("moov")-4),a.subarray(0,a.indexOf("moov")-4));
  assert.equal((await inspect(large,ffprobe,true)).status,"未见异常");
  assert.equal(catalog.prepare("SELECT size FROM local_files").get().size,updated.length);
  assert.equal(catalog.prepare("SELECT source_size FROM local_works").get().source_size,updated.length);
  assert.equal(catalog.prepare("SELECT count(*) n FROM video_probe_cache").get().n,0);
  assert.equal(replaced.libraryRefresh.state,"pending");
  assert.equal(replaced.libraryRefresh.reference,String(scheduled.id));
  assert.equal(refreshCalls,1);
  const {revision}=replaced.libraryRefresh;
  assert.equal((await fetch(base+"/refresh",{method:"POST",body:JSON.stringify({revision})})).status,403);
  for (const body of [{},{revision:0},{revision:"1"},{revision:1.5},{revision,file:large}]) await call("/refresh",body,400);
  assert.equal(refreshCalls,1);
  await app.stop();
  app=create();
  await page.reload();
  await page.locator("#retryLibrary").waitFor();
  assert.match(await page.locator("#refreshNote").innerText(),/不会再次修复或删除/);
  await page.locator("#retryLibrary").click();
  await page.locator("#refreshNote").filter({hasText:"这次刷新未完成"}).waitFor();
  assert.doesNotMatch(await page.locator("body").innerText(),/fixture_private/);
  await page.locator("#retryLibrary").click();
  await page.locator("#libraryRefresh").waitFor({state:"hidden"});
  assert.equal((await call("/refresh",{revision},200)).libraryRefresh.state,"current");
  assert.equal(refreshCalls,3);
  assert.equal((await call()).jobs.length,replaced.jobs.length);
  assert.deepEqual(fs.readFileSync(large),updated);
  const skip = await call("/create",{...input,automatic:true,only4k:true,replaceSource:true});
  const repeat = await until(skip.id,"done");
  assert.equal(repeat.rows[0].state,"fixed");
  assert.equal(repeat.rows[0].reused,1);
  assert(!repeat.jobs.some(j=>j.parent===skip.id));
  // Seed a legacy failed queue in the fixture only. One video now has a
  // supported HEVC parameter repeat, the other has a corrupt NAL length.
  const bad = Buffer.from(a);
  bad.writeUInt32BE(0xffffffff,bad.readUInt32BE(bad.indexOf("stco")+12));
  fs.writeFileSync(large,bad);
  fs.writeFileSync(small,b);
  const db = new DatabaseSync(dbFile);
  const seed = db.prepare("INSERT INTO jobs(kind,root,folder,drive,only4k,quick,parent,created,state) VALUES(?,?,?,?,0,1,?,?,'done')");
  const parent = seed.run("scan",media,media,driveOf(media),null,Date.now()).lastInsertRowid;
  const legacy = seed.run("repair",media,media,driveOf(media),parent,Date.now()).lastInsertRowid;
  for (const file of [large,small]) {
    const stat = fs.statSync(file,{bigint:true});
    const entry = db.prepare("INSERT INTO files(job,file,signature,bytes,state,eligible) VALUES(?,?,?,?,'risk',1)")
      .run(parent,file,signature(stat),Number(stat.size)).lastInsertRowid;
    db.prepare("INSERT INTO files(job,file,signature,bytes,state,original,note) VALUES(?,?,?,?,'error',?,?)")
      .run(legacy,file,signature(stat),Number(stat.size),entry,"帧头不支持或显示序号不连续，无法安全重建");
  }
  db.close();
  await page.reload();
  await page.locator("#repair").click();
  await page.locator("#batches").selectOption(String(legacy));
  await page.locator("#heading").filter({hasText:"#"+legacy+" · "}).waitFor();
  await page.locator("#retryFailures").click();
  await page.locator("#retryDetails summary").click();
  await page.locator("#retryGroups input").first().waitFor();
  assert.match(await page.locator("#retrySummary").textContent(), /已选 2 个/);
  await page.locator("#retryGroups input").uncheck();
  assert(await page.locator("#retrySubmit").isDisabled());
  await page.locator("#retryCurrent").click();
  assert(await page.locator("#retryAll").isChecked());
  await page.locator("#retryAll").uncheck();
  assert(await page.locator("#retrySubmit").isDisabled());
  await page.locator("#retryCancel").click();
  assert.equal((await call()).jobs[0].id,legacy);
  await page.locator("#retryFailures").click();
  await page.locator("#retrySubmit:enabled").waitFor();
  await page.locator("#retryReplace").check();
  await page.locator("#retrySubmit").click();
  await page.locator("#retryDialog").waitFor({state:"hidden"});
  const batch = (await call()).jobs[0];
  assert.equal(batch.parent,parent);
  assert.equal(batch.replaceSource,1);
  assert.equal(batch.driveRetry,1);
  const processed = (await until(batch.id,"done")).rows;
  assert.equal(processed.find(row=>row.file===small).state,"saved");
  assert.equal((await inspect(small,ffprobe,true)).status,"未见异常");
  assert.equal(processed.find(row=>row.file===large).state,"skip");
  assert.match(processed.find(row=>row.file===large).note,/第 1 帧的 NAL/);
  assert.deepEqual(fs.readFileSync(large),bad);
  assert.equal((await call("?id="+parent+"&filter=ready")).total,0);
  await page.locator("#retryFailures:disabled").waitFor();
  assert(await page.locator("#retryDrive").isDisabled());
  assert.deepEqual((await call("?retry=1")).groups,[]);
  await page.setViewportSize({width:390,height:800});
  assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  await page.locator("#redownload").click();
  await page.locator("#log[open]").waitFor();
  assert.match(await page.locator("#logSummary").textContent(),/没有损坏视频删除记录/);
  await page.locator("#closeLog").click();
  assert.deepEqual(issues,[]);
});
