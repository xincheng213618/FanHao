import { runWebPlayerFixture } from "./verify_web_player_lifecycle.mjs";

// Keep the bundled Plyr implementation, actual player.html and host module.
// Only media and local APIs are controlled: this is not a decoder benchmark.
const caseOption = process.argv.find(value => value.startsWith("--case="));
await runWebPlayerFixture({
  realPlyr: true,
  casePattern: caseOption?.slice(7) || /real Plyr|shortcut help|time jump|time link copying preserves|adjacent files |file list /
});
