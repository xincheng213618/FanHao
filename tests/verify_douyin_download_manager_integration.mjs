import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { createServerConfig } from "../src/bootstrap/server-config.js";
import {
  collectConfirmedLikeItems,
  hasUsableWorkMetadata,
  isConfirmedLikeItem
} from "../src/modules/short-videos/download-manager/like-extraction.mjs";
import { profileNicknameFromSnapshot } from "../src/modules/short-videos/download-manager/profile-nickname.mjs";

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const moduleDir = path.join(projectRoot, "src", "modules", "short-videos", "download-manager");
const downloaderDir = path.join(moduleDir, "downloader");
const expectedDbPath = path.join(moduleDir, "data", "douyin_downloads.sqlite");

assert.equal(
  profileNicknameFromSnapshot({
    heading: "白昼小熊",
    title: "白昼小熊的抖音 - 抖音",
    text: "白昼小熊\n时尚创作者\n2026年2月精选作者\n关注 176\n粉丝 1190.6万"
  }),
  "白昼小熊"
);
assert.equal(
  profileNicknameFromSnapshot({
    heading: "读屏标签已关闭",
    title: "白昼小熊的抖音 - 抖音",
    text: "读屏标签已关闭\n白昼小熊\n关注 176"
  }),
  "白昼小熊"
);

const likeTargetSecUid = "MS4wLjABAAAA-target";
const confirmedLike = {
  aweme_id: "7666425128226856563",
  user_digged: 1,
  author: { nickname: "喜欢作品作者" }
};
assert.equal(isConfirmedLikeItem(confirmedLike), true);
assert.equal(isConfirmedLikeItem({ ...confirmedLike, user_digged: 0 }), false);
assert.deepEqual(
  collectConfirmedLikeItems(
    {
      sec_uid: likeTargetSecUid,
      aweme_list: [
        confirmedLike,
        { aweme_id: "7665317108750712678", user_digged: 0 }
      ],
      recommendation: {
        sec_uid: "MS4wLjABAAAA-recommend",
        aweme_list: [
          { aweme_id: "7666285065705768314", user_digged: 1 }
        ]
      }
    },
    likeTargetSecUid
  ).map((item) => item.aweme_id),
  ["7666425128226856563"]
);
assert.deepEqual(
  collectConfirmedLikeItems(
    {
      sec_uid: "MS4wLjABAAAA-other",
      aweme_list: [confirmedLike]
    },
    likeTargetSecUid
  ),
  []
);
assert.equal(hasUsableWorkMetadata({ aweme_id: "7666425128226856563" }), false);
assert.equal(
  hasUsableWorkMetadata({
    aweme_id: "7666425128226856563",
    cover_url: "https://example.invalid/cover.jpg"
  }),
  true
);
assert.equal(
  profileNicknameFromSnapshot({
    heading: "",
    title: "白昼小熊的抖音 - 抖音",
    text: "白昼小熊\n时尚创作者\n2026年2月精选作者\n关注 176"
  }),
  "白昼小熊"
);
assert.equal(
  profileNicknameFromSnapshot({
    heading: "",
    title: "",
    text: "白昼小熊\n关注 176"
  }),
  "白昼小熊"
);

function listFilesRecursive(root, predicate) {
  if (!fs.existsSync(root)) return [];
  const files = [];
  for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
    if (entry.name === "__pycache__" || entry.name === "node_modules") continue;
    const absolutePath = path.join(root, entry.name);
    if (entry.isDirectory()) files.push(...listFilesRecursive(absolutePath, predicate));
    else if (entry.isFile() && predicate(absolutePath)) files.push(absolutePath);
  }
  return files.sort((left, right) => left.localeCompare(right));
}

function combinedSource(files) {
  return files
    .map((filePath) => `\n/* ${path.relative(moduleDir, filePath)} */\n${fs.readFileSync(filePath, "utf8")}`)
    .join("\n");
}

