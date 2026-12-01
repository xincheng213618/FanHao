import { openPersonOrganizationDialog } from "./person-organization.js";
import { canManageWebLibrary } from "../../platform/accounts/session-context.js";
import { isTrustedNetworkFeatureAvailable } from "../../js/client-shell.js?v=20260712-project-refactor-03";

export function normalizeActorMappingInput(value) {
  return String(value || "").split(/\r?\n/u)
    .map((line) => line.trim().replace(/(\/actors\/[A-Za-z0-9]+\/?)[。．，；、.,;!！?？]+$/u, "$1"))
    .filter(Boolean).join("\n");
}

export async function waitForActorProfileOperation({
  api,
  isRouteCurrent = () => true,
  maxAttempts = 40,
  operation,
  personId,
  pollDelayMs = 250,
  sleep = (delay) => new Promise((resolve) => globalThis.setTimeout(resolve, delay))
}) {
  let current = operation;
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    if (!isRouteCurrent()) {
      const error = new Error("人物页面已经切换，已停止等待保存结果");
      error.name = "AbortError";
      throw error;
    }
    if (current?.status === "completed") {
      try {
        return await api(`/api/actor-profiles/${encodeURIComponent(personId)}`);
      } catch (error) {
        if (![408, 429, 503].includes(Number(error.status || error.statusCode))) throw error;
      }
    }
    if (["blocked", "cancelled"].includes(current?.status)) {
      throw new Error(current.status === "blocked" ? `保存任务被阻断（任务 ${current.id}），可从任务接口重试` : "保存任务已取消");
    }
    await sleep(Math.min(4000, pollDelayMs * (2 ** Math.min(attempt, 4))));
    if (!isRouteCurrent()) {
      const error = new Error("人物页面已经切换，已停止等待保存结果");
      error.name = "AbortError";
      throw error;
    }
    try {
      const payload = await api(`/api/actor-profile-operations/${encodeURIComponent(current.id)}`);
      current = payload.operation;
    } catch (error) {
      if (![408, 429, 503].includes(Number(error.status || error.statusCode))) throw error;
    }
  }
  throw new Error("保存仍在恢复中，请稍后重新打开人物资料确认结果");
}

export async function saveActorProfileRequest({
  api,
  body,
  maxAttempts = 3,
  path,
  sleep = (delay) => new Promise((resolve) => globalThis.setTimeout(resolve, delay))
}) {
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    try {
      return await api(path, { method: "PUT", body });
    } catch (error) {
      const status = Number(error.status || error.statusCode || 0);
      const transient = [408, 429, 503].includes(status)
        || (error?.name === "TypeError" && !status)
        || String(error?.code || "").toUpperCase() === "NETWORK_ERROR";
      if (!transient || attempt + 1 >= maxAttempts) throw error;
      await sleep(250 * (2 ** attempt));
    }
  }
  throw new Error("保存请求重试次数已用完");
}

