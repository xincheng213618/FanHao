import path from "node:path";
import { parseArgs } from "node:util";
import { setTimeout as delay } from "node:timers/promises";
import { DatabaseSync } from "node:sqlite";
import { createFileWorkflowService } from "../src/modules/fanhao/server/workflows/file-workflow-service.js";

// The CLI uses the existing plan/journal protocol. No legacy hard-coded
// drive list, overwrite, duplicate removal or online metadata request is run.
const { values } = parseArgs({ options: {
  "data-dir": { type: "string" }, root: { type: "string", multiple: true },
  "core-db": { type: "string" },
  source: { type: "string" }, target: { type: "string" }, kind: { type: "string", default: "organize" },
  subtitle: { type: "string" }, code: { type: "string" }, port: { type: "string", default: "29998" },
  run: { type: "string" }, help: { type: "boolean" }
} });
if (!values.help && values.subtitle !== undefined) {
  try {
    const port = Number(values.port);
    if (!values.subtitle || !/^\d{1,5}$/.test(values.port) || port < 1 || port > 65535) {
      throw new Error("请提供视频路径和有效的本机 FanHao 端口");
    }
    const origin = `http://127.0.0.1:${port}`;
    const headers = { "Content-Type": "application/json", Origin: origin };
    const token = process.env.FANHAO_INTAKE_ADMIN_TOKEN?.trim();
    if (token) headers.Authorization = `Bearer ${token}`;
    const response = await fetch(`${origin}/api/fanhao/file-workflows/intake/subtitle-download-direct`, {
      method: "POST", headers, redirect: "error", signal: AbortSignal.timeout(120_000),
      body: JSON.stringify({ path: path.resolve(values.subtitle), code: values.code, automatic: true })
    });
    const result = await response.json();
    if (!response.ok) {
      throw new Error((result.error || `HTTP ${response.status}`) + (response.status === 403
        ? "。若服务要求登录，请提供有效的管理员会话（FANHAO_INTAKE_ADMIN_TOKEN）。" : ""));
    }
    console.log(JSON.stringify(result, null, 2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
} else if (values.help || !values["data-dir"] || !values["core-db"] || !values.root?.length) {
  console.log("Preview: node tools/fanhao_file_workflows.mjs --data-dir <state> --core-db <catalogue> --root <allowed> --source <source> --target <target> --kind organize|migrate\nExecute approved plan: same --data-dir, --core-db and --root options, with --run <plan-id>\nThe initialized core database is opened read-only to protect indexed files. Move indexed works through the application.\nFetch a subtitle through the running local workbench: node tools/fanhao_file_workflows.mjs --subtitle <video-path> [--code <work-code>] [--port 29998]");
  process.exitCode = values.help ? 0 : 2;
} else {
  const db = new DatabaseSync(path.resolve(values["core-db"]), { readOnly: true });
  const indexedPaths = () => db.prepare("SELECT file_path FROM local_files").all().map((row) => row.file_path);
  const revision = db.prepare("PRAGMA data_version");
  const service = createFileWorkflowService({ dataDir: path.resolve(values["data-dir"]), roots: values.root, indexedPaths,
    indexedPathRevision: () => revision.get().data_version });
  try {
    if (values.run) {
      let job = service.run(values.run);
      while (["running", "stopping"].includes(job.status)) { await delay(300); job = service.detail(job.id); }
      console.log(JSON.stringify(job, null, 2));
      if (job.status !== "completed") process.exitCode = 1;
    } else {
      console.log(JSON.stringify(await service.preview(values), null, 2));
    }
  } finally { await service.close(); db.close(); }
}
