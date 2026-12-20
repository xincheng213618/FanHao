import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { setTimeout as wait } from "node:timers/promises";
import { Worker } from "node:worker_threads";
import { rebuild } from "../src/modules/fanhao/server/frame-order/mp4.js";
import { UnsupportedFrameOrder } from "../src/modules/fanhao/server/frame-order/picture-order.js";
import { copyPath, driveOf, initStore, openStore, signature } from "../src/modules/fanhao/server/frame-order/store.js";
import { createFrameOrderRuntime } from "../src/modules/fanhao/server/frame-order/runtime.js";

const options = { encoding: "utf8", windowsHide: true, timeout: 30_000 };
const scale = 11988;

function encodeLeadSource(file, bFrames) {
  execFileSync(process.env.FFMPEG_PATH || "ffmpeg", [
    "-nostdin","-v","error","-n","-f","lavfi","-i","testsrc2=size=96x64:rate=30:duration=6",
    "-video_track_timescale",String(scale),"-c:v","libx264","-threads","1","-g","120","-bf",String(bFrames),
    "-x264-params","b-adapt=0:b-pyramid=none:scenecut=0",file
  ], options);
  return fs.readFileSync(file);
}

// Rewrite only a synthetic file's trailing moov. Keep the original samples
// and build an exact sequence of decode times including the fractional lead.
function setTicks(input, durations, trim) {
  const bytes = Buffer.from(input);
  const start = bytes.indexOf("moov") - 4;
  const box = name => bytes.indexOf(name, start) - 4;
  const stts = box("stts"), oldSize = bytes.readUInt32BE(stts);
  assert.equal(bytes.readUInt32BE(box("stsz") + 16), durations.length);
  assert.equal(bytes.readUInt32BE(box("mdhd") + 20), scale);
  const runs = [];
  for (const delta of durations) {
    if (runs.at(-1)?.delta === delta) runs.at(-1).count++;
    else runs.push({ count: 1, delta });
  }
  const table = Buffer.alloc(16 + 8*runs.length);
  table.writeUInt32BE(table.length);
  table.write("stts", 4);
  table.writeUInt32BE(runs.length, 12);
  runs.forEach(({ count, delta }, i) => {
    table.writeUInt32BE(count, 16 + 8*i);
    table.writeUInt32BE(delta, 20 + 8*i);
  });
  for (const name of ["moov", "trak", "mdia", "minf", "stbl"]) {
    const pos = box(name);
    bytes.writeUInt32BE(bytes.readUInt32BE(pos) + table.length - oldSize, pos);
  }
  const total = durations.reduce((sum, value) => sum + value, 0);
  const movie = Math.round((total - trim) * bytes.readUInt32BE(box("mvhd") + 20) / scale);
  bytes.writeUInt32BE(total, box("mdhd") + 24);
  bytes.writeUInt32BE(movie, box("mvhd") + 24);
  bytes.writeUInt32BE(movie, box("tkhd") + 28);
  bytes.writeUInt32BE(movie, box("elst") + 16);
  bytes.writeUInt32BE(trim, box("elst") + 20);
  if (box("ctts") >= 0) bytes.write("free", box("ctts") + 4);
  return Buffer.concat([bytes.subarray(0, stts), table, bytes.subarray(stts + oldSize)]);
}

