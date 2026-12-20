import assert from "node:assert/strict";
import child from "node:child_process";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { isMainThread, parentPort, Worker, workerData } from "node:worker_threads";
import { rebuild } from "../src/modules/fanhao/server/frame-order/mp4.js";
import { copyPath, driveOf, initStore, openStore, signature } from "../src/modules/fanhao/server/frame-order/store.js";

const ffprobePath = process.env.FFPROBE_PATH || "ffprobe";
const options = { windowsHide:true, timeout:30000, encoding:"utf8" };

// Instrument only this fixture's private worker. The real copy, verification,
// probe, recovery, retry classification and publication code all run.
async function exercise() {
  const { file, fault, media, type } = workerData;
  const { openSync, readSync, closeSync, fsyncSync } = fs;
  const audit = { opens:[], injected:false };
  let source, writer, copy, pass = 0;
  fs.openSync = (name, mode, ...args) => {
    const fd = openSync(name,mode,...args);
    if (name === file && mode === "r") {
      source = fd;
      audit.opens.push("source" + ++pass);
    } else if (typeof name === "string" && (name.endsWith(".part") || name === copyPath(file))) {
      copy = name;
      audit.opens.push(mode);
      if (mode === "wx+") writer = fd;
    }
    return fd;
  };
  fs.fsyncSync = fd => {
    if (fd === writer) audit.opens.push("fsync");
    return fsyncSync(fd);
  };
  fs.closeSync = fd => {
    if (fd === writer) { audit.opens.push("close"); writer = undefined; }
    if (fd === source) source = undefined;
    return closeSync(fd);
  };
  fs.readSync = (fd,bytes,offset,length,pos) => {
    const n = readSync(fd,bytes,offset,length,pos);
    const target = fault === "first" && pass === 1 ? media : fault === "index" && pass === 2 ? type : -1;
    if (fd === source && !audit.injected && target >= pos && target < pos+n) {
      bytes[offset+target-pos] ^= 1;
      audit.injected = true;
    }
    return n;
  };
  const spawn = child.spawn;
  child.spawn = (...args) => {
    const proc = spawn(...args);
    if (fault === "modified" && !audit.injected) {
      proc.once("close",() => { fs.utimesSync(copy,1000000000,1000000000); audit.injected = true; });
    }
    return proc;
  };
  syncBuiltinESMExports();
  await import("../src/modules/fanhao/server/frame-order/worker.js");
  parentPort.postMessage({audit});
}

function movie(name, fast) {
  child.execFileSync(process.env.FFMPEG_PATH || "ffmpeg",[
    "-v","error","-nostdin","-n","-f","lavfi","-i","testsrc2=size=96x64:rate=30:duration=4",
    "-f","lavfi","-i","sine=duration=4","-c:a","aac","-c:v","libx264","-threads","1",
    "-g","60","-bf","3","-x264-params","b-adapt=0:b-pyramid=none:scenecut=0",
    ...(fast ? ["-movflags","+faststart"] : []),name
  ],options);
  let bytes = fs.readFileSync(name), type = bytes.indexOf("moov");
  bytes.write("free",bytes.indexOf("ctts",type));
  if (fast) {
    // Split the four-byte moov type across two 4 MiB copy buffers.
    const gap = Buffer.alloc(4*1024**2-2-type);
    gap.writeUInt32BE(gap.length);
    gap.write("free",4);
    for (let p=bytes.indexOf("stco",type); p>0 && p<bytes.indexOf("mdat"); p=bytes.indexOf("stco",p+4)) {
      for (let i=0; i<bytes.readUInt32BE(p+8); i++) {
        const at = p+12+4*i;
        bytes.writeUInt32BE(bytes.readUInt32BE(at)+gap.length,at);
      }
    }
    bytes = Buffer.concat([bytes.subarray(0,type-4),gap,bytes.subarray(type-4)]);
    type += gap.length;
  }
  fs.writeFileSync(name,bytes);
  const audio = JSON.parse(child.execFileSync(ffprobePath,["-v","error","-select_streams","a:0",
    "-show_entries","packet=pos,size","-of","json",name],options)).packets.find(p=>Number(p.size)>64);
  return { bytes, type, media:Number(audio.pos)+32 };
}

