import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import { isIPv4 } from "node:net";
import { hostname } from "node:os";
import { promisify } from "node:util";

const runSsh = promisify(execFile);

function privateAddress(address) {
  return isIPv4(address) && /^(?:10\.|172\.(?:1[6-9]|2\d|3[01])\.|192\.168\.)/.test(address);
}

function readTargets(targetsPath, warn) {
  if (!targetsPath) return [];
  try {
    const { remoteSleepTargets } = JSON.parse(readFileSync(targetsPath, "utf8").replace(/^\uFEFF/, ""));
    if (!Array.isArray(remoteSleepTargets)) throw new Error("invalid list");
    const names = new Set([hostname().toUpperCase(), "LOCAL"]);
    const addresses = new Set();
    return remoteSleepTargets.map(({ computerName, label, address, sshHost }) => {
      if (typeof computerName !== "string" || !/^[a-z0-9][a-z0-9-]{0,62}$/i.test(computerName)
        || typeof sshHost !== "string" || !/^[a-z0-9][a-z0-9._-]{0,127}$/i.test(sshHost)
        || typeof label !== "string" || !label.trim() || label.length > 32 || /[\x00-\x1f\x7f]/.test(label)
        || !privateAddress(address) || names.has(computerName.toUpperCase()) || addresses.has(address)) {
        throw new Error("invalid target");
      }
      names.add(computerName.toUpperCase());
      addresses.add(address);
      return { id: computerName.toUpperCase(), label: label.trim(), address, sshHost };
    });
  } catch (error) {
    if (error.code !== "ENOENT") warn("[computer-control] 电脑列表读取失败，已禁用远程休眠，请检查 computer-control.json");
    return [];
  }
}

export function createRemoteSleepService({ targetsPath, run = runSsh, warn = console.warn } = {}) {
  const targets = readTargets(targetsPath, warn);
  const pending = new Set();

  function list() {
    return targets.map(({ id, label, address }) => ({ id, label, address }));
  }

  async function sleep(targetId) {
    const target = targets.find(({ id }) => id === targetId);
    if (!target) throw Object.assign(new Error("电脑列表已变化，请重新打开“我的”"), { statusCode: 404 });
    if (pending.has(targetId)) throw Object.assign(new Error("这台电脑正在处理休眠请求"), { statusCode: 409 });
    pending.add(targetId);
    try {
      // Only server configuration supplies arguments. Pin the LAN address even if
      // the SSH alias changes, and check Windows identity in the same session.
      await run("ssh", [
        "-T", "-o", "BatchMode=yes", "-o", "StrictHostKeyChecking=yes",
        "-o", "ConnectTimeout=5", "-o", "ConnectionAttempts=1",
        "-o", "ClearAllForwardings=yes", "-o", "ForwardAgent=no",
        "-o", `HostName=${target.address}`, target.sshHost,
        `powershell.exe -NoProfile -NonInteractive -Command "if ([Environment]::MachineName -ne '${target.id}') { exit 42 }; & ([Environment]::SystemDirectory + '\\shutdown.exe') /h"`
      ], { timeout: 12000, maxBuffer: 16384, windowsHide: true });
      return { ok: true, action: "sleep", targetId, sentAt: new Date().toISOString() };
    } catch (error) {
      if (error.code === 42) throw Object.assign(new Error("电脑名称不匹配，已中止休眠"), { statusCode: 409 });
      // Do not expose SSH diagnostics or replay a command after a lost reply.
      warn(`[computer-control] 远程休眠未确认 (${target.id}, ${error.code ?? "timeout"})`);
      throw Object.assign(new Error("远程休眠未确认"), { statusCode: 502 });
    } finally {
      pending.delete(targetId);
    }
  }

  return { list, sleep };
}