test("a bounded fractional-rate lead preserves each displayed tick and the original edit", t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "fanhao-fractional-lead-"));
  const source = path.join(root, "source.mp4"), output = path.join(root, "result.mp4");
  t.after(() => {
    for (const file of [source, output]) if (fs.existsSync(file)) fs.unlinkSync(file);
    fs.rmdirSync(root);
  });
  const count = 360, trim = 806;
  execFileSync(process.env.FFMPEG_PATH || "ffmpeg", [
    "-nostdin","-v","error","-n","-f","lavfi","-i","testsrc2=size=96x64:rate=30:duration=12",
    "-video_track_timescale",String(scale),"-c:v","libx264","-threads","1","-g","120","-bf","3",
    "-x264-params","b-adapt=0:b-pyramid=none:scenecut=0",source
  ], options);
  const original = fs.readFileSync(source);
  const sequence = (lead, high = 480, low = 479) => Array.from({ length: count }, (_, i) =>
    i < lead ? (i % 2 ? low : high) : (i - lead) % 79 === 0 ? 401 : 400);
  function processTicks(durations, write = false) {
    const bytes = setTicks(original, durations, trim);
    fs.writeFileSync(source, bytes);
    const fd = fs.openSync(source, "r"), dest = write ? fs.openSync(output, "w+") : null;
    try { return rebuild(fd, dest); }
    finally { fs.closeSync(fd); if (write) fs.closeSync(dest); }
  }
  const sparse = sequence(6);
  sparse[6] = 400;
  const dense = sequence(6).map((value, i) => i < 6 ? value : 400 + i % 2);
  for (const durations of [sparse, dense, sequence(16), sequence(6, 321, 320)]) {
    assert.equal(processTicks(durations, true).count, count);
    const before = original.indexOf("moov") - 4;
    const bytes = fs.readFileSync(output);
    assert.deepEqual(bytes.subarray(0, before), original.subarray(0, before));
    const mediaTime = bytes.readUInt32BE(bytes.indexOf("elst", before) + 16);
    const pts = (...args) => JSON.parse(execFileSync(process.env.FFPROBE_PATH || "ffprobe", [
      "-v","error",...args,"-select_streams","V:0","-show_entries","frame=pts","-of","json",output
    ], options)).frames.map(frame => frame.pts);
    let time = -trim;
    const expected = [];
    for (const duration of durations) {
      expected.push(time);
      time += duration;
    }
    assert.deepEqual(pts("-ignore_editlist", "1").map(value => value - mediaTime), expected);
    // ffprobe can normalize the first visible frame to zero if an edit
    // starts between two samples. All intervals must still match exactly.
    const visible = expected.filter(value => value >= 0), frames = pts();
    assert.equal(frames.length, visible.length);
    assert.deepEqual(frames.map(value => value - frames[0]), visible.map(value => value - visible[0]));
  }
  const tooFast = sequence(6, 320, 319), tooSlow = sequence(6, 502, 501);
  const unstableLead = sequence(6, 480, 478), unstableBody = sequence(6);
  unstableBody[59] = 402;
  const midStream = sequence(6);
  midStream.fill(479, 54, 58);
  const collapsed = sequence(0).fill(400);
  collapsed.splice(0, 3, 1, 1, 398);
  for (const durations of [sequence(17), tooFast, tooSlow, unstableLead, unstableBody, midStream, collapsed]) {
    assert.throws(() => processTicks(durations),
      error => error instanceof UnsupportedFrameOrder && /帧时长变化较大/.test(error.message));
  }
});

test("a fresh scan rechecks only formerly blocked fractional leads and keeps the old history", async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "fanhao-lead-scan-"));
  const dbFile = path.join(root, "queue.sqlite"), db = openStore(dbFile);
  const files = ["lead", "normal", "long", "single", "variable", "other"].map(name => path.join(root, name + ".mp4"));
  t.after(() => {
    db.close();
    for (const file of [...files, dbFile, dbFile + "-wal", dbFile + "-shm"]) {
      if (fs.existsSync(file)) fs.unlinkSync(file);
    }
    fs.rmdirSync(root);
  });
  initStore(db);
  const withB = encodeLeadSource(files[0], 3), withoutB = encodeLeadSource(files[1], 0);
  const lead = n => Array.from({length:180}, (_, i) => i < n ? 480 - i%2 : 400 + Number(i === 85));
  const variable = lead(6);
  variable.fill(480, 77, 90);
  const durations = [lead(6), lead(6), lead(17), lead(6).fill(480, 0, 6), variable, lead(6)];
  for (const [i, file] of files.entries()) {
    const bytes = setTicks(i === 1 ? withoutB : withB, durations[i], 806);
    fs.writeFileSync(file, bytes);
    const sig = signature(fs.statSync(file, {bigint:true}));
    const reason = i === 5 ? "第 4 帧的 NAL 长度与 MP4 索引不符，无法安全重建" : "帧时长变化较大，无法确认是独立片段的边界";
    const { lastInsertRowid } = db.prepare("INSERT INTO files(job,file,signature,state,eligible,backwards,note) VALUES(1,?,?,'risk',0,999,?)")
      .run(file, sig, "B 0.04004s → B 0s · 已跳过，保留原片 · " + reason);
    db.prepare("INSERT INTO files(job,file,signature,state,original,note) VALUES(2,?,?,'skip',?,?)")
      .run(file, sig, lastInsertRowid, "已保留原片 · " + reason);
  }
  const history = () => db.prepare("SELECT * FROM files WHERE job IN (1,2) ORDER BY id").all();
  const before = history();
  async function discover(id, only4k = 0) {
    db.prepare("INSERT INTO dirs(job,path) VALUES(?,?)").run(id, root);
    const job = {id,kind:"scan",root,folder:root,drive:driveOf(root),quick:1,only4k};
    const worker = new Worker(new URL("../src/modules/fanhao/server/frame-order/worker.js", import.meta.url), {
      workerData: {job,dbFile,ffprobePath:process.env.FFPROBE_PATH || "ffprobe",control:new SharedArrayBuffer(4)}
    });
    let finished = false, error;
    const checked = [];
    await new Promise((resolve, reject) => {
      worker.on("message", msg => {
        if (msg.stage === "抽检帧序") checked.push(msg.file);
        if (msg.finished) finished = true;
        if (msg.failed) error = msg.failed;
      });
      worker.once("error", reject);
      worker.once("exit", resolve);
    });
    assert(finished, error);
    assert.deepEqual(history(), before);
    const rows = files.map(file => db.prepare("SELECT * FROM files WHERE job=? AND file=?").get(id, file));
    return { checked, rows };
  }
  const filtered = await discover(3, 1);
  assert.deepEqual(filtered.checked, []);
  assert(filtered.rows.every(row => row.state === "skip" && !row.eligible));
  const { checked, rows } = await discover(4);
  assert.deepEqual(checked.sort(), files.slice(0, 2));
  assert.equal(rows[0].state, "risk", rows[0].note);
  assert(rows[0].eligible && !rows[0].reused && rows[0].backwards > 0 && rows[0].backwards !== 999);
  assert.equal(rows[1].state, "ok", rows[1].note);
  assert(!rows[1].eligible && !rows[1].reused && !rows[1].backwards);
  assert(rows.slice(2).every(row => row.reused && !row.eligible && row.backwards === 999));
  const again = await discover(5);
  assert.deepEqual(again.checked, []);
  assert(again.rows.every(row => row.reused));
  assert.deepEqual(again.rows.map(row => row.eligible), [1, 0, 0, 0, 0, 0]);
});

