import { createIntakeLibrarySearch } from "./intake-library-search.js?v=6";
import { createIntakeJobLookup } from "./intake-job-lookup.js?v=1";
import { jasnaDetails } from "../jasna.js";
import { captureWebAccount, checkWebAccountResponse } from "../../../platform/accounts/session-context.js";
import { forEachIntakeDraftRead, forgetPendingIntakePreparation, forgetPendingIntakeSubmission, intakeDraftJobOwns, intakeDraftPathKey, intakeJobMatchesEntry, mergeIntakeQueueDraft,
  markPendingIntakeSubmissionResponse, readIntakeQueueDraft, readPendingIntakeSubmissions, rememberPendingIntakeSubmission,
  readPendingIntakePreparations, rememberPendingIntakePreparation, restoreIntakeQueueDraft, restoreStandaloneDraftCode, sameIntakeDraftSignature, saveIntakeQueueDraft } from "./intake-queue-draft.js?v=22";

const prefix = "/api/fanhao/file-workflows/intake/";
const metadataBatchLimit = 120;
const videoExtension = /\.(?:mp4|mkv|avi|mov|wmv|flv|m4v|ts|m2ts|webm|mpg|mpeg)$/i;
const subtitleExtension = /\.(?:srt|ass|ssa|vtt)$/i;
const $ = (id) => document.getElementById(id);
const queue = new Map();
const scanInputs = new Map(), scanResults = new Map();
let sourceScanController = new AbortController();
let scanGeneration = 0, scansInFlight = 0, subtitleNavigation = 0;
const dedicatedSubtitle = new URLSearchParams(location.search).get("mode") === "subtitle";
let queueDraft = dedicatedSubtitle ? { entries: [], selected: "" } : readIntakeQueueDraft();
let draftRestore = null;
let draftFailures = [];
let draftPersistenceWarning = "";
const submittingJobs = new Map();
const pendingPreparations = new Map();
let preparationRecovery = null, preparationRecoveryStatus = "";
const librarySearch = createIntakeLibrarySearch({ section: $("librarySearch"), form: $("librarySearchForm"),
  status: $("librarySearchStatus"), results: $("librarySearchResults"), selectVideo: selectLibrarySubtitleVideo,
  catalog: dedicatedSubtitle ? { tools: $("libraryBrowseTools"), sort: $("librarySort"), cardSize: $("libraryCardSize"),
    excludeChinese: $("excludeChineseSubtitles"), excludeVr: $("excludeLibraryVr"), onlyMarkedA: $("libraryOnlyMarkedA"), showFiles: showLibraryFiles,
    onlyUnreviewed: $("libraryOnlyUnreviewed"), onReviewChanged: renderSubtitleReviewMark,
    onSelectionStart: () => { subtitleNavigation++; },
    more: $("libraryLoadMore"), loadStatus: $("libraryLoadStatus"), retry: $("retryLibraryLoad"),
    resume: $("resumeLibraryBrowse"), restart: $("restartLibraryBrowse"), resumeTools: $("libraryResumeTools"), resumeStatus: $("libraryResumeStatus"),
    people: { input: $("libraryPeopleQuery"), status: $("libraryPeopleStatus"), list: $("libraryPeopleList"), retry: $("retryLibraryPeople") } } : null });
const actionLabels = { replace: "替换馆藏视频", keep: "两份都保留", new: "新番号入库", discard: "丢弃源视频", discardBoth: "两份都删除", discardLibraryVideo: "删除此文件", mark: "馆藏标记重命名" };
const actionLabel = (job) => job.action === "discard" && job.package ? "丢弃下载包" : actionLabels[job.action];
const isDiscard = (action) => action === "discard" || action === "discardBoth" || action === "discardLibraryVideo";
const markFields = [["markLtx", "ltx", "ltx"], ["markU", "u", "uncensored"], ["markC", "c", "subtitled"]];
const stateLabels = { prepared: "待确认", queued: "排队中", working: "迁移中", committed: "已入库 · 待收尾", interrupted: "执行中断", completed: "已完成", blocked: "待处理" };
function jobStateLabel(job) {
  if (job.libraryRefresh?.pending) return "文件已处理 · 待刷新馆藏";
  if (job.favoritePending) return "馆藏已刷新 · 待设置 A 标记";
  return job.state === "committed" && job.action === "discard" ? "丢弃已开始 · 待收尾" : stateLabels[job.state];
}
const phaseLabels = { prepare: "准备", copy: "传输文件", verify: "校验", publish: "写入馆藏", cleanup: "清理并刷新馆藏", refresh: "刷新馆藏", delete: "删除" };
const pendingCancellations = new Map();
const submissionRequestTimeout = 15_000;
const mutationReceiptWait = 30_000;
const failedStates = new Set(["committed", "interrupted", "blocked"]);
const activeIntakeHint = "此视频或下载包已有任务在执行队列。";
const activeNewIntakeHint = (code) => `${code} 已有入库任务，完成后可对照馆藏。`;
const recheckSourceHint = "正在核对源视频是否仍在原路径。";
const recheckSourceError = "源视频暂未核实，请重新匹配。";
const changedDraftSourceError = "源视频已改变，请从待核对列表重新选择此视频。";
let selected = "", comparison = null, oldId = null, generation = 0, busyOwner = -1, confirmation = null;
let markReview = null;
const markReviewChanged = "所选馆藏视频已变化，请重新选择后修改标记。";
let personRelinkPending = false;
let jobDialogRevision = 0;
let comparisonRequest, comparisonRead, sourceDetailsRequest;
let comparisonLoading, interruptedComparison;
let batchMetadataAvailable = false, queueMetadataRequest = null, interruptedQueueMetadata = false;
let subtitleReview, advancingSubtitleWork = false;
let automaticSubtitleQueue = Promise.resolve();
let discardReasons = {}, discardPage = 1, discardStatsRead = null;
let subtitleRemoval = false, subtitleCopy = false;
let subtitleLibraryRefresh, subtitleRefreshCheck;
let libraryVideoDeletion = false, libraryFileList;
const pendingLibraryDeletes = new Map();
let jobs = [], known = new Map(), pollTimer = 0, jobsRead = null, doneCount = 0, toastTimer = 0;
let lastListedJobIds = null;
let jobsReadError = "";
let jobsRevision = 0, jobsMutationRevision = 0, jobsReadRevision = 0;
let newestListedJobChangeAt = null;
let jobsPageActive = true, jobsRefreshOnReturn = document.hidden;
const omittedJobReads = new Map();
const mutationReceiptReads = new Map();
const taskRows = new Map(), taskGroups = new Map();
const historyRows = new Map();
let selectedBlockedJob = "", pendingJobLookup;
const jobLookup = createIntakeJobLookup({
  api, actionLabel,
  async locate(id, current) {
    const request = { id, current };
    pendingJobLookup = request;
    jobsRevision++;
    try {
      if (!await refreshJobs()) throw new Error("无法刷新执行队列，请重试。");
      return taskRows.get(id)?.element;
    } finally {
      if (pendingJobLookup === request) pendingJobLookup = null;
    }
  },
  onToggle(open) {
    $("jobs").hidden = open || !$("discardStats").hidden;
    updateHistoryReadStatus();
  }
});
const queueRows = new Map();
let queueEmpty, historyEmpty;
const packageDiscardButtons = new Map();
loadPendingSubmissionReceipts();

function node(tag, text, className) {
  const element = document.createElement(tag);
  if (text !== undefined) element.textContent = text;
  if (className) element.className = className;
  return element;
}

function message(text, error = false) {
  clearTimeout(toastTimer);
  $("notice").textContent = text;
  $("notice").hidden = false;
  $("notice").classList.toggle("error", error);
  if (!error) toastTimer = setTimeout(() => { $("notice").hidden = true; }, 8000);
}

async function api(route, body, signal, onResponse) {
  const url = route.startsWith("/") ? route : prefix + route;
  const account = captureWebAccount();
  const headers = {};
  if (account.owner) headers["X-FanHao-Account-Owner"] = account.owner;
  if (body !== undefined) headers["Content-Type"] = "application/json";
  const response = await fetch(url, body === undefined ? { cache: "no-store", headers, signal }
    : { method: "POST", headers, body: JSON.stringify(body), signal });
  checkWebAccountResponse(response, account);
  onResponse?.(response);
  const data = await response.json().catch((error) => {
    if (response.ok) throw error;
    return {};
  });
  checkWebAccountResponse(response, account);
  if (!response.ok) throw Object.assign(new Error(data.error || "操作失败"), { status: response.status });
  return data;
}

function preparationScope() {
  const { owner, revision } = captureWebAccount();
  return JSON.stringify([owner, revision, dedicatedSubtitle]);
}

async function preparationDigest(signature) {
  if (!crypto.subtle) return "";
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(signature)).catch(() => null);
  return digest ? Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("") : "";
}

function forgetPreparation(scope, key) {
  forgetPendingIntakePreparation(scope, key);
  for (const [signature, attempt] of pendingPreparations) {
    if (attempt.idempotencyKey === key) pendingPreparations.delete(signature);
  }
}

function readRecoverablePreparations(scope) {
  const runningKeys = new Set([...pendingPreparations.values()].filter(attempt => attempt.running).map(attempt => attempt.idempotencyKey));
  for (const { preparationReceipt } of submittingJobs.values()) {
    if (preparationReceipt) runningKeys.add(preparationReceipt.key);
  }
  return readPendingIntakePreparations(scope).filter(record => !runningKeys.has(record.key));
}

function renderPreparationRecovery() {
  let count = 0;
  try { count = readRecoverablePreparations(preparationScope()).length; } catch { /* The account is reloading. */ }
  $("prepareRecovery").hidden = !count;
  $("checkPrepareReceipts").disabled = Boolean(preparationRecovery) || !jobsPageActive;
  $("prepareRecoveryStatus").textContent = preparationRecovery ? "正在核对原预览…"
    : preparationRecoveryStatus || `此标签页有 ${count} 份预览等待核对。`;
}

async function prepareIntakePlan(input, isCurrent) {
  const scope = preparationScope();
  const signature = JSON.stringify([scope, input]);
  let attempt = pendingPreparations.get(signature);
  if (attempt?.running) throw new Error("正在准备此方案，请稍候。");
  if (!attempt) {
    attempt = { idempotencyKey: "", running: false };
    pendingPreparations.set(signature, attempt);
  }
  attempt.running = true;
  try {
    const digest = await preparationDigest(signature);
    if (!isCurrent() || preparationScope() !== scope) return null;
    const saved = digest && readPendingIntakePreparations(scope).find(record => record.digest === digest);
    if (!attempt.idempotencyKey) {
      attempt.idempotencyKey = saved?.key
        || Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, "0")).join("");
    }
    rememberPendingIntakePreparation(scope, attempt.idempotencyKey, digest);
    preparationRecoveryStatus = "";
    renderPreparationRecovery();
    const job = await api("prepare", { ...input, idempotencyKey: attempt.idempotencyKey });
    if (typeof job?.id !== "string" || !job.id || !isJobReceipt(job, job.id)) throw new Error("未收到有效的预览回执。");
    forgetPreparation(scope, attempt.idempotencyKey);
    if (!job.active && job.state === "prepared") return job;
    void refreshJobs({ afterMutation: true });
    return null;
  } catch (error) {
    if (error.code === "ACCOUNT_CHANGED" || (error.status >= 400 && error.status < 500 && error.status !== 408)) {
      if (attempt.idempotencyKey && error.code !== "ACCOUNT_CHANGED") forgetPreparation(scope, attempt.idempotencyKey);
      throw error;
    }
    throw new Error("预览回执未收到，可按原内容重试。", { cause: error });
  } finally {
    attempt.running = false;
    if (!attempt.idempotencyKey) pendingPreparations.delete(signature);
    renderPreparationRecovery();
  }
}

async function recoverPreparedPlan() {
  if (preparationRecovery || !jobsPageActive || document.querySelector("dialog[open]")) return;
  let scope;
  try { scope = preparationScope(); } catch { return; }
  const initialGeneration = generation, initialNavigation = subtitleNavigation;
  const dialogOwner = ++jobDialogRevision;
  const controller = new AbortController();
  const records = readRecoverablePreparations(scope).reverse();
  preparationRecovery = controller;
  preparationRecoveryStatus = "";
  renderPreparationRecovery();
  const ownsRead = () => preparationRecovery === controller && dialogOwner === jobDialogRevision
    && initialGeneration === generation && initialNavigation === subtitleNavigation && preparationScope() === scope;
  let latestTask = null, removed = false;
  try {
    for (const { key } of records) {
      let job;
      try {
        const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(5000)]);
        job = await api(`prepare-receipts/${key}`, undefined, signal);
      } catch (error) {
        if (!ownsRead()) return;
        if (error.status === 410) {
          forgetPreparation(scope, key);
          removed = true;
        }
        else if (error.status !== 404) throw error;
        continue;
      }
      if (!ownsRead() || document.querySelector("dialog[open]")) return;
      if (typeof job?.id !== "string" || !job.id || !isJobReceipt(job, job.id) || !Array.isArray(job.items)) {
        throw new Error("未收到有效的预览回执。");
      }
      // Running or previously run jobs never move back to the preview state.
      const current = known.get(job.id);
      if (current && (jobChangeTime(current) > jobChangeTime(job)
        || job.state === "prepared" && (current.active || current.state !== "prepared"))) job = current;
      jobsRevision += 1;
      updateKnownJob(job);
      if (!job.active && job.state === "prepared") {
        askConfirmation(job);
        confirmation.preparationReceipt = { scope, key };
        return;
      }
      forgetPreparation(scope, key);
      latestTask ||= job;
    }
    if (!ownsRead()) return;
    if (latestTask) {
      message(`原预览对应任务 · ${jobStateLabel(latestTask)}。`);
      void refreshJobs({ afterMutation: true });
    } else if (removed) message("原预览已移除。");
    if (readRecoverablePreparations(scope).length) preparationRecoveryStatus = "暂未查到原预览，可以稍后再核对。";
  } catch (error) {
    if (error.code !== "ACCOUNT_CHANGED" && !controller.signal.aborted) preparationRecoveryStatus = "暂时无法读取预览回执，请重试。";
  } finally {
    if (preparationRecovery === controller) preparationRecovery = null;
    renderPreparationRecovery();
  }
}

function sizeLabel(bytes) {
  const size = Number(bytes);
  if (!(size > 0)) return "大小未知";
  return size >= 1024 ** 3 ? `${(size / 1024 ** 3).toFixed(2)} GiB` : `${(size / 1024 ** 2).toFixed(1)} MiB`;
}

function timeLabel(seconds) {
  const total = Math.round(seconds);
  if (total >= 3600) return `${Math.floor(total / 3600)} 小时 ${Math.floor(total % 3600 / 60)} 分`;
  return total >= 60 ? `${Math.floor(total / 60)} 分 ${total % 60} 秒` : `${total} 秒`;
}

function button(text, fn, className) {
  const result = node("button", text, className);
  result.type = "button";
  result.addEventListener("click", fn);
  return result;
}

async function openFile(file, folder) {
  try { await api("open", { path: file.path, folder, subtitleMode: dedicatedSubtitle }); }
  catch (error) { message(error.message, true); }
}

const isBusy = () => busyOwner === generation;
const sourceCheckNotice = () => comparison?.checkingCompletion ? recheckSourceHint : comparison?.completionCheckFailed ? recheckSourceError : "";
const currentSourceReady = () => comparison && !sourceCheckNotice()
  && !comparison.source.probePending && comparison.source.available !== false;
const trayJobs = () => jobs.filter((job) => job.active || failedStates.has(job.state));
const nextItem = () => [...queue.values()].find((item) => !item.error && item.path !== selected);

function updateView() {
  const tray = dedicatedSubtitle ? [] : trayJobs();
  const inWork = Boolean(queue.size || tray.length);
  $("bench").dataset.view = inWork ? "work" : "drop";
  if (dedicatedSubtitle) $("libraryQueue").hidden = !queue.size;
  $("tasksPanel").hidden = !tray.length;
  $("doneCount").textContent = doneCount ? `本次完成 ${doneCount}` : "";
  const recoveryPaths = cancellationDraftPaths();
  for (const [path, control] of packageDiscardButtons) {
    const disabled = (selected === path && Boolean(sourceCheckNotice())) || hasActiveIntakeJob(path)
      || cancellationPending(path, undefined, recoveryPaths);
    if (control.disabled !== disabled) control.disabled = disabled;
  }
  updateConfirmation();
  renderDraftPrompt();
}

function pendingDraftJobs() {
  const pending = [...submittingJobs.values(), ...pendingCancellations.values()];
  return pending.map(({ job }) => ({ ...job, active: true }));
}

function draftJobs() {
  return [...known.values(), ...pendingDraftJobs()];
}

function bindCancellationDraft(draft, { job, recoveryKey }) {
  const paths = [job.package?.folder, ...(job.package?.videos ?? []).map(({ path }) => path)].filter(Boolean);
  const binding = { jobId: job.id, requeueAfterCancellation: true, cancellationReceiptKey: recoveryKey,
    cancellationPaths: paths.length ? paths : undefined, cancellationWasQueued: job.state === "queued" ? true : undefined };
  let matched = false;
  const entries = draft.entries.map((entry) => {
    if (!intakeJobMatchesEntry(job, entry)) return entry;
    matched = true;
    return { ...entry, ...binding };
  });
  if (!matched) entries.push({ path: job.source, code: job.code, packageFolder: job.package?.folder, ...binding });
  return { ...draft, entries };
}

function persistWashDraft() {
  if (dedicatedSubtitle) return;
  let draft = mergeIntakeQueueDraft(queueDraft, queue.values(), selected, draftJobs());
  const cancellations = [...pendingCancellations.values()].filter(canRequeueSource);
  for (const attempt of cancellations) draft = bindCancellationDraft(draft, attempt);
  const saved = saveIntakeQueueDraft(draft);
  if (saved) {
    for (const attempt of cancellations) attempt.recoverySaved = true;
  }
  const warning = saved ? "" : draft.entries.length
    ? "待核对草稿未保存，刷新页面后可能丢失最新修改。"
    : "旧草稿未能清除，刷新页面后可能重新出现。";
  if (warning !== draftPersistenceWarning) {
    draftPersistenceWarning = warning;
    renderDraftPrompt();
  }
}

function loadWashDraftAfterReturn() {
  // This document can still retry its unsaved changes after a history return.
  if (dedicatedSubtitle || draftPersistenceWarning) return;
  const draft = readIntakeQueueDraft(null);
  if (!draft) return;
  const cancellations = draft.entries.filter((entry) => entry.requeueAfterCancellation);
  const recoveryKeys = new Set(cancellations.map((entry) => entry.cancellationReceiptKey));
  for (const [id, attempt] of pendingCancellations) {
    if (!attempt.recoveryKey || recoveryKeys.has(attempt.recoveryKey)) continue;
    if (!attempt.recoverySaved && !cancellations.some((entry) => intakeJobMatchesEntry(attempt.job, entry))) continue;
    stopMutationReceiptRead(attempt);
    pendingCancellations.delete(id);
  }
  queueDraft = draft;
  draftFailures = [];
  pruneVisibleQueueDraft();
}

function renderDraftPrompt() {
  if (dedicatedSubtitle) return;
  const panel = $("queueDraft");
  const slot = $($("bench").dataset.view === "work" ? "sideQueueDraftSlot" : "dropQueueDraftSlot");
  if (panel.parentElement !== slot) slot.append(panel);
  const hasPending = Boolean(queueDraft.entries.length);
  panel.hidden = !hasPending && !draftPersistenceWarning;
  $("queueDraftPersistence").hidden = !draftPersistenceWarning;
  const warning = $("queueDraftPersistenceMessage");
  if (warning.textContent !== draftPersistenceWarning) warning.textContent = draftPersistenceWarning;
  $("queueDraftStatus").hidden = $("queueDraftActions").hidden = !hasPending;
  $("queueDraftFailures").hidden = !hasPending || !draftFailures.length || Boolean(draftRestore);
  if (!hasPending) return;
  $("queueDraftStatus").textContent = draftRestore
    ? `正在检查 ${queueDraft.entries.length} 项待核对文件…`
    : draftFailures.length ? `还有 ${queueDraft.entries.length} 项未恢复，可重试或清除。`
      : `此标签页有 ${queueDraft.entries.length} 项待核对草稿。`;
  $("restoreQueueDraft").disabled = $("clearQueueDraft").disabled = Boolean(draftRestore);
  $("queueDraftFailures").querySelector("ul").replaceChildren(...draftFailures.map(({ entry, error }) => {
    const name = entry.path.split(/[\\/]/).at(-1);
    const row = node("li", `${entry.code || name} · ${error}`);
    row.title = entry.path;
    return row;
  }));
}

const draftWaitingHint = "原任务仍占用源视频，任务结束或取消后可重试恢复。";
const draftCancellationHint = "取消结果尚未确认，请稍后重试恢复。";
const cancellationRecoveryHint = "取消结果尚未确认，请使用「恢复待核对清单」。";

function cancellationDraftPaths() {
  return new Set(queueDraft.entries.flatMap((entry) => entry.requeueAfterCancellation
    ? [entry.path, entry.packageFolder, ...(entry.cancellationPaths ?? [])].filter(Boolean).map(intakeDraftPathKey) : []));
}

function matchingBoundScanDrafts(items) {
  const byPath = new Map();
  for (const entry of queueDraft.entries) {
    if (!entry.jobId || entry.requeueAfterCancellation) continue;
    for (const path of [entry.path, entry.packageFolder].filter(Boolean).map(intakeDraftPathKey)) {
      if (!byPath.has(path)) byPath.set(path, []);
      byPath.get(path).push(entry);
    }
  }
  const matches = new Map();
  if (!byPath.size) return matches;
  for (const item of items) {
    if (item.error) continue;
    const entries = new Set(intakeItemPaths(item).flatMap((path) => byPath.get(path) || []));
    if (entries.size) matches.set(item, entries);
  }
  return matches;
}

async function readBoundScanJobs(matches, signal) {
  const jobIds = new Set([...matches.values()].flatMap((entries) => [...entries].map(({ jobId }) => jobId)));
  const receipts = new Map(), local = new Map(draftJobs().map((job) => [job.id, job]));
  await forEachIntakeDraftRead([...jobIds], signal, async (id) => {
    if (local.has(id)) { receipts.set(id, local.get(id)); return; }
    try { receipts.set(id, await readJobReceipt(id, signal)); }
    catch (error) { if (error.status === 404) receipts.set(id, null); }
  });
  return receipts;
}

function draftWaitsForJob(entry, jobs) {
  if (!entry.jobId) return false;
  const owningJobs = jobs.filter((job) => job.id === entry.jobId && intakeDraftJobOwns(entry, [job]));
  return Boolean(owningJobs.length) && !owningJobs.some((job) => job.state === "completed");
}

function draftSourceVersion({ size, signature, error, package: bundle }) {
  return JSON.stringify([size, error, bundle ? [bundle.loose, bundle.mediaFingerprint, bundle.fingerprint,
    bundle.videos.map(({ path }) => intakeDraftPathKey(path))] : signature]);
}

