import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const verifier = fileURLToPath(new URL("./verify_ltx_catalog_sync.ps1", import.meta.url));
const runtimes = process.platform === "win32" ? ["powershell.exe", "pwsh.exe"] : ["pwsh"];

for (const executable of runtimes) {
  const result = spawnSync(executable, [
    "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", verifier
  ], { stdio: "inherit", windowsHide: true, timeout: 30_000 });
  if (result.error || result.status !== 0) {
    const reason = result.error?.message ?? (result.signal ? `signal ${result.signal}` : `exit code ${result.status}`);
    console.error(`LTX catalog sync fixture failed under ${executable} (${reason}).`);
    process.exitCode = 1;
  }
}