test("recheck takes one historical timing skip, locks its identity and requires a separate manual repair", async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "fanhao-one-lead-"));
  const media = path.join(root, "media"), folder = path.join(media, "album"), child = path.join(folder, "nested");
  fs.mkdirSync(child, {recursive:true});
  const target = path.join(folder, "target.mp4"), nal = path.join(folder, "nal.mp4");
  const changed = path.join(folder, "changed.mp4"), queued = path.join(child, "queued.mp4");
  const other = path.join(child, "unrelated.mp4"), output = copyPath(target);
  const dbFile = path.join(root, "queue.sqlite"), corePath = path.join(root, "core.sqlite");
  const db = openStore(dbFile);
  initStore(db);
  const app = createFrameOrderRuntime({
    roots:[media], dbFile, corePath, ffprobePath:process.env.FFPROBE_PATH || "ffprobe",
    requireLocalAdmin:()=>true, readJsonBody:req=>req.body, sendJson:(res,status,value)=>Object.assign(res,{status,value})
  });
  t.after(async () => {
    await app.stop();
    db.close();
    for (const file of [target,nal,changed,queued,other,output,dbFile,dbFile+"-wal",dbFile+"-shm",corePath]) {
      if (fs.existsSync(file)) fs.unlinkSync(file);
    }
    for (const dir of [path.dirname(output),child,folder,media,root]) if (fs.existsSync(dir)) fs.rmdirSync(dir);
  });
  const endpoint = "http://localhost/api/fanhao/frame-order/";
  async function post(body, action = "create") {
    const res = {};
    await app.routeApi({method:"POST", body}, res, new URL(endpoint + action));
    return res;
  }
  const getJob = id => db.prepare("SELECT * FROM jobs WHERE id=?").get(id);
  const entries = id => db.prepare("SELECT * FROM files WHERE job=?").all(id);
  async function done(id) {
    for (let i = 0; i < 400; i++) {
      const job = getJob(id);
      if (job.state === "done") return;
      assert(["queued","running"].includes(job.state), job.message);
      await wait(25);
    }
    assert.fail("timed out waiting for local fixture job " + id);
  }
  const drive = driveOf(media);
  const seed = db.prepare("INSERT INTO jobs(id,kind,root,folder,drive,only4k,quick,created,state,parent) VALUES(?,?,?,?,?,0,1,?,?,?)");
  seed.run(1,"scan",media,media,drive,Date.now(),"done",null);
  seed.run(2,"repair",media,media,drive,Date.now(),"done",1);
  const bytes = setTicks(encodeLeadSource(target, 3), Array.from({length:180}, (_, i) =>
    i < 6 ? 480 - i%2 : 400 + Number(i === 85)), 806);
  const stamp = file => signature(fs.lstatSync(file, {bigint:true}));
  function skip(file, reason = "帧时长变化较大，无法确认是独立片段的边界") {
    fs.writeFileSync(file, bytes);
    const sig = stamp(file);
    const original = db.prepare("INSERT INTO files(job,file,signature,state,eligible,note) VALUES(1,?,?,'risk',0,?)")
      .run(file,sig,"B 0.04s → B 0s · 已跳过，保留原片 · " + reason).lastInsertRowid;
    return db.prepare("INSERT INTO files(job,file,signature,state,original,note) VALUES(2,?,?,'skip',?,?)")
      .run(file,sig,original,"已保留原片 · " + reason).lastInsertRowid;
  }
  const id = skip(target), nalId = skip(nal,"第 8 帧的 NAL 长度与 MP4 索引不符，无法安全重建");
  const changedId = skip(changed), queuedId = skip(queued);
  fs.appendFileSync(changed, "modified");
  fs.writeFileSync(other, "not an MP4");
  const before = [target,nal,changed,other].map(stamp), history = [entries(1),entries(2)];
  const recheck = id => post({kind:"scan",recheck:id});
  async function duplicate(scan) {
    const count = () => db.prepare("SELECT count(*) n FROM jobs").get().n;
    const before = count(), response = await recheck(id);
    assert.equal(count(), before, "a repeated request must not enqueue another scan");
    if (response.status === 202) assert.equal(response.value.id, scan);
    else assert.equal(response.status, 400);
  }
  for (const invalid of [null, 0, -1, 1.5, String(id), [id], 999999, entries(1)[0].id, nalId, changedId]) {
    assert.equal((await recheck(invalid)).status, 400);
  }
  assert.equal(db.prepare("SELECT count(*) n FROM jobs").get().n, 2);
  // Make the schedule deterministic while testing duplicate requests and a
  // source changed after the initial identity check. No other worker is used.
  seed.run(3,"scan",media,media,drive,Date.now(),"running",null);
  const request = {kind:"scan",recheck:id};
  let created = await post({...request,root,folder:child,file:other,ids:[nalId],only4k:true,quick:false,
    automatic:true,autoDeleteDamaged:true,replaceSource:true});
  if (created.status === 400) created = await post(request);
  assert.equal(created.status, 202, JSON.stringify(created.value));
  const scan = created.value.id;
  const job = getJob(scan);
  assert.equal(job.recheckOf, id);
  assert.deepEqual([job.state,job.kind,job.root,job.folder,job.drive,job.only4k,job.quick,job.automatic,job.autoDeleteDamaged,job.replaceSource],
    ["queued","scan",media,folder,drive,0,1,0,0,0]);
  assert.equal(db.prepare("SELECT count(*) n FROM dirs").get().n, 0);
  assert.deepEqual(entries(scan).map(f=>[f.file,f.signature]), [[target,stamp(target)]]);
  assert.equal((await post({id:scan,enabled:true,replaceSource:true}, "automatic")).status, 400);
  assert.equal(getJob(scan).automatic, 0);
  assert.equal(getJob(scan).replaceSource, 0);
  await duplicate(scan);
  const second = await recheck(queuedId);
  assert.equal(second.status, 202);
  fs.appendFileSync(queued, "changed while queued");
  db.prepare("UPDATE jobs SET state='done' WHERE id=3").run();
  assert.equal((await post({id:scan}, "pause")).status, 202);
  assert.equal((await post({id:scan}, "resume")).status, 202);
  await done(scan);
  await done(second.value.id);
  const [result] = entries(scan);
  assert.equal(entries(scan).length, 1);
  assert.equal(result.file, target);
  assert(result.state === "risk" && result.eligible === 1 && !result.reused && result.backwards > 0);
  assert.equal(db.prepare("SELECT count(*) n FROM jobs WHERE kind='repair'").get().n, 1);
  assert(!fs.existsSync(path.dirname(output)));
  assert(!fs.existsSync(corePath));
  assert.deepEqual([entries(1),entries(2)], history);
  const raced = entries(second.value.id);
  assert.equal(raced.length, 1);
  assert(raced[0].state === "error" && !raced[0].eligible && raced[0].signature !== stamp(queued),
    "a queued recheck must never silently adopt the replacement file");
  assert.match(raced[0].note, /源文件已变更/);
  await duplicate(scan);
  const manual = {kind:"repair",parent:scan,ids:[result.id]};
  assert.equal((await post(manual)).status, 400);
  assert.equal((await post({...manual,ids:[result.id,nalId],confirm:true})).status, 400);
  const repair = await post({...manual,confirm:true,replaceSource:false});
  assert.equal(repair.status, 202, JSON.stringify(repair.value));
  await done(repair.value.id);
  assert.deepEqual(entries(repair.value.id).map(f=>[f.file,f.state,f.output]), [[target,"saved",output]]);
  assert.equal((await recheck(id)).status, 400);
  assert.equal(db.prepare("SELECT count(*) n FROM jobs WHERE recheckOf=?").get(id).n, 1);
  assert.deepEqual([target,nal,changed,other].map(stamp), before);
  assert.deepEqual([entries(1),entries(2)], history);
});