function standaloneSourceChanged(previous, item) {
  if (previous.signature && item.signature) return !sameIntakeDraftSignature(previous.signature, item.signature);
  return previous.size !== item.size;
}

function retireChangedStandalone(item, replacement) {
  item.automaticSubtitleController?.abort();
  const row = queueRows.get(item.path);
  if (row?.item === item) row.item = replacement;
  if ($("confirm").open && confirmation?.fresh && jobMatchesSource(confirmation.job, item.path)) $("confirm").close("cancel");
  if (selected !== item.path) return;
  jobDialogRevision += 1;
  comparisonRequest?.abort();
  if (comparison) {
    comparison.source.available = false;
    updateActions();
  }
}

function draftRowUnchanged(item, before) {
  return before?.item === item && before.code === item.code && before.version === draftSourceVersion(item);
}

function foldRestoredLooseParts(restored, initialRows, applied, currentJobs) {
  const groups = new Map();
  for (const group of restored.values()) {
    if (!group.package?.loose) continue;
    const groupKey = intakeDraftPathKey(group.path);
    for (const { path } of group.package.videos) {
      const key = intakeDraftPathKey(path);
      if (key !== groupKey) groups.set(key, group);
    }
  }
  const folded = new Map();
  for (const row of queue.values()) {
    const key = intakeDraftPathKey(row.path), group = groups.get(key);
    if (!group || row.library || row.package || intakeDraftJobOwns(row, currentJobs)) continue;
    if (!applied.has(row) && !draftRowUnchanged(row, initialRows.get(row.path))) continue;
    row.automaticSubtitleController?.abort();
    queue.delete(row.path);
    restored.delete(key);
    folded.set(row, group);
  }
  return folded;
}

async function restoreWashDraft() {
  if (dedicatedSubtitle || draftRestore || !queueDraft.entries.length) return;
  const owner = { controller: new AbortController(), removedJobs: new Set() };
  const { controller, removedJobs } = owner;
  const { signal } = controller;
  const draft = queueDraft;
  const initialRows = new Map([...queue.values()].map((item) => [item.path,
    { item, version: draftSourceVersion(item), code: item.code }]));
  draftRestore = owner;
  renderDraftPrompt();
  try {
    const { jobs: activeJobs } = await api("jobs", undefined, signal);
    if (draftRestore !== owner || signal.aborted) return;
    if (!Array.isArray(activeJobs)) throw new Error("无法确认执行队列，请重试恢复。");
    const listedJobs = new Map(activeJobs.map((job) => [job.id, job]));
    const receiptReads = new Map();
    const cancelledCodes = new Map();
    // An exact 404 supersedes older copies of this job, but local mutations still own their sources.
    const currentDraftJobs = () => {
      const records = [...activeJobs, ...known.values()].filter(({ id }) => !removedJobs.has(id));
      return records.concat(pendingDraftJobs());
    };
    const readDraftReceipt = ({ jobId, requeueAfterCancellation }) => {
      const key = requeueAfterCancellation ? `${jobId}:cancel` : jobId;
      if (!receiptReads.has(key)) {
        const readReceipt = requeueAfterCancellation ? readCancellationReceipt : readJobReceipt;
        receiptReads.set(key, readReceipt(jobId, signal));
      }
      return receiptReads.get(key);
    };
    const outcomes = await restoreIntakeQueueDraft(draft.entries, {
      signal,
      scan: (path) => api("scan", { path }, signal),
      cancellationCode: (entry) => cancelledCodes.get(entry),
      async hasJob(entry) {
        if (!entry.jobId) return intakeDraftJobOwns(entry, currentDraftJobs());
        if (draftWaitsForJob(entry, pendingDraftJobs())) throw new Error(draftWaitingHint);
        if (entry.requeueAfterCancellation) {
          let receipt;
          try { receipt = await readDraftReceipt(entry); }
          catch { throw new Error(draftCancellationHint); }
          // Cancelling a queued retry can release its queue slot while retaining the migration plan.
          if (isJobReceipt(receipt, entry.jobId) && (receipt.state === "completed"
            || (entry.cancellationWasQueued && !receipt.active))) return true;
          if (receipt?.id !== entry.jobId || receipt.cancelled !== true) throw new Error(draftCancellationHint);
          removedJobs.add(entry.jobId);
          if (intakeDraftJobOwns(entry, currentDraftJobs())) throw new Error(draftWaitingHint);
          if (intakeDraftPathKey(receipt.source) === intakeDraftPathKey(entry.path)) {
            cancelledCodes.set(entry, { code: receipt.code, signature: receipt.sourceSignature });
          }
          return false;
        }
        let receipt = listedJobs.get(entry.jobId);
        if (!receipt && !removedJobs.has(entry.jobId)) {
          try {
            receipt = await readDraftReceipt(entry);
          } catch (error) {
            if (error.status !== 404) throw new Error("原任务状态暂不可读，请重试恢复。");
            removedJobs.add(entry.jobId);
          }
        }
        const records = currentDraftJobs();
        if (receipt && !removedJobs.has(entry.jobId)) records.push(receipt);
        if (draftWaitsForJob(entry, records)) throw new Error(draftWaitingHint);
        return intakeDraftJobOwns(entry, records);
      }
    });
    if (draftRestore !== owner || signal.aborted) return;
    const existing = new Map([...queue.values()].map((item) => [intakeDraftPathKey(item.path), item]));
    const currentJobs = currentDraftJobs();
    const pending = new Map(queueDraft.entries.map((entry) => [intakeDraftPathKey(entry.path), entry]));
    draftFailures = [];
    const restored = new Map(), applied = new Set();
    let skipped = 0, filteredAds = 0, first = null, previous = null, refresh = null;
    for (const outcome of outcomes) {
      const { entry, item, error } = outcome;
      const key = intakeDraftPathKey(entry.path);
      if (pending.get(key) !== entry) continue;
      if (outcome.skipped) { skipped++; continue; }
      if (outcome.filteredAd) { filteredAds++; continue; }
      if (entry.requeueAfterCancellation && error) { draftFailures.push({ entry, error }); continue; }
      if (draftWaitsForJob(entry, currentJobs)) { draftFailures.push({ entry, error: draftWaitingHint }); continue; }
      if (item?.package?.loose && item.package.videos.some((part) => intakeDraftJobOwns(part, currentJobs))) {
        draftFailures.push({ entry, error: "多段视频仍有分段被任务占用，任务结束或取消后可重试恢复。" });
        continue;
      }
      if (intakeDraftJobOwns(entry, currentJobs)) { skipped++; continue; }
      if (!item) { draftFailures.push({ entry, error }); continue; }
      const itemKey = intakeDraftPathKey(item.path);
      const queued = existing.get(itemKey), original = initialRows.get(queued?.path);
      let value = queued || item;
      if (queued && !queued.library && draftRowUnchanged(queued, original) && original.version !== draftSourceVersion(item)) {
        value = { ...item, path: queued.path };
        if (!queued.package && !item.package && standaloneSourceChanged(queued, value)) retireChangedStandalone(queued, value);
        else queued.automaticSubtitleController?.abort();
        if (queued.metadataResult?.code === value.code) value.metadataResult = queued.metadataResult;
        if (selected === queued.path) refresh = value;
      }
      if (value !== queued) {
        queue.set(value.path, value);
        existing.set(itemKey, value);
        applied.add(value);
      }
      restored.set(itemKey, value);
      first ??= value;
      if (key === intakeDraftPathKey(draft.selected)) previous = value;
    }
    const folded = foldRestoredLooseParts(restored, initialRows, applied, currentJobs);
    for (const [part, group] of folded) {
      if (part.path === selected) {
        refresh = group;
        if (part.metadataResult?.code === group.code) group.metadataResult = part.metadataResult;
      }
    }
    first = folded.get(first) || first;
    previous = folded.get(previous) || previous;
    const startingEntries = new Set(draft.entries);
    const addedDuringRestore = queueDraft.entries.filter((entry) => !startingEntries.has(entry));
    queueDraft = { entries: [...addedDuringRestore, ...draftFailures.map(({ entry }) => entry)], selected: queueDraft.selected };
    const retired = new Set([...removedJobs].filter((id) => known.has(id) && !submittingJobs.has(id) && !pendingCancellations.has(id)));
    if (retired.size) {
      jobsRevision += 1;
      jobs = jobs.filter(({ id }) => !retired.has(id));
      for (const id of retired) {
        known.delete(id);
        const read = omittedJobReads.get(id);
        if (read) cancelOmittedJobRead(id, read);
      }
    }
    renderQueue();
    if (retired.size) renderJobViews();
    else if (comparison) updateActions();
    if (refresh) refreshSelectedComparison(refresh);
    else if (!selected && (previous || first)) void selectItem(previous || first);
    message(`已恢复 ${restored.size} 项${skipped ? `，执行记录中已有 ${skipped} 项` : ""}${filteredAds ? `，已过滤 ${filteredAds} 个广告` : ""}${draftFailures.length ? `，${draftFailures.length} 项可重试` : ""}。`);
  } catch (error) {
    if (draftRestore === owner && !signal.aborted) message(error.message, true);
  } finally {
    if (draftRestore === owner) {
      draftRestore = null;
      renderDraftPrompt();
    }
  }
}

const hasQueueMetadata = (item) => item.metadataResult?.code === item.code && Boolean(item.metadataResult?.metadata);
const queueMetadataItems = () => [...queue.values()].filter((item) => item.code && !item.error && !item.library && !hasQueueMetadata(item));

function createQueueRow(host, item) {
  const row = node("div", undefined, "queue-row");
  const parts = { item, row };
  const current = () => row.parentElement === host && queue.get(item.path) === parts.item ? parts.item : null;
  const pick = button("", () => {
    const source = current();
    if (source && !source.error) void selectItem(source);
  }, "queue-pick");
  const remove = button("×", () => {
    const source = current();
    if (!source) return;
    if (!dedicatedSubtitle && source.package?.folder) void discardPackage(source);
    else removeItem(source.path);
  }, "queue-drop");
  pick.title = item.path;
  row.append(pick, remove);
  return Object.assign(parts, { pick, remove });
}

function renderQueueRow(parts) {
  const { item, row, pick, remove } = parts;
  const current = item.path === selected;
  if (parts.current !== current) {
    parts.current = current;
    row.setAttribute("aria-current", String(current));
  }
  const bundle = item.package;
  const discardBundle = !dedicatedSubtitle && Boolean(bundle?.folder);
  const metadata = item.metadataResult?.code === item.code ? item.metadataResult : null;
  const bundleLabel = bundle && (bundle.loose ? `${bundle.videos.length} 段 · 按原名入库`
    : `下载包 · ${bundle.videos.length} 份正片 · ${bundle.ads.length} 个广告`);
  const key = [item.code, item.name, discardBundle, Boolean(item.library), bundleLabel, Boolean(item.savedSubtitle),
    item.subtitleError, Boolean(metadata?.metadata), metadata?.error, item.error];
  if (parts.key?.every((value, index) => value === key[index])) return row;
  parts.key = key;
  const notes = [
    [item.library && "馆藏视频"],
    [bundleLabel],
    [item.savedSubtitle && "已保存外挂字幕"],
    [item.subtitleError && `自动字幕失败 · ${item.subtitleError}`, "error"],
    metadata?.metadata ? ["资料已匹配"] : [metadata?.error, "error"],
    [item.error, "error"]
  ];
  pick.disabled = Boolean(item.error);
  pick.replaceChildren(node("strong", item.code || "待确认番号"), node("small", item.name),
    ...notes.filter(([text]) => text).map(([text, className]) => node("small", text, className)));
  if (discardBundle) packageDiscardButtons.set(item.path, remove);
  else if (packageDiscardButtons.delete(item.path)) remove.disabled = false;
  remove.title = discardBundle ? "移除并丢弃下载包" : "从待核对移除（不动文件）";
  remove.setAttribute("aria-label", discardBundle ? `移除下载包 ${item.code}` : `从待核对移除 ${item.name}`);
  return row;
}

function renderQueueRows() {
  const host = $("queue");
  for (const [path, parts] of queueRows) {
    if (queue.get(path) === parts.item) continue;
    parts.row.remove();
    queueRows.delete(path);
    packageDiscardButtons.delete(path);
  }
  if (!queue.size) {
    queueEmpty ??= node("p", "没有待核对的视频。", "queue-empty");
    if (queueEmpty.parentElement !== host) host.append(queueEmpty);
    return;
  }
  if (queueEmpty?.parentElement === host) queueEmpty.remove();
  const rows = [];
  for (const item of queue.values()) {
    let parts = queueRows.get(item.path);
    if (!parts) {
      parts = createQueueRow(host, item);
      queueRows.set(item.path, parts);
    }
    rows.push(renderQueueRow(parts));
  }
  arrangeChildren(host, rows);
}

function pruneVisibleQueueDraft() {
  if (queueDraft.entries.length && queue.size) {
    const visible = new Set([...queue.values()].filter((item) => !item.library && !item.error).map((item) => intakeDraftPathKey(item.path)));
    const keepDraft = (entry) => entry.requeueAfterCancellation || !visible.has(intakeDraftPathKey(entry.path));
    queueDraft = { ...queueDraft, entries: queueDraft.entries.filter(keepDraft) };
    draftFailures = draftFailures.filter(({ entry }) => keepDraft(entry));
  }
}

function renderQueue() {
  pruneVisibleQueueDraft();
  persistWashDraft();
  $("queueCount").textContent = String(queue.size);
  const queryButton = $("fetchQueueMeta");
  if (queryButton) {
    queryButton.hidden = !batchMetadataAvailable;
    queryButton.disabled = !batchMetadataAvailable || Boolean(queueMetadataRequest) || !queueMetadataItems().length;
    queryButton.textContent = queueMetadataRequest ? "115 资料查询中…" : "一键查询 115 资料";
  }
  renderQueueRows();
  updateView();
}

function clearSelection(text, keepFileList = false) {
  comparisonRequest?.abort();
  comparisonRead = null;
  closeSubtitleReview();
  generation += 1;
  selected = ""; comparison = null; oldId = null;
  if (!keepFileList) setSubtitleDrawer("");
  librarySearch.setSelectedWork();
  resetSubtitlePreview();
  $("subtitlePane").hidden = $("compareBody").hidden = true;
  $("compareEmpty").hidden = false;
  $("compareEmpty").textContent = text;
}

function removeItem(file, keepFileList = false) {
  removeItems([file], keepFileList);
}

function intakeItemPaths(item) {
  return [item.path, item.package?.folder, ...(item.package?.videos ?? []).map(({ path }) => path)]
    .map(intakeDraftPathKey).filter(Boolean);
}

function removeItems(files, keepFileList = false) {
  const wasSelected = files.includes(selected);
  for (const file of files) {
    const item = queue.get(file);
    if (item && scansInFlight) {
      // Skip these paths in pending scans while allowing the next explicit scan to add them.
      for (const path of intakeItemPaths(item)) scanResults.set(path, scanGeneration + 1);
    }
    queue.delete(file);
  }
  if (wasSelected) {
    const next = keepFileList ? null : nextItem();
    if (next) void selectItem(next);
    else clearSelection("待办都已提交。可以继续把视频拖进窗口。", keepFileList);
  }
  renderQueue();
}

function selectedActorTarget() {
  const value = $("actorTarget").value;
  return value === "" ? undefined : comparison?.actors?.[Number(value)];
}

function renderMetadata(previousTarget) {
  const meta = comparison?.metadata || comparison?.works?.[0];
  const host = $("workMetadata");
  host.replaceChildren();
  if (meta) {
    const title = node("strong", meta.title);
    title.title = meta.title || "";
    host.append(title);
    const lines = [[meta.actors?.join("、"), meta.date, meta.maker, meta.series, meta.rating ? `评分 ${meta.rating}` : "", meta.source].filter(Boolean).join(" · "), meta.tags?.join(" · ")];
    for (const line of lines.filter(Boolean)) {
      const row = node("p", line);
      row.title = line;
      host.append(row);
    }
  }
  const target = $("actorTarget");
  target.replaceChildren();
  const actors = comparison?.actors || [];
  const selectedIndex = previousTarget
    ? actors.findIndex(({ name, folder }) => name === previousTarget.name && folder === previousTarget.folder)
    : -1;
  if (actors.length !== 1 || (previousTarget && selectedIndex < 0)) {
    const option = node("option", actors.length ? "请选择人物和归档目录" : "入库时自动查询资料");
    option.value = "";
    target.append(option);
  }
  for (const [index, actor] of actors.entries()) {
    const option = node("option", `${actor.name} · ${actor.folder}`);
    option.value = String(index);
    target.append(option);
  }
  if (selectedIndex >= 0) target.value = String(selectedIndex);
}

const bitrate = (file) => (file?.size > 0 && file.probe?.duration > 0 ? file.size * 8 / file.probe.duration / 1e6 : 0);
const pixels = (file) => (file?.probe?.width ? file.probe.width * file.probe.height : 0);
const probePlaceholder = (file, fallback = "未知") => file?.probePending ? "读取中…" : fallback;
const resolution = (file) => (file?.probe?.width ? `${file.probe.width}×${file.probe.height}` : probePlaceholder(file, "待确认"));
const duration = (file) => (file?.probe?.duration ? timeLabel(file.probe.duration) : probePlaceholder(file));
const codecs = (file) => [file?.probe?.videoCodec, file?.probe?.audioCodec].filter(Boolean).map((value) => value.toUpperCase()).join(" / ") || probePlaceholder(file);

function versionLabels(file) {
  const labels = [...(file.labels || [])];
  if (file.a) labels.unshift("[A]");
  if (file.protected4k && !labels.includes("4K")) labels.push("4K+");
  return labels;
}

// Colors only the incoming side: green means the new file wins that row, orange means it loses.
function valueCell(text, tone = "", delta = "") {
  const cell = node("td", undefined, "value");
  const value = node("span", text, tone);
  cell.append(value);
  if (delta) cell.append(node("span", delta, `delta ${tone}`));
  return cell;
}

function tone(source, old, margin = 0.02) {
  if (!(source > 0) || !(old > 0)) return "";
  if (source > old * (1 + margin)) return "up";
  return source < old * (1 - margin) ? "down" : "";
}

function row(label, ...cells) {
  const tr = node("tr");
  const head = node("th", label, "row-label");
  head.scope = "row";
  tr.append(head, ...cells);
  return tr;
}

function textCell(text, className) {
  return node("td", text, className);
}

function chipsCell(file) {
  const cell = node("td");
  const chips = node("div", undefined, "chips");
  for (const label of versionLabels(file)) chips.append(node("span", label, "badge"));
  if (!chips.children.length) cell.textContent = "无";
  else cell.append(chips);
  return cell;
}

function columnHead(title, file, library = false) {
  const head = node("th");
  head.scope = "col";
  head.append(node("span", title, "col-title"));
  if (library ? file.available : file.available !== false) {
    const tools = node("div", undefined, "col-tools");
    tools.append(button("打开视频", () => openFile(file, false)), button("打开文件夹", () => openFile(file, true)));
    const subtitles = button("字幕", () => openSubtitleReview({ library: library ? file : null }));
    subtitles.id = library ? "manageLibrarySubtitles" : "manageSourceSubtitles";
    tools.append(subtitles);
    if (library && file.marks) {
      const mark = button("修改馆藏标记", () => openMarkDialog(file));
      mark.id = "markSelected";
      tools.append(mark);
    }
    head.append(tools);
  }
  return head;
}

function renderTable() {
  const source = comparison.source;
  const old = comparison.files.find((file) => file.id === oldId) || comparison.files.find((file) => !file.available);
  const usable = old?.available || old?.probePending ? old : null;
  const parts = old?.partIds?.map((id) => comparison.files.find((file) => file.id === id));
  const multiPartSource = comparison.package?.videos.length > 1;
  const aggregateOld = parts && !multiPartSource;
  const partDuration = aggregateOld && parts.every((part) => part?.probe?.duration > 0)
    ? parts.reduce((total, part) => total + part.probe.duration, 0) : 0;
  const oldSize = aggregateOld ? (parts.every((part) => part?.size > 0)
    ? parts.reduce((total, part) => total + part.size, 0) : 0) : usable?.size;
  const table = $("compareTable");
  table.replaceChildren();
  const headRow = node("tr");
  headRow.append(node("th"), columnHead("待迁移", source));
  if (old) headRow.append(columnHead("馆藏", old, true));
  const thead = node("thead");
  thead.append(headRow);
  const body = node("tbody");
  const add = (label, sourceCell, oldCell) => body.append(old ? row(label, sourceCell, oldCell) : row(label, sourceCell));
  const unavailable = () => textCell(old ? old.missing ? "索引路径下没有文件" : "文件当前无法读取" : "");

  add("文件", textCell(source.name, "name"), textCell(old?.name || "", "name"));
  add("分辨率", valueCell(resolution(source), tone(pixels(source), pixels(usable), 0)), usable ? valueCell(resolution(usable)) : unavailable());
  const sourceBitrate = bitrate(source), oldBitrate = aggregateOld
    ? bitrate({ size: oldSize, probe: { duration: partDuration } }) : bitrate(usable);
  const bitrateTone = tone(sourceBitrate, oldBitrate);
  add("码率", valueCell(sourceBitrate ? `${sourceBitrate.toFixed(1)} Mbps` : probePlaceholder(source), bitrateTone,
    bitrateTone ? `${sourceBitrate > oldBitrate ? "+" : ""}${Math.round((sourceBitrate / oldBitrate - 1) * 100)}%` : ""),
  usable ? valueCell(oldBitrate ? `${oldBitrate.toFixed(1)} Mbps` : probePlaceholder(usable), "",
    aggregateOld && oldBitrate ? `${parts.length} 段平均` : "") : unavailable());
  const sizeTone = tone(source.size, oldSize);
  add("大小", valueCell(sizeLabel(source.size), sizeTone, sizeTone ? `${source.size > oldSize ? "+" : "−"}${sizeLabel(Math.abs(source.size - oldSize))}` : ""),
    usable ? valueCell(sizeLabel(oldSize), "", aggregateOld ? `${parts.length} 段合计 · 当前 ${sizeLabel(usable.size)}` : "")
      : textCell(old ? sizeLabel(old.size) : ""));
  const oldDuration = aggregateOld ? partDuration : usable?.probe?.duration;
  const gap = source.probe?.duration && oldDuration ? Math.abs(source.probe.duration - oldDuration) : 0;
  const timeWarning = gap >= 60 ? "warn" : "";
  add("时长", valueCell(duration(source), timeWarning, timeWarning ? `相差 ${timeLabel(gap)}` : ""), usable
    ? valueCell(aggregateOld ? (partDuration ? timeLabel(partDuration) : "分段总时长待核实") : duration(usable), timeWarning,
      aggregateOld ? `${parts.length} 段合计 · 当前 ${duration(usable)}` : "") : unavailable());
  add("编码", valueCell(codecs(source)), usable ? valueCell(codecs(usable)) : unavailable());
  if (source.probe?.jasna || usable?.probe?.jasna) {
    const settings = file => {
      if (!file?.probe?.jasna) return textCell(probePlaceholder(file));
      const cell = node("td");
      cell.append(jasnaDetails(file.probe.jasna));
      return cell;
    };
    add("LTX 参数", settings(source), usable ? settings(usable) : unavailable());
  }
  add("标记", chipsCell(source), old ? chipsCell(old) : textCell(""));
  add("路径", textCell(source.path, "path"), textCell(old?.path || "", "path"));
  const migration = source.migration;
  const sourceState = source.probePending ? "核对中…" : source.available === false ? "读取失败"
    : migration?.target ? "文件存在，迁移目标也已核实"
      : migration?.state === "completed" ? "文件存在，历史迁移目标待核实"
      : migration ? `文件存在，迁移${stateLabels[migration.state] || "状态待核对"}` : "文件存在";
  const libraryState = old?.probePending ? "核对中…" : old?.personRelink ? "原路径缺失，可重新关联人物目录"
    : old?.missing ? "原路径缺失" : old?.available ? "文件存在" : "读取失败";
  add("文件状态", textCell(sourceState), textCell(libraryState));
  const packageSubtitles = new Set(comparison.package?.subtitles || []);
  const sourceSubtitles = (source.subtitles || []).filter((name) => !packageSubtitles.has(name));
  if (sourceSubtitles.length || old?.subtitles?.length) {
    const cell = node("td");
    const names = node("ul", undefined, "subtitle-list");
    for (const name of sourceSubtitles) names.append(node("li", name));
    if (sourceSubtitles.length) cell.append(names);
    if (subtitleRemoval && sourceSubtitles.length) {
      const remove = button("移除外挂…", () => openSubtitleReview({ focusRemoval: true }), "danger subtitle-list-action");
      remove.id = "manageSourceSubtitleRemoval";
      cell.append(remove);
    }
    const target = node("td");
    if (old?.subtitles?.length) {
      const names = node("ul", undefined, "subtitle-list");
      for (const name of old.subtitles) names.append(node("li", name));
      target.append(names);
    }
    add("外挂字幕", cell, target);
  }
  if (comparison.package) {
    const bundle = comparison.package;
    if (bundle.folder) add("下载包", textCell(bundle.folder, "path"), textCell(""));
    if (bundle.videos.length > 1) {
      const cell = node("td");
      for (const part of bundle.videos) cell.append(node("div", part.name, "path"), button("打开分段", () => openFile(part, false), "small"));
      const target = node("td");
      for (const part of parts || []) {
        target.append(node("div", part?.name || "分段未读取", "path"));
        if (part?.available) target.append(button("打开分段", () => openFile(part, false), "small"));
      }
      add("正片分段", cell, target);
    }
    const subtitles = bundle.subtitles || [];
    if (subtitles.length) {
      const cell = node("td");
      cell.append(node("div", `字幕 ${subtitles.length} 个，随正片迁移`));
      for (const name of subtitles) cell.append(node("div", name, "path"));
      add("包内字幕", cell, textCell(""));
    }
    if (bundle.extras - subtitles.length) {
      const cell = node("td");
      if (bundle.ads.length) cell.append(node("div", `已过滤 ${bundle.ads.length} 个广告`), ...bundle.ads.map((name) => node("div", name, "path")));
      const others = bundle.extras - bundle.ads.length - subtitles.length;
      if (others) cell.append(node("div", `其他配套文件 ${others} 项`, "path"));
      add("随包清理", cell, textCell(""));
    }
  }
  table.append(thead, body);
  $("openBoth").hidden = !old?.available || source.available === false;
}

