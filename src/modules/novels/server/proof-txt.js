import fs from "node:fs/promises";
import { constants } from "node:fs";
import { randomUUID, createHash } from "node:crypto";
import path from "node:path";
import { resolveLocalSource } from "./reimport-service.js";
import { assertSourceSnapshot, samePath, sourceIdentity } from "./local-reimport-artifact.js";
import { novelGuideKey, readProof } from "./proof-store.js";
import { catalogRows, readEditionChapter } from "../../../../public/modules/novels/catalog-layout.js";
import { applyProofs } from "../../../../public/modules/novels/proof-layout.js";

const conflict = message => Object.assign(new Error(message), { statusCode: 409, display: true });

export function originalTxtPath(dbPath, book) {
  const name = path.parse(book.sourcePath).name;
  return path.join(path.dirname(dbPath), "novel-originals", novelGuideKey(book), name + "-原文.txt");
}

// No client-supplied filenames. Pin the imported file before any inference.
export function proofSource(book) {
  const local = resolveLocalSource(book);
  const identity = sourceIdentity(local.sourcePath);
  if (!samePath(local.sourcePath, book.sourcePath) || !samePath(local.sourceRoot, book.sourceRoot)
      || Number(identity.size) !== book.sizeBytes || Math.abs(Number(identity.mtimeNs) / 1e6 - book.mtimeMs) >= 1) {
    throw conflict("登记后原 TXT 已变化，未替换文件。请先核对原稿。");
  }
  return { ...local, sourceIdentity: identity };
}

// Render the same ranges as the reader, including front matter and chapters
// spanning two storage blocks. Never export an unproofed fallback paragraph.
export async function writeProofTxt(file, { chapters, edition, proofDir, read }) {
  let last, volume;
  async function* chunks() {
    yield "\uFEFF";
    for (const row of edition ? catalogRows([], edition) : chapters) {
      const proofs = [];
      const load = async block => {
        if (last?.chapter.id !== block.id) {
          const chapter = read(block);
          if (!chapter || chapter.id !== block.id) throw conflict("原文章节已变化，未替换 TXT。");
          last = { chapter, proof: await readProof(proofDir, block.id) };
        }
        proofs.push(last.proof);
        return last.chapter;
      };
      const current = edition ? await readEditionChapter(edition, row, load) : await load(row);
      const text = applyProofs(current, proofs);
      if (!text) throw conflict("精校稿与章节不一致，未替换 TXT。");
      if (row.volume && volume !== row.volume) {
        volume = row.volume;
        yield [volume.label, volume.title].filter(Boolean).join(" ") + "\r\n\r\n";
      }
      const heading = current.title.trim();
      if (heading && heading !== text[0] && !/^正文(?:\s*\d+)?$/u.test(heading)) yield heading + "\r\n\r\n";
      yield text.join("\r\n\r\n") + "\r\n\r\n";
    }
  }
  await fs.writeFile(file, chunks(), { flag: "wx", flush: true });
}

async function digest(file) {
  const hash = createHash("sha256");
  const handle = await fs.open(file, "r");
  try {
    for await (const chunk of handle.createReadStream({ autoClose: false })) hash.update(chunk);
    return hash.digest("hex");
  } finally { await handle.close(); }
}

// The worker cannot publish a file. Only the parent, after a successful exit
// and one last snapshot/cancellation check, may commit the same-volume rename.
export async function publishProofTxt(dbPath, book, source, draft, beginCommit) {
  const backup = originalTxtPath(dbPath, book);
  const folder = path.dirname(backup);
  const { sourcePath } = source;
  if (!samePath(sourcePath, book.sourcePath) || !samePath(source.sourceRoot, book.sourceRoot)) {
    throw conflict("本书来源路径已变化，未替换 TXT。");
  }
  assertSourceSnapshot(source);
  await fs.mkdir(folder, { recursive: true });
  if (!samePath(await fs.realpath(folder), folder)) throw conflict("原稿保存目录已变化，未替换 TXT。");
  const tmp = path.join(folder, randomUUID() + ".tmp");
  const staged = path.join(path.dirname(sourcePath), ".fanhao-" + randomUUID() + ".tmp");
  let copied = false;
  try {
    await fs.copyFile(sourcePath, tmp, constants.COPYFILE_EXCL);
    try { await fs.link(tmp, backup); }
    catch (cause) { if (cause.code !== "EEXIST") throw cause; }
    if (!(await fs.lstat(backup)).isFile() || await digest(backup) !== await digest(sourcePath)) {
      throw conflict("留存原稿与当前 TXT 不一致，已保留两个文件。");
    }
    await fs.copyFile(draft, staged, constants.COPYFILE_EXCL);
    copied = true;
    if ((await fs.stat(staged)).size <= 3 || await digest(draft) !== await digest(staged)) {
      throw conflict("精校 TXT 校验失败，已保留原稿。");
    }
    assertSourceSnapshot(source);
    beginCommit();
    await fs.rename(staged, sourcePath);
    copied = false;
  } finally {
    await fs.unlink(tmp).catch(() => {});
    if (copied) await fs.unlink(staged).catch(() => {});
  }
}
