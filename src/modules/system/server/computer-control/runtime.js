import { routeComputerControlApi } from "./routes.js";
import { createComputerControlService } from "./service.js";
import { createComputerControlSettings } from "./settings.js";
import { createRemoteSleepService } from "./remote-sleep.js";

export function createComputerControlRuntime({
  readJsonBody,
  requireLocalAdmin,
  sendJson,
  targetsPath,
  isDirectHostRequest = () => false,
  remoteSleep = createRemoteSleepService({ targetsPath }),
  service = createComputerControlService()
}) {
  const deps = {
    computerControlService: service,
    isDirectHostRequest,
    remoteSleep,
    readJsonBody,
    requireLocalAdmin,
    sendJson
  };

  async function routeApi(req, res, url) {
    return routeComputerControlApi(req, res, url, deps);
  }

  return {
    routeApi,
    settings: createComputerControlSettings(service)
  };
}
