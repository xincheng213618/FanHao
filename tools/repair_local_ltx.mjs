import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { isDeepStrictEqual, parseArgs, promisify } from "node:util";
import { LOCAL_LTX_MARKER, localLtxSourceStem } from "../lib/local-ltx.js";
import { parseLibraryRoots, parseRootList } from "../src/platform/server/root-config.js";
import { ensureRealPathWithinRoots } from "../src/platform/server/library-path-safety.js";

const exec = promisify(execFile);
const settleMs = 60_000;
const mib = 1024 * 1024;
const excluded = new Set(["$recycle.bin", "system volume information", "recovery"]);
const key = (file) => process.platform === "win32" ? file.toLowerCase() : file;
const ffOptions = { windowsHide: true, maxBuffer: 1024 * 1024 };

function ltxName(file) {
  const name = path.basename(file);
  if (path.extname(name).toLowerCase() !== ".mp4") return false;
  return LOCAL_LTX_MARKER.test(name.slice(0, -4)) || Boolean(localLtxSourceStem(name));
}

function sameFile(a, b) {
  return b.isFile() && a.dev === b.dev && a.ino === b.ino && a.size === b.size && a.mtimeNs === b.mtimeNs;
}

async function readBox(file, buffer, start, end) {
  if (end - start < 8) throw new Error(`MP4 box header is incomplete at ${start}`);
  const { bytesRead } = await file.read(buffer, 0, Math.min(16, end - start), start);
  if (bytesRead < 8) throw new Error(`MP4 box header is incomplete at ${start}`);
  const type = buffer.toString("latin1", 4, 8);
  let size = buffer.readUInt32BE(0);
  let headerSize = 8;
  if (size === 1) {
    if (bytesRead < 16) throw new Error(`MP4 extended box header is incomplete at ${start}`);
    size = Number(buffer.readBigUInt64BE(8));
    headerSize = 16;
  } else if (!size) {
    size = end - start;
  }
  if (!Number.isSafeInteger(size) || size < headerSize || size > end - start) {
    throw new Error(`Invalid MP4 box size at ${start}`);
  }
  return { type, data: start + headerSize, end: start + size };
}

async function hasFragmentTrailer(file, buffer, length, start) {
  if (length - start < 16) return false;
  const { bytesRead } = await file.read(buffer, 0, 16, length - 16);
  if (bytesRead !== 16 || buffer.readUInt32BE(0) !== 16 || buffer.toString("latin1", 4, 8) !== "mfro") return false;
  const size = buffer.readUInt32BE(12);
  if (size < 24 || size > length - start) return false;
  const box = await readBox(file, buffer, length - size, length);
  return box.type === "mfra" && box.end === length;
}

async function inspect(filePath) {
  const file = await fs.open(filePath, "r");
  try {
    const stat = await file.stat({ bigint: true });
    const length = Number(stat.size);
    const buffer = Buffer.alloc(16);
    let moovOffset;
    let fragmented = false;
    for (let offset = 0; offset < length;) {
      const box = await readBox(file, buffer, offset, length);
      if (box.type === "moov") {
        moovOffset = offset;
        for (let child = box.data; child < box.end;) {
          const part = await readBox(file, buffer, child, box.end);
          if (part.type === "mvex") { fragmented = true; break; }
          child = part.end;
        }
        if (!fragmented) return { stat, state: "regular", moovOffset };
      } else if (box.type === "moof" && fragmented) {
        const complete = await hasFragmentTrailer(file, buffer, length, box.end);
        return { stat, state: complete ? "fragmented" : "unfinished" };
      }
      offset = box.end;
    }
    if (fragmented) return { stat, state: "unfinished" };
    throw new Error("MP4 movie header is missing");
  } finally {
    await file.close();
  }
}

async function probe(file, prefixOnly = false) {
  const { stdout } = await exec(process.env.FFPROBE_PATH || "ffprobe", [
    "-v", "error", ...(prefixOnly ? ["-seekable", "0"] : []),
    "-show_entries", "format=duration:format_tags=comment:stream=codec_type,codec_name,codec_tag_string,width,height,pix_fmt,channels,channel_layout,sample_rate:stream_tags=language:stream_disposition:chapter=id",
    "-of", "json", "-i", file
  ], ffOptions);
  return JSON.parse(stdout);
}

function isJasnaLtx(comment) {
  try {
    const info = JSON.parse(comment);
    return typeof info.jasna === "string" && Boolean(info.jasna)
      && typeof info.ltx?.weights === "string" && Boolean(info.ltx.weights);
  } catch {
    return false;
  }
}

