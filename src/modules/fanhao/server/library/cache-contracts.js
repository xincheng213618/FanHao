export const ACTOR_PROFILE_CACHE_TABLES = Object.freeze([
  "people",
  "person_external_refs",
  "person_aliases",
  "images",
  "actor_profile_publications"
]);

export const ACTOR_MOVIE_CACHE_TABLES = Object.freeze([
  "work_people",
  "people",
  "works",
  "person_external_refs",
  "work_external_refs",
  "images"
]);

export const ACTOR_MOVIE_INFO_CACHE_TABLES = Object.freeze([
  "work_people",
  "works",
  "work_external_refs"
]);

export const STUDIO_CATALOG_CACHE_TABLES = Object.freeze([
  "works",
  "makers",
  "work_makers",
  "maker_external_refs",
  "series",
  "series_external_refs",
  "work_series",
  "local_works"
]);

const CACHE_TABLE_DEPENDENCIES = Object.freeze({
  actor_profiles: ACTOR_PROFILE_CACHE_TABLES,
  actor_movies: ACTOR_MOVIE_CACHE_TABLES,
  studio_catalog: STUDIO_CATALOG_CACHE_TABLES
});

export function cacheDependencyTables(...tables) {
  return [...new Set(tables.flatMap((table) => CACHE_TABLE_DEPENDENCIES[table] || [table]))];
}

// Both projections of workInfoDetailQuery join the cast, artwork and catalog.
// Keep these dependencies separate from the lightweight works index.
export const WORK_INFO_DETAIL_CACHE_TABLES = Object.freeze(cacheDependencyTables(
  "work_info", "work_covers", "actor_movies", "studio_catalog"
));

export function compositeTableStamp(tableDataStamp, tables) {
  return tables.map((table) => `${table}=${tableDataStamp(table)}`).join("|");
}
