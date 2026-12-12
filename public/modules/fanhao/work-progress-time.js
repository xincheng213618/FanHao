// Keep imported offsets comparable with UTC checkpoints and retain the
// history service's zero-time fallback for missing or invalid legacy dates.
export function progressUpdatedTime(progress) {
  const updatedAt = progress?.updatedAt;
  if (!updatedAt) return 0;
  const timestamp = Date.parse(updatedAt);
  return Number.isFinite(timestamp) ? timestamp : 0;
}