function renderVersions() {
  const host = $("versions");
  host.replaceChildren();
  const { moreFiles } = comparison;
  const available = comparison.files.filter((file) => !file.missing);
  const groupedSource = comparison.package?.videos.length > 1;
  const files = groupedSource ? available.filter((file) => !file.partIds || file.id === file.partIds[0]) : available;
  if (files.length > 1) for (const file of files) {
    const label = node("label");
    label.title = file.path;
    const control = node("input");
    control.type = "radio";
    control.name = "existingVersion";
    control.disabled = file.available === false;
    control.checked = oldId === file.id || (groupedSource && Boolean(file.partIds?.includes(oldId)));
    control.addEventListener("change", () => { oldId = file.id; $("tagA").checked = Boolean(file.a); renderTable(); updateActions(); });
    const partLabel = file.partIds ? (groupedSource ? `整组 ${file.partIds.length} 段 · `
      : `${file.partIds.indexOf(file.id) + 1}/${file.partIds.length} 段 · `) : "";
    const summary = file.available === false ? "读取失败"
      : `${partLabel}${resolution(file)} · ${sizeLabel(file.size)}${file.a ? " · [A]" : ""}`;
    const name = node("span", file.name, "version-name");
    label.append(control, node("span", summary), name);
    host.append(label);
  }
  const missing = comparison.files.length - available.length;
  if (missing) host.append(node("span", `已跳过 ${missing} 条原路径缺失的馆藏记录。`, "queue-empty"));
  if (comparison.libraryDetailsError) {
    const view = comparison;
    const retry = button(view.libraryDetailsRead ? "正在读取馆藏对照…" : "重试馆藏对照", () => void retryLibraryDetails(view));
    retry.disabled = Boolean(view.libraryDetailsRead);
    host.append(retry);
  }
  const relinkPaths = new Set();
  for (const { personRelink } of comparison.files) {
    if (!personRelink) continue;
    const { personId, sourcePath, targetPath } = personRelink;
    const key = JSON.stringify([personId, intakeDraftPathKey(sourcePath), intakeDraftPathKey(targetPath)]);
    if (relinkPaths.has(key)) continue;
    relinkPaths.add(key);
    const relink = button("重新关联人物目录…", () => void relinkPersonFolder(personRelink));
    relink.dataset.personRelink = "";
    relink.title = `${sourcePath} → ${targetPath}`;
    host.append(relink);
  }
  if (moreFiles) host.append(node("span", "只显示前 40 份匹配视频。", "queue-empty"));
}

async function relinkPersonFolder({ personId, sourcePath, targetPath }) {
  const view = comparison, item = queue.get(selected);
  if (!view || !item || personRelinkPending || isBusy() || $("code").value.trim() !== view.code
    || submissionForSource(selected, view.package) || cancellationPending(selected, view.package)
    || hasActiveIntakeJob(selected, view.package)) return;
  if (!window.confirm(`重新关联人物目录？\n\n原目录\n${sourcePath}\n\n新目录\n${targetPath}\n\n将更新该人物原目录下的馆藏索引，缺失的视频会提示重新整理。`)) return;
  const owner = generation;
  const isCurrent = () => owner === generation && comparison === view && queue.get(item.path) === item;
  personRelinkPending = true;
  busyOwner = owner;
  updateActions();
  try {
    const result = await api("/api/admin/person-folder/relink", { personId, sourcePath, targetPath, allowMissingVideos: true });
    const missingCount = result.missingVideos?.length ?? 0;
    if (missingCount) {
      $("personRelinkNoticeLink").href = `/fanhao?personId=${encodeURIComponent(personId)}`;
      $("personRelinkNotice").hidden = false;
      $("personRelinkNoticeText").textContent = `已重新关联人物目录。新目录中缺少 ${missingCount} 个已登记视频，请重新整理人物馆藏。`;
    }
    if (!isCurrent()) return;
    if (result.refreshError) message(`目录索引已更新，刷新馆藏失败。${result.refreshError}`, true);
    else if (!missingCount) message("已重新关联人物目录。");
    await selectItem(item, undefined, { preserveReview: true });
  } catch (error) {
    if (isCurrent()) message(error.message, true);
  } finally {
    personRelinkPending = false;
    if (busyOwner === owner) busyOwner = -1;
    updateActions();
  }
}

function isNewIntakeForSource(job, { source, code }) {
  return job.action === "new" && job.code === code && intakeDraftPathKey(job.source) === intakeDraftPathKey(source.path);
}

function pendingNewIntake() {
  const source = comparison?.source;
  const migration = source?.migration;
  if (!migration || migration.state === "completed") return null;
  const candidates = jobs.filter((job) => isNewIntakeForSource(job, comparison)
    && (job.active || failedStates.has(job.state)));
  if (migration.jobId) return candidates.find(({ id }) => id === migration.jobId) || null;
  const matchingState = candidates.filter(({ state }) => state === migration.state);
  return matchingState.length === 1 ? matchingState[0] : null;
}

function unlistedNewIntakeId() {
  const migration = comparison?.source.migration;
  if (!migration?.jobId || !failedStates.has(migration.state) || comparison.reviewedUnlistedJobId === migration.jobId
    || known.has(migration.jobId)) return null;
  return migration.jobId;
}

function jobMatchesSource(job, source, bundle) {
  return intakeJobMatchesEntry(job, { path: source, package: bundle })
    || bundle?.videos?.some((entry) => intakeJobMatchesEntry(job, entry));
}

function submissionForSource(source, bundle = queue.get(source)?.package) {
  return [...submittingJobs.values()].find(({ job }) => jobMatchesSource(job, source, bundle));
}

function isSubmissionPaused(attempt) {
  return attempt.checking && !attempt.confirmUntil;
}

function submissionHint(attempt) {
  return isSubmissionPaused(attempt) ? "提交尚未确认，可重新核对接单状态。" : "正在确认任务提交状态。";
}

function cancellationPending(source, bundle = queue.get(source)?.package, recoveryPaths = cancellationDraftPaths()) {
  return [...pendingCancellations.values()].some(({ job }) => jobMatchesSource(job, source, bundle))
    || (recoveryPaths.size > 0 && intakeItemPaths({ path: source, package: bundle }).some((path) => recoveryPaths.has(path)));
}

function hasActiveIntakeJob(source, bundle = queue.get(source)?.package) {
  for (const job of known.values()) {
    if (job.active && jobMatchesSource(job, source, bundle)) return true;
  }
  return false;
}

function hasActiveNewIntake(code) {
  return Boolean(code && [...known.values()].some((job) => job.active && job.action === "new" && job.code === code));
}

function completionCheckHint(job) {
  const hint = sourceCheckNotice();
  return hint && jobMatchesSource(job, selected, comparison.package) ? hint : "";
}

function libraryFileChanged(file) {
  return Boolean(file && comparison?.changedLibraryPaths?.has(intakeDraftPathKey(file.path)));
}

function libraryFileReady(file) {
  return file?.available && !libraryFileChanged(file);
}

function updateActions() {
  const old = comparison?.files.find((file) => file.id === oldId);
  const oldReady = libraryFileReady(old);
  if (markReview && $("markLibrary").open && !reviewPlanIsCurrent(markReview)) {
    $("markLibrary").close("cancel");
    message(markReviewChanged);
  }
  const newWork = comparison && !comparison.files.length;
  const edited = $("code").value.trim() !== (comparison?.code || "");
  const sourceReady = currentSourceReady();
  const submitting = submissionForSource(selected);
  const recoveryPaths = cancellationDraftPaths();
  const needsCancellationReceipt = intakeItemPaths({ path: selected, package: comparison?.package }).some((path) => recoveryPaths.has(path));
  const cancelling = cancellationPending(selected, comparison?.package, recoveryPaths);
  const active = hasActiveIntakeJob(selected, comparison?.package);
  const activeNew = newWork && hasActiveNewIntake(comparison.code);
  const sourceBusy = isBusy() || Boolean(submitting) || cancelling || active;
  for (const relink of $("versions").querySelectorAll("[data-person-relink]")) relink.disabled = personRelinkPending || sourceBusy || edited;
  const canMove = !sourceBusy && !edited && sourceReady && Boolean(comparison.source.probe);
  const oldParts = old?.partIds?.map((id) => comparison.files.find((file) => file.id === id));
  const completeOld = !oldParts || oldParts.every(libraryFileReady);
  const pendingNew = newWork ? pendingNewIntake() : null;
  const unlistedNew = newWork ? unlistedNewIntakeId() : null;
  if ($("manageLibrarySubtitles")) $("manageLibrarySubtitles").disabled = isBusy() || edited || !comparison?.code || !oldReady;
  for (const id of ["manageSourceSubtitles", "manageSourceSubtitleRemoval"]) {
    if ($(id)) $(id).disabled = isBusy() || edited || !sourceReady || !comparison?.code;
  }
  $("replace").hidden = $("keep").hidden = !comparison?.files.length;
  $("addNew").hidden = $("newWork").hidden = $("noExisting").hidden = !newWork;
  $("replace").disabled = !canMove || !oldReady || !completeOld;
  $("replace").textContent = old?.partIds ? `替换整组（${old.partIds.length} 段）` : "替换所选馆藏";
  if ($("markSelected")) $("markSelected").disabled = sourceBusy || edited || !sourceReady || !oldReady;
  $("keep").disabled = !canMove || !oldReady;
  const recommendKeep = Boolean(old?.protected4k);
  $("keep").classList.toggle("primary", recommendKeep);
  $("replace").classList.toggle("primary", !recommendKeep);
  $("addNew").disabled = activeNew || (pendingNew || unlistedNew ? sourceBusy || edited || !sourceReady || Boolean(pendingNew?.active)
    : !canMove || !comparison?.code || (comparison.actors.length > 0 && $("actorTarget").value === ""));
  $("addNew").textContent = active || activeNew || pendingNew?.active ? "已在执行队列" : pendingNew || unlistedNew ? "重试原入库任务" : "作为新番号入库";
  $("fetchMeta").disabled = $("fetchMetaUrl").disabled = $("metadataUrl").disabled = Boolean(queueMetadataRequest) || isBusy() || !comparison?.code || edited;
  $("discard").hidden = Boolean(comparison?.package?.loose);
  $("discard").disabled = sourceBusy || !sourceReady;
  $("discard").textContent = comparison?.package ? "丢弃下载包" : "丢弃源视频";
  $("discardBoth").hidden = !old?.available || Boolean(comparison?.package?.loose);
  $("discardBoth").disabled = sourceBusy || edited || !sourceReady || !oldReady;
  $("qualityTag").hidden = !comparison?.source.flags?.quality4k;
  $("qualityTag").textContent = "实测 4K · 普通视频入库自动加 -4K";
  const sourceCheck = sourceCheckNotice();
  const hint = submitting ? submissionHint(submitting)
    : needsCancellationReceipt ? cancellationRecoveryHint
    : cancelling ? "正在确认任务取消状态。"
    : active ? activeIntakeHint
    : activeNew ? activeNewIntakeHint(comparison.code)
    : sourceCheck ? sourceCheck
    : edited ? "番号已编辑，请先重新匹配。"
    : libraryFileChanged(old) || oldParts?.some(libraryFileChanged) ? "馆藏视频已变化，请重新匹配后再操作。"
    : comparison?.source.probePending ? "正在读取源视频参数，可以先核对番号和资料。"
    : unlistedNew ? "重试前会核对原入库任务。"
    : pendingNew ? pendingNew.active ? "此视频已有入库任务。" : "上次入库未完成，重试将沿用原任务的目标目录。"
      : old?.probePending ? "正在读取馆藏视频参数…"
      : !completeOld ? "馆藏分段未全部就绪，无法替换整组。"
        : comparison && !comparison.source.probe ? "源视频参数无法读取，请重新匹配或打开视频核对。"
      : recommendKeep ? "馆藏是 4K 或更高分辨率，推荐两份都保留。"
        : old?.available && !old.probe ? "馆藏参数暂未读取，核对后仍可替换。" : "";
  $("actionHint").textContent = hint;
  $("actionHint").hidden = !hint;
}

function subtitleStatus(text, error = false) {
  const status = $("sourceSubtitleStatus");
  status.textContent = text;
  status.classList.toggle("error", error);
}

function closeSubtitleReview() {
  const review = subtitleReview;
  review?.controller.abort();
  subtitleReview = null;
  if ($("sourceSubtitles").open) $("sourceSubtitles").close();
  const refresh = review?.deferredComparisonRefresh;
  if (refresh) queueMicrotask(() => {
    const { item, previousPath } = refresh;
    if (review.owner === generation && !subtitleReview && selected === previousPath && queue.get(item.path) === item) {
      void selectItem(item, undefined, { preserveReview: true, previousPath });
    }
  });
}

function refreshSelectedComparison(item) {
  const previousPath = selected;
  if (subtitleReview?.saving || subtitleReview?.deferredComparisonRefresh) {
    subtitleReview.deferredComparisonRefresh = { item, previousPath };
  } else void selectItem(item, undefined, { preserveReview: true, previousPath });
}

function subtitleReviewIsCurrent(review) {
  if (subtitleReview !== review || review.controller.signal.aborted || review.owner !== generation) return false;
  if (review.inline) return selected === review.body.path;
  return $("sourceSubtitles").open && $("code").value.trim() === review.body.code
    && (review.library ? oldId === review.library.id && comparison?.files.includes(review.library) : comparison?.source.path === review.body.path);
}

function startSubtitleReview(source, code, inline = false, library = null) {
  const subtitleCodeConfirmation = library ? undefined : queue.get(source.path)?.subtitleCodeConfirmation;
  subtitleReview = {
    owner: generation, controller: new AbortController(), inline, source, library,
    body: { path: source.path, code, subtitleCodeConfirmation, ...(inline || library ? { subtitleMode: true } : {}) }
  };
  $("sourceSubtitleResults").replaceChildren();
  renderSubtitleAttachments();
  renderLibrarySubtitleCopies(subtitleReview);
  setSubtitleReviewPending(subtitleReview, false);
  subtitleStatus(library ? "字幕将保存到所选馆藏视频旁。" : "字幕将保存到源视频旁，可先打开视频核对。");
}

function openSubtitleReview({ focusRemoval = false, library = null } = {}) {
  if (!comparison?.code || $(library ? "manageLibrarySubtitles" : "manageSourceSubtitles")?.disabled || $("sourceSubtitles").open) return;
  $("sourceSubtitlesTitle").textContent = `${comparison.code} · ${library ? "馆藏字幕" : "源视频字幕"}`;
  $("librarySubtitleVideo").textContent = library?.name || "";
  $("librarySubtitleVideo").hidden = !library;
  startSubtitleReview(library || comparison.source, comparison.code, false, library);
  $("sourceSubtitles").showModal();
  const item = library ? null : queue.get(comparison.source.path);
  if (item) showAutomaticSubtitle(item, subtitleReview);
  if (focusRemoval) $("sourceSubtitleAttachments").querySelector("button")?.focus();
}

function setSubtitleReviewPending(review, pending, saving = false) {
  review.pending = pending;
  review.saving = pending && saving;
  const waiting = pending || Boolean(queue.get(review.body.path)?.automaticSubtitle);
  $("downloadSourceSubtitle").disabled = $("searchSourceSubtitles").disabled = $("importSourceSubtitle").disabled = waiting;
  $("closeSourceSubtitles").disabled = review.saving;
  renderSubtitleReviewMark();
  for (const control of $("sourceSubtitleContent").querySelectorAll(".job-list button")) control.disabled = pending;
}

async function withSubtitleReview(status, operation, { saving = false } = {}) {
  const review = subtitleReview;
  if (!review || review.pending || !subtitleReviewIsCurrent(review) || queue.get(review.body.path)?.automaticSubtitle) return;
  setSubtitleReviewPending(review, true, saving);
  subtitleStatus(status);
  try { await operation(review); }
  catch (error) { if (subtitleReviewIsCurrent(review)) subtitleStatus(error.message, true); }
  finally { if (subtitleReviewIsCurrent(review)) setSubtitleReviewPending(review, false); }
}

function subtitleOption(label, control) {
  const row = node("div", undefined, "job-row");
  row.append(node("span", label));
  if (control) row.append(control);
  return row;
}

function renderSubtitleAttachments() {
  const source = subtitleReview?.inline || subtitleReview?.library ? subtitleReview.source : comparison?.source;
  const names = source?.subtitles || [];
  const list = $("sourceSubtitleAttachments");
  list.hidden = !names.length;
  list.replaceChildren(...names.map((name) => {
    if (!subtitleRemoval) return subtitleOption(name);
    const remove = button("移除外挂", () => void removeSourceSubtitle(name));
    remove.setAttribute("aria-label", `移除外挂 ${name}`);
    return subtitleOption(name, remove);
  }));
}

function renderLibrarySubtitleCopies(review) {
  const list = $("librarySubtitleCopies");
  const source = comparison?.source;
  const names = subtitleCopy && review.library && source?.signature && !source.probePending && source.available !== false
    ? (source.subtitles || []).filter((name) => subtitleExtension.test(name)) : [];
  list.hidden = !names.length;
  list.replaceChildren(...names.map((name) => {
    const copy = button("从待迁移复制", () => void copySubtitleToLibrary(name));
    copy.disabled = Boolean(review.pending);
    copy.setAttribute("aria-label", `从待迁移复制 ${name}`);
    return subtitleOption(name, copy);
  }));
}

function showSubtitleResults(review) {
  const results = review.results;
  $("sourceSubtitleResults").replaceChildren(...results.map((result) =>
    subtitleOption(result.title, button("查看字幕", () => void loadSubtitleFiles(result)))));
  subtitleStatus(results.length ? `找到 ${results.length} 个结果，选择版本查看字幕。` : "未找到此番号的字幕，可以继续洗版。");
}

async function searchSubtitles(review) {
  const result = await api("subtitle-search", review.body, review.controller.signal);
  if (!subtitleReviewIsCurrent(review)) return;
  review.results = result.results || [];
  showSubtitleResults(review);
}

async function loadSubtitleFiles(result) {
  await withSubtitleReview("正在读取可下载的字幕…", async (review) => {
    const data = await api("subtitle-files", { ...review.body, resultId: result.id }, review.controller.signal);
    if (!subtitleReviewIsCurrent(review)) return;
    const files = data.files || [];
    $("sourceSubtitleResults").replaceChildren(button("返回搜索结果", () => showSubtitleResults(review)),
      ...files.map((file) => subtitleOption(`${file.label || "字幕"} · ${file.name}`,
        button(review.inline ? "下载字幕" : "下载并匹配", () => void saveSourceSubtitle("subtitle-download", () => ({ resultId: result.id, fileId: file.id }))))));
    subtitleStatus(files.length ? result.title : "此版本暂无可直接下载的字幕。");
  });
}

function invalidateComparisonSource(view, source) {
  Object.assign(view.source, { probePending: false, available: false });
  const item = queue.get(source.path);
  if (item && sameIntakeDraftSignature(item.signature, source.signature)) {
    delete item.subtitleCodeConfirmation;
    delete item.savedSubtitle;
    delete item.automaticSubtitleReceipt;
  }
}

async function refreshSourceSubtitleComparison(review, name, removed = false) {
  if (review.inline || review.library) {
    const names = review.source.subtitles || [];
    review.source.subtitles = removed ? names.filter((item) => item !== name) : [...new Set([...names, name])];
    if (review.library) { renderTable(); updateActions(); }
    return true;
  }
  try {
    await sourceDetailsRequest;
    if (!subtitleReviewIsCurrent(review)) return false;
    const data = await api("compare", { ...review.body, phase: "source", packageFolder: comparison.package?.folder, looseParts: comparison.package?.loose },
      review.controller.signal);
    if (!subtitleReviewIsCurrent(review)) return false;
    if (review.source.signature && !sameIntakeDraftSignature(review.source.signature, data.source?.signature)) {
      review.sourceChanged = true;
      invalidateComparisonSource(comparison, review.source);
      renderTable(); renderQueue(); updateActions();
      return false;
    }
    comparison.source = data.source;
    comparison.package = data.package;
    const item = queue.get(review.body.path);
    if (item) item.package = data.package;
  } catch {
    if (subtitleReviewIsCurrent(review)) {
      const names = comparison.source.subtitles || [];
      comparison.source.subtitles = removed ? names.filter((item) => item !== name) : [...new Set([...names, name])];
      renderTable(); updateActions();
    }
    return false;
  }
  renderTable(); renderQueue(); updateActions();
  return true;
}

