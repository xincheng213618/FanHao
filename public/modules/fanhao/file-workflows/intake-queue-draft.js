const STORAGE_KEY = "fanhao.intake.wash-queue.v1";
// Keep the storage key used when only submissions without a queue row were saved.
const SUBMISSION_RECEIPTS_KEY = "fanhao.intake.detached-submissions.v1";
const PREPARATION_RECEIPTS_KEY = "fanhao.intake.pending-preparations.v1";
const RESTORE_CONCURRENCY = 3;

export function intakeDraftPathKey(value) {
  const path = String(value || "");
  return /^[a-z]:[/\\]|^(?:\\\\|\/\/)/i.test(path) ? path.replaceAll("\\", "/").toLowerCase() : path;
}

const isFileSignature = (value) => Array.isArray(value) && value.length === 4 && value.every(Number.isFinite);

export function sameIntakeDraftSignature(saved, current) {
  return isFileSignature(saved) && isFileSignature(current) && saved.every((value, index) => value === current[index]);
}

function cleanEntry(entry) {
  if (typeof entry?.path !== "string" || !entry.path) return null;
  const result = {
    path: entry.path,
    code: typeof entry.code === "string" ? entry.code.slice(0, 40) : "",
    size: Number.isSafeInteger(entry.size) && entry.size > 0 ? entry.size : null,
    packageFolder: typeof entry.packageFolder === "string" ? entry.packageFolder : "",
    jobId: typeof entry.jobId === "string" ? entry.jobId : ""
  };
  if (isFileSignature(entry.signature)) result.signature = entry.signature;
  if (result.jobId && entry.requeueAfterCancellation === true) {
    result.requeueAfterCancellation = true;
    if (entry.cancellationWasQueued === true) result.cancellationWasQueued = true;
    if (typeof entry.cancellationReceiptKey === "string" && entry.cancellationReceiptKey) {
      result.cancellationReceiptKey = entry.cancellationReceiptKey;
    }
    const paths = Array.isArray(entry.cancellationPaths) ? entry.cancellationPaths.filter((path) => typeof path === "string" && path) : [];
    if (paths.length) result.cancellationPaths = paths;
  }
  return result;
}

export function readIntakeQueueDraft(fallback = { entries: [], selected: "" }) {
  try {
    const raw = sessionStorage.getItem(STORAGE_KEY);
    if (raw === null) return { entries: [], selected: "" };
    const value = JSON.parse(raw);
    if (!Array.isArray(value?.entries)) return fallback;
    const entries = value.entries.map(cleanEntry).filter(Boolean);
    const selected = typeof value.selected === "string" ? value.selected : "";
    return { entries, selected };
  } catch { return fallback; }
}

export function saveIntakeQueueDraft(draft) {
  try {
    if (draft.entries.length) sessionStorage.setItem(STORAGE_KEY, JSON.stringify(draft));
    else sessionStorage.removeItem(STORAGE_KEY);
    return true;
  } catch { return false; }
}

function cleanPendingSubmission(job) {
  if (typeof job?.id !== "string" || !job.id || typeof job.source !== "string" || !job.source
    || typeof job.action !== "string" || typeof job.state !== "string" || typeof job.receiptKey !== "string" || !job.receiptKey) return null;
  const result = { id: job.id, source: job.source, action: job.action, state: job.state, receiptKey: job.receiptKey };
  if (typeof job.code === "string") result.code = job.code;
  if (typeof job.updatedAt === "string") result.updatedAt = job.updatedAt;
  if (job.libraryRefresh?.pending) result.libraryRefresh = { state: "pending", pending: true };
  if (job.favoritePending) result.favoritePending = true;
  if (Number.isSafeInteger(job.requestDeadline) && job.requestDeadline > 0) result.requestDeadline = job.requestDeadline;
  if (job.package) {
    const folder = typeof job.package.folder === "string" ? job.package.folder : "";
    const videos = Array.isArray(job.package.videos)
      ? job.package.videos.filter((video) => typeof video?.path === "string" && video.path).map(({ path }) => ({ path })) : [];
    if (folder || videos.length) result.package = { folder, videos };
  }
  return result;
}

export function readPendingIntakeSubmissions(fallback = []) {
  try {
    const records = JSON.parse(sessionStorage.getItem(SUBMISSION_RECEIPTS_KEY) ?? "[]");
    return Array.isArray(records) ? records.map(cleanPendingSubmission).filter(Boolean) : fallback;
  } catch { return fallback; }
}

function updatePendingIntakeSubmissions(update) {
  try {
    const records = update(readPendingIntakeSubmissions());
    if (records.length) sessionStorage.setItem(SUBMISSION_RECEIPTS_KEY, JSON.stringify(records));
    else sessionStorage.removeItem(SUBMISSION_RECEIPTS_KEY);
    return true;
  } catch { return false; }
}

export function rememberPendingIntakeSubmission(job, requestDeadline) {
  const receiptKey = crypto.getRandomValues(new Uint32Array(4)).join("-");
  const record = cleanPendingSubmission({ ...job, receiptKey, requestDeadline });
  if (!record) return null;
  const saved = updatePendingIntakeSubmissions((records) => [...records.filter(({ id }) => id !== record.id), record]);
  return saved ? receiptKey : null;
}

export function markPendingIntakeSubmissionResponse(id, receiptKey) {
  updatePendingIntakeSubmissions((records) => records.map((record) => record.id === id && record.receiptKey === receiptKey
    ? { ...record, requestDeadline: 0 } : record));
}

export function forgetPendingIntakeSubmission(id, receiptKey) {
  updatePendingIntakeSubmissions((records) => records.filter((job) => job.id !== id || job.receiptKey !== receiptKey));
}

