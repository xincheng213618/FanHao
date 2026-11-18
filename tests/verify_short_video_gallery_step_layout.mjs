import assert from "node:assert/strict";
import fs from "node:fs";
import { execFileSync } from "node:child_process";
import { chromium } from "playwright-core";

const executablePath = [process.env.CHROME_PATH, "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
  "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe", "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe"]
  .filter(Boolean).find(path => fs.existsSync(path));
assert(executablePath, "Chrome or Edge required for the private gallery layout fixture");
const legacy = process.argv.includes("--legacy");
const cpuRate = process.argv.includes("--normal-cpu") ? 1 : 4;
const galleryModule = "/modules/short-videos/gallery-player.js";
const source = legacy ? execFileSync("git", ["show", `HEAD:public${galleryModule}`], { cwd: new URL("..", import.meta.url), encoding: "utf8" }) : null;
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
      <button aria-label="关注" class="short-video-follow-button is-rail">+</button>
    </div>
    ${[["点赞", "like", "2.2万"], ["评论", "comment", "64"], ["收藏", "collect", "4030"], ["清单", "collection", "清单"],
      ["分享", "share", "3052"], ["原声", "listen", "原声"], ["识别", "ai", "识别"], ["更多", "more", ""]]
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
    } else if (pathname === galleryModule && source) {
      await route.fulfill({ contentType: "text/javascript", body: source });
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
    window.measureGalleryDrag = () => {
      const viewport = gallery.querySelector(".short-video-gallery-viewport");
      const track = gallery.querySelector(".short-video-gallery-track");
      const preview = track.querySelector(".is-drag-preview");
      const current = track.querySelector("img:not(.is-drag-preview)");
      const { left, right, width } = viewport.getBoundingClientRect();
      const clipPath = getComputedStyle(viewport).clipPath;
      const insets = clipPath === "none" ? ["0px"] : clipPath.slice(6, -1).split(/\s+/);
      const length = value => parseFloat(value) * (value.endsWith("%") ? width / 100 : 1);
      const clipLeft = left + length(insets[3] ?? insets[1] ?? insets[0]);
      const clipRight = right - length(insets[1] ?? insets[0]);
      const artwork = image => {
        const box = image.getBoundingClientRect(), style = getComputedStyle(image);
        const contentLeft = box.left + parseFloat(style.paddingLeft);
        const contentRight = box.right - parseFloat(style.paddingRight);
        const fitWidth = Math.min(contentRight - contentLeft, box.height * image.naturalWidth / image.naturalHeight);
        const center = (contentRight + contentLeft) / 2;
        const visible = Math.max(0, Math.min(clipRight, center + fitWidth / 2) - Math.max(clipLeft, center - fitWidth / 2));
        return { width: fitWidth, center, visible };
      };
      const offset = element => new DOMMatrixReadOnly(getComputedStyle(element).transform).m41;
      const backdrop = stage.querySelector(".short-video-gallery-drag-backdrop");
      return { center: (right + left) / 2, stageWidth: width, clipWidth: clipRight - clipLeft,
        current: artwork(current), preview: preview ? artwork(preview) : null,
        travel: Math.abs(offset(track)), span: preview ? Math.abs(offset(preview)) : 0,
        opacity: backdrop ? Number(getComputedStyle(backdrop).opacity) : 0 };
    };
  }, galleryModule);
  await page.waitForSelector(".short-video-gallery-track > img");
  if (!legacy) {
    const gallery = page.locator(".short-video-gallery-player");
    const galleryTabs = gallery.getByRole("tab");
    const preview = gallery.locator(".short-video-gallery-seek-preview");
    const targetIndex = 19;
    const targetPath = `/synthetic/${targetIndex}.svg`;
    const target = galleryTabs.nth(targetIndex);
    const startingIndex = await gallery.getAttribute("data-gallery-index");
    assert.equal(await preview.count(), 1);
    assert.equal(await preview.getAttribute("aria-hidden"), "true", "segment tab labels already expose the position to assistive technology");
    const captionShadowClip = await page.locator(".short-video-caption").evaluate(caption => getComputedStyle(caption, "::before").clipPath);
    const clipInsets = captionShadowClip.match(/^inset\(([^)]*)\)$/)?.[1].split(/\s+/);
    assert.equal(Number.parseFloat(clipInsets?.[2]), 0, "the desktop caption shadow is clipped at its lower edge");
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
      const bounds = await preview.boundingBox();
      assert(bounds, "the position prompt must have a visible box on desktop");
      return bounds;
    };
    try {
      const middle = await hoverPreview(targetIndex);
      const segment = await target.boundingBox();
      assert(segment);
      assert(Math.abs(middle.x + middle.width / 2 - segment.x - segment.width / 2) <= 2,
        "the position prompt aligns to the segment center, not the mouse edge");
      const first = await hoverPreview(0);
      const last = await hoverPreview(39);
      const galleryBounds = await gallery.boundingBox();
      assert(galleryBounds && first.x >= galleryBounds.x - .5 && last.x + last.width <= galleryBounds.x + galleryBounds.width + .5,
        "the prompt stays within the gallery at both ends of the timeline");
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
  for (let repeat = 0; repeat < 3; repeat++) {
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
  console.log(`GALLERY_STEP_LAYOUT ${JSON.stringify({ legacy, cpuRate, measurements })}`);
  if (!legacy) for (const sample of measurements) {
    assert.equal(sample.layoutReads, sample.steps, "each accepted step must share one animation style flush");
    assert.equal(sample.selectionWrites, 2 * sample.steps, "only the old and new progress tabs may write aria-selected");
  }

  await cdp.send("Emulation.setCPUThrottlingRate", { rate: 1 });
  await page.setViewportSize({ width: 900, height: 680 });
  await page.locator(".short-video-browser").evaluate(browser => browser.classList.add("is-author-panel-open"));
  const motions = await page.evaluate(async () => {
    const gallery = document.querySelector(".short-video-gallery-player"), samples = [];
    let lastCounter;
    for (const index of [1, 2, 1, 39, 0]) {
      await window.stepGallery(index);
      const animations = gallery.getAnimations({ subtree: true });
      const counter = animations.find(animation => animation.animationName?.startsWith("shortVideoGalleryCounter"));
      const image = animations.find(animation => animation.animationName?.startsWith("shortVideoGalleryEnter"));
      const progress = [...gallery.querySelector(".short-video-gallery-progress").children];
      samples.push({ counter: counter?.animationName, restarted: Boolean(counter && counter !== lastCounter), image: image?.animationName,
        segment: animations.some(animation => animation.animationName === "shortVideoGallerySegmentProgress"),
        selected: progress.findIndex(button => button.getAttribute("aria-selected") === "true"),
        past: progress.filter(button => button.classList.contains("is-past")).length });
      lastCounter = counter;
    }
    return samples;
  });
  assert.deepEqual(motions, [[1, "Next"], [2, "Next"], [1, "Previous"], [39, "Next"], [0, "Previous"]].map(([index, direction]) => ({
    counter: `shortVideoGalleryCounter${direction}`, restarted: true, image: `shortVideoGalleryEnter${direction}`, segment: true,
    selected: index, past: index
  })), "native animations must restart even in the same direction, with the correct progress state after jumps");
  await page.locator(".short-video-browser").evaluate(browser => browser.classList.remove("is-author-panel-open"));
  await page.setViewportSize({ width: 1280, height: 900 });
  if (!legacy) {
    const transitions = await page.evaluate(async () => {
      const stage = document.querySelector(".short-video-stage");
      const samples = [];
      for (const index of [1, 0, 2]) {
        await window.stepGallery(index);
        const incoming = stage.querySelector(".short-video-gallery-track > img");
        const outgoing = stage.querySelectorAll(".short-video-gallery-outgoing > img");
        const backdrop = stage.querySelector(".short-video-gallery-outgoing-backdrop");
        const backgroundUrl = element => element?.style.getPropertyValue("--short-video-cover");
        samples.push({
          incoming: incoming.getAttribute("src"),
          incomingOpacity: getComputedStyle(incoming).opacity,
          outgoing: [...outgoing].map(frame => frame.getAttribute("src")),
          activeBackdrop: backgroundUrl(stage),
          outgoingBackdrop: backgroundUrl(backdrop),
          exitAnimations: stage.getAnimations({ subtree: true }).filter(animation => animation.animationName === "shortVideoGalleryLeave").length
        });
      }
      return samples;
    });
    const url = index => `/synthetic/${index}.svg`;
    assert.deepEqual(transitions, [[0, 1], [1, 0], [0, 2]].map(([from, to]) => ({
      incoming: url(to), incomingOpacity: "1", outgoing: [url(from)],
      activeBackdrop: `url("${url(to)}")`, outgoingBackdrop: `url("${url(from)}")`, exitAnimations: 2
    })), "rapid steps must pair the previous foreground and backdrop over an opaque incoming image");
    const reversal = await page.evaluate(async () => {
      const stage = document.querySelector(".short-video-stage");
      const opacityAt = time => stage.getAnimations({ subtree: true })
        .filter(animation => animation.animationName === "shortVideoGalleryLeave")
        .map(animation => {
          animation.pause();
          animation.currentTime = time;
          return Number(getComputedStyle(animation.effect.target).opacity);
        });
      await window.stepGallery(3);
      const original = opacityAt(36);
      await window.stepGallery(2);
      return { original, reversed: opacityAt(0) };
    });
    assert.equal(reversal.original.length, 2);
    assert.equal(reversal.reversed.length, 2);
    assert(reversal.original.every((opacity, index) => opacity > 0 && opacity < 1
      && Math.abs(opacity + reversal.reversed[index] - 1) < .005), "reversing partway must continue from the current foreground and backdrop blend");
    await page.waitForFunction(() => !document.querySelector(".short-video-gallery-outgoing-frame, .short-video-gallery-outgoing-backdrop"));

    const partial = await page.evaluate(async () => {
      const gallery = document.querySelector(".short-video-gallery-player");
      const before = window.measureGalleryDrag();
      gallery.shortVideoGalleryDragStart();
      gallery.shortVideoGalleryDragMove(-120);
      await new Promise(requestAnimationFrame);
      const backdrop = document.querySelector(".short-video-gallery-drag-backdrop");
      const during = window.measureGalleryDrag();
      const accessible = gallery.querySelector(".is-drag-preview").getAttribute("aria-hidden");
      gallery.shortVideoGalleryDragCancel();
      const fading = backdrop.getAnimations().some(animation => animation.transitionProperty === "opacity");
      return { before, during, accessible, fading };
    });
    const almost = (actual, expected, tolerance = 1) => Math.abs(actual - expected) < tolerance;
    assert(almost(partial.before.current.center, partial.before.center) && almost(partial.before.current.visible, partial.before.current.width),
      "the current portrait starts fully visible and centered");
    assert(partial.during.span < partial.during.stageWidth / 2 && partial.during.preview.visible > 90,
      "120px of drag must expose the next portrait without a stage-width gap");
    assert(almost(partial.during.opacity, partial.during.travel / partial.during.span, .005),
      "the painted drag blends backgrounds by fitted image travel");
    assert.equal(partial.accessible, "true");
    assert.equal(partial.fading, true, "the preview backdrop must animate its rebound");
    await page.waitForFunction(() => !document.querySelector(".short-video-gallery-drag-backdrop"));
    assert.equal(await page.locator(".short-video-gallery-player").getAttribute("data-gallery-index"), "2");

    const flick = await page.evaluate(() => {
      const gallery = document.querySelector(".short-video-gallery-player");
      const track = gallery.querySelector(".short-video-gallery-track");
      const atRest = window.measureGalleryDrag();
      gallery.shortVideoGalleryDragStart();
      gallery.shortVideoGalleryDragEnd(-180, -1);
      const backdrop = document.querySelector(".short-video-gallery-drag-backdrop");
      const animations = [...track.getAnimations(), ...backdrop.getAnimations()];
      const samples = [0, .5, 1].map(fraction => {
        for (const animation of animations) {
          animation.pause();
          animation.currentTime = animation.effect.getTiming().duration * fraction;
        }
        const { opacity, travel, span, preview, center } = window.measureGalleryDrag();
        return { opacity, fraction: travel / span, preview, center };
      });
      return { atRest, properties: animations.map(animation => animation.transitionProperty), samples };
    });
    assert(almost(flick.atRest.clipWidth, flick.atRest.stageWidth), "canceling restores the full unclipped media viewport");
    assert.deepEqual(flick.properties, ["transform", "opacity"], "a same-task release must transition both newly inserted backdrop and track");
    assert(flick.samples.every(({ opacity, fraction }) => almost(opacity, fraction, .005)));
    assert(flick.samples[0].preview.visible < 1, "the newly inserted preview must be outside the opening frame of a fast flick");
    const portraitEndpoint = flick.samples.at(-1);
    assert(almost(portraitEndpoint.preview.center, portraitEndpoint.center)
      && almost(portraitEndpoint.preview.visible, portraitEndpoint.preview.width), "portrait drag must land on the full centered target");
    await page.waitForFunction(() => document.querySelector(".short-video-gallery-player").dataset.galleryIndex === "3"
      && !document.querySelector(".short-video-gallery-drag-backdrop"));
    assert.equal(await page.locator(".short-video-gallery-track > img").getAttribute("aria-hidden"), null, "the committed preview returns to the accessibility tree");

    await page.evaluate(async () => {
      await window.stepGallery(4);
      await window.stepGallery(3);
    });
    await page.waitForFunction(() => !document.querySelector(".short-video-gallery-outgoing-frame, .short-video-gallery-outgoing-backdrop"));
    const mixed = await page.evaluate(async () => {
      const gallery = document.querySelector(".short-video-gallery-player");
      const viewport = gallery.querySelector(".short-video-gallery-viewport");
      gallery.shortVideoGalleryDragStart();
      gallery.shortVideoGalleryDragMove(-150);
      await new Promise(requestAnimationFrame);
      const during = window.measureGalleryDrag();
      gallery.shortVideoGalleryDragEnd(-150);
      for (const animation of [...viewport.getAnimations({ subtree: true }),
        ...document.querySelector(".short-video-gallery-drag-backdrop").getAnimations()]) {
        animation.pause();
        animation.currentTime = animation.effect.getTiming().duration;
      }
      return { during, endpoint: window.measureGalleryDrag() };
    });
    assert(mixed.during.preview.width > 2 * mixed.during.current.width
      && mixed.during.clipWidth > mixed.during.current.width && mixed.during.clipWidth < mixed.during.preview.width,
      "dragging toward a landscape image must expand the clip progressively");
    assert(almost(mixed.endpoint.preview.center, mixed.endpoint.center)
      && almost(mixed.endpoint.preview.visible, mixed.endpoint.preview.width), "landscape drag must reveal the full centered target before commit");
    await page.waitForFunction(() => document.querySelector(".short-video-gallery-player").dataset.galleryIndex === "4"
      && !document.querySelector(".short-video-gallery-drag-backdrop"));
    const committedLandscape = await page.evaluate(() => window.measureGalleryDrag());
    assert(almost(committedLandscape.current.center, mixed.endpoint.preview.center)
      && almost(committedLandscape.current.visible, mixed.endpoint.preview.visible), "wide artwork must keep its position and size across drag commit");
  }
  await page.emulateMedia({ reducedMotion: "reduce" });
  assert.deepEqual(await page.evaluate(async () => {
    await window.stepGallery(1);
    const gallery = document.querySelector(".short-video-gallery-player");
    return { index: gallery.dataset.galleryIndex,
      hasMotion: Boolean(gallery.parentElement.querySelector(".is-page-next, .is-page-previous, .is-entering-next, .is-entering-previous, .short-video-gallery-outgoing-frame, .short-video-gallery-outgoing-backdrop")) };
  }), { index: "1", hasMotion: false }, "reduced motion must skip image and counter entrance animations");
  assert.equal(await page.locator(".short-video-gallery-progress button.active").evaluate(button =>
    getComputedStyle(button, "::after").animationName), "none", "a reduced-motion still uses a steady active segment");

  const chrome = page.locator(".short-video-browser");
  const edgeNext = page.locator(".short-video-gallery-edge-nav.is-next");
  const waitForEdgeOpacity = opacity => page.waitForFunction(expected =>
    Math.abs(Number(getComputedStyle(document.querySelector(".short-video-gallery-edge-nav.is-next")).opacity) - expected) < .001, opacity);
  await page.mouse.move(420, 200);
  await waitForEdgeOpacity(.68);
  await chrome.evaluate(browser => browser.classList.add("is-controls-idle"));
  await waitForEdgeOpacity(0);
  assert.equal(await edgeNext.evaluate(button => {
    const bounds = button.getBoundingClientRect();
    return button.contains(document.elementFromPoint(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2));
  }), false, "the hidden arrow must not intercept clicks over the picture");
  await page.keyboard.press("Tab");
  await edgeNext.focus();
  await chrome.evaluate(browser => browser.classList.remove("is-controls-idle"));
  await waitForEdgeOpacity(1);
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
  if (!legacy) {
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

  const expectTimelineThickness = thickness => page.waitForFunction(expected => {
    const active = document.querySelector(".short-video-gallery-progress button.active");
    return ["::before", "::after"].every(layer => getComputedStyle(active, layer).height === `${expected}px`);
  }, thickness);
  await page.mouse.move(420, 200);
  await expectTimelineThickness(2);
  await tabs.nth(0).hover();
  await expectTimelineThickness(3);
  await page.mouse.move(420, 200);
  await expectTimelineThickness(2);
  await page.keyboard.press("Shift+Tab");
  assert.equal(await tabs.nth(0).evaluate(button => button.matches(":focus-visible")), true);
  await expectTimelineThickness(3);
  await tabs.nth(0).evaluate(button => button.blur());

  const seam = await tabs.nth(1).evaluate(button => {
    const next = button.nextElementSibling;
    const left = button.getBoundingClientRect();
    const right = next.getBoundingClientRect();
    const paintedLeft = left.right - parseFloat(getComputedStyle(button, "::before").right);
    const paintedRight = right.left + parseFloat(getComputedStyle(next, "::before").left);
    return { x: (left.right + right.left) / 2, y: left.bottom - 2, paintedGap: paintedRight - paintedLeft };
  });
  assert.equal(seam.paintedGap, 4, "adjacent segments retain their visual separation");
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

  const desktopViewports = [
    { width: 3840, height: 2028 }, { width: 1280, height: 900 }, { width: 1024, height: 680 },
    { width: 1280, height: 580 }, { width: 1280, height: 579 }, { width: 900, height: 550 }
  ];
  for (const viewport of desktopViewports) {
    await page.setViewportSize(viewport);
    const timelineTab = tabs.nth(2);
    const tabBounds = await timelineTab.boundingBox();
    assert(tabBounds && tabBounds.height === 24);
    await timelineTab.click({ position: { x: tabBounds.width / 2, y: 22 } });
    await expectSelection(2);
    const layout = await page.evaluate(() => {
      const stage = document.querySelector(".short-video-stage");
      const gallery = stage.querySelector(".short-video-gallery-player");
      const rect = (selector) => document.querySelector(selector).getBoundingClientRect();
      const stageBounds = stage.getBoundingClientRect();
      const galleryBounds = gallery.getBoundingClientRect();
      const track = rect(".short-video-gallery-track");
      const toolbar = rect(".short-video-control-bar");
      const caption = rect(".short-video-caption");
      const progress = rect(".short-video-gallery-progress");
      const label = rect(".short-video-gallery-control-label");
      const play = rect(".short-video-gallery-play-toggle");
      const activeTab = gallery.querySelector(".short-video-gallery-progress button.active");
      const tabTop = activeTab.getBoundingClientRect().top;
      const progressAtToolbarEdge = ["::before", "::after"].every(layer => {
        const paint = getComputedStyle(activeTab, layer);
        const center = tabTop + parseFloat(paint.top) + parseFloat(paint.height) / 2
          + new DOMMatrixReadOnly(paint.transform).m42;
        return Math.abs(center - (toolbar.top - 2)) < .02;
      });
      const media = gallery.querySelector(".short-video-gallery-track > img");
      const style = getComputedStyle(media);
      const fitHeight = Math.min(track.height, track.width * media.naturalHeight / media.naturalWidth);
      const artworkTop = track.top + (track.height - fitHeight) / 2;
      const overlaySelectors = [
        ".short-video-caption-author", ".short-video-gallery-progress button", ".short-video-control-bar button"
      ];
      const blocked = [...document.querySelectorAll(overlaySelectors.join(", "))].flatMap(control => {
        const { x, y, width, height } = control.getBoundingClientRect();
        const hit = document.elementFromPoint(x + width / 2, y + height / 2);
        return width && height && control.contains(hit) ? [] : [control.getAttribute("aria-label") || control.textContent.trim()];
      });
      return {
        stageBounds: [stageBounds.top, stageBounds.bottom],
        galleryBounds: [galleryBounds.top, galleryBounds.bottom],
        trackBounds: [track.top, track.bottom],
        portraitBounds: [artworkTop, artworkTop + fitHeight],
        toolbarBounds: [toolbar.left, toolbar.top, toolbar.right, toolbar.bottom],
        progressBounds: [progress.left, progress.top, progress.right, progress.bottom],
        progressAtToolbarEdge,
        readoutFits: label.width > 0 && play.right <= label.left && label.right <= rect(".short-video-control-original").left
          && label.top >= toolbar.top && label.bottom <= toolbar.bottom,
        mediaStyles: [style.objectFit, style.paddingLeft, style.paddingRight],
        overlaysFit: [caption, progress].every(box => box.top >= galleryBounds.top && box.bottom <= galleryBounds.bottom),
        railFits: rect(".short-video-rail").top >= galleryBounds.top && rect(".short-video-rail").bottom <= galleryBounds.bottom,
        scroll: [stage.scrollTop, gallery.scrollTop], blocked
      };
    });
    const mediaBounds = [0, viewport.height - 40];
    assert.deepEqual(layout, {
      stageBounds: [0, viewport.height], galleryBounds: mediaBounds, trackBounds: mediaBounds, portraitBounds: mediaBounds,
      toolbarBounds: [0, mediaBounds[1], viewport.width, viewport.height],
      progressBounds: [0, mediaBounds[1] - 24, viewport.width, mediaBounds[1]], progressAtToolbarEdge: true,
      readoutFits: true, mediaStyles: ["contain", "0px", "0px"],
      overlaysFit: true, railFits: true, scroll: [0, 0], blocked: []
    }, `desktop gallery should fill the canvas with clickable overlays at ${viewport.width}×${viewport.height}`);
  }

  await page.setViewportSize({ width: 1280, height: 900 });
  const reelSeam = await page.evaluate(() => {
    const stack = document.querySelector(".short-video-reel-stack");
    const stage = stack.querySelector(".short-video-stage");
    const gallery = stage.querySelector(".short-video-gallery-player");
    const neighbor = document.createElement("div");
    neighbor.className = "short-video-reel-panel is-next is-ghost-panel";
    stack.append(neighbor);
    stack.classList.add("is-dragging");
    stack.style.setProperty("--short-video-drag-y", "-450px");
    const stageBottom = stage.getBoundingClientRect().bottom;
    const galleryBottom = gallery.getBoundingClientRect().bottom;
    const neighborTop = neighbor.getBoundingClientRect().top;
    const backdropCoversSeam = stage.contains(document.elementFromPoint(640, stageBottom - 1))
      && getComputedStyle(stage, "::before").backgroundImage !== "none";
    stack.style.removeProperty("--short-video-drag-y");
    stack.classList.remove("is-dragging");
    neighbor.remove();
    return { stageBottom, galleryBottom, neighborTop, backdropCoversSeam };
  });
  assert.deepEqual(reelSeam, { stageBottom: 450, galleryBottom: 410, neighborTop: 450, backdropCoversSeam: true },
    "the gallery backdrop reaches the neighboring reel without lifting artwork into the fixed toolbar");

  const galleryBrowser = page.locator(".short-video-browser");
  const galleryTrack = page.locator(".short-video-gallery-track");
  const clearScreenButton = page.locator(".short-video-gallery-clear");
  const clearScreenTrack = clearScreenButton.locator(".short-video-control-switch-track");
  const clearScreen = async height => {
    const ordinaryTrack = await galleryTrack.boundingBox();
    assert.equal(await clearScreenButton.evaluate(button => {
      const bar = button.parentElement;
      const controls = [".short-video-control-original", ".short-video-control-auto", ".short-video-gallery-clear",
        ".short-video-gallery-sound-toggle", ".gallery-fullscreen-fixture"]
        .map(selector => bar.querySelector(selector)).filter(control => !control.hidden);
      const boxes = controls.map(control => control.getBoundingClientRect());
      return boxes.every(({ left, top, width }, index) => width > 0 && top === boxes[0].top
        && (index === 0 || boxes[index - 1].right <= left));
    }), true, "the right-side actions remain ordered on one row with or without sound");
    await clearScreenButton.click();
    const clearTrack = await galleryTrack.boundingBox();
    assert(clearTrack && clearTrack.y === 0 && clearTrack.height === height,
      "clicking clear screen restores the height reserved for the toolbar");
    assert.equal(await clearScreenButton.isVisible(), false, "the clear-screen action hides with the toolbar");
    return ordinaryTrack;
  };
  const revealGalleryControls = async ordinaryTrack => {
    await galleryBrowser.evaluate(browser => browser.classList.remove("is-clear-screen"));
    assert.deepEqual(await galleryTrack.boundingBox(), ordinaryTrack, "revealing the controls restores the ordinary gallery layout");
  };
  const blockedControls = () => page.evaluate(() => {
    const controls = document.querySelectorAll([
      ".short-video-browser-top button", ".short-video-rail button", ".short-video-nav-pair button",
      ".short-video-control-bar button", ".short-video-gallery-pager button", ".short-video-gallery-progress button",
      ".short-video-gallery-edge-nav", ".short-video-caption-author", ".short-video-caption-tag"
    ].join(", "));
    const browser = document.querySelector(".short-video-browser");
    const toolbarTop = browser.querySelector(".short-video-control-bar").getBoundingClientRect().top;
    const narrowAuthor = innerWidth <= 1024 && browser.classList.contains("is-author-panel-open");
    return [...controls].flatMap(button => {
      const workNavigation = button.closest(".short-video-nav-pair");
      if (workNavigation && getComputedStyle(workNavigation).display === "none") return [];
      if (button.closest(".short-video-gallery-pager") && innerWidth >= 681 && !narrowAuthor) return [];
      if (button.matches(".short-video-gallery-clear") && innerWidth < 681 && getComputedStyle(button).display === "none") return [];
      if (button.matches(".short-video-gallery-edge-nav")) {
        const style = getComputedStyle(button);
        if (style.display === "none" || style.pointerEvents === "none") return [];
      }
      const { left, right, top, bottom, width, height } = button.getBoundingClientRect();
      const hitArea = button.querySelector(".short-video-author-avatar")?.getBoundingClientRect() ?? { left, top, width, height };
      const centerX = hitArea.left + hitArea.width / 2;
      const centerY = hitArea.top + hitArea.height / 2;
      const captionLine = button.closest(".short-video-caption-copy > p")?.getBoundingClientRect();
      if (captionLine && (centerY < captionLine.top || centerY >= captionLine.bottom)) return [];
      const target = document.elementFromPoint(centerX, centerY);
      const usableBottom = button.closest(".short-video-rail") ? toolbarTop : innerHeight;
      if (width && height && left >= 0 && right <= innerWidth && top >= 0 && bottom <= usableBottom && button.contains(target)) return [];
      return [{ label: button.getAttribute("aria-label") ?? button.textContent.trim(),
        target: target?.closest("button")?.getAttribute("aria-label") ?? target?.className }];
    });
  });
  await page.setViewportSize({ width: 1024, height: 680 });
  await page.evaluate(() => window.stepGallery(4));
  assert.equal(await clearScreenTrack.isVisible(), true, "the desktop clear-screen action includes its switch decoration");
  const landscape = await page.evaluate(() => window.measureGalleryDrag());
  assert.equal(landscape.current.visible, landscape.current.width, "a landscape item retains both edges in the enlarged gallery");
  const ordinaryTrack = await clearScreen(680);
  assert.deepEqual(await galleryTrack.boundingBox(), { x: 0, y: 0, width: 1024, height: 680 },
    "a desktop gallery in clear-screen mode must use the space previously reserved for its controls");
  assert.equal(await galleryTrack.locator("img").evaluate((image) => getComputedStyle(image).paddingLeft), "0px");
  await page.locator(".short-video-stage").evaluate((stage) => { stage.tabIndex = -1; stage.focus(); });
  await page.keyboard.press("Tab");
  assert.equal(await page.evaluate(() => document.activeElement.matches("button")), false,
    "clear-screen mode must keep invisible gallery controls out of the keyboard tab order");
  await revealGalleryControls(ordinaryTrack);
  assert.equal(await galleryBrowser.getByRole("button", { name: "Back" }).count(), 1,
    "the controls return to the accessibility tree with the ordinary layout");

  await page.setViewportSize({ width: 768, height: 680 });
  await page.locator(".short-video-browser").evaluate((browser) => browser.classList.add("is-author-panel-open"));
  await page.evaluate(() => window.stepGallery(2));
  const visibleImageWidth = await page.locator(".short-video-gallery-track > img").evaluate((image) => {
    const style = getComputedStyle(image);
    return image.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
  });
  assert(visibleImageWidth >= 225, "the author panel must leave a usable image canvas");
  await page.setViewportSize({ width: 681, height: 680 });
  assert.equal(await clearScreenButton.isVisible(), true);
  assert.equal(await clearScreenTrack.isVisible(), false, "the compact drawer keeps the action but hides its decoration");
  const controlsFit = await page.evaluate(() => {
    const box = (selector) => document.querySelector(selector).getBoundingClientRect();
    const pager = box(".short-video-gallery-pager");
    const search = box(".short-video-browser-search");
    const track = box(".short-video-gallery-track");
    const toolbar = box(".short-video-control-bar");
    const caption = box(".short-video-caption");
    const rail = box(".short-video-rail");
    return {
      searchFits: search.right <= box(".short-video-reel-stack").right,
      barFits: box(".gallery-fullscreen-fixture").right <= toolbar.right,
      pagerFits: pager.top >= search.bottom && pager.left >= track.left && pager.right <= track.right,
      captionFits: caption.right <= rail.left,
      trackBounds: [track.top, track.bottom],
      toolbarTop: toolbar.top
    };
  });
  assert.deepEqual(controlsFit, {
    searchFits: true, barFits: true, pagerFits: true, captionFits: true, trackBounds: [0, 640], toolbarTop: 640
  }, "search, top pager, caption and toolbar fit next to the author panel at the desktop breakpoint");
  for (const [width, height] of [[900, 510], [760, 480], [681, 480]]) {
    await page.setViewportSize({ width, height });
    await page.mouse.move(width / 4, height / 3);
    const compactAuthorLayout = await page.evaluate(() => {
      const box = selector => document.querySelector(selector).getBoundingClientRect();
      const track = box(".short-video-gallery-track");
      const toolbarTop = box(".short-video-control-bar").top;
      const caption = box(".short-video-caption");
      const rail = box(".short-video-rail");
      const display = selector => getComputedStyle(document.querySelector(selector)).display;
      return { trackBounds: [track.top, track.bottom], toolbarTop, captionFits: caption.right <= rail.left,
        pagerVisible: box(".short-video-gallery-pager").height > 0,
        duplicateWorkNav: display(".short-video-nav-pair"), duplicateEdgeNav: display(".short-video-gallery-edge-nav.is-next") };
    });
    assert.deepEqual(compactAuthorLayout, {
      trackBounds: [0, height - 40], toolbarTop: height - 40, captionFits: true,
      pagerVisible: true,
      duplicateWorkNav: "none", duplicateEdgeNav: "none"
    }, `a compact author pane must leave room for the artwork, rail and pager at ${width}×${height}`);
    assert.deepEqual(await blockedControls(), [], `compact author controls must stay reachable at ${width}×${height}`);
  }
  await revealGalleryControls(await clearScreen(480));
  await page.locator(".short-video-browser").evaluate((browser) => browser.classList.remove("is-author-panel-open"));
  await revealGalleryControls(await clearScreen(480));
  const galleryBar = page.locator(".short-video-control-bar.is-gallery");
  const setSoundControlVisible = visible => galleryBar.evaluate((bar, hasSound) => {
    bar.classList.toggle("has-sound-control", hasSound);
    bar.querySelector(".short-video-gallery-sound-toggle").hidden = !hasSound;
  }, visible);
  await setSoundControlVisible(false);
  await revealGalleryControls(await clearScreen(480));
  await setSoundControlVisible(true);
  const compactViewports = [
    [1280, 580], [1280, 579], [1000, 580], [1000, 579], [1280, 550], [900, 550], [600, 550],
    [1280, 500], [1024, 520], [900, 520], [900, 510], [760, 480], [680, 480], [1280, 360]
  ];
  for (const [width, height] of compactViewports) {
    await page.setViewportSize({ width, height });
    await page.mouse.move(width / 2, height / 3);
    assert.equal(await clearScreenButton.isVisible(), width >= 681, `clear-screen action visibility at ${width}×${height}`);
    assert.equal(await player.getByRole("group", { name: "图集翻页" }).count(), width < 681 ? 1 : 0,
      `the floating pager is reserved for narrower viewports at ${width}×${height}`);
    assert.equal(await page.locator(".short-video-gallery-edge-nav.is-next").evaluate(button => {
      const { display, pointerEvents } = getComputedStyle(button);
      return display !== "none" && pointerEvents === "auto";
    }), true, `the compact viewer must reveal the next-photo arrow at ${width}×${height}`);
    assert.deepEqual(await blockedControls(), [], `gallery controls must stay reachable at ${width}×${height}`);
  }
  const jump = player.getByRole("combobox", { name: "跳到指定图集项" });
  await page.setViewportSize({ width: 561, height: 780 });
  assert.equal(await jump.count(), 0, "the narrow-screen selector stays out of desktop progress navigation");
  for (const viewport of [{ width: 390, height: 780 }, { width: 320, height: 620 }]) {
    await page.setViewportSize(viewport);
    assert.equal(await clearScreenButton.isVisible(), false, "the mobile toolbar hides the desktop clear-screen action");
    assert.equal(await page.locator(".short-video-gallery-progress").isVisible(), false, "mobile uses the pager instead of many short segments");
    assert.equal(await galleryBar.evaluate(bar => {
      const stack = bar.parentElement.querySelector(".short-video-reel-stack");
      stack.classList.add("is-dragging");
      const line = getComputedStyle(bar, "::after").content;
      stack.classList.remove("is-dragging");
      return line;
    }), "none", "mobile vertical movement keeps the pager-only layout");
    const arrow = player.getByRole("button", { name: "下一项内容" });
    const target = await arrow.boundingBox();
    assert(target && target.width >= 44 && target.height >= 44, "mobile paging must offer a usable tap target");
    const jumpTarget = await jump.boundingBox();
    assert(jumpTarget && jumpTarget.width >= 44 && jumpTarget.height >= 44 && jumpTarget.x + jumpTarget.width <= target.x,
      "the page selector must fit between the mobile arrows");
    const selectedIndex = viewport.width === 390 ? 32 : 37;
    await jump.selectOption(String(selectedIndex));
    await expectSelection(selectedIndex, { includeHidden: true });
    assert.equal(await jump.inputValue(), String(selectedIndex));
    assert.equal(await player.getAttribute("data-gallery-playback-paused"), "1", "jumping preserves the user's pause");
    const nextIndex = (Number(await player.getAttribute("data-gallery-index")) + 1) % 40;
    await arrow.click();
    await page.locator(`.short-video-gallery-player[data-gallery-index="${nextIndex}"]`).waitFor();
    assert.equal(await jump.inputValue(), String(nextIndex), "arrow navigation also updates the native selector");
    const bar = await galleryBar.boundingBox();
    const buttons = await galleryBar.locator("button:visible").all();
    for (const button of buttons) {
      const bounds = await button.boundingBox();
      assert(bounds && bounds.height >= 44 && bounds.x >= bar.x && bounds.x + bounds.width <= bar.x + bar.width,
        `gallery controls must fit the toolbar at ${viewport.width}px`);
    }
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
  await page.evaluate(() => document.activeElement.blur());
  await page.mouse.move(640, 300);
  const readGalleryTimeline = () => galleryTimeline.evaluate(timeline => {
    const active = timeline.querySelector("button.active");
    const track = getComputedStyle(active, "::before");
    const fill = getComputedStyle(active, "::after");
    const past = getComputedStyle(active.previousElementSibling, "::after");
    const future = getComputedStyle(active.nextElementSibling, "::after");
    const { x, width } = timeline.getBoundingClientRect();
    const height = parseFloat(track.height);
    return {
      x, width, height,
      center: active.getBoundingClientRect().top + parseFloat(track.top) + height / 2 + new DOMMatrixReadOnly(track.transform).m42,
      trackColor: track.backgroundColor, fillColor: fill.backgroundColor, fillOpacity: Number(fill.opacity),
      pastIsFilled: past.backgroundColor === fill.backgroundColor && past.opacity === fill.opacity && new DOMMatrixReadOnly(past.transform).a === 1,
      futureIsEmpty: future.opacity === "0",
      shadowless: track.boxShadow === "none" && fill.boxShadow === "none" && getComputedStyle(timeline).filter === "none"
    };
  });
  const galleryRestingTimeline = await readGalleryTimeline();
  const galleryRow = await galleryBar.boundingBox();
  const motionTimeline = await galleryBar.evaluate(bar => {
    const viewer = bar.parentElement;
    const stack = viewer.querySelector(".short-video-reel-stack");
    const timeline = stack.querySelector(".short-video-gallery-progress");
    const readLine = () => {
      const line = getComputedStyle(bar, "::after");
      if (line.content === "none" || line.display === "none" || line.visibility === "hidden") return null;
      const { top, left } = bar.getBoundingClientRect();
      const { borderLeftWidth, borderTopWidth } = getComputedStyle(bar);
      const height = parseFloat(line.height);
      const transformY = line.transform === "none" ? 0 : new DOMMatrixReadOnly(line.transform).m42;
      return {
        x: left + parseFloat(borderLeftWidth) + parseFloat(line.left), width: parseFloat(line.width), height,
        center: top + parseFloat(borderTopWidth) + parseFloat(line.top) + height / 2 + transformY,
        trackColor: line.backgroundColor, pointerEvents: line.pointerEvents
      };
    };
    const atRest = readLine();
    const phases = [["is-dragging", -160], ["is-dragging", 160], ["is-snap-next", 0], ["is-snap-prev", 0],
      ["is-rebounding", -60], ["is-boundary-rebounding", 60], ["is-boundary-pulse-start", 0], ["is-boundary-pulse-end", 0]];
    const during = phases.map(([name, offset]) => {
      stack.style.setProperty("--short-video-drag-y", `${offset}px`);
      stack.classList.add(name);
      const line = readLine(), segments = getComputedStyle(timeline).visibility;
      stack.style.removeProperty("--short-video-drag-y");
      stack.classList.remove(name);
      return { name, offset, line, segments, settledLine: readLine(), settledSegments: getComputedStyle(timeline).visibility };
    });
    stack.classList.add("is-dragging");
    viewer.classList.add("is-clear-screen");
    const clearScreen = readLine();
    viewer.classList.remove("is-clear-screen");
    stack.classList.remove("is-dragging");
    return { atRest, during, clearScreen };
  });
  const { x, width, height, center, trackColor } = galleryRestingTimeline;
  assert.equal(motionTimeline.atRest, null, "the segmented timeline is the only line at rest");
  for (const { name, offset, line, segments, settledLine, settledSegments } of motionTimeline.during) {
    assert.deepEqual(line, { x, width, height, center, trackColor, pointerEvents: "none" },
      `an inert track must remain at the gallery baseline through ${name} (${offset}px)`);
    assert.equal(segments, "hidden", `moving ${name} must hide the hit-testable segments`);
    assert.equal(settledLine, null, `the inert line clears after ${name}`);
    assert.equal(settledSegments, "visible", `the segments return after ${name}`);
  }
  assert.equal(motionTimeline.clearScreen, null, "vertical movement cannot expose the line in clear-screen mode");
  assert.deepEqual(await readGalleryTimeline(), galleryRestingTimeline, "the segmented line returns to the same painting baseline");
  await galleryBar.hover();
  const galleryHoveredTimeline = await readGalleryTimeline();
  await page.mouse.move(640, 300);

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
  const galleryIdleTimeline = await readGalleryTimeline();
  assert.equal(await controlHit(galleryBar.locator(".short-video-gallery-play-toggle")), false,
    "desktop gallery secondary controls hide on idle just like the video toolbar");
  const idleGalleryTab = page.locator(".short-video-gallery-progress button.active");
  assert.equal(await controlHit(idleGalleryTab), true, "the idle gallery timeline remains independently hittable");
  await idleGalleryTab.evaluate(tab => tab.addEventListener("click", () => { tab.dataset.idleClick = "1"; }));
  await page.mouse.click(...await actionCenter(idleGalleryTab));
  assert.equal(await idleGalleryTab.getAttribute("data-idle-click"), "1", "the first click reaches an idle gallery segment");

  await page.evaluate(() => window.showSingleLiveFixture());
  assert.equal(await player.locator(".short-video-gallery-progress").count(), 0, "single Live Photos have no segmented progress markup");
  await galleryStack.evaluate(stack => stack.classList.add("is-dragging"));
  assert.equal(await galleryBar.evaluate(bar => getComputedStyle(bar, "::after").content), "none",
    "a moving single Live Photo must not acquire a timeline");

  await page.goto("http://127.0.0.1/video-fixture");
  await page.evaluate(async () => {
    const { setIconButton } = await import("/modules/short-videos/icons.js");
    for (const button of document.querySelectorAll("[data-fixture-icon]")) {
      setIconButton(button, button.dataset.fixtureIcon, button.getAttribute("aria-label"));
    }
  });
  const videoBar = page.locator(".short-video-control-bar");
  assert.deepEqual(galleryRow, { x: 0, y: 860, width: 1440, height: 40 });
  assert.deepEqual(await videoBar.boundingBox(), galleryRow, "video and gallery toolbars use the same full-width row");

  const compareTimeline = async (gallery, height, opacity, mode) => {
    await page.waitForFunction(expected => Number(getComputedStyle(document.querySelector(".short-video-control-progress")).opacity) === expected, opacity);
    const video = await videoBar.evaluate(bar => {
      const track = bar.querySelector(".short-video-buffered-track");
      const fill = getComputedStyle(bar.querySelector(".short-video-control-progress"));
      const color = document.createElement("span").style;
      color.color = fill.getPropertyValue("--short-video-timeline-played");
      const { x, y, width, height } = track.getBoundingClientRect();
      return { x, width, height, center: y + height / 2, trackColor: getComputedStyle(track).backgroundColor,
        fillColor: color.color, fillOpacity: Number(fill.opacity) };
    });
    const { pastIsFilled, futureIsEmpty, shadowless, ...galleryPaint } = gallery;
    assert(pastIsFilled && futureIsEmpty && shadowless, `gallery segment paint at ${mode}`);
    assert.deepEqual(galleryPaint, video, `progress lines share position, thickness, color and opacity at ${mode}`);
    assert.equal(video.height, height, `timeline thickness at ${mode}`);
  };
  await compareTimeline(galleryRestingTimeline, 2, .85, "rest");
  await videoBar.hover();
  await compareTimeline(galleryHoveredTimeline, 3, 1, "toolbar hover");
  await page.mouse.move(640, 300);
  await videoBar.evaluate(bar => bar.parentElement.classList.add("is-controls-idle"));
  await compareTimeline(galleryIdleTimeline, 2, .72, "idle");
  await videoBar.evaluate(bar => bar.parentElement.classList.remove("is-controls-idle"));

  const seek = videoBar.getByRole("slider", { name: "播放进度" });
  const videoNavigation = page.locator(".short-video-nav-pair button");
  assert.equal(await page.locator(".short-video-rail button").count(), 10);
  for (const [width, height] of [[1440, 900], [1280, 821], [1280, 820], [1280, 710], [1280, 709], [1280, 620]]) {
    await page.setViewportSize({ width, height });
    assert.deepEqual(await blockedControls(), [], `ordinary video controls must remain reachable at ${width}×${height}`);
    for (const button of await videoNavigation.all()) await button.click({ trial: true });
    const bounds = await seek.boundingBox();
    assert(bounds, "the video timeline remains visible");
    await seek.click({ position: { x: bounds.width * .3, y: bounds.height / 2 } });
    const previous = Number(await seek.inputValue());
    await seek.click({ position: { x: bounds.width - 40, y: bounds.height / 2 } });
    assert(Number(await seek.inputValue()) > previous, `the native video slider remains scrubbable at ${width}×${height}`);
  }

  for (const [width, height] of [[1440, 900], [390, 844]]) {
    await page.setViewportSize({ width, height });
    const visibleSeek = await seek.boundingBox();
    assert(visibleSeek, "the video timeline has a visible hit area");
    await videoBar.evaluate(bar => bar.parentElement.classList.add("is-controls-idle"));
    assert.deepEqual(await seek.boundingBox(), visibleSeek, `the idle timeline retains its hit area at ${width}×${height}`);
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
  assert.equal(await videoBar.locator(".short-video-control-auto-label").textContent(), "准备中");
  const obstructedControls = await videoBar.evaluate(bar => {
    const toolbar = bar.getBoundingClientRect();
    const visible = [...bar.querySelectorAll("button, .short-video-control-time")].filter(control => control.getClientRects().length);
    let previousRight = toolbar.left;
    return visible.flatMap(control => {
      const { left, right, top, bottom } = control.getBoundingClientRect();
      const hit = document.elementFromPoint((left + right) / 2, (top + bottom) / 2);
      const fits = left >= previousRight && right <= toolbar.right && top >= toolbar.top && bottom <= toolbar.bottom;
      previousRight = right;
      return fits && control.contains(hit) ? [] : [control.getAttribute("aria-label") || control.textContent.trim()];
    });
  });
  assert.deepEqual(obstructedControls, [], "the pending label must leave all compact controls and the time readout reachable");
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
  await page.waitForFunction(() => document.querySelector(".short-video-reel-stack").getBoundingClientRect().width === innerWidth);
  await videoBrowser.evaluate(browser => browser.classList.remove("is-clear-screen"));
  assert.equal(await drawerAction.isVisible(), true, "leaving clear screen restores the same drawer");
  await page.waitForFunction(() => document.querySelector(".short-video-reel-stack").getBoundingClientRect().width < innerWidth);

  await videoBrowser.evaluate(browser => {
    browser.querySelector(".short-video-author-panel").remove();
    browser.classList.remove("is-author-panel-open");
    document.activeElement.blur();
  });
  await page.waitForFunction(() => document.querySelector(".short-video-reel-stack").getBoundingClientRect().width === innerWidth);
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
    await installControlVisibility(touchPage, { touchCanvas: true });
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
  console.log("Gallery step layout passed desktop and mobile geometry, page jumps, keyboard navigation, animation and shared video toolbar layout");
} finally { await browser.close(); }
