import path from "node:path";

// Some legacy metadata rows stored a web URL in local_path, with either slash style.
const normalizedLocalWorkPathSql = "lower(replace(ltrim(coalesce(lw.local_path, '')), char(92), '/'))";
export const LOCAL_WORK_PATH_IS_NOT_WEB_URL = `
  ${normalizedLocalWorkPathSql} NOT LIKE 'http:/%'
  AND ${normalizedLocalWorkPathSql} NOT LIKE 'https:/%'
`;

export function createLibraryPathServices({ libraryRoots, extraOpenRoots = [], getAvailableRoots = () => [] }) {
  let previousRoots = [];
  let orderedRoots = [];

  function rootLabel(rootPath) {
    return rootPath.replace(/[\\/]+$/, "").replaceAll(path.sep, "/");
  }

  function relativeFromRoot(fullPath) {
    const roots = Array.isArray(libraryRoots) ? libraryRoots : [...libraryRoots];
    if (roots.length !== previousRoots.length || roots.some((root, index) => root !== previousRoots[index])) {
      orderedRoots = [...roots].sort((a, b) => b.length - a.length)
        .map((root) => ({ root, label: rootLabel(root) }));
      previousRoots = [...roots];
    }

    for (const { root, label } of orderedRoots) {
      const relative = path.relative(root, fullPath);
      if (relative !== "" && (relative.startsWith("..") || path.isAbsolute(relative))) continue;
      if (!root) break;
      return relative ? `${label}/${relative.replaceAll(path.sep, "/")}` : label;
    }
    return fullPath.replaceAll(path.sep, "/");
  }

  function sourcePathToAbsolute(sourcePath) {
    const raw = String(sourcePath || "").trim();
    if (!raw) return "";
    return path.resolve(raw.replaceAll("/", path.sep));
  }

  function pathWithinRoot(targetPath, rootPath) {
    const target = path.resolve(targetPath).toLowerCase();
    const root = path.resolve(rootPath).toLowerCase();
    const relative = path.relative(root, target);
    return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
  }

  function libraryOpenRoots() {
    return [...new Set([...(getAvailableRoots() || []), ...libraryRoots, ...extraOpenRoots])];
  }

  return {
    libraryOpenRoots,
    pathWithinRoot,
    relativeFromRoot,
    rootLabel,
    sourcePathToAbsolute
  };
}
