import { Worker } from "node:worker_threads";

export function fixtureListWorker(read) {
  return (url, options) => {
    const worker = new Worker(url, options);
    const post = worker.postMessage.bind(worker);
    worker.postMessage = (message, ...transfer) => {
      if (message.type !== "list") return post(message, ...transfer);
      const reply = result => worker.emit("message", { id: message.id, ...result });
      void Promise.resolve().then(() => read(new URL(message.url), worker)).then(data => {
        if (data === undefined) post(message, ...transfer);
        else reply({ ok: true, data });
      }, error => reply({ ok: false, error: String(error.message || error) }));
    };
    return worker;
  };
}