function storedIntakePreparations() {
  try {
    const records = JSON.parse(sessionStorage.getItem(PREPARATION_RECEIPTS_KEY) ?? "[]");
    return Array.isArray(records) ? records.filter(record => typeof record?.scope === "string"
      && typeof record.key === "string" && /^[a-f0-9]{32}$/u.test(record.key)
      && typeof record.digest === "string" && /^(?:[a-f0-9]{64})?$/u.test(record.digest)) : [];
  } catch { return []; }
}

export function readPendingIntakePreparations(scope) {
  return storedIntakePreparations().filter(record => record.scope === scope);
}

function updateIntakePreparations(update) {
  try {
    const records = update(storedIntakePreparations());
    if (records.length) sessionStorage.setItem(PREPARATION_RECEIPTS_KEY, JSON.stringify(records));
    else sessionStorage.removeItem(PREPARATION_RECEIPTS_KEY);
  } catch { /* A live document can still use its current request key. */ }
}

export function rememberPendingIntakePreparation(scope, key, digest) {
  updateIntakePreparations(records => [...records.filter(record => record.scope !== scope || record.key !== key), { scope, key, digest }]);
}

export function forgetPendingIntakePreparation(scope, key) {
  updateIntakePreparations(records => records.filter(record => record.scope !== scope || record.key !== key));
}

export function intakeJobMatchesEntry(job, entry) {
  const source = intakeDraftPathKey(entry.path);
  const folder = intakeDraftPathKey(entry.packageFolder || entry.package?.folder);
  return Boolean((source && (source === intakeDraftPathKey(job.source)
    || job.package?.videos?.some(({ path }) => intakeDraftPathKey(path) === source)))
    || (folder && folder === intakeDraftPathKey(job.package?.folder)));
}

// A refresh or A marker can settle an existing receipt, but must never bind
// a newly dropped source at a path that was already cleaned.
const sourceFinished = job => job.libraryRefresh?.pending || job.favoritePending || job.state === "completed";

export function mergeIntakeQueueDraft(draft, queue, selected, jobs) {
  const running = jobs.filter((job) => job.active && !sourceFinished(job) && !["mark", "discardLibraryVideo"].includes(job.action));
  const entries = new Map(draft.entries.map((item) => [intakeDraftPathKey(item.path), item]));
  for (const item of queue) {
    if (item.library || !item.path) continue;
    const key = intakeDraftPathKey(item.path);
    const saved = entries.get(key);
    if (saved && (saved.requeueAfterCancellation || item.error)) continue;
    const job = running.findLast((candidate) => intakeJobMatchesEntry(candidate, item));
    entries.set(key, cleanEntry({
      path: item.path, code: item.pendingCode ?? item.code, size: item.size, signature: item.draftCodeSignature,
      packageFolder: item.package?.folder, jobId: job && String(job.id)
    }));
  }
  const savedSelection = entries.has(intakeDraftPathKey(selected)) ? selected : draft.selected;
  return { entries: [...entries.values()], selected: savedSelection };
}

export function intakeDraftJobOwns(entry, jobs) {
  return jobs.some((job) => !["mark", "discardLibraryVideo"].includes(job.action)
    && intakeJobMatchesEntry(job, entry)
    && (sourceFinished(job) ? String(job.id) === entry.jobId
      : job.active || ["committed", "interrupted", "blocked"].includes(job.state)));
}

export function restoreStandaloneDraftCode(item, ...entries) {
  if (item.package || item.library || item.error) return false;
  const reviewed = entries.find((entry) => !entry?.packageFolder && typeof entry?.code === "string" && entry.code
    && sameIntakeDraftSignature(entry.signature, item.signature));
  if (!reviewed) return false;
  item.code = reviewed.code;
  item.draftCodeSignature = reviewed.signature;
  return true;
}

export async function forEachIntakeDraftRead(entries, signal, read) {
  let next = 0;
  async function readNext() {
    while (!signal.aborted && next < entries.length) {
      const index = next++;
      await read(entries[index], index);
    }
  }
  await Promise.all(Array.from({ length: Math.min(entries.length, RESTORE_CONCURRENCY) }, readNext));
}

export async function restoreIntakeQueueDraft(entries, { scan, hasJob, cancellationCode, signal }) {
  const outcomes = [];
  await forEachIntakeDraftRead(entries, signal, async (entry, index) => {
    try {
      const occupied = await hasJob(entry);
      if (signal.aborted) return;
      if (occupied) {
        outcomes[index] = { entry, skipped: true };
        return;
      }
      const result = await scan(entry.packageFolder || entry.path);
      if (signal.aborted) return;
      if (!entry.packageFolder && (result.skippedAds || []).some((file) => intakeDraftPathKey(file) === intakeDraftPathKey(entry.path))) {
        outcomes[index] = { entry, filteredAd: true };
        return;
      }
      const item = (result.items || []).find((candidate) => !candidate.library && (entry.packageFolder
        ? intakeDraftPathKey(candidate.package?.folder) === intakeDraftPathKey(entry.packageFolder)
        : intakeDraftPathKey(candidate.path) === intakeDraftPathKey(entry.path) || candidate.package?.videos?.some(
          ({ path }) => intakeDraftPathKey(path) === intakeDraftPathKey(entry.path))));
      if (!item || item.error) throw new Error(item?.error || "未找到这份视频或下载包。");
      if (!item.package && !entry.packageFolder) {
        restoreStandaloneDraftCode(item, entry, cancellationCode?.(entry));
      }
      outcomes[index] = { entry, item };
    } catch (error) {
      outcomes[index] = { entry, error: error.message };
    }
  });
  return outcomes;
}
