import { fetchJson } from "../../js/api.js?v=assets-c54e60da5230";
import { captureAccountOwner } from "../../js/account-owner.js?v=assets-c54e60da5230";
import { musicProgressBody } from "./progress-session.js?v=assets-c54e60da5230";

export function captureMusicProgressOwner(activeUrl) {
  const scope = captureAccountOwner(activeUrl);
  return { activeUrl, accountOrigin: scope.origin, accountOwner: scope.owner,
    accountRevision: scope.revision, accountTokenKnown: scope.tokenKnown };
}

export function createMusicResumePositions() {
  const positions = new Map();
  const keyFor = (activeUrl, trackId, origin, owner, revision) => JSON.stringify([activeUrl, trackId, origin, owner, revision]);
  const recordKey = record => keyFor(record.activeUrl, record.trackId, record.accountOrigin, record.accountOwner, record.accountRevision);
  function atRead(activeUrl, trackId, scope) {
    const key = keyFor(activeUrl, trackId, scope.origin, scope.owner, scope.revision);
    return { key, entry: positions.get(key) };
  }
  return {
    remember(record) {
      const key = recordKey(record);
      const entry = positions.get(key) || {};
      entry.record = record;
      entry.rejected = false;
      positions.delete(key);
      positions.set(key, entry);
      if (positions.size > 64) positions.delete(positions.keys().next().value);
    },
    atRead,
    positionFor(read, activeUrl, trackId, scope) {
      const { key, entry: current } = atRead(activeUrl, trackId, scope);
      const entry = current || (key === read.key ? read.entry : null);
      return entry && !entry.rejected ? entry.record.positionMs : null;
    },
    confirm(record, receipt) {
      if (receipt?.ok !== true || receipt.track?.id !== record.trackId) return;
      const key = recordKey(record);
      const entry = positions.get(key);
      const pending = entry?.record;
      if (!pending || pending.progressSessionId !== record.progressSessionId || pending.progressSequence !== record.progressSequence
          || pending.positionMs !== record.positionMs) return;
      // An in-flight detail read may retain this entry after confirmation.
      entry.rejected = receipt.progressApplied === false && receipt.track.positionMs !== record.positionMs;
      positions.delete(key);
    },
    expire(record) {
      const key = recordKey(record);
      const entry = positions.get(key);
      if (!entry || entry.record.progressSessionId !== record.progressSessionId) return;
      // Reject the reference already captured by a pending detail request too.
      entry.rejected = true;
      positions.delete(key);
    }
  };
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
