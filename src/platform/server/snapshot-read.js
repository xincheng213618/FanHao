import { Worker } from "node:worker_threads";
import { archiveStoppedError } from "./archive-task-pool.js";

export function readSnapshot(workerUrl, workerData, signal) {
  if (signal.aborted) throw archiveStoppedError();
  return new Promise((resolve, reject) => {
    const worker = new Worker(workerUrl, {
      workerData, execArgv: process.execArgv.filter(arg => !arg.startsWith("--input-type"))
    });
    let result, failure;
    const cancel = () => { void worker.terminate().catch(error => { failure = error; }); };
    signal.addEventListener("abort", cancel, { once: true });
    const deadline = setTimeout(cancel, 60000);
    worker.once("message", message => { result = message; });
    worker.once("error", error => { failure = error; });
    // Retain the pool slot until the SQLite owner actually exits.
    worker.once("exit", code => {
      clearTimeout(deadline);
      signal.removeEventListener("abort", cancel);
      if (signal.aborted) reject(archiveStoppedError());
      else if (failure || code || !result) reject(Object.assign(new Error("数据读取失败，请重试", { cause: failure }), { statusCode: 503 }));
      else if (result.error) reject(Object.assign(new Error(result.error), { code: result.code, statusCode: 400 }));
      else resolve(result.value);
    });
  });
}
