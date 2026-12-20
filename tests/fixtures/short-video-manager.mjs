import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

export function startFixtureManager(root) {
  assert.equal(path.dirname(root), fs.realpathSync(os.tmpdir()));
  assert(path.basename(root).startsWith("fanhao-sv-management-"));
  const manager = spawn(process.env.PYTHON || (process.platform === "win32" ? "python" : "python3"),
    ["-B", "-u", fileURLToPath(new URL("./short_video_manager.py", import.meta.url)), root], {
      cwd: root, windowsHide: true, stdio: ["pipe", "pipe", "inherit"],
      env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, TEMP: root, TMP: root, PYTHONUTF8: "1" }
    });
  const exit = once(manager, "exit");
  const port = Promise.race([
    once(manager.stdout, "data", { signal: AbortSignal.timeout(15000) }).then(([data]) => Number(data.toString().trim())),
    exit.then(() => { throw new Error("isolated manager exited before ready"); })
  ]).then(value => {
    assert(Number.isInteger(value) && value > 0 && ![8765, 29998].includes(value));
    return value;
  });
  return {
    port,
    async stop() {
      if (!manager.stdin.destroyed && !manager.stdin.writableEnded) manager.stdin.end("\n");
      await exit;
    }
  };
}
