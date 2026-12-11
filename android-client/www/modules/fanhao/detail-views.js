import { createAndroidVideoSection } from "../../js/android-player.js?v=assets-c54e60da5230";
import { cacheAgeText } from "../../js/cache.js?v=assets-c54e60da5230";
import { createDetailSectionTitle } from "../../js/detail-ui.js";
import { extractWorkCode, formatBytes, formatNumber } from "../../js/format.js";
import { createInfoPreviewSection } from "../../js/info-preview.js";
import { absoluteUrl, createFallbackCover, imageUrlForWork, loadPreviewImage, portraitUrlForPerson } from "../../js/image.js?v=assets-c54e60da5230";
import { getWorkSource } from "../../js/work-source.js?v=assets-c54e60da5230";
import { personDetailPath } from "./features/people/detail-request.js?v=assets-c54e60da5230";
import { createPersonDetailHero } from "./features/people/detail-hero.js?v=assets-c54e60da5230";
import { createPersonDetailWorkToolbar } from "./features/people/detail-work-toolbar.js?v=assets-c54e60da5230";
import { mergePersonIdentity } from "./features/people/person-portrait.js?v=assets-c54e60da5230";
import { createWorkActions } from "./features/works/actions.js?v=assets-c54e60da5230";
import { createWorkDetailToolbar } from "./features/works/detail-toolbar.js?v=assets-c54e60da5230";
import { createAndroidWorkMoveController } from "./features/works/work-move.js?v=assets-c54e60da5230";
import { createWorkPreviewMedia } from "./features/works/preview-media.js?v=assets-c54e60da5230";