export function createPersonProfile(deps) {
  const {
    api,
    coverUrl,
    createPersonPin,
    els,
    formatLibraryPath,
    formatNumber,
    getNavigationIntent = () => null,
    invalidatePersonDetailPrefetches = () => {},
    linesFromTextarea,
    normalizeSourcePath,
    renderPeople,
    selectPerson,
    showPeopleIndex,
    sourcePriority,
    state,
    workCoverUrl
  } = deps;
  let activeMapping = null;

function uniqueSourcePaths(person) {
  const seen = new Set();
  return [...(person.sourcePaths || []), person.relativePath]
    .filter(Boolean)
    .filter((sourcePath) => {
      const key = normalizeSourcePath(sourcePath);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .sort((a, b) => sourcePriority(a) - sourcePriority(b));
}

function sourceButtonLabel(sourcePath) {
  const normalized = normalizeSourcePath(sourcePath);
  if (normalized === "v:/[a]" || normalized.startsWith("v:/[a]/")) return "打开 VR · V:[A]";
  if (normalized === "v:/[a1]" || normalized.startsWith("v:/[a1]/")) return "打开 VR · V:[A1]";
  if (normalized === "v:/av" || normalized.startsWith("v:/av/")) return "打开 VR · V:AV";
  if (normalized.startsWith("v:/")) return "打开 VR";
  if (normalized === "o:/[珍藏]" || normalized.startsWith("o:/[珍藏]/")) return "打开珍藏 · O:";
  if (normalized === "o:/[珍藏1]" || normalized.startsWith("o:/[珍藏1]/")) return "打开珍藏1 · O:";
  if (normalized.startsWith("g:/")) return "打开普通 · G:";
  if (normalized.startsWith("f:/")) return "打开普通 · F:";
  if (normalized.startsWith("o:/")) return "打开普通 · O:";
  if (normalized.startsWith("r:/")) return "打开欧美 · R:";
  return "打开文件夹";
}

function hidePersonProfile() {
  activeMapping?.close();
  if (!els.personProfile) return;
  els.personProfile.hidden = true;
  els.personProfile.classList.remove("ranking-profile-panel");
  els.personProfile.innerHTML = "";
}

function renderPersonProfile(person) {
  if (!els.personProfile || !person) return;
  if (activeMapping && activeMapping.personId !== String(person.id)) activeMapping.close();

  const profile = person.actorProfile || null;
  const avatarUrl = person.avatarUrl || profile?.avatarUrl || coverUrl(person.coverId);
  const displayName = profile?.displayName || person.name;

  els.personProfile.hidden = false;
  els.personProfile.classList.remove("ranking-profile-panel");
  const search = els.personProfile.querySelector(":scope > .person-work-search-form");
  for (const child of [...els.personProfile.children]) {
    if (child !== search) child.remove();
  }

  const avatar = document.createElement("div");
  avatar.className = "person-avatar";
  if (avatarUrl) {
    const img = document.createElement("img");
    img.alt = "";
    img.src = avatarUrl;
    img.addEventListener("error", () => {
      img.remove();
      avatar.textContent = displayName.slice(0, 2);
      avatar.classList.add("empty");
    });
    avatar.append(img);
  } else {
    avatar.classList.add("empty");
    avatar.textContent = displayName.slice(0, 2);
  }

  const copy = document.createElement("div");
  copy.className = "person-profile-copy";

  const nameRow = document.createElement("div");
  nameRow.className = "person-profile-name-row";

  const title = document.createElement("h3");
  title.textContent = displayName;
  nameRow.append(title);
  const pin = createPersonPin?.(person);
  if (pin) nameRow.append(pin);

  if (profile?.javdbUrl) {
    const link = document.createElement("a");
    link.className = "person-profile-link";
    link.href = profile.javdbUrl;
    link.target = "_blank";
    link.rel = "noreferrer";
    link.title = "打开外部资料页";
    link.textContent = "资料页";
    nameRow.append(link);
  }

  copy.append(nameRow);
  const seenNames = new Set([normalizePersonNameValue(displayName)]);
  const aliases = [person.name, profile?.personName, ...(profile?.aliases || [])]
    .map((name) => String(name || "").trim())
    .filter((name) => {
      const key = normalizePersonNameValue(name);
      if (!key || seenNames.has(key)) return false;
      seenNames.add(key);
      return true;
    });
  if (aliases.length) {
    const aliasRow = document.createElement("p");
    aliasRow.className = "person-profile-aliases";
    aliasRow.textContent = `别名：${aliases.join("、")}`;
    copy.append(aliasRow);
  }
  copy.append(createProfileSummary(person, profile));
  const actions = createPersonProfileActions(person);
  if (actions) copy.append(actions);
  els.personProfile.prepend(avatar, copy);
}

async function saveActorProfileMapping(person, options) {
  const requestApi = options.requestApi || api;
  const isCurrent = options.isCurrent || (() => true);
  if (!isCurrent()) return false;
  const originalText = options.button?.textContent || "";
  if (options.button) {
    options.button.disabled = true;
    options.button.textContent = "保存中";
  }
  if (options.status) options.status.textContent = "";

  try {
    const idempotencyKey = globalThis.crypto?.randomUUID?.()
      || `actor-profile-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const requestBody = {
        acceptAsyncOperation: true,
        javdbUrl: normalizeActorMappingInput(options.javdbUrl),
        displayName: options.displayName || person.name,
        gender: options.gender || person.actorProfile?.gender || "unknown",
        aliases: options.aliases || [],
        idempotencyKey,
        source: "manual",
        status: "ok"
    };
    let data = await saveActorProfileRequest({
      api: requestApi,
      body: requestBody,
      path: `/api/actor-profiles/${encodeURIComponent(person.id)}`
    });
    if (!isCurrent()) return false;
    if (data.operation) {
      if (options.status) options.status.textContent = "保存已接收，正在恢复";
      const refreshed = await waitForActorProfileOperation({
        api: requestApi,
        isRouteCurrent: isCurrent,
        operation: data.operation,
        personId: person.id
      });
      data = refreshed;
    }
    if (!isCurrent()) return false;
    updatePersonActorProfile(person.id, data.profile);
    const merged = options.mergePrompt === false ? null : await maybeMergeActorCandidates(person.id, data.mergeCandidates || [], options.status, requestApi, isCurrent);
    if (!isCurrent()) return false;
    if (options.status) options.status.textContent = merged ? "已保存并合并人物" : "已保存";
    await selectPerson(merged?.person?.id || person.id, { resetFilter: false });
    return true;
  } catch (error) {
    if (isCurrent() && options.status && error.name !== "AbortError") {
      const operationId = error.payload?.operation?.id || "";
      options.status.textContent = operationId
        ? `${error.message || "保存失败"}（任务 ${operationId}，可从任务接口重试）`
        : error.message || "保存失败";
    }
    if (options.throwOnError) throw error;
  } finally {
    if (options.button && isCurrent()) {
      options.button.disabled = false;
      options.button.textContent = originalText;
    }
  }
}

async function maybeMergeActorCandidates(targetPersonId, candidates, status, requestApi = api, isCurrent = () => true) {
  if (!isCurrent()) return null;
  const items = (candidates || []).filter((item) => item?.id && String(item.id) !== String(targetPersonId));
  if (!items.length) return null;

  const summary = items
    .slice(0, 6)
    .map((item) => {
      const matched = (item.matchedNames || []).length ? `（命中：${item.matchedNames.join("、")}）` : "";
      return `${item.displayName || item.name || item.id}${matched} · ${formatNumber(item.workCount || 0)} 部`;
    })
    .join("\n");
  const more = items.length > 6 ? `\n另有 ${formatNumber(items.length - 6)} 个候选` : "";
  const sourcePersonIds = items.map((item) => item.id);
  const preview = await requestApi(`/api/people/${encodeURIComponent(targetPersonId)}/merge`, {
    method: "POST", body: { sourcePersonIds, preview: true }
  });
  if (!isCurrent()) return null;
  const warnings = (preview.warnings || []).join("\n");
  const ok = window.confirm(`这些人物的名字或别名相同，请核对是否确为同一人：\n\n${summary}${more}\n\n${warnings ? `${warnings}\n\n` : ""}合并后共 ${formatNumber(preview.workCount)} 部作品。目录与作品关系归到当前人物；旧 ID 保留并指向当前人物，原记录归档，不删除本地文件。`);
  if (!ok || !isCurrent()) return null;

  if (status) status.textContent = "正在合并人物";
  const data = await requestApi(`/api/people/${encodeURIComponent(targetPersonId)}/merge`, {
    method: "POST",
    body: { sourcePersonIds, confirmDifferentExternalIds: Boolean(warnings) }
  });
  return data || null;
}

function createMappingField(labelText, control) {
  const label = document.createElement("label");
  label.className = "mapping-field";
  const text = document.createElement("span");
  text.textContent = labelText;
  label.append(text, control);
  return label;
}

function mappingButton(label, className = "folder-button") {
  const button = document.createElement("button");
  button.type = "button";
  button.className = className;
  button.textContent = label;
  return button;
}

function selectedSourcePaths(container) {
  return [...container.querySelectorAll("input[data-source-path]:checked")]
    .map((input) => input.dataset.sourcePath)
    .filter(Boolean);
}

function setButtonBusy(button, busy, text = "") {
  if (!button) return;
  if (busy) {
    button.dataset.originalText = button.textContent;
    button.disabled = true;
    if (text) button.textContent = text;
  } else {
    button.disabled = false;
    if (button.dataset.originalText) button.textContent = button.dataset.originalText;
    delete button.dataset.originalText;
  }
}

function mappingAliasValues(person, profile) {
  const primaryNames = new Set([person?.name, profile?.displayName, profile?.personName].filter(Boolean).map(normalizePersonNameValue));
  return (profile?.aliases || []).filter((alias) => {
    const key = normalizePersonNameValue(alias);
    return key && !primaryNames.has(key);
  });
}

function normalizePersonNameValue(value) {
  return String(value || "").replace(/\s+/g, "").trim().toLowerCase();
}

async function openActorMappingModal(person) {
  if (state.activeView !== "people" || String(state.selectedPersonId || state.selectedPerson?.id || "") !== String(person.id)) return;
  activeMapping?.close();
  const owner = { personId: String(person.id), close: null };
  const lifecycle = new AbortController();
  const initialProfile = person.actorProfile || {};
  const overlay = document.createElement("div");
  overlay.className = "mapping-modal-backdrop";
  overlay.setAttribute("role", "presentation");

  const modal = document.createElement("section");
  modal.className = "mapping-modal";
  modal.setAttribute("role", "dialog");
  modal.setAttribute("aria-modal", "true");
  modal.setAttribute("aria-label", "编辑人物映射");

  const header = document.createElement("header");
  header.className = "mapping-modal-header";
  const heading = document.createElement("div");
  const title = document.createElement("h3");
  title.textContent = "编辑映射";
  const subtitle = document.createElement("p");
  subtitle.textContent = person.actorProfile?.displayName || person.name;
  heading.append(title, subtitle);
  const close = mappingButton("关闭", "folder-button compact");
  header.append(heading, close);

  const content = document.createElement("div");
  content.className = "mapping-modal-content";

  const urlInput = document.createElement("textarea");
  urlInput.rows = 3;
  urlInput.spellcheck = false;
  urlInput.placeholder = "一行一个 JavDB actor 页，例如 https://javdb.com/actors/BzpA";
  urlInput.value = (initialProfile.javdbUrls?.length ? initialProfile.javdbUrls : [initialProfile.javdbUrl]).filter(Boolean).join("\n");

  const nameInput = document.createElement("input");
  nameInput.type = "text";
  nameInput.value = initialProfile.displayName || person.name;

  const genderSelect = document.createElement("select");
  genderSelect.append(new Option("未知", "unknown"), new Option("女", "female"), new Option("男", "male"));
  genderSelect.value = initialProfile.gender || "unknown";

  const aliasesInput = document.createElement("textarea");
  aliasesInput.rows = 4;
  aliasesInput.spellcheck = false;
  aliasesInput.placeholder = "一行一个，也可用逗号、顿号分隔";
  aliasesInput.value = mappingAliasValues(person, initialProfile).join("\n");

  const javdbSection = document.createElement("section");
  javdbSection.className = "mapping-section";
  const javdbHead = document.createElement("div");
  javdbHead.className = "mapping-section-head";
  javdbHead.innerHTML = "<strong>JavDB 映射</strong><span>保存 actor 页、显示名和别名</span>";
  const javdbGrid = document.createElement("div");
  javdbGrid.className = "mapping-grid";
  javdbGrid.append(
    createMappingField("JavDB actor 页", urlInput),
    createMappingField("显示名", nameInput),
    createMappingField("性别", genderSelect),
    createMappingField("别名 / 曾用名", aliasesInput)
  );
  javdbSection.append(javdbHead, javdbGrid);

  const sourceSection = document.createElement("section");
  sourceSection.className = "mapping-section";
  const sourceHead = document.createElement("div");
  sourceHead.className = "mapping-section-head";
  sourceHead.innerHTML = "<strong>本地来源</strong><span>选择这个人物对应的盘符和文件夹</span>";
  const manualRow = document.createElement("div");
  manualRow.className = "mapping-source-manual";
  const manualInput = document.createElement("input");
  manualInput.type = "text";
  manualInput.placeholder = "例如 O:/[珍藏1]/本庄鈴";
  const addManual = mappingButton("加入候选", "folder-button compact");
  manualRow.append(manualInput, addManual);
  const sourceList = document.createElement("div");
  sourceList.className = "mapping-source-list";
  sourceSection.append(sourceHead, manualRow, sourceList);

  const coverSection = document.createElement("section");
  coverSection.className = "mapping-section mapping-cover-section";
  const coverHead = document.createElement("div");
  coverHead.className = "mapping-section-head";
  coverHead.innerHTML = "<strong>人物封面</strong><span>从作品封面复制，或上传一张图片</span>";
  const coverActions = document.createElement("div");
  coverActions.className = "mapping-cover-actions";
  const chooseCover = mappingButton("选择作品封面", "folder-button compact");
  const uploadCover = mappingButton("上传封面", "folder-button compact");
  const uploadInput = document.createElement("input");
  uploadInput.type = "file";
  uploadInput.accept = "image/*";
  uploadInput.hidden = true;
  const resetCover = mappingButton("恢复默认", "folder-button compact");
  coverActions.append(chooseCover, uploadCover, resetCover, uploadInput);
  const currentCover = document.createElement("div");
  currentCover.className = "mapping-cover-current";
  coverSection.append(coverHead, currentCover, coverActions);

  const footer = document.createElement("footer");
  footer.className = "mapping-modal-footer";
  const status = document.createElement("span");
  status.className = "mapping-status";
  status.setAttribute("role", "status");
  status.setAttribute("aria-live", "polite");
  const syncLocal = mappingButton("扫描本地并同步表单");
  const refreshJavdb = mappingButton("访问 JavDB 更新片单");
  const refreshAllJavdb = mappingButton("全量扫描当前人物");
  const save = mappingButton("保存映射");
  footer.append(status, syncLocal, refreshJavdb, refreshAllJavdb, save);

  content.append(javdbSection, coverSection, sourceSection);
  modal.append(header, content, footer);
  overlay.append(modal);
  document.body.append(overlay);

  let manualSourcePaths = [];
  let modalPerson = person;
  let coverCandidateWorks = [];
  let coverCandidatesLoaded = false;
  let coverCandidatesController = null;
  let coverPickerOverlay = null;
  let coverPickerGrid = null;
  let coverPickerStatus = null;
  let folderOperationOverlay = null;

  const closeModal = () => {
    lifecycle.abort();
    coverCandidatesController?.abort();
    folderOperationOverlay?.remove();
    folderOperationOverlay = null;
    coverPickerOverlay?.remove();
    coverPickerOverlay = null;
    coverPickerGrid = null;
    coverPickerStatus = null;
    overlay.remove();
    if (activeMapping === owner) activeMapping = null;
  };
  owner.close = closeModal;
  activeMapping = owner;
  const isCurrent = () => activeMapping === owner && !lifecycle.signal.aborted && overlay.isConnected
    && state.activeView === "people" && String(state.selectedPersonId || state.selectedPerson?.id || "") === owner.personId;

  async function modalApi(path, options = {}) {
    const stale = () => Object.assign(new Error("人物资料编辑器已经关闭或切换"), { name: "AbortError" });
    if (!isCurrent()) throw stale();
    const reading = ["GET", "HEAD"].includes(String(options.method || "GET").toUpperCase());
    const controller = reading ? new AbortController() : null;
    const abort = () => controller?.abort();
    if (controller) {
      lifecycle.signal.addEventListener("abort", abort, { once: true });
      options.signal?.addEventListener("abort", abort, { once: true });
      if (options.signal?.aborted) abort();
    }
    try {
      const data = await api(path, controller ? { ...options, signal: controller.signal } : options);
      if (!isCurrent()) throw stale();
      return data;
    } catch (error) {
      if (!isCurrent()) throw stale();
      throw error;
    } finally {
      lifecycle.signal.removeEventListener("abort", abort);
      options.signal?.removeEventListener("abort", abort);
    }
  }
  close.addEventListener("click", closeModal);

  function applyProfileFields(profile = modalPerson.actorProfile || {}) {
    const javdbUrls = profile.javdbUrls?.length ? profile.javdbUrls : [profile.javdbUrl];
    urlInput.value = javdbUrls.filter(Boolean).join("\n");
    nameInput.value = profile.displayName || modalPerson.name || person.name || "";
    genderSelect.value = profile.gender || modalPerson.gender || "unknown";
    aliasesInput.value = mappingAliasValues(modalPerson, profile).join("\n");
  }

  async function loadMapping(options = {}) {
    status.textContent = "正在同步映射";
    const query = manualSourcePaths.map((sourcePath) => `sourcePath=${encodeURIComponent(sourcePath)}`).join("&");
    const data = await modalApi(`/api/admin/person-mapping/${encodeURIComponent(modalPerson.id)}${query ? `?${query}` : ""}`);
    modalPerson = data.person || modalPerson;
    if (options.syncProfileFields) applyProfileFields(modalPerson.actorProfile || {});
    renderCurrentCover();
    renderSourceCandidates(data.sourceCandidates || []);
    status.textContent = "映射已同步";
  }

  function sourcePathParts(sourcePath) {
    const normalized = String(sourcePath || "").replaceAll("\\", "/").replace(/\/+$/, "");
    const separator = normalized.lastIndexOf("/");
    return {
      folderName: separator >= 0 ? normalized.slice(separator + 1) : normalized,
      parentPath: separator >= 0 ? normalized.slice(0, separator) : ""
    };
  }

  async function openFolderMutationDialog({ mode, sourcePath, targetPath = "" }) {
    if (!isCurrent()) return;
    if (folderOperationOverlay) return;
    const actionOverlay = document.createElement("div");
    actionOverlay.className = "mapping-cover-picker-backdrop";
    actionOverlay.setAttribute("role", "presentation");

    const dialog = document.createElement("section");
    dialog.className = "mapping-folder-operation-modal";
    dialog.setAttribute("role", "dialog");
    dialog.setAttribute("aria-modal", "true");
    dialog.setAttribute("aria-label", mode === "rename" ? "重命名人物文件夹" : "重新关联人物文件夹");

    const actionHeader = document.createElement("header");
    actionHeader.className = "mapping-modal-header";
    const actionHeading = document.createElement("div");
    const actionTitle = document.createElement("h3");
    actionTitle.textContent = mode === "rename" ? "重命名本地文件夹" : "重新关联已有文件夹";
    const actionSubtitle = document.createElement("p");
    actionSubtitle.textContent = mode === "rename"
      ? "文件夹和数据库路径会一起更新"
      : "用于已经在资源管理器中改名或移动的目录";
    actionHeading.append(actionTitle, actionSubtitle);
    const actionClose = mappingButton("关闭", "folder-button compact");
    actionHeader.append(actionHeading, actionClose);

    const actionBody = document.createElement("div");
    actionBody.className = "mapping-folder-operation-body";
    const currentLabel = document.createElement("span");
    currentLabel.className = "mapping-folder-operation-label";
    currentLabel.textContent = "当前登记路径";
    const currentPath = document.createElement("code");
    currentPath.className = "mapping-folder-operation-path";
    currentPath.textContent = sourcePath;

    const input = document.createElement("input");
    input.type = "text";
    if (mode === "rename") {
      input.value = sourcePathParts(sourcePath).folderName;
      input.placeholder = "新的文件夹名称";
    } else {
      input.value = targetPath;
      input.placeholder = "例如 G:/長谷川栞";
    }
    const field = createMappingField(mode === "rename" ? "新文件夹名称" : "现有文件夹完整路径", input);
    const note = document.createElement("p");
    note.className = "mapping-folder-operation-note";
    note.textContent = mode === "rename"
      ? "只修改文件夹名，不改变人物显示名；目标目录必须不存在。"
      : "此操作仅更新资料库路径。系统会核对已登记视频及有记录的文件大小。";
    const actionStatus = document.createElement("p");
    actionStatus.className = "mapping-status";
    actionBody.append(currentLabel, currentPath, field, note, actionStatus);

    const actionFooter = document.createElement("footer");
    actionFooter.className = "mapping-modal-footer";
    const cancel = mappingButton("取消");
    const confirm = mappingButton(mode === "rename" ? "确认重命名" : "确认重新关联");
    actionFooter.append(cancel, confirm);
    dialog.append(actionHeader, actionBody, actionFooter);
    actionOverlay.append(dialog);
    document.body.append(actionOverlay);
    folderOperationOverlay = actionOverlay;

    const closeAction = () => {
      actionOverlay.remove();
      if (folderOperationOverlay === actionOverlay) folderOperationOverlay = null;
    };
    actionClose.addEventListener("click", closeAction);
    cancel.addEventListener("click", closeAction);
    confirm.addEventListener("click", async () => {
      if (!isCurrent() || folderOperationOverlay !== actionOverlay || !actionOverlay.isConnected) return;
      const value = input.value.trim();
      if (!value) {
        actionStatus.textContent = mode === "rename" ? "请输入新文件夹名称" : "请输入现有文件夹路径";
        return;
      }
      setButtonBusy(confirm, true, mode === "rename" ? "正在重命名" : "正在关联");
      actionStatus.textContent = mode === "rename" ? "正在更新文件夹和数据库路径" : "正在核对并更新数据库路径";
      try {
        const endpoint = mode === "rename" ? "/api/admin/person-folder/rename" : "/api/admin/person-folder/relink";
        const body = mode === "rename"
          ? { personId: modalPerson.id, sourcePath, folderName: value }
          : { personId: modalPerson.id, sourcePath, targetPath: value };
        const data = await modalApi(endpoint, { method: "POST", body });
        modalPerson = data.person || modalPerson;
        manualSourcePaths = [data.newPath, ...manualSourcePaths]
          .filter(Boolean)
          .filter((item, index, items) => items.findIndex((candidate) => normalizeSourcePath(candidate) === normalizeSourcePath(item)) === index);
        closeAction();
        await selectPerson(modalPerson.id, { resetFilter: false, replaceRoute: true, reusePrefetch: false });
        await loadMapping({ syncProfileFields: true });
        status.textContent = mode === "rename" ? "文件夹已重命名并同步" : "本地文件夹已重新关联";
      } catch (error) {
        const operationId = error.payload?.operationId || "";
        actionStatus.textContent = operationId
          ? `${error.message || "操作失败"}（操作 ${operationId}）`
          : error.message || "操作失败";
      } finally {
        setButtonBusy(confirm, false);
      }
    });
    input.focus();
    if (mode === "rename") input.select();
  }

  async function loadCoverCandidates() {
    if (!coverPickerGrid) return;
    const pickerGrid = coverPickerGrid;
    coverCandidatesController?.abort();
    const controller = new AbortController();
    coverCandidatesController = controller;
    coverPickerGrid.innerHTML = `<div class="mapping-source-empty">正在读取作品封面</div>`;
    if (coverPickerStatus) coverPickerStatus.textContent = "正在读取作品封面";
    try {
      const params = new URLSearchParams({
        limit: "120",
        sort: "releaseDesc",
        filter: "all"
      });
      const data = await modalApi(`/api/people/${encodeURIComponent(modalPerson.id)}?${params}`, { signal: controller.signal });
      if (coverPickerGrid !== pickerGrid) return;
      coverCandidateWorks = (data.works || []).filter((work) => workCoverUrl(work));
      if (data.person) modalPerson = { ...modalPerson, ...data.person };
      coverCandidatesLoaded = true;
      if (coverPickerStatus) coverPickerStatus.textContent = `${formatNumber(coverCandidateWorks.length)} 张可选封面`;
      renderCoverPicker();
    } catch (error) {
      if (!isCurrent() || coverPickerGrid !== pickerGrid) return;
      coverPickerGrid.innerHTML = "";
      const empty = document.createElement("div");
      empty.className = "mapping-source-empty";
      empty.textContent = error.message || "封面候选读取失败";
      coverPickerGrid.append(empty);
      if (coverPickerStatus) coverPickerStatus.textContent = "封面候选读取失败";
    } finally {
      if (coverCandidatesController === controller) coverCandidatesController = null;
    }
  }

  function renderCoverPicker() {
    renderCurrentCover();
    if (!coverPickerGrid) return;
    coverPickerGrid.innerHTML = "";
    if (!coverCandidateWorks.length) {
      const empty = document.createElement("div");
      empty.className = "mapping-source-empty";
      empty.textContent = "当前人物还没有可用作品封面。";
      coverPickerGrid.append(empty);
      return;
    }

    for (const work of coverCandidateWorks) {
      const selected = modalPerson.manualCoverWorkId === work.id;
      const item = document.createElement("button");
      item.type = "button";
      item.className = `mapping-cover-option${selected ? " selected" : ""}`;
      item.title = selected ? "当前人物封面" : `设为人物封面：${work.title}`;
      item.setAttribute("aria-label", item.title);
      item.disabled = selected;

      const thumb = document.createElement("span");
      thumb.className = "mapping-cover-thumb";
      const img = document.createElement("img");
      img.alt = "";
      img.loading = "lazy";
      img.decoding = "async";
      img.src = workCoverUrl(work);
      thumb.append(img);

      const text = document.createElement("span");
      text.className = "mapping-cover-option-title";
      text.textContent = work.title || work.directoryName || work.id;

      const meta = document.createElement("span");
      meta.className = "mapping-cover-option-meta";
      meta.textContent = selected ? "当前封面" : formatLibraryPath(work.relativePath || "");

      item.append(thumb, text, meta);
      if (!selected) item.addEventListener("click", () => setPersonCover({ workId: work.id, button: item }));
      coverPickerGrid.append(item);
    }
  }

  async function openCoverPicker() {
    if (!isCurrent()) return;
    if (coverPickerOverlay) return;
    coverPickerOverlay = document.createElement("div");
    coverPickerOverlay.className = "mapping-cover-picker-backdrop";
    coverPickerOverlay.setAttribute("role", "presentation");

    const picker = document.createElement("section");
    picker.className = "mapping-cover-picker-modal";
    picker.setAttribute("role", "dialog");
    picker.setAttribute("aria-modal", "true");
    picker.setAttribute("aria-label", "选择人物封面");

    const pickerHeader = document.createElement("header");
    pickerHeader.className = "mapping-modal-header";
    const pickerTitle = document.createElement("div");
    const heading = document.createElement("h3");
    heading.textContent = "选择人物封面";
    const subtitle = document.createElement("p");
    subtitle.textContent = modalPerson.actorProfile?.displayName || modalPerson.name;
    pickerTitle.append(heading, subtitle);
    const pickerClose = mappingButton("关闭", "folder-button compact");
    pickerHeader.append(pickerTitle, pickerClose);

    coverPickerStatus = document.createElement("div");
    coverPickerStatus.className = "mapping-cover-picker-status";
    coverPickerStatus.textContent = coverCandidatesLoaded ? `${formatNumber(coverCandidateWorks.length)} 张可选封面` : "准备读取作品封面";

    coverPickerGrid = document.createElement("div");
    coverPickerGrid.className = "mapping-cover-grid";

    picker.append(pickerHeader, coverPickerStatus, coverPickerGrid);
    coverPickerOverlay.append(picker);
    document.body.append(coverPickerOverlay);

    const closePicker = () => {
      coverCandidatesController?.abort();
      coverCandidatesController = null;
      coverPickerOverlay?.remove();
      coverPickerOverlay = null;
      coverPickerGrid = null;
      coverPickerStatus = null;
    };
    pickerClose.addEventListener("click", closePicker);
    coverPickerOverlay.addEventListener("click", (event) => {
      if (event.target === coverPickerOverlay) closePicker();
    });

    if (coverCandidatesLoaded) renderCoverPicker();
    else await loadCoverCandidates();
  }

  function renderCurrentCover() {
    currentCover.innerHTML = "";
    const avatarUrl = modalPerson.avatarUrl || modalPerson.actorProfile?.avatarUrl || coverUrl(modalPerson.coverId);
    const preview = document.createElement("div");
    preview.className = "mapping-cover-current-preview";
    if (avatarUrl) {
      const img = document.createElement("img");
      img.alt = "";
      img.src = avatarUrl;
      preview.append(img);
    } else {
      preview.classList.add("empty");
      preview.textContent = (modalPerson.actorProfile?.displayName || modalPerson.name || "").slice(0, 2);
    }
    const copy = document.createElement("div");
    copy.className = "mapping-cover-current-copy";
    const title = document.createElement("strong");
    title.textContent = modalPerson.manualCoverWorkId ? "手动作品封面" : modalPerson.avatarImage?.source === "manual_upload" ? "手动上传封面" : modalPerson.avatarImage?.source === "actor_profiles" ? "JavDB 头像" : "默认封面";
    const source = document.createElement("span");
    source.textContent = modalPerson.manualCoverWorkId
      ? coverCandidateWorks.find((work) => work.id === modalPerson.manualCoverWorkId)?.title || modalPerson.manualCoverWorkId
      : modalPerson.avatarImage?.sourceAvatarUrl || "按现有资料自动选择";
    copy.append(title, source);
    currentCover.append(preview, copy);
  }

  async function setPersonCover(options = {}) {
    const { workId = "", imageBase64 = "", imageMime = "", fileName = "", button = null } = options;
    if (!isCurrent() || (button && !button.isConnected)) return;
    setButtonBusy(button, true, workId ? "设置中" : imageBase64 ? "上传中" : "恢复中");
    status.textContent = workId ? "正在复制作品封面" : imageBase64 ? "正在上传封面" : "正在恢复默认封面";
    try {
      const body = imageBase64 ? { imageBase64, imageMime, fileName } : { workId };
      const data = await modalApi(`/api/people/${encodeURIComponent(modalPerson.id)}/cover`, {
        method: "PUT",
        body
      });
      applyPersonCoverState(data.person);
      status.textContent = workId || imageBase64 ? "人物封面已更新" : "已恢复默认封面";
      renderCurrentCover();
      if (coverPickerGrid) renderCoverPicker();
    } catch (error) {
      status.textContent = error.message || "封面设置失败";
    } finally {
      setButtonBusy(button, false);
    }
  }

  function applyPersonCoverState(personData) {
    if (!personData) return;
    modalPerson = {
      ...modalPerson,
      ...personData,
      actorMovieCount: personData.actorMovieCount ?? modalPerson.actorMovieCount ?? null,
      missingLocalWorkCount: personData.missingLocalWorkCount ?? modalPerson.missingLocalWorkCount ?? null
    };
    state.people = state.people.map((item) => (item.id === modalPerson.id ? { ...item, ...modalPerson } : item));
    if (state.selectedPerson?.id === modalPerson.id) {
      state.selectedPerson = { ...state.selectedPerson, ...modalPerson };
      renderPersonProfile(state.selectedPerson);
    }
    if (state.activeView === "people" && !state.selectedPersonId) renderPeople();
  }

  function readImageFileAsDataUrl(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.addEventListener("load", () => resolve(String(reader.result || "")));
      reader.addEventListener("error", () => reject(reader.error || new Error("图片读取失败")));
      reader.readAsDataURL(file);
    });
  }

  function renderSourceCandidates(candidates) {
    sourceList.innerHTML = "";
    const visibleCandidates = candidates.filter((candidate) => candidate.selected || manualSourcePaths.some((item) => normalizeSourcePath(item) === normalizeSourcePath(candidate.sourcePath)));
    const missingSelectedCandidate = candidates.find((candidate) => candidate.selected && !candidate.exists);
    if (!visibleCandidates.length) {
      const empty = document.createElement("div");
      empty.className = "mapping-source-empty";
      empty.textContent = "未选择本地来源。需要时在上方手动添加路径。";
      sourceList.append(empty);
      return;
    }

    for (const candidate of visibleCandidates) {
      const manualCandidate = manualSourcePaths.some((item) => normalizeSourcePath(item) === normalizeSourcePath(candidate.sourcePath));
      const row = document.createElement("div");
      row.className = `mapping-source-row${candidate.exists ? "" : " missing"}`;
      const selector = document.createElement("label");
      selector.className = "mapping-source-selector";
      const checkbox = document.createElement("input");
      checkbox.type = "checkbox";
      checkbox.dataset.sourcePath = candidate.sourcePath;
      checkbox.checked = Boolean((candidate.selected || manualCandidate) && candidate.exists);
      checkbox.disabled = !candidate.exists;
      const main = document.createElement("span");
      main.className = "mapping-source-main";
      main.textContent = candidate.sourcePath;
      selector.append(checkbox, main);
      const meta = document.createElement("span");
      meta.className = "mapping-source-meta";
      meta.textContent = `${candidate.root || "资料库"} · ${candidate.exists ? "已存在" : "未找到"}`;
      const actions = document.createElement("span");
      actions.className = "mapping-source-actions";
      if (candidate.selected && candidate.exists) {
        const rename = mappingButton("重命名", "folder-button compact");
        rename.addEventListener("click", () => openFolderMutationDialog({ mode: "rename", sourcePath: candidate.sourcePath }));
        actions.append(rename);
      } else if (candidate.selected && !candidate.exists) {
        const relink = mappingButton("重新关联", "folder-button compact");
        relink.addEventListener("click", () => openFolderMutationDialog({ mode: "relink", sourcePath: candidate.sourcePath }));
        actions.append(relink);
      } else if (manualCandidate && candidate.exists && missingSelectedCandidate) {
        const relinkHere = mappingButton("关联到这里", "folder-button compact");
        relinkHere.addEventListener("click", () => openFolderMutationDialog({
          mode: "relink",
          sourcePath: missingSelectedCandidate.sourcePath,
          targetPath: candidate.sourcePath
        }));
        actions.append(relinkHere);
      }
      row.append(selector, meta, actions);
      sourceList.append(row);
    }
  }

  addManual.addEventListener("click", async () => {
    if (!isCurrent()) return;
    const value = manualInput.value.trim();
    if (!value) return;
    if (!manualSourcePaths.some((item) => normalizeSourcePath(item) === normalizeSourcePath(value))) {
      manualSourcePaths.push(value);
    }
    manualInput.value = "";
    try {
      await loadMapping();
    } catch (error) {
      status.textContent = error.message || "加入候选失败";
    }
  });

  uploadCover.addEventListener("click", () => {
    if (!isCurrent()) return;
    uploadInput.value = "";
    uploadInput.click();
  });

  chooseCover.addEventListener("click", () => {
    openCoverPicker().catch((error) => {
      status.textContent = error.message || "封面选择器打开失败";
    });
  });

  uploadInput.addEventListener("change", async () => {
    if (!isCurrent()) return;
    const file = uploadInput.files?.[0];
    if (!file) return;
    if (!file.type.startsWith("image/")) {
      status.textContent = "请选择图片文件";
      return;
    }
    try {
      const dataUrl = await readImageFileAsDataUrl(file);
      const imageBase64 = dataUrl.replace(/^data:image\/[a-z0-9.+-]+;base64,/i, "");
      await setPersonCover({
        imageBase64,
        imageMime: file.type,
        fileName: file.name,
        button: uploadCover
      });
    } catch (error) {
      status.textContent = error.message || "上传失败";
    }
  });

  resetCover.addEventListener("click", () => setPersonCover({ workId: "", button: resetCover }));

  save.addEventListener("click", async () => {
    await saveActorProfileMapping(modalPerson, {
      requestApi: modalApi,
      isCurrent,
      javdbUrl: urlInput.value,
      displayName: nameInput.value,
      gender: genderSelect.value,
      aliases: linesFromTextarea(aliasesInput.value),
      button: save,
      status
    });
  });

  syncLocal.addEventListener("click", async () => {
    if (!isCurrent()) return;
    setButtonBusy(syncLocal, true, "扫描中");
    status.textContent = "正在扫描选中的本地来源";
    try {
      const sourcePaths = selectedSourcePaths(sourceList);
      const data = await modalApi(`/api/admin/rescan-person?limit=1&sort=releaseDesc`, {
        method: "POST",
        body: { personId: modalPerson.id, sourcePaths }
      });
      modalPerson = data.person || modalPerson;
      await selectPerson(modalPerson.id, { resetFilter: false });
      await loadMapping({ syncProfileFields: true });
      status.textContent = `本地已同步：${formatNumber(modalPerson.workCount)} 部${data.bindingWarnings?.length ? ` · ${data.bindingWarnings.length} 个目录关联待确认，已保留原记录` : ""}`;
    } catch (error) {
      status.textContent = error.message || "扫描失败";
    } finally {
      setButtonBusy(syncLocal, false);
    }
  });

  refreshJavdb.addEventListener("click", async () => {
    if (!isCurrent()) return;
    setButtonBusy(refreshJavdb, true, "访问中");
    urlInput.value = normalizeActorMappingInput(urlInput.value);
    status.textContent = "正在保存映射，随后启动片单更新";
    try {
      await saveActorProfileMapping(modalPerson, {
        requestApi: modalApi,
        isCurrent,
        javdbUrl: urlInput.value,
        displayName: nameInput.value,
        gender: genderSelect.value,
        aliases: linesFromTextarea(aliasesInput.value),
        status: null,
        mergePrompt: false,
        throwOnError: true
      });
      const data = await modalApi("/api/admin/refresh-actor-movies", {
        method: "POST",
        body: { personId: modalPerson.id, sleep: 1, maxPages: 1 }
      });
      status.textContent = `JavDB 任务已启动：${data.task?.id || ""} · 如弹出安全验证请手动确认`;
      await waitForAdminTask(data.task?.id, status, modalApi);
      await selectPerson(modalPerson.id, { resetFilter: false, reusePrefetch: false });
      await loadMapping({ syncProfileFields: true });
      status.textContent = "JavDB 人物资料、片单和本地文件已同步";
    } catch (error) {
      status.textContent = error.message || "JavDB 更新失败";
    } finally {
      setButtonBusy(refreshJavdb, false);
    }
  });

  refreshAllJavdb.addEventListener("click", async () => {
    if (!isCurrent()) return;
    setButtonBusy(refreshAllJavdb, true, "扫描中");
    urlInput.value = normalizeActorMappingInput(urlInput.value);
    status.textContent = "正在保存映射，随后启动当前人物全量扫描";
    try {
      await saveActorProfileMapping(modalPerson, {
        requestApi: modalApi,
        isCurrent,
        javdbUrl: urlInput.value,
        displayName: nameInput.value,
        gender: genderSelect.value,
        aliases: linesFromTextarea(aliasesInput.value),
        status: null,
        mergePrompt: false,
        throwOnError: true
      });
      const data = await modalApi("/api/admin/refresh-actor-movies", {
        method: "POST",
        body: { personId: modalPerson.id, sleep: 1, maxPages: 0 }
      });
      status.textContent = `当前人物全量任务已启动：${data.task?.id || ""} · 如弹出安全验证请手动确认`;
      await waitForAdminTask(data.task?.id, status, modalApi);
      await selectPerson(modalPerson.id, { resetFilter: false, reusePrefetch: false });
      await loadMapping({ syncProfileFields: true });
      status.textContent = "当前人物全量 JavDB 扫描和本地文件同步已完成";
    } catch (error) {
      status.textContent = error.message || "当前人物全量扫描失败";
    } finally {
      setButtonBusy(refreshAllJavdb, false);
    }
  });

  try {
    await loadMapping({ syncProfileFields: true });
    renderCurrentCover();
  } catch (error) {
    status.textContent = error.message || "映射读取失败";
  }

  window.setTimeout(() => { if (isCurrent()) urlInput.focus(); }, 0);
}

async function waitForAdminTask(taskId, status, requestApi = api) {
  if (!taskId) throw new Error("未取得片单更新任务，请重新点击更新");
  for (let index = 0; index < 420; index += 1) {
    await new Promise((resolve) => window.setTimeout(resolve, 1000));
    const data = await requestApi("/api/admin/tasks");
    const task = (data.tasks || []).find((item) => item.id === taskId);
    if (!task) continue;
    status.textContent = `JavDB ${task.status}${task.logs?.length ? ` · ${task.logs.at(-1)}` : ""}`;
    if (task.status === "done") return;
    if (task.status === "error" || task.status === "stopped") {
      const detail = task.status === "error"
        ? task.logs?.findLast((line) => /^(ERROR|BLOCKED|FATAL)\s/.test(line))
        : "";
      throw new Error(detail || task.logs?.at(-1) || "JavDB 更新失败");
    }
  }
  throw new Error("JavDB 更新还在运行，请稍后刷新查看");
}

function updatePersonActorProfile(personId, profile) {
  state.people = state.people.map((person) => (person.id === personId ? { ...person, actorProfile: profile } : person));
  if (state.selectedPerson?.id === personId) {
    state.selectedPerson = { ...state.selectedPerson, actorProfile: profile, actorMovieCount: 0, missingLocalWorkCount: 0 };
  }
  renderPeople();
}

function updateIndexedPersonSnapshot(person) {
  if (!person?.id) return;
  state.people = state.people.map((item) => (
    String(item.id) === String(person.id) ? { ...item, ...person } : item
  ));
  if (state.selectedPerson && String(state.selectedPerson.id) === String(person.id)) {
    state.selectedPerson = { ...state.selectedPerson, ...person };
  }
}

async function refreshPersonLocal(person, button) {
  const scope = state.peopleScope || "main";
  let navigationIntent = getNavigationIntent();
  const isCurrent = () => state.activeView === "people" && String(state.selectedPersonId) === String(person.id)
    && (state.peopleScope || "main") === scope && navigationIntent === getNavigationIntent();
  if (!button.isConnected || !isCurrent()) return;
  setButtonBusy(button, true, "刷新中");
  try {
    const data = await api("/api/admin/rescan-person?limit=1&sort=releaseDesc", {
      method: "POST",
      body: { personId: person.id }
    });
    if ((state.peopleScope || "main") === scope) updateIndexedPersonSnapshot(data.person);
    if (!isCurrent()) {
      invalidatePersonDetailPrefetches(person.id);
      return;
    }
    const refreshing = selectPerson(person.id, {
      resetFilter: false,
      replaceRoute: true,
      reusePrefetch: false
    });
    navigationIntent = getNavigationIntent();
    await refreshing;
    if (!isCurrent()) return;

    const removedCount = Math.max(0, Number(data.removedWorkCount ?? data.removedLocalWorkCount ?? 0));
    const warningCount = data.bindingWarnings?.length || 0;
    const nextButton = els.personProfile?.querySelector("[data-person-local-refresh]");
    if (!nextButton) return;
    nextButton.textContent = warningCount ? `关联待确认 ${formatNumber(warningCount)}` : removedCount
      ? `已转未下载 ${formatNumber(removedCount)}`
      : "已刷新";
    nextButton.title = warningCount ? data.bindingWarnings.map((warning) => warning.message).join("\n") : removedCount
      ? `已发现 ${formatNumber(removedCount)} 条本地记录失效，并标记为未下载`
      : "本地文件与人物记录一致";
    window.setTimeout(() => {
      if (!nextButton.isConnected) return;
      nextButton.textContent = "刷新本地";
      nextButton.title = "重新扫描这个人物的本地文件，并把已经删除的作品标记为未下载";
    }, 1800);
  } catch (error) {
    if (!isCurrent() || error?.code === "ACCOUNT_CHANGED") return;
    setButtonBusy(button, false);
    button.textContent = "刷新失败";
    button.title = error.message || "刷新本地文件失败";
    window.setTimeout(() => {
      if (!button.isConnected) return;
      button.textContent = "刷新本地";
      button.title = "重新扫描这个人物的本地文件，并把已经删除的作品标记为未下载";
    }, 2200);
  } finally {
    if (button.isConnected && button.disabled) setButtonBusy(button, false);
  }
}

function canOfferEmptyPersonCleanup(person) {
  return canManageWebLibrary()
    && !person?.detailPending
    && Number(person?.workCount || 0) === 0
    && Number(person?.videoCount || 0) === 0
    && Number(person?.actorMovieCount || 0) === 0
    && Number(person?.missingLocalWorkCount || 0) === 0;
}

async function cleanupEmptyPerson(person, button) {
  const personId = String(person.id);
  const scope = state.peopleScope || "main";
  const navigationIntent = getNavigationIntent();
  const inScope = () => (state.peopleScope || "main") === scope;
  const showsPerson = () => inScope() && state.activeView === "people" && String(state.selectedPersonId) === personId;
  const ownsPreview = () => showsPerson() && button.isConnected && navigationIntent === getNavigationIntent();
  if (!ownsPreview()) return;
  setButtonBusy(button, true, "检查中");
  try {
    const endpoint = `/api/people/${encodeURIComponent(personId)}/empty-cleanup`;
    const preview = await api(endpoint, { method: "POST", body: { preview: true } });
    if (!ownsPreview()) return;
    if (!preview.eligible || !preview.confirmationToken) {
      throw new Error(preview.blockers?.[0]?.message || "这个人物当前不能清理");
    }

    const sourceSummary = (preview.sourcePaths || []).map(formatLibraryPath).join("\n");
    const confirmed = window.confirm(
      `“${preview.person?.name || person.name}”没有作品或外部资料，登记目录已经不存在。\n\n`
      + `${sourceSummary ? `${sourceSummary}\n\n` : ""}`
      + "清理只会删除人物及目录绑定的数据库元数据，不会删除任何文件。是否继续？"
    );
    if (!confirmed || !ownsPreview()) return;

    button.textContent = "清理中";
    await api(endpoint, {
      method: "POST",
      body: { confirmationToken: preview.confirmationToken }
    });
    invalidatePersonDetailPrefetches(personId);
    // A requested scope can change before its library replaces the loaded index.
    const loadedScope = state.library?.scope || state.peopleScope || "main";
    if (loadedScope !== scope) return;
    const remaining = state.people.filter((item) => String(item.id) !== personId);
    const removedFromIndex = remaining.length !== state.people.length;
    if (removedFromIndex) state.people = remaining;
    if (showsPerson()) showPeopleIndex({ replaceRoute: true, restoreScroll: true });
    else if (removedFromIndex && inScope() && state.activeView === "people" && !state.selectedPersonId) renderPeople();
  } catch (error) {
    if (!ownsPreview() || error?.code === "ACCOUNT_CHANGED") return;
    setButtonBusy(button, false);
    button.title = error.message || "清理空人物失败";
    button.textContent = "清理失败";
    window.setTimeout(() => {
      if (!button.isConnected) return;
      button.textContent = "清理空人物";
    }, 2200);
  } finally {
    if (button.isConnected && button.disabled) setButtonBusy(button, false);
  }
}

function createPersonProfileActions(person) {
  if (!canManageWebLibrary()) return null;
  const paths = uniqueSourcePaths(person);

  const actions = document.createElement("div");
  actions.className = "person-profile-actions";

  const edit = document.createElement("button");
  edit.type = "button";
  edit.className = "folder-button";
  edit.textContent = person.actorProfile?.javdbUrl ? "编辑映射" : "配置资料页";
  edit.addEventListener("click", () => openActorMappingModal(person));
  actions.append(edit);

  if (person?.id) {
    const refreshButton = document.createElement("button");
    refreshButton.type = "button";
    refreshButton.className = "folder-button";
    refreshButton.dataset.personLocalRefresh = "";
    refreshButton.textContent = "刷新本地";
    refreshButton.title = "重新扫描这个人物的本地文件，并把已经删除的作品标记为未下载";
    refreshButton.addEventListener("click", () => refreshPersonLocal(person, refreshButton));
    actions.append(refreshButton);
    if (paths.length && !person.detailPending) {
      const organize = document.createElement("button");
      organize.type = "button";
      organize.className = "folder-button";
      organize.textContent = "重新整理";
      organize.title = "按番号整理本地目录，重新下载封面并用数据库资料重写 info";
      organize.addEventListener("click", () => openPersonOrganizationDialog({
        person, button: organize, api,
        isCurrent: () => String(state.selectedPerson?.id) === String(person.id),
        refreshPerson: () => selectPerson(person.id, { resetFilter: false, replaceRoute: true, reusePrefetch: false })
      }));
      actions.append(organize);
    }
  }

  if (canOfferEmptyPersonCleanup(person)) {
    const cleanupButton = document.createElement("button");
    cleanupButton.type = "button";
    cleanupButton.className = "folder-button";
    cleanupButton.textContent = "清理空人物";
    cleanupButton.title = "仅在没有作品、外部资料且登记目录已不存在时清理人物元数据";
    cleanupButton.addEventListener("click", () => cleanupEmptyPerson(person, cleanupButton));
    actions.append(cleanupButton);
  }

  if (isTrustedNetworkFeatureAvailable()) {
    for (const sourcePath of paths) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "folder-button";
      button.textContent = sourceButtonLabel(sourcePath);
      button.title = formatLibraryPath(sourcePath);
      button.addEventListener("click", () => openLocalFolder(sourcePath, button));
      actions.append(button);
    }
  }

  return actions;
}

async function openLocalFolder(sourcePath, button) {
  const originalText = button.textContent;
  button.disabled = true;
  button.textContent = "打开中";

  try {
    await api("/api/open-folder", { method: "POST", body: { sourcePath } });
    button.textContent = "已打开";
    window.setTimeout(() => {
      button.textContent = originalText;
      button.disabled = false;
    }, 1200);
  } catch (error) {
    button.textContent = "打开失败";
    button.title = error.message || "打开失败";
    window.setTimeout(() => {
      button.textContent = originalText;
      button.disabled = false;
      button.title = formatLibraryPath(sourcePath);
    }, 2000);
  }
}

function createProfileSummary(person, profile) {
  const item = document.createElement("div");
  item.className = "person-profile-summary";
  if (person.detailPending) {
    item.textContent = "正在加载详情";
    return item;
  }
  const metrics = [
    ["视频文件", person.videoCount, "个", "同一作品可能包含多个视频文件"]
  ];
  if (state.personWorksFacets?.playable !== undefined) {
    metrics.push(["可播放作品", state.personWorksFacets.playable, "部", "至少有一个支持播放的视频文件的作品；未应用当前筛选"]);
  }
  if (person.missingLocalWorkCount !== undefined) {
    metrics.push(["未下载记录", person.missingLocalWorkCount, "部", "资料库已收录但当前没有本地作品记录；未应用当前筛选"]);
  }
  for (const [label, value, unit, help] of metrics) {
    const metric = document.createElement("span");
    metric.title = help;
    const number = document.createElement("strong");
    number.textContent = `${formatNumber(value || 0)} ${unit}`;
    metric.append(document.createTextNode(`${label} `), number);
    item.append(metric);
  }
  if (person.actorMovieCount !== undefined || profile?.movieCount) {
    const source = document.createElement("span");
    source.className = "person-profile-source-note";
    source.textContent = `来源目录记录 ${formatNumber(person.actorMovieCount ?? profile?.movieCount ?? 0)} 条 · 非完整作品总数`;
    item.append(source);
  }
  return item;
}

  return {
    hide: hidePersonProfile,
    render: renderPersonProfile
  };
}
