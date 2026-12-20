import assert from 'node:assert/strict';
import { FULL_SCRIPTS, ANDROID_SCRIPTS, WEB_SCRIPTS, expandCommands, isGeneratedCacheOnlyChange, parseNullTerminatedPaths, selectScripts } from './run_verification.mjs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { mkdirSync, mkdtempDisposableSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { verificationJavaEnvironment } from '../android-client/scripts/verification-java.mjs';

const javaFixture = mkdtempDisposableSync(path.join(tmpdir(), 'fanhao-verification-jdk-'));
try {
  const env = Object.freeze({ ProgramFiles: javaFixture.path, EXTRA: 'kept' });
  assert.equal(verificationJavaEnvironment(env, 'win32'), env, 'missing installation is optional for non-Java checks');
  function install(name, version, compiler = true) {
    const home = path.join(javaFixture.path, 'Android', 'openjdk', name);
    mkdirSync(path.join(home, 'bin'), { recursive: true });
    writeFileSync(path.join(home, 'bin', 'java.exe'), '');
    if (compiler) writeFileSync(path.join(home, 'bin', 'javac.exe'), '');
    writeFileSync(path.join(home, 'release'), 'IMPLEMENTOR="test"\r\nJAVA_VERSION="' + version + '"\r\n');
    return home;
  }
  install('jdk-21.0.8', '21.0.8');
  const latest = install('jdk-21.0.13.1', '21.0.13.1');
  install('jdk-21.0.14', '21.0.14', false);
  install('jdk-21.0.15', '22.0.1');
  install('jdk-21.0.20-backup', '21.0.20');
  install('jdk-22', '22');
  assert.deepEqual(verificationJavaEnvironment(env, 'win32'), { ...env, JAVA_HOME: latest });
  assert.equal(verificationJavaEnvironment(env, 'linux'), env);
  const configured = { ...env, JAVA_HOME: 'custom-jdk' };
  assert.equal(verificationJavaEnvironment(configured, 'win32'), configured, 'an explicit JDK always wins');
} finally {
  javaFixture.remove();
}

const runnerPath = fileURLToPath(new URL('./run_verification.mjs', import.meta.url));
const explicitPlayerPath = fileURLToPath(new URL('./verify_web_player_lifecycle.mjs', import.meta.url));
const scopedPlan = spawnSync(process.execPath, [runnerPath, 'changed', '--plan', '--files', explicitPlayerPath,
  '--files', './tests/verify_web_settings_drafts.mjs', 'tests/verify_web_settings_drafts.mjs'], { encoding: 'utf8' });
assert.equal(scopedPlan.status, 0, scopedPlan.stderr);
assert.match(scopedPlan.stdout, /Changed files \(2\)/);
assert.match(scopedPlan.stdout, /^  - tests\/verify_web_player_lifecycle\.mjs$/m);
assert.match(scopedPlan.stdout, /^  - tests\/verify_web_settings_drafts\.mjs$/m);
assert(!scopedPlan.stdout.includes('Planned generated-file write'));
assert.equal(scopedPlan.stderr, '');

for (const outsidePath of ['../unrelated.mjs', fileURLToPath(new URL('../../unrelated.mjs', import.meta.url))]) {
  const outsidePlan = spawnSync(process.execPath, [runnerPath, 'changed', '--plan', '--files', outsidePath], { encoding: 'utf8' });
  assert.notEqual(outsidePlan.status, 0, 'explicit paths must belong to the project');
  assert.match(outsidePlan.stderr, /--files expects a path inside the repository/);
  assert(!outsidePlan.stdout.includes('Checks ('));
}

const commands = expandCommands(
  ['verify:first', 'verify:second'],
  {
    'verify:first': 'node one.mjs && npm run verify:shared',
    'verify:second': 'npm run verify:shared && node two.mjs',
    'verify:shared': 'node shared.mjs',
  },
);
assert.deepEqual(commands, ['node one.mjs', 'node shared.mjs', 'node two.mjs']);

const webPackageScripts = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).scripts;
const webCommands = expandCommands(WEB_SCRIPTS, webPackageScripts);
assert.equal(webCommands.length, new Set(webCommands).size, 'Web verification must execute shared commands once');
assert(!webCommands.some(command => /android-client|verify_fanhao_structure|sync:cache|server\.js/.test(command)), 'Web verification must use Web fixtures without Android UI gates, cache writes or a real server');
const webPlan = spawnSync(process.execPath, [fileURLToPath(new URL('./run_verification.mjs', import.meta.url)), 'web', '--plan'], { encoding: 'utf8' });
assert.equal(webPlan.status, 0, webPlan.stderr);
assert.match(webPlan.stdout, /Verification mode: web/);
assert(!/^> /m.test(webPlan.stdout), '--plan must not execute its selected commands');
assert(!webPlan.stdout.includes('Verification passed:'), '--plan must not claim execution succeeded');

