import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { createFrameOrderRuntime } from "../src/modules/fanhao/server/frame-order/runtime.js";
import { atomic, copyPath, initStore, openStore, signature, skipMissingSource } from "../src/modules/fanhao/server/frame-order/store.js";
import { MEDIA_HASH_MISMATCH } from "../src/modules/fanhao/server/frame-order/mp4.js";

const missing = (file,op="lstat") => "ENOENT: no such file or directory, "+op+" '"+file+"'";

async function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(),"frame-remove-results-"));
  const dbFile = path.join(root,"queue.sqlite"), db = openStore(dbFile);
  initStore(db);
  const create = () => createFrameOrderRuntime({roots:[root],dbFile,requireLocalAdmin:(req,res)=>{
    if (!req.admin) res.status=403;
    return req.admin;
  },
    readJsonBody:req=>req.body,sendJson:(res,status,data)=>Object.assign(res,{status,data})});
  let app = create();
  t.after(async()=>{
    await app.stop();
    db.close();
    const dir = path.join(root,".fanhao-frame-order");
    if (fs.existsSync(dir)) {
      for (const file of fs.readdirSync(dir)) fs.unlinkSync(path.join(dir,file));
      fs.rmdirSync(dir);
    }
    for (const file of fs.readdirSync(root)) fs.unlinkSync(path.join(root,file));
    fs.rmdirSync(root);
  });
  const url = suffix => new URL("http://frame-order.test/api/fanhao/frame-order"+suffix);
  async function call(suffix,body,status=200,admin=true) {
    const res = {};
    assert(await app.routeApi({method:body ? "POST" : "GET",body,admin},res,url(suffix)));
    assert.equal(res.status,status,res.data?.error);
    return res.data;
  }
  const get = async(id,filter="")=>{
    const data = await call("?id="+id+filter);
    assert.equal(data.canRemoveResolved,true);
    return {...data, job:data.jobs.find(j=>j.id===id)};
  };
  const remove = (body,status)=>call("/remove-resolved",{confirm:true,...body},status);
  const job = (id,kind="repair",drive=root,state="done")=>db.prepare(
    "INSERT INTO jobs(id,kind,root,folder,drive,only4k,quick,created,state) VALUES(?,?,?,?,'volume:fixture',0,1,0,?)")
    .run(id,kind,drive,drive,state);
  function add(id,file,state,original=null,note="",sig="v1") {
    return db.prepare("INSERT INTO files(job,file,state,original,note,signature,eligible) VALUES(?,?,?,?,?,?,?)")
      .run(id,file,state,original,note,sig,Number(state==="risk")).lastInsertRowid;
  }
  // Open first so test cases can also exercise live receipts written by an
  // older worker after startup, before the existing migration runs again.
  await call("");
  return {root,db,add,job,call,get,remove,play:file=>app.playbackCopy({path:file}),
    restart:async()=>{await app.stop();app=create();}};
}

