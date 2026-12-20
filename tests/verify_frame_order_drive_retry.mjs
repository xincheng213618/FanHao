import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { setTimeout as wait } from "node:timers/promises";
import { chromium } from "playwright-core";
import { MEDIA_HASH_MISMATCH } from "../src/modules/fanhao/server/frame-order/mp4.js";
import { createFrameOrderRuntime } from "../src/modules/fanhao/server/frame-order/runtime.js";
import { driveOf, initStore, openStore, signature } from "../src/modules/fanhao/server/frame-order/store.js";
import { sourceMissing } from "../public/modules/fanhao/frame-order/repair-retry.js";

const missing = (file,op="lstat") => "ENOENT: no such file or directory, " + op + " '" + file + "'";
const origin = "http://frame-order.test", endpoint = "/api/fanhao/frame-order";

test("only exact historical source ENOENT receipts retire older scans, leaving recovery records alone", t => {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  initStore(db);
  const scan = db.prepare("INSERT INTO files(job,file,signature,state,eligible) VALUES(?,?,'same','risk',1)");
  const failure = db.prepare("INSERT INTO files(job,file,signature,state,original,note) VALUES(2,?,'same','error',?,?)");
  function add(name,reason) {
    const file = "O:\\[mount]\\film '" + name + "'.mp4";
    const id = scan.run(1,file).lastInsertRowid;
    const note = reason?.(file) ?? missing(file);
    const repair = failure.run(file,id,note).lastInsertRowid;
    return { id, repair, file, note };
  }
  const absent = add("missing"), open = add("open",file=>missing(file,"open"));
  const deferred = add("deferred",file=>"重试 1 次仍失败，未替换原片 · "+missing(file)+" · 首次失败原因 "+MEDIA_HASH_MISMATCH);
  db.prepare("INSERT INTO repair_retries(id,reason,readyAt) VALUES(?,?,0)").run(deferred.repair,MEDIA_HASH_MISMATCH);
  const restored = scan.run(5,absent.file).lastInsertRowid;
  const different = scan.run(4,open.file).lastInsertRowid;
  db.prepare("UPDATE files SET signature='different' WHERE id=?").run(different);
  const writes = add("write",()=>"ENOENT: no such file or directory, write");
  const part = add("part",file=>missing(file+".part")), hash = add("hash",()=>MEDIA_HASH_MISMATCH);
  assert(sourceMissing({state:"risk",file:absent.file,repairError:absent.note}));
  assert(sourceMissing({state:"risk",file:deferred.file,repairError:deferred.note}));
  assert(!sourceMissing({...writes,state:"error",repair:null}));
  assert(!sourceMissing({...part,state:"error",repair:null}));
  const held = add("temp"), published = add("published"), swap = add("swap");
  db.prepare("UPDATE files SET temp='x.part',tempId='id' WHERE id=?").run(held.repair);
  db.prepare("UPDATE files SET output='x.mp4',outputSig='sig' WHERE id=?").run(published.repair);
  db.prepare("INSERT INTO swaps VALUES(?,'x.rollback','before','after')").run(swap.repair);
  const pending = add("pending"), later = add("later");
  for (const [row,state] of [[pending,"pending"],[later,"saved"]]) {
    db.prepare("INSERT INTO files(job,file,signature,state,original) VALUES(3,?,'same',?,?)").run(row.file,state,row.id);
  }
  const get = id => db.prepare("SELECT * FROM files WHERE id=?").get(id);
  for (let i=0;i<2;i++) {
    initStore(db);
    for (const row of [absent,open,deferred]) {
      assert.equal(get(row.id).eligible,0);
      assert.equal(get(row.id).state,"review");
      assert.equal(get(row.repair).state,"skip");
      assert.match(get(row.repair).note,/源文件不存在/);
    }
    assert.equal(get(restored).eligible,1);
    assert.equal(get(different).eligible,1);
    for (const row of [writes,part,hash,held,published,swap,pending,later]) {
      assert.equal(get(row.id).eligible,1);
      assert.equal(get(row.repair).note,row.note);
      assert.equal(get(row.repair).state,"error");
    }
    assert.equal(db.prepare("SELECT count(*) n FROM swaps").get().n,1);
    assert.equal(db.prepare("SELECT reason FROM repair_retries").get().reason,MEDIA_HASH_MISMATCH);
  }
});

