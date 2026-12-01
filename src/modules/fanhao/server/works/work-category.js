export const WORK_CATEGORY_OPTIONS = Object.freeze([
  { value: "censored", label: "有码" },
  { value: "western", label: "欧美" },
  { value: "fc2", label: "FC2" },
  { value: "anime", label: "动漫" }
]);
const ANIME_PERSON = /^\[?(?:动漫|動畫|anime)\]?$/iu;
const ANIME_PATH = /(?:^|[\\/])\[?(?:动漫|動畫|anime)\]?(?:[\\/]|$)/iu;
const FC2_CODE = /(?:^|[^a-z0-9])fc2(?:[-_\s]*(?:ppv)?[-_\s]*\d+)/iu;
const NO_FILES = [];

export function normalizeWorkCategory(value) {
  const normalized = String(value || "").trim().toLowerCase();
  return WORK_CATEGORY_OPTIONS.some((option) => option.value === normalized) ? normalized : "all";
}

export function classifyWorkCategory(work, options = {}) {
  if (options.isWestern) return "western";
  if (isAnimeWork(work)) return "anime";
  if (isFc2Work(work)) return "fc2";
  return "censored";
}

export function summarizeWorkCategories(works = [], options = {}) {
  const isWestern = typeof options.isWestern === "function" ? options.isWestern : () => false;
  const counts = new Map(WORK_CATEGORY_OPTIONS.map((option) => [option.value, 0]));
  for (const work of works) {
    const category = classifyWorkCategory(work, { isWestern: Boolean(isWestern(work)) });
    counts.set(category, (counts.get(category) || 0) + 1);
  }
  return WORK_CATEGORY_OPTIONS.map((option) => ({
    ...option,
    count: counts.get(option.value) || 0
  }));
}

export function isAnimeWork(work) {
  const person = String(work?.personName || "").trim().toLocaleLowerCase();
  return ANIME_PERSON.test(person)
    || matchesAnimePath(work?.relativePath)
    || (work?.videos || NO_FILES).some(fileMatchesAnimePath)
    || (work?.images || NO_FILES).some(fileMatchesAnimePath)
    || (work?.infos || NO_FILES).some(fileMatchesAnimePath);
}

export function isFc2Work(work) {
  return matchesFc2Code(work?.infoSummary?.code)
    || matchesFc2Code(work?.code)
    || matchesFc2Code(work?.directoryName)
    || matchesFc2Code(work?.title);
}

function matchesAnimePath(value) {
  return Boolean(value) && ANIME_PATH.test(String(value));
}

function fileMatchesAnimePath(file) {
  return matchesAnimePath(file?.relativePath || file?.path);
}

function matchesFc2Code(value) {
  return FC2_CODE.test(String(value || ""));
}
