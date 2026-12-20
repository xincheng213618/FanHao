import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { chromium } from "playwright-core";
import { createFrameOrderRuntime } from "../src/modules/fanhao/server/frame-order/runtime.js";
import { initStore, openStore } from "../src/modules/fanhao/server/frame-order/store.js";

test("legacy filters still work and the new action removes resolved records across pages without losing receipts", async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(),"frame-order-filter-"));
  const dbFile = path.join(root,"queue.sqlite");
  const db = openStore(dbFile);
  const app = createFrameOrderRuntime({roots:[root],dbFile,requireLocalAdmin:()=>true,readJsonBody:req=>req.body,
    sendJson:(res,status,value) => Object.assign(res,{status,value})});
  let browser;
  t.after(async () => {
    await browser?.close();
    await app.stop();
    db.close();
    for (const file of [dbFile,dbFile+"-shm",dbFile+"-wal"]) if (fs.existsSync(file)) fs.unlinkSync(file);
    fs.rmdirSync(root);
  });
  initStore(db);
  const job = db.prepare("INSERT INTO jobs(id,kind,root,folder,drive,only4k,quick,parent,created,state) VALUES(?,?,?,?,?,0,1,?,0,'done')");
  job.run(1,"scan",root,root,"O:",null);
  for (const id of [2,3]) job.run(id,"repair",root,root,"O:",1);
  const insert = db.prepare("INSERT INTO files(job,file,state,quality,signature,original,eligible) VALUES(?,?,?,?,?,?,?)");
  function add(jobId,name,state,original=null,signature="new",quality=1) {
    return insert.run(jobId,path.join(root,name+".mp4"),state,quality,signature,original,Number(state==="risk")).lastInsertRowid;
  }
  for (let i=0; i<50; i++) add(2,"done-"+i,"saved",add(1,"done-"+i,"fixed"),"old");
  add(2,"copy","saved",add(1,"copy","risk"));
  const retried = add(1,"retry","risk");
  add(2,"retry","error",retried);
  add(3,"retry","saved",retried);
  add(2,"changed","error",add(1,"changed","risk"));
  add(3,"changed","saved",9999,"different");
  add(2,"queued","pending",add(1,"queued","risk"));
  add(2,"waiting","verified",add(1,"waiting","risk"));
  add(1,"review","review");
  add(1,"damaged","damaged");
  for (let i=0; i<47; i++) add(1,"todo-"+i,"risk",null,"new",0);
  const originals = db.prepare("SELECT * FROM files ORDER BY id").all();
  const origin = "http://frame-order.test";
  const endpoint = "/api/fanhao/frame-order";
  async function snapshot(query) {
    const res = {};
    await app.routeApi({method:"GET"},res,new URL(origin+endpoint+"?"+query));
    assert.equal(res.status,200,res.value.error);
    return res.value;
  }
  const first = await snapshot("id=1&hideFixed=1&filter=issues");
  assert.equal(first.hideFixed,true);
  assert.equal(first.total,52);
  assert.equal(first.rows.length,50);
  assert.equal(first.jobs.find(j=>j.id===1).counts.fixed,52);
  const second = await snapshot("id=1&hideFixed=1&page=1");
  assert.deepEqual(second.rows.map(r=>path.basename(r.file)),["todo-45.mp4","todo-46.mp4"]);
  assert.equal((await snapshot("id=1&hideFixed=1&uhd=1")).total,5);
  assert.equal((await snapshot("id=1&hideFixed=1&filter=ready")).total,48);
  assert.equal((await snapshot("id=1&hideFixed=1&filter=damaged")).total,1);
  assert.equal((await snapshot("id=1&hideFixed=1&q=copy")).total,0);
  const queue = await snapshot("id=2&hideFixed=1");
  assert.deepEqual(queue.rows.map(r=>r.state),["error","pending","verified"]);
  assert.equal(queue.jobs.find(j=>j.id===2).counts.saved,52);
  assert.equal((await snapshot("id=2&hideFixed=1&filter=issues")).total,1);
  assert.equal((await snapshot("id=2&q=retry")).rows[0].state,"saved");
  assert.equal((await snapshot("id=1")).total,104);

  browser = await chromium.launch({headless:true,executablePath:process.env.CHROME_PATH || "C:/Program Files/Google/Chrome/Application/chrome.exe"});
  await t.test("persist removal, update counts and keep per-batch navigation", async () => {
    const page = await browser.newPage({viewport:{width:1360,height:850}});
    page.setDefaultTimeout(6000);
    const errors=[];
    page.on("pageerror",e=>errors.push(e.message));
    await page.route("**/*",async route => {
      const url = new URL(route.request().url());
      assert.equal(url.origin,origin);
      if (url.pathname === endpoint+"/remove-resolved") {
        const res = {};
        await app.routeApi({method:"POST",body:route.request().postDataJSON()},res,url);
        return route.fulfill({status:res.status,json:res.value});
      }
      assert.equal(route.request().method(),"GET");
      if (url.pathname === endpoint) {
        const json = await snapshot(url.searchParams);
        return route.fulfill({json});
      }
      const file = url.pathname === "/fanhao/frame-order" ? "/modules/fanhao/frame-order/index.html" : url.pathname;
      const type = {".js":"text/javascript",".css":"text/css",".html":"text/html"}[path.extname(file)];
      if (!type) return route.fulfill({status:404});
      return route.fulfill({contentType:type+"; charset=utf-8",body:fs.readFileSync(new URL("../public"+file,import.meta.url))});
    });
    const total = (count,n=1) => page.locator("#total").getByText(count+" 项 · "+n+" / "+Math.max(1,Math.ceil(count/50))+" 页",{exact:true}).waitFor();
    await page.goto(origin+"/fanhao/frame-order");
    await total(104);
    await page.locator("#next").click();
    await total(104,2);
    await page.locator("#removeResolved").click();
    await page.locator("#cleanCancel").click();
    await total(104,2);
    await page.locator("#removeResolved").click();
    await page.locator("#cleanSubmit").click();
    await total(52);
    assert.equal(await page.locator("#files tr").count(),50);
    assert.equal(await page.locator("#files .saved,#files .fixed").count(),0);
    await page.locator("#next").click();
    await total(52,2);
    assert.deepEqual(await page.locator("#files strong").allTextContents(),["todo-45.mp4","todo-46.mp4"]);
    await page.locator("#prev").click();
    await total(52);
    // Later completions remain on the list until the next explicit action.
    const change = db.prepare("UPDATE files SET state=?,eligible=? WHERE job=1 AND file IN (?,?,?)");
    const completing = [44,45,46].map(i=>path.join(root,"todo-"+i+".mp4"));
    change.run("fixed",0,...completing);
    try {
      await page.locator("#next").click();
      await total(52,2);
      assert.equal(await page.locator("#files tr").count(),2);
      assert(await page.locator("#next").isDisabled());
    } finally { change.run("risk",1,...completing); }
    await page.locator("#uhd").check();
    await total(5);
    await page.locator("#search").fill("copy");
    await total(0);
    await page.reload();
    await total(52);
    assert(await page.locator("#removeResolved").isDisabled());
    await page.locator("#repair").click();
    await page.locator("#batches").selectOption("3");
    await total(2);
    await page.locator("#removeResolved").click();
    await page.locator("#cleanSubmit").click();
    await total(0);
    assert.match(await page.locator("#noRows").innerText(),/已清理/);
    await page.locator("#batches").selectOption("2");
    await total(55);
    await page.locator("#removeResolved").click();
    await page.locator("#cleanSubmit").click();
    await total(3);
    await page.locator("#filter").selectOption("issues");
    await total(1);
    assert.equal(await page.locator("#files strong").innerText(),"changed.mp4");
    await page.locator("#batches").selectOption("0");
    await total(2);
    assert.equal(await page.locator("#files .saved").count(),0);
    await page.setViewportSize({width:390,height:840});
    assert(await page.evaluate(()=>document.documentElement.scrollWidth <= window.innerWidth));
    assert.deepEqual(errors,[]);
    await page.close();
  });
  assert.deepEqual(db.prepare("SELECT * FROM files ORDER BY id").all(),originals);
});