const lifecycleCommands = expandCommands(
  ['verify:android-one', 'verify:android-two'],
  {
    'preverify:android-one': 'npm --prefix android-client run sync:cache',
    'verify:android-one': 'node android-one.mjs',
    'preverify:android-two': 'npm --prefix android-client run sync:cache',
    'verify:android-two': 'node android-two.mjs',
  },
);
assert.deepEqual(lifecycleCommands, [
  'npm --prefix android-client run sync:cache',
  'node android-one.mjs',
  'node android-two.mjs',
]);

assert.deepEqual(
  parseNullTerminatedPaths(Buffer.from('public/空 格.js\0android-client/www/modules/novels/小说.css\0')),
  ['public/空 格.js', 'android-client/www/modules/novels/小说.css'],
);

const cacheAppBefore = 'import "./cache.js?v=assets-111111111111";\nconst ready = true;\n';
const cacheAppAfter = 'import "./cache.js?v=assets-222222222222";\nconst ready = true;\n';
assert(isGeneratedCacheOnlyChange('android-client/www/app.js', cacheAppBefore, cacheAppAfter));
assert(!isGeneratedCacheOnlyChange(
  'android-client/www/app.js',
  cacheAppBefore,
  'import "./cache.js?v=assets-222222222222";\nconst ready = false;\n',
));
const cacheConfigBefore = 'export const CLIENT_VERSION = "assets-111111111111";\n';
const cacheConfigAfter = 'export const CLIENT_VERSION = "assets-222222222222";\n';
assert(isGeneratedCacheOnlyChange('android-client/www/js/config.js', cacheConfigBefore, cacheConfigAfter));
assert(!isGeneratedCacheOnlyChange(
  'android-client/www/images/icon.png',
  Buffer.from([0x00, 0x11]).toString('latin1'),
  Buffer.from([0x00, 0x22]).toString('latin1'),
));
assert(!isGeneratedCacheOnlyChange(
  'android-client/www/app.js',
  'const unchanged = true;\r\n',
  'const unchanged = true;\n',
));

const discoveredChanges = [
  { file: 'android-client/www/modules/novels/styles.css', before: '.reader { color: red; }', after: '.reader { color: blue; }' },
  { file: 'android-client/www/app.js', before: cacheAppBefore, after: cacheAppAfter },
  { file: 'android-client/www/js/cache.js', before: 'import "../app.js?v=assets-111111111111";\n', after: 'import "../app.js?v=assets-222222222222";\n' },
];
const meaningfulFiles = discoveredChanges
  .filter(({ file, before, after }) => !isGeneratedCacheOnlyChange(file, before, after))
  .map(({ file }) => file);
assert.deepEqual(meaningfulFiles, ['android-client/www/modules/novels/styles.css']);
const novelWithFilteredCacheNoise = selectScripts(meaningfulFiles);
assert(novelWithFilteredCacheNoise.scripts.includes('verify:android-novels'));
assert(!novelWithFilteredCacheNoise.scripts.includes('verify:android-client'));

const android = selectScripts(['android-client/www/app.js']);
assert(android.scripts.includes('verify:android-client'));
assert(android.scripts.includes('verify:android-security'));
assert.equal(android.unknownSourceFiles.length, 0);

const androidUpdate = selectScripts(['src/modules/system/server/android-update/service.js']);
assert(androidUpdate.scripts.includes('verify:android-release-workflow'));
assert(androidUpdate.scripts.includes('verify:android-update-streams'));
assert(androidUpdate.scripts.includes('verify:android-security'));
const androidSecurityCommand = 'npm --prefix android-client run verify:security';
const androidCacheSync = 'npm --prefix android-client run sync:cache';
assert.deepEqual(expandCommands(['verify:android-security'], webPackageScripts), [androidSecurityCommand],
  'Android security validation must run without rewriting the Android WebView sources');
for (const entries of [androidUpdate.scripts, ['verify:android-release']]) {
  const checks = expandCommands(entries, webPackageScripts);
  assert(checks.includes(androidSecurityCommand));
  assert(!checks.includes(androidCacheSync), 'update verification must not regenerate Android cache references');
}
for (const entries of [ANDROID_SCRIPTS, FULL_SCRIPTS]) {
  const checks = expandCommands(entries, webPackageScripts);
  assert(checks.includes(androidSecurityCommand));
  assert.equal(checks.filter(command => command === androidCacheSync).length, 1,
    'Android client groups must still prepare the generated references once');
}

const managementCommand = 'node tests/verify_short_video_management.mjs --with-playback';
assert(!webCommands.includes(managementCommand), 'the browser-only workspace must not require the Python manager');

const responsePlan = selectScripts(['src/platform/server/responses.js']);
for (const script of ['verify:auth', 'verify:mutation-auth', 'verify:startup', 'verify:imports']) assert(responsePlan.scripts.includes(script), 'response changes must retain existing verification');

const unknown = selectScripts(['tools/new_unclassified_source.mjs']);
assert(unknown.scripts.includes('verify:startup'));
assert.deepEqual(unknown.unknownSourceFiles, ['tools/new_unclassified_source.mjs']);

console.log('Verification runner fixtures passed.');
