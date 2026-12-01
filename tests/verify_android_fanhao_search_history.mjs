import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

// Real Android index, app, navigation, and search UI. Only content services and
// the native session boundary are synthetic.
const www = fileURLToPath(new URL("../android-client/www", import.meta.url));
const executablePath = [process.env.CHROME_PATH, "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe"].filter(Boolean).find(fs.existsSync);
assert(executablePath, "Chromium is required for the Android search history fixture");
const searchPath = "/api/fanhao/search";
const records = [];

async function startService(name) {
  const server = createServer((req, res) => {
    const { pathname, searchParams } = new URL(req.url, "http://fixture");
    if (pathname.startsWith("/api/")) {
      const headers = {
        "Access-Control-Allow-Origin": req.headers.origin || "*",
        "Access-Control-Allow-Headers": "Authorization, Content-Type, X-FanHao-Account-Owner, X-FanHao-Client",
        "Access-Control-Expose-Headers": "X-FanHao-Account-Owner"
      };
      if (req.method === "OPTIONS") { res.writeHead(204, headers); res.end(); return; }
      const id = /^Bearer usr\.fixture-(alpha|beta)$/.exec(req.headers.authorization || "")?.[1];
      const user = id ? { id, username: id, displayName: "Fixture " + id, role: "member", createdAt: "2026-01-01" } : null;
      records.push({ service: name, owner: id || "guest", pathname, query: searchParams.get("q") });
      let payload = {};
      if (pathname.endsWith("/status")) payload = { user, authenticated: Boolean(user), required: false, registrationEnabled: false };
      if (pathname === "/api/library") payload = { people: [], works: [], totals: {}, user: {}, access: { mode: "loopback" } };
      if (pathname === "/api/modules") payload = { modules: [] };
      if (pathname === searchPath) payload = { people: [], works: [{ id: "fixture-work", title: "Synthetic result", videoCount: 1 }], total: 1 };
      res.writeHead(200, { ...headers, "Content-Type": "application/json", "Cache-Control": "no-store",
        "X-FanHao-Account-Owner": id ? "account:" + id : "guest" });
      res.end(JSON.stringify(payload));
      return;
    }
    if (pathname === "/favicon.ico") { res.writeHead(204); res.end(); return; }
    const file = path.resolve(www, pathname === "/" ? "index.html" : "." + pathname);
    if (!file.startsWith(www + path.sep) || !fs.statSync(file, { throwIfNoEntry: false })?.isFile()) {
      res.writeHead(404); res.end(); return;
    }
    const type = { ".html": "text/html", ".css": "text/css", ".js": "text/javascript", ".svg": "image/svg+xml" }[path.extname(file)];
    res.writeHead(200, { "Content-Type": type || "application/octet-stream" });
    fs.createReadStream(file).pipe(res);
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  return {
    url: "http://127.0.0.1:" + server.address().port,
    close() { server.closeAllConnections(); return new Promise(resolve => server.close(resolve)); }
  };
}

const primary = await startService("primary"), secondary = await startService("secondary");
let browser;
const alpha = "Alpha fixture query", beta = "Beta fixture query", guest = "Guest fixture query";
const other = "Second service query", legacy = "Unattributed previous query";
try {
  browser = await chromium.launch({ executablePath, headless: true });
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true });
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  page.setDefaultTimeout(9000);
  const origins = [primary.url, secondary.url];
  await page.route("**/*", route => origins.includes(new URL(route.request().url()).origin) ? route.continue() : route.abort());
  await page.addInitScript(({ origins, legacy }) => {
    const sessionKey = origin => "fixture.nativeSession:" + origin;
    if (!localStorage.getItem("fanhao.serverUrl")) {
      localStorage.setItem("fanhao.serverUrl", origins[0]);
      for (const origin of origins) localStorage.setItem(sessionKey(origin), "usr.fixture-alpha");
      localStorage.setItem("fanhao.android.searchHistory", JSON.stringify([legacy]));
    }
    window.Capacitor = { Plugins: { FanHaoAuth: {
      getSession: async ({ serverUrl }) => ({ token: localStorage.getItem(sessionKey(serverUrl)) || "" }),
      loginAccount: async ({ serverUrl, username }) => {
        const token = "usr.fixture-" + username;
        localStorage.setItem(sessionKey(serverUrl), token);
        return { token };
      },
      clearSession: async ({ serverUrl }) => localStorage.setItem(sessionKey(serverUrl), "")
    } } };
    if (sessionStorage.getItem("fixture.holdDigest")) {
      const digest = crypto.subtle.digest.bind(crypto.subtle);
      const gate = new Promise(resolve => { window.releaseFixtureDigest = resolve; });
      crypto.subtle.digest = async (...args) => {
        window.fixtureDigestStarted = true;
        await gate;
        return digest(...args);
      };
    }
  }, { origins, legacy });
  await page.goto(primary.url, { waitUntil: "networkidle" });

  const input = page.getByRole("searchbox", { name: "搜索番号、作品或演员" });
  const chip = query => page.getByRole("button", { name: query, exact: true });
  const settingsClose = page.locator("#settingsCloseButton");
  const owner = service => page.evaluate(origin => JSON.parse(localStorage.getItem("fanhao.android.accountOwner.v1:" + origin))?.owner, service.url);
  const openSearch = async () => {
    await page.locator('.fanhao-feed-appbar button[aria-label^="搜索"]').click();
    await page.locator(".fanhao-search-landing").waitFor();
  };
  const leaveSearch = () => page.getByRole("button", { name: "返回番号", exact: true }).click();
  const openTools = () => page.locator(".bottom-nav [data-bottom-key=tools]").click();
  const fromToolsToSearch = async () => {
    await page.locator(".bottom-nav [data-bottom-key=fanhao]").click();
    await openSearch();
  };
  const openSettings = async () => {
    await page.getByRole("button", { name: "打开设置", exact: true }).click();
    const account = page.locator(".settings-account-group");
    if (await account.getAttribute("open") === null) await account.locator("summary").first().click();
  };
  const logout = async () => {
    const reload = page.waitForNavigation({ waitUntil: "networkidle" });
    await page.getByRole("button", { name: "退出登录", exact: true }).click();
    await reload;
  };
  const login = async username => {
    await page.getByLabel("用户名", { exact: true }).fill(username);
    await page.getByLabel("密码", { exact: true }).fill("synthetic-fixture");
    const reload = page.waitForNavigation({ waitUntil: "networkidle" });
    await page.getByRole("button", { name: "登录", exact: true }).last().click();
    await reload;
  };
  const submit = async (query, service, owner) => {
    const cursor = records.length;
    await input.fill(query);
    await input.press("Enter");
    await page.getByText("Synthetic result", { exact: true }).first().waitFor();
    assert(records.slice(cursor).some(row => row.service === service && row.owner === owner && row.pathname === searchPath && row.query === query),
      owner + " must make its actual search request to " + service);
    await page.getByRole("button", { name: "清空搜索", exact: true }).click();
    await chip(query).waitFor();
  };
  const absent = async (...queries) => {
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    for (const query of queries) assert.equal(await chip(query).count(), 0, "history must exclude " + query);
  };

  assert.equal(await owner(primary), "account:alpha");
  await openSearch();
  await absent(legacy);
  await submit(alpha, "primary", "alpha");
  await leaveSearch(); await openTools(); await openSettings(); await logout();
  assert.equal(await owner(primary), "guest");
  await fromToolsToSearch(); await absent(alpha, legacy); await submit(guest, "primary", "guest");
  await leaveSearch(); await openTools(); await openSettings(); await login("beta");
  assert.equal(await owner(primary), "account:beta");
  await fromToolsToSearch(); await absent(alpha, guest, legacy); await submit(beta, "primary", "beta");
  await page.getByRole("button", { name: "清空", exact: true }).click();
  await absent(beta);
  assert.equal(await page.locator(".fanhao-search-history-chips button").getByText("[A]", { exact: true }).count(), 1);
  await submit(beta, "primary", "beta");
  await leaveSearch(); await openTools(); await openSettings(); await logout();
  await fromToolsToSearch(); await chip(guest).waitFor(); await absent(alpha, beta, legacy);
  await leaveSearch(); await openTools(); await openSettings(); await login("alpha");
  await fromToolsToSearch(); await chip(alpha).waitFor(); await absent(beta, guest, legacy);
  console.log("PASS Android search history keeps Alpha, guest, and Beta separate and clears only the active owner");

  const switchService = async service => {
    await leaveSearch(); await openTools(); await openSettings();
    await page.locator("#serverUrl").fill(service.url);
    await page.locator("#connectServerButton").click();
    await page.waitForFunction(url => localStorage.getItem("fanhao.serverUrl") === url, service.url);
    await settingsClose.click();
    await fromToolsToSearch();
  };
  await switchService(secondary);
  assert.equal(await owner(secondary), "account:alpha");
  await absent(alpha, beta, guest, legacy);
  await submit(other, "secondary", "alpha");
  await switchService(primary);
  await chip(alpha).waitFor(); await absent(other);
  console.log("PASS the same account on two service origins retains two independent histories");

  await leaveSearch();
  await page.evaluate(origin => {
    sessionStorage.setItem("fixture.holdDigest", "1");
    localStorage.setItem("fixture.nativeSession:" + origin, "usr.fixture-beta");
  }, primary.url);
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => window.fixtureDigestStarted === true);
  assert.equal(await owner(primary), "account:alpha", "the prior owner remains persisted while the new digest is blocked");
  await openSearch(); await absent(alpha, beta, guest, legacy);
  await page.evaluate(() => { sessionStorage.removeItem("fixture.holdDigest"); window.releaseFixtureDigest(); });
  const status = await page.evaluate(async () => {
    const { prepareAccountOwner } = await import("/js/account-owner.js");
    const { fetchJson } = await import("/js/api.js");
    await prepareAccountOwner(location.origin);
    return fetchJson(location.origin, "/api/accounts/status");
  });
  assert.equal(status.user.id, "beta");
  await chip(beta).waitFor(); await absent(alpha, guest, legacy);
  assert.equal(await owner(primary), "account:beta");
  assert.deepEqual(errors, []);
  console.log("PASS no saved owner is revealed before native token verification, then Beta resumes its own history");
} finally {
  await browser?.close();
  await Promise.all([primary.close(), secondary.close()]);
}