function validateMedia(before, after) {
  const duration = Number(before.format?.duration);
  const resultDuration = Number(after.format?.duration);
  if (!before.streams?.some(({ codec_type }) => codec_type === "video")
      || !isDeepStrictEqual(before.streams, after.streams)
      || !Number.isFinite(duration) || !Number.isFinite(resultDuration) || duration <= 0
      || Math.abs(duration - resultDuration) > 0.25
      || before.format?.tags?.comment !== after.format?.tags?.comment
      || before.chapters?.length !== after.chapters?.length) {
    throw new Error("Remux verification failed (streams, duration, chapters or comment differ)");
  }
}

async function optionalStat(file) {
  try { return await fs.lstat(file, { bigint: true }); }
  catch (error) { if (error.code !== "ENOENT") throw error; }
}

async function remux(file, original, root, report, scratchRoot) {
  const dir = path.dirname(file);
  ensureRealPathWithinRoots(file, [root], "LTX 成片");
  const id = createHash("sha256").update(key(path.basename(file))).digest("hex").slice(0, 24);
  const backup = path.join(dir, `.ltx-original-${id}.bak`);
  const lockPath = path.join(dir, `.ltx-repair-${id}.lock`);
  const stage = path.join(dir, `.ltx-remux-${randomUUID()}.tmp`);
  const lock = await fs.open(lockPath, "wx");
  let scratch;
  let input = file;
  let muxOutput = stage;
  try {
    const priorBackup = await optionalStat(backup);
    if (priorBackup && !sameFile(original, priorBackup)) throw new Error("Original backup already exists");
    if (!sameFile(original, await fs.lstat(file, { bigint: true }))) throw new Error("Source changed after inspection");
    if (scratchRoot) {
      const space = await fs.statfs(scratchRoot, { bigint: true });
      if (space.bavail * space.bsize < original.size * 2n + BigInt(320 * mib)) {
        throw new Error("Insufficient free space in --scratch");
      }
      scratch = await fs.mkdtemp(path.join(scratchRoot, "fanhao-ltx-"));
      input = path.join(scratch, "source.mp4");
      muxOutput = path.join(scratch, "remux.mp4");
      await fs.copyFile(file, input, constants.COPYFILE_EXCL);
      if ((await fs.stat(input, { bigint: true })).size !== original.size
          || !sameFile(original, await fs.lstat(file, { bigint: true }))) throw new Error("Source changed during scratch copy");
    }
    const before = await probe(input);
    const duration = Number(before.format?.duration);
    if (!Number.isFinite(duration) || duration <= 0 || !before.streams?.some(({ codec_type }) => codec_type === "video")) {
      throw new Error("Source duration or video stream could not be verified");
    }
    const reserve = Math.min(256 * mib, Math.max(16 * mib, Math.ceil(duration * 4096 / mib) * mib));
    const space = await fs.statfs(dir, { bigint: true });
    if (space.bavail * space.bsize < original.size + BigInt(reserve + 64 * mib)) {
      throw new Error("Insufficient free space for a verified replacement and original backup");
    }
    const args = ["-nostdin", "-hide_banner", "-loglevel", "error", "-xerror", "-n", "-i", input,
      "-map", "0", "-map_metadata", "0", "-map_chapters", "0", "-c", "copy"];
    try {
      // Reserve the front index to avoid an extra full-file pass over network storage.
      await exec(process.env.FFMPEG_PATH || "ffmpeg", [...args, "-moov_size", String(reserve), "-f", "mp4", muxOutput], ffOptions);
    } catch (error) {
      if (!/reserved_moov_size is too small/i.test(error.stderr || "")) throw error;
      await report({ status: "retry-faststart", file });
      await fs.rm(muxOutput, { force: true });
      await exec(process.env.FFMPEG_PATH || "ffmpeg", [...args, "-movflags", "+faststart", "-f", "mp4", muxOutput], ffOptions);
    }
    if (scratch) await fs.copyFile(muxOutput, stage, constants.COPYFILE_EXCL);
    const staged = await inspect(stage);
    if (staged.state !== "regular" || staged.moovOffset > 64 * 1024) throw new Error("Output lacks a front-loaded MP4 index");
    validateMedia(before, await probe(stage));
    const output = await fs.open(stage, "r+");
    try { await output.sync(); } finally { await output.close(); }
    if (!sameFile(original, await fs.lstat(file, { bigint: true }))) throw new Error("Source changed during remux");
    ensureRealPathWithinRoots(file, [root], "LTX 成片");
    if (!priorBackup) await fs.link(file, backup);
    if (!sameFile(original, await fs.lstat(backup, { bigint: true }))) throw new Error("Original backup could not be verified");
    await report({ status: "backup", file, backup });
    if (!sameFile(original, await fs.lstat(file, { bigint: true }))) throw new Error("Source changed before replacement");
    await fs.rename(stage, file);
    if (!sameFile(staged.stat, await fs.lstat(file, { bigint: true }))) throw new Error("Published file does not match the verified replacement");
    return { backup, bytes: String(staged.stat.size) };
  } finally {
    await lock.close();
    await fs.rm(stage, { force: true });
    await fs.rm(lockPath, { force: true });
    if (scratch) {
      await fs.rm(muxOutput, { force: true });
      await fs.rm(input, { force: true });
      await fs.rmdir(scratch);
    }
  }
}

