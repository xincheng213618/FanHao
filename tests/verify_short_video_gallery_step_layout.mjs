import assert from "node:assert/strict";
import fs from "node:fs";
import { chromium } from "playwright-core";

const executablePath = [process.env.CHROME_PATH, "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
  "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe", "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe"]
  .filter(Boolean).find(path => fs.existsSync(path));
assert(executablePath, "Chrome or Edge required for the private gallery layout fixture");
const cpuRate = process.argv.includes("--normal-cpu") ? 1 : 4;
const galleryModule = "/modules/short-videos/gallery-player.js";
const viewerSource = fs.readFileSync(new URL("../public/modules/short-videos/short-video-page.js", import.meta.url), "utf8");
function pageFunction(name) {
  const start = viewerSource.indexOf(`  function ${name}(`);
  const end = viewerSource.indexOf("\n  }", start);
  assert(start >= 0 && end > start, `missing player fixture source: ${name}`);
  return viewerSource.slice(start, end + 4);
}
const visibilitySource = ["bindBrowserControlVisibility", "handleShortVideoClearScreenCanvasEvent", "isShortVideoKeyboardControl",
  "isShortVideoGestureClickBlocked", "hasShortVideoBrowseOverlay", "isShortVideoAuthorPanelConcealed",
  "revealShortVideoClearScreen", "wasClearScreenJustRevealed"]
  .map(pageFunction).join("\n");

