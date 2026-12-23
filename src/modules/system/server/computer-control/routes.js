export async function routeComputerControlApi(req, res, url, deps) {
  // A separate POST cannot be mistaken for local sleep by an older server.
  const remote = url.pathname === "/api/system/control/remote-sleep";
  if (!remote && url.pathname !== "/api/system/control") return false;
  if (req.method !== "POST" && (remote || req.method !== "GET")) return false;

  const {
    computerControlService,
    isDirectHostRequest,
    remoteSleep,
    readJsonBody,
    requireLocalAdmin,
    sendJson
  } = deps;
  if (!requireLocalAdmin(req, res)) return true;

  if (req.method === "GET") {
    const status = computerControlService.status();
    if (isDirectHostRequest(req)) status.remoteSleepTargets = remoteSleep.list();
    res.setHeader?.("Cache-Control", "no-store");
    sendJson(res, 200, status);
    return true;
  }

  if (remote && !isDirectHostRequest(req)) {
    sendJson(res, 403, { ok: false, error: "请通过局域网直连主机后再操作其他电脑" });
    return true;
  }
  try {
    const body = await readJsonBody(req);
    const field = remote ? "targetId" : "action";
    if (typeof body?.[field] !== "string" || Object.keys(body).length !== 1) {
      sendJson(res, 400, { ok: false, error: "请指定正确的电脑和操作" });
      return true;
    }
    if (remote) sendJson(res, 200, await remoteSleep.sleep(body.targetId));
    else sendJson(res, 202, computerControlService.dispatch(body.action));
  } catch (error) {
    sendJson(res, error.statusCode || 500, {
      ok: false,
      error: error.statusCode && error.statusCode < 500
        ? error.message
        : remote ? "未收到目标电脑回执，请检查其电源和网络状态" : "系统控制指令发送失败"
    });
  }
  return true;
}
