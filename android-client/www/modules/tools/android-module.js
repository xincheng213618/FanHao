import { fetchJson } from "../../js/api.js?v=assets-bb5b49de7182";
import { captureAccountOwner, isAccountOwnerCurrent } from "../../js/account-owner.js";
import { createToolViews } from "./tool-views.js?v=assets-bb5b49de7182";

export function createAndroidModule({ host }) {
  const toolViews = createToolViews({
    els: host.els,
    setActiveBottom: host.ui.setActiveBottom,
    openSettings: host.ui.openSettings,
    confirmAction: host.ui.confirm,
    getActiveUrl: host.getActiveUrl,
    captureAccountOwner,
    isAccountOwnerCurrent,
    getTargetHost: sourceUrl => new URL(sourceUrl).host,
    getComputerControlStatus: (sourceUrl) => fetchJson(sourceUrl, "/api/system/control", { timeoutMs: 6000, cache: "no-store", redirect: "error" }),
    sendSleep(sourceUrl, targetId, accountScope) {
      if (!targetId || typeof targetId !== "string") throw new Error("请选择要休眠的电脑");
      const local = targetId === "local";
      return fetchJson(sourceUrl, local ? "/api/system/control" : "/api/system/control/remote-sleep", {
        method: "POST",
        redirect: "error",
        accountScope,
        body: local ? { action: "sleep" } : { targetId },
        timeoutMs: 15000
      });
    }
  });
  return {
    bottomKey: "tools",
    rootViews: ["tools"],
    routes: [
      { view: "tools", render: (_, guard) => toolViews.renderTools(guard) }
    ],
    deactivate: toolViews.deactivate,
    api: { toolViews }
  };
}
