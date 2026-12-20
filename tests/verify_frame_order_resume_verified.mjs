import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { setTimeout as wait } from "node:timers/promises";
import { rebuild } from "../src/modules/fanhao/server/frame-order/mp4.js";
import { createFrameOrderRuntime } from "../src/modules/fanhao/server/frame-order/runtime.js";
import { copyPath, driveOf, initStore, openStore, signature } from "../src/modules/fanhao/server/frame-order/store.js";

const ffprobe = process.env.FFPROBE_PATH || "ffprobe";
const options = {windowsHide:true,timeout:30000,encoding:"utf8"};
const stamp = file => signature(fs.statSync(file,{bigint:true}));

function buildPair(original,candidate) {
  execFileSync(process.env.FFMPEG_PATH || "ffmpeg",[
    "-nostdin","-v","error","-n","-f","lavfi","-i","testsrc2=size=96x64:rate=30:duration=4",
    "-f","lavfi","-i","sine=duration=4","-c:v","libx264","-threads","1","-g","60","-bf","3",
    "-x264-params","b-adapt=0:b-pyramid=none:scenecut=0","-c:a","aac","-f","mp4",original
  ],options);
  const bytes = fs.readFileSync(original);
  const ctts = bytes.indexOf("ctts",bytes.indexOf("moov"));
  assert(ctts > bytes.indexOf("mdat"));
  bytes.write("free",ctts);
  fs.writeFileSync(original,bytes);
  const input = fs.openSync(original,"r"), output = fs.openSync(candidate,"wx+");
  try { assert.equal(rebuild(input,output).count,120); }
  finally { fs.closeSync(input); fs.closeSync(output); }
}

for (const [phase,fault] of [
  ["before swap",null], ["before swap","audio"],
  ["after swap",null], ["after swap","audio"],
  ["after backup cleanup",null], ["after backup cleanup","timing"]
]) test("resume verified "+phase+" with "+(fault ? "corrupt "+fault : "valid content"),async t=>{
  const root = fs.mkdtempSync(path.join(os.tmpdir(),"frame-resume-verified-"));
  const dbFile = path.join(root,"queue.sqlite"), db = openStore(dbFile);
  const file = path.join(root,"source.mp4"), output = copyPath(file), dir = path.dirname(output);
  const backup = path.join(dir,"11111111-1111-1111-1111-111111111111.rollback");
  const temp = path.join(dir,"22222222-2222-2222-2222-222222222222.part");
  const paths = [file,output,backup,temp];
  let updates = 0;
  const runtime = createFrameOrderRuntime({roots:[root],dbFile,ffprobePath:ffprobe,
    requireLocalAdmin:()=>true,readJsonBody:req=>req.body,onIndexChanged:()=>updates++,
    sendJson:(res,status,data)=>Object.assign(res,{status,data})});
  t.after(async()=>{
    await runtime.stop();
    db.close();
    for (const f of [...paths,dbFile,dbFile+"-shm",dbFile+"-wal"]) if (fs.existsSync(f)) fs.unlinkSync(f);
    if (fs.existsSync(dir)) fs.rmdirSync(dir);
    fs.rmdirSync(root);
  });
  initStore(db);
  fs.mkdirSync(dir);
  const swapped = phase !== "before swap";
  const original = swapped ? backup : file, candidate = swapped ? file : output;
  buildPair(original,candidate);
  const before = stamp(original), size = fs.statSync(original).size;
  const valid = fs.readFileSync(candidate);
  if (fault) {
    const damaged = Buffer.from(valid);
    if (fault === "audio") {
      // Decoding the video alone cannot detect this changed audio payload.
      const packet = JSON.parse(execFileSync(ffprobe,["-v","error","-select_streams","a:0",
        "-show_entries","packet=pos,size","-of","json",candidate],options)).packets.find(p=>Number(p.size)>64);
      damaged[Number(packet.pos)+32] ^= 1;
    } else {
      const type = damaged.indexOf("ctts",damaged.indexOf("moov"));
      assert(type>0);
      damaged.write("free",type);
    }
    fs.writeFileSync(candidate,damaged);
  }
  // Deliberately register the post-damage signature. A metadata-only
  // resumption would accept the broken copy and discard the good source.
  const after = stamp(candidate);
  const seed = db.prepare("INSERT INTO jobs(id,kind,root,folder,drive,only4k,quick,created,state,parent,replaceSource) " +
    "VALUES(?,?,?,?,?,0,1,0,?,?,1)");
  seed.run(1,"scan",root,root,driveOf(root),"done",null);
  seed.run(2,"repair",root,root,driveOf(root),"paused",1);
  db.prepare("INSERT INTO files(id,job,file,state,eligible,signature,bytes) VALUES(1,1,?,'risk',1,?,?)")
    .run(file,before,size);
  db.prepare("INSERT INTO files(id,job,file,state,original,signature,bytes,output,outputSig) VALUES(2,2,?,'verified',1,?,?,?,?)")
    .run(file,before,size,output,after);
  if (swapped) {
    db.prepare("INSERT INTO swaps(id,backup,before,after) VALUES(2,?,?,?)").run(backup,before,after);
    if (phase === "after backup cleanup") fs.unlinkSync(backup);
  } else {
    // The worker may have recorded verification before unlinking its part.
    fs.linkSync(output,temp);
    const stat = fs.statSync(temp,{bigint:true});
    db.prepare("UPDATE files SET temp=?,tempId=? WHERE id=2").run(temp,[stat.dev,stat.ino].join(":"));
  }
  const files = () => db.prepare("SELECT * FROM files ORDER BY id").all();
  const swaps = () => db.prepare("SELECT * FROM swaps").all();
  const previousRows = files(), previousSwaps = swaps();
  const disk = paths.map(f=>fs.existsSync(f) ? {sig:stamp(f),bytes:fs.readFileSync(f)} : null);
  const res = {};
  await runtime.routeApi({method:"POST",body:{id:2}},res,new URL("http://frame-order.test/api/fanhao/frame-order/resume"));
  assert.equal(res.status,202,res.data?.error);
  const current = db.prepare("SELECT state,message FROM jobs WHERE id=2");
  for (let i=0; i<500 && ["running","queued"].includes(current.get().state); i++) await wait(20);
  const job = current.get();
  assert.equal(job.state,fault ? "failed" : "done",job.message);
  assert.equal(updates,fault ? 0 : 1);
  if (fault) {
    if (fault === "audio") assert.match(job.message,/SHA-256/);
    assert.deepEqual(files(),previousRows);
    assert.deepEqual(swaps(),previousSwaps);
    for (const [i,f] of paths.entries()) {
      assert.equal(fs.existsSync(f),!!disk[i]);
      if (disk[i]) {
        assert.equal(stamp(f),disk[i].sig);
        assert(fs.readFileSync(f).equals(disk[i].bytes));
      }
    }
  } else {
    const [scan,repair] = files();
    assert.deepEqual([scan.state,scan.eligible,repair.state,repair.output],["fixed",0,"saved",file]);
    assert.equal(scan.signature,after);
    assert.equal(repair.signature,after);
    assert.equal(repair.temp,null);
    assert.equal(repair.tempId,null);
    assert.deepEqual(swaps(),[]);
    assert(fs.readFileSync(file).equals(valid));
    for (const f of [output,backup,temp]) assert(!fs.existsSync(f));
  }
});
