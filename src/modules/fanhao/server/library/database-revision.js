import { stat } from "node:fs/promises";

export async function databaseFileRevision(file, optional = false) {
  try {
    const s = await stat(file, { bigint: true });
    return [s.dev, s.ino, s.size, s.mtimeNs, s.ctimeNs].join(":");
  } catch (error) {
    if (optional && error.code === "ENOENT") return "";
    throw error;
  }
}

// A WAL can be overwritten without growing. SQLite exposes writes by other
// connections through data_version and writes by this one through total_changes.
export function connectionRevision(db) {
  return db?.prepare("SELECT data_version, total_changes() AS own FROM pragma_data_version").get();
}
