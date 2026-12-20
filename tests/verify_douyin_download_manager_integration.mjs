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

function assertStaticStyleGraph(htmlFiles, styleFiles, staticRoot) {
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

  assert.ok(visited.size > 0, "download-manager HTML does not reference any local stylesheet");
  for (const stylePath of styleFiles) {
    assert.equal(
      visited.has(stylePath),
      true,
      `orphan download-manager stylesheet: ${path.relative(moduleDir, stylePath)}`
    );
  }
}

for (const relativePath of [
  "app.py",
  "extract-links.mjs",
  "extract-following.mjs",
  "like-extraction.mjs",
  "cookie-login.mjs",
  "fetch-comments.py",
  "downloader/__init__.py",
  "downloader/pyproject.toml",
  "downloader/requirements.txt",
  "downloader/LICENSE",
  "downloader/LICENSES/Apache-2.0.txt",
  "downloader/THIRD_PARTY_NOTICES.md",
  "downloader/run.py",
  "downloader/auth/cookie_manager.py",
  "downloader/cli/main.py",
  "downloader/config/config_loader.py",
  "downloader/control/queue_manager.py",
  "downloader/core/api_client.py",
  "downloader/core/downloader_factory.py",
  "downloader/core/user_downloader.py",
  "downloader/core/video_downloader.py",
  "downloader/server/app.py",
  "downloader/server/jobs.py",
  "downloader/storage/database.py",
  "downloader/storage/file_manager.py",
  "downloader/storage/metadata_handler.py",
  "downloader/tools/cookie_fetcher.py",
  "downloader/utils/logger.py",
  "packaging/downloader_entry.py",
  "packaging/DouyinDownloadManager.iss",
  "packaging/README.md",
  "packaging/requirements-build.txt",
  "package.json",
  "package-lock.json",
  "run.cmd",
  "run.ps1",
  "setup-downloader.ps1",
  "manager_core/profile_refresh_policy.py",
  "manager_core/profile_collection_history.py",
  "tests/test_download_cycle_policy.py",
  "tests/test_download_queue_idle.py",
  "tests/test_profile_refresh_policy.py",
  "tests/test_runtime_characterization.py",
  "tests/test_work_stats_refresh.py",
  "static/index.html",
  "static/app.js",
  "static/shared-player.html",
  "static/shared-player.css",
  "tools/auto_watchdog.py",
  "tools/audit_video_quality.py",
  "tools/backfill_covers.py",
  "tools/batch_profile_download.py"
]) {
  assert.equal(fs.existsSync(path.join(moduleDir, relativePath)), true, `missing download-manager file: ${relativePath}`);
}

