import fs from "node:fs";
import path from "node:path";
import { Worker } from "node:worker_threads";
import { createLibraryRefresh } from "../library/refresh-receipts.js";
import { ensureRealPathWithinRoots } from "../../../../platform/server/library-path-safety.js";
import { atomic, copyPath, driveOf, frameDrive, initStore, matchedRepair, openStore, signature } from "./store.js";
import { deleteDamaged, deletionLog, removeHistory } from "./deletions.js";
import { drivePage, repairOverview, sharesQueue } from "./drive-view.js";
import { UNSUPPORTED_SEGMENT_TIMING } from "./mp4.js";

function requireValue(value, reason) {
  if (!value) throw Object.assign(new Error(reason), { statusCode: 400 });
  return value;
}

export function createFrameOrderRuntime({ roots, dbFile, corePath, getCoreDb, onIndexChanged, ffprobePath = "ffprobe", ffmpegPath = "ffmpeg", requireLocalAdmin, readJsonBody, sendJson }) {
  const locations = [...new Set(roots.map(root => path.resolve(root)))];
  const workers = new Map();
  const deletions = new Set();
  let db, closing = false, historyPending = false;

  // A Worker commits one marker per change. Read the latest once for the
  // whole batch. A failed refresh never changes the job's own result.
  const refresh = createLibraryRefresh({ dbPath: corePath || dbFile, getCoreDb, onIndexChanged }, "frame-order");

  // A stale working list must not block access to a committed receipt, even
  // on the first request after a restart. Opening the history retries the sync.
  function syncHistory() {
    try {
      const deleted = deletionLog(corePath, db);
      historyPending = false;
      return deleted;
    } catch {
      historyPending = true;
      return null;
    }
  }

  function open() {
    requireValue(!closing, "服务正在关闭");
    if (!db) {
      fs.mkdirSync(path.dirname(dbFile), { recursive: true });
      // Publish the handle only after interrupted jobs have been recovered.
      const candidate = openStore(dbFile);
      try { initStore(candidate); }
      catch (error) {
        try { candidate.close(); } catch { /* Preserve the startup error. */ }
        throw error;
      }
      db = candidate;
      syncHistory();
    }
    return db;
  }
  function setState(id, state, message = "") {
    db.prepare("UPDATE jobs SET state=?,message=? WHERE id=?").run(state, message, id);
  }

  function schedule() {
    if (closing) return;
    const busy = db.prepare("SELECT kind,drive,root,driveRetry FROM jobs WHERE state IN ('running','pausing')").all();
    for (const job of db.prepare("SELECT * FROM jobs WHERE state='queued' ORDER BY kind,id").all()) {
      if (busy.some(active=>sharesQueue(active,job))) continue;
      if (!locations.includes(job.root)) { setState(job.id, "failed", "目录已移出资料库"); continue; }
      setState(job.id, "running");
      busy.push(job);
      const held = workers.get(job.id);
      if (held) {
        Atomics.store(held.flags, 0, 0);
        Atomics.notify(held.flags, 0);
        continue;
      }
      const control = new SharedArrayBuffer(4);
      const info = { flags: new Int32Array(control) };
      let worker;
      try {
        worker = new Worker(new URL("./worker.js", import.meta.url), { workerData: { dbFile, corePath, job, control, ffprobePath, ffmpegPath } });
      } catch (error) {
        busy.pop();
        setState(job.id, "failed", error.message);
        continue;
      }
      workers.set(job.id, info);
      worker.on("message", event => {
        if (event.installed) info.changed = true;
        else if (event.finished || event.failed) info.end = event;
        else if (event.paused) {
          setState(job.id, "paused");
          schedule();
        } else info.current = event;
      });
      worker.on("error", error => { info.end = { failed: error.message }; });
      info.exit = new Promise(resolve => worker.once("exit", code => {
        workers.delete(job.id);
        if (info.end?.finished) {
          try {
            atomic(db, () => {
              setState(job.id, "done");
              const parent = db.prepare("SELECT * FROM jobs WHERE id=?").get(job.id);
              if (parent.kind === "scan" && parent.automatic) enqueueRepairs(parent);
            });
          } catch (error) { setState(job.id, "failed", error.message); }
        }
        else if (info.end?.space) setState(job.id, "paused", info.end.failed);
        else if (closing) setState(job.id, "paused", "下次从未完成的文件继续");
        else setState(job.id, "failed", info.end?.failed || "后台进程退出 " + code);
        if (info.changed && !closing) refresh.retry();
        resolve();
        schedule();
      }));
    }
  }

  // A timing skip can be rechecked by the current parser without enumerating
  // the rest of the directory or enabling automatic repair/deletion.
  function recheck(id) {
    requireValue(Number.isSafeInteger(id) && id > 0, "请选择一条需复查的记录");
    const item = requireValue(db.prepare(`SELECT f.file,f.signature,j.root,j.folder,j.drive
      FROM visible_frame_results f JOIN jobs j ON j.id=f.job JOIN files s ON s.id=f.original
      WHERE f.id=? AND f.state='skip' AND f.note=? AND f.resolution IS NULL
        AND j.kind='repair' AND j.state='done' AND s.job=j.parent AND s.file=f.file
        AND s.signature=f.signature AND s.state='risk' AND s.eligible=0
        AND NOT EXISTS(SELECT 1 FROM files r WHERE r.file=f.file AND r.id>f.id
          AND (r.original IS NOT NULL OR r.state IN ('index','pending','fixed')))`)
      .get(id,"已保留原片 · " + UNSUPPORTED_SEGMENT_TIMING), "此记录已变化或无需复查，请刷新队列");
    const folder = path.dirname(item.file);
    const volume = checkedVolume(item);
    requireValue(volume === driveOf(item.root,folder) && /\.(mp4|m4v)$/i.test(item.file) &&
      ensureRealPathWithinRoots(item.file,[item.folder]) === item.file, "文件不在原任务目录中");
    const stat = fs.lstatSync(item.file,{bigint:true});
    requireValue(stat.isFile() && !stat.isSymbolicLink() && signature(stat) === item.signature, "源文件已变化，请重新发现");
    const previous = db.prepare(`SELECT j.id FROM jobs j JOIN files f ON f.job=j.id
      WHERE j.recheckOf=? AND f.file=? AND f.signature=? AND f.state<>'error' ORDER BY j.id DESC LIMIT 1`)
      .get(id,item.file,item.signature);
    if (previous) return previous.id;
    const scan = db.prepare("INSERT INTO jobs(kind,root,folder,drive,only4k,quick,created,recheckOf) VALUES('scan',?,?,?,0,1,?,?)")
      .run(item.root,folder,volume,Date.now(),id).lastInsertRowid;
    db.prepare("INSERT INTO files(job,file,signature,state) VALUES(?,?,?,'index')").run(scan,item.file,item.signature);
    return scan;
  }

  function create(input) {
    if (input.kind === "scan") {
      if (input.recheck !== undefined) return recheck(input.recheck);
      const root = requireValue(locations.find(r => r === input.root), "请选择已配置的资料库目录");
      const folder = path.resolve(root, String(input.folder || "").trim().replace(/^"|"$/g, ""));
      ensureRealPathWithinRoots(folder, [root]);
      requireValue(!db.prepare("SELECT id FROM jobs WHERE kind='scan' AND folder=? AND state NOT IN ('done','failed')").get(folder),
        "此目录已有发现任务，可以继续原任务");
      const id = db.prepare("INSERT INTO jobs(kind,root,folder,drive,only4k,quick,created,automatic,replaceSource,autoDeleteDamaged) VALUES('scan',?,?,?,?,?,?,?,?,?)")
        .run(root, folder, driveOf(root,folder), Number(!!input.only4k), Number(!!input.quick), Date.now(),
          Number(input.automatic === true),Number(input.replaceSource === true),Number(input.autoDeleteDamaged === true)).lastInsertRowid;
      db.prepare("INSERT INTO dirs VALUES(?,?)").run(id, folder);
      return id;
    }
    requireValue(input.kind === "repair" && input.confirm === true, "请明确选择要生成副本的文件");
    const parent = requireValue(db.prepare("SELECT * FROM jobs WHERE id=? AND kind='scan'").get(Number(input.parent)), "发现任务不存在");
    requireValue(Array.isArray(input.ids) && input.ids.length && input.ids.length <= 1000 && input.ids.every(Number.isSafeInteger),
      "每批请选择 1 至 1000 个文件");
    if (input.retryOf !== undefined) {
      const plan = repairOverview(db,db.prepare("SELECT * FROM jobs ORDER BY id DESC").all(),locations);
      const group = plan.groups.find(g=>g.parent===parent.id);
      const allowed = new Map(group?.ids.map((id,i)=>[id,group.retryOf[i]]));
      requireValue(Array.isArray(input.retryOf) && input.retryOf.length === input.ids.length &&
        input.ids.every((id,i)=>allowed.has(id) && allowed.get(id) === input.retryOf[i]), "重试清单已变化，请重新选择");
    }
    return enqueueRepairs({...parent,replaceSource:Number(input.replaceSource === true)}, [...new Set(input.ids)],
      input.retryOf !== undefined || !!parent.recheckOf);
  }

  function enqueueRepairs(parent, selection, driveRetry = false) {
    const params = [parent.id];
    let where = "job=? AND state='risk' AND eligible=1 AND f.resolution IS NULL AND NOT EXISTS(SELECT 1 FROM files r WHERE " + matchedRepair + ")";
    if (selection) {
      where += " AND id IN (SELECT value FROM json_each(?))";
      params.push(JSON.stringify(selection));
    }
    const count = db.prepare("SELECT count(*) n FROM frame_results f WHERE " + where).get(...params).n;
    if (selection) requireValue(count === selection.length, "部分文件已有副本、已入队或不可修复，请刷新后重选");
    if (!count) return;
    const id = db.prepare("INSERT INTO jobs(kind,root,folder,drive,only4k,quick,parent,created,replaceSource,driveRetry) VALUES('repair',?,?,?,?,0,?,?,?,?)")
      .run(parent.root, parent.folder, checkedVolume(parent), 0, parent.id, Date.now(),parent.replaceSource,Number(driveRetry)).lastInsertRowid;
    db.prepare("INSERT INTO files(job,file,quality,width,height,codec,signature,bytes,state,original) " +
      "SELECT ?,file,quality,width,height,codec,signature,bytes,'pending',id FROM frame_results f WHERE " + where).run(id,...params);
    return id;
  }

  function checkedVolume(job) {
    requireValue(locations.includes(job.root), "目录已移出资料库");
    const drive = driveOf(job.root,job.folder);
    requireValue(!job.drive.startsWith("volume:") || drive === job.drive, "资料库所在卷已改变，请重新发现");
    return drive;
  }

  function submit(action, input) {
    open();
    const id = atomic(db, () => {
      if (action === "create") return create(input);
      const job = requireValue(db.prepare("SELECT * FROM jobs WHERE id=?").get(Number(input.id)), "任务不存在");
      if (action === "automatic") {
        requireValue(job.kind === "scan" && !job.recheckOf && typeof input.enabled === "boolean" && job.state !== "done", "只能切换未完成的目录发现任务");
        db.prepare("UPDATE jobs SET automatic=?,replaceSource=? WHERE id=?")
          .run(Number(input.enabled),Number(input.replaceSource === true),job.id);
      } else if (action === "pause") {
        requireValue(["running","queued"].includes(job.state), "此任务当前不可暂停");
        if (job.state === "queued") setState(job.id, "paused");
        else {
          setState(job.id, "pausing");
          Atomics.store(workers.get(job.id).flags, 0, 1);
        }
      } else {
        requireValue(action === "resume" && ["paused","failed"].includes(job.state), "此任务当前不可继续");
        db.prepare("UPDATE jobs SET drive=? WHERE id=?").run(checkedVolume(job),job.id);
        setState(job.id, "queued");
      }
      return job.id;
    });
    schedule();
    return { id };
  }

  function removeResolved(input) {
    requireValue(input.confirm === true, "请确认移除已修复和源文件已不存在的记录");
    open();
    return atomic(db, () => {
      let scope;
      const args = [];
      if (input.id !== undefined) {
        requireValue(Number.isSafeInteger(input.id) && input.id > 0 && input.all === undefined && input.drive === undefined,
          "请选择一个任务");
        requireValue(db.prepare("SELECT 1 FROM jobs WHERE id=?").get(input.id), "任务不存在");
        scope = "job=?";
        args.push(input.id);
      } else {
        requireValue(input.kind === "repair", "请选择修复队列");
        let drive = "";
        if (input.drive !== undefined) {
          requireValue(typeof input.drive === "string" && input.all === undefined, "请选择一个盘");
          const key = frameDrive(input.drive);
          requireValue(key && key === input.drive.replaceAll("/", "\\").replace(/\\+$/, "").toUpperCase(), "盘符或共享根目录无效");
          drive = " AND frame_drive(root)=?";
          args.push(key);
        } else requireValue(input.all === true, "请选择要移除记录的范围");
        scope = "job IN (SELECT id FROM jobs WHERE kind='repair' AND state='done'" + drive + ")";
      }
      // Never mutate a receipt, a work queue or a retry claim. A concurrent
      // completion after this transaction remains visible until the next click.
      const added = db.prepare("INSERT INTO removed_resolved(entry,receipt) SELECT id,resolution FROM frame_results WHERE " +
        scope + " AND resolution IS NOT NULL ON CONFLICT(entry,receipt) DO NOTHING RETURNING receipt").all(...args);
      const missing = added.filter(row => row.receipt === 0).length;
      return { removed:added.length, fixed:added.length-missing, missing };
    });
  }

  function snapshot(params) {
    open();
    if (params.get("history") === "1") {
      const deleted = syncHistory();
      if (!deleted) throw new Error("暂时无法同步删除记录，请稍后重新打开重下清单");
      return { deleted };
    }
    // Keep job counts, drive summaries and page rows on the same WAL
    // snapshot, without claiming the writer lock from active workers.
    db.exec("BEGIN");
    let data;
    try { data = readSnapshot(params); }
    finally { if (db.isTransaction) db.exec("ROLLBACK"); }
    if (data.jobs) {
      data.libraryRefresh = refresh.read();
      if (historyPending) data.historyPending = true;
    }
    return data;
  }

  function readSnapshot(params) {
    const jobs = db.prepare("SELECT * FROM jobs ORDER BY id DESC").all();
    const byDrive = params.has("drive");
    const id = Number(params.get("id")) || (byDrive ? 0 : jobs[0]?.id);
    const group = db.prepare("SELECT state,count(*) n,count(*) FILTER(WHERE resolution>0) fixed," +
      "count(*) FILTER(WHERE resolution=0) missing FROM visible_frame_results WHERE job=? GROUP BY state");
    const removed = new Map(db.prepare("SELECT f.job,count(*) n FROM removed_resolved a JOIN files f ON f.id=a.entry GROUP BY f.job")
      .all().map(row => [row.job,row.n]));
    for (const job of jobs) {
      job.current = workers.get(job.id)?.current;
      if (job.state === "queued") {
        const blocker = jobs.find(j => ["running","pausing"].includes(j.state) && sharesQueue(j,job));
        if (blocker) job.message = (blocker.drive===job.drive ? "同一卷" : "同盘") + "的任务 #" + blocker.id + " 正在执行，结束或暂停后自动开始";
      }
      job.removedResolved = removed.get(job.id) || 0;
      if (job.id === id || job.kind === "repair" || !["done","failed"].includes(job.state)) {
        job.counts = {};
        job.fileCount = job.removableFixed = job.removableMissing = 0;
        for (const row of group.all(job.id)) {
          job.fileCount += row.n;
          job.removableFixed += row.fixed;
          job.removableMissing += row.missing;
          const state = row.state === "fixed" ? "lost" : row.state;
          if (row.n > row.fixed || state === "error") job.counts[state] = (job.counts[state] || 0) + row.n - row.fixed;
        }
        if (job.removableFixed) job.counts[job.kind === "scan" ? "fixed" : "saved"] = job.removableFixed;
      }
    }
    let drives;
    if (byDrive || params.get("retry") === "1") {
      const overview = repairOverview(db,jobs,locations);
      drives = overview.drives;
      if (params.get("retry") === "1") return {groups:overview.groups,drives};
      if (!id) return { roots:locations,jobs,canRemoveResolved:true,canRecheck:true,...drivePage(overview,params) };
    }
    const filter = params.get("filter"), q = params.get("q")?.trim() || "";
    const page = Math.max(0, Number.parseInt(params.get("page")) || 0);
    let clause = " FROM visible_frame_results f WHERE job=? AND instr(lower(file),lower(?))>0";
    if (filter === "issues") clause += " AND state IN ('risk','review','error','damaged','fixed','deleted','lost')";
    if (filter === "damaged") clause += " AND state='damaged'";
    if (filter === "ready") clause += " AND eligible=1 AND f.resolution IS NULL AND NOT EXISTS(SELECT 1 FROM files r WHERE " + matchedRepair + ")";
    if (params.get("uhd") === "1") clause += " AND quality=1";
    // Filter the effective status before both COUNT and LIMIT, without changing receipts or job counts.
    const hideFixed = params.get("hideFixed") === "1";
    if (hideFixed) clause += " AND (f.resolution IS NULL OR f.resolution=0)";
    const total = id ? db.prepare("SELECT count(*) n" + clause).get(id, q).n : 0;
    const rows = total ? db.prepare("SELECT id,file,width,height,codec,bytes,quality,state,note,eligible,backwards,maxMs,output,reused,resolution," +
      "(SELECT note FROM files r WHERE f.state='risk' AND r.original=f.id AND r.state='error' ORDER BY r.id DESC LIMIT 1) AS repairError," +
      "(SELECT state FROM files r WHERE f.original IS NULL AND " + matchedRepair + " ORDER BY r.state='saved' DESC,r.id DESC LIMIT 1) AS repair" +
      clause + " ORDER BY quality DESC,id LIMIT 50 OFFSET ?").all(id, q, page*50) : [];
    const recovery = db.prepare("SELECT job,output FROM files WHERE id=?");
    for (const row of rows) {
      if ((row.state === "error" || row.state === "skip") && row.resolution > 0 && !row.repair) {
        const retry = recovery.get(row.resolution);
        Object.assign(row, { state:"saved", output:retry.output, note:"任务 #" + retry.job + " 重试成功 · 首次尝试：" + row.note });
      } else if (row.state === "fixed" && !row.resolution) {
        Object.assign(row, {state:"lost",output:null,note:"副本缺失或身份变化，请重新发现"});
      }
      if (row.resolution === 0) row.eligible = 0;
      delete row.resolution;
    }
    return { roots:locations, jobs, rows, total, hideFixed, drives, canRemoveResolved:true, canRecheck:true };
  }

  async function routeApi(req, res, url) {
    const route = /^\/api\/fanhao\/frame-order(?:\/(create|pause|resume|automatic|delete-damaged|remove-resolved|remove-history|refresh))?$/.exec(url.pathname);
    if (!route) return false;
    if (!requireLocalAdmin(req, res)) return true;
    try {
      if (req.method === "GET" && !route[1]) sendJson(res, 200, snapshot(url.searchParams));
      else if (req.method === "POST" && route[1]) {
        const body = await readJsonBody(req, 65536);
        requireValue(body && typeof body === "object" && !Array.isArray(body), "请求格式无效");
        if (route[1] === "refresh") {
          requireValue(!closing, "服务正在关闭");
          requireValue(Object.keys(body).length === 1 && Number.isSafeInteger(body.revision) && body.revision > 0,
            "请根据最新的待刷新记录重试");
          sendJson(res, 200, { libraryRefresh: refresh.retry(body.revision) });
        } else if (route[1] === "remove-history") {
          requireValue(body.confirm === true && Array.isArray(body.ids) && body.ids.length > 0 &&
            body.ids.every(id => Number.isSafeInteger(id) && id > 0), "请选择要从重下清单删除的记录");
          open();
          sendJson(res,200,removeHistory(corePath,db,body.ids));
        } else if (route[1] === "delete-damaged") {
          requireValue(body.confirm===true && Number.isSafeInteger(body.id) && typeof body.file==="string","请选择要删除的损坏视频");
          open();
          const task = deleteDamaged({db,corePath,roots:locations,ffprobePath,entryId:body.id,expectedFile:body.file});
          deletions.add(task);
          try {
            const receipt = await task;
            // The immutable deletion receipt has already committed. The
            // working list and the in-memory catalog can be rebuilt separately.
            if (!syncHistory()) receipt.historyPending = true;
            sendJson(res,200,{...receipt, libraryRefresh: closing ? refresh.read() : refresh.retry()});
          } finally { deletions.delete(task); }
        } else if (route[1] === "remove-resolved") sendJson(res, 200, removeResolved(body));
        else sendJson(res, 202, submit(route[1], body));
      } else sendJson(res, 405, { error: "不支持此操作" });
    } catch (error) {
      if (!res.destroyed) sendJson(res, error.statusCode || 503, { error: error.message });
    }
    return true;
  }

  function beginStop() {
    closing = true;
    for (const { flags } of workers.values()) {
      Atomics.store(flags, 0, 2);
      Atomics.notify(flags, 0);
    }
  }
  async function stop() {
    beginStop();
    await Promise.all([...workers.values()].map(w => w.exit));
    await Promise.allSettled([...deletions]);
    db?.close();
    db = null;
  }
  async function playbackCopy(file) {
    if (!file.path || closing || !/\.(mp4|m4v)$/i.test(file.path)) return file;
    try {
      const row = open().prepare("SELECT signature,output,outputSig FROM files WHERE file=? AND state='saved' AND outputSig IS NOT NULL ORDER BY id DESC LIMIT 1").get(file.path);
      if (!row || row.output !== copyPath(file.path)) return file;
      const [source, copy, directory] = await Promise.all([file.path,row.output,path.dirname(row.output)]
        .map(p => fs.promises.lstat(p,{bigint:true})));
      if (!directory.isDirectory() || directory.isSymbolicLink() || !source.isFile() || !copy.isFile() ||
          signature(source) !== row.signature || signature(copy) !== row.outputSig) return file;
      ensureRealPathWithinRoots(row.output, locations);
      return { ...file, path:row.output, size:Number(copy.size) };
    } catch { return file; }
  }
  return { routeApi, playbackCopy, beginStop, stop };
}