test("missing sources never re-enter manual or automatic repairs, rediscovery checks an identical restored file", async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(),"frame-missing-source-"));
  const dbFile = path.join(root,"queue.sqlite"), media = path.join(root,"media");
  const held = path.join(root,"held.mp4"), file = path.join(media,"movie.mp4");
  fs.mkdirSync(media);
  const db = openStore(dbFile);
  const app = createFrameOrderRuntime({roots:[media],dbFile,requireLocalAdmin:()=>true,readJsonBody:req=>req.body,
    sendJson:(res,status,value)=>Object.assign(res,{status,value})});
  t.after(async () => {
    await app.stop();
    db.close();
    for (const f of [held,file,dbFile,dbFile+"-wal",dbFile+"-shm"]) if (fs.existsSync(f)) fs.unlinkSync(f);
    fs.rmdirSync(media);
    fs.rmdirSync(root);
  });
  execFileSync(process.env.FFMPEG_PATH || "ffmpeg",["-loglevel","error","-f","lavfi","-i","color=s=64x64:d=1",
    "-c:v","libx264","-bf","0",held],{windowsHide:true,timeout:15000});
  initStore(db);
  const sig = signature(fs.statSync(held,{bigint:true}));
  db.prepare("INSERT INTO jobs(id,kind,root,folder,drive,only4k,quick,automatic,created,state) " +
    "VALUES(1,'scan',?,?,?,0,1,1,0,'paused')").run(media,media,driveOf(media));
  db.prepare("INSERT INTO files(id,job,file,signature,state,eligible) VALUES(1,1,?,?,'risk',1)").run(file,sig);
  async function call(op,body,expected=body ? 202 : 200) {
    const res = {};
    await app.routeApi({method:body ? "POST":"GET",body},res,new URL(origin+endpoint+op));
    assert.equal(res.status,expected,JSON.stringify(res.value));
    return res.value;
  }
  async function done(id) {
    for (let i=0;i<200;i++) {
      const result = await call("?id="+id), job = result.jobs.find(j=>j.id===id);
      assert.notEqual(job.state,"failed",job.message);
      if (job.state==="done") return result;
      await wait(50);
    }
    assert.fail("task did not complete");
  }
  const retry = {kind:"repair",parent:1,ids:[1],confirm:true,replaceSource:true};
  const repair = await call("/create",retry);
  const result = await done(repair.id);
  assert.equal(result.rows[0].state,"skip");
  assert.match(result.rows[0].note,/源文件不存在/);
  assert.equal((await call("?id=1&filter=ready")).total,0);
  assert.equal(db.prepare("SELECT count(*) n FROM repair_retries").get().n,0);
  await call("/create",retry,400);
  await call("/resume",{id:1});
  assert.equal((await done(1)).jobs.length,2);
  assert.deepEqual(fs.readdirSync(media),[]);
  fs.linkSync(held,file);
  assert.equal(signature(fs.statSync(file,{bigint:true})),sig);
  const restored = await call("/create",{kind:"scan",root:media,quick:true});
  const checked = await done(restored.id);
  assert.equal(checked.rows[0].reused,0);
  assert.equal(checked.rows[0].state,"ok",checked.rows[0].note);
});

