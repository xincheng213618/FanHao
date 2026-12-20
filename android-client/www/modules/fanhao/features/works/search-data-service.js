export function createWorkSearchDataService({ getActiveUrl, getWorksLimit, pageDataService, getSettings }) {
  function path(
    query,
    limit = getWorksLimit(),
    filter = "all",
    sort = "popularityDesc",
    category = "censored",
    offset = 0
  ) {
    const params = new URLSearchParams({
      q: String(query || "").trim(),
      limit: String(limit),
      offset: String(offset),
      category: category === "western" ? "western" : "all",
      sort,
      filter
    });
    if (category !== "western") params.set("excludeWestern", "1");
    return `/api/fanhao/search?${params}`;
  }

  function warm(query, category = "censored", { limit = getWorksLimit(), signal } = {}) {
    const text = String(query || "").trim();
    if (!text || globalThis.navigator?.connection?.saveData) return Promise.resolve([]);
    const { filter, sort } = getSettings(category);
    return pageDataService.warm(getActiveUrl(), [path(text, limit, filter, sort, category)], { signal });
  }

  function suggestions(query, options = {}) {
    const text = String(query || "").trim();
    if (!text) return Promise.resolve({ people: [], works: [] });
    const { filter, sort } = getSettings(options.category);
    return pageDataService.fetch(getActiveUrl(), path(text, 6, filter, sort, options.category), {
      signal: options.signal
    });
  }

  return { path, suggestions, warm };
}
