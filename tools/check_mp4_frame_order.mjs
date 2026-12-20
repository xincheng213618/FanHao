import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { inspect } from "../src/modules/fanhao/server/frame-order/probe.js";
import { parseArgs } from "node:util";

const help = `用法：node tools/check_mp4_frame_order.mjs [--full] [--csv 新文件.csv] 文件或目录 ...
递归只读检查 MP4/M4V 的首条非封面视频轨，不跟随符号链接或目录联接。
默认在开头、50%、90% 附近各读 120 个视频包，片头无可见帧时扩大到 720 包。短片可能重叠。
--full 逐帧检查全片，较慢。--ffprobe 指定程序路径，默认取 FFPROBE_PATH 或 PATH。
统计显示顺序中的原始 PTS 回退，次数不等于浏览器丢帧数。抽样可能漏掉局部异常。
退出码 0 表示检查完成（结果见报告），1 表示有读取或解码问题。`;

function* walk(target) {
  try {
    const stat = fs.lstatSync(target);
    if (stat.isSymbolicLink()) return;
    if (stat.isDirectory()) {
      for (const entry of fs.readdirSync(target, { withFileTypes: true })) {
        if (entry.isSymbolicLink() || /^(\$recycle\.bin|system volume information)$/i.test(entry.name)) continue;
        if (entry.isDirectory() || /\.(mp4|m4v)$/i.test(entry.name)) yield* walk(path.join(target, entry.name));
      }
    } else if (stat.isFile() && /\.(mp4|m4v)$/i.test(target)) yield { file: target };
  } catch (error) { yield { file: target, warning: error.message }; }
}

const columns = {
  status: "结果", file: "路径", mode: "范围", codec: "编码", starts: "各段首帧秒数", frames: "检查帧数",
  bFrames: "B帧数", backwards: "PTS回退次数", afterB: "其中紧接B帧回退", maxMs: "最大回退毫秒",
  first: "首次回退", equal: "相邻PTS相同", missing: "缺少PTS", warning: "读取或解码问题"
};

function csvRow(values) {
  return values.map(value => `"${String(value ?? "").replaceAll('"', '""')}"`).join(",") + "\r\n";
}

async function main() {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: {
    full: { type: "boolean" }, csv: { type: "string" }, ffprobe: { type: "string" },
    help: { type: "boolean", short: "h" }
  } });
  if (values.help) return console.log(help);
  if (!positionals.length) throw new Error(help);
  const executable = values.ffprobe || process.env.FFPROBE_PATH || "ffprobe";
  const check = spawnSync(executable, ["-version"], { windowsHide: true, timeout: 10000 });
  if (check.status !== 0) throw new Error(`无法运行 ffprobe：${check.error?.message ?? executable}`);
  const seen = new Set(), totals = { "PTS回退": 0, "需复核": 0, "未见异常": 0, "失败": 0 };
  const mode = values.full ? "全片" : "抽样";
  let csv;
  try {
    if (values.csv) {
      if (!/\.csv$/i.test(values.csv)) throw new Error("--csv 需要指定新的 .csv 文件");
      csv = fs.openSync(values.csv, "wx");
      fs.writeSync(csv, "\uFEFF" + csvRow(Object.values(columns)));
    }
    for (const root of positionals) {
      for (const { file, warning } of walk(path.resolve(root))) {
        const key = process.platform === "win32" ? file.toLowerCase() : file;
        if (seen.has(key)) continue;
        seen.add(key);
        let row = { file, warning, status: "失败" };
        if (!warning) {
          if (values.full) console.error(`[${seen.size} 正在全片检查] ${file}`);
          try { row = await inspect(file, executable, values.full); }
          catch (error) { row.warning = error.message; }
        }
        if (row.warning || row.missing) process.exitCode = 1;
        totals[row.status]++;
        row.mode = mode;
        if (csv !== undefined) fs.writeSync(csv, csvRow(Object.keys(columns).map(k => row[k])));
        const detail = row.frames ? `${row.frames} 帧，回退 ${row.backwards} 次，最大 ${row.maxMs} ms，相同 ${row.equal}，缺失 ${row.missing}` : "";
        console.log([`[${seen.size} ${mode} ${row.status}]`, file, detail, row.first, row.warning].filter(Boolean).join("  "));
      }
    }
    if (!seen.size) throw new Error("没有找到 MP4/M4V 文件");
    console.log(`${mode} ${seen.size} 项`, totals);
  } finally {
    if (csv !== undefined) fs.closeSync(csv);
  }
}

main().catch(error => { console.error(error.message); process.exitCode = 1; });
