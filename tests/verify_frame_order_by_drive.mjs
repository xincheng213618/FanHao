import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { chromium } from "playwright-core";
import { createFrameOrderRuntime } from "../src/modules/fanhao/server/frame-order/runtime.js";
import { sharesQueue } from "../src/modules/fanhao/server/frame-order/drive-view.js";
import { retryScopes } from "../public/modules/fanhao/frame-order/repair-retry.js";
import { initStore, openStore } from "../src/modules/fanhao/server/frame-order/store.js";
import { MEDIA_HASH_MISMATCH } from "../src/modules/fanhao/server/frame-order/mp4.js";

const origin = "http://frame-order.test", endpoint = "/api/fanhao/frame-order";
test("retry writes share a drive queue across mount points and preserve physical volume exclusion",()=>{
  const retry = {kind:"repair",drive:"volume:1",root:"o:\\A",driveRetry:1};
  const other = {kind:"repair",drive:"volume:2",root:"O:\\B",driveRetry:0};
  for (const [a,b,expected] of [
    [retry,other,true],[retry,{...other,driveRetry:1},true],
    [retry,{...other,kind:"scan"},false],[retry,{...other,root:"V:\\B"},false],
    [retry,{...other,kind:"scan",drive:"volume:1",root:"V:\\B"},true],
    [{...retry,driveRetry:0},other,false],
    [{...retry,root:"\\\\server\\share\\A"},{...other,root:"\\\\SERVER\\SHARE\\B"},true],
    [{...retry,root:"\\\\server\\share\\A"},{...other,root:"\\\\SERVER\\media\\B"},false]
  ]) {
    assert.equal(sharesQueue(a,b),expected);
    assert.equal(sharesQueue(b,a),expected);
  }
});
test("retry picker groups all mount folders belonging to one UNC share",()=>{
  const disk = "\\\\SERVER\\SHARE";
  const jobs = [1,2].flatMap(id=>[
    {kind:"scan",id,root:disk+"\\mount-"+id},
    {kind:"repair",id:id+2,parent:id,disk,state:"done"}
  ]);
  const groups = [1,2].map(parent=>({parent,drive:disk,ids:[parent]}));
  const scopes = retryScopes(jobs,groups);
  assert.deepEqual(scopes.drives,[{name:disk,groups,count:2,busy:false}]);
  assert.equal(scopes.roots.length,2);
});
test("drive summary, history, cleanup and retry all use one current result per file", async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(),"frame-queue-disks-"));
  const dbFile = path.join(root,"queue.sqlite"), db = openStore(dbFile);
  initStore(db);
  const drives = ["V:\\fixture-A","F:\\fixture","G:\\fixture","V:\\fixture-B","R:\\fixture"];
  const runtime = createFrameOrderRuntime({roots:drives,dbFile,requireLocalAdmin:()=>true,readJsonBody:req=>req.body,
    sendJson:(res,status,value)=>Object.assign(res,{status,value})});
  let browser;
  t.after(async()=>{
    await browser?.close();
    await runtime.stop();
    db.close();
    for (const f of [dbFile,dbFile+"-shm",dbFile+"-wal"]) if (fs.existsSync(f)) fs.unlinkSync(f);
    fs.rmdirSync(root);
  });
  const job = db.prepare("INSERT INTO jobs(id,kind,root,folder,drive,only4k,quick,parent,created,state) VALUES(?,?,?,?,?,0,1,?,0,'done')");
  const file = db.prepare("INSERT INTO files(job,file,signature,bytes,state,quality,original,note,eligible) VALUES(?,?,?,1024,?,?,?,?,?)");
  drives.forEach((name,i)=>{
    job.run(1+i,"scan",name,name,name,null);
    job.run(11+i,"repair",name,name,name,1+i);
  });
  function add(parent,name,state,note="",quality=0) {
    const full = drives[parent-1]+"\\"+name+".mp4";
    const original = file.run(parent,full,name,"risk",quality,null,"",1).lastInsertRowid;
    const repair = file.run(parent+10,full,name,state,quality,original,note,0).lastInsertRowid;
    return {full,original,repair};
  }
  const v1 = add(1,"clip","error",MEDIA_HASH_MISMATCH), v2 = add(4,"clip","error",MEDIA_HASH_MISMATCH);
  const g = add(3,"clip","error",MEDIA_HASH_MISMATCH);
  add(2,"done","saved");
  add(5,"unsupported","skip","不能安全重建");
  add(4,"wrong","error","同名副本已存在，未覆盖");
  const absent = add(1,"missing","error");
  db.prepare("UPDATE files SET note=? WHERE id=?").run("ENOENT: no such file or directory, lstat '" + absent.full + "'",absent.repair);
  const later = add(1,"recovered","error",MEDIA_HASH_MISMATCH);
  job.run(16,"repair",drives[0],drives[0],"A",1);
  file.run(16,later.full,"recovered","saved",0,later.original,"已校验",0);
  for (let i=0;i<51;i++) add(4,"skip-"+String(i).padStart(2,"0"),"skip","不支持",1);
  async function call(suffix,body,status=200) {
    const res={};
    await runtime.routeApi({method:body?"POST":"GET",body},res,new URL(origin+endpoint+suffix));
    assert.equal(res.status,status,res.value?.error);
    return res.value;
  }
  const first = await call("?drive=v:");
  assert.deepEqual(first.drives.map(d=>d.key),["F:","G:","R:","V:"]);
  assert.equal(first.driveJob.key,"V:");
  assert.deepEqual(first.driveJob.batches,[16,14,11]);
  assert.deepEqual(first.driveJob.counts,{error:3,saved:1,skip:51,missing:1});
  assert.equal(first.driveJob.retryCount,2);
  assert.equal(first.total,56);
  assert.equal(first.rows.length,50);
  assert(first.rows.slice(0,2).every(row=>row.retryable));
  assert.equal((await call("?drive=V:&page=1")).rows.length,6);
  assert.equal((await call("?drive=V:&filter=retryable")).total,2);
  assert.equal((await call("?drive=V:&filter=skip&uhd=1&q=skip-0")).total,10);
  const plan = await call("?retry=1");
  assert.deepEqual(plan.groups.flatMap(g=>g.retryOf).sort((a,b)=>a-b),[v1.repair,v2.repair,g.repair]);
  // An obsolete attempt ID must be rejected before checking or opening a drive.
  const invalid = await call("/create",{kind:"repair",confirm:true,parent:1,ids:[v1.original],retryOf:[later.repair]},400);
  assert.match(invalid.error,/清单已变化/);
  browser = await chromium.launch({headless:true,executablePath:process.env.CHROME_PATH || "C:/Program Files/Google/Chrome/Application/chrome.exe"});
  const page = await browser.newPage({viewport:{width:1440,height:900}});
  const errors = [], posts = [];
  page.on("pageerror",err=>errors.push(err.message));
  page.setDefaultTimeout(6000);
  await page.route("**/*",async route=>{
    const req=route.request(),url=new URL(req.url());
    assert.equal(url.origin,origin);
    if (url.pathname.startsWith(endpoint)) {
      const body=req.method()==="POST" ? req.postDataJSON() : undefined;
      if (body) posts.push(body);
      // Only the synthetic, in-memory POST receipt is used for repair. No
      // drive or file mentioned by the simulated records is ever opened.
      if (url.pathname===endpoint+"/create") return route.fulfill({status:202,json:{id:999}});
      return route.fulfill({json:await call(url.pathname.slice(endpoint.length)+url.search,body)});
    }
    const name=url.pathname==="/fanhao/frame-order" ? "/modules/fanhao/frame-order/index.html" : url.pathname;
    const type={".js":"text/javascript",".html":"text/html",".css":"text/css"}[path.extname(name)];
    if (!type) return route.fulfill({status:404});
    return route.fulfill({body:fs.readFileSync(new URL("../public"+name,import.meta.url)),contentType:type+"; charset=utf-8"});
  });
  const loc = selector=>page.locator(selector);
  await page.goto(origin+"/fanhao/frame-order#repair-G");
  await loc("#heading").filter({hasText:"G 盘"}).waitFor();
  assert.deepEqual(await loc("#jobs b").allTextContents(),["F 盘","G 盘","R 盘","V 盘"]);
  await loc("#jobs button").filter({hasText:"V 盘"}).click();
  await loc("#heading").filter({hasText:"V 盘"}).waitFor();
  assert.match(page.url(),/#repair-V$/);
  await page.reload();
  await loc("#heading").filter({hasText:"V 盘"}).waitFor();
  await loc("#retryDrive").click();
  await loc("#retrySubmit:enabled").waitFor();
  assert.equal(await loc("#retryGroups input:checked").count(),2);
  assert.match(await loc("#retryCleanText").innerText(),/V 盘.*3 条/);
  assert.equal(await loc("#retryDetails").getAttribute("open"),null);
  await loc("#retrySubmit").click();
  await loc("#retryDialog").waitFor({state:"hidden"});
  assert.deepEqual(posts[0],{kind:"repair",drive:"V:",confirm:true});
  assert.deepEqual(posts.slice(1).flatMap(p=>p.ids).sort((a,b)=>a-b),[v1.original,v2.original]);
  assert.deepEqual(posts.slice(1).flatMap(p=>p.retryOf).sort((a,b)=>a-b),[v1.repair,v2.repair]);
  const refreshed = await call("?drive=V:");
  assert.equal(refreshed.total,54);
  assert.equal(refreshed.driveJob.removableFixed,0);
  assert.equal((await call("?drive=V:&q=recovered")).total,0);
  assert.equal((await call("?drive=F:")).total,1);
  await loc("#removeAll").click();
  await loc("#cleanSubmit").click();
  await loc("#feedback").waitFor();
  assert.deepEqual(posts.at(-1),{kind:"repair",all:true,confirm:true});
  assert.equal((await call("?drive=F:")).total,0);
  assert.equal((await call("?drive=R:")).total,1);
  await loc("#retryFailures").click();
  await loc("#retrySubmit:enabled").waitFor();
  assert.equal(await loc("#retryGroups input:checked").count(),3);
  assert(await loc("#retryCleanLine").isHidden());
  await loc("#retryCancel").click();
  for (const width of [980,768,390,340]) {
    await page.setViewportSize({width,height:850});
    assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth &&
      document.getElementById("jobs").scrollWidth<=document.getElementById("jobs").clientWidth));
  }
  assert.deepEqual(errors,[]);
});