function showSubtitleRefresh(status) {
  if (!Number.isSafeInteger(status?.revision) || !["pending", "current"].includes(status.state)) return;
  if (subtitleLibraryRefresh && (status.revision < subtitleLibraryRefresh.revision
    || status.revision === subtitleLibraryRefresh.revision && !subtitleLibraryRefresh.pending && status.pending)) return;
  subtitleLibraryRefresh = status;
  $("subtitleRefreshNotice").hidden = !status.pending;
  $("subtitleRefreshStatus").textContent = "字幕文件已处理，馆藏待刷新。";
}

async function writeSubtitle(route, body, signal) {
  const result = await api(route, body, signal);
  const status = result.libraryRefresh;
  showSubtitleRefresh(status);
  if (status?.pending && status === subtitleLibraryRefresh) {
    // Reconcile once after the server's single delayed retry. No recurring poll.
    clearTimeout(subtitleRefreshCheck);
    subtitleRefreshCheck = setTimeout(async () => {
      if (!subtitleLibraryRefresh.pending || subtitleLibraryRefresh.revision !== status.revision || !jobsPageActive) return;
      try {
        const { subtitleLibraryRefresh: latest } = await api("config", undefined, AbortSignal.timeout(5000));
        if (!latest?.pending || latest.revision !== status.revision) showSubtitleRefresh(latest);
      } catch { /* Keep the manual refresh available. */ }
    }, 1300);
  }
  return result;
}

async function retrySubtitleRefresh() {
  const status = subtitleLibraryRefresh, button = $("retrySubtitleRefresh");
  if (!status?.pending || button.disabled) return;
  button.disabled = true;
  $("subtitleRefreshStatus").textContent = "正在刷新馆藏…";
  try {
    const { libraryRefresh } = await api("subtitle-refresh", { revision: status.revision }, AbortSignal.timeout(15000));
    if (!libraryRefresh || libraryRefresh.state === "unavailable") throw new Error("馆藏状态暂不可读，请重试。");
    showSubtitleRefresh(libraryRefresh);
    if (subtitleLibraryRefresh !== libraryRefresh) return;
    if (!libraryRefresh.pending) message("馆藏已刷新。");
    else if (libraryRefresh.revision === status.revision) $("subtitleRefreshStatus").textContent = "馆藏刷新失败，可再次尝试。";
  } catch (error) {
    if (subtitleLibraryRefresh === status) $("subtitleRefreshStatus").textContent = error.message;
  } finally { button.disabled = false; }
}

async function copySubtitleToLibrary(name) {
  await withSubtitleReview("正在从待迁移复制字幕…", async (review) => {
    const view = comparison, old = review.library;
    const result = await writeSubtitle("subtitle-copy", { path: view.source.path, name, code: view.code,
      sourceSignature: view.source.signature, subtitleCodeConfirmation: queue.get(view.source.path)?.subtitleCodeConfirmation,
      packageFolder: view.package?.folder, oldId: old.id, oldSignature: old.signature }, review.controller.signal);
    if (!subtitleReviewIsCurrent(review)) return;
    await refreshSourceSubtitleComparison(review, result.name);
    if (!subtitleReviewIsCurrent(review)) return;
    renderSubtitleAttachments();
    subtitleStatus(result.created ? "字幕已复制到馆藏，可播放核对同步。" : "馆藏已有这份字幕。");
  }, { saving: true });
}

async function removeSourceSubtitle(name) {
  await withSubtitleReview("正在备份并移除字幕…", async (review) => {
    const result = await writeSubtitle("subtitle-remove", { ...review.body, name }, review.controller.signal);
    if (!subtitleReviewIsCurrent(review)) return;
    const item = queue.get(review.body.path);
    if (item?.savedSubtitle === name) {
      delete item.savedSubtitle;
      delete item.automaticSubtitleReceipt;
      renderQueue();
    }
    const refreshed = await refreshSourceSubtitleComparison(review, name, true);
    if (!subtitleReviewIsCurrent(review)) return;
    if (review.sourceChanged) {
      closeSubtitleReview();
      message(`${changedDraftSourceError} 已移除 ${name}。备份位置 ${result.backupPath}`, true);
      return;
    }
    renderSubtitleAttachments();
    subtitleStatus(`已移除 ${name}。备份位置 ${result.backupPath}${refreshed ? "" : "。请重新匹配以更新入库预览。"}`);
    if (review.inline && item?.library) void librarySearch.subtitleChanged(item.previewWorkId, false);
  }, { saving: true });
}

async function saveSourceSubtitle(route, input) {
  const direct = route === "subtitle-download-direct";
  await withSubtitleReview(direct ? "正在读取并校验目录字幕…" : "正在校验并保存字幕…", async (review) => {
    const fields = await input?.();
    if (!subtitleReviewIsCurrent(review)) return;
    const result = await writeSubtitle(route, { ...review.body, ...fields }, review.controller.signal);
    if (!subtitleReviewIsCurrent(review)) return;
    if (direct && result.available === false) {
      setSubtitleReviewPending(review, true);
      subtitleStatus("本地 LTX 目录暂无直链，正在按番号查找字幕…");
      await searchSubtitles(review);
      return;
    }
    const refreshed = await refreshSourceSubtitleComparison(review, result.name);
    if (!subtitleReviewIsCurrent(review)) return;
    if (review.sourceChanged) {
      closeSubtitleReview();
      message(`${changedDraftSourceError} 字幕已保存 · ${result.name}`, true);
      return;
    }
    const item = queue.get(review.body.path);
    if (item?.subtitleError) {
      delete item.subtitleError;
      renderQueue();
    }
    if (review.inline || review.library) {
      $("sourceSubtitleResults").replaceChildren();
      renderSubtitleAttachments();
      subtitleStatus(`已保存到视频旁 · ${result.name}`);
      if (item?.library) void librarySearch.subtitleChanged(item.previewWorkId, true);
      return;
    }
    closeSubtitleReview();
    $("manageSourceSubtitles")?.focus();
    message(refreshed ? `已匹配字幕 · ${result.name}。可打开源视频核对。` : "字幕已保存。请重新匹配，更新入库预览。", !refreshed);
  }, { saving: true });
}

function showAutomaticSubtitle(item, review) {
  if (item.savedSubtitle) {
    if (review.inline) review.source.subtitles = [...new Set([...review.source.subtitles, item.savedSubtitle])];
    renderSubtitleAttachments();
    subtitleStatus(`已自动保存到视频旁 · ${item.savedSubtitle}`);
  } else if (item.automaticSubtitle) subtitleStatus("正在检查 LTX 目录字幕…");
  else if (item.subtitleError) subtitleStatus(`${item.subtitleError}。可以手动查找字幕。`, true);
  else if (item.subtitleReason === "no-direct-link") subtitleStatus("本地目录没有字幕直链，可以手动查找字幕。");
  else subtitleStatus("字幕将保存到源视频旁，可先打开视频核对。");
  setSubtitleReviewPending(review, false);
}

function showSavedSubtitleInComparison(view, name) {
  if (!name || !view.source.subtitles || view.source.subtitles.includes(name)) return;
  // Publish a new source snapshot so background comparisons retain the confirmed subtitle.
  view.source = { ...view.source, subtitles: [...view.source.subtitles, name] };
  const bundle = view.package;
  if (bundle && !bundle.subtitles.includes(name)) {
    // Keep the reviewed fingerprints. Prepare verifies the addition against the write receipt.
    view.package = { ...bundle, subtitles: [...bundle.subtitles, name], extras: bundle.extras + 1 };
  }
}

async function downloadAutomaticSubtitle(item, start, signal) {
  const current = () => item.automaticSubtitle === start && queue.get(item.path) === item;
  try {
    if (!current()) return;
    const result = await writeSubtitle("subtitle-download-direct", { path: item.path, code: item.code, automatic: true,
      subtitleCodeConfirmation: item.subtitleCodeConfirmation, subtitleMode: item.library === true }, signal);
    if (!current()) return;
    if (result.name) {
      item.savedSubtitle = result.name;
      if (result.signature) item.automaticSubtitleReceipt = { name: result.name, signature: result.signature };
    }
    item.subtitleReason = result.reason;
  } catch (error) {
    if (current()) item.subtitleError = error.message;
  } finally {
    if (current()) {
      item.automaticSubtitle = item.automaticSubtitleController = null;
      if (item.savedSubtitle && comparison?.source.path === item.path) {
        showSavedSubtitleInComparison(comparison, item.savedSubtitle);
        if (subtitleReview?.library && subtitleReviewIsCurrent(subtitleReview)) renderLibrarySubtitleCopies(subtitleReview);
        renderTable(); updateActions();
      }
      const review = subtitleReview;
      if (review?.body.path === item.path && subtitleReviewIsCurrent(review)) showAutomaticSubtitle(item, review);
      if (item.savedSubtitle || item.subtitleError) renderQueue();
    }
  }
}

function scheduleAutomaticSubtitle(item) {
  if (!item.code || item.error) return;
  const controller = new AbortController();
  let request;
  const start = () => request ??= downloadAutomaticSubtitle(item, start, controller.signal);
  item.automaticSubtitle = start;
  item.automaticSubtitleController = controller;
  automaticSubtitleQueue = automaticSubtitleQueue.then(start);
}

function updateConfirmedCode(item, { code, subtitleCodeConfirmation }) {
  const restart = item.code !== code || (item.subtitleCodeConfirmation && item.subtitleCodeConfirmation !== subtitleCodeConfirmation);
  item.code = code;
  if (!subtitleCodeConfirmation) return;
  item.subtitleCodeConfirmation = subtitleCodeConfirmation;
  if (restart) {
    item.automaticSubtitleController?.abort();
    item.automaticSubtitle = item.automaticSubtitleController = null;
    delete item.savedSubtitle;
    delete item.automaticSubtitleReceipt;
  }
  if (item.automaticSubtitle || item.savedSubtitle) return;
  delete item.subtitleError;
  delete item.subtitleReason;
  scheduleAutomaticSubtitle(item);
}

async function readLocalSubtitle(file) {
  if (!subtitleExtension.test(file.name) || !file.size || file.size > 2 * 1024 * 1024) {
    throw new Error("请选择 2 MiB 以内的 SRT、ASS、SSA 或 VTT 字幕。");
  }
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += 8192) binary += String.fromCharCode(...bytes.subarray(offset, offset + 8192));
  return { name: file.name, contentBase64: btoa(binary) };
}

function beginLibraryDetailsRead(view) {
  const read = {};
  view.libraryDetailsRead = read;
  if (view.libraryDetailsError) renderVersions();
  return read;
}

function clearLibraryDetailsError(view) {
  const notice = $("notice");
  if (view.libraryDetailsError && notice.textContent === view.libraryDetailsError.message && notice.classList.contains("error")) {
    notice.hidden = true;
  }
  delete view.libraryDetailsError;
}

function failLibraryDetails(view, error, refresh = false) {
  view.libraryDetailsError = { message: error.message, refresh };
  view.files = view.files.map((file) => ({ ...file, probePending: false, available: false }));
  message(error.message, true);
}

async function loadComparisonDetails(phase, request, view, item, signal, { targetBeforeRefresh, preserveTags = false } = {}) {
  const initialMetadata = view.metadata;
  const automaticSubtitle = item.automaticSubtitle;
  const libraryRead = phase === "library" ? beginLibraryDetailsRead(view) : null;
  const isCurrent = () => !signal.aborted && comparison === view && (!libraryRead || view.libraryDetailsRead === libraryRead);
  try {
    const data = await api("compare", { ...request, phase }, signal);
    if (!isCurrent()) return;
    if (phase === "source") {
      if (!item.package && item.draftCodeSignature && !sameIntakeDraftSignature(item.draftCodeSignature, data.source?.signature)) {
        delete item.subtitleCodeConfirmation;
        throw new Error(changedDraftSourceError);
      }
      view.source = data.source;
      view.package = item.package = data.package;
      if (!item.package && data.source.signature) item.signature = data.source.signature;
      if ($("notice").textContent === changedDraftSourceError) $("notice").hidden = true;
      if (automaticSubtitle) showSavedSubtitleInComparison(view, item.savedSubtitle);
      if (view.metadata === initialMetadata) {
        const previousTarget = selectedActorTarget() ?? targetBeforeRefresh;
        if (data.metadata || !view.metadata) Object.assign(view, { metadata: data.metadata, actors: data.actors });
        if (data.metadata?.title && data.metadata.actors?.length) {
          item.metadataResult = { code: view.code, metadata: data.metadata, actors: data.actors };
        }
        renderMetadata(previousTarget);
      }
      renderQueue();
    } else {
      if (!Array.isArray(data.files)) throw new Error("馆藏对照响应不完整，请重试读取。");
      const previous = view.files.find((file) => file.id === oldId);
      view.files = data.files;
      view.moreFiles = data.moreFiles;
      if (!preserveTags && $("tagLtx").checked === view.defaultLtx) $("tagLtx").checked = Boolean(view.source.flags.ltx || data.files.some(({ available }) => available));
      if (!view.files.some((file) => file.id === oldId && file.available)) {
        const next = view.files.find((file) => file.available);
        oldId = next?.id || null;
        if (!preserveTags && $("tagA").checked === Boolean(previous?.a)) $("tagA").checked = Boolean(next?.a);
      }
      clearLibraryDetailsError(view);
    }
  } catch (error) {
    if (!isCurrent()) return;
    if (phase === "source") {
      Object.assign(view.source, { probePending: false, available: false });
      message(error.message, true);
    } else failLibraryDetails(view, error);
  }
  if (libraryRead) view.libraryDetailsRead = null;
  if (phase === "source" && subtitleReview?.library && subtitleReviewIsCurrent(subtitleReview)) {
    renderLibrarySubtitleCopies(subtitleReview);
  }
  renderVersions();
  renderTable(); updateActions();
}

async function retryLibraryDetails(view) {
  if (!jobsPageActive || comparison !== view || !view.libraryDetailsError || view.libraryDetailsRead) return;
  if (view.libraryDetailsError.refresh) {
    await refreshLibraryComparison(view.code);
    return;
  }
  const item = queue.get(selected);
  const { signal } = comparisonRequest;
  if (!item || signal.aborted) return;
  await loadComparisonDetails("library", { path: item.path, code: view.code }, view, item, signal, { preserveTags: true });
}

async function selectItem(item, code, { preserveReview = false, previousPath = item.path } = {}) {
  if (!jobsPageActive) return;
  const retry = code === undefined && comparisonRead?.item === item && comparisonRead.itemCode === item.code ? comparisonRead : null;
  const requestedCode = retry?.requestedCode ?? code;
  const sameWork = retry?.sameWork ?? (selected === previousPath && comparison?.code === (requestedCode ?? item.code));
  const review = retry?.review ?? {
    targetBeforeRefresh: sameWork ? selectedActorTarget() : undefined,
    oldBeforeRefresh: sameWork ? oldId : null,
    tagsBeforeRefresh: preserveReview && sameWork ? intakeTags() : null,
    codeBeforeRefresh: preserveReview && sameWork ? $("code").value : null
  };
  const { targetBeforeRefresh, oldBeforeRefresh, tagsBeforeRefresh, codeBeforeRefresh } = review;
  const reading = !dedicatedSubtitle && !item.library ? { item, itemCode: item.code, requestedCode, sameWork, review } : null;
  comparisonRead = reading;
  if (dedicatedSubtitle) $("libraryLocalFiles").open = false;
  librarySearch.setSelectedWork(item.previewWorkId);
  resetSubtitlePreview(item);
  setSubtitleDrawer("subtitle");
  const owner = ++generation;
  comparisonRequest?.abort();
  closeSubtitleReview();
  const controller = new AbortController();
  comparisonRequest = controller;
  const loading = { controller, item, code: dedicatedSubtitle ? requestedCode : undefined };
  comparisonLoading = loading;
  const { signal } = controller;
  selected = item.path; comparison = null; oldId = null;
  renderSubtitleReviewMark();
  if (!sameWork) $("metadataUrl").value = "";
  renderQueue();
  $("subtitlePane").hidden = $("compareBody").hidden = true;
  $("compareEmpty").hidden = false;
  $("compareEmpty").textContent = dedicatedSubtitle ? "正在读取视频旁的字幕…" : "正在按番号查找馆藏…";
  try {
    if (dedicatedSubtitle) {
      const result = await api("subtitle-source", { path: item.path, code: code ?? item.code, subtitleMode: true,
        confirmSubtitleCode: code !== undefined, subtitleCodeConfirmation: code === undefined ? item.subtitleCodeConfirmation : undefined }, signal);
      if (owner !== generation || signal.aborted) return;
      updateConfirmedCode(item, result);
      $("subtitleVideoName").textContent = result.source.name;
      $("subtitleVideoPath").textContent = result.source.path;
      $("subtitleCode").value = result.code;
      $("subtitleCodeForm").hidden = !(result.canConfirmCode ?? !item.library);
      $("inlineSubtitleSlot").hidden = !result.code;
      if (result.code) {
        startSubtitleReview(result.source, result.code, true);
        showAutomaticSubtitle(item, subtitleReview);
      }
      renderSubtitleReviewMark();
      $("subtitlePane").hidden = false;
      $("compareEmpty").hidden = true;
      renderQueue();
      return;
    }
    if (item.library) {
      $("compareEmpty").textContent = "这是已入库的馆藏视频。洗版需要加入待入库的视频。";
      return;
    }
    const request = { path: item.path, code: requestedCode ?? item.pendingCode ?? item.code,
      packageFolder: item.package?.folder, looseParts: item.package?.loose };
    const draftCodeSignature = requestedCode === undefined && !item.package ? item.draftCodeSignature : undefined;
    const result = await api("compare", { ...request, phase: "index", confirmSubtitleCode: requestedCode !== undefined, draftCodeSignature }, signal);
    if (owner !== generation || signal.aborted) return;
    const flags = result?.source?.flags;
    if (typeof result?.code !== "string" || !flags || typeof flags !== "object" || Array.isArray(flags) || !Array.isArray(result.files)) {
      throw new Error("馆藏对照响应不完整，请重试读取。");
    }
    comparisonRead = null;
    comparison = result;
    result.package = item.package;
    delete item.pendingCode;
    if (requestedCode !== undefined && !item.package) item.draftCodeSignature = result.source.signature;
    else if (draftCodeSignature && !sameIntakeDraftSignature(draftCodeSignature, result.source.signature)) {
      delete item.draftCodeSignature;
      delete item.subtitleCodeConfirmation;
    }
    updateConfirmedCode(item, result);
    if (item.metadataResult?.code === result.code && item.metadataResult.metadata) {
      Object.assign(result, { metadata: item.metadataResult.metadata, actors: item.metadataResult.actors });
    }
    oldId = result.files.some(({ id }) => id === oldBeforeRefresh) ? oldBeforeRefresh : result.files[0]?.id || null;
    $("code").value = codeBeforeRefresh ?? result.code;
    result.defaultLtx = Boolean(flags.ltx || result.files.length);
    $("tagLtx").checked = tagsBeforeRefresh?.ltx ?? result.defaultLtx;
    $("tagU").checked = tagsBeforeRefresh?.u ?? Boolean(flags.uncensored);
    $("tagC").checked = tagsBeforeRefresh?.c ?? Boolean(flags.subtitled);
    $("tagA").checked = tagsBeforeRefresh?.a ?? Boolean(result.files.find((file) => file.id === oldId)?.a);
    $("compareBody").hidden = false; $("compareEmpty").hidden = true;
    renderVersions(); renderTable(); renderMetadata(targetBeforeRefresh); renderQueue(); updateActions();
    request.code = result.code;
    const pendingTarget = selectedActorTarget() ? undefined : targetBeforeRefresh;
    sourceDetailsRequest = loadComparisonDetails("source", request, result, item, signal, { targetBeforeRefresh: pendingTarget });
    await Promise.all([
      sourceDetailsRequest,
      result.files.length ? loadComparisonDetails("library", request, result, item, signal, { preserveTags: Boolean(tagsBeforeRefresh) }) : null
    ]);
  } catch (error) {
    if (owner !== generation || signal.aborted) return;
    if (dedicatedSubtitle && code !== undefined) {
      $("subtitlePane").hidden = false;
      $("inlineSubtitleSlot").hidden = true;
      $("compareEmpty").hidden = true;
      message(error.message, true);
    } else {
      const empty = $("compareEmpty");
      empty.textContent = error.message;
      if (reading && comparisonRead === reading) {
        const retryButton = button("重试读取", () => {
          if (retryButton.isConnected && comparisonRead === reading && queue.get(item.path) === item) void selectItem(item);
        });
        empty.append(" ", retryButton);
      }
    }
  } finally {
    if (comparisonLoading === loading) comparisonLoading = null;
  }
}

async function selectLibrarySubtitleVideo(video, workId, signal) {
  if (subtitleReview?.saving) throw new Error("字幕正在保存，请稍后再选视频。");
  const owner = generation;
  const data = await api("scan", { path: video.sourcePath, subtitleMode: true, locateReplacement: true }, signal);
  if (signal.aborted || owner !== generation) return false;
  if (subtitleReview?.saving) throw new Error("字幕正在保存，请稍后再选视频。");
  const [item] = data.items;
  if (item?.error || !item?.library || data.items.length !== 1) throw new Error(item?.error || "此馆藏视频当前不可用，请重新搜索。");
  if (jobs.some((job) => job.active && job.source === item.path)) throw new Error("此视频正在迁移，请稍后再试。");
  if (!queue.has(item.path)) queue.set(item.path, item);
  const queued = queue.get(item.path);
  queued.previewWorkId = workId;
  queued.previewVideoId = item.indexed === false ? undefined : video.id;
  await selectItem(queued);
  if (!signal.aborted && selected === item.path && !$("subtitlePane").hidden
    && (!dedicatedSubtitle || $("bench").dataset.subtitleDrawer === "subtitle")) $("subtitleVideoName").focus();
  return true;
}

function setSubtitleDrawer(view) {
  if (!dedicatedSubtitle) return;
  subtitleNavigation++;
  $("bench").dataset.subtitleDrawer = view;
  $("libraryFilePicker").hidden = view !== "files";
  if (view !== "files") libraryFileList = null;
  if (view) $("reviewPane").scrollTop = 0;
  subtitleAdvanceStatus();
}

