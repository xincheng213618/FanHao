import { pathToFileURL } from "node:url";
import { once } from "node:events";
import { monitorEventLoopDelay } from "node:perf_hooks";
const { serverHost } = await import(pathToFileURL(process.argv[2]).href);
if (!serverHost.server.listening) await once(serverHost.server, "listening");
process.send?.({ port: serverHost.server.address().port });
process.on("message", (message) => { if (message === "stop") serverHost.shutdown("fixture"); });

// Measure the service event loop. Wait for its timer to be active before
// allowing the client to submit a potentially blocking reload.
let delay;
process.on("message", message => {
  if (message === "begin-refresh-sample") {
    delay ??= monitorEventLoopDelay({ resolution: 2 });
    delay.reset();
    delay.enable();
    setTimeout(() => process.send?.({ ready: true }), 20);
  } else if (message === "end-refresh-sample") {
    setTimeout(() => {
      delay.disable();
      process.send?.({ peakMs: delay.max / 1e6 });
    }, 20);
  }
});