if (!isMainThread) await exercise();
else test("the repair worker closes the writer and independently verifies both files before replacement", async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(),"frame-order-reopen-"));
  const dbFile = path.join(root,"queue.sqlite"), dir = path.join(root,".fanhao-frame-order");
  const db = openStore(dbFile);
  initStore(db);
  t.after(() => {
    db.close();
    if (fs.existsSync(dir)) {
      for (const f of fs.readdirSync(dir)) fs.unlinkSync(path.join(dir,f));
      fs.rmdirSync(dir);
    }
    for (const f of fs.readdirSync(root)) fs.unlinkSync(path.join(root,f));
    fs.rmdirSync(root);
  });
  const tail = movie(path.join(root,"tail.mp4"),false);
  const front = movie(path.join(root,"front.mp4"),true);
  await t.test("segmented writes are bounded, flush periodically and detect even one altered byte", () => {
    const gap = Buffer.alloc(33 * 1024 ** 2);
    gap.writeUInt32BE(gap.length);
    gap.write("free",4);
    const input = path.join(root,"segmented.mp4"), output = path.join(root,"segmented.part");
    fs.writeFileSync(input,Buffer.concat([tail.bytes.subarray(0,tail.type-4),gap,tail.bytes.subarray(tail.type-4)]));
    const source = fs.openSync(input,"r"), dest = fs.openSync(output,"wx+");
    const {writeSync,fsyncSync} = fs;
    let max = 0, flushes = 0, corrupt = false;
    try {
      fs.writeSync = (fd,b,off,n,p) => {
        if (fd===dest) max = Math.max(max,n);
        // Exercise partial writes before a flush boundary too.
        return writeSync(fd,b,off,Math.min(n,700000),p);
      };
      fs.fsyncSync = fd => {
        flushes++;
        if (corrupt) writeSync(fd,Buffer.from([255]),0,1,0);
        if (corrupt === "once") corrupt = false;
        return fsyncSync(fd);
      };
      const stages = new Set();
      rebuild(source,dest,stage=>stages.add(stage),{segmented:true,reopen:()=>({source,output:dest})});
      assert(max>0 && max<=1024**2);
      assert.equal(flushes,2);
      assert.deepEqual([...stages].slice(-3),["分段写入修复副本","核对副本","复核原片"]);
      const differences = [];
      const onDifference = (phase,offset)=>differences.push([phase,offset]);
      corrupt = "once";
      rebuild(source,dest,undefined,{segmented:true,onDifference,reopen:()=>({source,output:dest})});
      assert.deepEqual(differences,[["staged",0]]);
      const offset = 5*4*1024**2, changed = Buffer.from([42]);
      const reopen = () => {
        writeSync(dest,changed,0,1,offset+15);
        return { source, output:dest };
      };
      assert.throws(()=>rebuild(source,dest,undefined,{segmented:true,onDifference,reopen}),/副本校验失败.*SHA-256/);
      assert.deepEqual(differences.at(-1),["reopened",offset]);
      const before = fs.readFileSync(output);
      assert.throws(()=>rebuild(source,dest,undefined,{segmented:true,verifyOnly:true,onDifference}),/副本校验失败.*SHA-256/);
      assert(fs.readFileSync(output).equals(before));
      corrupt = true;
      assert.throws(()=>rebuild(source,dest,undefined,{segmented:true}),/副本校验失败.*SHA-256/);
    } finally {
      fs.writeSync = writeSync;
      fs.fsyncSync = fsyncSync;
      fs.closeSync(dest);
      fs.closeSync(source);
    }
  });
  let id = 10;
  async function run(fixture,fault="",replaceSource=true) {
    const { bytes, media, type } = fixture;
    const job = {kind:"repair",id:++id,root,folder:root,drive:driveOf(root),replaceSource};
    const file = path.join(root,"input-"+id+".mp4"), copy = copyPath(file);
    fs.writeFileSync(file,bytes,{flag:"wx"});
    const sig = signature(fs.statSync(file,{bigint:true}));
    const original = db.prepare("INSERT INTO files(job,file,state,signature,eligible) VALUES(1,?,'risk',?,1)").run(file,sig).lastInsertRowid;
    const row = db.prepare("INSERT INTO files(job,file,state,signature,bytes,original) VALUES(?,?,'pending',?,?,?)")
      .run(id,file,sig,bytes.length,original).lastInsertRowid;
    if (fault.startsWith("recover")) {
      fs.mkdirSync(dir,{recursive:true});
      const temp = path.join(dir,"10000000-0000-0000-0000-000000000000.part");
      const source = fs.openSync(file,"r"), dest = fs.openSync(temp,"wx+");
      try {
        rebuild(source,dest);
        if (fault === "recoverChanged") {
          const last = fs.fstatSync(dest).size-1, byte = Buffer.alloc(1);
          fs.readSync(dest,byte,0,1,last);
          byte[0] ^= 1;
          fs.writeSync(dest,byte,0,1,last);
        }
      } finally { fs.closeSync(source); fs.closeSync(dest); }
      fs.linkSync(temp,copy);
      const s = fs.statSync(temp,{bigint:true});
      db.prepare("UPDATE files SET temp=?,tempId=? WHERE id=?").run(temp,[s.dev,s.ino].join(":"),row);
    }
    const worker = new Worker(new URL(import.meta.url),{workerData:{file,media,type,fault,job,dbFile,ffprobePath,control:new SharedArrayBuffer(4)}});
    let audit, failed;
    await new Promise((resolve,reject) => {
      worker.on("message",event=>{ if (event.audit) audit=event.audit; if (event.failed) failed=event.failed; });
      worker.once("error",reject);
      worker.once("exit",resolve);
    });
    assert(!failed,failed);
    const result = db.prepare("SELECT * FROM files WHERE id=?").get(row);
    assert(!db.prepare("SELECT 1 FROM repair_retries WHERE id=?").get(row));
    const expected = fault.startsWith("recover") ? ["source1","r","r"] : ["source1","wx+","fsync","close","r"];
    if (replaceSource) expected.push("source2");
    assert.deepEqual(audit.opens,expected);
    if (fault && !fault.startsWith("recover")) assert(audit.injected);
    if (!replaceSource || result.state !== "saved") assert(fs.readFileSync(file).equals(bytes));
    if (result.state === "saved") {
      assert(!result.temp && !result.tempId);
      if (fixture === front) assert.equal(fs.readFileSync(result.output).toString("ascii",type,type+4),"free");
    } else {
      assert.equal(result.state,"error");
      assert.equal(result.output,null);
      assert.equal(fs.existsSync(copy),fault === "recoverChanged");
    }
    return result;
  }
  await t.test("copy mode rereads only the copy",async()=>assert.equal((await run(tail,"",false)).state,"saved"));
  await t.test("in-place replacement handles a split front moov",async()=>assert.equal((await run(front)).state,"saved"));
  await t.test("one faulty audio read cannot become the new original",async()=>assert.match((await run(tail,"first")).note,/原片复核失败.*SHA-256/));
  await t.test("both positions of the source index are verified",async()=>{
    for (const fixture of [tail,front]) assert.match((await run(fixture,"index")).note,/原片复核失败.*索引/);
  });
  await t.test("a timestamp change during probing prevents publication",async()=>assert.match((await run(tail,"modified")).note,/副本复检期间文件已变化/));
  await t.test("an interrupted hard link is verified read-only",async()=>assert.equal((await run(tail,"recover")).state,"saved"));
  await t.test("an altered hard link cannot be adopted",async()=>assert.match((await run(tail,"recoverChanged")).note,/写入的索引不一致/));
});