async function installControlVisibility(page, { canvasMode = "" } = {}) {
  await page.evaluate(async ({ implementation, canvasMode }) => {
    const { createShortVideoTapReveal } = await import("/modules/short-videos/tap-reveal-controller.js");
    const viewer = document.querySelector(".short-video-browser");
    const panel = viewer.querySelector(".short-video-reel-panel.is-current");
    const stage = panel.querySelector(".short-video-stage");
    if (canvasMode === "gallery-placeholder") {
      const placeholder = document.createElement("div");
      placeholder.className = "short-video-gallery-player is-loading";
      placeholder.setAttribute("aria-busy", "true");
      const status = document.createElement("div");
      status.className = "short-video-gallery-load-status is-visible";
      status.setAttribute("role", "status");
      status.textContent = "正在载入图文播放器…";
      placeholder.append(status);
      stage.append(placeholder);
    }
    const gallery = panel.querySelector(".short-video-gallery-player");
    let currentTime = 0, timerId = 0, paused = false, canvasToggles = 0, canvasLikes = 0;
    const timers = new Map();
    const fixtureWindow = {
      get innerHeight() { return window.innerHeight; },
      matchMedia: query => window.matchMedia(query),
      setTimeout(callback, delay = 0) {
        const id = ++timerId;
        timers.set(id, { callback, at: currentTime + Math.max(0, delay) });
        return id;
      },
      clearTimeout(id) { timers.delete(id); }
    };
    const setPaused = (value) => {
      paused = value;
      media?.dispatchEvent(new Event(paused ? "pause" : "play"));
    };
    let media = null;
    if (gallery) gallery.dataset.galleryPlaybackPaused = "0";
    else {
      media = document.createElement("video");
      media.className = "short-video-player";
      Object.defineProperties(media, { readyState: { get: () => 4 }, paused: { get: () => paused } });
      stage.append(media);
      viewer.querySelector(".short-video-control-play").addEventListener("click", () => setPaused(!paused));
    }
    const install = new Function("window", "createShortVideoTapReveal", "viewer", "stage", "canvas", "toggleCanvas", "likeCanvas", `
      const SHORT_VIDEO_DOUBLE_TAP_WINDOW_MS = 520;
      const els = { workGrid: viewer.parentElement };
      const syncActiveControlBar = () => {};
      const showBrowserToast = () => {};
      ${implementation}
      bindBrowserControlVisibility(viewer);
      if (canvas) {
        stage.tabIndex = -1;
        stage.addEventListener("pointerdown", event => {
          if (!isShortVideoKeyboardControl(event.target)) stage.focus({ preventScroll: true });
        });
        canvas.addEventListener("click", toggleCanvas);
        stage.addEventListener("dblclick", likeCanvas);
      }
    `);
    install(fixtureWindow, createShortVideoTapReveal, viewer, stage, canvasMode ? gallery || media : null,
      () => { canvasToggles += 1; setPaused(!paused); }, () => { canvasLikes += 1; });
    window.controlVisibilityFixture = {
      setPaused, isPaused: () => paused, readCanvas: () => ({ paused, toggles: canvasToggles, likes: canvasLikes }),
      advance(milliseconds) {
        const end = currentTime + milliseconds;
        for (;;) {
          const due = [...timers].filter(([, timer]) => timer.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
          if (!due) break;
          const [id, timer] = due;
          currentTime = timer.at;
          timers.delete(id);
          timer.callback();
        }
        currentTime = end;
      }
    };
  }, { implementation: visibilitySource, canvasMode });
}

const browser = await chromium.launch({ executablePath, headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const syntheticRequests = new Set();
  let unavailableImage = -1;
  let unavailableImageGate;
  const styleLinks = ["viewer", "gallery-navigation", "panels", "responsive"]
    .map(name => `<link rel="stylesheet" href="/modules/short-videos/styles/${name}.css">`).join("");
  const reelRail = `<aside class="short-video-rail">
    <div class="short-video-author-rail">
      <button aria-label="作者" class="short-video-rail-button is-author is-icon-only"><strong><span class="short-video-author-avatar"></span></strong></button>
    </div>
    ${[["点赞", "like", "2.2万"], ["评论", "comment", "64"], ["收藏", "collect", "4030"],
      ["分享", "share", "3052"], ["原声", "listen", "原声"], ["更多", "more", ""]]
      .map(([label, kind, copy]) => `<button aria-label="${label}" class="short-video-rail-button is-${kind}${copy ? "" : " is-icon-only"}"><strong><span class="short-video-icon"></span></strong>${copy ? `<span>${copy}</span>` : ""}</button>`).join("")}
  </aside>`;
  const workNav = `<div class="short-video-nav-pair">
    <button class="short-video-rail-button is-nav" aria-label="上一个"><strong></strong></button>
    <button class="short-video-rail-button is-nav" aria-label="下一个"><strong></strong></button>
  </div>`;
  const serveFixture = async route => {
    const { pathname } = new URL(route.request().url());
    if (pathname === "/fixture") {
      await route.fulfill({ contentType: "text/html", body: `<!doctype html><meta charset="utf-8">
        ${styleLinks}
        <body class="standalone-module-view short-video-view short-video-browser-active">
        <main id="workGrid"><section class="short-video-browser">
        <div class="short-video-browser-top">
          <button class="short-video-close" aria-label="Back"><span class="short-video-icon"></span></button>
          <button class="short-video-browser-search" aria-label="Search"><span class="short-video-icon"></span><span class="short-video-browser-search-text">搜索作品</span><span class="short-video-browser-search-action">搜索</span></button>
        </div>
        <div class="short-video-reel-stack">
        <div class="short-video-reel-panel is-current is-gallery-post">
          <div class="short-video-stage is-gallery-stage is-video-ready"></div>
          <div class="short-video-caption">
            <button class="short-video-caption-author"><span><strong>Author</strong><em>11-16</em></span></button>
            <div class="short-video-caption-copy"><p>画面说明 <button class="short-video-caption-tag">#风景</button></p></div>
          </div>
          ${reelRail}
        </div></div>${workNav}<div class="short-video-control-bar is-gallery has-sound-control">
          <button class="short-video-control-icon short-video-gallery-play-toggle">Play</button><span class="short-video-gallery-control-label">1 / 40</span><span class="short-video-gallery-control-spacer"></span>
          <button class="short-video-control-original">原作品</button>
          <button class="short-video-control-toggle short-video-control-auto"><span class="short-video-control-switch-track"></span>连播</button>
          <button type="button" class="short-video-control-toggle short-video-gallery-clear" title="隐藏播放器界面（J）" aria-keyshortcuts="J"><span class="short-video-control-switch-track" aria-hidden="true"></span>清屏</button>
          <button class="short-video-control-icon short-video-gallery-sound-toggle">Sound</button>
          <button class="short-video-control-icon gallery-fullscreen-fixture" aria-label="全屏查看图文"><span class="short-video-icon"></span></button>
        </div></section></main>` });
    } else if (pathname === "/video-fixture") {
      await route.fulfill({ contentType: "text/html", body: `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">${styleLinks}
        <body class="standalone-module-view short-video-view short-video-browser-active">
        <main id="workGrid"><section class="short-video-browser">
        <div class="short-video-reel-stack"><div class="short-video-reel-panel is-current is-portrait-video">
          <div class="short-video-stage is-portrait-video is-video-ready"></div>${reelRail}
        </div></div>${workNav}<div class="short-video-control-bar">
          <button class="short-video-control-play" data-fixture-icon="play" aria-label="播放"></button>
          <span class="short-video-control-time">0:01 / 0:14</span>
          <div class="short-video-control-progress-wrap"><div class="short-video-buffered-track"></div><input type="range" class="short-video-control-progress" aria-label="播放进度"></div>
          <span class="short-video-control-spacer"></span>
          <div class="short-video-control-tools">
            <button class="short-video-control-toggle short-video-control-auto active" aria-busy="true"><span class="short-video-control-switch-track"></span><span class="short-video-control-auto-label">准备中</span></button>
            <button class="short-video-control-toggle short-video-control-clear"><span class="short-video-control-switch-track"></span>清屏</button>
            <button class="short-video-control-quality">1080P</button><button class="short-video-control-rate">倍速</button>
            <button class="short-video-control-icon short-video-control-settings" data-fixture-icon="more" aria-label="更多播放设置"></button>
            <button class="short-video-control-icon short-video-control-pip" data-fixture-icon="pictureInPicture" aria-label="画中画"></button>
            <div class="short-video-control-volume"><button class="short-video-control-icon" data-fixture-icon="volume2" aria-label="静音"></button></div>
            <button class="short-video-control-icon short-video-control-smart-fill">智能</button>
            <button class="short-video-control-icon" data-short-video-fullscreen-control="icon" data-fixture-icon="fullscreen" aria-label="全屏"></button>
          </div>
        </div></section></main>` });
    } else if (pathname.startsWith("/synthetic/")) {
      syntheticRequests.add(pathname);
      if (pathname === `/synthetic/${unavailableImage}.svg`) {
        if (unavailableImageGate) await unavailableImageGate;
        await route.fulfill({ status: 503 });
      } else {
        const landscape = pathname === "/synthetic/4.svg";
        const width = landscape ? 1200 : 500;
        await route.fulfill({ contentType: "image/svg+xml", body: `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="800"><rect width="${width}" height="800" fill="${landscape ? "coral" : "teal"}"/></svg>` });
      }
    } else if (pathname.startsWith("/modules/short-videos/")) {
      await route.fulfill({ contentType: pathname.endsWith(".css") ? "text/css" : "text/javascript",
        body: fs.readFileSync(new URL(`../public${pathname}`, import.meta.url)) });
    } else await route.abort();
  };
  await page.route("**/*", serveFixture);
  await page.goto("http://127.0.0.1/fixture");
  await page.evaluate(async galleryModule => {
    const { createShortVideoGalleryPlayer } = await import(galleryModule);
    const stage = document.querySelector(".short-video-stage"), noop = () => {};
    const notBlocked = () => false;
    let galleryLikes = 0;
    window.readGalleryLikes = () => galleryLikes;
    document.querySelector(".short-video-gallery-clear").addEventListener("click", event => {
      event.currentTarget.closest(".short-video-browser").classList.add("is-clear-screen");
    });
    const images = Array.from({ length: 40 }, (_, index) => ({ url: `/synthetic/${index}.svg`, type: "image" }));
    const render = createShortVideoGalleryPlayer({
      applyVideoOrientation: noop, clearPlayerSoundBlocked: noop, createIcon: () => document.createElement("span"),
      currentShortVideoVolume: () => .5, els: { workGrid: document.querySelector("#workGrid") }, galleryImageEntries: video => video.images,
      handleGalleryAutoNext: noop, markPlayerSoundBlocked: noop, persistShortVideoWatch: noop, setIconButton: noop,
      isShortVideoKeyboardControl: target => Boolean(target.closest("button, select")),
      isShortVideoGestureClickBlocked: notBlocked, revealShortVideoClearScreen: notBlocked,
      wasClearScreenJustRevealed: notBlocked, showHeartBurst: noop,
      toggleShortVideoAction: () => { galleryLikes += 1; },
      SHORT_VIDEO_DOUBLE_TAP_WINDOW_MS: 520, SHORT_VIDEO_GALLERY_ADVANCE_MS: 4000, state: { shortVideo: { muted: true } }
    });
    const gallery = render({ id: "fixture", title: "Synthetic gallery", images }, { stage });
    stage.append(gallery);
    window.showSingleLiveFixture = () => {
      gallery.shortVideoGalleryDispose();
      gallery.replaceWith(render({ id: "single-live-fixture", galleryPresentation: "live-photo", images: images.slice(0, 1) }, { stage }));
    };
    await gallery.shortVideoGalleryReady;
    gallery.shortVideoGalleryPause("user");
    window.stepGallery = index => new Promise((resolve, reject) => {
      const delta = index - Number(gallery.dataset.galleryIndex);
      const button = Math.abs(delta) === 1
        ? gallery.querySelector(`.short-video-gallery-nav.${delta > 0 ? "is-next" : "is-previous"}`)
        : gallery.querySelector(".short-video-gallery-progress").children[index];
      const commit = new MutationObserver(() => {
        if (Number(gallery.dataset.galleryIndex) !== index) return;
        window.clearTimeout(timeout); commit.disconnect(); resolve();
      });
      const timeout = window.setTimeout(() => { commit.disconnect(); reject(new Error(`Gallery did not commit item ${index}`)); }, 5000);
      commit.observe(gallery, { attributes: true, attributeFilter: ["data-gallery-index"] });
      button.click();
    });
  }, galleryModule);
  await page.waitForSelector(".short-video-gallery-track > img");
  {
    const gallery = page.locator(".short-video-gallery-player");
    const galleryTabs = gallery.getByRole("tab");
    const preview = gallery.locator(".short-video-gallery-seek-preview");
    const targetIndex = 19;
    const targetPath = `/synthetic/${targetIndex}.svg`;
    const target = galleryTabs.nth(targetIndex);
    const startingIndex = await gallery.getAttribute("data-gallery-index");
    assert.equal(await preview.count(), 1);
    assert.equal(await preview.getAttribute("aria-hidden"), "true", "segment tab labels already expose the position to assistive technology");
    assert.equal(syntheticRequests.has(targetPath), false, "the hovered fixture item must begin outside the preload window");
    await page.evaluate(path => {
      const decode = HTMLImageElement.prototype.decode;
      let calls = 0;
      HTMLImageElement.prototype.decode = function (...args) {
        if (this.src && new URL(this.src).pathname === path) calls += 1;
        return decode.apply(this, args);
      };
      window.readGalleryPreviewDecodes = () => calls;
      window.stopGalleryPreviewDecodeProbe = () => { HTMLImageElement.prototype.decode = decode; };
    }, targetPath);
    const expectPreview = index => page.waitForFunction(text => {
      const hint = document.querySelector(".short-video-gallery-seek-preview.is-visible");
      return hint?.textContent.trim() === text;
    }, `${index + 1} / 40`);
    const expectHiddenPreview = () => page.waitForFunction(() => {
      const hint = document.querySelector(".short-video-gallery-seek-preview");
      if (!hint) return false;
      const { display, visibility, opacity } = getComputedStyle(hint);
      return display === "none" || visibility === "hidden" || Number(opacity) === 0;
    });
    const hoverPreview = async (index) => {
      await galleryTabs.nth(index).hover();
      await expectPreview(index);
    };
    try {
      await hoverPreview(targetIndex);
      await page.mouse.move(640, 300);
      await expectHiddenPreview();

      await page.keyboard.press("Tab");
      await target.focus();
      assert.equal(await target.evaluate(tab => tab.matches(":focus-visible")), true);
      await expectPreview(targetIndex);
      await target.evaluate(tab => tab.blur());
      await expectHiddenPreview();

      const viewer = page.locator(".short-video-browser");
      const stack = viewer.locator(".short-video-reel-stack");
      for (const [surface, style] of [[viewer, "is-clear-screen"], [stack, "is-dragging"]]) {
        await hoverPreview(targetIndex);
        await surface.evaluate((element, name) => element.classList.add(name), style);
        await expectHiddenPreview();
        await page.mouse.move(640, 300);
        await surface.evaluate((element, name) => element.classList.remove(name), style);
      }

      await target.evaluate(tab => {
        const box = tab.getBoundingClientRect();
        const pointer = { bubbles: true, pointerType: "touch", pointerId: 7, clientX: box.x + box.width / 2, clientY: box.y + box.height / 2 };
        for (const name of ["pointerover", "pointermove", "pointerdown"]) tab.dispatchEvent(new PointerEvent(name, pointer));
      });
      assert.equal(await preview.evaluate(hint => hint.classList.contains("is-visible")), false,
        "touch-origin hover and pointerdown must not show a desktop position prompt");
      assert.equal(await gallery.getAttribute("data-gallery-index"), startingIndex, "inspecting a timeline position never seeks");
      assert.equal(syntheticRequests.has(targetPath), false, "hover and focus must not request an unvisited target");
      assert.equal(await page.evaluate(() => window.readGalleryPreviewDecodes()), 0, "previewing a position does not decode artwork");
    } finally {
      await page.evaluate(() => window.stopGalleryPreviewDecodeProbe());
    }
  }
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Performance.enable");
  await cdp.send("Emulation.setCPUThrottlingRate", { rate: cpuRate });
  const metrics = async () => Object.fromEntries((await cdp.send("Performance.getMetrics")).metrics.map(({ name, value }) => [name, value]));
  const measurements = [];
  {
    const before = await metrics();
    const sample = await page.evaluate(async () => {
      const gallery = document.querySelector(".short-video-gallery-player"), progress = gallery.querySelector(".short-video-gallery-progress");
      const rect = Element.prototype.getBoundingClientRect;
      let layoutReads = 0, layoutReadMs = 0, selectionWrites = 0;
      Element.prototype.getBoundingClientRect = function (...args) {
        if (!gallery.contains(this)) return rect.apply(this, args);
        const start = performance.now();
        const result = rect.apply(this, args);
        layoutReads++;
        layoutReadMs += performance.now() - start;
        return result;
      };
      const writes = new MutationObserver(records => { selectionWrites += records.length; });
      writes.observe(progress, { subtree: true, attributes: true, attributeFilter: ["aria-selected"] });
      const steps = [...Array.from({ length: 20 }, (_, index) => index + 1), ...Array.from({ length: 20 }, (_, index) => 19 - index)];
      try {
        for (const index of steps) {
          await window.stepGallery(index);
          if ([...progress.children].some((button, offset) => button.getAttribute("aria-selected") !== String(offset === index)
            || button.hasAttribute("aria-current") !== (offset === index) || button.classList.contains("active") !== (offset === index)
            || button.classList.contains("is-past") !== (offset < index))) {
            throw new Error(`incorrect progress tab state after step to ${index}`);
          }
        }
        return { steps: steps.length, layoutReads, layoutReadMs, selectionWrites: selectionWrites + writes.takeRecords().length };
      } finally { writes.disconnect(); Element.prototype.getBoundingClientRect = rect; }
    });
    const after = await metrics();
    measurements.push({ ...sample, layouts: after.LayoutCount - before.LayoutCount, layoutMs: (after.LayoutDuration - before.LayoutDuration) * 1000,
      styleRecalculations: after.RecalcStyleCount - before.RecalcStyleCount, styleMs: (after.RecalcStyleDuration - before.RecalcStyleDuration) * 1000 });
  }
  console.log(`GALLERY_STEP_LAYOUT ${JSON.stringify({ cpuRate, measurements })}`);
  for (const sample of measurements) {
    assert(sample.layoutReads <= sample.steps, "at most one animation layout read per step");
    assert(sample.selectionWrites <= 2 * sample.steps, "only the old and new progress tabs need selection updates");
  }

  await cdp.send("Emulation.setCPUThrottlingRate", { rate: 1 });
  await page.setViewportSize({ width: 1280, height: 900 });
  {
    await page.evaluate(() => window.stepGallery(2));
    const partial = await page.evaluate(async () => {
      const gallery = document.querySelector(".short-video-gallery-player");
      gallery.shortVideoGalleryDragStart();
      gallery.shortVideoGalleryDragMove(-120);
      await new Promise(requestAnimationFrame);
      const accessible = gallery.querySelector(".is-drag-preview").getAttribute("aria-hidden");
      gallery.shortVideoGalleryDragCancel();
      return accessible;
    });
    assert.equal(partial, "true");
    await page.waitForFunction(() => !document.querySelector(".short-video-gallery-drag-backdrop"));
    assert.equal(await page.locator(".short-video-gallery-player").getAttribute("data-gallery-index"), "2");

    await page.evaluate(() => {
      const gallery = document.querySelector(".short-video-gallery-player");
      gallery.shortVideoGalleryDragStart();
      gallery.shortVideoGalleryDragEnd(-180, -1);
    });
    await page.waitForFunction(() => document.querySelector(".short-video-gallery-player").dataset.galleryIndex === "3"
      && !document.querySelector(".short-video-gallery-drag-backdrop"));
    assert.equal(await page.locator(".short-video-gallery-track > img").getAttribute("aria-hidden"), null, "the committed preview returns to the accessibility tree");
  }
  await page.emulateMedia({ reducedMotion: "reduce" });
  assert.deepEqual(await page.evaluate(async () => {
    await window.stepGallery(1);
    const gallery = document.querySelector(".short-video-gallery-player");
    return { index: gallery.dataset.galleryIndex,
      hasMotion: Boolean(gallery.parentElement.querySelector(".is-page-next, .is-page-previous, .is-entering-next, .is-entering-previous, .short-video-gallery-outgoing-frame, .short-video-gallery-outgoing-backdrop")) };
  }), { index: "1", hasMotion: false }, "reduced motion must skip image and counter entrance animations");

  const chrome = page.locator(".short-video-browser");
  const edgeNext = page.locator(".short-video-gallery-edge-nav.is-next");
  await page.mouse.move(420, 200);
  await chrome.evaluate(browser => browser.classList.add("is-controls-idle"));
  assert.equal(await edgeNext.evaluate(button => {
    const bounds = button.getBoundingClientRect();
    return button.contains(document.elementFromPoint(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2));
  }), false, "the hidden arrow must not intercept clicks over the picture");
  await page.keyboard.press("Tab");
  await edgeNext.focus();
  await chrome.evaluate(browser => browser.classList.remove("is-controls-idle"));
  assert.equal(await edgeNext.evaluate(button => getComputedStyle(button).pointerEvents), "auto", "a focused arrow stays interactive");
  await edgeNext.evaluate(button => button.blur());

  const player = page.locator(".short-video-gallery-player");
  const galleryTimeline = player.locator(".short-video-gallery-progress");
  const galleryStack = chrome.locator(".short-video-reel-stack");
  assert.equal(await galleryTimeline.isVisible(), true);
  for (const transition of ["is-dragging", "is-snap-next", "is-snap-prev", "is-boundary-rebounding"]) {
    await galleryStack.evaluate((stack, mode) => stack.classList.add(mode), transition);
    assert.equal(await galleryTimeline.isVisible(), false, `the gallery timeline must stay off moving reels (${transition})`);
    await galleryStack.evaluate((stack, mode) => stack.classList.remove(mode), transition);
    assert.equal(await galleryTimeline.isVisible(), true, "the active work recovers its timeline after the reel settles");
  }
  const galleryPanel = chrome.locator(".short-video-reel-panel.is-current");
  await galleryPanel.evaluate(panel => panel.classList.add("is-ghost-panel"));
  assert.equal(await galleryTimeline.isVisible(), false, "a preloaded neighboring gallery does not show a timeline");
  await galleryPanel.evaluate(panel => panel.classList.remove("is-ghost-panel"));
  const tabs = player.getByRole("tab");
  const expectSelection = async (index, { includeHidden = false } = {}) => {
    await page.locator(`.short-video-gallery-player[data-gallery-index="${index}"]`).waitFor();
    assert.equal(await player.getByRole("tab", { includeHidden }).nth(index).getAttribute("aria-selected"), "true");
  };
  const pressProgressKey = async (key, index) => {
    await page.keyboard.press(key);
    await expectSelection(index);
    assert.equal(await tabs.nth(index).evaluate((button) => button === document.activeElement), true);
    assert.equal(await player.locator('.short-video-gallery-progress button[tabindex="0"]').count(), 1);
  };
  await tabs.nth(1).focus();
  await pressProgressKey("ArrowRight", 2);
  await pressProgressKey("End", 39);
  await pressProgressKey("ArrowRight", 0);
  await pressProgressKey("ArrowLeft", 39);
  await pressProgressKey("Home", 0);
  {
    const firstTab = tabs.nth(0);
    const preview = player.locator(".short-video-gallery-seek-preview");
    await firstTab.hover();
    await pressProgressKey("End", 39);
    await firstTab.evaluate(tab => {
      const { x, y, width, height } = tab.getBoundingClientRect();
      tab.dispatchEvent(new PointerEvent("pointerover", {
        bubbles: true, pointerType: "mouse", clientX: x + width / 2, clientY: y + height / 2
      }));
    });
    assert.equal(await preview.textContent(), "40 / 40", "a layout-triggered pointerover cannot replace the latest keyboard preview");
    const { x, y, width, height } = await firstTab.boundingBox();
    await page.mouse.move(x + width / 2 + 2, y + height / 2);
    assert.equal(await preview.textContent(), "1 / 40", "moving the mouse within the same segment takes over from keyboard focus");
    assert.equal(await player.getAttribute("data-gallery-index"), "39", "moving the mouse does not commit the previewed position");
    await pressProgressKey("Home", 0);
  }
  await page.keyboard.press("Tab");
  assert.equal(await player.getByRole("button", { name: "上一项图集内容" }).evaluate((button) => button === document.activeElement), true,
    "Tab leaves the progress group after one stop even for a long gallery");
  assert.equal(await player.getByRole("group", { name: "图集翻页" }).count(), 0,
    "the desktop timeline replaces the floating pager in the accessibility tree");

  await page.mouse.move(420, 200);
  await page.keyboard.press("Shift+Tab");
  assert.equal(await tabs.nth(0).evaluate(button => button.matches(":focus-visible")), true);
  await tabs.nth(0).evaluate(button => button.blur());

  const seam = await tabs.nth(1).evaluate(button => {
    const next = button.nextElementSibling;
    const left = button.getBoundingClientRect();
    const right = next.getBoundingClientRect();
    return { x: (left.right + right.left) / 2, y: left.bottom - 2 };
  });
  await page.mouse.click(seam.x + 1, seam.y);
  await page.waitForTimeout(560);
  assert.equal(await player.getAttribute("data-gallery-playback-paused"), "1",
    "a click within the visual seam must not toggle canvas playback");
  await expectSelection(2);
  assert.equal(await tabs.nth(2).evaluate(button => document.activeElement === button), true);
  await page.mouse.dblclick(seam.x - 1, seam.y);
  await expectSelection(1);
  assert.equal(await page.evaluate(() => window.readGalleryLikes()), 0,
    "a double click within the visual seam must not trigger canvas likes");

  const galleryBrowser = page.locator(".short-video-browser");
  const clearScreenButton = page.locator(".short-video-gallery-clear");
  await page.setViewportSize({ width: 1024, height: 680 });
  await page.evaluate(() => window.stepGallery(4));
  await clearScreenButton.click();
  assert.equal(await clearScreenButton.isVisible(), false, "the clear-screen action hides with the toolbar");
  await page.locator(".short-video-stage").evaluate((stage) => { stage.tabIndex = -1; stage.focus(); });
  await page.keyboard.press("Tab");
  assert.equal(await page.evaluate(() => document.activeElement.matches("button")), false,
    "clear-screen mode must keep invisible gallery controls out of the keyboard tab order");
  await galleryBrowser.evaluate(browser => browser.classList.remove("is-clear-screen"));
  assert.equal(await galleryBrowser.getByRole("button", { name: "Back" }).count(), 1,
    "the controls return to the accessibility tree with the ordinary layout");

  const galleryBar = page.locator(".short-video-control-bar.is-gallery");
  const jump = player.getByRole("combobox", { name: "跳到指定图集项" });
  assert.equal(await jump.count(), 0, "the narrow-screen selector stays out of desktop progress navigation");
  {
    await page.setViewportSize({ width: 390, height: 780 });
    assert.equal(await clearScreenButton.isVisible(), false, "the mobile toolbar hides the desktop clear-screen action");
    assert.equal(await page.locator(".short-video-gallery-progress").isVisible(), false, "mobile uses the pager instead of many short segments");
    const arrow = player.getByRole("button", { name: "下一项内容" });
    const selectedIndex = 32;
    await jump.selectOption(String(selectedIndex));
    await expectSelection(selectedIndex, { includeHidden: true });
    assert.equal(await jump.inputValue(), String(selectedIndex));
    assert.equal(await player.getAttribute("data-gallery-playback-paused"), "1", "jumping preserves the user's pause");
    const nextIndex = (Number(await player.getAttribute("data-gallery-index")) + 1) % 40;
    await arrow.click();
    await page.locator(`.short-video-gallery-player[data-gallery-index="${nextIndex}"]`).waitFor();
    assert.equal(await jump.inputValue(), String(nextIndex), "arrow navigation also updates the native selector");
  }
  const retryIndex = 24;
  const previousSelection = await jump.inputValue();
  unavailableImage = retryIndex;
  await jump.selectOption(String(retryIndex));
  const retryAction = player.getByRole("button", { name: `重试载入第 ${retryIndex + 1} 项` });
  await retryAction.waitFor();
  assert.equal(await jump.inputValue(), previousSelection, "a failed request leaves the selector on the displayed item");
  const mobileViewport = page.viewportSize();
  await page.setViewportSize({ width: 1440, height: 900 });
  const actionCenter = async action => {
    const bounds = await action.boundingBox();
    assert(bounds);
    return [bounds.x + bounds.width / 2, bounds.y + bounds.height / 2];
  };
  const likes = await page.evaluate(() => window.readGalleryLikes());
  let finishFailedRetry;
  unavailableImageGate = new Promise(resolve => { finishFailedRetry = resolve; });
  try {
    await page.mouse.dblclick(...await actionCenter(retryAction));
    assert.equal(await player.getAttribute("aria-busy"), "true", "the first click starts a new read");
    assert.equal(await page.evaluate(() => window.readGalleryLikes()), likes,
      "a double click on Retry must not forward the second click to canvas likes");
    await page.mouse.dblclick(660, 330);
    assert.equal(await page.evaluate(() => window.readGalleryLikes()), likes + 1,
      "an intentional double click elsewhere on the canvas still works immediately");
  } finally {
    unavailableImageGate = null;
    finishFailedRetry();
  }
  await retryAction.waitFor();
  const skipIndex = retryIndex + Math.sign(retryIndex - Number(previousSelection));
  const skipAction = player.getByRole("button", { name: `跳过第 ${retryIndex + 1} 项，查看第 ${skipIndex + 1} 项` });
  const skipPoint = await actionCenter(skipAction);
  await page.mouse.click(...skipPoint);
  await page.mouse.click(...skipPoint);
  await expectSelection(skipIndex);
  assert.equal(await player.locator(".short-video-gallery-load-status").isVisible(), false,
    "there is no empty loading pill over the new picture after skipping");
  await page.waitForTimeout(560);
  assert.equal(await player.getAttribute("data-gallery-playback-paused"), "1",
    "a repeat click where Skip disappeared must preserve the user's pause");
  await page.mouse.click(...skipPoint);
  await page.waitForFunction(() => document.querySelector(".short-video-gallery-player").dataset.galleryPlaybackPaused === "0");
  await player.evaluate(gallery => gallery.shortVideoGalleryPause("user"));
  await page.setViewportSize(mobileViewport);
  unavailableImage = -1;
  await jump.selectOption(String(retryIndex));
  await expectSelection(retryIndex, { includeHidden: true });
  assert.equal(await jump.inputValue(), String(retryIndex), "choosing the failed item again retries it");
  await galleryBrowser.evaluate(element => element.classList.add("is-clear-screen"));
  assert.equal(await jump.count(), 0, "clear-screen keeps the jump selector out of focus and the accessibility tree");

  await page.setViewportSize({ width: 1440, height: 900 });
  await galleryBrowser.evaluate(element => element.classList.remove("is-clear-screen"));
  const advanceVisibility = (milliseconds) => page.evaluate(ms => window.controlVisibilityFixture.advance(ms), milliseconds);
  const controlsIdle = () => page.locator(".short-video-browser").evaluate(browser => browser.classList.contains("is-controls-idle"));
  const controlHit = action => action.evaluate(control => {
    const { x, y, width, height } = control.getBoundingClientRect();
    return control.contains(document.elementFromPoint(x + width / 2, y + height / 2));
  });
  await page.evaluate(() => document.activeElement.blur());
  await installControlVisibility(page);
  await page.mouse.move(640, 300);
  await advanceVisibility(2800);
  assert.equal(await controlsIdle(), true);
  assert.equal(await controlHit(galleryBar.locator(".short-video-gallery-play-toggle")), false,
    "desktop gallery secondary controls hide on idle just like the video toolbar");
  const idleGalleryTab = page.locator(".short-video-gallery-progress button.active");
  assert.equal(await controlHit(idleGalleryTab), true, "the idle gallery timeline remains independently hittable");
  await idleGalleryTab.evaluate(tab => tab.addEventListener("click", () => { tab.dataset.idleClick = "1"; }));
  await page.mouse.click(...await actionCenter(idleGalleryTab));
  assert.equal(await idleGalleryTab.getAttribute("data-idle-click"), "1", "the first click reaches an idle gallery segment");

  await page.evaluate(() => window.showSingleLiveFixture());
  assert.equal(await player.locator(".short-video-gallery-progress").count(), 0, "single Live Photos have no segmented progress markup");

  await page.goto("http://127.0.0.1/video-fixture");
  await page.evaluate(async () => {
    const { setIconButton } = await import("/modules/short-videos/icons.js");
    for (const button of document.querySelectorAll("[data-fixture-icon]")) {
      setIconButton(button, button.dataset.fixtureIcon, button.getAttribute("aria-label"));
    }
  });
  const videoBar = page.locator(".short-video-control-bar");
  const seek = videoBar.getByRole("slider", { name: "播放进度" });
  const videoNavigation = page.locator(".short-video-nav-pair button");
  {
    for (const button of await videoNavigation.all()) await button.click({ trial: true });
    const bounds = await seek.boundingBox();
    assert(bounds, "the video timeline remains visible");
    await seek.click({ position: { x: bounds.width * .3, y: bounds.height / 2 } });
    const previous = Number(await seek.inputValue());
    await seek.click({ position: { x: bounds.width - 40, y: bounds.height / 2 } });
    assert(Number(await seek.inputValue()) > previous, "the native video slider remains scrubbable");
  }

  for (const [width, height] of [[1440, 900], [390, 844]]) {
    await page.setViewportSize({ width, height });
    const visibleSeek = await seek.boundingBox();
    assert(visibleSeek, "the video timeline has a visible hit area");
    await videoBar.evaluate(bar => bar.parentElement.classList.add("is-controls-idle"));
    const x = visibleSeek.x + visibleSeek.width * .35;
    const y = visibleSeek.y + visibleSeek.height / 2;
    await page.mouse.click(x, y);
    assert(Math.abs(Number(await seek.inputValue()) - 35) < 3, `the first idle click seeks at ${width}×${height}`);
    const idleControls = await videoBar.evaluate(bar => {
      const tools = bar.querySelector(".short-video-control-tools");
      const play = bar.querySelector(".short-video-control-play");
      return [getComputedStyle(tools).pointerEvents, getComputedStyle(play).pointerEvents];
    });
    assert.deepEqual(idleControls, ["none", "none"], "hidden video buttons do not intercept the pointer");
    await videoBar.evaluate(bar => bar.parentElement.classList.add("is-clear-screen"));
    assert.equal(await seek.count(), 0, "clear screen hides the idle timeline from keyboard and pointer interactions");
    await videoBar.evaluate(bar => bar.parentElement.classList.remove("is-controls-idle", "is-clear-screen"));
  }
  await page.setViewportSize({ width: 1440, height: 900 });

  const quickRate = videoBar.locator(".short-video-control-rate");
  const quickPiP = videoBar.locator(".short-video-control-pip");
  assert(await quickRate.isVisible() && await quickPiP.isVisible());
  await page.setViewportSize({ width: 681, height: 480 });
  await videoBar.evaluate(bar => bar.parentElement.classList.add("is-author-panel-open"));
  assert(!await quickRate.isVisible() && !await quickPiP.isVisible());
  await videoBar.getByRole("button", { name: "更多播放设置" }).click({ trial: true });
  await videoBar.evaluate(bar => bar.parentElement.classList.remove("is-author-panel-open"));
  assert(await quickRate.isVisible() && await quickPiP.isVisible(), "full video shortcuts return when the drawer closes");

  await page.setViewportSize({ width: 1440, height: 900 });
  const videoBrowser = page.locator(".short-video-browser");
  await videoBrowser.evaluate(browser => {
    const drawer = document.createElement("aside");
    drawer.className = "short-video-author-panel";
    drawer.setAttribute("aria-modal", "false");
    const comment = document.createElement("button");
    comment.textContent = "查看评论";
    drawer.append(comment);
    browser.append(drawer);
    browser.classList.add("is-author-panel-open");
  });
  const drawer = videoBrowser.locator(".short-video-author-panel");
  const drawerAction = videoBrowser.getByRole("button", { name: "查看评论" });
  assert.equal(await drawer.isVisible(), true);
  await videoBrowser.evaluate(browser => browser.classList.add("is-clear-screen"));
  assert.equal(await drawer.isVisible(), false, "ordinary video clear screen hides its desktop comments drawer");
  assert.equal(await drawerAction.count(), 0, "the hidden drawer's controls leave the accessibility tree");
  await videoBrowser.evaluate(browser => browser.classList.remove("is-clear-screen"));
  assert.equal(await drawerAction.isVisible(), true, "leaving clear screen restores the same drawer");

  await videoBrowser.evaluate(browser => {
    browser.querySelector(".short-video-author-panel").remove();
    browser.classList.remove("is-author-panel-open");
    document.activeElement.blur();
  });
  await installControlVisibility(page);
  await page.mouse.move(640, 300);
  await advanceVisibility(2800);
  const ordinaryPlay = videoBar.locator(".short-video-control-play");
  assert.equal(await controlsIdle(), true);
  assert.equal(await controlHit(ordinaryPlay), false);
  assert.equal(await controlHit(seek), true, "the video seek remains independently hittable during real idle");

  const playPoint = await actionCenter(ordinaryPlay);
  await page.mouse.move(...playPoint);
  await advanceVisibility(2800);
  assert.equal(await controlsIdle(), false, "parking the pointer over a control must keep it available");
  assert.equal(await controlHit(ordinaryPlay), true);
  await page.mouse.click(...playPoint);
  assert.equal(await page.evaluate(() => window.controlVisibilityFixture.isPaused()), true, "the first stationary click pauses the ordinary video");
  await page.mouse.move(640, 300);
  await advanceVisibility(2800);
  assert.equal(await controlsIdle(), false, "a paused video retains its playback controls");

  await page.evaluate(() => window.controlVisibilityFixture.setPaused(false));
  const railControl = page.locator(".short-video-rail-button.is-collect");
  await railControl.click();
  assert.equal(await railControl.evaluate(button => button === document.activeElement && !button.matches(":focus-visible")), true);
  await advanceVisibility(2800);
  assert.equal(await controlsIdle(), true, "mouse focus on a side action outside the toolbar must not pin the toolbar");
  await page.keyboard.press("Tab");
  assert.equal(await controlsIdle(), false, "keyboard focus wakes idle actions");
  for (let index = 0; index < 22 && !await videoBar.evaluate(bar => bar.contains(document.activeElement)); index++) {
    await page.keyboard.press("Tab");
  }
  assert.equal(await videoBar.evaluate(bar => bar.contains(document.activeElement) && document.activeElement.matches(":focus-visible")), true,
    "the revealed toolbar is reachable in the native tab order");
  await advanceVisibility(2800);
  assert.equal(await controlsIdle(), false, "keyboard focus pins the toolbar while its control is in use");

  await page.evaluate(() => document.activeElement.blur());
  await page.mouse.move(640, 300);
  await advanceVisibility(2800);
  assert.equal(await controlsIdle(), true);
  await page.mouse.move(640, -30);
  assert.equal(await controlsIdle(), true, "leaving an idle viewer must not flash its toolbar");
  await advanceVisibility(800);
  await page.mouse.move(640, 300);
  assert.equal(await controlsIdle(), false, "entering at the exact prior coordinate still wakes the toolbar");
  await videoBrowser.evaluate(browser => browser.classList.add("is-clear-screen"));
  await page.mouse.move(640, 880);
  assert.equal(await seek.count(), 0, "pointer activity cannot make a clear-screen slider keyboard-accessible");

  const touchPage = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  await touchPage.route("**/*", serveFixture);
  try {
    await touchPage.goto("http://127.0.0.1/video-fixture");
    await installControlVisibility(touchPage, { canvasMode: "video" });
    assert.equal(await touchPage.evaluate(() => matchMedia("(pointer: coarse)").matches && innerWidth === 390), true);
    const touchViewer = touchPage.locator(".short-video-browser");
    const touchIdle = () => touchViewer.evaluate(viewer => viewer.classList.contains("is-controls-idle"));
    const canvasState = () => touchPage.evaluate(() => window.controlVisibilityFixture.readCanvas());
    const enterIdle = async () => {
      await touchPage.evaluate(() => {
        document.activeElement.blur();
        window.controlVisibilityFixture.setPaused(false);
        window.controlVisibilityFixture.advance(3100);
      });
      assert.equal(await touchIdle(), true);
    };
    const touchVideo = touchPage.locator(".short-video-stage video");
    await enterIdle();
    await touchVideo.evaluate(video => video.dispatchEvent(new PointerEvent("pointermove", {
      bubbles: true, pointerType: "touch", clientX: 195, clientY: 310
    })));
    assert.equal(await touchIdle(), true, "a touch move before contact must not reveal controls ahead of the native press");
    await touchPage.touchscreen.tap(195, 310);
    assert.equal(await touchIdle(), false);
    assert.deepEqual(await canvasState(), { paused: false, toggles: 0, likes: 0 },
      "native idle reveal survives the stage's synchronous focus and does not reach the playback click");
    await touchPage.waitForTimeout(650);
    await touchPage.touchscreen.tap(195, 310);
    assert.deepEqual(await canvasState(), { paused: true, toggles: 1, likes: 0 },
      "a later intentional touch at the same point controls playback after the pair window closes");

    await enterIdle();
    const touchSlider = touchPage.getByRole("slider", { name: "播放进度" });
    const sliderBox = await touchSlider.boundingBox();
    assert(sliderBox);
    const priorValue = await touchSlider.inputValue();
    const sliderX = sliderBox.x + sliderBox.width * (Number(priorValue) > 65 ? .25 : .8);
    await touchPage.touchscreen.tap(sliderX, sliderBox.y + sliderBox.height / 2);
    assert.notEqual(await touchSlider.inputValue(), priorValue, "the first direct touch still operates an idle progress range");
    assert.equal(await touchIdle(), false);
    await touchPage.touchscreen.tap(...await actionCenter(touchPage.locator(".short-video-control-play")));
    assert.deepEqual(await canvasState(), { paused: true, toggles: 1, likes: 0 }, "the visible playback button still acts directly");

    await enterIdle();
    await touchPage.touchscreen.tap(195, 475);
    await touchPage.touchscreen.tap(195, 475);
    assert.deepEqual(await canvasState(), { paused: false, toggles: 1, likes: 1 },
      "native double tap still reaches the like handler while neither of its clicks changes playback");

    await enterIdle();
    await touchViewer.evaluate(viewer => viewer.classList.add("is-clear-screen"));
    await touchPage.touchscreen.tap(195, 560);
    assert.equal(await touchViewer.evaluate(viewer => viewer.classList.contains("is-clear-screen")), false,
      "a clear-screen touch takes its existing wake path even when the idle class is present");
    assert.deepEqual(await canvasState(), { paused: false, toggles: 1, likes: 1 });
  } finally {
    await touchPage.close();
  }
  console.log("Gallery page jumps, keyboard navigation, drag, retry, shared controls and touch interactions passed");
} finally { await browser.close(); }
