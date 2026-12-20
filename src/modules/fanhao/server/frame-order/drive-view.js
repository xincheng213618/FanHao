import { frameDrive, matchedRepair } from "./store.js";
import { manualRetryCategory } from "./retry.js";

// Separate mount points can share a network drive. Keep volume exclusion
// for every task, and serialize repair writes on that drive during retries.
export function sharesQueue(a,b) {
  if (a.drive === b.drive) return true;
  return a.kind === "repair" && b.kind === "repair" && !!(a.driveRetry || b.driveRetry)
    && frameDrive(a.root) === frameDrive(b.root);
}

// Pick the last attempt BEFORE applying removals. Otherwise cleaning a
// successful retry would bring its earlier failure back into the drive queue.
function latestRepairs(db) {
  return db.prepare(`SELECT f.id,f.job,f.original,f.file,f.width,f.height,f.codec,f.bytes,f.quality,
    f.state,f.note,f.output,f.resolution,
    (f.state='error' AND f.resolution IS NULL AND f.output IS NULL AND f.temp IS NULL
      AND f.outputSig IS NULL AND f.tempId IS NULL AND NOT EXISTS(SELECT 1 FROM swaps WHERE id=f.id)
      AND s.state='risk' AND s.eligible=1 AND s.signature=f.signature AND s.file=f.file AND s.job=j.parent
      AND j.state='done' AND NOT EXISTS(SELECT 1 FROM files r WHERE ${matchedRepair})) AS eligibleRetry
    FROM visible_frame_results f JOIN jobs j ON j.id=f.job
    LEFT JOIN files s ON s.id=f.original
    WHERE j.kind='repair' AND f.id IN (
      SELECT MAX(id) FROM files WHERE original IS NOT NULL GROUP BY file COLLATE NOCASE
    ) ORDER BY f.quality DESC,f.id DESC`).all();
}

export function repairOverview(db,jobs,locations) {
  const drives = new Map(), batches = new Map(), groups = new Map();
  const byId = new Map(jobs.map(j => [j.id,j]));
  for (const job of jobs) {
    if (job.kind !== "repair") continue;
    const key = job.disk = frameDrive(job.root);
    if (!drives.has(key)) drives.set(key, {
      key, kind:"repair", batches:[], counts:{}, fileCount:0, retryCount:0,
      removableFixed:0, removableMissing:0, removedResolved:0
    });
    const disk = drives.get(key);
    disk.batches.push(job.id);
    batches.set(job.id,disk);
    if (job.state === "done") {
      disk.removableFixed += job.removableFixed || 0;
      disk.removableMissing += job.removableMissing || 0;
      disk.removedResolved += job.removedResolved || 0;
    }
  }
  const rows = latestRepairs(db);
  for (const row of rows) {
    const disk = batches.get(row.job), job = byId.get(row.job), parent = byId.get(job.parent);
    const category = row.eligibleRetry && parent?.kind === "scan" && locations.includes(parent.root)
      && frameDrive(parent.root) === disk.key && manualRetryCategory(row.note);
    row.retryable = !!category;
    delete row.eligibleRetry;
    if (category) {
      if (!groups.has(parent.id)) groups.set(parent.id,{
        parent:parent.id,folder:parent.folder,drive:disk.key,ids:[],retryOf:[],bytes:0,counts:{}
      });
      const group = groups.get(parent.id);
      group.ids.push(row.original);
      group.retryOf.push(row.id);
      group.bytes += row.bytes || 0;
      group.counts[category] = (group.counts[category] || 0) + 1;
      disk.retryCount++;
    }
    if (row.resolution === 0) row.state = "missing";
    else if (row.resolution > 0) row.state = "saved";
    delete row.resolution;
    disk.fileCount++;
    disk.counts[row.state] = (disk.counts[row.state] || 0) + 1;
  }
  for (const disk of drives.values()) {
    const batch = disk.batches.map(id=>byId.get(id));
    const active = ["running","pausing","queued","paused","failed"].map(state=>batch.find(j=>j.state===state)).find(Boolean);
    disk.state = active?.state || "done";
    disk.current = active?.current;
    disk.message = active?.message;
    disk.controlId = active?.id;
  }
  const sorted = [...drives.values()].sort((a,b)=>a.key.localeCompare(b.key,"zh-CN"));
  return { drives:sorted, groups:[...groups.values()], rows };
}

export function drivePage(overview,params) {
  const { drives } = overview;
  const requested = frameDrive(params.get("drive") || "");
  const driveJob = drives.find(d=>d.key === requested) ||
    drives.find(d=>["running","pausing","queued"].includes(d.state)) ||
    drives.find(d=>d.retryCount) || drives.find(d=>d.fileCount) || drives[0];
  const page = Math.max(0,Number.parseInt(params.get("page")) || 0);
  const q = params.get("q")?.trim().toLowerCase();
  const filter = params.get("filter");
  const priority = row => ["pending","verified"].includes(row.state) ? 0 : row.retryable ? 1 :
    row.state === "error" ? 2 : row.state === "saved" ? 4 : 3;
  const rows = overview.rows.filter(row => {
    if (!driveJob?.batches.includes(row.job)) return false;
    if (q && !row.file.toLowerCase().includes(q)) return false;
    if (params.get("uhd") === "1" && !row.quality) return false;
    if (filter === "issues") return ["error","lost","skip","missing"].includes(row.state);
    if (filter === "retryable") return row.retryable;
    if (filter === "active") return ["pending","verified"].includes(row.state);
    return !["skip","saved","missing","error"].includes(filter) || row.state === filter;
  }).sort((a,b)=>priority(a)-priority(b));
  return {drives,driveJob,total:rows.length,rows:rows.slice(page*50,page*50+50)};
}
