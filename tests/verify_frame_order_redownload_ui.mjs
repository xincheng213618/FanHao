import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { chromium } from "playwright-core";

const origin = "http://frame-order.test";
const endpoint = "/api/fanhao/frame-order";
const entry = (id,code,part=1) => ({
  id, code, file:"O:\\test\\"+"long-folder-".repeat(12)+"\\"+code+"-"+part+".mp4",
  deletedAt:"2026-12-19T02:30:00.000Z", bytes:405000000, reason:"缺少索引"
});

test("redownload list deletes only confirmed receipt IDs and reloads counts and distinct codes", async t => {
  const browser = await chromium.launch({headless:true,executablePath:process.env.CHROME_PATH ||
    "C:/Program Files/Google/Chrome/Application/chrome.exe"});
  t.after(()=>browser.close());
  const page = await browser.newPage({viewport:{width:1340,height:850}});
  page.setDefaultTimeout(6000);
  const errors = [], writes = [];
  let rows = [entry(31,"AA-001"),entry(32,"AA-001",2),entry(42,"BB-002"),entry(55,"CC-003")];
  let block, conflict = false, dropResponse = false, failRead = false;
  page.on("pageerror",e=>errors.push(e.message));
  await page.addInitScript(()=>{
    Object.defineProperty(navigator,"clipboard",{value:{writeText:async text=>{window.copied=text;}}});
  });
  await page.route("**/*",async route=>{
    const req = route.request(), url = new URL(req.url());
    assert.equal(url.origin,origin);
    if (req.method()==="POST") {
      assert.equal(url.pathname,endpoint+"/remove-history");
      const body = req.postDataJSON();
      writes.push(body);
      assert.equal(body.confirm,true);
      if (block) await block.promise;
      if (conflict) return route.fulfill({status:409,json:{error:"记录已变化"}});
      const count = rows.length;
      rows = rows.filter(r=>!body.ids.includes(r.id));
      if (dropResponse) return route.abort();
      return route.fulfill({json:{removed:count-rows.length,deleted:rows}});
    }
    assert.equal(req.method(),"GET");
    if (url.pathname===endpoint) {
      if (url.searchParams.has("history")) {
        if (failRead) return route.fulfill({status:503,json:{error:"连接中断"}});
        return route.fulfill({json:{deleted:rows}});
      }
      return route.fulfill({json:{jobs:[],roots:[],rows:[],total:0}});
    }
    const file = url.pathname==="/fanhao/frame-order" ? "/modules/fanhao/frame-order/index.html" : url.pathname;
    const type = {".js":"text/javascript",".css":"text/css",".html":"text/html"}[path.extname(file)];
    if (!type) return route.fulfill({status:404});
    return route.fulfill({contentType:type+"; charset=utf-8",body:fs.readFileSync(new URL("../public"+file,import.meta.url))});
  });
  const log = page.locator("#log"), confirmation = page.locator("#logConfirm");
  const all = page.locator("#logAll"), selected = page.locator("#logDeleteSelected");
  const first = page.locator("#logRows article button").first(), submit = page.locator("#logDelete");
  const count = async (n,c) => {
    await page.locator("#logSummary").getByText("共 "+n+" 条记录，"+c+" 个番号。",{exact:true}).waitFor();
    assert.equal(await page.locator("#logRows article").count(),n);
  };
  const reopen = async () => {
    await page.locator("#closeLog").click();
    await page.locator("#redownload").click();
    await log.waitFor();
  };
  const copied = async expected => {
    await page.locator("#copyCodes").click();
    assert.equal(await page.evaluate(()=>window.copied),expected);
  };
  await page.goto(origin+"/fanhao/frame-order#redownload");
  await count(4,3);
  await copied("AA-001\nBB-002\nCC-003");
  await t.test("one segment, cancel and double-click protection",async ()=>{
    await first.click();
    assert.match(await page.locator("#logTarget").textContent(),/AA-001-1\.mp4/);
    assert.match(await submit.textContent(),/确认删除 1 条/);
    await page.locator("#logCancel").click();
    assert.deepEqual(writes,[]);
    await first.click();
    block = Promise.withResolvers();
    const request = page.waitForRequest(r=>r.method()==="POST");
    await submit.evaluate(button=>{ button.click(); button.click(); });
    await request;
    assert(await submit.isDisabled());
    await page.keyboard.press("Escape");
    assert(await confirmation.isVisible());
    block.resolve();
    block = undefined;
    await confirmation.waitFor({state:"hidden"});
    assert.deepEqual(writes,[{ids:[31],confirm:true}]);
    await count(3,3);
    await reopen();
    assert(!new URL(page.url()).hash);
    assert.match(await page.locator("#logRows article").first().textContent(),/AA-001-2\.mp4/);
  });
  await t.test("select all, deselect one, delete selected and update copied codes",async ()=>{
    await all.check();
    assert.equal(await page.locator("#logRows input:checked").count(),3);
    await page.locator("#log-record-55").uncheck();
    assert(await all.evaluate(box=>box.indeterminate));
    assert.match(await selected.textContent(),/2 条/);
    await selected.click();
    assert.match(await submit.textContent(),/确认删除 2 条/);
    await submit.click();
    await count(1,1);
    assert.deepEqual(writes.at(-1),{ids:[32,42],confirm:true});
    assert(await selected.isDisabled());
    assert(!await all.isChecked());
    await copied("CC-003");
  });
  await t.test("a clear on mobile preserves records added after opening the prompt",async ()=>{
    await page.setViewportSize({width:340,height:740});
    assert(await log.evaluate(el=>el.scrollWidth<=el.clientWidth));
    assert(await page.locator("#logRows").evaluate(el=>el.scrollWidth<=el.clientWidth));
    await page.locator("#logClear").click();
    assert.match(await page.locator("#logTarget").textContent(),/新增记录会保留/);
    await page.keyboard.press("Escape");
    assert.equal(writes.length,2);
    await page.locator("#logClear").click();
    rows.unshift(entry(82,"DD-004"));
    await submit.click();
    await confirmation.waitFor({state:"hidden"});
    assert.deepEqual(writes.at(-1),{ids:[55],confirm:true});
    await count(1,1);
    await copied("DD-004");
    await reopen();
    await count(1,1);
  });
  await t.test("conflicts and lost responses reload the list without replaying a POST",async ()=>{
    await first.click();
    rows = [entry(90,"EE-005")];
    conflict = true;
    await submit.click();
    await confirmation.waitFor({state:"hidden"});
    assert.match(await page.locator("#logStatus").textContent(),/记录已变化/);
    await copied("EE-005");
    assert.equal(writes.length,4);
    conflict = false;
    dropResponse = true;
    await first.click();
    await submit.click();
    await confirmation.waitFor({state:"hidden"});
    assert.equal(writes.length,5);
    assert.match(await page.locator("#logSummary").textContent(),/没有损坏视频删除记录/);
    assert(await page.locator("#copyCodes").isDisabled());
    assert(await page.locator("#logTools").isHidden());
    dropResponse = false;
  });
  await t.test("a failed recovery read does not leave a stale editable list",async ()=>{
    rows = [entry(91,"FF-006")];
    await reopen();
    await first.click();
    failRead = conflict = true;
    await submit.click();
    await log.waitFor({state:"hidden"});
    assert.match(await page.locator("#error").textContent(),/请重新打开/);
    assert.equal(writes.length,6);
    failRead = conflict = false;
  });
  await t.test("legacy or ambiguous IDs allow copy only",async ()=>{
    for (const id of [undefined,4]) {
      rows = [entry(id,"GG-007"),entry(id,"HH-008")];
      await page.locator("#redownload").click();
      await log.waitFor();
      assert(await page.locator("#logTools").isHidden());
      assert.equal(await page.locator("#logRows input,#logRows button").count(),0);
      assert.match(await page.locator("#logHint").textContent(),/更新服务/);
      await copied("GG-007\nHH-008");
      await page.locator("#closeLog").click();
    }
    assert.equal(writes.length,6);
  });
  assert.deepEqual(errors,[]);
});