const PLAY_OPEN_COOLDOWN_MS = 1400;
const MAX_WORK_ACTOR_CARDS = 10;
export function createDetailViews(context) {
  const {
    els,
    getActiveUrl,
    getLibrary,
    openInLibrary,
    showView,
    setActiveBottom,
    renderWorks,
    renderMessage,
    getWorksLimit = () => 80,
    getWorkListRequestState = () => ({ filter: "all", sort: "updated" }),
    getWorkFilterMode = () => "all",
    getWorkFilterOptions = () => [],
    setWorkFilterMode = () => false,
    getWorkSortMode = () => "updated",
    getWorkSortOptions = () => [],
    setWorkSortMode = () => false,
    increaseWorksLimit = () => {},
    renderCurrentView = () => {},
    renderCurrentViewPreservingScroll = () => {},
    mediaViewer,
    favoriteFolders,
    onUserStateChange,
    pageDataService,
    workDetailDataService
  } = context;
  const videoSection = createAndroidVideoSection({ getActiveUrl, openInLibrary });
  const infoSection = createInfoPreviewSection({ getActiveUrl });
  const workMove = createAndroidWorkMoveController({
    getActiveUrl,
    renderMessage,
    renderWorkDetail
  });
  const workActions = createWorkActions({
    detailErrorMessage,
    extractWorkCode,
    favoriteFolders,
    formatNumber,
    getActiveUrl,
    invalidateWorkDetail: (baseUrl, workId) => pageDataService.invalidate(baseUrl, workDetailDataService.path(workId), { exact: true }),
    onUserStateChange,
    renderMessage,
    renderWorkDetail: () => renderCurrentView(),
    workMove
  });
  const previewMedia = createWorkPreviewMedia({
    detailErrorMessage,
    getActiveUrl,
    mediaViewer,
    renderMessage,
    refreshDetail: renderCurrentViewPreservingScroll
  });
  let personYearSelection = { personId: "", value: "all" };
  const renderPersonHero = (person, options = {}) => createPersonDetailHero(person, {
    ...options,
    activeUrl: getActiveUrl(),
    mediaViewer
  });
  const setDetailChromeTitle = (value) => {
    const title = els.moduleChrome?.querySelector("[data-fanhao-detail-title]");
    if (title) title.textContent = String(value || "").trim() || "详情";
  };
  async function renderPersonDetail(personId, requestedScope = "main", isActive = () => true, query = "") {
    videoSection.deactivate();
    const scope = String(requestedScope || "main").toLowerCase() === "western" ? "western" : "main";
    const activeUrl = getActiveUrl();
    setActiveBottom("people");
    els.viewKicker.textContent = "演员";
    els.viewTitle.textContent = "正在加载";
    els.viewMeta.textContent = "";
    const identity = document.createElement("div");
    identity.hidden = true;
    const results = document.createElement("div");
    results.className = "person-detail-work-results";
    const loading = document.createElement("div");
    loading.className = "loading-row";
    loading.textContent = "正在加载作品";
    results.append(loading);
    const search = createPersonWorkSearch(query, (value) => {
      const nextQuery = value.trim();
      if (!isActive() || !search.isConnected || nextQuery === query) return;
      showView("personDetail", { personId, scope, query: nextQuery }, { skipHistory: true, replaceHistory: true });
    });
    els.viewContent.replaceChildren(identity, createDetailSectionTitle("作品", ""), search, results);
    const selectedYear = getPersonWorkYear(personId);
    const path = personDetailPath(personId, { ...getWorkListRequestState(), scope, year: selectedYear, limit: getWorksLimit(), query });
    let renderedCache = false;
    let toolbar = null;
    const indexedPerson = findPersonInLibrary(personId);
    const renderPersonPreview = (person, options) => {
      setDetailChromeTitle(person.actorProfile?.displayName || person.name || "演员详情");
      els.viewTitle.textContent = "演员详情";
      identity.replaceChildren(renderPersonHero(person, options));
      identity.hidden = false;
    };
    if (indexedPerson) renderPersonPreview(indexedPerson);
    const renderPersonData = (data) => {
      const person = mergePersonIdentity(indexedPerson, data.person);
      const works = data.works || [];
      const total = Number(data.total ?? works.length);
      renderPersonPreview(person, { filmographyCount: data.filmographyCount });
      results.replaceChildren();
      if (query && total > 0) {
        const count = document.createElement("p");
        count.className = "person-detail-work-count";
        count.setAttribute("role", "status");
        count.textContent = `找到 ${formatNumber(total)} 部作品`;
        results.append(count);
      }
      renderWorks(works, query ? "没有符合当前搜索和筛选的作品。" : "这个演员下面还没有作品。", {
        container: results,
        facets: data.facets,
        total,
        activeFilterTotal: total,
        coverGrid: true,
        hidePerson: true,
        hideControls: true,
        hasServerMore: works.length < total,
        onLoadMore: () => {
          increaseWorksLimit(48);
          return renderCurrentViewPreservingScroll();
        }
      });
      toolbar?.remove();
      toolbar = createPersonDetailWorkToolbar({
        filterMode: getWorkFilterMode(),
        filterOptions: getWorkFilterOptions(works, data.facets),
        yearMode: data.year || selectedYear,
        yearOptions: data.years,
        sortMode: getWorkSortMode(),
        sortOptions: getWorkSortOptions(),
        onFilterChange: (value) => setWorkFilterMode(value, { replace: true }),
        onYearChange: (value) => setPersonWorkYear(personId, value),
        onSortChange: setWorkSortMode
      });
      els.viewContent.append(toolbar);
    };
    try {
      const result = await pageDataService.load(activeUrl, path, {
        signal: isActive.signal,
        isActive,
        onCached(data) {
          if (!data?.person || (query && data.query !== query)) return;
          renderedCache = true;
          renderPersonData(data);
        }
      });
      if (!result || !isActive()) return;
      if (query && result.data?.query !== query) throw new Error("请更新电脑端后再按番号或标题查找该演员的作品。");
      if (!result.unchanged || !renderedCache) renderPersonData(result.data);
    } catch (error) {
      if (!isActive()) return;
      if (!indexedPerson && !renderedCache) els.viewTitle.textContent = "演员";
      const message = document.createElement("div");
      message.className = `message-box ${renderedCache ? "quiet" : "error"} person-detail-work-error`;
      message.setAttribute("role", renderedCache ? "status" : "alert");
      const label = document.createElement("span");
      label.textContent = renderedCache ? "作品列表暂时无法刷新，当前显示本地缓存。"
        : detailErrorMessage(error, "作品列表暂时无法读取，请检查服务连接");
      const retry = document.createElement("button");
      retry.type = "button";
      retry.textContent = "重试";
      retry.addEventListener("click", () => { if (isActive() && retry.isConnected) renderCurrentView(); });
      message.append(label, retry);
      if (renderedCache) results.prepend(message);
      else results.replaceChildren(message);
    }
  }

  function getPersonWorkYear(personId) {
    const normalizedId = String(personId || "");
    if (personYearSelection.personId !== normalizedId) personYearSelection = { personId: normalizedId, value: "all" };
    return personYearSelection.value;
  }

  function setPersonWorkYear(personId, value) {
    const normalizedId = String(personId || "");
    const requested = String(value || "").trim().toLowerCase();
    const next = requested === "unknown" || /^(?:19|20)\d{2}$/.test(requested) ? requested : "all";
    if (getPersonWorkYear(normalizedId) === next) return false;
    personYearSelection = { personId: normalizedId, value: next };
    renderCurrentView();
    return true;
  }
  function findPersonInLibrary(personId) {
    const people = getLibrary()?.people || [];
    return people.find((person) => person.id === personId) || null;
  }

  async function renderWorkDetail(workId, isActive = () => true) {
    videoSection.deactivate();
    workMove.detach();
    setActiveBottom("works");
    els.viewKicker.textContent = "作品详情";
    els.viewTitle.textContent = "正在加载";
    els.viewMeta.textContent = "";
    els.viewContent.innerHTML = `<div class="loading-row">正在加载作品详情</div>`;
    let renderedCache = false;
    let filePicker = null;
    const applyWorkHeader = (data, cacheEntry = null) => {
      const work = data.work;
      const code = extractWorkCode(work);
      const suffix = cacheEntry ? ` · 缓存 ${cacheAgeText(cacheEntry.updatedAt)}` : "";
      const heading = code || work.title || work.directoryName || "作品";
      setDetailChromeTitle(heading);
      els.viewTitle.textContent = heading;
      const personName = workPersonName(work);
      els.viewMeta.textContent = personName ? `${personName}${suffix}` : suffix.trim();
    };
    const renderWorkData = (data, cacheEntry = null) => {
      const work = data.work;
      const person = data.person || null;
      const playbackSection = videoSection.createVideoList(work, {
        showFiles: false, showTitle: false, isActive, preservePlayback: true
      });
      applyWorkHeader(data, cacheEntry);
      els.viewContent.innerHTML = "";
      const playDefaultVideo = () => videoSection.playDefaultVideo(playbackSection, work);
      const hero = createWorkDetailHero(work, playDefaultVideo);
      const factPanel = createWorkFactPanel(work);
      const previewPanel = previewMedia.render(work, { isActive });
      const fallbackInfoPanel = !factPanel ? infoSection.createInlineInfoPanel(work) : null;
      const personPanel = createWorkPeoplePanel(person, work);

      els.viewContent.append(hero);
      if (factPanel) els.viewContent.append(factPanel);
      if (personPanel) els.viewContent.append(personPanel);
      if (previewPanel) els.viewContent.append(previewPanel);
      els.viewContent.append(playbackSection);
      if (!factPanel) {
        if (fallbackInfoPanel) els.viewContent.append(fallbackInfoPanel);
      }
      const toolbar = createWorkDetailToolbar({
        work,
        onPlay: playDefaultVideo,
        onBrowseFiles: (trigger) => {
          filePicker = videoSection.openFilePicker(playbackSection, work, trigger);
        },
        factsTarget: factPanel || fallbackInfoPanel
      });
      els.viewContent.append(toolbar);
      if (filePicker) filePicker.update(playbackSection, work,
        toolbar.querySelector(".work-video-picker-action") || toolbar.querySelector("button"));
      void workMove.attach(work, { isActive });
    };
    try {
      const loadOptions = {
        signal: isActive.signal,
        isActive,
        onCached(data, cacheEntry) {
          renderedCache = true;
          renderWorkData(data, cacheEntry);
        }
      };
      let result = await workDetailDataService.load(workId, loadOptions);
      // A marker receipt can retire a read from before a directory rename.
      // If this mount has no cache to keep visible, read the current detail.
      if (!result && !renderedCache && isActive()) result = await workDetailDataService.load(workId, loadOptions);
      if (!result || !isActive()) return;
      if (result.unchanged) {
        applyWorkHeader(result.data);
        return;
      }
      renderWorkData(result.data);
    } catch (error) {
      if (!isActive()) return;
      if (renderedCache) {
        renderMessage("电脑端暂时连不上，当前显示的是本地缓存。", "quiet", false);
      } else {
        els.viewTitle.textContent = "作品详情";
        renderMessage(detailErrorMessage(error, "作品详情读取失败，请检查服务连接"), "error");
      }
    }
  }
  function createWorkDetailHero(work, onDirectPlay) {
    const activeUrl = getActiveUrl();
    const hero = document.createElement("div");
    hero.className = "detail-hero work-detail-hero";
    const cover = document.createElement("button");
    cover.type = "button";
    cover.className = "work-detail-cover work-detail-play-cover";
    cover.disabled = !(work.videos || []).length;
    const coverVisual = document.createElement("div");
    coverVisual.className = "work-detail-cover-visual";
    coverVisual.textContent = "NO COVER";
    const imagePath = imageUrlForWork(work);
    const imageUrl = absoluteUrl(activeUrl, imagePath);
    if (imagePath) loadPreviewImage(coverVisual, imageUrl, { cacheBaseUrl: activeUrl });
    const playMark = document.createElement("span");
    playMark.className = "cover-play-mark";
    playMark.setAttribute("aria-hidden", "true");
    const playLabel = document.createElement("span");
    playLabel.className = "work-detail-play-label";
    const idlePlayLabel = cover.disabled ? "暂无视频" : work.progress?.percent ? "继续播放" : "点击播放";
    playLabel.textContent = idlePlayLabel;
    cover.append(coverVisual, playMark, playLabel);
    cover.addEventListener("click", async () => {
      if (cover.disabled) return;
      const startedAt = performance.now();
      cover.disabled = true;
      cover.setAttribute("aria-busy", "true");
      playLabel.textContent = "正在打开";
      try {
        await onDirectPlay?.();
      } catch {
        // The player mount will render any detailed fallback state; keep the cover stable.
      } finally {
        await waitForMinimumOpenTime(startedAt);
        cover.disabled = !(work.videos || []).length;
        cover.removeAttribute("aria-busy");
        playLabel.textContent = idlePlayLabel;
      }
    });

    const body = document.createElement("div");
    body.className = "detail-hero-body";
    const title = document.createElement("strong");
    title.className = "work-detail-title";
    title.textContent = work.title || work.directoryName || "未命名作品";

    const author = document.createElement(work.personId ? "button" : "span");
    author.className = "work-detail-author";
    author.textContent = workPersonName(work) ? `演员：${workPersonName(work)}` : "演员：未知";
    if (work.personId) {
      author.type = "button";
      author.addEventListener("click", () => showView("personDetail", { personId: work.personId, scope: personScopeForWork(work) }, { push: true }));
    }

    const titleBlock = document.createElement("div");
    titleBlock.className = "work-detail-title-block";
    titleBlock.append(title, author);

    const actions = workActions.createActionRow(work);

    const metaBody = document.createElement("div");
    metaBody.className = "work-detail-meta-body";
    body.append(titleBlock);
    metaBody.append(actions);
    hero.append(body, cover, metaBody);
    return hero;
  }

  function waitForMinimumOpenTime(startedAt) {
    const elapsed = performance.now() - startedAt;
    const remaining = PLAY_OPEN_COOLDOWN_MS - elapsed;
    if (remaining <= 0) return Promise.resolve();
    return new Promise((resolve) => window.setTimeout(resolve, remaining));
  }

  function createWorkDetailHighlights(work) {
    const info = work.infoMetadata || null;
    const summary = work.infoSummary || null;
    if (!info && !summary) return null;

    const fields = fieldMap(info?.fields || []);
    const rating = ratingFact(info || summary);
    const releaseDate = cleanFactValue(info?.releaseDate || summary?.releaseDate || fields.get("日期"));
    const duration = durationText(info?.durationMinutes ?? summary?.durationMinutes ?? fields.get("时长")) || playbackDurationText(work);
    const videoSize = formatBytes((work.videos || []).reduce((total, video) => total + Math.max(0, Number(video?.size || 0)), 0));
    const items = [];
    if (releaseDate) items.push({ label: "日期", value: releaseDate });
    if (duration) items.push({ label: "时长", value: duration });
    if (rating.text) items.push({ label: "评分", value: compactRatingText(rating.text), accent: true });
    if (videoSize) items.push({ label: "大小", value: videoSize });
    if (!items.length) return null;

    const strip = document.createElement("div");
    strip.className = "work-detail-highlights";
    strip.dataset.count = String(items.length);
    for (const item of items) {
      const chip = document.createElement("div");
      chip.className = `work-detail-highlight${item.accent ? " rating" : ""}`;
      const label = document.createElement("span");
      label.textContent = item.label;
      const value = document.createElement("strong");
      value.textContent = item.value;
      chip.append(label, value);
      strip.append(chip);
    }
    return strip;
  }

  function playbackDurationText(work) {
    const seconds = Math.max(0, ...(work.videos || []).map((video) => Number(video?.progress?.duration || 0)).filter(Number.isFinite));
    return seconds > 0 ? `${Math.max(1, Math.round(seconds / 60))} 分钟` : "";
  }

  function compactRatingText(value) {
    return String(value || "")
      .replace(/，/g, " · ")
      .replace(/\s*分/g, "分")
      .replace(/\s*人评价/g, "人")
      .trim();
  }

  function createWorkFactPanel(work) {
    const info = work.infoMetadata || null;
    const summary = work.infoSummary || null;
    if (!info && !summary) return null;

    const fields = fieldMap(info?.fields || []);
    const code = cleanFactValue(info?.code || summary?.code || extractWorkCode(work));
    const maker = cleanFactValue(info?.maker || fields.get("片商"));
    const label = cleanFactValue(info?.label || fields.get("发行商"));
    const series = cleanFactValue(info?.series || fields.get("系列"));
    const director = cleanFactValue(info?.director || fields.get("导演"));
    const workType = workTypeFact(work);
    const tags = arrayFact(info?.tags).length ? arrayFact(info.tags) : splitFactList(fields.get("类别"));

    const highlights = createWorkDetailHighlights(work);
    const hasContent = [code, workType, maker, label, series, director, tags.length, highlights].some(Boolean);
    if (!hasContent) return null;

    const section = document.createElement("div");
    section.className = "detail-block work-facts-block";
    section.append(createDetailSectionTitle("作品资料", ""));

    const panel = document.createElement("div");
    panel.className = "work-facts-panel";
    if (highlights) {
      highlights.classList.add("work-facts-highlights");
      panel.append(highlights);
    }
    appendFactRow(panel, "番号", code, { copyable: true });
    appendFactRow(panel, "类型", singleFactList(workType), { chips: true });
    appendFactRow(panel, "导演", singleFactList(director), { chips: true, searchable: true });
    appendFactRow(panel, "片商", singleFactList(maker), { chips: true, searchable: true });
    appendFactRow(panel, "系列", singleFactList(series), { chips: true, searchable: true });
    appendFactRow(panel, "类别", tags, { chips: true, searchable: true });
    appendFactRow(panel, "发行商", singleFactList(label), { chips: true, searchable: true });

    section.append(panel);
    return section;
  }

  function fieldMap(fields) {
    const map = new Map();
    for (const field of fields || []) {
      const label = normalizeFactLabel(field.label);
      const value = cleanFactValue(field.value);
      if (label && value && !map.has(label)) map.set(label, value);
    }
    return map;
  }

  function normalizeFactLabel(label) {
    return String(label || "").replace(/[._\s-]+/g, "").trim();
  }

  function appendFactRow(panel, label, value, options = {}) {
    const listValue = Array.isArray(value) ? value.filter(Boolean) : [];
    const textValue = Array.isArray(value) ? "" : cleanFactValue(value);
    if (!listValue.length && !textValue) return;

    const row = document.createElement("div");
    row.className = "work-fact-row";
    const term = document.createElement("span");
    term.className = "work-fact-label";
    term.textContent = label;

    const detail = document.createElement("div");
    detail.className = "work-fact-value";
    if (options.rating) detail.append(createRatingStars(options.rating));

    if (options.chips) {
      const chips = document.createElement("div");
      chips.className = "work-fact-chip-row";
      for (const item of listValue.slice(0, 18)) {
        const canNavigate = Boolean(options.searchable);
        const chip = document.createElement(canNavigate ? "button" : "span");
        chip.className = "work-fact-chip";
        chip.textContent = item;
        if (canNavigate) {
          chip.type = "button";
          chip.setAttribute("aria-label", `搜索 ${item}`);
          chip.addEventListener("click", () => showView("search", { query: item }, { push: true }));
        }
        chips.append(chip);
      }
      detail.append(chips);
    } else {
      const text = document.createElement("span");
      text.textContent = textValue;
      detail.append(text);

      if (options.copyable) {
        const copy = document.createElement("button");
        copy.type = "button";
        copy.className = "work-fact-copy";
        copy.textContent = "复制";
        copy.addEventListener("click", () => copyFactValue(textValue, copy));
        detail.append(copy);
      }
    }

    row.append(term, detail);
    panel.append(row);
  }

  function singleFactList(value) {
    const text = cleanFactValue(value);
    return text ? [text] : [];
  }

  function workTypeFact(work) {
    const source = getWorkSource(work);
    if (source.vr) return "VR";
    if (source.variant?.includes("collection")) return "珍藏";
    if (source.variant?.includes("western")) return "欧美";
    return "";
  }

  function createRatingStars(value) {
    const rating = Number(value || 0);
    const node = document.createElement("span");
    node.className = "work-rating-stars";
    const max = 5;
    const full = Math.max(0, Math.min(max, Math.round(rating)));
    node.textContent = `${"★".repeat(full)}${"☆".repeat(max - full)}`;
    return node;
  }

  async function copyFactValue(value, button) {
    const previous = button.textContent;
    try {
      if (!navigator.clipboard?.writeText) throw new Error("clipboard unavailable");
      await navigator.clipboard.writeText(value);
      button.textContent = "已复制";
    } catch {
      button.textContent = "复制失败";
    }
    window.setTimeout(() => {
      button.textContent = previous;
    }, 1200);
  }

  function ratingFact(info) {
    const value = Number(info?.rating ?? 0);
    if (!Number.isFinite(value) || value <= 0) return { text: "", value: 0 };
    const count = Number(info?.ratingCount || 0);
    return {
      value,
      text: count ? `${value} 分，${formatNumber(count)} 人评价` : `${value} 分`
    };
  }

  function durationText(value) {
    if (value === null || value === undefined || value === "") return "";
    const text = String(value).trim();
    if (!text) return "";
    if (/分钟|分鐘|分|m|min/i.test(text)) return text;
    const number = Number(text);
    return Number.isFinite(number) ? `${number} 分钟` : text;
  }

  function arrayFact(value) {
    return Array.isArray(value) ? value.map(cleanFactValue).filter(Boolean) : [];
  }

  function splitFactList(value) {
    return String(value || "")
      .split(/[,，、;；/|]/)
      .map(cleanFactValue)
      .filter(Boolean);
  }

  function cleanFactValue(value) {
    return String(value ?? "").replace(/\s+/g, " ").trim();
  }

  function createWorkPeoplePanel(person, work) {
    const activeUrl = getActiveUrl();
    const actors = workActorsForDisplay(work, person);
    if (!actors.length) return null;

    const section = document.createElement("div");
    section.className = "detail-block work-people-block";
    section.append(createDetailSectionTitle("演员", actors.length > 1 ? `${formatNumber(actors.length)} 人` : ""));

    const list = document.createElement("div");
    list.className = actors.length > 1 ? "work-actor-strip" : "work-actor-list";

    for (const actor of actors) {
      const card = document.createElement("button");
      card.type = "button";
      card.className = `work-actor-card${actors.length > 1 ? " compact" : ""}`;
      if (actor.person?.id) {
        card.addEventListener("click", () => showView("personDetail", { personId: actor.person.id, scope: personScopeForWork(work) }, { push: true }));
      } else {
        card.addEventListener("click", () => showView("search", { query: actor.name }, { push: true }));
      }

      const visual = createFallbackCover(actor.name);
      card.append(visual);
      const imagePath = actor.person ? portraitUrlForPerson(actor.person) : "";
      if (imagePath) loadPreviewImage(visual, absoluteUrl(activeUrl, imagePath), { cacheBaseUrl: activeUrl });

      const body = document.createElement("div");
      const name = document.createElement("strong");
      name.textContent = actor.displayName;
      const meta = document.createElement("span");
      meta.textContent = actor.person
        ? `${formatNumber(actor.person.workCount)} 部作品`
        : "搜索相关作品";
      body.append(name, meta);

      card.append(body);
      list.append(card);
    }

    section.append(list);
    return section;
  }

  function workActorsForDisplay(work, person) {
    const names = actorNamesFromInfo(work);
    const people = getLibrary?.()?.people || [];
    const aliasesByPerson = new Map();
    const seen = new Set();
    const actors = [];
    for (const name of names) {
      const normalized = normalizePersonName(name);
      if (!normalized || seen.has(normalized)) continue;
      const matched = findPersonByActorName(normalized, people, aliasesByPerson);
      seen.add(normalized);
      actors.push({
        name,
        displayName: matched ? displayPersonName(matched) : name,
        person: matched || null
      });
      if (actors.length === MAX_WORK_ACTOR_CARDS) return actors;
    }

    const primaryPerson = person || findPersonById(work.personId, people);
    if (primaryPerson) {
      const key = normalizePersonName(displayPersonName(primaryPerson));
      const rawKey = normalizePersonName(primaryPerson.name);
      const alreadyIncluded = seen.has(key) || seen.has(rawKey);
      if (!alreadyIncluded) {
        actors.push({
          name: displayPersonName(primaryPerson),
          displayName: displayPersonName(primaryPerson),
          person: primaryPerson
        });
      }
    }

    if (!actors.length && work.personName) {
      const matched = findPersonByActorName(normalizePersonName(work.personName), people, aliasesByPerson);
      actors.push({
        name: work.personName,
        displayName: matched ? displayPersonName(matched) : work.personName,
        person: matched || null
      });
    }
    return actors;
  }

  function actorNamesFromInfo(work) {
    const info = work.infoMetadata || null;
    const actors = arrayFact(info?.actors);
    if (actors.length) return actors;
    const fields = fieldMap(info?.fields || []);
    return splitFactList(fields.get("演员"));
  }

  function findPersonById(personId, people) {
    if (!personId) return null;
    return (people || []).find((item) => item.id === personId) || null;
  }

  function findPersonByActorName(target, people, aliasesByPerson) {
    if (!target) return null;

    let partialMatch = null;
    for (const person of people || []) {
      let aliases = aliasesByPerson.get(person);
      if (!aliases) {
        aliases = normalizedPersonNameAliases(person);
        aliasesByPerson.set(person, aliases);
      }
      if (aliases.includes(target)) return person;
      if (!partialMatch && aliases.some((alias) => alias.includes(target) || target.includes(alias))) {
        partialMatch = person;
      }
    }
    return partialMatch;
  }

  function normalizedPersonNameAliases(person) {
    const profile = person?.actorProfile;
    const names = [
      person?.name,
      profile?.displayName,
      profile?.name,
      ...(profile?.aliases || [])
    ].filter(Boolean);
    return names.flatMap((name) => {
      const text = String(name);
      const parts = text.split(/[、,，/|]/);
      return parts.length === 1 ? parts : [text, ...parts];
    }).map(normalizePersonName).filter(Boolean);
  }

  function displayPersonName(person) {
    return person?.actorProfile?.displayName || person?.name || "未知演员";
  }

  function workPersonName(work) {
    return work?.personDisplayName || work?.personName || "";
  }

  function normalizePersonName(value) {
    return String(value || "")
      .toLowerCase()
      .replace(/[\s._・·,，、|/()[\]【】「」『』"'’‘“”]+/g, "")
      .trim();
  }

  function detailErrorMessage(error, fallback) {
    const message = String(error?.message || "").trim();
    if (!message) return fallback;
    if (/failed to fetch|network|timeout/i.test(message)) return fallback;
    return message;
  }

  return {
    handleBack: () => workMove.handleBack(),
    renderPersonDetail,
    renderWorkDetail
  };
}

function createPersonWorkSearch(query, onSearch) {
  const form = document.createElement("form");
  form.className = "person-detail-work-search";
  form.setAttribute("role", "search");
  const input = document.createElement("input");
  input.type = "search";
  input.placeholder = "查找该演员的番号或标题";
  input.setAttribute("aria-label", "查找该演员的作品");
  input.enterKeyHint = "search";
  input.autocomplete = "off";
  input.maxLength = 120;
  input.value = query;
  const submit = document.createElement("button");
  submit.type = "submit";
  submit.textContent = "查找";
  form.append(input, submit);
  if (query) {
    const clear = document.createElement("button");
    clear.type = "button";
    clear.textContent = "清除";
    clear.setAttribute("aria-label", "清除作品搜索");
    clear.addEventListener("click", () => onSearch(""));
    form.append(clear);
  }
  let composing = false, candidateSubmit = false;
  input.addEventListener("compositionstart", () => { composing = true; candidateSubmit = false; });
  input.addEventListener("compositionend", () => { composing = false; });
  input.addEventListener("keydown", (event) => {
    if (event.key === "Enter") candidateSubmit = composing || event.isComposing || event.keyCode === 229;
  });
  submit.addEventListener("pointerdown", () => { candidateSubmit = false; });
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    if (composing || candidateSubmit) { candidateSubmit = false; return; }
    onSearch(input.value);
  });
  return form;
}

function personScopeForWork(work) {
  return String(getWorkSource(work)?.variant || "").includes("western") ? "western" : "main";
}