async function collect(root, candidates, report) {
  const pending = [root];
  while (pending.length) {
    const dir = pending.pop();
    let entries;
    try { entries = await fs.readdir(dir, { withFileTypes: true }); }
    catch (error) {
      await report({ status: "scan-error", file: dir, reason: error.code || error.message });
      continue;
    }
    for (const entry of entries) {
      const file = path.join(dir, entry.name);
      if (entry.isDirectory() && !excluded.has(entry.name.toLowerCase())) pending.push(file);
      else if (entry.isFile() && ltxName(file)) candidates.set(key(file), { file, root });
    }
  }
}

async function main() {
  const { values } = parseArgs({ options: {
    root: { type: "string", multiple: true }, file: { type: "string", multiple: true },
    apply: { type: "boolean" }, report: { type: "string" }, scratch: { type: "string" }, help: { type: "boolean" }
  } });
  if (values.help) {
    console.log("node tools/repair_local_ltx.mjs [--root DIR ... | --file MP4 ...] [--apply] [--report FILE.jsonl] [--scratch DIR]");
    console.log("默认只检查 FanHao 资料库与入库目录。--apply 无损重封装，并在原目录保留 .ltx-original-*.bak。");
    console.log("--scratch DIR 在指定目录重封装，适合减少共享盘上的来回跳读。");
    return;
  }
  if (values.file?.length && values.root?.length) throw new Error("Use --file or --root");
  const scratchRoot = values.scratch && await fs.realpath(values.scratch);
  if (scratchRoot && !(await fs.stat(scratchRoot)).isDirectory()) throw new Error("--scratch must be an existing directory");
  if (process.env.FANHAO_LOAD_ENV !== "0") {
    try { process.loadEnvFile(fileURLToPath(new URL("../.env", import.meta.url))); }
    catch (error) { if (error.code !== "ENOENT") throw error; }
  }
  const reportFile = values.report && await fs.open(path.resolve(values.report), "wx");
  const counts = Object.create(null);
  let affectedBytes = 0n;
  const report = async (event, quiet = false) => {
    if (event.status !== "summary") counts[event.status] = (counts[event.status] || 0) + 1;
    const line = JSON.stringify({ time: new Date().toISOString(), ...event }) + "\n";
    if (!quiet) process.stdout.write(line);
    if (reportFile) await reportFile.write(line);
  };
  try {
    const candidates = new Map();
    const roots = values.file?.length ? [] : (values.root || [
      ...parseLibraryRoots(), ...parseRootList(process.env.FANHAO_INTAKE_ROOTS, process.platform === "win32" ? "D:\\" : "")
    ]).map((root) => path.resolve(root));
    if (values.file?.length) {
      for (const name of values.file) {
        const file = path.resolve(name);
        if (!ltxName(file)) throw new Error("--file must be named as a local LTX MP4");
        candidates.set(key(file), { file, root: path.dirname(file) });
      }
    }
    await Promise.all([...new Set(roots)].map((root) => collect(root, candidates, report)));
    for (const { file, root } of [...candidates.values()].sort((a, b) => a.file.localeCompare(b.file))) {
      try {
        const stat = await fs.lstat(file, { bigint: true });
        if (!stat.isFile()) { await report({ status: "not-file", file }, true); continue; }
        if (Date.now() - Number(stat.mtimeMs) < settleMs) { await report({ status: "recent-write", file }); continue; }
        const inspected = await inspect(file);
        if (!sameFile(stat, inspected.stat) || inspected.state === "unfinished") {
          await report({ status: "unfinished", file });
          continue;
        }
        if (inspected.state === "regular") { await report({ status: "regular", file }, true); continue; }
        if (!LOCAL_LTX_MARKER.test(path.basename(file, path.extname(file)))
            && !isJasnaLtx((await probe(file, true)).format?.tags?.comment)) {
          await report({ status: "unconfirmed-ltx", file });
          continue;
        }
        affectedBytes += stat.size;
        await report({ status: "affected", file, bytes: String(stat.size) });
        if (values.apply) await report({ status: "repaired", file, ...await remux(file, stat, root, report, scratchRoot) });
      } catch (error) {
        const reason = error.stderr?.trim().split(/\r?\n/).slice(-3).join("\n") || error.code || error.message;
        await report({ status: "error", file, reason });
      }
    }
    await report({ status: "summary", mode: values.apply ? "apply" : "scan", roots, candidates: candidates.size,
      affectedBytes: String(affectedBytes), counts });
    if (counts.error || counts["scan-error"]) process.exitCode = 1;
  } finally {
    await reportFile?.close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