test("removal crosses pages, is durable, and preserves playback and retry history",async t=>{
  const {root,db,add,job,get,call,remove,play,restart} = await fixture(t);
  job(1,"scan"); job(2); job(3); job(4);
  for (let i=0;i<51;i++) add(1,"fixed-"+i,"fixed");
  const file = path.join(root,"copy.mp4"), copy = copyPath(file);
  fs.mkdirSync(path.dirname(copy));
  fs.writeFileSync(file,"source");
  fs.writeFileSync(copy,"repaired");
  const sourceSig = signature(fs.statSync(file,{bigint:true}));
  const entry = add(1,file,"risk",null,"",sourceSig);
  const saved = add(2,file,"saved",entry,"",sourceSig);
  db.prepare("UPDATE files SET output=?,outputSig=? WHERE id=?").run(copy,signature(fs.statSync(copy,{bigint:true})),saved);
  const retry = add(1,"retry","risk");
  add(2,"retry","error",retry,MEDIA_HASH_MISMATCH,"old");
  add(3,"retry","saved",retry);
  for (const op of ["lstat","open"]) {
    const name = "test '"+op+"'.mp4";
    const note = op === "lstat" ? missing(name) : "重试 1 次仍失败，未替换原片 · "+missing(name,op)+" · 首次失败原因 "+MEDIA_HASH_MISMATCH;
    add(2,name,"error",add(1,name,"risk"),note);
  }
  const absent = add(2,"gone","pending",add(1,"gone","risk",null,"已有备注"));
  atomic(db,()=>assert(skipMissingSource(db,db.prepare("SELECT * FROM files WHERE id=?").get(absent))));
  add(1,"deleted","deleted");
  for (let i=0;i<52;i++) add(1,"todo-"+i,"risk");
  const before = db.prepare("SELECT * FROM files ORDER BY id").all();
  const one = await get(1,"&q=todo-0");
  assert.deepEqual([one.total,one.job.fileCount,one.job.removableFixed,one.job.removableMissing],[1,109,53,4]);
  assert.equal(one.jobs.find(j=>j.id===2).removableFixed,2);
  assert.deepEqual(await remove({id:1}),{removed:57,fixed:53,missing:4});
  assert.deepEqual(await remove({id:1}),{removed:0,fixed:0,missing:0});
  const next = await get(1,"&page=1&filter=issues");
  assert.deepEqual(next.rows.map(r=>r.file),["todo-50","todo-51"]);
  assert.deepEqual([next.total,next.job.fileCount,next.job.removedResolved],[52,52,57]);
  assert.deepEqual(next.job.counts,{risk:52});
  assert.equal((await get(1,"&q=copy")).total,0);
  assert.equal((await get(2)).total,5);
  assert.deepEqual(await remove({id:2}),{removed:5,fixed:2,missing:3});
  assert.equal((await get(3)).total,1);
  assert.deepEqual(db.prepare("SELECT * FROM files ORDER BY id").all(),before);
  await call("/create",{kind:"repair",parent:1,confirm:true,ids:[entry]},400);
  await restart();
  assert.equal((await get(1)).total,52);
  assert.equal((await get(2)).total,0);
  assert.equal((await play(file)).path,copy);
  assert.equal(fs.readFileSync(file,"utf8"),"source");
  assert.equal(fs.readFileSync(copy,"utf8"),"repaired");
  db.prepare("UPDATE files SET state='lost' WHERE id=?").run(saved);
  assert.equal((await get(1,"&filter=ready&q=copy")).total,1);
  assert.equal((await get(2)).rows[0].state,"lost");
  add(4,file,"saved",entry,"",sourceSig);
  const again = await get(1,"&q=copy");
  assert.equal(again.rows[0].repair,"saved");
  assert.equal(again.job.removableFixed,1);
  assert.deepEqual(await remove({id:1}),{removed:1,fixed:1,missing:0});
});

test("only exact source failures qualify and protected or unfinished rows remain",async t=>{
  const {add,job,db,remove,get} = await fixture(t);
  job(1,"scan"); job(2); job(3,"repair","G:/","paused");
  function failure(name,note,state="error") {
    return add(2,name,state,add(1,name,"risk"),note);
  }
  failure("gone",missing("gone"));
  failure("write","ENOENT: no such file or directory, write");
  failure("part",missing("part.tmp","open"));
  failure("text","副本校验失败 · "+missing("text"));
  failure("hash",MEDIA_HASH_MISMATCH);
  failure("nal","已保留原片 · 第 3 帧的 NAL 长度与 MP4 索引不符，无法安全重建","skip");
  failure("ordinary","不在 4K 范围","skip");
  failure("pending",missing("pending"),"pending");
  failure("verified",missing("verified"),"verified");
  db.prepare("UPDATE files SET temp='held.part',tempId='held' WHERE id=?").run(failure("held",missing("held")));
  db.prepare("INSERT INTO swaps VALUES(?,'a','b','c')").run(failure("swap",missing("swap")));
  const running = add(1,"later","risk");
  add(2,"later","error",running,missing("later"));
  add(3,"later","pending",running);
  assert.deepEqual(await remove({id:2}),{removed:1,fixed:0,missing:1});
  assert.deepEqual(await remove({id:1}),{removed:1,fixed:0,missing:1});
  assert.equal((await get(2)).total,11);
  assert.equal(db.prepare("SELECT count(*) n FROM swaps").get().n,1);
  assert.equal((await get(3)).job.counts.pending,1);
});

test("older failures require a matching later absence or confirmed in-place installation",async t=>{
  const {add,job,get,remove,db} = await fixture(t);
  job(1,"scan"); job(2); job(3); job(4); job(5,"scan");
  for (const name of ["same","different-version","other-entry","newer-failure","held"]) {
    const scan = add(1,name,"risk");
    const earlier = add(2,name,"error",scan,MEDIA_HASH_MISMATCH);
    add(3,name,"error",name==="other-entry" ? add(5,name,"risk") : scan,missing(name),
      name==="different-version" ? "changed" : "v1");
    if (name==="newer-failure") add(4,name,"error",scan,MEDIA_HASH_MISMATCH);
    if (name==="held") db.prepare("UPDATE files SET temp='partial' WHERE id=?").run(earlier);
  }
  for (const name of ["fixed-error","fixed-skip","uncorroborated","copy-only","different-sig"]) {
    const scan = add(1,name,"risk");
    add(2,name,name==="fixed-skip" ? "skip" : "error",scan,MEDIA_HASH_MISMATCH);
    const newer = add(5,name,"fixed",null,"","v2");
    const repair = add(3,name,"saved",newer,"",name==="different-sig" ? "v3" : "v2");
    if (name!=="uncorroborated") db.prepare("UPDATE files SET state='fixed',signature='v2',output=file WHERE id=?").run(scan);
    db.prepare("UPDATE files SET output=? WHERE id=?").run(name==="copy-only" ? "elsewhere" : name,repair);
  }
  const result = await get(2);
  assert.equal(result.job.removableFixed,2);
  assert.equal(result.job.removableMissing,1);
  assert.deepEqual(result.rows.filter(r=>r.state==="saved").map(r=>r.file),["fixed-error","fixed-skip"]);
  assert.deepEqual(await remove({id:2}),{removed:3,fixed:2,missing:1});
  assert.deepEqual((await get(2)).rows.map(r=>r.file),
    ["different-version","other-entry","newer-failure","held","uncorroborated","copy-only","different-sig"]);
});

