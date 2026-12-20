import fs from "node:fs";
import path from "node:path";
import { extractWorkCodes, workCodeKey } from "../../../../../lib/code-parser.js";
import { assertUnindexed, intakeNameCode } from "./intake-catalog.js";
import {
  PARTIAL, SUBTITLE, VIDEO, assertFinished, checkedPath, exactIntakeIdentity, identity, intakeError, lstat,
  pathKey, regular, same, signature, subtitleSuffix
} from "./intake-files.js";

const isVideo = (name) => VIDEO.test(name) || /\.(iso|vob)$/i.test(name);
const image = /\.(?:jpe?g|png|webp|bmp|gif)$/i;
const metadata = /\.(?:nfo|json|xml|txt)$/i;
const assetSuffix = /^[._ -](?:poster|fanart|cover|thumb|banner|backdrop|landscape|info|metadata)$/i;
const changed = () => intakeError("共用目录里的文件或索引已改变，请重新核对删除清单");

function matchesCompanion(name, video) {
  if (SUBTITLE.test(name)) return Boolean(subtitleSuffix(name, video, true));
  if (!image.test(name) && !metadata.test(name)) return false;
  const stem = path.parse(video).name.toLowerCase();
  const base = path.parse(name).name.toLowerCase();
  return base === stem || (base.startsWith(stem) && assetSuffix.test(base.slice(stem.length)));
}

// Only inspect direct children. An index entry alone cannot prove that a generic
// cover.jpg or info.txt belongs to one particular video in a shared directory.
function companions(folder, videos, code) {
  const entries = fs.readdirSync(folder, { withFileTypes: true });
  const selected = new Set(videos.map(pathKey));
  const other = entries.filter(({ name }) => isVideo(name) && !selected.has(pathKey(path.join(folder, name))));
  const owners = videos.map(file => path.basename(file));
  const key = workCodeKey(code);
  if (key && !other.some(({ name }) => workCodeKey(intakeNameCode(name)) === key)) {
    // A long-titled video or several indexed parts can share a code-only sidecar.
    owners.push(code + ".mp4");
  }
  return entries.filter(entry => {
    const { name } = entry;
    if (!entry.isFile() || PARTIAL.test(name) || !owners.some(video => matchesCompanion(name, video))) return false;
    if (other.some(video => matchesCompanion(name, video.name))) return false;
    return !extractWorkCodes(path.parse(name).name).some(found => workCodeKey(found) !== key);
  }).map(({ name }) => path.join(folder, name)).sort();
}

function fileSnapshot(file, roots, quarantine, video) {
  const original = checkedPath(file, roots);
  const stat = regular(original);
  const exact = exactIntakeIdentity(fs.lstatSync(original, { bigint: true }));
  if (!exact || stat.nlink !== 1) throw intakeError("文件身份不明确或有多个硬链接，已保留文件");
  if (video) assertFinished(original);
  if (lstat(checkedPath(quarantine, roots))) throw intakeError("删除隔离路径已被占用，请核对后重试");
  return { original, quarantine, video, signature: signature(stat), exact };
}

export function verifyDiscardFile(file, item) {
  const stat = regular(file);
  if (stat.nlink !== 1 || !same(signature(stat), item.signature)
    || !same(exactIntakeIdentity(fs.lstatSync(file, { bigint: true })), item.exact)) throw changed();
}

export function sharedRemovalSnapshot(db, plan, id, libraryRoots, sourceRoots) {
  const { folder, localId, workId, code, old } = plan;
  const dir = fs.lstatSync(checkedPath(folder, libraryRoots), { bigint: true });
  if (!dir.isDirectory() || !dir.ino) throw changed();
  const bindings = db.prepare("SELECT id,file_id,file_path,file_type,size,work_id FROM local_files WHERE local_work_id=? ORDER BY id")
    .all(localId).map(row => ({ ...row }));
  const videos = bindings.filter(row => row.file_type === "video");
  if (!videos.some(row => row.id === old.id && row.file_id === old.fileId && pathKey(row.file_path) === pathKey(old.path))
    || bindings.some(row => row.work_id !== workId) || !workCodeKey(code)
    || workCodeKey(db.prepare("SELECT code FROM works WHERE id=?").get(workId)?.code) !== workCodeKey(code)) throw changed();

  // Include legacy flat-file registrations and info pointers, even when there
  // is no corresponding local_files row. A second owner vetoes removal.
  const otherRefs = new Set();
  for (const row of db.prepare("SELECT local_path,source_info_path FROM local_works WHERE id<>?").iterate(localId)) {
    if (row.local_path) otherRefs.add(pathKey(row.local_path));
    if (row.source_info_path) otherRefs.add(pathKey(row.source_info_path));
  }
  const lookup = db.prepare("SELECT id,local_work_id,work_id FROM local_files WHERE lower(replace(file_path,char(92),'/'))=lower(?)");
  function exclusive(file, owner, fileId) {
    if (otherRefs.has(pathKey(file))) return false;
    const rows = lookup.all(file.replaceAll("\\", "/"));
    return !rows.length ? fileId == null : owner != null && rows.length === 1 && rows[0].local_work_id === owner
      && rows[0].work_id === workId && (fileId == null || rows[0].id === fileId);
  }

  const targets = [], incoming = [];
  function add(list, file, roots, video) {
    const quarantine = path.join(path.dirname(file), ".fh-" + id + "-" + (targets.length + incoming.length) + ".discard");
    assertUnindexed(db, quarantine);
    list.push(fileSnapshot(file, roots, quarantine, video));
  }
  for (const row of videos) {
    const file = row.file_path;
    const parsed = intakeNameCode(path.basename(file));
    if (pathKey(path.dirname(file)) !== pathKey(folder) || !isVideo(file)
      || (parsed && workCodeKey(parsed) !== workCodeKey(code)) || !exclusive(file, localId, row.id)) throw changed();
    add(targets, file, libraryRoots, true);
    const item = targets.at(-1);
    if (item.signature[2] !== row.size || (row.id === old.id && !same(item.signature, old.signature))) throw changed();
  }
  for (const file of companions(folder, videos.map(row => row.file_path), code)) {
    if (exclusive(file, localId)) add(targets, file, libraryRoots, false);
  }
  if (!plan.bundle) {
    if (!exclusive(plan.source, null)) throw changed();
    add(incoming, plan.source, sourceRoots, true);
    if (!same(incoming[0].signature, plan.sourceSignature)) throw changed();
    for (const file of companions(path.dirname(plan.source), [plan.source], code)) {
      if (exclusive(file, null)) add(incoming, file, sourceRoots, false);
    }
  }
  return { mode: "files", folder, folderId: identity(dir).map(String), bindings, targets, incoming,
    videos: videos.length, files: targets.length };
}
