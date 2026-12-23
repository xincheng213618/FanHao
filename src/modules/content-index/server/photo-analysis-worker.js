import { DatabaseSync } from "node:sqlite";
import { parentPort, workerData } from "node:worker_threads";
import { createPhotoLibraryStore } from "./photo-library-store.js";
import { createImageLibraryService } from "./image-library-service.js";

const { path, revision, archiveExts, photoSetRoots, photoCollectionRootValue } = workerData;
const db = new DatabaseSync(path, { readOnly: true, timeout: 3000 });
try {
  const store = createPhotoLibraryStore({ getDb: () => db, archiveExts, photoSetRoots });
  const index = store.index();
  if (index?.revision !== revision) throw new Error("Photo snapshot changed");
  const service = createImageLibraryService({
    getImageLibraryIndex: () => index, photoCollectionRootValue,
    photoSetService: { coverUrl: () => "" }
  });
  parentPort.postMessage({ value: service.photoLibraryAnalysisPayload() });
} finally {
  db.close();
}
