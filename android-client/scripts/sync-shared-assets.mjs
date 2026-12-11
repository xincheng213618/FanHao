import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const projectDir = path.resolve(scriptDir, "..");
const legacyGamesDir = path.join(projectDir, "www", "games");

// These modules have no platform imports. Edit the Web sources and synchronize
// their packaged copies before calculating the Android asset version.
for (const file of [
  "platform/accounts/account-ui.js", "platform/accounts/account.css",
  "modules/music/progress-session.js", "modules/music/music-progress-writer.js"
]) {
  const target = path.join(projectDir, "www", file);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.copyFileSync(path.join(projectDir, "..", "public", file), target);
}

// Older builds generated this folder before Capacitor copied the WebView assets.
const legacyGames = fs.lstatSync(legacyGamesDir, { throwIfNoEntry: false });
if (legacyGames) {
  if (!legacyGames.isDirectory() || fs.realpathSync(legacyGamesDir) !== legacyGamesDir) {
    throw new Error(`Unexpected generated asset path: ${legacyGamesDir}`);
  }
  fs.rmSync(legacyGamesDir, { recursive: true });
}

console.log("shared-assets: account form and music progress synchronized");
