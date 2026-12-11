import { imageUrlForWork } from "../../../../js/image.js?v=assets-c54e60da5230";

export function workDataSignature(data = {}) {
  const works = Array.isArray(data.works) ? data.works : [];
  return JSON.stringify({
    total: Number(data.total || works.length),
    facets: data.facets || null,
    folders: data.folders || null,
    selectedFolderId: data.selectedFolderId || "",
    works: works.map((work) => [
      work.id || "",
      work.title || "",
      work.directoryName || "",
      work.relativePath || "",
      work.personId ?? "",
      work.personDisplayName || "",
      work.personName || "",
      work.infoSummary?.actors || null,
      work.modifiedAt || "",
      work.favorite ? 1 : 0,
      work.favoriteFolderId || "",
      work.favoriteFolderName || "",
      work.progress || 0,
      work.missingLocal ? 1 : 0,
      imageUrlForWork(work),
      work.localMarkers || null,
      work.traits?.flags || null,
      work.availability?.hasMagnet === true,
      work.availability?.hasSubtitles === true,
      work.infoSummary?.rating ?? "",
      work.infoSummary?.ratingCount || 0,
      work.infoSummary?.releaseDate || "",
      work.ranking?.rankNo || ""
    ])
  });
}
