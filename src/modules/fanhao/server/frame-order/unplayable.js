import fs from "node:fs";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execute = promisify(execFile);
const options = { windowsHide:true, timeout:20000, maxBuffer:65536 };

// Only accept a demuxer's explicit missing-index diagnostic. A timeout,
// missing decoder, read error or bad packet is never evidence for deletion.
export function missingIndex(error) {
  const text = String(error?.stderr || "");
  return (error?.code === 1 || error?.status === 1) && !error.killed && !error.signal &&
    /^\[(?:mov,mp4,m4a,3gp,3g2,mj2|mov|mp4) @ [^\]]+\]\s*moov atom not found\s*$/im.test(text) &&
    !/input\/output error|I\/O error|permission denied|timed out|network error|error reading|access denied/i.test(text);
}

async function rejectsInput(executable, args) {
  try { await execute(executable,["-v","error","-protocol_whitelist","file",...args],options); }
  catch (error) { return missingIndex(error); }
  return false;
}

// Use a local File in a disposable, offline browser. No playback or upload.
async function browserRejects(file, bytes) {
  const executablePath = [
    process.env.FANHAO_CHROME_PATH, process.env.CHROME_PATH,
    "C:/Program Files/Google/Chrome/Application/chrome.exe",
    "C:/Program Files (x86)/Google/Chrome/Application/chrome.exe",
    "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
    "/usr/bin/chromium", "/usr/bin/google-chrome"
  ].find(candidate => candidate && fs.existsSync(candidate));
  if (!executablePath) return false;
  const { chromium } = await import("playwright-core");
  const browser = await chromium.launch({executablePath,headless:true,chromiumSandbox:true,timeout:15000});
  try {
    const page = await browser.newPage({offline:true});
    page.setDefaultTimeout(15000);
    await page.setContent('<input type="file">');
    await page.locator("input").setInputFiles(file);
    return await page.evaluate(async expected => {
      const selected = document.querySelector("input").files[0];
      if (selected?.size !== expected) return false;
      const video = document.createElement("video");
      const url = URL.createObjectURL(selected);
      try {
        return await new Promise(resolve => {
          const timer = setTimeout(() => resolve(false), 15000);
          video.preload = "metadata";
          video.onloadedmetadata = () => { clearTimeout(timer); resolve(false); };
          video.onerror = () => {
            clearTimeout(timer);
            resolve(video.error?.code === 4 && (expected === 0 ||
              /DEMUXER_ERROR_COULD_NOT_OPEN/.test(video.error.message)));
          };
          video.src = url;
        });
      } finally { URL.revokeObjectURL(url); }
    },bytes);
  } finally { await browser.close(); }
}

export async function confirmUnplayable(row, ffprobePath, ffmpegPath, checkpoint) {
  const {file,bytes} = row;
  if (!await rejectsInput(ffprobePath,["-show_entries","format=format_name","-of","json",file])) {
    throw new Error("未再次确认缺少 MP4 索引");
  }
  if (!checkpoint) return; // Explicit manual deletion already has a user confirmation.
  checkpoint();
  if (!await rejectsInput(ffmpegPath,["-nostdin","-threads","2","-i",file,"-map","0:V:0","-frames:v","1","-f","null","-"])) {
    throw new Error("解码复核未确认文件损坏");
  }
  checkpoint();
  if (!await browserRejects(file,bytes).catch(() => false)) {
    throw new Error("浏览器可读取或未能完成播放复核");
  }
  checkpoint();
}
