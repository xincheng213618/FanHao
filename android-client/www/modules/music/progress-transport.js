import { fetchJson } from "../../js/api.js?v=assets-df10f9332e82";
import { captureAccountOwner } from "../../js/account-owner.js?v=assets-df10f9332e82";
import { createMusicResumePositions as createPositions, musicProgressBody } from "./progress-session.js?v=assets-df10f9332e82";

export function captureMusicProgressOwner(activeUrl) {
  const scope = captureAccountOwner(activeUrl);
  return { activeUrl, accountOrigin: scope.origin, accountOwner: scope.owner,
    accountRevision: scope.revision, accountTokenKnown: scope.tokenKnown };
}

export function createMusicResumePositions() {
  const keyFor = (activeUrl, trackId, origin, owner, revision) => JSON.stringify([activeUrl, trackId, origin, owner, revision]);
  return createPositions({
    readKey: (activeUrl, trackId, scope) => keyFor(activeUrl, trackId, scope.origin, scope.owner, scope.revision),
    recordKey: record => keyFor(record.activeUrl, record.trackId, record.accountOrigin, record.accountOwner, record.accountRevision)
  });
}
export function sendMusicProgress(record, played, keepalive = false) {
  // A captured scope skips asynchronous account discovery during pagehide and
  // prevents a queued write from inheriting a later account on the same server.
  const accountScope = record.accountOwner ? { origin: record.accountOrigin,
    owner: record.accountOwner, revision: record.accountRevision, tokenKnown: record.accountTokenKnown } : null;
  return fetchJson(record.activeUrl, `/api/music/tracks/${encodeURIComponent(record.trackId)}/progress`, {
    method: "POST", body: musicProgressBody(record, played), keepalive, timeoutMs: 0, accountScope
  });
}