test("legacy UI offers each drive and mount while running and submits only the chosen source", async t => {
  const jobs = [], pages = new Map(), posts = [], errors = [];
  let canRecheck = false;
  function add(id,root,state,reasons) {
    const file = root+"clip.mp4";
    const scan = {id,root,folder:root,kind:"scan",state:"done",created:0};
    jobs.push(scan,{...scan,id:id+10,parent:id,kind:"repair",state});
    pages.set(id,reasons.map((reason,i)=>({id:id*100+i,file:i ? root+i+".mp4":file,state:"risk",eligible:1,
      bytes:500,repairError:reason==="missing" ? missing(file) : reason})));
  }
  add(1,"G:\\","running",["missing",MEDIA_HASH_MISMATCH]);
  add(2,"F:\\","paused",["ENOENT: no such file or directory, write"]);
  add(3,"V:\\A\\","queued",["重试 1 次仍失败，未替换原片 · "+MEDIA_HASH_MISMATCH+
    " · 首次失败原因 ECONNRESET: connection reset by peer, write"]);
  add(4,"V:\\B\\","failed",[MEDIA_HASH_MISMATCH,MEDIA_HASH_MISMATCH]);
  add(5,"R:\\","running",["已保留原片 · 第 20 帧的 NAL 长度与 MP4 索引不符，无法安全重建"]);
  pages.set(11,[{id:900,file:"G:\\clip.mp4",state:"error",note:missing("G:\\clip.mp4")}]);
  pages.set(14,[{id:910,file:"V:\\B\\new\\clip.mp4",state:"skip",
    note:"已保留原片 · 帧时长变化较大，无法确认是独立片段的边界"}]);
  const browser = await chromium.launch({headless:true,executablePath:process.env.CHROME_PATH ||
    "C:/Program Files/Google/Chrome/Application/chrome.exe"});
  t.after(()=>browser.close());
  const page = await browser.newPage({viewport:{width:1360,height:850}});
  page.setDefaultTimeout(6000);
  page.on("pageerror",err=>errors.push(err.message));
  await page.route("**/*",async route=>{
    const req = route.request(), url = new URL(req.url());
    assert.equal(url.origin,origin);
    if (url.pathname===endpoint+"/create") {
      posts.push(req.postDataJSON());
      return route.fulfill({status:202,json:{id:canRecheck ? 32 : 14}});
    }
    assert.equal(req.method(),"GET");
    if (url.pathname===endpoint) {
      const rows = pages.get(Number(url.searchParams.get("id")) || 1) || [];
      return route.fulfill({json:{jobs,rows,canRecheck,total:rows.length,roots:jobs.filter(j=>j.kind==="scan").map(j=>j.root)}});
    }
    const file = url.pathname==="/fanhao/frame-order" ? "/modules/fanhao/frame-order/index.html" : url.pathname;
    const type = {".js":"text/javascript",".css":"text/css",".html":"text/html"}[path.extname(file)];
    if (!type) return route.fulfill({status:404});
    return route.fulfill({contentType:type+"; charset=utf-8",body:fs.readFileSync(new URL("../public"+file,import.meta.url))});
  });
  await page.goto(origin+"/fanhao/frame-order");
  assert(await page.locator("#files input").first().isDisabled());
  assert.equal(await page.locator("#files tr").first().locator(".tag").innerText(),"已跳过");
  await page.locator("#all").check();
  assert.equal(await page.locator("#files input:checked").count(),1);
  await page.locator("#repair").click();
  await page.locator("#files .tag.skip").first().waitFor();
  assert.match(await page.locator("#files").innerText(),/已排除重试/);
  await page.locator("#retryFailures").click();
  const button = letter => page.locator("#retryDrives button").filter({hasText:letter+" 盘"});
  await button("G").waitFor();
  assert(await button("R").isDisabled());
  assert.match(await button("G").innerText(),/执行中/);
  assert.match(await page.locator("#retrySummary").innerText(),/已选 5 个/);
  for (const [letter,n] of [["G",1],["F",1],["V",3]]) {
    await button(letter).click();
    assert.match(await page.locator("#retrySummary").innerText(),new RegExp("已选 "+n+" 个"));
  }
  assert.equal(await page.locator("#retryGroups input:checked").count(),2);
  await page.setViewportSize({width:390,height:820});
  assert(await page.locator("#retryDialog").evaluate(el=>el.scrollWidth<=el.clientWidth));
  await page.locator("#retryRoot").selectOption("V:\\B\\");
  assert.equal(await page.locator("#retryGroups input:checked").count(),1);
  await page.locator("#retryReplace").uncheck();
  await page.locator("#retrySubmit").click();
  await page.locator("#retryDialog").waitFor({state:"hidden"});
  assert.deepEqual(posts,[{kind:"repair",parent:4,ids:[400,401],confirm:true,replaceSource:false}]);
  await page.goto(origin+"/fanhao/frame-order#repair-14");
  await page.reload();
  await page.locator("#files .rescan").click();
  assert.equal(await page.locator("#folder").inputValue(),"V:\\B\\new\\");
  assert.equal(await page.locator("#root").inputValue(),"V:\\B\\");
  assert.equal(await page.locator("#automatic").isChecked(),false);
  assert.equal(await page.locator("#autoDeleteDamaged").isChecked(),false);
  assert.equal(await page.locator("#start").innerText(),"只扫描");
  assert.equal(posts.length,1,"preparing a scan should not submit it");
  await t.test("open an existing full review without scheduling it again, and retry only an actual read error", async () => {
    canRecheck = true;
    const file = pages.get(14)[0].file;
    const original = jobs.find(j=>j.id===14);
    original.state = "done";
    const review = { id:31,kind:"scan",root:original.root,folder:original.root,state:"done",created:1,recheckOf:910 };
    jobs.unshift(review);
    pages.set(31,[{id:911,file,state:"review",eligible:0,note:"原片全片解码未通过，视频帧 730 / 732"}]);
    await page.goto(origin+"/fanhao/frame-order#repair-14");
    await page.reload();
    await page.getByRole("button",{name:"查看复查结果"}).click();
    await page.locator("#files .tag.review").waitFor();
    assert.equal(new URL(page.url()).hash,"#scan-31");
    assert.match(await page.locator("#files").innerText(),/730 \/ 732/);
    assert(await page.locator("#files input").isDisabled());
    assert.equal(await page.locator("#files .rescan").count(),0);
    assert.equal(posts.length,1,"viewing the earlier review should only read it");
    pages.set(31,[{id:911,file,state:"error",eligible:0,note:"读取中断"}]);
    pages.set(32,[{id:912,file,state:"risk",eligible:1,note:"原片全片解码通过"}]);
    jobs.unshift({...review,id:32,created:2});
    await page.reload();
    await page.getByRole("button",{name:"重新复查此文件"}).click();
    await page.locator("#files .tag.risk").waitFor();
    assert.equal(new URL(page.url()).hash,"#scan-32");
    assert.deepEqual(posts.slice(1),[{kind:"scan",recheck:910}]);
  });
  assert.deepEqual(errors,[]);
});
