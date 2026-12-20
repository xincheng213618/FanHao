import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { initDeletionLog } from "../src/modules/fanhao/server/frame-order/deletions.js";
import { createFrameOrderRuntime } from "../src/modules/fanhao/server/frame-order/runtime.js";
import { initStore, openStore, signature } from "../src/modules/fanhao/server/frame-order/store.js";
import { readJsonBody } from "../src/platform/server/request-io.js";
import { sendJson } from "../src/platform/server/responses.js";

test("redownload history API edits only the working list, preserving deletion receipts and restored files", async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(),"frame-order-history-"));
  const media = path.join(root,"media"), dbFile = path.join(root,"queue.sqlite"), corePath = path.join(root,"core.sqlite");
  fs.mkdirSync(media);
  const core = new DatabaseSync(corePath), queue = openStore(dbFile);
  const files = ["TEST-01-1.mp4","TEST-01-2.mp4","TEST-02.mp4","info.txt"].map(name=>path.join(media,name));
  let changed = 0;
  const create = () => createFrameOrderRuntime({
    roots:[media],dbFile,corePath,readJsonBody,sendJson,onIndexChanged:()=>changed++,
    requireLocalAdmin(req,res) {
      if (req.headers["x-fixture-admin"] === "yes") return true;
      sendJson(res,403,{error:"forbidden"});
      return false;
    }
  });
  let app = create();
  const server = http.createServer(async (req,res)=>{
    if (!await app.routeApi(req,res,new URL(req.url,"http://localhost"))) sendJson(res,404,{error:"route missing"});
  });
  t.after(async ()=>{
    await new Promise(resolve=>server.close(resolve));
    await app.stop();
    core.close();
    queue.close();
    for (const f of [...files,corePath,dbFile,dbFile+"-wal",dbFile+"-shm"]) if (fs.existsSync(f)) fs.unlinkSync(f);
    fs.rmdirSync(media);
    fs.rmdirSync(root);
  });
  await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));
  const base = "http://127.0.0.1:"+server.address().port+"/api/fanhao/frame-order";
  async function call(suffix,body,status=200,admin=true) {
    const res = await fetch(base+suffix,{method:body===undefined ? "GET" : "POST",
      headers:{"Content-Type":"application/json","X-Fixture-Admin":admin ? "yes" : "no"},
      body:JSON.stringify(body),signal:AbortSignal.timeout(5000)});
    const payload = await res.json();
    assert.equal(res.status,status,JSON.stringify(payload));
    return payload;
  }
  const history = async () => (await call("?history=1")).deleted;
  const remove = (ids,status) => call("/remove-history",{ids,confirm:true},status);
  async function restart() {
    await app.stop();
    app = create();
  }

  initStore(queue);
  await call("?history=1",undefined,403,false);
  await call("/remove-history",{ids:[1],confirm:true},403,false);
  assert.deepEqual(await history(),[]);
  initDeletionLog(core);
  core.exec("CREATE TABLE local_files(id INTEGER PRIMARY KEY,file_path TEXT,size INTEGER)");
  for (const [i,file] of files.entries()) {
    fs.writeFileSync(file,"replacement "+i);
    core.prepare("INSERT INTO local_files(file_path,size) VALUES(?,?)").run(file,fs.statSync(file).size);
  }
  function add(id,part,version=1) {
    const row = {id,code:part===2 ? "TEST-02":"TEST-01",file:files[part],bytes:id*100,
      reason:"缺少 MP4 索引",deletedAt:"2026-12-0"+version+"T00:00:00.000Z"};
    core.prepare("INSERT INTO frame_order_deletions(id,work_id,code,file,signature,bytes,reason,deleted_at) " +
      "VALUES(?,?,?,?,?,?,?,?)").run(id,part===2 ? 2:1,row.code,row.file,"old-"+id,row.bytes,row.reason,row.deletedAt);
    return row;
  }
  const a = add(7,0), b = add(21,1), c = add(40,2);
  queue.prepare("INSERT INTO jobs(id,kind,root,folder,drive,only4k,quick,created,state) VALUES(1,'scan',?,?,'test',0,1,0,'done')")
    .run(media,media);
  queue.prepare("INSERT INTO files(job,file,signature,state,note) VALUES(1,?,'old-7','deleted','receipt'),(1,?,?,'risk','keep')")
    .run(a.file,b.file,signature(fs.statSync(b.file,{bigint:true})));
  const snapshot = () => ({
    receipts:core.prepare("SELECT * FROM frame_order_deletions ORDER BY id").all(),
    catalog:core.prepare("SELECT * FROM local_files ORDER BY id").all(),
    jobs:queue.prepare("SELECT * FROM jobs ORDER BY id").all(),
    results:queue.prepare("SELECT * FROM files ORDER BY id").all(),
    removedResults:queue.prepare("SELECT * FROM removed_resolved").all(),
    names:fs.readdirSync(media).sort(),
    files:files.map(file=>[signature(fs.statSync(file,{bigint:true})),fs.readFileSync(file,"utf8")]),
    changed
  });
  let expected = snapshot();
  await t.test("validates confirmation and every ID before modifying the list",async ()=>{
    assert.deepEqual(await history(),[c,b,a]);
    await call("/remove-history",undefined,405);
    for (const body of [{ids:[7]}, {ids:[7],confirm:false}, {ids:[7],confirm:"true"}, {confirm:true,code:a.code,file:a.file}]) {
      await call("/remove-history",body,400);
    }
    for (const ids of [null,7,"7",[],[0],[-1],[1.5],["7"],[true],[7,null],[7,{}],[Number.MAX_SAFE_INTEGER+1]]) {
      await remove(ids,400);
    }
    await remove([7,999],409);
    assert.deepEqual(await history(),[c,b,a]);
    assert.deepEqual(snapshot(),expected);
  });
  await t.test("same-code segments have separate identities and concurrent replays remove at most one record",async ()=>{
    const replies = await Promise.all([remove([7,7]),remove([7])]);
    assert.deepEqual(replies.map(r=>r.removed).sort(),[0,1]);
    for (const result of replies) assert.deepEqual(result.deleted,[c,b]);
    await restart();
    assert.deepEqual(await history(),[c,b]);
    assert.deepEqual(await remove([7]),{removed:0,deleted:[c,b]});
    assert.deepEqual(snapshot(),expected);
  });
  await t.test("a mid-batch SQLite error rolls back all selected IDs",async ()=>{
    queue.exec("CREATE TRIGGER fail_second BEFORE INSERT ON removed_history WHEN NEW.receipt=21 " +
      "BEGIN SELECT RAISE(ABORT,'fixture rollback'); END");
    try { await remove([40,21],503); }
    finally { queue.exec("DROP TRIGGER fail_second"); }
    assert.deepEqual(await history(),[c,b]);
    assert.deepEqual(snapshot(),expected);
  });
  await t.test("clear acts on the reviewed snapshot and a later receipt for the same path remains visible",async ()=>{
    const ids = (await history()).map(row=>row.id);
    const newer = add(68,0,2);
    expected = {...expected,receipts:core.prepare("SELECT * FROM frame_order_deletions ORDER BY id").all()};
    assert.deepEqual(await remove(ids),{removed:2,deleted:[newer]});
    assert.deepEqual(await remove(ids),{removed:0,deleted:[newer]});
    await restart();
    assert.deepEqual(await history(),[newer]);
    assert.deepEqual(await remove([68]),{removed:1,deleted:[]});
    await restart();
    assert.deepEqual(await history(),[]);
    assert.deepEqual(await remove([68]),{removed:0,deleted:[]});
    assert.deepEqual(snapshot(),expected);
  });
});
