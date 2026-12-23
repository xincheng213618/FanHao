import { parentPort, workerData } from "node:worker_threads";
import { duplicateSnapshot } from "./source.js";
import { checkDuplicateAvailability } from "./availability.js";

try {
  const groups = workerData.index ?? duplicateSnapshot(workerData.dbPath);
  const snapshot = workerData.indexOnly ? groups : await checkDuplicateAvailability(groups, workerData.roots);
  parentPort.postMessage({ snapshot });
}
catch { parentPort.postMessage({ error: "重复文件索引暂时不可用，请重试。" }); }
