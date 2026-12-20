import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { verificationJavaEnvironment } from "../android-client/scripts/verification-java.mjs";

// Complete production reader/decoder/claim queue; extracted real plugin read,
// picker, metadata, Intent and reply methods. Explicit Android/provider/Capacitor
// doubles, scaled 64-byte plugin limit. No external URI, device or APK build.
const root = path.resolve(import.meta.dirname, "..");
const nativeRoot = path.join(root, "android-client/android/app/src/main/java/local/fanhao/library");
const readNative = (name) => fs.readFileSync(path.join(nativeRoot, name), "utf8").replace(/\r\n/g, "\n");
const source = readNative("FanHaoNovelPlugin.java");
const names = ["capturePendingTextIntent", "consumePendingTextFile", "readPendingTextResult", "readIntentText", "readScannedTextFile", "readPickedTextFile",
  "textDocumentPickerResult", "readAllBytes", "decodeText", "textResult", "unavailableResult", "clearPendingIntent", "sanitizeFileName",
  "resolvePluginCall", "rejectPluginCall", "isContentUri", "isContentUriString", "isTextFileName", "isTextUri",
  "queryDocumentMetadata", "queryOptionalDocumentMetadata", "cursorLong", "cursorNull", "displayName", "queryDisplayName",
  "looksLikeTextIntent", "shouldHandleTextIntent", "unsupportedTextIntentMessage", "isTextDisplayName", "textIntentUri"];
const methods = names.flatMap((name) => {
  const matches = [...source.matchAll(new RegExp("^  (?:private |public |protected )?(?:static )?[\\w.<>\\[\\]]+ " + name + "\\([^]*?\\n  \\}", "gm"))];
  assert.ok(matches.length, "missing production text method: " + name);
  return matches.map((match) => match[0].replace(/^  private /, "  "));
}).join("\n");
const template = fs.readFileSync(path.join(root, "tests/fixtures/NativeTextReadVerifier.java"), "utf8").replace(/\r\n/g, "\n");
assert.equal(template.split("  /* PRODUCTION_METHODS */").length, 2);
const actual = {
  harness: template.replace("  /* PRODUCTION_METHODS */", methods),
  reader: readNative("BoundedTextReader.java"),
  decoder: readNative("NativeTextDecoder.java"),
  queue: readNative("PendingTextImportQueue.java"),
};
const javaHome = verificationJavaEnvironment().JAVA_HOME?.trim();
assert.ok(javaHome, "Set JAVA_HOME to JDK 21 to run the native text reader checks");
const temporary = fs.mkdtempSync(path.join(os.tmpdir(), "fanhao-native-text-reads-"));
const java = (name) => path.join(javaHome, "bin", name + (process.platform === "win32" ? ".exe" : ""));
function compile(bundle) {
  const directory = temporary;
  const files = [["NativeTextReadVerifier.java", bundle.harness], ["BoundedTextReader.java", bundle.reader],
    ["PendingTextImportQueue.java", bundle.queue]];
  if (bundle.decoder) files.push(["NativeTextDecoder.java", bundle.decoder]);
  for (const [name, contents] of files) fs.writeFileSync(path.join(directory, name), contents);
  const compiled = spawnSync(java("javac"), ["-encoding", "UTF-8", "-d", directory, ...files.map(([name]) => path.join(directory, name))],
    { encoding: "utf8", timeout: 30000 });
  assert.equal(compiled.status, 0, compiled.error?.message || compiled.stderr);
  return directory;
}
function run(directory, ...args) {
  return spawnSync(java("java"), ["-Dstdout.encoding=UTF-8", "-Dstderr.encoding=UTF-8", "-cp", directory, "local.fanhao.library.NativeTextReadVerifier", ...args],
    { encoding: "utf8", timeout: 15000 });
}
function green(result, label) { assert.equal(result.status, 0, label + "\n" + (result.error?.message || result.stderr)); }
try {
  const directory = compile(actual);
  const result = run(directory); green(result, "production"); process.stdout.write(result.stdout);
} finally {
  const exact = fs.realpathSync(temporary), parent = fs.realpathSync(os.tmpdir());
  assert.equal(path.dirname(exact).toLowerCase(), parent.toLowerCase());
  assert.ok(path.basename(exact).startsWith("fanhao-native-text-reads-"));
  if (process.platform === "win32") {
    const clean = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command",
      "Remove-Item -LiteralPath '" + exact.replaceAll("'", "''") + "' -Recurse -Force"], { encoding: "utf8", timeout: 10000 });
    assert.equal(clean.status, 0, clean.stderr);
  } else fs.rmSync(exact, { recursive: true, force: true });
}