function showLibraryFiles(work, choices, videos, reload) {
  resetSubtitlePreview();
  const paths = new Set(videos.map(({ sourcePath }) => intakeDraftPathKey(sourcePath)));
  const fileList = libraryFileList = { work, reload, deletes: [], paths };
  $("libraryFilePickerTitle").textContent = work.title || work.directoryName;
  const rows = choices.map((pick, index) => {
    const video = videos[index];
    const row = node("div", undefined, "library-file-choice");
    row.append(pick);
    if (videos.length > 1 && video.id && Number.isSafeInteger(video.size)) {
      const remove = button("删除此文件", () => void prepareLibraryVideoDelete(fileList, video, remove), "danger library-file-delete");
      remove.setAttribute("aria-label", `删除此文件：${video.name}`);
      fileList.deletes.push({ path: video.sourcePath, button: remove, pick });
      row.append(remove);
    }
    return row;
  });
  $("libraryFileChoices").replaceChildren(...(rows.length ? rows : [node("p", "这部作品没有可用的本地视频。", "queue-empty")]));
  setSubtitleDrawer("files");
  librarySearch.setSelectedWork(work.id);
  updateLibraryDeleteButtons();
  $("libraryFilePickerTitle").focus();
}

function updateLibraryDeleteButtons() {
  for (const { path, button: control, pick } of libraryFileList?.deletes || []) {
    control.hidden = !libraryVideoDeletion;
    const deleting = [...pendingLibraryDeletes.values()].some((job) => job.source === path)
      || jobs.some((job) => job.active && job.source === path);
    control.disabled = Boolean(libraryFileList.preparing || deleting);
    pick.disabled = deleting;
  }
  renderSubtitleReviewMark();
}

async function prepareLibraryVideoDelete(fileList, video, control) {
  if (!libraryVideoDeletion || fileList !== libraryFileList || control.disabled || $("confirm").open) return;
  const dialogOwner = ++jobDialogRevision;
  const navigation = subtitleNavigation;
  const ownsPicker = () => dialogOwner === jobDialogRevision && navigation === subtitleNavigation
    && fileList === libraryFileList && !$("confirm").open;
  fileList.preparing = true;
  updateLibraryDeleteButtons();
  try {
    const job = await prepareIntakePlan({ action: "discardLibraryVideo", workId: String(fileList.work.id),
      videoId: String(video.id), path: video.sourcePath, size: video.size, modifiedAt: video.modifiedAt || "" }, ownsPicker);
    if (!job) return;
    if (!ownsPicker()) await discardFreshPlan(job, { quiet: true });
    else if (job.missingSource) await submitJob(job);
    else askConfirmation(job, true);
  } catch (error) {
    if (ownsPicker()) message(error.message, true);
  }
  finally { fileList.preparing = false; updateLibraryDeleteButtons(); }
}

function closeSubtitleDrawer() {
  resetSubtitlePreview();
  setSubtitleDrawer("");
  librarySearch.cancelSelection();
  librarySearch.focusLastWork();
}

function resetSubtitlePreview(item) {
  $("subtitlePreview").replaceChildren();
  $("subtitlePreview").hidden = true;
  $("subtitlePreviewButton").hidden = !(dedicatedSubtitle && item?.previewWorkId && item?.previewVideoId);
  $("subtitlePreviewButton").textContent = "播放确认";
}

function currentSubtitleWorkId() {
  const view = $("bench").dataset.subtitleDrawer;
  const id = view === "files" ? libraryFileList?.work.id : view === "subtitle" ? queue.get(selected)?.previewWorkId : "";
  return String(id || "");
}

function renderSubtitleReviewMark() {
  const workId = queue.get(selected)?.previewWorkId;
  const mark = $("markSubtitleReviewed");
  mark.hidden = !(dedicatedSubtitle && workId);
  mark.disabled = Boolean(subtitleReview?.saving || advancingSubtitleWork);
  const reviewed = librarySearch.isReviewed(workId);
  mark.textContent = reviewed ? "撤销已查无中字" : "标记已查无中字";
  const next = $("nextSubtitleWork");
  next.hidden = !currentSubtitleWorkId();
  next.disabled = mark.disabled || Boolean(libraryFileList?.preparing);
  const markAndNext = $("markAndNextSubtitleWork");
  markAndNext.hidden = mark.hidden || reviewed;
  markAndNext.disabled = next.disabled;
}

function subtitleAdvanceStatus(text = "", error = false) {
  const status = $("subtitleAdvanceStatus");
  status.textContent = text;
  status.hidden = !text;
  status.classList.toggle("error", error);
}

async function advanceSubtitleWork(markReviewed) {
  const workId = currentSubtitleWorkId();
  if (!workId || advancingSubtitleWork || subtitleReview?.saving || libraryFileList?.preparing) return;
  const trigger = $(markReviewed ? "markAndNextSubtitleWork" : "nextSubtitleWork");
  const hadFocus = document.activeElement === trigger;
  if (markReviewed) {
    try { librarySearch.setReviewed(workId, true); }
    catch { subtitleAdvanceStatus("浏览器无法保存核查标记，请检查本地存储设置。", true); return; }
  }
  const owner = generation;
  const isCurrent = () => owner === generation && workId === currentSubtitleWorkId() && !subtitleReview?.saving;
  advancingSubtitleWork = true;
  renderSubtitleReviewMark();
  const status = $("subtitleAdvanceStatus");
  const loading = "正在读取下一部作品…";
  subtitleAdvanceStatus(loading);
  try {
    const result = await librarySearch.openNextWork(workId, isCurrent);
    if (!isCurrent()) return;
    if (result === "last") subtitleAdvanceStatus("已到当前筛选结果的最后一部。");
    if (result === "outside") subtitleAdvanceStatus("这部作品不在当前筛选结果中，请从馆藏列表重新选择。");
  } catch (error) {
    if (isCurrent()) subtitleAdvanceStatus(error.message, true);
  } finally {
    if (status.textContent === loading) subtitleAdvanceStatus();
    advancingSubtitleWork = false;
    renderSubtitleReviewMark();
    if (hadFocus && isCurrent() && !status.hidden && document.activeElement === document.body) {
      $("nextSubtitleWork").focus({ preventScroll: true });
    }
  }
}

$("markSubtitleReviewed").addEventListener("click", () => {
  const workId = queue.get(selected)?.previewWorkId;
  if (!dedicatedSubtitle || !workId || subtitleReview?.saving || advancingSubtitleWork) return;
  try {
    librarySearch.setReviewed(workId, !librarySearch.isReviewed(workId));
  } catch {
    message("浏览器无法保存核查标记，请检查本地存储设置。", true);
  }
});
$("nextSubtitleWork").addEventListener("click", () => void advanceSubtitleWork(false));
$("markAndNextSubtitleWork").addEventListener("click", () => void advanceSubtitleWork(true));

$("subtitlePreviewButton").addEventListener("click", () => {
  const item = queue.get(selected);
  if (!item?.previewWorkId || !item.previewVideoId) return;
  const preview = $("subtitlePreview");
  const frame = document.createElement("iframe");
  const params = new URLSearchParams({ workId: item.previewWorkId, videoId: item.previewVideoId, preview: "1", t: "0" });
  frame.src = `/player.html?${params}`;
  frame.title = `播放确认 · ${item.name}`;
  frame.allow = "autoplay";
  frame.allowFullscreen = true;
  preview.replaceChildren(frame);
  preview.hidden = false;
  $("subtitlePreviewButton").textContent = "重新载入播放";
});

function showUnmatched(unmatched) {
  const host = $("unmatched");
  host.replaceChildren(); host.hidden = !unmatched.length;
  if (!unmatched.length) return;
  const rows = node("div");
  host.append(button("关闭", () => { host.hidden = true; }), rows);
  for (const item of unmatched) {
    const row = node("div");
    const choices = item.candidates.map((path) => button(path, async () => {
      for (const choice of choices) choice.disabled = true;
      const found = await addToQueue({ path }, { fromCandidate: true });
      if (!row.isConnected) return;
      if (found) {
        row.remove();
        if (!rows.childElementCount) host.hidden = true;
      } else {
        for (const choice of choices) choice.disabled = false;
      }
    }));
    row.append(node("p", `${item.name} · ${choices.length ? "匹配到多份，请点选确切路径" : "未自动定位，请粘贴完整路径"}`), ...choices);
    rows.append(row);
  }
}

async function addToQueue(input, { fromCandidate = false } = {}) {
  const { signal } = sourceScanController;
  if (signal.aborted) return;
  const owner = ++scanGeneration;
  const navigation = subtitleNavigation;
  const inputPath = intakeDraftPathKey(input.path);
  if (inputPath) scanInputs.set(inputPath, owner);
  scansInFlight++;
  try {
    message(dedicatedSubtitle && input.path ? "正在核对本机路径…" : "正在定位本机视频…");
    const data = await api("scan", dedicatedSubtitle ? { ...input, subtitleMode: true } : input, signal);
    if (signal.aborted || scanInputs.get(inputPath) > owner) return;
    const isFresh = (paths) => !paths.some((path) => scanInputs.get(path) > owner || scanResults.get(path) > owner);
    const scanItems = data.items.filter((item) => {
      const paths = intakeItemPaths(item);
      if (!isFresh(paths)) return false;
      for (const path of paths) scanResults.set(path, owner);
      return true;
    });
    const boundDrafts = dedicatedSubtitle ? new Map() : matchingBoundScanDrafts(scanItems);
    const boundJobs = boundDrafts.size ? await readBoundScanJobs(boundDrafts, signal) : null;
    if (signal.aborted || scanInputs.get(inputPath) > owner) return;
    const freshItems = boundJobs ? scanItems.filter((item) => isFresh(intakeItemPaths(item))) : scanItems;
    const cancellationPaths = cancellationDraftPaths();
    const eligible = cancellationPaths.size ? freshItems.filter((item) =>
      !intakeItemPaths(item).some((path) => cancellationPaths.has(path))) : freshItems;
    const waitingForReceipt = new Set();
    const foundCandidate = () => fromCandidate && eligible.some((item) => !item.error && !waitingForReceipt.has(item)
      && intakeItemPaths(item).includes(inputPath));
    const currentJobs = draftJobs();
    const running = currentJobs.filter((job) => job.active);
    const live = new Set(running.flatMap((job) => [job.source, ...(job.package?.videos ?? []).map(({ path }) => path)]).map(intakeDraftPathKey));
    const liveFolders = new Set(running.filter((job) => job.package?.folder).map((job) => intakeDraftPathKey(job.package.folder)));
    const freeItems = eligible.filter((item) => !live.has(intakeDraftPathKey(item.path))
      && !item.package?.videos.some(({ path }) => live.has(intakeDraftPathKey(path)))
      && !liveFolders.has(intakeDraftPathKey(item.package?.folder)));
    if (owner !== scanGeneration && !freeItems.length) return foundCandidate();
    const released = new Set(), completed = new Set();
    const currentEntries = boundJobs ? new Set(queueDraft.entries) : null;
    const items = boundJobs ? freeItems.filter((item) => {
      let waiting = false, done = false;
      for (const entry of boundDrafts.get(item) || []) {
        const checked = boundJobs.get(entry.jobId);
        const receipt = checked?.state === "completed" && !checked.active ? checked : known.get(entry.jobId) || checked;
        if (receipt === undefined) waiting = true;
        else if (!receipt || !intakeDraftJobOwns(entry, [receipt])) {
          if (currentEntries.has(entry)) released.add(entry);
        } else if (receipt.state === "completed" && !receipt.active) {
          if (currentEntries.has(entry)) completed.add(entry);
          done = true;
        } else waiting = true;
      }
      if (waiting) waitingForReceipt.add(item);
      return !waiting && !done;
    }) : freeItems;
    if (completed.size) {
      queueDraft = { ...queueDraft, entries: queueDraft.entries.filter((entry) => !completed.has(entry)) };
      draftFailures = draftFailures.filter(({ entry }) => !completed.has(entry));
    }
    const queuedByPath = new Map(Array.from(queue.values(), (item) => [intakeDraftPathKey(item.path), item]));
    const savedDrafts = new Map(queueDraft.entries.filter((entry) => !entry.jobId || released.has(entry))
      .map((entry) => [intakeDraftPathKey(entry.path), entry]));
    let refresh = null;
    for (const scanned of items) {
      const key = intakeDraftPathKey(scanned.path);
      const previous = queuedByPath.get(key);
      const item = previous && previous.path !== scanned.path ? { ...scanned, path: previous.path } : scanned;
      const sameStandalone = previous && !previous.error && !previous.package && !item.error && !item.package;
      if (!dedicatedSubtitle && sameStandalone && standaloneSourceChanged(previous, item)) {
        retireChangedStandalone(previous, item);
        if (previous.metadataResult?.code === item.code) item.metadataResult = previous.metadataResult;
        queue.set(item.path, item);
        queuedByPath.set(key, item);
        scheduleAutomaticSubtitle(item);
        if (selected === item.path) refresh = item;
        continue;
      }
      const recheckStandalone = !dedicatedSubtitle && sameStandalone && selected === item.path && inputPath && data.items.length === 1;
      if (previous && !previous.error && !item.package && (item.error || !previous.package) && !recheckStandalone) continue;
      const packageChanged = Boolean(item.package) !== Boolean(previous?.package)
        || item.package?.mediaFingerprint !== previous?.package?.mediaFingerprint;
      if (selected === item.path && (packageChanged || recheckStandalone)) refresh = previous || item;
      if (item.package?.loose) {
        const otherParts = new Set(item.package.videos.slice(1).map(({ path }) => intakeDraftPathKey(path)));
        for (const partKey of otherParts) {
          const part = queuedByPath.get(partKey);
          if (!part) continue;
          if (part.path === selected) refresh = previous || item;
          queue.delete(part.path);
          queuedByPath.delete(partKey);
        }
      }
      if (previous && !previous.error) {
        const confirmedCode = previous.code && (previous.subtitleCodeConfirmation || recheckStandalone) ? { code: previous.code } : {};
        Object.assign(previous, item, { package: item.package }, confirmedCode);
      }
      else {
        const saved = !dedicatedSubtitle && savedDrafts.get(key);
        const scannedCode = item.code;
        const restored = saved && !intakeDraftJobOwns(saved, currentJobs) && restoreStandaloneDraftCode(item, saved);
        queue.set(item.path, item);
        queuedByPath.set(key, item);
        // A draft's code can restore the comparison, but it carries no subtitle write confirmation.
        if (!restored || item.code === scannedCode) scheduleAutomaticSubtitle(item);
      }
    }
    renderQueue();
    if (owner === scanGeneration) {
      if (!fromCandidate) showUnmatched(data.unmatched);
      const ads = items.reduce((total, item) => total + (item.package?.ads.length || 0), data.skippedAds?.length || 0);
      const alreadyQueued = eligible.length - freeItems.length;
      const awaitingCancellation = freshItems.length - eligible.length;
      const status = alreadyQueued === 1 && freshItems.length === 1 && freshItems[0].code
        ? `${freshItems[0].code} 已在执行队列`
        : `识别 ${freshItems.length} 项${alreadyQueued ? `，其中 ${alreadyQueued} 项已在执行队列` : ""}`;
      const cancellationNote = awaitingCancellation ? `，${awaitingCancellation} 项取消结果尚未确认，请使用「恢复待核对清单」` : "";
      const completedNote = completed.size ? `，${completed.size} 项原任务已完成` : "";
      const receiptNote = waitingForReceipt.size ? `，${waitingForReceipt.size} 项仍需核对原任务，请使用「恢复待核对清单」` : "";
      message(`${status}${cancellationNote}${completedNote}${receiptNote}${ads ? `，已过滤 ${ads} 个广告` : ""}${data.unmatched.length ? `，${data.unmatched.length} 份待手动定位` : ""}。`);
    }
    if (dedicatedSubtitle) {
      const scanned = items.find((item) => !item.error);
      const first = scanned && queuedByPath.get(intakeDraftPathKey(scanned.path));
      if (first && owner === scanGeneration && navigation === subtitleNavigation && !subtitleReview?.saving) {
        librarySearch.cancelSelection();
        void selectItem(first);
      }
    } else if (refresh) refreshSelectedComparison(refresh);
    else if (!selected) {
      const first = [...queue.values()].find((item) => !item.error);
      if (first) void selectItem(first);
    }
    return foundCandidate();
  } catch (error) { if (!signal.aborted && owner === scanGeneration) message(error.message, true); }
  finally {
    if (!signal.aborted && --scansInFlight === 0) {
      scanInputs.clear();
      scanResults.clear();
    }
  }
}

const fileDescriptor = (file, relative = "") => ({ name: file.name, size: file.size, modified: file.lastModified, relative });

