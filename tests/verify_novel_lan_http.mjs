import { runNovelProgressFixture } from "./verify_novel_progress_requests.mjs";

// A private host-resolver mapping reaches only 127.0.0.1, while Chromium uses
// genuine non-secure HTTP capabilities; no crypto polyfill or LAN server.
const progress = await runNovelProgressFixture({ plainHttp: true });
console.log("Novel LAN HTTP progress passed", progress.checks);