test("a concurrent completion cannot split counts and rows across two GET snapshots",async t=>{
  const {add,job,get,db} = await fixture(t);
  job(1,"scan");
  job(2,"repair","G:/active","running");
  const row = add(2,"work","pending",add(1,"work","risk"));
  const finish = db.prepare("UPDATE files SET state='saved' WHERE id=?");
  const prepare = DatabaseSync.prototype.prepare;
  let changed = false;
  t.mock.method(DatabaseSync.prototype,"prepare",function(sql,...args) {
    if (!changed && sql.startsWith("SELECT count(*) n FROM visible_frame_results")) {
      changed = true;
      finish.run(row); // the fixture connection writes while the runtime reads
    }
    return prepare.call(this,sql,...args);
  });
  const before = await get(2,"&hideFixed=1");
  assert(changed);
  assert.equal(before.job.counts.pending,1);
  assert.equal(before.rows[0].state,"pending");
  const after = await get(2,"&hideFixed=1");
  assert.equal(after.job.removableFixed,1);
  assert.equal(after.total,0);
});

test("drive, UNC and all-completed removals are scoped, atomic and idempotent",async t=>{
  const {add,job,get,remove,call,db} = await fixture(t);
  job(1,"scan");
  for (const [id,root,state] of [[2,"G:/one"],[3,"g:/two"],[4,"O:/"],[5,"//srv/share/a"],
    [6,"//srv/other/a"],[7,"G:/active","running"],[8,"G:/paused","paused"],[9,"G:/fail","failed"]]) {
    job(id,"repair",root,state);
    add(id,"fixed-"+id,"saved",add(1,"fixed-"+id,"fixed"));
    add(id,"gone-"+id,"error",add(1,"gone-"+id,"risk"),missing("gone-"+id));
    add(id,"keep-"+id,"error",add(1,"keep-"+id,"risk"),MEDIA_HASH_MISMATCH);
  }
  const active = add(7,"active","pending",add(1,"active","risk"));
  for (const body of [{id:1,confirm:false},{id:999},{id:2,all:true},{kind:"scan",all:true},{kind:"repair"},
    {kind:"repair",drive:"G:/one"},{kind:"repair",drive:"G:",all:true}]) await remove(body,400);
  await call("/remove-resolved",{id:2,confirm:true},403,false);
  const all = {kind:"repair",all:true}, drive = {kind:"repair",drive:"G:"};
  db.exec("CREATE TRIGGER fail_marker BEFORE INSERT ON removed_resolved WHEN NEW.entry>5 BEGIN SELECT RAISE(ABORT,'rollback'); END");
  await remove(all,503);
  assert.equal(db.prepare("SELECT count(*) n FROM removed_resolved").get().n,0);
  db.exec("DROP TRIGGER fail_marker");
  assert.deepEqual(await remove(drive),{removed:4,fixed:2,missing:2});
  assert.deepEqual(await remove(drive),{removed:0,fixed:0,missing:0});
  assert.equal((await get(2)).job.fileCount,1);
  assert.equal((await get(3)).job.fileCount,1);
  assert.deepEqual(await remove({kind:"repair",drive:"//SRV/share/"}),{removed:2,fixed:1,missing:1});
  assert.equal((await get(5)).total,1);
  assert.equal((await get(6)).total,3);
  assert.deepEqual(await remove(all),{removed:4,fixed:2,missing:2});
  assert.deepEqual(await remove(all),{removed:0,fixed:0,missing:0});
  for (const id of [7,8,9]) assert.equal((await get(id)).job.removableFixed,1);
  assert.deepEqual(await remove({id:7}),{removed:2,fixed:1,missing:1});
  db.prepare("UPDATE files SET state='saved' WHERE id=?").run(active);
  const running = await get(7);
  assert.equal(running.job.state,"running");
  assert.equal(running.job.removableFixed,1);
  assert(running.rows.some(r=>r.id===active));
  assert.equal((await get(1)).job.removedResolved,0);
});