const downloaderPackageRoots = ["auth", "cli", "config", "control", "core", "server", "storage", "tools", "utils"];
const downloaderPythonFiles = downloaderPackageRoots.flatMap((packageName) =>
  listFilesRecursive(path.join(downloaderDir, packageName), (filePath) => filePath.endsWith(".py"))
);
assert.ok(
  downloaderPythonFiles.length >= 50,
  `embedded downloader source is incomplete: found only ${downloaderPythonFiles.length} package files`
);
const downloaderPyproject = fs.readFileSync(path.join(downloaderDir, "pyproject.toml"), "utf8");
assert.match(downloaderPyproject, /name\s*=\s*["']douyin-downloader["']/);
assert.match(downloaderPyproject, /include\s*=\s*\[[^\]]*cli\*/s);
assert.match(downloaderPyproject, /imageio-ffmpeg/);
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
const managerConfigSource = fs.readFileSync(path.join(managerCoreDir, "config.py"), "utf8");
assert.match(
  managerConfigSource,
  /DEFAULT_DOWNLOADER_ROOT\s*=\s*\(INSTALL_DIR\s*\/\s*["']downloader["']\)\.resolve\(\)/,
  "source-mode downloader root must resolve inside the download-manager module"
);
assert.match(
  managerConfigSource,
  /DOWNLOADER_ROOT\s*=\s*Path\([\s\S]{0,200}downloader_root_env_value\(\)\s+or\s+str\(DEFAULT_DOWNLOADER_ROOT\)/,
  "the optional environment override must fall back to the embedded downloader"
);
assert.doesNotMatch(managerConfigSource, /Desktop[\\/]+Tool/i);
assert.match(appSource, /FANHAO_PROJECT_ROOT/);
assert.match(appSource, /DOUYIN_MANAGER_PORT/);
assert.match(appSource, /\/api\/auth\/cookie\/import/);
assert.match(appSource, /\/api\/auth\/login\/start/);
assert.match(appSource, /\/api\/library\/media/);
assert.match(appSource, /\/api\/short-videos\/summary/);
assert.match(appSource, /shared_player_detail/);
assert.match(appSource, /FANHAO_PUBLIC_DIR/);
assert.match(appSource, /\/api\/app\/quit/);
assert.doesNotMatch(appSource, /webview\.create_window|import webview|DESKTOP_MODE/);
assert.match(appSource, /acquire_single_instance/);
assert.match(appSource, /DOUYIN_MANAGER_SINGLE_INSTANCE/);
assert.match(appSource, /webbrowser\.open/);
assert.match(appSource, /SO_EXCLUSIVEADDRUSE/);
assert.doesNotMatch(appSource, /Desktop\\FanHao\\data\\short-videos\.sqlite/);
assert.match(appSource, /FANHAO_SHORT_VIDEO_STORAGE_ROOT/);
assert.match(appSource, /DEFAULT_LIBRARY_OUTPUT_DIR/);
assert.doesNotMatch(appSource, /FANHAO_DIRECT_IMPORT|FANHAO_SHORT_VIDEO_DB/);
assert.doesNotMatch(
  appSource,
  /(?:INSERT\s+INTO|UPDATE|DELETE\s+FROM)\s+short_video_(?:users|videos|assets|follows|source_memberships)/i,
  "the download manager must not write the FanHao catalog schema"
);
for (const removedWriter of ["fanhao_downloads.py", "fanhao_identity.py", "fanhao_merge.py", "fanhao_placeholders.py"]) {
  assert.equal(
    fs.existsSync(path.join(managerCoreDir, removedWriter)),
    false,
    `legacy FanHao direct writer must stay removed: ${removedWriter}`
  );
}
const batchProfileSource = fs.readFileSync(path.join(moduleDir, "tools", "batch_profile_download.py"), "utf8");
assert.doesNotMatch(
  batchProfileSource,
  /FANHAO_SHORT_VIDEO_DB|sqlite3|short_video_(?:users|videos|assets)/,
  "batch download automation must use manager APIs instead of writing the FanHao catalog"
);
assert.match(appSource, /following_discovered_at/);
assert.match(appSource, /nickname_history_json/);
assert.match(appSource, /total_favorited_history_json/);
assert.match(appSource, /def merge_profile_history_value\(/);
assert.match(appSource, /has_deleted_works/);
assert.match(appSource, /def profile_refresh_decision\(/);
assert.match(appSource, /previous_work_create_time/);
assert.match(appSource, /def update_profile_deleted_works_flag\(/);
assert.match(appSource, /account_status/);
assert.match(appSource, /def mark_profile_account_banned\(/);
assert.match(appSource, /def restore_profile_account_if_active\(/);
assert.match(appSource, /full_scan/);
assert.match(appSource, /\/api\/links\/delete/);
assert.match(appSource, /def delete_link\(/);
assert.match(appSource, /\/api\/comments\/fetch/);
assert.match(appSource, /def fetch_aweme_comments\(/);
assert.match(appSource, /def migrate_self_profile_aliases\(/);
assert.match(appSource, /if sec_uid\.lower\(\) == "self"/);
assert.match(appSource, /QUALITY_UPGRADE_INTENT = "quality_upgrade"/);
assert.match(appSource, /video_quality: highest_resolution/);
assert.match(appSource, /def _claim_quality_queue_batch\(self, limit: int\)/);
assert.match(appSource, /COALESCE\(links\.digg_count, 0\) DESC/);
assert.match(appSource, /CREATE TABLE IF NOT EXISTS video_quality_audit_runs/);
assert.match(appSource, /CREATE TABLE IF NOT EXISTS video_quality_audit_items/);
assert.match(appSource, /CREATE TABLE IF NOT EXISTS download_records/);
assert.match(appSource, /CREATE TABLE IF NOT EXISTS download_files/);
assert.match(appSource, /CREATE TABLE IF NOT EXISTS manifest_import_state/);
assert.match(appSource, /CREATE TABLE IF NOT EXISTS download_attempts/);
assert.match(appSource, /def sync_manifest_to_db\(/);
assert.match(appSource, /def download_record_from_db\(/);
assert.match(appSource, /completed_record_from_state/);
assert.match(appSource, /redownload_status='completed'/);
assert.match(appSource, /verification_status TEXT NOT NULL DEFAULT 'not_checked'/);
assert.match(appSource, /def probe_actual_video_file\(/);
assert.match(appSource, /\.fanhao-ffprobe/);
assert.match(appSource, /os\.link\(source_path, probe_path\)/);
assert.match(appSource, /def expected_highest_video_dimensions\(/);
assert.match(appSource, /def validate_downloaded_video_quality\(/);
assert.match(appSource, /最高画质校验未通过/);
assert.match(appSource, /require_source_dimensions=verify_reused/);
assert.match(appSource, /旧文件无法确认源最高分辨率，已改为最高画质重下/);
assert.match(appSource, /最高画质已确认/);
assert.match(appSource, /verify_reused=True/);
assert.match(appSource, /continue_download=True/);
assert.match(appSource, /marked_downloaded=marked_downloaded/);
assert.match(appSource, /actual_probed_at/);
assert.match(appSource, /actual_codec/);
assert.match(appSource, /actual_frame_rate/);

const extractLinksSource = fs.readFileSync(path.join(moduleDir, "extract-links.mjs"), "utf8");
assert.match(extractLinksSource, /rawTargetSecUid\.toLowerCase\(\) === "self"/);
assert.match(extractLinksSource, /collectConfirmedLikeItems\(data, targetSecUid\)/);
assert.match(extractLinksSource, /hasUsableWorkMetadata\(work\)/);
assert.match(extractLinksSource, /REFRESHED_WORK_FIELDS/);
assert.match(extractLinksSource, /Object\.is\(existing\[key\], incoming\)/);
assert.match(extractLinksSource, /该用户\\s\*\(\?:已\\s\*\)\?被\\s\*禁言/);
assert.match(extractLinksSource, /profile\.account_status === "banned"/);

const managerIndexSource = fs.readFileSync(path.join(moduleDir, "static", "index.html"), "utf8");
assert.match(managerIndexSource, /全库数据库链接/);
assert.match(managerIndexSource, /主页 \/ 作者/);
assert.match(managerIndexSource, /id="profileUrl"/);
assert.match(managerIndexSource, /id="extractStart"/);
assert.match(managerIndexSource, /id="librarySearch"[^>]*aria-label="搜索已下载作品"/);
assert.match(managerIndexSource, /<option value="banned">已封禁主页<\/option>/);
assert.match(managerIndexSource, /class="panel download-execution-panel"/);
assert.doesNotMatch(
  managerIndexSource,
  /id="(?:profileSelect|maxItems|manualLinks|importLinks|watchQueue|backfillGalleryMusic|downloadStart|downloadStop)"/
);
assert.match(managerIndexSource, /styles\/links\.css\?v=20261217-links-01/);
assert.match(managerIndexSource, /app\.js\?v=20261217-pacing-01/);
assert.match(managerIndexSource, /data-filter="unavailable"/);
assert.match(managerIndexSource, /data-remove-unavailable="maintenance"/);
assert.match(managerIndexSource, /采集到新作品就直接下载，无需手动开关/);
assert.match(managerIndexSource, /id="testDownloadApi"[^>]*hidden>测试作品接口/);
assert.match(managerIndexSource, /id="resumeDownloads"[^>]*class="primary"[^>]*hidden>恢复自动下载/);
assert.match(managerIndexSource, /id="activityResetExtract"[^>]*hidden>重置当前采集/);

const linksFeatureSource = fs.readFileSync(
  path.join(moduleDir, "static", "features", "links.js"),
  "utf8"
);
assert.match(linksFeatureSource, /profile_nickname/);
assert.match(linksFeatureSource, /profile_tab === "like"/);

const managerAppSource = fs.readFileSync(path.join(moduleDir, "static", "app.js"), "utf8");
assert.match(managerAppSource, /features\/downloads\.js\?v=20261217-pacing-01/);
assert.match(managerAppSource, /features\/activity\.js\?v=20260902-extract-reset-01/);
assert.match(managerAppSource, /features\/library\.js\?v=20261020-articles-01/);
assert.match(managerAppSource, /features\/links\.js\?v=20261217-links-01/);
assert.match(managerAppSource, /features\/profiles\.js\?v=20261002-workspace-01/);
assert.match(managerAppSource, /features\/settings\.js\?v=20260823-auto-collection-01/);

const downloadsFeatureSource = fs.readFileSync(
  path.join(moduleDir, "static", "features", "downloads.js"),
  "utf8"
);
assert.match(downloadsFeatureSource, /resumeButton\.hidden = active \|\| plannedPause/);
assert.match(downloadsFeatureSource, /guard\.active \? "立即继续下载" : "恢复自动下载"/);
assert.match(downloadsFeatureSource, /已跳过保护冷却，自动下载已恢复/);
assert.match(downloadsFeatureSource, /api\("\/api\/download\/probe"\)/);
assert.match(downloadsFeatureSource, /\/aweme\/v1\/web\/aweme\/detail\//);

const downloadStateSource = fs.readFileSync(
  path.join(moduleDir, "manager_core", "download_state.py"),
  "utf8"
);
const downloadSupervisorSource = fs.readFileSync(
  path.join(moduleDir, "manager_core", "download_supervisor.py"),
  "utf8"
);
assert.match(downloadStateSource, /cycle_idle_since/);
assert.match(downloadStateSource, /idle_remaining_seconds/);
assert.match(downloadStateSource, /def _reset_cycle_after_idle\(/);
assert.match(downloadSupervisorSource, /cycle_idle_reset/);
assert.match(downloadSupervisorSource, /self\._begin_cycle_idle\(\)/);

const qualityAuditSource = fs.readFileSync(path.join(moduleDir, "tools", "audit_video_quality.py"), "utf8");
assert.match(qualityAuditSource, /MAX\(COALESCE\(l\.digg_count, 0\), COALESCE\(sv\.digg_count, 0\)\)>=\?/);
assert.match(qualityAuditSource, /at or above this like count/);
assert.match(qualityAuditSource, /--all-downloaded/);
assert.match(qualityAuditSource, /already_queued/);
assert.match(qualityAuditSource, /--retry-existing-report/);
assert.match(qualityAuditSource, /--retry-probe-errors-existing-report/);
assert.match(qualityAuditSource, /os\.link\(source_path, probe_path\)/);
assert.match(qualityAuditSource, /--queue-failures-existing-report/);
assert.match(qualityAuditSource, /include_failures=True/);
assert.match(qualityAuditSource, /digg_count=MAX\(COALESCE\(digg_count, 0\), \?\)/);
assert.match(qualityAuditSource, /--request-delay/);
assert.match(qualityAuditSource, /--local-detail-only/);
assert.match(qualityAuditSource, /local_download_detail/);
assert.match(qualityAuditSource, /write_actual_video_metadata/);
assert.match(qualityAuditSource, /--backfill-playback-metadata/);

assert.equal(fs.existsSync(path.join(projectRoot, "tools", "migrate_short_video_storage.ps1")), true);
assert.equal(fs.existsSync(path.join(projectRoot, "tools", "rebase_short_video_storage.mjs")), true);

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

const managerHtml = fs.readFileSync(path.join(moduleDir, "static", "index.html"), "utf8");
const staticRoot = path.join(moduleDir, "static");
const staticHtmlFiles = listFilesRecursive(staticRoot, (filePath) => filePath.endsWith(".html"));
const staticStyleFiles = listFilesRecursive(staticRoot, (filePath) => filePath.endsWith(".css"));
const staticScriptFiles = listFilesRecursive(
  staticRoot,
  (filePath) => filePath.endsWith(".js") || filePath.endsWith(".mjs")
);
assert.ok(staticScriptFiles.length > 0, "download-manager static scripts are missing");
assertStaticModuleGraph(staticScriptFiles, staticRoot);
assertStaticStyleGraph(staticHtmlFiles, staticStyleFiles, staticRoot);
for (const staticScript of staticScriptFiles) {
  const syntax = spawnSync(process.execPath, ["--check", staticScript], { encoding: "utf8" });
  assert.equal(
    syntax.status,
    0,
    `invalid static script ${path.relative(moduleDir, staticScript)}\n${syntax.stderr || syntax.stdout}`
  );
}
const managerClient = combinedSource(staticScriptFiles);
const sharedPlayerHtml = fs.readFileSync(path.join(moduleDir, "static", "shared-player.html"), "utf8");
assert.match(managerHtml, /打开 Edge 登录/);
assert.match(managerHtml, /导入 Cookie/);
assert.match(managerClient, /export function createAuthFeature/);
assert.match(managerClient, /\/api\/auth\/status/);
assert.match(managerHtml, /提取我的关注/);
assert.match(managerHtml, /待全量确认/);
assert.match(managerHtml, /已确认主页少作品/);
assert.match(managerHtml, /一键智能采集/);
assert.match(managerHtml, /定时执行一键智能采集/);
assert.match(managerHtml, /id="automaticCollectionIntervalHours"/);
assert.match(managerHtml, /id="confirmPendingProfiles"/);
assert.match(managerHtml, /暂无待确认/);
assert.match(managerHtml, /每次采集都会更新本次遇到作品的点赞、评论、收藏和分享/);
assert.match(managerHtml, /快速采集刷新最近作品，全量确认刷新完整扫描范围/);
assert.match(managerHtml, /127\.0\.0\.1:29998\/short-videos/);
assert.doesNotMatch(managerHtml, /id="profileRefreshRecentDays"|id="profileRefreshSince"/);
assert.match(managerHtml, /已下载作品/);
assert.match(managerHtml, /id="quitApp"/);
assert.match(managerClient, /export function createLibraryFeature/);
assert.match(managerClient, /\/api\/library\?/);
assert.match(managerClient, /export function createDownloadsFeature/);
assert.match(managerClient, /\/api\/app\/quit/);
assert.doesNotMatch(managerClient, /\/api\/download\/(?:start|stop)/);
assert.doesNotMatch(managerClient, /开始下载|停止下载/);
assert.match(managerClient, /自动下载持续监听/);
assert.match(managerClient, /idle_remaining_seconds/);
assert.doesNotMatch(
  managerClient,
  /\$\("(?:profileSelect|maxItems|manualLinks|importLinks|watchQueue|backfillGalleryMusic|downloadStop)"\)/
);
assert.match(managerClient, /\/api\/status/);
assert.match(managerClient, /\/api\/activity/);
assert.match(managerClient, /document\.visibilityState/);
assert.match(managerClient, /syncPagePollers/);
assert.match(managerClient, /params\.set\("view", "manager"\)/);
assert.match(managerClient, /params\.set\("include_summary", "1"\)/);
assert.match(managerClient, /\/api\/links\/retry/);
assert.match(managerClient, /supportsLinkRetry/);
assert.match(managerClient, /deleted_works/);
assert.match(managerClient, /full_scan_required/);
assert.match(managerClient, /account_status/);
assert.match(managerClient, /scope === "banned"/);
assert.match(managerClient, /手动确认/);
assert.match(managerClient, /一键确认待全量/);
assert.match(managerClient, /automatic_collection_enabled/);
assert.match(managerClient, /pending\.map\(\(profile\) => Number\(profile\.id\)\)/);
assert.match(managerClient, /new URLSearchParams\(location\.search\)\.get\("profile"\)/);
assert.match(managerClient, /profileManagerSearch"\)\.value = friendlyName/);
assert.match(managerClient, /127\.0\.0\.1:29998\/short-videos\/authors\/\$\{encodeURIComponent\(secUid\)\}/);
assert.match(managerClient, /profile-manager-page-links/);
assert.match(managerClient, />本地<\/a>/);
assert.match(managerClient, />抖音<\/a>/);
assert.match(managerClient, /window\.addEventListener\("scroll", scheduleLoadMoreIfNeeded/);
assert.match(managerClient, /remainingScroll > PROFILE_AUTO_LOAD_DISTANCE/);
assert.match(managerClient, /const PROFILE_PAGE_SIZE = 500/);
assert.match(managerClient, /data-profile-avatar-src/);
assert.match(managerClient, /IntersectionObserver/);
assert.doesNotMatch(managerClient, /rows = profiles;\s*total = profiles\.length;/);
assert.match(managerClient, /下载管理器已退出/);
assert.match(managerHtml, /id="linksBody"/);
assert.match(managerHtml, /id="linksSearch"/);
assert.match(managerHtml, /data-link-count="failed"/);
assert.match(managerHtml, /维护操作/);
assert.match(managerClient, /data-link-delete/);
assert.match(managerClient, /\/api\/links\/delete/);
assert.match(managerClient, /只会删除数据库记录，不会删除已经下载到本地的文件/);
assert.match(managerClient, /\/short-videos\//);
assert.match(sharedPlayerHtml, /\/fanhao\/short-video-app\.js/);
assert.match(sharedPlayerHtml, /返回下载管理/);

const sharedWebPlayer = fs.readFileSync(path.join(projectRoot, "public", "modules", "short-videos", "short-video-page.js"), "utf8");
const sharedAuthorPages = fs.readFileSync(path.join(projectRoot, "public", "modules", "short-videos", "author-pages.js"), "utf8");
const sharedCommentsView = fs.readFileSync(path.join(projectRoot, "public", "modules", "short-videos", "comments-view.js"), "utf8");
const sharedLikeDistributionLoader = fs.readFileSync(path.join(projectRoot, "public", "modules", "short-videos", "like-distribution-loader.js"), "utf8");
const sharedLikeDistributionView = fs.readFileSync(path.join(projectRoot, "public", "modules", "short-videos", "like-distribution-view.js"), "utf8");
assert.match(sharedWebPlayer, /export function createShortVideoPage/);
assert.match(sharedLikeDistributionView, /点赞分布/);
assert.match(sharedLikeDistributionLoader, /\/api\/short-videos\/like-distribution/);
assert.match(sharedAuthorPages, /快速刷新/);
assert.match(sharedAuthorPages, /确认数量/);
assert.match(sharedAuthorPages, /待确认差/);
assert.match(sharedAuthorPages, /renderShortVideoAuthorProfileHistory/);
assert.match(sharedWebPlayer, /profile=\$\{encodeURIComponent\(secUid\)\}#profiles/);
assert.match(sharedWebPlayer, /comments-view\.js\?v=/);
assert.match(sharedCommentsView, /commentsEndpoint}\/sync/);

const installerBuilder = fs.readFileSync(path.join(projectRoot, "tools", "build_douyin_manager_installer.ps1"), "utf8");
assert.match(installerBuilder, /public'\);fanhao-public/);
assert.match(installerBuilder, /shared short-video player assets are missing/);
assert.match(installerBuilder, /fetch-comments\.py/);
assert.match(installerBuilder, /PackagedCommentHelper/);
assert.match(installerBuilder, /\[string\]\$DownloaderRoot\s*=\s*["']["']/);
assert.match(installerBuilder, /\$DownloaderRoot\s*=\s*Join-Path\s+\$ModuleDir\s+["']downloader["']/);
assert.match(installerBuilder, /setup-downloader\.ps1/);
assert.match(installerBuilder, /-DownloaderRoot\s+\$DownloaderRoot\s+-PythonExecutable\s+\$Python/);
assert.match(installerBuilder, /douyin-downloader-LICENSE\.txt/);
assert.match(installerBuilder, /douyin-downloader-THIRD_PARTY_NOTICES\.md/);
assert.match(installerBuilder, /licenses\\Apache-2\.0\.txt/);
assert.doesNotMatch(installerBuilder, /Desktop[\\/]+Tool|Tool\\douyin-downloader/i);
assert.doesNotMatch(installerBuilder, /FANHAO_DIRECT_IMPORT|FANHAO_SHORT_VIDEO_DB/);

const moduleReadme = fs.readFileSync(path.join(moduleDir, "README.md"), "utf8");
const packagingReadme = fs.readFileSync(path.join(moduleDir, "packaging", "README.md"), "utf8");
assert.match(moduleReadme, /downloader\//);
assert.match(packagingReadme, /-DownloaderRoot/);
assert.doesNotMatch(`${moduleReadme}\n${packagingReadme}`, /Desktop[\\/]+Tool/i);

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

const launcherSource = fs.readFileSync(path.join(projectRoot, "start-fanhao.ps1"), "utf8");
assert.match(launcherSource, /short-videos\\download-manager\\run\.ps1/);
assert.equal(fs.existsSync(path.join(projectRoot, "tools", "build_douyin_manager_installer.ps1")), true);

const runtimeVerifier = path.join(projectRoot, "tests", "verify_douyin_download_manager_runtime.ps1");
assert.equal(fs.existsSync(runtimeVerifier), true, "missing isolated download-manager runtime verifier");
const runtimeVerifierSource = fs.readFileSync(runtimeVerifier, "utf8");
assert.match(runtimeVerifierSource, /Import-Module\s+Microsoft\.PowerShell\.Utility/);
assert.match(runtimeVerifierSource, /setup-downloader\.ps1/);
assert.match(runtimeVerifierSource, /-DownloaderRoot\s+\$DownloaderDir\s+-PythonExecutable\s+\$Python/);
assert.match(runtimeVerifierSource, /DownloaderPython\s*=\s*Join-Path\s+\$DownloaderDir\s+["']\.venv\\Scripts\\python\.exe["']/);
assert.match(runtimeVerifierSource, /DownloaderRun\s*=\s*Join-Path\s+\$DownloaderDir\s+["']run\.py["']/);
assert.match(runtimeVerifierSource, /test_download_resume_contract\.py/);
assert.match(runtimeVerifierSource, /test_http_range_contract\.py/);
assert.match(runtimeVerifierSource, /&\s+\$DownloaderPython\s+-m\s+unittest\s+discover/);
assert.match(runtimeVerifierSource, /\/api\/v1\/health/);
assert.match(runtimeVerifierSource, /\/api\/v1\/jobs/);
assert.match(runtimeVerifierSource, /PYTHONUTF8/);
assert.match(runtimeVerifierSource, /PYTHONIOENCODING/);
assert.match(runtimeVerifierSource, /PYTHONLEGACYWINDOWSSTDIO/);
assert.match(runtimeVerifierSource, /Stop-Process\s+-Id\s+\$sidecarProcess\.Id/);
assert.match(runtimeVerifierSource, /Remove-Item\s+-LiteralPath\s+\$tempRoot\s+-Recurse\s+-Force/);
assert.doesNotMatch(runtimeVerifierSource, /Desktop[\\/]+Tool|Tool\\douyin-downloader/i);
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
