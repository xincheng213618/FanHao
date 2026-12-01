const timeZone = "Asia/Shanghai";
const dayFormatter = new Intl.DateTimeFormat("sv-SE", {
  timeZone, calendar: "iso8601", numberingSystem: "latn",
  year: "numeric", month: "2-digit", day: "2-digit"
});
// LTX reports current-era Unix milliseconds. Short values can be sentinel values or seconds.
const minTimestamp = 1_000_000_000_000;

export function buildLtxGrowth({ items, fetchedAt }) {
  const now = Date.now();
  const snapshotTime = typeof fetchedAt === "string" ? Date.parse(fetchedAt) : NaN;
  const hasSnapshotTime = snapshotTime >= minTimestamp && snapshotTime <= now;
  const cutoff = hasSnapshotTime ? snapshotTime : now;
  const countsByTimestamp = new Map();
  let total = 0;
  let undated = 0;

  for (const { addedAt, libraryOnly } of items) {
    if (libraryOnly) continue;
    total++;
    if (!Number.isSafeInteger(addedAt) || addedAt < minTimestamp || addedAt > cutoff) {
      undated++;
      continue;
    }
    countsByTimestamp.set(addedAt, (countsByTimestamp.get(addedAt) || 0) + 1);
  }

  const events = [];
  const countsByDate = new Map();
  for (const [timestamp, count] of [...countsByTimestamp].sort(([left], [right]) => left - right)) {
    events.push({ timestamp, count });
    const date = dayFormatter.format(timestamp);
    countsByDate.set(date, (countsByDate.get(date) || 0) + count);
  }
  const days = [...countsByDate].map(([date, count]) => ({ date, count }));
  return {
    fetchedAt: hasSnapshotTime ? fetchedAt : null,
    throughDate: hasSnapshotTime ? dayFormatter.format(snapshotTime) : days.at(-1)?.date ?? null,
    timeZone,
    total,
    undated,
    days,
    events
  };
}
