export const peopleCountEmbeddedChinese = 1;
export const peopleCountChineseSidecar = 2;
export const peopleCountVr = 4;

export function isVrWork(work) {
  const text = [work.relativePath, work.title, work.directoryName].join("\n").replaceAll("\\", "/");
  return /v:\/|\bvr\b/i.test(text) || work.traits?.tags?.includes("VR");
}

export function createPersonWorkMatcher(query) {
  if (!query) return () => true;
  const normalize = (value) => String(value || "").normalize("NFKC").toLowerCase();
  const terms = normalize(query).split(/\s+/);
  return (work) => {
    const fields = [work.title, work.directoryName, work.infoSummary?.title, work.infoSummary?.code,
      work.personName, work.personDisplayName, ...(work.personAliases || [])].map(normalize);
    return terms.every((term) => fields.some((field) => field.includes(term) ||
      (/^[a-z]{2,12}[-_]?\d{2,}$/i.test(term) && field.replace(/[-_\s]/g, "").includes(term.replace(/[-_]/g, "")))));
  };
}
