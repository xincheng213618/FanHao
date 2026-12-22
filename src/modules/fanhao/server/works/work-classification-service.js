export function createWorkClassificationService({ appConfigService }) {
  let compilationRules = null;

  function currentConfig() {
    return appConfigService?.current?.() || {};
  }

  function visibilityStamp() {
    const config = currentConfig();
    return JSON.stringify([
      ...(config.compilationPrefixes || []),
      "|",
      ...(config.compilationKeywords || [])
    ]);
  }

  function isCompilation(work) {
    return Boolean(work?.missingLocal) && matchesCompilation(work, currentCompilationRules());
  }

  function currentCompilationRules() {
    const config = currentConfig();
    const prefixes = config.compilationPrefixes || [];
    const keywords = config.compilationKeywords || [];
    if (!compilationRules || !sameValues(prefixes, compilationRules.prefixes) || !sameValues(keywords, compilationRules.keywords)) {
      compilationRules = {
        prefixes: [...prefixes],
        keywords: [...keywords],
        prefixSet: new Set(prefixes),
        prefixPattern: prefixes.length ? new RegExp(`(^|[^A-Z0-9])(?:${prefixes.map(escapeRegExp).join("|")})[-_\\s]?\\d+`, "i") : null,
        uppercaseKeywords: keywords.map(keyword => String(keyword).toUpperCase())
      };
    }
    return compilationRules;
  }

  function matchesCompilation(work, rules) {
    const code = String(work.infoSummary?.code || work.code || work.directoryName || work.title || "").trim();
    const codePrefix = code.match(/^([A-Z0-9]+)[-_\s]?\d+/i)?.[1]?.toUpperCase() || "";
    if (codePrefix && rules.prefixSet.has(codePrefix)) return true;

    const text = `${work.title || ""} ${work.directoryName || ""} ${work.infoSummary?.title || ""}`;
    if (rules.prefixPattern?.test(text)) return true;
    const upperText = text.toUpperCase();
    return rules.uppercaseKeywords.some(keyword => upperText.includes(keyword));
  }

  function filterForRequest(works, url, filter = "all") {
    const includeMissingLocal = requestFlag(url, "includeMissingLocal", true)
      || requestedFilters(filter).some(item => item === "missingLocal" || item === "not:localOnly");
    const includeCompilation = requestFlag(url, "includeCompilation", true);
    let rules;
    return (works || []).filter((work) => {
      if (!work?.missingLocal) return true;
      return includeMissingLocal && (includeCompilation || !matchesCompilation(work, rules ??= currentCompilationRules()));
    });
  }

  return {
    filterForRequest,
    isCompilation,
    visibilityStamp
  };
}

function sameValues(values, previous) {
  return values.length === previous.length && values.every((value, index) => value === previous[index]);
}

function requestedFilters(value) {
  return String(value || "all")
    .split(",")
    .map((item) => item.trim())
    .filter((item) => item && item !== "all");
}

function requestFlag(url, name, fallback) {
  if (!url?.searchParams?.has(name)) return fallback;
  return url.searchParams.get(name) === "1";
}

function escapeRegExp(value) {
  return String(value || "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
