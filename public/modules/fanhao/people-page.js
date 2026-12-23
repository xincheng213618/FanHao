import { createLatestRequestGate } from "./latest-request.js?v=20260717-fanhao-latest-request-01";
import { createPrefetchCache } from "./prefetch-cache.js?v=20261004-fanhao-requests-01";
import { applyWorkPage, requireWorkPage } from "./features/works/work-page-state.js";
import { createPersonShortcutStore, resolvePinnedPeople } from "./person-shortcuts.js?v=20261113-people-shortcuts-01";
import { createReadRecoveryPanel, showWorkPageFailure } from "./search-recovery.js";

const PERSON_DETAIL_DESKTOP_PAGE_SIZE = 64;
const PERSON_DETAIL_MOBILE_PAGE_SIZE = 48;
const PERSON_INDEX_DESKTOP_PAGE_SIZE = 64;
const PERSON_INDEX_MOBILE_PAGE_SIZE = 48;
const PERSON_DETAIL_PREFETCH_LIMIT = 8;
const PERSON_DETAIL_PREFETCH_TTL_MS = 15_000;
const PERSON_WORKS_READ = { timeoutMs: 15_000, timeoutMessage: "人物作品读取超时，请重试" };
const PERSON_DETAIL_HOVER_DELAY_MS = 80;