function assertStaticModuleGraph(staticFiles, staticRoot) {
  const importPatterns = [
    /(?:^|\n)\s*(?:import|export)\s+(?:[^'"\n]*?\sfrom\s*)?["']([^"']+)["']/g,
    /\bimport\s*\(\s*["']([^"']+)["']\s*\)/g
  ];
  for (const filePath of staticFiles) {
    const source = fs.readFileSync(filePath, "utf8");
    for (const pattern of importPatterns) {
      pattern.lastIndex = 0;
      for (let match = pattern.exec(source); match; match = pattern.exec(source)) {
        const specifier = match[1];
        if (!specifier?.startsWith(".")) continue;
        const cleanSpecifier = specifier.split(/[?#]/, 1)[0];
        const resolved = path.resolve(path.dirname(filePath), cleanSpecifier);
        const relative = path.relative(staticRoot, resolved);
        assert.equal(
          relative.startsWith("..") || path.isAbsolute(relative),
          false,
          `static ESM import escapes static root: ${path.relative(moduleDir, filePath)} -> ${specifier}`
        );
        const candidates = [
          resolved,
          `${resolved}.js`,
          `${resolved}.mjs`,
          path.join(resolved, "index.js"),
          path.join(resolved, "index.mjs")
        ];
        assert.equal(
          candidates.some((candidate) => fs.existsSync(candidate) && fs.statSync(candidate).isFile()),
          true,
          `missing static ESM import: ${path.relative(moduleDir, filePath)} -> ${specifier}`
        );
      }
    }
  }
}

function assertStaticStyleGraph(htmlFiles, staticRoot) {
  const pending = [];
  const visited = new Set();
  const resolveStyle = (ownerPath, specifier) => {
    const cleanSpecifier = specifier.split(/[?#]/, 1)[0];
    if (!cleanSpecifier || cleanSpecifier.startsWith("/fanhao/") || /^(?:https?:|data:)/i.test(cleanSpecifier)) {
      return null;
    }
    const resolved = cleanSpecifier.startsWith("/")
      ? path.resolve(staticRoot, `.${cleanSpecifier}`)
      : path.resolve(path.dirname(ownerPath), cleanSpecifier);
    const relative = path.relative(staticRoot, resolved);
    assert.equal(
      relative.startsWith("..") || path.isAbsolute(relative),
      false,
      `static stylesheet escapes static root: ${path.relative(moduleDir, ownerPath)} -> ${specifier}`
    );
    assert.equal(
      fs.existsSync(resolved) && fs.statSync(resolved).isFile(),
      true,
      `missing static stylesheet: ${path.relative(moduleDir, ownerPath)} -> ${specifier}`
    );
    return resolved;
  };

  for (const htmlPath of htmlFiles) {
    const html = fs.readFileSync(htmlPath, "utf8");
    const stylesheetPattern = /<link\b[^>]*\brel=["']stylesheet["'][^>]*\bhref=["']([^"']+)["'][^>]*>/gi;
    for (let match = stylesheetPattern.exec(html); match; match = stylesheetPattern.exec(html)) {
      const resolved = resolveStyle(htmlPath, match[1]);
      if (resolved) pending.push(resolved);
    }
  }

  while (pending.length) {
    const stylePath = pending.pop();
    if (visited.has(stylePath)) continue;
    visited.add(stylePath);
    const source = fs.readFileSync(stylePath, "utf8");
    const importPattern = /@import\s+(?:url\(\s*)?["']([^"']+)["']\s*\)?/gi;
    for (let match = importPattern.exec(source); match; match = importPattern.exec(source)) {
      const resolved = resolveStyle(stylePath, match[1]);
      if (resolved) pending.push(resolved);
    }
  }
}

const downloaderLicense = fs.readFileSync(path.join(downloaderDir, "LICENSE"), "utf8");
assert.match(downloaderLicense, /MIT License/i);
const downloaderApacheLicense = fs.readFileSync(
  path.join(downloaderDir, "LICENSES", "Apache-2.0.txt"),
  "utf8"
);
assert.match(downloaderApacheLicense, /Apache License\s+Version 2\.0, January 2004/i);

const config = createServerConfig({ projectRoot, env: {} });
assert.equal(config.SHORT_VIDEO_DOWNLOAD_MANAGER_DB_PATH, expectedDbPath);
assert.equal(config.SHORT_VIDEO_DOWNLOAD_MANAGER_URL, "http://127.0.0.1:8765");
assert.deepEqual(config.SHORT_VIDEO_ROOTS, ["D:\\Media\\ShortVideos"]);

const storageOverride = createServerConfig({
  projectRoot,
  env: { FANHAO_SHORT_VIDEO_STORAGE_ROOT: "R:\\ShortVideoArchive" }
});
assert.deepEqual(storageOverride.SHORT_VIDEO_ROOTS, ["R:\\ShortVideoArchive\\ShortVideos"]);

const overridePath = path.join(projectRoot, "tmp", "custom-douyin.sqlite");
const overridden = createServerConfig({ projectRoot, env: { FANHAO_DOUYIN_DOWNLOAD_MANAGER_DB: overridePath } });
assert.equal(overridden.SHORT_VIDEO_DOWNLOAD_MANAGER_DB_PATH, overridePath);
const managerUrlOverride = createServerConfig({ projectRoot, env: { FANHAO_DOUYIN_DOWNLOAD_MANAGER_URL: "http://127.0.0.1:9876" } });
assert.equal(managerUrlOverride.SHORT_VIDEO_DOWNLOAD_MANAGER_URL, "http://127.0.0.1:9876");

const managerCoreDir = path.join(moduleDir, "manager_core");
const managerPythonFiles = [
  path.join(moduleDir, "app.py"),
  ...listFilesRecursive(managerCoreDir, (filePath) => filePath.endsWith(".py"))
];
const appSource = combinedSource(managerPythonFiles);
assert.match(appSource, /SO_EXCLUSIVEADDRUSE/);
assert.doesNotMatch(appSource, /Desktop\\FanHao\\data\\short-videos\.sqlite/);
assert.doesNotMatch(appSource, /FANHAO_DIRECT_IMPORT|FANHAO_SHORT_VIDEO_DB/);
assert.doesNotMatch(
  appSource,
  /(?:INSERT\s+INTO|UPDATE|DELETE\s+FROM)\s+short_video_(?:users|videos|assets|follows|source_memberships)/i,
  "the download manager must not write the FanHao catalog schema"
);
const batchProfileSource = fs.readFileSync(path.join(moduleDir, "tools", "batch_profile_download.py"), "utf8");
assert.doesNotMatch(
  batchProfileSource,
  /FANHAO_SHORT_VIDEO_DB|sqlite3|short_video_(?:users|videos|assets)/,
  "batch download automation must use manager APIs instead of writing the FanHao catalog"
);

const migrationFixture = fs.mkdtempSync(path.join(os.tmpdir(), "fanhao-short-video-storage-"));
const sourceLibrary = path.join(migrationFixture, "old", "Library");
const destinationLibrary = path.join(migrationFixture, "new", "Library");
const managerFixtureDb = path.join(migrationFixture, "manager.sqlite");
const fanhaoFixtureDb = path.join(migrationFixture, "fanhao.sqlite");
fs.mkdirSync(destinationLibrary, { recursive: true });

const managerFixture = new DatabaseSync(managerFixtureDb);
managerFixture.exec("CREATE TABLE settings(key TEXT PRIMARY KEY, value TEXT); CREATE TABLE links(output_dir TEXT, local_file_paths TEXT)");
managerFixture.prepare("INSERT INTO settings(key, value) VALUES(?, ?)").run("output_dir", path.dirname(sourceLibrary));
managerFixture.prepare("INSERT INTO settings(key, value) VALUES(?, ?)").run("library_output_dir", sourceLibrary);
managerFixture.prepare("INSERT INTO links(output_dir, local_file_paths) VALUES(?, ?)").run(sourceLibrary, JSON.stringify([path.join(sourceLibrary, "clip.mp4")]));
managerFixture.close();

const fanhaoFixture = new DatabaseSync(fanhaoFixtureDb);
fanhaoFixture.exec("CREATE TABLE short_videos(source_path TEXT, cover_path TEXT)");
fanhaoFixture.prepare("INSERT INTO short_videos(source_path, cover_path) VALUES(?, ?)").run(path.join(sourceLibrary, "clip.mp4"), path.join(sourceLibrary, "clip.jpg"));
fanhaoFixture.close();

const migrationArgs = [
  path.join(projectRoot, "tools", "rebase_short_video_storage.mjs"),
  "--from", sourceLibrary,
  "--to", destinationLibrary,
  "--storage-root", path.dirname(destinationLibrary),
  "--manager-db", managerFixtureDb,
  "--fanhao-db", fanhaoFixtureDb,
  "--apply"
];
const unconfirmedMigrationResult = spawnSync(process.execPath, migrationArgs, { encoding: "utf8" });
assert.notEqual(unconfirmedMigrationResult.status, 0, "storage rebase must reject an unconfirmed online apply");
assert.match(
  `${unconfirmedMigrationResult.stderr || ""}${unconfirmedMigrationResult.stdout || ""}`,
  /--offline-confirmed/
);
const migrationResult = spawnSync(
  process.execPath,
  [...migrationArgs, "--offline-confirmed"],
  { encoding: "utf8" }
);
assert.equal(migrationResult.status, 0, migrationResult.stderr || migrationResult.stdout);

const migratedManager = new DatabaseSync(managerFixtureDb, { readOnly: true });
assert.equal(migratedManager.prepare("SELECT value FROM settings WHERE key='library_output_dir'").get().value, destinationLibrary);
assert.deepEqual(
  JSON.parse(migratedManager.prepare("SELECT local_file_paths FROM links").get().local_file_paths),
  [path.join(destinationLibrary, "clip.mp4")]
);
migratedManager.close();
const migratedFanhao = new DatabaseSync(fanhaoFixtureDb, { readOnly: true });
assert.equal(migratedFanhao.prepare("SELECT source_path FROM short_videos").get().source_path, path.join(destinationLibrary, "clip.mp4"));
migratedFanhao.close();
fs.rmSync(migrationFixture, { recursive: true, force: true });

const staticRoot = path.join(moduleDir, "static");
const staticHtmlFiles = listFilesRecursive(staticRoot, (filePath) => filePath.endsWith(".html"));
const staticScriptFiles = listFilesRecursive(
  staticRoot,
  (filePath) => filePath.endsWith(".js") || filePath.endsWith(".mjs")
);
assert.ok(staticScriptFiles.length > 0, "download-manager static scripts are missing");
assertStaticModuleGraph(staticScriptFiles, staticRoot);
assertStaticStyleGraph(staticHtmlFiles, staticRoot);
for (const staticScript of staticScriptFiles) {
  const syntax = spawnSync(process.execPath, ["--check", staticScript], { encoding: "utf8" });
  assert.equal(
    syntax.status,
    0,
    `invalid static script ${path.relative(moduleDir, staticScript)}\n${syntax.stderr || syntax.stdout}`
  );
}
const sharedPlayerHtml = fs.readFileSync(path.join(moduleDir, "static", "shared-player.html"), "utf8");
assert.match(sharedPlayerHtml, /\/fanhao\/short-video-app\.js/);

const installerBuilder = fs.readFileSync(path.join(projectRoot, "tools", "build_douyin_manager_installer.ps1"), "utf8");
assert.match(installerBuilder, /public'\);fanhao-public/);
assert.match(installerBuilder, /fetch-comments\.py/);
assert.match(installerBuilder, /douyin-downloader-LICENSE\.txt/);
assert.match(installerBuilder, /douyin-downloader-THIRD_PARTY_NOTICES\.md/);
assert.match(installerBuilder, /licenses\\Apache-2\.0\.txt/);
assert.doesNotMatch(installerBuilder, /Desktop[\\/]+Tool|Tool\\douyin-downloader/i);
assert.doesNotMatch(installerBuilder, /FANHAO_DIRECT_IMPORT|FANHAO_SHORT_VIDEO_DB/);

const downloaderPathspec = path.relative(projectRoot, downloaderDir).split(path.sep).join("/");
const trackedDownloaderResult = spawnSync("git", ["ls-files", "-z", "--", downloaderPathspec], {
  cwd: projectRoot,
  encoding: "utf8"
});
assert.equal(
  trackedDownloaderResult.status,
  0,
  `could not inspect tracked downloader files\n${trackedDownloaderResult.stderr || trackedDownloaderResult.stdout}`
);
const forbiddenRuntimeSegments = new Set([
  ".git",
  ".hypothesis",
  ".pytest_cache",
  ".ruff_cache",
  ".venv",
  "__pycache__",
  "build",
  "data",
  "dist",
  "downloaded",
  "htmlcov",
  "logs",
  "transcripts",
  "venv"
]);
const trackedSensitiveFiles = trackedDownloaderResult.stdout
  .split("\0")
  .filter(Boolean)
  .filter((repoPath) => {
    const relativePath = repoPath.replaceAll("\\", "/").slice(downloaderPathspec.length + 1);
    const lowerPath = relativePath.toLowerCase();
    const segments = lowerPath.split("/");
    const fileName = segments.at(-1) || "";
    if (segments.some((segment) => forbiddenRuntimeSegments.has(segment) || segment.endsWith(".egg-info"))) return true;
    if ([".cookies.json", ".env", "config.yml", "cookies.json", "dy_downloader.db"].includes(fileName)) return true;
    if (/^config(?:\..+)?\.ya?ml$/.test(fileName) && fileName !== "config.example.yml") return true;
    return /\.(?:db(?:\..*)?|log|m4a|mkv|mov|mp3|mp4|pid|sqlite(?:3|.*)?|wav|webm)$/.test(fileName);
  });
assert.deepEqual(trackedSensitiveFiles, [], `sensitive/runtime downloader files are tracked: ${trackedSensitiveFiles.join(", ")}`);

const rootGitignore = fs.readFileSync(path.join(projectRoot, ".gitignore"), "utf8");
for (const ignoredPath of [
  `${downloaderPathspec}/.venv/`,
  `${downloaderPathspec}/Downloaded/`,
  `${downloaderPathspec}/Transcripts/`,
  `${downloaderPathspec}/config*.yml`,
  `${downloaderPathspec}/config*.yaml`,
  `${downloaderPathspec}/.cookies.json`,
  `${downloaderPathspec}/config/cookies.json`,
  `${downloaderPathspec}/*.db`,
  `${downloaderPathspec}/*.sqlite*`
]) {
  assert.ok(rootGitignore.split(/\r?\n/).includes(ignoredPath), `root .gitignore is missing: ${ignoredPath}`);
}
for (const runtimeSample of [
  `${downloaderPathspec}/.venv/Scripts/python.exe`,
  `${downloaderPathspec}/.cookies.json`,
  `${downloaderPathspec}/config.yml`,
  `${downloaderPathspec}/config.codex-test.yml`,
  `${downloaderPathspec}/Downloaded/clip.mp4`,
  `${downloaderPathspec}/logs/downloader.log`,
  `${downloaderPathspec}/dy_downloader.db`
]) {
  const ignored = spawnSync("git", ["check-ignore", "-q", "--no-index", "--", runtimeSample], {
    cwd: projectRoot,
    encoding: "utf8"
  });
  assert.equal(ignored.status, 0, `runtime path is not ignored: ${runtimeSample}`);
}

const runtimeVerifier = path.join(projectRoot, "tests", "verify_douyin_download_manager_runtime.ps1");
const runtimeResult = spawnSync(
  process.platform === "win32" ? "powershell.exe" : "pwsh",
  ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", runtimeVerifier],
  {
    cwd: projectRoot,
    encoding: "utf8",
    timeout: 240_000,
    env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1" }
  }
);
assert.equal(
  runtimeResult.status,
  0,
  `isolated download-manager runtime verification failed\n${runtimeResult.stdout || ""}\n${runtimeResult.stderr || ""}`
);
if (runtimeResult.stdout) process.stdout.write(runtimeResult.stdout);
if (runtimeResult.stderr) process.stderr.write(runtimeResult.stderr);

console.log(`douyin-download-manager: ok (${path.relative(projectRoot, moduleDir)})`);
