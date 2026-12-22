import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { applyProofs } from "../../../../public/modules/novels/proof-layout.js";

export function novelGuideKey({ sourceRealm, id, catalogRevision }) {
  return createHash("sha256").update(JSON.stringify([sourceRealm, id, catalogRevision])).digest("hex");
}

// Search and TXT export iterate a pinned SQLite snapshot. Avoid a file lookup
// per chapter on unedited books, and ignore drafts from other revisions.
export function proofTextReader(dbPath, book) {
  if (!book?.sourceRealm || !book.catalogRevision) return null;
  const folder = path.join(path.dirname(dbPath), "novel-guides", "proofs", novelGuideKey(book));
  let names;
  try { names = new Set(readdirSync(folder).filter(name => /^[a-f0-9]{64}\.json$/.test(name))); }
  catch { return null; }
  if (!names.size) return null;
  return (id, content) => {
    const file = proofPath(folder, id);
    if (!names.has(path.basename(file))) return content;
    try {
      const proof = JSON.parse(readFileSync(file, "utf8"));
      return applyProofs({ id, content }, [proof])?.join("\n\n") ?? content;
    } catch { return content; }
  };
}

function proofPath(dir, chapterId) {
  return path.join(dir, createHash("sha256").update(chapterId).digest("hex") + ".json");
}

// The parent directory already identifies the library, book and catalogue revision.
// Publish an immutable copy before inference, including when adopting an older proof.
export async function backupOriginal(dir, book, chapter) {
  const folder = path.join(dir, "originals");
  const file = proofPath(folder, chapter.id);
  const { sourceRealm, id, catalogRevision, title, author } = book;
  const snapshot = { sourceRealm, id, catalogRevision, title, author, chapter, savedAt: new Date().toISOString() };
  await fs.mkdir(folder, { recursive: true });
  try {
    await fs.access(file);
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    const temp = path.join(folder, randomUUID() + ".tmp");
    try {
      await fs.writeFile(temp, JSON.stringify(snapshot), { flag: "wx", flush: true });
      await fs.link(temp, file);
    } catch (cause) {
      if (cause.code !== "EEXIST") throw cause;
    } finally {
      await fs.unlink(temp).catch(() => {});
    }
  }
  const saved = JSON.parse(await fs.readFile(file, "utf8"));
  if (saved.sourceRealm !== sourceRealm || saved.id !== id || saved.catalogRevision !== catalogRevision
      || saved.chapter?.id !== chapter.id || saved.chapter.title !== chapter.title || saved.chapter.content !== chapter.content) {
    throw new Error("原文与备份不一致");
  }
}

export async function readProof(dir, chapterId) {
  try {
    const raw = await fs.readFile(proofPath(dir, chapterId), "utf8");
    // A system interruption can leave a zero-filled file. Let a retry regenerate it.
    if (!raw || /^\x00+$/.test(raw)) return null;
    const proof = JSON.parse(raw);
    return proof.chapterId === chapterId ? proof : null;
  } catch (cause) {
    if (cause.code === "ENOENT") return null;
    throw Object.assign(new Error("无法读取本章精校稿。"), { statusCode: 500 });
  }
}

// Commit a complete chapter at a time. Stopping a long book keeps earlier chapters readable.
export async function saveProof(dir, proof, checkSnapshot) {
  await fs.mkdir(dir, { recursive: true });
  const temp = path.join(dir, randomUUID() + ".tmp");
  try {
    await fs.writeFile(temp, JSON.stringify(proof), { flag: "wx", flush: true });
    checkSnapshot();
    await fs.rename(temp, proofPath(dir, proof.chapterId));
  } finally {
    await fs.unlink(temp).catch(() => {});
  }
}