export function createPeoplePage(deps) {
  const {
    api,
    appendEmpty,
    appendLoadedWorkPage,
    cancelScheduledWorkRendering,
    clearWorkFilter,
    clearWorkSearch,
    coverUrl,
    currentPageScrollTop,
    displayPersonName,
    els,
    formatLibraryPaths,
    formatNumber,
    getAccountOwner = () => "",
    getWorkFilterMode,
    showMissingLocalForPerson = () => state.showMissingLocalWorks,
    hidePersonProfile,
    onNavigationStarted,
    onWorkRead = () => null,
    preparePersonProfile,
    renderPersonProfile,
    renderPersonWorkSearch,
    renderPersonWorkStats,
    renderWorks,
    resetProgressiveCoverLoading,
    resetWorkPaging,
    restorePageScrollTop,
    setMainHeader,
    state,
    syncNavigationState,
    syncRouteAfterNavigation,
    toastInline,
    workCoverUrl
  } = deps;

  let peopleIndexLoadObserver = null;
  let peopleIndexLoadPending = false;
  let peopleIndexLoadTimer = null;
  let peopleIndexSnapshot = null;
  let personDetailHoverTimer = null;
  let personDetailHoverTarget = "";
  const personIndexRecords = new WeakMap();
  const personDetailPrefetches = createPrefetchCache({ limit: PERSON_DETAIL_PREFETCH_LIMIT, ttlMs: PERSON_DETAIL_PREFETCH_TTL_MS });
  const personDetailRequests = createLatestRequestGate();
  const personShortcuts = createPersonShortcutStore(getAccountOwner);
  bindPeopleIndexInteractions();

function cancelPendingSelection() {
  personDetailRequests.cancel();
  state.personWorksLoadingMore = false;
  cancelPersonDetailPrefetch();
  personDetailPrefetches.clear();
}

function visibleInPeopleIndex(person, profile = person?.actorProfile) {
  // Keep the full catalogue available to direct links and name searches.
  return profile?.gender !== "male" && (person.workCount == null || Number(person.workCount) > 0);
}

function filteredPeople(onVisible) {
  return state.people.filter((person) => {
    const profile = person?.actorProfile ?? null;
    if (!visibleInPeopleIndex(person, profile)) return false;
    onVisible?.(person, profile);
    return true;
  });
}

function summarizePeopleIndex() {
  let avatars = 0;
  let works = 0;
  let multipleSources = 0;
  const people = filteredPeople((person, profile) => {
    if (actorAvatarUrl(person, profile)) avatars += 1;
    works += person.workCount || 0;
    if ((person.sourceCount || 0) > 1) multipleSources += 1;
  });
  return { people, avatars, works, multipleSources };
}

function showPeopleIndex(options = {}) {
  onNavigationStarted?.(options);
  cancelPendingSelection();
  state.activeView = "people";
  state.selectedPersonId = null;
  state.selectedPerson = null;
  state.personWorkQuery = "";
  state.searchPeople = [];
  state.works = [];
  state.personWorksTotal = 0;
  state.personWorksRawLoaded = null;
  state.personWorksHasMore = null;
  state.personWorksFacets = null;
  state.personWorksTraitFacets = null;
  syncNavigationState("people");
  hidePersonProfile();
  const index = summarizePeopleIndex();
  setMainHeader(
    state.peopleScope === "western" ? "欧美人物" : "人物",
    `${formatNumber(index.people.length)} 位人物 · 按人物浏览资料库`
  );
  renderPeopleIndexStats(index);
  renderPeopleIndex(index.people);
  if (options.restoreScroll !== false) {
    restorePageScrollTop(state.peopleIndexScrollTop);
  }
  syncRouteAfterNavigation({
    ...options,
    routeOverrides: { view: "people", peopleScope: state.peopleScope || "main", personId: "", q: "", workId: "", videoId: "" }
  });
}

function renderPeopleIndexStats({ people, avatars, works, multipleSources } = summarizePeopleIndex()) {
  const stats = [
    ["人物", people.length],
    ["有头像", avatars],
    ["作品", works],
    ["多来源", multipleSources]
  ];

  els.statsRow.innerHTML = "";
  for (const [label, value] of stats) {
    const stat = document.createElement("div");
    stat.className = "stat";
    stat.innerHTML = `<strong>${formatNumber(value)}</strong><span>${label}</span>`;
    els.statsRow.append(stat);
  }
  renderPersonShortcuts(people);
}

function renderPersonShortcuts(people) {
  const scope = state.peopleScope || "main";
  const pinned = resolvePinnedPeople(people, personShortcuts.list(scope).pinned);
  if (!pinned.length) return;
  const nav = document.createElement("nav");
  nav.className = "person-shortcuts";
  nav.setAttribute("aria-label", "人物快捷入口");
  const isCurrent = () => nav.isConnected && state.activeView === "people" && !state.selectedPersonId
    && (state.peopleScope || "main") === scope;
  const row = document.createElement("div");
  row.className = "person-shortcut-row";
  row.setAttribute("role", "group");
  row.setAttribute("aria-label", "已固定");
  const heading = document.createElement("span");
  heading.textContent = "已固定";
  row.append(heading);
  for (const person of pinned) {
    const shortcut = document.createElement("button");
    shortcut.type = "button";
    shortcut.className = "stat-filter-chip person-shortcut";
    shortcut.textContent = displayPersonName(person);
    shortcut.addEventListener("click", () => {
      if (isCurrent()) openIndexedPerson(person.id);
    });
    row.append(shortcut);
  }
  nav.append(row);
  els.statsRow.append(nav);
}

function createPinControl(person) {
  const scope = state.peopleScope || "main";
  const id = String(person?.id || "");
  if (!id || person.detailPending || !personShortcuts.available(scope)
    || !state.people.some((entry) => String(entry.id) === id && visibleInPeopleIndex(entry))) return null;
  const pin = document.createElement("button");
  pin.type = "button";
  pin.className = "folder-button person-pin-control";
  function sync() {
    const pinned = personShortcuts.list(scope).pinned.includes(id);
    pin.textContent = pinned ? "取消固定" : "固定人物";
    pin.setAttribute("aria-pressed", String(pinned));
  }
  sync();
  pin.addEventListener("click", () => {
    if (!pin.isConnected || state.activeView !== "people" || String(state.selectedPersonId) !== id
      || (state.peopleScope || "main") !== scope) return;
    const visibleIds = new Set(filteredPeople().map((entry) => String(entry.id)));
    if (!visibleIds.has(id)) return;
    const message = personShortcuts.togglePin(scope, id, visibleIds);
    if (message) toastInline(pin, message, pin.textContent);
    else sync();
  });
  return pin;
}

function renderPeopleIndex(people = filteredPeople()) {
  disconnectPeopleIndexAutoload();
  cancelScheduledWorkRendering();
  resetProgressiveCoverLoading();
  peopleIndexSnapshot = { source: state.people, scope: state.peopleScope, people };
  els.workGrid.innerHTML = "";

  if (!people.length) {
    appendEmpty("没有匹配的人物。");
    return;
  }

  const fragment = document.createDocumentFragment();
  const visible = people.slice(0, state.personVisibleLimit);
  for (const person of visible) {
    fragment.append(createPersonIndexCard(person));
  }
  els.workGrid.append(fragment);

  if (visible.length < people.length) {
    appendPeopleIndexLoadMore(visible.length, people.length);
  }
}

function disconnectPeopleIndexAutoload() {
  peopleIndexLoadObserver?.disconnect();
  peopleIndexLoadObserver = null;
  if (peopleIndexLoadTimer !== null) window.clearTimeout(peopleIndexLoadTimer);
  peopleIndexLoadTimer = null;
  peopleIndexLoadPending = false;
}

function loadMorePeopleIndex(snapshot = peopleIndexSnapshot) {
  if (state.activeView !== "people" || state.selectedPersonId) return;
  if (!snapshot || snapshot !== peopleIndexSnapshot || snapshot.source !== state.people || snapshot.scope !== state.peopleScope) return;
  const people = snapshot.people;
  if (state.personVisibleLimit >= people.length) return;
  disconnectPeopleIndexAutoload();

  const start = Math.max(0, state.personVisibleLimit);
  const nextLimit = Math.min(people.length, start + state.personPageSize);
  const loadMoreRow = els.workGrid.querySelector(".people-index-load-more");
  const fragment = document.createDocumentFragment();
  for (const person of people.slice(start, nextLimit)) {
    fragment.append(createPersonIndexCard(person));
  }
  if (loadMoreRow) loadMoreRow.before(fragment);
  else els.workGrid.append(fragment);
  state.personVisibleLimit = nextLimit;

  if (!loadMoreRow) return;
  if (nextLimit >= people.length) {
    loadMoreRow.remove();
    return;
  }
  const button = loadMoreRow.querySelector("button");
  if (button) button.textContent = `显示更多人物 ${formatNumber(nextLimit)} / ${formatNumber(people.length)}`;
  observePeopleIndexLoadMore(loadMoreRow);
}

function observePeopleIndexLoadMore(target) {
  if (!("IntersectionObserver" in window)) return;
  const snapshot = peopleIndexSnapshot;
  const observer = new IntersectionObserver(
    (entries) => {
      if (peopleIndexLoadObserver !== observer || snapshot !== peopleIndexSnapshot || !target.isConnected
          || peopleIndexLoadPending || !entries.some((entry) => entry.isIntersecting)) return;
      peopleIndexLoadPending = true;
      observer.disconnect();
      peopleIndexLoadTimer = window.setTimeout(() => {
        if (peopleIndexLoadObserver !== observer || snapshot !== peopleIndexSnapshot || !target.isConnected) return;
        peopleIndexLoadTimer = null;
        peopleIndexLoadPending = false;
        loadMorePeopleIndex(snapshot);
      }, 80);
    },
    { root: null, rootMargin: "720px 0px", threshold: 0 }
  );
  peopleIndexLoadObserver = observer;
  observer.observe(target);
}

function appendPeopleIndexLoadMore(visibleCount, totalCount) {
  const wrap = document.createElement("div");
  wrap.className = "load-more-row people-index-load-more";

  const button = document.createElement("button");
  button.type = "button";
  button.className = "text-button";
  button.textContent = `显示更多人物 ${formatNumber(visibleCount)} / ${formatNumber(totalCount)}`;
  const snapshot = peopleIndexSnapshot;
  button.addEventListener("click", () => loadMorePeopleIndex(snapshot));

  wrap.append(button);
  els.workGrid.append(wrap);
  observePeopleIndexLoadMore(wrap);
}

function actorAvatarUrl(person, profile = person?.actorProfile) {
  return person?.avatarUrl || profile?.avatarUrl || coverUrl(person?.coverId);
}

function createPersonIndexCard(person) {
  const displayName = displayPersonName(person);
  const card = document.createElement("button");
  card.type = "button";
  card.className = "person-index-card";
  personIndexRecords.set(card, person);

  const avatar = document.createElement("div");
  avatar.className = "person-index-avatar";
  const avatarUrl = actorAvatarUrl(person);
  if (avatarUrl) {
    const img = document.createElement("img");
    img.loading = "lazy";
    img.decoding = "async";
    img.alt = "";
    img.src = avatarUrl;
    img.addEventListener("error", () => {
      img.remove();
      avatar.classList.add("empty");
      avatar.textContent = displayName.slice(0, 2);
    });
    avatar.append(img);
  } else {
    avatar.classList.add("empty");
    avatar.textContent = displayName.slice(0, 2);
  }

  const body = document.createElement("div");
  body.className = "person-index-body";

  const name = document.createElement("div");
  name.className = "person-index-name";
  name.textContent = displayName;
  name.title = displayName;

  body.append(name);
  card.append(avatar, body);
  return card;
}

function bindPeopleIndexInteractions() {
  const root = els.workGrid;
  root.addEventListener("click", (event) => {
    const person = personIndexRecord(root, event.target);
    if (person) openIndexedPerson(person.id);
  });
  root.addEventListener("pointerover", (event) => {
    const card = personIndexCard(root, event.target);
    if (!card || card.contains(event.relatedTarget)) return;
    const person = personIndexRecords.get(card);
    if (!person) return;
    preparePersonProfile?.();
    schedulePersonDetailPrefetch(person.id);
  }, { passive: true });
  root.addEventListener("pointerout", (event) => {
    const card = personIndexCard(root, event.target);
    if (!card || card.contains(event.relatedTarget)) return;
    cancelPersonDetailPrefetch(personIndexRecords.get(card)?.id);
  }, { passive: true });
  root.addEventListener("focusin", (event) => preparePersonDetailFromIntent(root, event.target));
  root.addEventListener("pointerdown", (event) => preparePersonDetailFromIntent(root, event.target), { passive: true });
}

function preparePersonDetailFromIntent(root, target) {
  const person = personIndexRecord(root, target);
  if (!person) return;
  preparePersonProfile?.();
  prefetchPersonDetails(person.id);
}

function personIndexRecord(root, target) {
  const card = personIndexCard(root, target);
  return card ? personIndexRecords.get(card) : null;
}

function personIndexCard(root, target) {
  const card = target?.closest?.(".person-index-card");
  return card && root.contains(card) ? card : null;
}

function openIndexedPerson(personId) {
  clearWorkSearch();
  void selectPerson(personId, { recoverInline: true });
}

function renderPersonReadFailure(personId, query, error, options) {
  const isCurrent = () => state.activeView === "people" && state.selectedPersonId === personId
    && personDetailRequestUrl(personId, 0) === query;
  renderPersonWorkSearch?.({ error: true });
  els.workGrid.replaceChildren(createReadRecoveryPanel({
    message: error?.message, isCurrent,
    heading: "人物作品暂时无法读取", hintText: "可重新读取当前人物，或返回人物索引。",
    retryLabel: "重新读取", className: "collection-error-state", retryClass: "person-detail-retry",
    retry: () => selectPerson(personId, { ...options, resetFilter: false, reusePrefetch: false }),
    getFocusTarget: () => els.workGrid.querySelector(".person-detail-retry, .work-card") || els.currentTitle
  }));
}

async function selectPerson(personId, options = {}) {
  onNavigationStarted?.(options);
  const request = personDetailRequests.begin();
  state.personWorksLoadingMore = false;
  if (options.reusePrefetch === false) invalidatePersonDetailPrefetches(personId);
  preparePersonProfile?.();
  disconnectPeopleIndexAutoload();
  if (state.activeView === "people" && !state.selectedPersonId && options.captureIndexScroll !== false) {
    state.peopleIndexScrollTop = currentPageScrollTop();
  }
  const samePerson = state.activeView === "people" && state.selectedPersonId === personId;
  const recordVisit = !samePerson || !state.selectedPerson || state.selectedPerson.detailPending;
  const personWorkQuery = options.personWorkQuery
    ?? (samePerson && options.resetFilter === false ? state.personWorkQuery || "" : "");
  if (state.personWorkQuery !== personWorkQuery) state.personBulkDeleteSelectedIds?.clear();
  state.personWorkQuery = personWorkQuery;
  state.selectedPersonId = personId;
  state.activeView = "people";
  state.searchPeople = [];
  if (options.resetFilter !== false) {
    clearWorkFilter();
  }
  syncNavigationState("people");
  const indexedPerson = state.people.find((person) => String(person.id) === String(personId)) || null;
  state.works = [];
  state.personWorksTotal = 0;
  state.personWorksRawLoaded = null;
  state.personWorksHasMore = null;
  const query = personDetailRequestUrl(personId, 0);
  const isCurrent = () => request.isCurrent() && state.activeView === "people"
    && state.selectedPersonId === personId && personDetailRequestUrl(personId, 0) === query;
  els.workGrid.innerHTML = `<div class="empty-state">正在加载作品</div>`;
  state.personWorksTraitFacets = null;
  renderPersonWorkSearch?.({ loading: true });
  if (indexedPerson) {
    state.selectedPerson = { ...indexedPerson, detailPending: true };
    setMainHeader(
      indexedPerson.actorProfile?.displayName || indexedPerson.name,
      formatLibraryPaths(indexedPerson.sourcePaths || [indexedPerson.relativePath])
    );
    renderPersonProfile(state.selectedPerson);
  } else {
    state.selectedPerson = null;
    setMainHeader("人物作品", "正在读取作品…");
  }

  const finishWorkRead = onWorkRead(query, isCurrent);
  try {
    const data = await request.read(() => fetchPersonWorksPage(personId, 0, {
      reusePrefetch: options.reusePrefetch !== false,
      signal: request.signal
    }), PERSON_WORKS_READ);
    if (!isCurrent()) return;
    state.selectedPerson = mergeIndexedPerson(indexedPerson, data.person, data.works);
    const resolvedPersonId = state.selectedPerson?.id || personId;
    state.selectedPersonId = resolvedPersonId;
    if (recordVisit) personShortcuts.visit(state.peopleScope || "main", String(resolvedPersonId));
    const page = applyWorkPage(state, data);
    state.personWorksTotal = page.total;
    state.personWorksRawLoaded = page.rawLoaded;
    state.personWorksHasMore = page.hasMore;
    state.personWorksFacets = data.facets || null;
    state.personWorksTraitFacets = data.traitFacets || null;
    resetWorkPaging();
    setMainHeader(state.selectedPerson.name, formatLibraryPaths(state.selectedPerson.sourcePaths || [state.selectedPerson.relativePath]));
    renderPersonProfile(state.selectedPerson);
    renderPersonWorkStats();
    renderWorks();
    syncRouteAfterNavigation({
      ...options,
      routeOverrides: { view: "people", peopleScope: state.peopleScope || "main", personId: resolvedPersonId, q: "", workId: "", videoId: "" }
    });
  } catch (error) {
    if (!isCurrent()) return;
    if (!options.recoverInline) throw error;
    if (error?.code !== "ACCOUNT_CHANGED") renderPersonReadFailure(personId, query, error, options);
  } finally {
    finishWorkRead?.();
    request.finish();
  }
}

async function loadMoreWorks(button) {
  if (state.personWorksLoadingMore || state.activeView !== "people" || !state.selectedPersonId) return;
  if (!(state.personWorksHasMore ?? state.works.length < state.personWorksTotal)) return;
  const personId = state.selectedPersonId;
  const query = personDetailRequestUrl(personId, 0);
  const request = personDetailRequests.begin();
  const isCurrent = () => request.isCurrent() && state.activeView === "people" && state.selectedPersonId === personId
    && personDetailRequestUrl(personId, 0) === query;
  const offset = Number.isSafeInteger(state.personWorksRawLoaded) ? state.personWorksRawLoaded : state.works.length;
  const finishWorkRead = onWorkRead(personDetailRequestUrl(personId, offset), isCurrent);
  state.personWorksLoadingMore = true;
  const originalText = button?.textContent || "";
  let restoreText = true;
  if (button) { button.disabled = true; button.textContent = "正在加载"; }
  try {
    const data = await request.read(() => fetchPersonWorksPage(personId, offset, { signal: request.signal }), PERSON_WORKS_READ);
    if (!isCurrent()) return;
    const page = applyWorkPage(state, data, { append: true, offset, previousTotal: state.personWorksTotal });
    state.personWorksRawLoaded = page.rawLoaded;
    state.personWorksHasMore = page.hasMore;
    state.workVisibleLimit = Math.max(state.workVisibleLimit, state.works.length);
    state.selectedPerson = data.person || state.selectedPerson;
    state.personWorksTotal = page.total;
    state.personWorksFacets = data.facets || state.personWorksFacets || null;
    state.personWorksTraitFacets = data.traitFacets || state.personWorksTraitFacets || null;
    renderPersonProfile(state.selectedPerson);
    renderPersonWorkStats();
    appendLoadedWorkPage();
  } catch (error) {
    if (!isCurrent()) return;
    if (button) showWorkPageFailure(button, error);
    else toastInline(null, error.message || "加载失败");
    restoreText = false;
  } finally {
    finishWorkRead?.();
    if (request.isCurrent()) {
      state.personWorksLoadingMore = false;
      if (isCurrent() && button?.isConnected) {
        button.disabled = false;
        if (restoreText) button.textContent = originalText || button.textContent;
      }
    }
    request.finish();
  }
}

function mergeIndexedPerson(indexedPerson, detailPerson, works = []) {
  const fallbackAvatarUrl = detailPerson?.avatarUrl
    || indexedPerson?.avatarUrl
    || works.map((work) => workCoverUrl(work)).find(Boolean)
    || "";
  if (!indexedPerson) return { ...detailPerson, avatarUrl: fallbackAvatarUrl, detailPending: false };
  return {
    ...indexedPerson,
    ...detailPerson,
    actorProfile: detailPerson?.actorProfile || indexedPerson.actorProfile || null,
    avatarUrl: fallbackAvatarUrl,
    detailPending: false
  };
}

function personWorkPageSize() {
  const viewportLimit = globalThis.matchMedia?.("(max-width: 720px)")?.matches
    ? PERSON_DETAIL_MOBILE_PAGE_SIZE
    : PERSON_DETAIL_DESKTOP_PAGE_SIZE;
  return Math.max(40, Math.min(viewportLimit, Number(state.workPageSize) || PERSON_DETAIL_MOBILE_PAGE_SIZE));
}

async function fetchPersonWorksPage(personId, offset = 0, options = {}) {
  const requestUrl = personDetailRequestUrl(personId, offset);
  const query = state.personWorkQuery || "";
  let data = null;
  if (options.reusePrefetch && offset === 0) {
    const cached = personDetailPrefetches.consume(requestUrl, options.signal);
    if (cached) {
      const result = await cached;
      if (options.signal?.aborted) throw new DOMException("Request aborted", "AbortError");
      if (result.error) throw result.error;
      data = result.data;
    }
  }
  data ??= await api(requestUrl, options.signal ? { signal: options.signal } : {});
  requireWorkPage(data, offset);
  if (query && data.query !== query) throw new Error("人物作品查找结果与当前条件不一致");
  return data;
}

function personDetailRequestUrl(personId, offset = 0) {
  const params = new URLSearchParams({
    limit: String(personWorkPageSize()),
    offset: String(offset || 0),
    sort: state.sortMode || "releaseDesc",
    filter: typeof getWorkFilterMode === "function" ? getWorkFilterMode() : state.filterMode || "all",
    includeMissingLocal: showMissingLocalForPerson(personId) ? "1" : "0",
    includeCompilation: state.showCompilationWorks ? "1" : "0",
    traitScope: "person"
  });
  if (state.peopleScope && state.peopleScope !== "main") params.set("scope", state.peopleScope);
  if (state.personWorkQuery) params.set("q", state.personWorkQuery);
  return `/api/people/${encodeURIComponent(personId)}?${params}`;
}

function schedulePersonDetailPrefetch(personId) {
  cancelPersonDetailPrefetch();
  personDetailHoverTarget = String(personId || "");
  personDetailHoverTimer = window.setTimeout(() => {
    personDetailHoverTimer = null;
    personDetailHoverTarget = "";
    prefetchPersonDetails(personId);
  }, PERSON_DETAIL_HOVER_DELAY_MS);
}

function cancelPersonDetailPrefetch(personId = "") {
  if (personId && personDetailHoverTarget !== String(personId)) return;
  if (personDetailHoverTimer) window.clearTimeout(personDetailHoverTimer);
  personDetailHoverTimer = null;
  personDetailHoverTarget = "";
}

function prefetchPersonDetails(personId) {
  cancelPersonDetailPrefetch();
  if (globalThis.navigator?.connection?.saveData) return Promise.resolve(null);
  const requestUrl = personDetailRequestUrl(personId, 0);
  return personDetailPrefetches.prefetch(requestUrl, async (signal) => requireWorkPage(await api(requestUrl, { signal })))
    .then((result) => result.data);
}

function invalidatePersonDetailPrefetches(personId) {
  const prefix = `/api/people/${encodeURIComponent(personId)}?`;
  personDetailPrefetches.clear((requestUrl) => requestUrl.startsWith(prefix));
}

function invalidatePrefetches() {
  personDetailPrefetches.clear();
}

async function goToPerson(personId) {
  if (!personId) return;
  clearWorkSearch();
  await selectPerson(personId);
}

function resetPersonPaging() {
  state.personVisibleLimit = state.personPageSize;
}

function personIndexPageSize() {
  return globalThis.matchMedia?.("(max-width: 720px)")?.matches
    ? PERSON_INDEX_MOBILE_PAGE_SIZE
    : PERSON_INDEX_DESKTOP_PAGE_SIZE;
}

  return {
    cancelPendingSelection,
    createPinControl,
    disconnectIndexAutoload: disconnectPeopleIndexAutoload,
    fetchPersonWorksPage,
    goToPerson,
    invalidatePersonDetailPrefetches,
    invalidatePrefetches,
    loadMoreWorks,
    personIndexPageSize,
    personWorkPageSize,
    renderIndex: renderPeopleIndex,
    renderIndexStats: renderPeopleIndexStats,
    resetPaging: resetPersonPaging,
    selectPerson,
    showIndex: showPeopleIndex
  };
}
