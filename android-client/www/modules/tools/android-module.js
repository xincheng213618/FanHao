import { fetchJson } from "../../js/api.js?v=assets-4cda53b42cbe";
import { captureAccountOwner, isAccountOwnerCurrent } from "../../js/account-owner.js";
import { createToolViews } from "./tool-views.js?v=assets-4cda53b42cbe";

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
    sendComputerAction(sourceUrl, action, accountScope) {
      if (!["sleep", "shutdown", "cancel"].includes(action)) throw new Error("不支持此操作");
      return fetchJson(sourceUrl, "/api/system/control", {
        method: "POST",
        redirect: "error",
        accountScope,
        body: { action },
        timeoutMs: 12000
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
