import { DatabaseSync } from "node:sqlite";
import { parentPort, workerData } from "node:worker_threads";
import { createPhotoCatalogService } from "./photo-catalog-service.js";

const { path, filters, includeFacets } = workerData;
const db = new DatabaseSync(path, { readOnly: true, timeout: 3000 });
try {
  const catalog = createPhotoCatalogService({ getImageGalleryDb: () => db });
  db.exec("BEGIN");
  const value = filters ? catalog.list(filters, { includeFacets }) : catalog.stats();
  db.exec("COMMIT");
  parentPort.postMessage({ value });
} catch (error) {
  if (error.statusCode !== 400) throw error;
  parentPort.postMessage({ error: error.message, code: error.code });
} finally {
  db.close();
}