async function droppedFiles(transfer) {
  const files = [];
  const entries = [...transfer.items].map((item) => item.webkitGetAsEntry?.()).filter(Boolean);
  if (!entries.length) return [...transfer.files].filter((file) => videoExtension.test(file.name)).map((file) => fileDescriptor(file, file.webkitRelativePath));
  async function walk(entry, directoryDrop) {
    if (entry.isFile && videoExtension.test(entry.name)) {
      if (files.length >= 120) throw new Error("一次最多核对 120 份视频。");
      const file = await new Promise((resolve, reject) => entry.file(resolve, reject));
      files.push(fileDescriptor(file, directoryDrop ? entry.fullPath.replace(/^\//, "") : ""));
    } else if (entry.isDirectory && !/^[.$]/.test(entry.name)) {
      const reader = entry.createReader();
      while (true) {
        const batch = await new Promise((resolve, reject) => reader.readEntries(resolve, reject));
        if (!batch.length) break;
        for (const child of batch) await walk(child, true);
      }
    }
  }
  for (const entry of entries) await walk(entry, entry.isDirectory);
  return files;
}

function requestedMarks() {
  return Object.fromEntries(markFields.map(([id, tag]) => [tag, $(id).checked && !$(id).disabled]));
}

function openMarkDialog(file) {
  const input = { action: "mark", path: selected, code: comparison?.code, oldId: file.id };
  const review = { owner: generation, input, libraryTargets: [libraryTargetSnapshot(file)] };
  if (markReview || !reviewPlanIsCurrent(review)) return;
  markReview = review;
  $("markName").textContent = file.name;
  for (const [id, , flag] of markFields) $(id).checked = $(id).disabled = Boolean(file.marks[flag]);
  $("markPreview").disabled = true;
  $("markLibrary").returnValue = "";
  $("markLibrary").showModal();
}

function historicalPlanHint(job, check = null) {
  if (jobsReadError) return "迁移记录刷新失败，请重试后再提交。";
  if (check?.pending) return "正在核对这条迁移记录…";
  if (check?.error) return "这条迁移记录暂时无法读取，请重试后再提交。";
  const latest = known.get(job.id) || check?.receipt;
  return latest?.state === "prepared" && !latest.active ? "" : "此任务已不处于待确认状态，请返回后重新核对。";
}

function updateConfirmation() {
  if (!confirmation) return;
  const { job, fresh, historyCheck } = confirmation;
  if ((known.get(job.id) || historyCheck?.receipt)?.state === "completed") confirmation.completed = true;
  $("confirmJobsRetry").hidden = fresh || !(jobsReadError || historyCheck?.error) || confirmation.completed;
  $("confirmJobsRetry").disabled = Boolean(jobsRead || historyCheck?.pending);
  const hint = confirmation.completed ? "此任务已完成。"
    : cancellationPending(job.source, job.package) ? "正在确认任务取消状态。"
    : hasActiveIntakeJob(job.source, job.package) ? activeIntakeHint
    : job.action === "new" && hasActiveNewIntake(job.code) ? activeNewIntakeHint(job.code)
    : completionCheckHint(job) || (fresh ? "" : historicalPlanHint(job, historyCheck));
  const status = $("confirmQueueHint");
  if (status.textContent === hint) return;
  $("confirmRun").disabled = Boolean(hint);
  status.textContent = hint;
  status.hidden = !hint;
}

function retireHistoricalCheck(current = confirmation) {
  if (!current?.historyCheck) return;
  current.historyCheck.controller.abort();
  current.historyCheck = null;
}

async function checkOmittedHistoricalPlan({ retry = false } = {}) {
  const current = confirmation;
  if (!current || current.fresh || current.completed || jobsReadError || !$("confirm").open) return false;
  if (known.has(current.job.id)) {
    retireHistoricalCheck(current);
    return true;
  }
  if (current.historyCheck && (!retry || current.historyCheck.pending)) return false;
  const check = { controller: new AbortController(), pending: true, receipt: null, error: false };
  current.historyCheck = check;
  const isCurrent = () => confirmation === current && current.historyCheck === check && $("confirm").open;
  updateConfirmation();
  try {
    const receipt = await readJobReceipt(current.job.id, check.controller.signal);
    if (!isCurrent()) return false;
    check.receipt = receipt;
    return true;
  } catch (error) {
    if (!isCurrent()) return false;
    check.error = error.status !== 404;
    return !check.error;
  } finally {
    if (isCurrent()) {
      check.pending = false;
      updateConfirmation();
    }
  }
}

function askConfirmation(job, fresh = false, review = null) {
  confirmation = { job, fresh, review, completed: false };
  const oldPaths = job.oldPaths || (job.old ? [job.old] : []);
  const byFile = job.libraryRemoval?.mode === "files";
  const groupMove = job.package?.loose ? `校验并入库 ${job.package.videos.length} 段视频和配套字幕，随后移除这些源文件` : "";
  if ($("history").open) $("history").close();
  $("confirmTitle").textContent = actionLabel(job);
  $("confirmRun").textContent = job.missingSource ? "移除记录" : job.action === "discardLibraryVideo" ? "永久删除" : "确认提交";
  $("confirmText").textContent = byFile
    ? `馆藏目录共用。将永久删除${job.package ? "整个下载包" : "下列待迁移文件"}和 ${job.code} 的 ${job.libraryRemoval.videos} 个馆藏视频、${job.libraryRemoval.files - job.libraryRemoval.videos} 个馆藏配套文件。保留共用目录和其他作品。`
    : job.action === "discardBoth"
    ? `这会永久删除${job.package ? "整个下载包" : "待迁移视频"}和所选馆藏文件夹。馆藏文件夹里有 ${job.libraryRemoval.videos} 份视频，共 ${job.libraryRemoval.files} 个文件。`
    : job.missingSource ? "这个视频已不在原路径。确认后会移除这条馆藏记录。"
    : job.action === "discardLibraryVideo" ? "这会永久删除下面这一份视频。其他视频和外挂字幕会保留。"
    : job.action === "discard" ? (job.package ? "这会永久删除整个下载包及其所有内容。" :
      job.discardSubtitles?.length ? "这会永久删除源视频和下列源外挂字幕。" : "这会永久删除这个源视频。")
    : job.action === "mark" ? "确认后立即重命名所选馆藏及同名外挂字幕，并同步馆藏索引。"
      : job.package ? `${groupMove ? `${groupMove}。` : `移动 ${job.package.videos.length} 份正片和配套字幕。入库后清理已核对的下载包文件，新增或变动的文件会留在原目录。`}${job.replaces4k ? "所选旧馆藏为 4K 或更高分辨率，也会被移除。" : job.old ? "所选旧馆藏也会被移除。" : ""}`
      : job.replaces4k ? "所选馆藏为 4K 或更高分辨率。新视频校验并写入馆藏后，会移除这份馆藏和源文件。"
      : job.action === "replace" ? "新视频校验并写入馆藏后，会移除所选旧视频和源文件。"
        : "校验并写入馆藏后，会移除源文件。";
  if (oldPaths.length > 1) {
    const incoming = groupMove || (job.package ? `校验并入库 ${job.package.videos.length} 份正片及配套字幕，随后清理已核对的下载包文件` : "校验并入库新视频，随后移除源文件");
    $("confirmText").textContent = `${incoming}，并一起移除下列 ${oldPaths.length} 段馆藏视频。${job.replaces4k ? "其中有 4K 或更高分辨率的视频。" : ""}`;
  }
  if (job.oldQualityUnknown) {
    $("confirmText").textContent = `旧馆藏参数未能读取。请核对所选文件后确认替换。${$("confirmText").textContent}`;
  }
  $("confirmPaths").replaceChildren();
  const paths = job.action === "discardBoth" ? [
    [job.package ? "将删除的下载包" : "将删除的源视频", job.package?.folder || job.source],
    ...(byFile ? [
      ...job.libraryRemoval.sourceCompanions.map(file => ["将删除的源配套文件", file]),
      ...job.libraryRemoval.paths.map((file, index) => [index < job.libraryRemoval.videos ? "将删除的馆藏视频" : "将删除的馆藏配套文件", file])
    ] : [["将删除的馆藏文件夹", job.libraryRemoval.folder]])
  ] : job.action === "discardLibraryVideo" ? [[job.missingSource ? "缺失的视频" : "将删除的视频", job.source]]
    : job.action === "mark" ? [["当前馆藏", job.source], ["新文件名", job.target]]
    : [...(job.package?.loose ? job.package.videos.map(({ path }, index) => [`源分段 ${index + 1}`, path])
      : [[job.package ? "将删除的源文件夹" : "源文件", job.package?.folder || job.source]]),
      ...(job.discardSubtitles || []).map((file) => ["将删除的源外挂", file]),
      ...oldPaths.map((path, index) => [oldPaths.length > 1 ? `替换的馆藏分段 ${index + 1}/${oldPaths.length}` : "替换的旧视频", path]),
      ["入库位置", job.target]];
  if (job.target && ["new", "keep", "replace", "mark"].includes(job.action)) {
    $("confirmText").textContent += " 视频和配套字幕的完整路径上限为 240 个字符，超长时会缩短文件名。";
  }
  const subtitles = (job.subtitleConflicts || []).map((item) => item.disposition === "deduplicated"
    ? ["同名字幕内容相同，保留一份", item.target]
    : ["原馆藏字幕备份", item.backup]);
  for (const [label, value] of [...paths, ...subtitles,
    ...job.items.slice(1).map((item) => [item.retainedSubtitle ? "沿用馆藏字幕（时间轴原样保留）"
      : job.package?.videos.some((part) => part.path === item.source) ? "分段入库位置" : "配套文件", item.target])]) {
    if (value) $("confirmPaths").append(node("dt", label), node("dd", value));
  }
  $("discardReasonFields").hidden = job.action !== "discard";
  if (job.action === "discard") {
    $("discardChoices").replaceChildren(...Object.entries(discardReasons).map(([key, text]) => {
      const label = node("label"), input = node("input");
      input.type = "checkbox";
      input.value = key;
      input.checked = Boolean(job.discardReasons?.includes(key));
      label.append(input, text);
      return label;
    }));
    $("discardLtx").checked = Boolean(job.discardLtx);
  }
  updateConfirmation();
  $("confirm").showModal();
  ($("confirmRun").disabled || isDiscard(job.action) || oldPaths.length > 1 || job.replaces4k || job.oldQualityUnknown ? $("confirmBack") : $("confirmRun")).focus();
}

async function loadMetadata(owner, detailUrl = "") {
  const code = comparison.code;
  const item = queue.get(selected);
  message(detailUrl ? "正在使用 115Chrome 读取 JavDB 详情页…" : "正在使用 115Chrome 查询 JavDB 资料…");
  const data = await api("metadata", { path: selected, code, detailUrl: detailUrl || undefined });
  if (owner !== generation || $("code").value.trim() !== code) return false;
  const previousTarget = selectedActorTarget();
  Object.assign(comparison, data);
  renderMetadata(previousTarget);
  if (item?.code === code && queue.get(selected) === item && data.metadata) {
    item.metadataResult = { code, metadata: data.metadata, actors: data.actors };
    renderQueue();
  }
  return true;
}

function intakeTags() {
  return { ltx: $("tagLtx").checked, u: $("tagU").checked, c: $("tagC").checked, a: $("tagA").checked };
}

function libraryTargetSnapshot({ id, path, signature }) {
  return { id, path: intakeDraftPathKey(path), signature };
}

function reviewPlanIsCurrent({ owner, input, libraryTargets }) {
  if (owner !== generation || !comparison || selected !== input.path) return false;
  if (input.action !== "discard" && $("code").value.trim() !== input.code) return false;
  if (libraryTargets.some(({ id, path, signature }) => {
    const current = comparison.files.find((file) => file.id === id);
    return !libraryFileReady(current) || intakeDraftPathKey(current.path) !== path
      || signature && !sameIntakeDraftSignature(signature, current.signature);
  })) return false;
  if (input.action === "new") {
    const actor = selectedActorTarget();
    if (actor?.folder !== input.actorFolder || actor?.name !== input.actorName) return false;
  } else if (input.action !== "discard" && oldId !== input.oldId) return false;
  if (isDiscard(input.action) || input.action === "mark") return true;
  const tags = intakeTags();
  return Object.entries(input.tags).every(([tag, value]) => tags[tag] === value);
}

function discardFreshPlan(job, options) {
  const latest = known.get(job.id);
  if (!latest || (!latest.active && latest.state === "prepared")) return cancelJob(job, false, { ...options, preparedOnly: true });
}

function cancelReviewPlan(job, { input }) {
  const removedNotice = selected === input.path ? "核对选项已变化，请重新预览。" : undefined;
  return discardFreshPlan(job, { removedNotice });
}

async function retryUnlistedNewIntake(id) {
  const view = comparison, { signal } = comparisonRequest;
  const isCurrent = () => !signal.aborted && comparison === view && view.source.migration?.jobId === id
    && $("code").value.trim() === view.code && currentSourceReady();
  let job;
  try { job = await readJobReceipt(id, signal); }
  catch (error) {
    if (!isCurrent()) return;
    if (error.status !== 404) throw error;
    view.source.migration = null;
    renderTable();
    message("原任务已移除，可以重新预览入库方案。");
    return;
  }
  if (!isCurrent()) return;
  if (!isNewIntakeForSource(job, view) || job.state === "prepared" && !job.active) {
    view.reviewedUnlistedJobId = id;
    message("原任务无法用于本次重试，可以重新预览入库方案。");
  } else if (job.active) {
    known.set(id, job);
    jobsRevision += 1;
    void refreshJobs();
  } else if (job.state === "completed") refreshJobComparison(job);
  else if (failedStates.has(job.state)) await submitJob(job);
}

async function prepareAction(action, tags) {
  if (!currentSourceReady() || isBusy() || submissionForSource(selected) || cancellationPending(selected)
    || hasActiveIntakeJob(selected, comparison.package)) return;
  if (action === "new" && hasActiveNewIntake(comparison.code)) return;
  const dialogOwner = ++jobDialogRevision;
  const owner = generation, item = queue.get(selected);
  busyOwner = owner; updateActions();
  try {
    if (action === "new") {
      const pendingNew = pendingNewIntake();
      if (pendingNew) {
        if (!pendingNew.active) await submitJob(pendingNew);
        return;
      }
      const unlistedId = unlistedNewIntakeId();
      if (unlistedId) {
        await retryUnlistedNewIntake(unlistedId);
        return;
      }
    }
    if (action !== "mark" && item?.automaticSubtitle) {
      $("actionHint").textContent = "正在检查当前视频的自动字幕…";
      $("actionHint").hidden = false;
      await item.automaticSubtitle();
      if (owner !== generation || (action !== "discard" && $("code").value.trim() !== comparison.code)) return;
    }
    if (action === "new") {
      if (!comparison.actors.length && !await loadMetadata(owner, $("metadataUrl").value.trim())) return;
      if (!comparison.actors.length) throw new Error("资料已找到，但没有可用的归档目录");
      if ($("actorTarget").value === "") {
        message("资料已找到，请选择人物和归档目录。");
        $("actorTarget").focus();
        return;
      }
    }
    if (dialogOwner !== jobDialogRevision || !currentSourceReady() || cancellationPending(selected)
      || hasActiveIntakeJob(selected, comparison.package)) return;
    if (action === "new" && (hasActiveNewIntake(comparison.code) || pendingNewIntake() || unlistedNewIntakeId())) return;
    const actor = selectedActorTarget();
    const old = comparison.files.find((file) => file.id === oldId);
    const parts = action === "replace" && old?.partIds?.map((id) => comparison.files.find((file) => file.id === id));
    const libraryFiles = action === "new" || action === "discard" ? [] : parts || [old];
    if (!libraryFiles.every(libraryFileReady)) return;
    const oldParts = parts ? parts.map(({ id, signature }) => ({ id, signature })) : undefined;
    const input = { action, path: selected, code: action === "discard" ? undefined : comparison.code,
      packageFolder: comparison.package?.folder, packageFingerprint: comparison.package?.fingerprint,
      packageMediaFingerprint: comparison.package?.mediaFingerprint, looseParts: comparison.package?.loose, supportsPackageConfirmation: true,
      automaticSubtitle: item?.automaticSubtitleReceipt,
      sourceSignature: comparison.source.signature, oldId, oldSignature: old?.signature, oldParts: oldParts || undefined,
      actorFolder: actor?.folder, actorName: actor?.name, detailUrl: action === "new" ? comparison.metadata?.detailUrl : undefined,
      tags: tags || intakeTags() };
    const libraryTargets = libraryFiles.map(libraryTargetSnapshot);
    const review = { owner, input, libraryTargets };
    const job = await prepareIntakePlan(input, () => dialogOwner === jobDialogRevision && reviewPlanIsCurrent(review));
    if (!job) return;
    if (dialogOwner !== jobDialogRevision) await discardFreshPlan(job, { quiet: true });
    else if (reviewPlanIsCurrent(review)) askConfirmation(job, true, review);
    else await cancelReviewPlan(job, review);
  } catch (error) {
    if (owner === generation && dialogOwner === jobDialogRevision) {
      message(error.message, true);
      if (action === "new" && error.status === 409) void refreshJobs({ afterMutation: true });
    }
  }
  finally { if (busyOwner === owner) busyOwner = -1; updateActions(); }
}

async function discardPackage(item) {
  if (isBusy() || submissionForSource(item.path, item.package) || cancellationPending(item.path, item.package)
    || hasActiveIntakeJob(item.path, item.package)) return;
  if (selected !== item.path || !comparison?.package) await selectItem(item);
  else if (comparison.source.probePending) await sourceDetailsRequest;
  if (selected === item.path && comparison?.package) await prepareAction("discard");
}

function updateKnownJob(job) {
  known.set(job.id, job);
  jobs = jobs.some(({ id }) => id === job.id) ? jobs.map((current) => current.id === job.id ? job : current) : [...jobs, job];
}

function retireCancelledJob(id) {
  draftRestore?.removedJobs.add(id);
  const read = omittedJobReads.get(id);
  if (read) cancelOmittedJobRead(id, read);
  known.delete(id);
  jobs = jobs.filter((job) => job.id !== id);
}

function loadPendingSubmissionReceipts() {
  const stored = readPendingIntakeSubmissions(null);
  if (!stored) return;
  for (const { receiptKey, requestDeadline, ...job } of stored) {
    const current = submittingJobs.get(job.id);
    if (current?.receiptKey === receiptKey) {
      current.requestDeadline = requestDeadline;
      continue;
    }
    if (current) stopMutationReceiptRead(current);
    // A receipt written by another document does not own rows from this document.
    submittingJobs.set(job.id, { job, rows: [], checking: true, confirmUntil: 0, receiptKey, requestDeadline });
    if (job.action === "discardLibraryVideo") pendingLibraryDeletes.set(job.id, job);
  }
  const storedIds = new Set(stored.map(({ id }) => id));
  for (const [id, current] of submittingJobs) {
    if (!current.receiptKey || storedIds.has(id)) continue;
    stopMutationReceiptRead(current);
    // A missing key may mean another document settled it. Verify the job before releasing its source.
    const attempt = { ...current, checking: true, confirmUntil: 0, checkingAfterReturn: true };
    submittingJobs.set(id, attempt);
    startMutationReceiptRead(attempt, checkSubmission);
  }
}

function finishSubmission(attempt, receipt, error) {
  const { job, rows, preparationReceipt } = attempt;
  if (submittingJobs.get(job.id) !== attempt) return false;
  stopMutationReceiptRead(attempt);
  submittingJobs.delete(job.id);
  if (attempt.receiptKey) forgetPendingIntakeSubmission(job.id, attempt.receiptKey);
  if (receipt && preparationReceipt) forgetPreparation(preparationReceipt.scope, preparationReceipt.key);
  if (!receipt?.active) pendingLibraryDeletes.delete(job.id);
  if (error) {
    message(error, true);
  } else if (receipt) {
    updateKnownJob(receipt);
    const owned = rows.filter((row) => queue.get(row.path) === row).map(({ path }) => path);
    if (owned.length && job.action !== "discardLibraryVideo") removeItems(owned);
    if (!receipt.active) announce(receipt, job);
    else if (job.libraryRefresh?.pending) message("正在刷新馆藏…");
    else if (job.favoritePending) message("正在设置 A 标记…");
    else message(job.missingSource ? "正在移除缺失视频的馆藏记录…" :
      `${job.code || "视频"}${isDiscard(job.action) ? " 已提交删除。" : job.action === "mark" ? " 正在重命名馆藏。" : " 已提交到执行队列。"}`);
  }
  persistWashDraft();
  renderJobViews();
  if (preparationReceipt) renderPreparationRecovery();
  updateLibraryDeleteButtons();
  return true;
}

function isJobReceipt(receipt, id) {
  return receipt?.id === id && typeof receipt.active === "boolean" && Object.hasOwn(stateLabels, receipt.state);
}

async function readJobReceipt(id, signal) {
  const receipt = await api(`jobs/${encodeURIComponent(id)}`, undefined, AbortSignal.any([signal, AbortSignal.timeout(5000)]));
  if (!isJobReceipt(receipt, id)) throw new Error("未收到有效的任务回执。");
  return receipt;
}

function readCancellationReceipt(id, signal) {
  return api(`jobs/${encodeURIComponent(id)}?cancelReceipt=1`, undefined, AbortSignal.any([signal, AbortSignal.timeout(5000)]));
}

function isAcceptedSubmission(receipt, submitted) {
  return receipt.active || receipt.state === "completed" || (receipt.state !== "prepared"
    && (receipt.state !== submitted.state || receipt.updatedAt !== submitted.updatedAt));
}

async function submitJob(job, discardDecision, preparationReceipt) {
  const current = known.get(job.id);
  if (current?.state === "completed" || current?.active || submittingJobs.has(job.id) || pendingCancellations.has(job.id)) return;
  const refreshOnly = job.libraryRefresh?.pending;
  if (!refreshOnly && (submissionForSource(job.source, job.package) || cancellationPending(job.source, job.package)
    || hasActiveIntakeJob(job.source, job.package) || completionCheckHint(job)
    || job.action === "new" && hasActiveNewIntake(job.code))) return;
  // A new source may have appeared at the old path since this job finished its file operations.
  const rows = refreshOnly || job.favoritePending ? [] : [...queue.values()].filter((row) => intakeJobMatchesEntry(job, row));
  const previousListedIds = lastListedJobIds;
  const requestDeadline = Date.now() + submissionRequestTimeout;
  const receiptKey = rememberPendingIntakeSubmission(job, requestDeadline);
  const attempt = { job, rows, checking: false, confirmUntil: 0, receiptKey, requestDeadline, preparationReceipt };
  submittingJobs.set(job.id, attempt);
  if (preparationReceipt) renderPreparationRecovery();
  persistWashDraft();
  if (job.action === "discardLibraryVideo") {
    pendingLibraryDeletes.set(job.id, job);
    updateLibraryDeleteButtons();
  }
  updateActions();
  renderTasks();
  if ($("history").open) renderHistory();
  let receipt, responseReceived = false;
  const signal = AbortSignal.timeout(submissionRequestTimeout);
  try {
    const operation = refreshOnly ? "refresh" : "run";
    receipt = await api(`jobs/${job.id}/${operation}`, refreshOnly ? {} : { discardDecision }, signal,
      (response) => { responseReceived = response.ok; });
    if (submittingJobs.get(job.id) !== attempt) return;
    if (!isJobReceipt(receipt, job.id) || (!receipt.active && receipt.state === "prepared")) {
      throw new Error("未收到有效的任务回执。");
    }
    if (receipt.active && lastListedJobIds && lastListedJobIds !== previousListedIds && !lastListedJobIds.has(job.id)) {
      const latest = await readCancellationReceipt(job.id, signal);
      if (submittingJobs.get(job.id) !== attempt) return;
      if (latest?.id === job.id && latest.cancelled === true) {
        retireCancelledJob(job.id);
        finishSubmission(attempt, null);
        message(rows.some((row) => queue.get(row.path) === row) ? "任务已取消，仍可核对源视频。" : "任务已取消。");
        void refreshJobs({ afterMutation: true });
        return;
      }
      if (!isJobReceipt(latest, job.id) || !isAcceptedSubmission(latest, job)) throw new Error("未收到有效的任务回执。");
      receipt = latest;
    }
  } catch (error) {
    if (submittingJobs.get(job.id) !== attempt) return;
    if (error.status >= 400 && error.status < 500) finishSubmission(attempt, null, error.message);
    else {
      if (responseReceived) {
        attempt.requestDeadline = 0;
        if (receiptKey) markPendingIntakeSubmissionResponse(job.id, receiptKey);
      }
      attempt.checking = true;
      attempt.confirmUntil = Date.now() + mutationReceiptWait;
      message("提交回执未收到，正在确认任务是否已接单…");
    }
    await refreshJobs({ afterMutation: attempt.checking });
    return;
  }
  if (finishSubmission(attempt, receipt)) await refreshJobs({ afterMutation: true });
}

async function checkSubmission(attempt, owner) {
  const { job } = attempt;
  let receipt, failure;
  try { receipt = await readJobReceipt(job.id, owner.signal); }
  catch (error) { failure = error; }
  if (mutationReceiptReads.get(attempt) !== owner) return;
  const checkingAfterReturn = attempt.checkingAfterReturn;
  attempt.checkingAfterReturn = false;
  if (failure && failure.status !== 404) return;
  if (receipt && isAcceptedSubmission(receipt, job)) finishSubmission(attempt, receipt);
  else if (attempt.requestDeadline > Date.now()) {
    message("原提交仍可能在处理，请稍后重新核对接单状态。");
    return;
  } else if (checkingAfterReturn) {
    if (receipt) updateKnownJob(receipt);
    finishSubmission(attempt, null);
  } else finishSubmission(attempt, null, failure?.message || (receipt?.state === "prepared"
    ? "接单尚未确认，原任务仍待确认，可在迁移记录查看。" : "未确认重新接单，可在执行队列查看原任务。"));
  void refreshJobs({ afterMutation: true });
}

function canRequeueSource({ job, requeue }) {
  return requeue && Boolean(job.source) && job.action !== "mark" && job.action !== "discardLibraryVideo";
}

function finishCancellation(attempt, result, error) {
  const { job, requeue, removedNotice, quiet } = attempt;
  if (pendingCancellations.get(job.id) !== attempt) return false;
  stopMutationReceiptRead(attempt);
  pendingCancellations.delete(job.id);
  if (result || !attempt.confirmUntil) {
    const wasProvisional = (entry) => entry.requeueAfterCancellation && entry.jobId === job.id;
    queueDraft.entries = queueDraft.entries.filter((entry) => !wasProvisional(entry));
    draftFailures = draftFailures.filter(({ entry }) => !wasProvisional(entry));
  } else if (!dedicatedSubtitle && canRequeueSource(attempt)) {
    const matchingRows = [...queue.values()].filter((item) => intakeJobMatchesEntry(job, item));
    const restored = mergeIntakeQueueDraft(queueDraft, matchingRows, selected, []);
    queueDraft = bindCancellationDraft(restored, attempt);
  }
  if (error) {
    if (!quiet) message(error, true);
  } else if (result.cancelled === true) {
    retireCancelledJob(job.id);
    const sourceSignature = job.package ? undefined : result.sourceSignature;
    const item = { path: job.source, name: job.source.split(/[\\/]/).pop(), code: job.package ? job.code : "", package: job.package,
      size: sourceSignature?.[2], signature: sourceSignature, draftCodeSignature: sourceSignature,
      pendingCode: sourceSignature ? job.code : undefined };
    const sourceKey = intakeDraftPathKey(item.path);
    let sourceQueued = [...queue.values()].some((row) => intakeItemPaths(row).includes(sourceKey));
    if (canRequeueSource(attempt) && !sourceQueued && !intakeDraftJobOwns(item, draftJobs())) {
      queue.set(item.path, item);
      sourceQueued = true;
      renderQueue();
      if (!selected) void selectItem(item);
    }
    if (result.retainedFiles?.length) message(`已放弃旧任务，原视频可重新核对。原目标目录保留了 ${result.retainedFiles.length} 个暂存文件。`);
    else if (!quiet) {
      if (!requeue) message(removedNotice || "已移除任务，源文件已保留。");
      else message(sourceQueued ? "已取消任务，源视频已回到待核对。" : "已取消任务。");
    }
  } else {
    updateKnownJob(result);
    if (result.state === "completed") announce(result);
    else message("任务已不在执行队列，原任务仍保留。");
  }
  persistWashDraft();
  renderJobViews();
  return true;
}

async function cancelJob(job, requeue = true, { removedNotice, quiet = false, preparedOnly = false } = {}) {
  if (pendingCancellations.has(job.id) || submittingJobs.has(job.id) || known.get(job.id)?.checkingOmission) return;
  const attempt = { job, requeue, removedNotice, quiet, confirmUntil: 0 };
  if (!dedicatedSubtitle && canRequeueSource(attempt)) attempt.recoveryKey = crypto.getRandomValues(new Uint32Array(4)).join("-");
  pendingCancellations.set(job.id, attempt);
  persistWashDraft();
  renderJobViews();
  let result;
  try {
    result = await api(`jobs/${job.id}/cancel`, { remove: !requeue, ...(preparedOnly ? { preparedOnly: true } : {}) }, AbortSignal.timeout(15_000));
    if (result?.id !== job.id || (result.cancelled !== true && (!isJobReceipt(result, job.id) || result.active))) {
      throw new Error("未收到有效的取消回执。");
    }
  } catch (error) {
    if (pendingCancellations.get(job.id) !== attempt) return;
    if (error.status >= 400 && error.status < 500 && error.status !== 404) finishCancellation(attempt, null, error.message);
    else {
      attempt.confirmUntil = Date.now() + mutationReceiptWait;
      if (!quiet) message("取消回执未收到，正在核对原任务状态…");
    }
    await refreshJobs({ afterMutation: Boolean(attempt.confirmUntil) || preparedOnly && error.status === 409 });
    return;
  }
  if (finishCancellation(attempt, result)) await refreshJobs({ afterMutation: true });
}

async function checkCancellation(attempt, owner) {
  const { job } = attempt;
  let result;
  try { result = await readCancellationReceipt(job.id, owner.signal); }
  catch (error) {
    if (error.status !== 404 && Date.now() < attempt.confirmUntil) return;
  }
  if (mutationReceiptReads.get(attempt) !== owner) return;
  const liveRecord = isJobReceipt(result, job.id);
  if (result?.id === job.id && result.cancelled === true) finishCancellation(attempt, result);
  else if (liveRecord && !result.active && (job.state === "queued" || result.state === "completed")) {
    finishCancellation(attempt, result);
  } else if (!liveRecord || !result.active || Date.now() >= attempt.confirmUntil) {
    finishCancellation(attempt, null, "未查到取消回执，请核对执行记录和源视频。");
  } else return;
  void refreshJobs({ afterMutation: true });
}

function taskDetail(job) {
  const submission = submittingJobs.get(job.id);
  if (submission) return submissionHint(submission);
  if (job.cancelling || pendingCancellations.has(job.id)) return "正在停止任务并清理暂存文件…";
  if (job.checkingOmission) return "正在核对任务状态…";
  if (job.state === "queued") return job.copyRetryQueued
    ? `校验不一致，已重新排队 · 第 ${job.position} 位` : `第 ${job.position} 位`;
  if (!job.active && job.libraryRefresh?.pending) return "仅刷新馆藏，不会再次入库、移动或删除文件。";
  if (!job.active && job.favoritePending) return (job.error || "") + "继续设置 A 标记可能会重命名作品目录。";
  if (!job.active) return job.error || "可重试，或放弃后重新核对。";
  const progress = job.progress;
  if (!progress) return "执行中…";
  const parts = [phaseLabels[progress.phase] || "执行中"];
  // Cross-disk moves copy first, then re-read the copy to compare checksums.
  if (progress.phase === "copy") parts[0] = "第 1 步 / 共 2 步 · 传输文件", parts.push(`${sizeLabel(progress.copied)} / ${sizeLabel(progress.total)}`);
  if (progress.phase === "verify") parts[0] = "第 2 步 / 共 2 步 · 校验副本", parts.push(`${sizeLabel(progress.verified)} / ${sizeLabel(progress.total)}`);
  if (progress.rate > 0 && ["copy", "verify"].includes(progress.phase)) parts.push(`${(progress.rate / 1024 ** 2).toFixed(0)} MiB/s`);
  if (progress.eta) parts.push(`全部约剩 ${timeLabel(progress.eta)}`);
  return parts.join(" · ");
}

function stepPercent(progress) {
  if (!progress) return null;
  if (progress.total && progress.phase === "copy") return progress.copied / progress.total * 100;
  if (progress.total && progress.phase === "verify") return progress.verified / progress.total * 100;
  return progress.percent;
}

function taskActions(parts) {
  const { job } = parts;
  if (job.cancelling || job.checkingOmission || pendingCancellations.has(job.id) || submittingJobs.has(job.id)) return [];
  const action = (label, apply) => {
    const control = button(label, () => {
      const current = parts.job;
      if (!control.isConnected || !jobsPageActive || known.get(current.id) !== current) return;
      void apply(current);
    });
    return control;
  };
  const remove = () => action("移除", (current) => cancelJob(current, false));
  if (job.state === "queued" || job.canCancel) return [action("取消", cancelJob), ...(job.canRemove ? [remove()] : [])];
  if (job.active) return [];
  if (job.state === "committed") {
    const label = job.libraryRefresh?.pending ? "仅刷新馆藏" : job.favoritePending ? "继续设置 A 标记" : "重试收尾";
    return [action(label, submitJob)];
  }
  return [action("重试", submitJob), action("放弃并重新核对", cancelJob), remove()];
}

function arrangeChildren(host, children) {
  let cursor = host.firstElementChild;
  for (const child of children) {
    if (child !== cursor) host.insertBefore(child, cursor);
    cursor = child.nextElementSibling;
  }
}

// Rows are updated in place so a poll can't swallow a click on a task's button.
function renderTasks() {
  const tray = trayJobs().sort((a, b) => (a.targetVolume || "").localeCompare(b.targetVolume || "")
    || Number(Boolean(b.progress)) - Number(Boolean(a.progress))
    || Number(b.active) - Number(a.active) || (a.position || 0) - (b.position || 0));
  for (const [id, parts] of taskRows) if (!tray.some((job) => job.id === id)) { parts.element.remove(); taskRows.delete(id); }
  const grouped = new Map();
  for (const job of tray) {
    let parts = taskRows.get(job.id);
    if (!parts) {
      parts = { element: node("div", undefined, "task"), label: node("span"), percent: node("b"), bar: node("progress"), detail: node("small"), actions: node("div", undefined, "task-actions"), key: null };
      const title = node("div", undefined, "task-title");
      title.append(parts.label, parts.percent);
      parts.bar.max = 100;
        parts.element.append(title, parts.bar, parts.detail, parts.actions, node("span", `任务编号 ${job.id}`, "task-reference"));
      taskRows.set(job.id, parts);
    }
    parts.job = job;
    const running = job.active && job.state !== "queued";
    const percent = stepPercent(job.progress);
    parts.element.classList.toggle("failed", !job.active);
    parts.label.textContent = `${job.code || "未标番号"} · ${actionLabel(job)}`;
    parts.percent.textContent = running ? (Number.isFinite(percent) ? `${Math.floor(percent)}%` : "") : jobStateLabel(job);
    parts.bar.hidden = !running;
    if (Number.isFinite(percent)) parts.bar.value = percent;
    else parts.bar.removeAttribute("value");
    parts.detail.textContent = taskDetail(job);
    const key = `${job.state}:${job.libraryRefresh?.state}:${job.favoritePending}:${job.active}:${job.canCancel}:${job.canRemove}:${job.cancelling}:${job.checkingOmission}:${pendingCancellations.has(job.id)}:${submittingJobs.has(job.id)}`;
    if (key !== parts.key) { parts.key = key; parts.actions.replaceChildren(...taskActions(parts)); }
    const label = job.action === "mark" || isDiscard(job.action) ? "即时操作" : job.targetVolume || "馆藏任务";
    if (!grouped.has(label)) grouped.set(label, []);
    grouped.get(label).push(parts.element);
  }
  for (const [label, group] of taskGroups) if (!grouped.has(label)) { group.element.remove(); taskGroups.delete(label); }
  const groups = [];
  for (const [label, children] of grouped) {
    let group = taskGroups.get(label);
    if (!group) {
      group = { element: node("section", undefined, "task-volume"), body: node("div", undefined, "task-volume-rows") };
      group.element.append(node("h4", label), group.body);
      taskGroups.set(label, group);
    }
    arrangeChildren(group.body, children);
    groups.push(group.element);
  }
  arrangeChildren($("tasks"), groups);
}

function renderHistoryActions(parts) {
  const { job, actions } = parts;
  const mode = job.state === "prepared" && !job.active && !submittingJobs.has(job.id) && !pendingCancellations.has(job.id)
    ? "prepared" : job.state === "completed" && job.target ? "completed" : "";
  if (mode === parts.mode) return;
  parts.mode = mode;
  if (mode === "prepared") {
    const change = (label, apply) => {
      const control = button(label, () => {
        const current = parts.job;
        if (!control.isConnected || !$("history").open || known.get(current.id) !== current || historicalPlanHint(current)) return;
        apply(current);
      });
      control.dataset.historyChange = "";
      return control;
    };
    actions.replaceChildren(change("查看确认", (current) => askConfirmation(current)), change("放弃", (current) => cancelJob(current, false)));
  } else if (mode === "completed") {
    const control = button("打开目录", () => {
      const current = parts.job;
      if (!control.isConnected || !$("history").open || known.get(current.id) !== current || current.state !== "completed" || !current.target) return;
      void openFile({ path: current.target }, true);
    });
    actions.replaceChildren(control);
  } else actions.replaceChildren();
}

function renderHistory() {
  const host = $("jobs");
  const listed = new Set(jobs.map(({ id }) => id));
  for (const [id, parts] of historyRows) {
    if (listed.has(id)) continue;
    parts.element.remove();
    historyRows.delete(id);
  }
  const rows = jobs.map((job) => {
    let parts = historyRows.get(job.id);
    if (!parts) {
      parts = { element: node("div", undefined, "job-row"), label: node("strong"), detail: node("small"),
        error: node("small"), actions: node("div", undefined, "job-actions") };
      const title = node("span");
      title.append(parts.label, parts.detail, parts.error);
      parts.element.append(title, parts.actions);
      historyRows.set(job.id, parts);
    }
    parts.job = job;
    const label = `${job.code || "未标番号"} · ${actionLabel(job)} · ${jobStateLabel(job)}`;
    const detail = job.target || (job.libraryRemoval?.mode === "files" ? job.old : job.libraryRemoval?.folder) || job.package?.folder || job.source || "";
    const error = job.error || "";
    if (parts.label.textContent !== label) parts.label.textContent = label;
    if (parts.detail.textContent !== detail) parts.detail.textContent = detail;
    if (parts.error.textContent !== error) parts.error.textContent = error;
    parts.error.hidden = !error;
    renderHistoryActions(parts);
    return parts.element;
  });
  if (rows.length) historyEmpty?.remove();
  else rows.push(historyEmpty ||= node("p", "还没有迁移记录。", "queue-empty"));
  arrangeChildren(host, rows);
  updateHistoryReadStatus();
}

function updateHistoryReadStatus() {
  $("historyReadStatus").hidden = !jobsReadError || $("jobs").hidden;
  $("historyReadError").textContent = jobsReadError ? `迁移记录刷新失败，当前保留上次读取的记录。${jobsReadError}` : "";
  $("historyJobsRetry").disabled = Boolean(jobsRead);
  for (const control of $("jobs").querySelectorAll("[data-history-change]")) control.disabled = Boolean(jobsReadError);
}

function discardStatsVisible() {
  return jobsPageActive && $("history").open && !$("discardStats").hidden;
}

function cancelDiscardStatsRead() {
  const request = discardStatsRead;
  discardStatsRead = null;
  request?.controller.abort();
}

async function refreshDiscardStats(page = 1, { background = false } = {}) {
  if (!discardStatsVisible()) return;
  if (background && discardStatsRead) {
    discardStatsRead.refreshAfter = true;
    return;
  }
  cancelDiscardStatsRead();
  const request = { controller: new AbortController(), refreshAfter: false };
  discardStatsRead = request;
  discardPage = page;
  const reason = $("discardFilter").value;
  const query = new URLSearchParams({ reason, ltx: $("onlyLtx").checked ? "1" : "0", page: String(page) });
  if (!background) {
    $("discardSummary").textContent = "正在读取丢弃记录…";
    $("discardRecords").replaceChildren();
    $("discardPagination").hidden = true;
  }
  try {
    const signal = AbortSignal.any([request.controller.signal, AbortSignal.timeout(10_000)]);
    const data = await api(`discard-stats?${query}`, undefined, signal);
    if (request !== discardStatsRead || !discardStatsVisible()) return;
    discardPage = data.page;
    for (const option of $("discardFilter").options) {
      const count = option.value === "unrecorded" ? data.unrecorded : data.counts[option.value];
      option.textContent = option.dataset.label + (count === undefined ? "" : `（${count}）`);
    }
    $("discardSummary").textContent = `共丢弃 ${data.total} 条 · LTX ${data.ltxCount} 条 · 匹配 ${data.matched} 条。原因可多选。`;
    const rows = data.records.map((record) => {
      const line = node("div", undefined, "job-row");
      const title = node("span");
      const labels = record.reasons.map((key) => discardReasons[key]).filter(Boolean);
      const edition = record.ltx ? (record.inferred ? " · LTX（文件名）" : " · LTX") : "";
      title.append(node("strong", `${record.code || "未标番号"}${edition} · ${labels.join("、") || "未记录原因"}`),
        node("small", record.folder || record.source), node("small", new Date(record.completedAt).toLocaleString("zh-CN")));
      line.append(title);
      return line;
    });
    $("discardRecords").replaceChildren(...(rows.length ? rows : [node("p", "没有匹配的丢弃记录。", "queue-empty")]));
    $("discardPage").textContent = `${data.page} / ${data.pages}`;
    $("discardPagination").hidden = data.pages <= 1;
    $("discardPrev").disabled = data.page <= 1;
    $("discardNext").disabled = data.page >= data.pages;
  } catch (error) {
    if (request === discardStatsRead && discardStatsVisible()) $("discardSummary").textContent = error.message;
  } finally {
    if (request === discardStatsRead) {
      discardStatsRead = null;
      if (request.refreshAfter) void refreshDiscardStats(discardPage, { background: true });
    }
  }
}

function showDiscardStats(show) {
  $("discardStats").hidden = !show;
  $("jobLookup").hidden = show;
  if (show) jobLookup.reset();
  $("jobs").hidden = show;
  $("discardStatsToggle").textContent = show ? "返回迁移记录" : "丢弃统计";
  $("discardStatsToggle").setAttribute("aria-expanded", String(show));
  updateHistoryReadStatus();
  if (show) void refreshDiscardStats();
  else cancelDiscardStatsRead();
}

async function refreshLibraryComparison(code) {
  const previous = comparison;
  const previousSource = previous?.source;
  const owner = generation;
  if (previous?.code !== code || $("code").value.trim() !== code) return;
  const read = beginLibraryDetailsRead(previous);
  const ownsRead = () => owner === generation && comparison === previous && previous.libraryDetailsRead === read;
  const previousSubtitles = new Map(previous.files.map(({ id, subtitles }) => [id, subtitles]));
  try {
    const result = await api("compare", { path: selected, code: previous.code, packageFolder: previous.package?.folder, looseParts: previous.package?.loose });
    if (!ownsRead() || $("code").value.trim() !== code) return;
    if (!Array.isArray(result.files)) throw new Error("馆藏对照响应不完整，请重试读取。");
    const sourceChanged = previous.source === previousSource && previousSource.signature
      && !sameIntakeDraftSignature(previousSource.signature, result.source?.signature);
    if (sourceChanged) {
      invalidateComparisonSource(previous, previousSource);
      jobDialogRevision += 1;
      if ($("confirm").open && confirmation?.review?.input.path === selected) $("confirm").close("cancel");
    }
    if (sourceChanged || previous.source !== previousSource) {
      result.source = previous.source;
      result.package = previous.package;
    }
    const review = subtitleReview?.library && subtitleReviewIsCurrent(subtitleReview) ? subtitleReview : null;
    clearLibraryDetailsError(previous);
    comparison = result;
    if (!result.files.some((file) => file.id === oldId && file.available)) oldId = result.files.find((file) => file.available)?.id || null;
    if (review) {
      const file = result.files.find((file) => file.id === oldId && file.id === review.library.id && file.available
        && file.path === review.body.path && file.signature && JSON.stringify(file.signature) === JSON.stringify(review.library.signature));
      if (!file) {
        closeSubtitleReview();
        message("所选馆藏视频已变化，请重新选择视频后打开字幕。");
      } else {
        const { subtitles } = review.library;
        // A subtitle operation can complete after this comparison starts.
        if (previousSubtitles.get(file.id) !== subtitles) file.subtitles = subtitles;
        review.source = review.library = file;
        if (JSON.stringify(file.subtitles) !== JSON.stringify(subtitles)) {
          renderSubtitleAttachments();
          if (review.pending) setSubtitleReviewPending(review, true, review.saving);
        }
        if (sourceChanged || JSON.stringify(result.source.subtitles) !== JSON.stringify(previous.source.subtitles)) renderLibrarySubtitleCopies(review);
      }
    }
    renderVersions(); renderTable(); updateActions();
    if (sourceChanged) {
      if (subtitleReview && !subtitleReview.library && !subtitleReview.saving) closeSubtitleReview();
      renderQueue();
      message(changedDraftSourceError, true);
    }
  } catch (error) {
    if (ownsRead() && (previous.libraryDetailsError || previous.files.some((file) => file.probePending))) {
      failLibraryDetails(previous, error, true);
      renderTable(); updateActions();
    }
  } finally {
    if (ownsRead()) {
      previous.libraryDetailsRead = null;
      if (previous.libraryDetailsError) renderVersions();
    }
  }
}

function refreshLibraryAfterFileChange(job) {
  const paths = job.action === "replace" ? [job.old, ...(job.oldPaths || [])] : [job.source];
  const changedPaths = new Set(paths.map(intakeDraftPathKey).filter(Boolean));
  if (!changedPaths.size) return;
  const changed = (path) => changedPaths.has(intakeDraftPathKey(path));
  const plan = confirmation?.job;
  const affectedPreview = confirmation?.review?.libraryTargets.some(({ path }) => changed(path))
    || [plan?.old, ...(plan?.oldPaths || [])].some(changed);
  if ($("confirm").open && affectedPreview) {
    $("confirm").close("cancel");
  }
  const affectedComparison = comparison?.files.some((file) => changed(file.path));
  if (affectedComparison) {
    comparison.changedLibraryPaths ??= new Set();
    for (const path of changedPaths) comparison.changedLibraryPaths.add(path);
    updateActions();
  }
  if (job.action === "mark") void refreshLibraryComparison(job.code);
  else if (affectedComparison) void refreshLibraryComparison(comparison.code);
}

function refreshJobComparison(job) {
  const completedNew = job.action === "new" && job.state === "completed";
  if ($("confirm").open && confirmation && (jobMatchesSource(job, confirmation.job.source, confirmation.job.package)
    || (completedNew && confirmation.job.action === "new" && confirmation.job.code === job.code))) {
    $("confirm").close("cancel");
  }
  const item = queue.get(selected);
  if (item && (jobMatchesSource(job, item.path, item.package)
    || (completedNew && comparison?.code === job.code && $("code").value.trim() === job.code))) {
    refreshSelectedComparison(item);
  } else if (job.action === "replace" && job.state === "completed") {
    refreshLibraryAfterFileChange(job);
  }
}

async function verifySourceAfterJobChange(job) {
  if (job.action === "mark" || job.action === "discardLibraryVideo") {
    if (job.state === "completed") refreshLibraryAfterFileChange(job);
    return;
  }
  const view = comparison;
  if (!view || !jobMatchesSource(job, selected, view.package)) {
    if (job.state === "completed" && (job.action === "replace" || job.action === "new" && job.code === view?.code)) {
      refreshJobComparison(job);
    }
    return;
  }
  if (view.checkingCompletion) return;
  const { signal } = comparisonRequest;
  view.checkingCompletion = true;
  const isCurrent = () => comparison === view && !signal.aborted;
  try {
    // Initial source details can still contain the migration state from before this job changed.
    await sourceDetailsRequest;
    if (!isCurrent()) return;
    const latest = await api("compare", { path: selected, code: view.code, packageFolder: view.package?.folder,
      looseParts: view.package?.loose, phase: "source" }, AbortSignal.any([signal, AbortSignal.timeout(10_000)]));
    if (!isCurrent()) return;
    view.completionCheckFailed = false;
    if (JSON.stringify(latest.source.signature) !== JSON.stringify(view.source.signature)
      || latest.package?.mediaFingerprint !== view.package?.mediaFingerprint) refreshJobComparison(job);
    else {
      view.source.migration = latest.source.migration;
      renderTable();
    }
  } catch (error) {
    if (!isCurrent()) return;
    if (error.status === 404 || error.status === 409) refreshJobComparison(job);
    else {
      view.completionCheckFailed = true;
      message(error.message, true);
    }
  } finally {
    if (isCurrent()) {
      view.checkingCompletion = false;
      updateView(); updateActions();
    }
  }
}

function announce(job, previous = known.get(job.id)) {
  if (job.state === "completed") {
    doneCount += 1;
    const retained = job.result?.sourceFolderRemaining;
    message(previous?.libraryRefresh?.pending ? "馆藏已刷新。" : job.result?.missingSource ? "原文件已不存在，已移除馆藏记录。" :
      `${actionLabel(job)}完成${job.target ? ` · ${job.target}` : ""}。${retained ? ` 下载包仍有保留文件：${retained}` : ""}`);
    if (job.action === "mark") refreshLibraryAfterFileChange(job);
    else if (job.action === "discardLibraryVideo") {
      const files = String(libraryFileList?.work.id) === job.workId ? libraryFileList : null;
      if (!previous?.libraryRefresh?.pending && queue.has(job.source)) removeItem(job.source, Boolean(files));
      files?.reload();
      if (!dedicatedSubtitle) refreshLibraryAfterFileChange(job);
    } else if (!dedicatedSubtitle) refreshJobComparison(job);
    if (job.action === "discard") void refreshDiscardStats(discardPage, { background: true });
  } else if (job.favoritePending) {
    message(job.error || "馆藏已刷新，请继续设置 A 标记。", Boolean(job.error));
  } else if (job.state !== "prepared") {
    const retry = job.action === "discardLibraryVideo" && dedicatedSubtitle ? " 可在视频洗版的执行队列里重试。" : "";
    message((job.error || "任务已中断。") + retry, true);
    if (!dedicatedSubtitle && job.action === "new" && failedStates.has(job.state)) void verifySourceAfterJobChange(job);
  }
}

function refreshJobs({ afterMutation = false } = {}) {
  if (afterMutation) jobsMutationRevision = ++jobsRevision;
  if (!jobsPageActive) return Promise.resolve(false);
  let submissionPaused = false;
  for (const attempt of submittingJobs.values()) {
    if (!attempt.confirmUntil) continue;
    if (Date.now() >= attempt.confirmUntil) {
      attempt.confirmUntil = 0;
      submissionPaused = true;
    } else startMutationReceiptRead(attempt, checkSubmission);
  }
  if (submissionPaused) renderJobViews();
  for (const attempt of pendingCancellations.values()) if (attempt.confirmUntil) startMutationReceiptRead(attempt, checkCancellation);
  if (jobsRead) return jobsRead.promise;
  clearTimeout(pollTimer);
  const owner = { controller: new AbortController(), promise: null };
  jobsRead = owner;
  if (jobsReadError) {
    if ($("history").open) updateHistoryReadStatus();
    updateConfirmation();
  }
  owner.promise = readJobs(owner);
  return owner.promise;
}

function startMutationReceiptRead(attempt, check) {
  if (mutationReceiptReads.has(attempt)) return;
  const owner = new AbortController();
  mutationReceiptReads.set(attempt, owner);
  void check(attempt, owner).finally(() => {
    if (mutationReceiptReads.get(attempt) === owner) {
      mutationReceiptReads.delete(attempt);
      if (isSubmissionPaused(attempt)) renderSubmissionRecovery();
    }
  });
}

function stopMutationReceiptRead(attempt) {
  const owner = mutationReceiptReads.get(attempt);
  mutationReceiptReads.delete(attempt);
  owner?.abort();
}

function jobChangeTime(job) {
  if (typeof job.updatedAt === "string" && job.updatedAt) return job.updatedAt;
  return typeof job.createdAt === "string" ? job.createdAt : "";
}

function observeJob(job, previousNewestChange = null) {
  const attempt = submittingJobs.get(job.id);
  const cancellation = pendingCancellations.get(job.id);
  const completed = job.state === "completed" && !job.active;
  const submittedAt = attempt?.job.updatedAt;
  const laterFailure = !job.active && failedStates.has(job.state) && typeof submittedAt === "string"
    && typeof job.updatedAt === "string" && job.updatedAt > submittedAt;
  if (attempt && (attempt.checking || completed || laterFailure) && isJobReceipt(job, job.id) && isAcceptedSubmission(job, attempt.job)) {
    finishSubmission(attempt, job);
    return;
  }
  if (cancellation && completed && isJobReceipt(job, job.id)) {
    finishCancellation(cancellation, job);
    return;
  }
  if (job.active || attempt || cancellation) return;
  const previous = known.get(job.id);
  if (job.state !== "prepared" && pendingLibraryDeletes.delete(job.id)) announce(job);
  else if (dedicatedSubtitle && completed && job.action === "discardLibraryVideo"
    && (previous ? previous.state !== job.state : previousNewestChange !== null && jobChangeTime(job) >= previousNewestChange)) {
    const files = libraryFileList;
    if (files && String(files.work.id) === job.workId && files.paths.has(intakeDraftPathKey(job.source))) {
      files.reload({ isCurrent: () => jobsPageActive && libraryFileList === files });
    }
  } else if (!dedicatedSubtitle && previous?.active) announce(job);
  // A newly listed job may be old history or an older plan that just finished.
  else if (!dedicatedSubtitle && previousNewestChange !== null
    && (job.state === "completed" || job.action === "new" && failedStates.has(job.state))
    && (previous ? previous.state !== job.state : jobChangeTime(job) > previousNewestChange)) {
    void verifySourceAfterJobChange(job);
  }
}

function renderJobViews() {
  renderTasks(); updateView();
  if (!dedicatedSubtitle && comparison) updateActions();
  if ($("history").open) renderHistory();
  renderSubmissionRecovery();
}

function renderSubmissionRecovery() {
  const paused = [...submittingJobs.values()].filter(isSubmissionPaused);
  $("submissionRecovery").hidden = !paused.length;
  $("retrySubmissionReceipts").disabled = !jobsPageActive || paused.every((attempt) => mutationReceiptReads.has(attempt));
  $("submissionRecoveryStatus").textContent = paused.some((attempt) => mutationReceiptReads.has(attempt))
    ? "正在核对未确认的接单状态…" : `${paused.length} 项提交尚未确认。`;
}

function shouldPollJobs() {
  return jobsReadRevision < jobsMutationRevision || [...known.values()].some((job) => job.active)
    || [...pendingLibraryDeletes.keys()].some((id) => !submittingJobs.has(id))
    || [...submittingJobs.values()].some((attempt) => attempt.confirmUntil)
    || [...pendingCancellations.values()].some((attempt) => attempt.confirmUntil);
}

function cancelOmittedJobRead(id, owner) {
  omittedJobReads.delete(id);
  owner.abort();
}

async function checkOmittedActiveJob(id) {
  if (omittedJobReads.has(id) || submittingJobs.has(id) || pendingCancellations.has(id)) return;
  const owner = new AbortController();
  omittedJobReads.set(id, owner);
  try {
    let job;
    try { job = await readJobReceipt(id, owner.signal); }
    catch (error) { if (error.status !== 404) return; }
    if (omittedJobReads.get(id) !== owner || !known.get(id)?.checkingOmission) return;
    // A list already in flight could have captured the state before this exact receipt.
    jobsRevision += 1;
    if (job) {
      jobs = jobs.map((current) => current.id === id ? job : current);
      observeJob(job);
      known.set(id, job);
    } else {
      jobs = jobs.filter((current) => current.id !== id);
      known.delete(id);
      pendingLibraryDeletes.delete(id);
      draftRestore?.removedJobs.add(id);
    }
    renderJobViews();
    updateLibraryDeleteButtons();
    if (!shouldPollJobs()) clearTimeout(pollTimer);
  } finally {
    if (omittedJobReads.get(id) === owner) omittedJobReads.delete(id);
  }
}

async function readJobs(owner) {
  try {
    while (jobsRead === owner) {
      const revision = jobsRevision;
      const lookup = pendingJobLookup?.current() ? pendingJobLookup : null;
      const includeId = lookup?.id || selectedBlockedJob;
      try {
        const signal = AbortSignal.any([owner.controller.signal, AbortSignal.timeout(10_000)]);
        const route = includeId ? `jobs?include=${encodeURIComponent(includeId)}` : "jobs";
        const result = await api(route, undefined, signal);
        if (jobsRead !== owner) return false;
        // A list requested before a mutation or a foreground return is stale.
        if (revision !== jobsRevision || (lookup && !lookup.current())) continue;
        if (!Array.isArray(result.jobs)) throw new Error("无法确认执行队列，请重试。");
        // A completed old task can fall out of the recent list as soon as it stops being active.
        const listedIds = new Set(result.jobs.map(({ id }) => id));
        lastListedJobIds = listedIds;
        const omitted = [...known.values()].filter((job) => (job.active || pendingCancellations.has(job.id)) && !listedIds.has(job.id));
        const omittedIds = new Set(omitted.map(({ id }) => id));
        for (const [id, read] of omittedJobReads) if (!omittedIds.has(id)) cancelOmittedJobRead(id, read);
        jobs = [...result.jobs, ...omitted.map((job) => ({ ...job, checkingOmission: true }))];
        jobsReadRevision = revision;
        if (jobsReadError && $("notice").textContent === jobsReadError) $("notice").hidden = true;
        jobsReadError = "";
        const previousNewestChange = newestListedJobChangeAt;
        newestListedJobChangeAt ??= "";
        for (const job of result.jobs) {
          const changedAt = jobChangeTime(job);
          if (changedAt > newestListedJobChangeAt) newestListedJobChangeAt = changedAt;
          observeJob(job, previousNewestChange);
        }
        known = new Map(jobs.map((job) => [job.id, job]));
        selectedBlockedJob = known.get(includeId)?.state === "blocked" ? includeId : "";
        void checkOmittedHistoricalPlan();
        renderJobViews();
        for (const { id } of omitted) void checkOmittedActiveJob(id);
      } catch (error) {
        if (jobsRead !== owner) return false;
        if (revision !== jobsRevision || (lookup && !lookup.current())) continue;
        jobsReadError = error.message || "暂时无法读取执行队列，请重试。";
        retireHistoricalCheck();
        if ($("history").open) updateHistoryReadStatus();
        updateConfirmation();
        message(jobsReadError, true);
        return false;
      }
      return true;
    }
    return false;
  } finally {
    if (jobsRead === owner) {
      jobsRead = null;
      if (jobsReadError && $("history").open) updateHistoryReadStatus();
      updateConfirmation();
      updateLibraryDeleteButtons();
      if (shouldPollJobs()) pollTimer = setTimeout(refreshJobs, 1000);
    }
  }
}

function refreshReturnedJobs() {
  if (!jobsPageActive || !jobsRefreshOnReturn || document.visibilityState !== "visible") return;
  jobsRefreshOnReturn = false;
  jobsRevision += 1;
  retireHistoricalCheck();
  updateConfirmation();
  void refreshJobs();
}

for (const form of document.querySelectorAll(".path-form:not(#librarySearchForm)")) {
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const input = form.querySelector("input");
    void addToQueue({ path: input.value.trim().replace(/^"|"$/g, "") });
    input.value = "";
  });
}
$("restoreQueueDraft").addEventListener("click", () => void restoreWashDraft());
$("retryQueueDraftPersistence").addEventListener("click", () => {
  if (jobsPageActive && draftPersistenceWarning) persistWashDraft();
});
$("retrySubmissionReceipts").addEventListener("click", (event) => {
  if (!jobsPageActive || event.currentTarget.disabled) return;
  for (const attempt of submittingJobs.values()) if (isSubmissionPaused(attempt)) startMutationReceiptRead(attempt, checkSubmission);
  renderSubmissionRecovery();
  void refreshJobs();
});
$("clearQueueDraft").addEventListener("click", () => {
  if (draftRestore || dedicatedSubtitle) return;
  queueDraft = { entries: [], selected: "" };
  draftFailures = [];
  persistWashDraft();
  renderJobViews();
});
window.addEventListener("pagehide", () => {
  sourceScanController.abort();
  scansInFlight = 0;
  scanInputs.clear();
  scanResults.clear();
  if (queueMetadataRequest) {
    const request = queueMetadataRequest;
    queueMetadataRequest = null;
    interruptedQueueMetadata = true;
    request.abort();
  }
  if (comparisonLoading) {
    interruptedComparison = comparisonLoading;
    interruptedComparison.controller.abort();
  }
  const oldDraftRestore = draftRestore;
  draftRestore = null;
  oldDraftRestore?.controller.abort();
  retireHistoricalCheck();
  jobsPageActive = false;
  preparationRecovery?.abort();
  preparationRecovery = null;
  jobLookup.cancel();
  cancelDiscardStatsRead();
  clearTimeout(pollTimer);
  const owner = jobsRead;
  jobsRead = null;
  owner?.controller.abort();
  for (const [id, read] of omittedJobReads) cancelOmittedJobRead(id, read);
  for (const attempt of mutationReceiptReads.keys()) stopMutationReceiptRead(attempt);
});
window.addEventListener("pageshow", event => {
  if (!event.persisted) return;
  if (sourceScanController.signal.aborted) sourceScanController = new AbortController();
  jobsPageActive = true;
  jobsRefreshOnReturn = document.hidden;
  loadWashDraftAfterReturn();
  loadPendingSubmissionReceipts();
  renderJobViews();
  renderPreparationRecovery();
  updateLibraryDeleteButtons();
  if (interruptedQueueMetadata) {
    interruptedQueueMetadata = false;
    renderQueue();
    updateActions();
    if (queueMetadataItems().length) message("批量资料查询已中断，可重试查询未匹配项。", true);
  }
  const interrupted = interruptedComparison;
  interruptedComparison = null;
  if (interrupted && interrupted.controller === comparisonRequest && queue.get(selected) === interrupted.item) {
    void selectItem(interrupted.item, interrupted.code, { preserveReview: true });
  }
  void refreshJobs();
  void jobLookup.loadPage();
  void refreshDiscardStats(discardPage, { background: true });
});
window.addEventListener("blur", () => { jobsRefreshOnReturn = true; });
window.addEventListener("focus", refreshReturnedJobs);
document.addEventListener("visibilitychange", () => {
  if (document.hidden) jobsRefreshOnReturn = true;
  else refreshReturnedJobs();
});
for (const [trigger, picker] of [["pickFiles", "filePicker"], ["pickFolder", "folderPicker"]]) {
  $(trigger).addEventListener("click", () => $(picker).click());
  $(picker).addEventListener("change", (event) => {
    const files = [...event.target.files].filter((file) => videoExtension.test(file.name)).map((file) => fileDescriptor(file, file.webkitRelativePath));
    event.target.value = "";
    if (files.length) void addToQueue({ files });
    else message("没有选到支持的视频文件。", true);
  });
}
for (const type of ["dragenter", "dragover"]) {
  document.addEventListener(type, (event) => {
    if (![...(event.dataTransfer?.types || [])].includes("Files")) return;
    event.preventDefault();
    $("dropArea").classList.add("is-dragging");
  });
}
document.addEventListener("dragleave", (event) => { if (!event.relatedTarget) $("dropArea").classList.remove("is-dragging"); });
document.addEventListener("drop", async (event) => {
  event.preventDefault(); $("dropArea").classList.remove("is-dragging");
  const { signal } = sourceScanController;
  try {
    const files = await droppedFiles(event.dataTransfer);
    if (signal.aborted) return;
    if (!files.length) throw new Error("没有拖入支持的视频文件。");
    await addToQueue({ files });
  } catch (error) { if (!signal.aborted) message(error.message, true); }
});
$("codeForm").addEventListener("submit", (event) => { event.preventDefault(); if (selected) void selectItem(queue.get(selected), $("code").value.trim()); });
$("code").addEventListener("input", updateActions);
$("subtitleCodeForm").addEventListener("submit", (event) => {
  event.preventDefault();
  if (selected) void selectItem(queue.get(selected), $("subtitleCode").value.trim());
});
$("subtitleOpenVideo").addEventListener("click", () => { if (selected) void openFile({ path: selected }, false); });
$("subtitleOpenFolder").addEventListener("click", () => { if (selected) void openFile({ path: selected }, true); });
$("actorTarget").addEventListener("change", updateActions);
$("downloadSourceSubtitle").addEventListener("click", () => void saveSourceSubtitle("subtitle-download-direct"));
$("retrySubtitleRefresh").addEventListener("click", retrySubtitleRefresh);
$("searchSourceSubtitles").addEventListener("click", () => void withSubtitleReview("正在按番号查找字幕…", searchSubtitles));
$("importSourceSubtitle").addEventListener("click", () => $("sourceSubtitlePicker").click());
$("sourceSubtitlePicker").addEventListener("change", (event) => {
  const [file] = event.target.files;
  event.target.value = "";
  if (file) void saveSourceSubtitle("subtitle-import", () => readLocalSubtitle(file));
});
$("sourceSubtitles").addEventListener("cancel", (event) => { if (subtitleReview?.saving) event.preventDefault(); });
$("sourceSubtitles").addEventListener("close", () => { if (!subtitleReview?.inline && !$("sourceSubtitles").open) closeSubtitleReview(); });
$("openBoth").addEventListener("click", async () => {
  const old = comparison?.files.find((file) => file.id === oldId);
  if (!comparison || !old?.available) return;
  await openFile(comparison.source, false);
  await openFile(old, false);
});
async function fetchMetadataForSelection(detailUrl) {
  if (!comparison || isBusy() || $("code").value.trim() !== comparison.code) return;
  const owner = generation;
  busyOwner = owner; updateActions();
  try {
    if (await loadMetadata(owner, detailUrl)) message("资料已找到，请确认人物和目录。");
  } catch (error) { if (owner === generation) message(error.message, true); }
  finally { if (busyOwner === owner) busyOwner = -1; updateActions(); }
}
$("fetchMeta").addEventListener("click", () => fetchMetadataForSelection());
$("fetchQueueMeta")?.addEventListener("click", async () => {
  if (!jobsPageActive || queueMetadataRequest) return;
  const requested = queueMetadataItems().map((item) => ({ item, code: item.code }));
  if (!requested.length) return;
  const isCurrent = ({ item, code }) => queue.get(item.path) === item && item.code === code && !hasQueueMetadata(item);
  const matchedCodes = new Set();
  const batches = Math.ceil(requested.length / metadataBatchLimit);
  let failed = 0;
  const request = new AbortController();
  queueMetadataRequest = request;
  renderQueue();
  updateActions();
  try {
    for (let batch = 0; batch < batches; batch++) {
      const start = batch * metadataBatchLimit;
      const items = requested.slice(start, start + metadataBatchLimit).filter(isCurrent);
      if (!items.length) continue;
      const progress = batches > 1 ? `（第 ${batch + 1} 批，共 ${batches} 批）` : "";
      message(`正在用 115Chrome 查询 ${items.length} 项资料${progress}…`);
      const { results } = await api("metadata-batch", { items: items.map(({ item, code }) => ({ path: item.path, code })) }, request.signal);
      if (queueMetadataRequest !== request) return;
      const byCode = new Map(results.filter(({ code, path }) => code && !path).map((result) => [result.code, result]));
      const byPath = new Map(results.filter(({ path }) => path).map((result) => [result.path, result]));
      for (const entry of items.filter(isCurrent)) {
        const { item, code } = entry;
        const result = byPath.get(item.path) || byCode.get(code) || { error: "未收到查询结果，请重试。" };
        item.metadataResult = { ...result, code };
        if (!result.metadata) { failed++; continue; }
        matchedCodes.add(code);
        if (selected === item.path && comparison?.code === code && $("code").value.trim() === code) {
          const previousTarget = selectedActorTarget();
          Object.assign(comparison, { metadata: result.metadata, actors: result.actors });
          renderMetadata(previousTarget);
        }
      }
      if (batch + 1 < batches) {
        renderQueue();
        updateActions();
      }
    }
    message(`已找到 ${matchedCodes.size} 个番号的资料${failed ? `，${failed} 项未查到，详情见待核对列表` : ""}。`, failed > 0);
  } catch (error) {
    if (queueMetadataRequest === request) {
      const saved = matchedCodes.size ? `已找到 ${matchedCodes.size} 个番号的资料。` : "";
      message(`${saved}查询中断，重试将继续查询未匹配项。${error.message}`, true);
    }
  } finally {
    if (queueMetadataRequest === request) {
      queueMetadataRequest = null;
      renderQueue();
      updateActions();
    }
  }
});
$("metadataUrlForm").addEventListener("submit", (event) => {
  event.preventDefault();
  const detailUrl = $("metadataUrl").value.trim();
  if (detailUrl) void fetchMetadataForSelection(detailUrl);
});
for (const id of ["replace", "keep", "addNew", "discard", "discardBoth"]) {
  $(id).addEventListener("click", () => prepareAction(id === "addNew" ? "new" : id));
}
$("markLibrary").addEventListener("change", () => { $("markPreview").disabled = !Object.values(requestedMarks()).some(Boolean); });
$("markLibrary").addEventListener("close", () => {
  const review = markReview;
  markReview = null;
  if ($("markLibrary").returnValue !== "preview" || !review) return;
  if (reviewPlanIsCurrent(review)) void prepareAction("mark", requestedMarks());
  else message(markReviewChanged);
});
$("confirm").addEventListener("close", () => {
  const current = confirmation;
  confirmation = null;
  const run = $("confirm").returnValue === "run";
  $("confirm").returnValue = "";
  const historyCheck = current?.historyCheck;
  retireHistoricalCheck(current);
  if (current?.completed) return;
  if (current && run) {
    if (!current.fresh && historicalPlanHint(current.job, historyCheck)) return;
    if (hasActiveIntakeJob(current.job.source, current.job.package) || cancellationPending(current.job.source, current.job.package)
      || completionCheckHint(current.job)) return;
    if (current.review && !reviewPlanIsCurrent(current.review)) {
      void cancelReviewPlan(current.job, current.review);
      return;
    }
    const decision = current.job.action === "discard" ? {
      reasons: [...$("discardChoices").querySelectorAll("input:checked")].map((input) => input.value),
      ltx: $("discardLtx").checked
    } : undefined;
    void submitJob(current.job, decision, current.preparationReceipt);
  }
  else if (current?.fresh) void discardFreshPlan(current.job);
});
for (const trigger of document.querySelectorAll(".open-history")) {
  trigger.addEventListener("click", async () => {
    if ($("confirm").open || $("history").open) return;
    const dialogOwner = ++jobDialogRevision;
    if (!await refreshJobs() || dialogOwner !== jobDialogRevision) return;
    renderHistory();
    showDiscardStats(false);
    $("history").showModal();
  });
}
$("history").addEventListener("close", () => {
  if ($("history").open) return;
  jobLookup.reset();
  cancelDiscardStatsRead();
});
for (const [retryId, dialogId, fallback] of [
  ["historyJobsRetry", "history", $("history").querySelector("form button")], ["confirmJobsRetry", "confirm", $("confirmBack")]
]) {
  const retry = $(retryId), dialog = $(dialogId);
  retry.addEventListener("click", async () => {
    const current = dialogId === "confirm" ? confirmation : null;
    const retryExactPlan = !jobsReadError && current?.historyCheck?.error;
    if (!dialog.open || retry.disabled || !(jobsReadError || retryExactPlan)) return;
    const hadFocus = document.activeElement === retry;
    const succeeded = await (retryExactPlan ? checkOmittedHistoricalPlan({ retry: true }) : refreshJobs());
    if (hadFocus && dialog.open && (!current || confirmation === current)
      && (document.activeElement === document.body || document.activeElement === retry)) {
      (succeeded ? fallback : retry).focus({ preventScroll: true });
    }
  });
}
$("discardStatsToggle").addEventListener("click", () => showDiscardStats($("discardStats").hidden));
$("discardFilter").addEventListener("change", () => void refreshDiscardStats());
$("onlyLtx").addEventListener("change", () => void refreshDiscardStats());
$("discardPrev").addEventListener("click", () => void refreshDiscardStats(discardPage - 1));
$("discardNext").addEventListener("click", () => void refreshDiscardStats(discardPage + 1));
$("checkPrepareReceipts").addEventListener("click", () => void recoverPreparedPlan());
$("dismissPersonRelinkNotice").addEventListener("click", () => { $("personRelinkNotice").hidden = true; });
if (dedicatedSubtitle) {
  const bench = $("bench");
  bench.dataset.dedicatedSubtitle = "";
  document.title = "字幕工作台 · FanHao";
  document.body.classList.add("subtitle-workbench");
  $("reviewPane").setAttribute("role", "dialog");
  $("reviewPane").setAttribute("aria-label", "字幕处理与播放确认");
  $("subtitleDrawerBar").hidden = false;
  $("closeSubtitleDrawer").addEventListener("click", closeSubtitleDrawer);
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && bench.dataset.subtitleDrawer && !document.querySelector("dialog[open]")) closeSubtitleDrawer();
  });
  $("libraryCardStyles").media = "all";
  bench.prepend($("librarySearch"));
  $("librarySearch").querySelector("header").prepend(node("h1", "字幕工作台", "subtitle-workbench-title"));
  $("librarySearchActions").hidden = $("libraryBrowseTools").hidden = false;
  $("libraryPeople").hidden = false;
  $("libraryPeoplePanel").open = !matchMedia("(max-width: 720px)").matches;
  $("libraryLocalFiles").append($("dropArea").querySelector(".drop-controls"));
  $("libraryQueueTitle").append(" ", $("queueCount"));
  $("libraryQueue").append($("queue"));
  $("inlineSubtitleSlot").hidden = true;
  $("inlineSubtitleSlot").append($("sourceSubtitleContent"));
  librarySearch.setActive(true);
  librarySearch.browse();
}
renderQueue();
renderSubmissionRecovery();
try {
  const config = await api("config");
  renderPreparationRecovery();
  discardReasons = config.discardReasons || {};
  subtitleRemoval = config.subtitleRemoval === true;
  subtitleCopy = config.subtitleCopy === true;
  showSubtitleRefresh(config.subtitleLibraryRefresh);
  libraryVideoDeletion = config.libraryVideoDeletion === true;
  batchMetadataAvailable = !dedicatedSubtitle && config.metadataBatch === true;
  if (batchMetadataAvailable) renderQueue();
  updateLibraryDeleteButtons();
  for (const [key, label] of [["", "全部原因"], ...Object.entries(discardReasons), ["unrecorded", "未记录原因"]]) {
    const option = node("option", label);
    option.value = key;
    option.dataset.label = label;
    $("discardFilter").append(option);
  }
  await refreshJobs();
} catch (error) { message(error.message, true); }
