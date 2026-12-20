import { readFileSync } from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { normalizeAndroidCacheSource } from '../android-client/scripts/android-cache-version.mjs';
import { verificationJavaEnvironment } from '../android-client/scripts/verification-java.mjs';

const REPO_ROOT = fileURLToPath(new URL('..', import.meta.url));

export const DAILY_SCRIPTS = [
  'verify:repo-hygiene',
  'verify:auth',
  'verify:mutation-auth',
  'verify:json-responses',
  'verify:modules',
  'verify:imports',
  'verify:verification-runner',
  'verify:fanhao-requests',
  'verify:work-sorting',
  'verify:work-facets',
  'verify:work-traits',
  'verify:work-cache-budget',
];

// Main-library Web flows, using private fixtures and a shared command dedupe.
// Keep the combined FULL/Android entry points independent of this selection.
export const WEB_SCRIPTS = [
  'command:node tests/verify_verification_runner.mjs',
  'verify:imports',
  'verify:web-browser-behavior',
  'verify:web-bootstrap-browser',
  'verify:fanhao-requests',
  'verify:fanhao-startup-recovery-browser',
  'verify:fanhao-people-index-browser',
  'verify:fanhao-prefix-search-browser',
  'verify:studio-series-picker-browser',
  'verify:ranking-coverage-browser',
  'verify:ltx-filter-views-browser',
  'verify:web-player-browser',
  'verify:web-player-plyr',
  'verify:photo-reader-browser',
  'verify:photo-analysis-browser',
  'verify:manga-reader-browser',
  'verify:novel-reader-browser',
  'verify:music-reader-browser',
  'verify:short-video-collection-rendering',
  'verify:short-video-author-rendering',
  'verify:short-video-workspace',
  'verify:person-profile-browser',
  'verify:person-shortcuts-browser',
  'verify:intake-queue-draft-browser',
];

const DISK_USAGE_SCRIPTS = [
  'verify:disk-usage', 'command:node tests/verify_disk_usage_browser.mjs', 'verify:disk-usage-search-browser',
];

export const FULL_SCRIPTS = [
  'verify:subtitle-cleanup',
  'verify:subtitles',
  'verify:work-traits', 'verify:studio-marks',
  'verify:duplicates',
  'verify:repo-hygiene', 'verify:auth', 'verify:accounts', 'verify:mutation-auth', 'verify:json-responses',
  'verify:android-security', 'verify:android-gradle-config', 'verify:android-client',
  'verify:android-system-control', 'verify:codes', 'verify:metadata',
  'verify:javdb-card-facts', 'verify:javdb-sidecars', 'verify:library-merge', 'verify:core-images',
  'verify:gallery-db', 'verify:image-library', 'verify:photo-reader', 'verify:manga',
  'verify:archive-images', 'verify:photo-search', 'verify:music-rescan-worker',
  'verify:music-scale', 'verify:video-playback', 'verify:person-work-associations',
  'verify:person-identity',
  'verify:movefile',
  'verify:person-organization',
  'verify:file-workflows',
  'verify:file-workflows-ui',
  'verify:library-refresh',
  'verify:frame-order',
  'verify:intake-queue-draft-browser',
  'verify:work-move-jobs', 'verify:android-work-move', 'verify:access-log',
  'verify:access-analytics', 'verify:novels', 'verify:short-video-collections',
  'verify:short-video-delete-jobs', 'verify:short-video-store', 'verify:short-video-sync',
  'verify:short-video-follow-sync', 'verify:short-video-management', 'verify:short-video-workspace',
  'verify:short-video-actions', 'verify:short-video-watch-write',
  'verify:short-video-runtime', 'verify:short-video-stats-performance',
  'verify:short-video-like-distribution-worker', 'verify:short-video-build',
  'verify:short-video-client', 'verify:short-video-playback', 'verify:web-browser-behavior', 'verify:web-bootstrap-browser', 'verify:browser-behavior', 'verify:douyin-manager',
  'verify:short-video-collection-rendering', 'verify:short-video-author-rendering',
  'verify:settings', 'verify:web-settings-browser', 'verify:system-control',
  'verify:modules', 'verify:products', ...DISK_USAGE_SCRIPTS,
  'verify:code-prefixes', 'verify:startup', 'verify:fanhao', 'verify:ltx-catalog-sync', 'verify:clm-catalog', 'verify:ltx-filter-views-browser', 'verify:studio-series-picker-browser', 'verify:ranking-coverage-browser',
  'verify:works-performance', 'verify:cover-cache-status', 'verify:imports',
  'verify:android-novel-ui', 'verify:verification-runner',
  'verify:music-cover-async', 'verify:work-cover-async', 'verify:novel-summary-cache', 'verify:file-streams',
  'verify:novel-write-worker', 'verify:novel-credentials-async', 'verify:novel-collection-worker',
  'verify:video-probe-cache', 'verify:gallery-cover-async', 'verify:work-cache-budget',
  'verify:novel-reimport-async',
  'verify:image-query',
  'verify:media-images', 'verify:media-streams',
  'verify:photo-reader-browser', 'verify:photo-analysis-browser', 'verify:manga-reader-browser', 'verify:music-playback',
  'verify:photo-pager-keyboard', 'verify:manga-image-layout', 'verify:novel-catalog', 'verify:web-player-browser', 'verify:web-player-plyr', 'verify:person-shortcuts-browser',
  'verify:manga-image-retry', 'verify:manga-chapter-navigation', 'verify:manga-library-input-browser', 'verify:novel-navigation-recovery', 'verify:novel-reader-panels', 'verify:person-profile-browser',
  'verify:novel-search-input', 'verify:gallery-image-retry', 'verify:manga-library-cards-browser', 'verify:manga-library-covers-browser', 'verify:manga-fit-position-browser',
  'verify:gallery-image-pan', 'verify:gallery-list-return', 'verify:novel-reader-keyboard', 'verify:novel-list-return-browser', 'verify:novel-reader-fullscreen', 'verify:fanhao-favorite-browser', 'verify:fanhao-collection-recovery-browser',
  'verify:gallery-search-input', 'verify:music-playback-recovery-browser',
  'verify:gallery-control-construction', 'verify:music-queue-move-browser', 'verify:music-rating-browser', 'verify:music-search-suggestions-browser', 'verify:music-playlist-dialog-browser', 'verify:music-playlist-create-browser',
  'verify:gallery-page-jump', 'verify:gallery-reader-width', 'verify:gallery-visible-loading', 'verify:music-lyric-find-browser', 'verify:web-player-time-links', 'verify:novel-reader-position', 'verify:novel-ranking-recovery', 'verify:novel-book-mutation',
  'verify:music-requests', 'verify:music-reader-browser', 'verify:music-search-dedup-browser', 'verify:music-queue-context-browser', 'verify:music-queue-search-browser',
  'verify:novel-reader', 'verify:novel-reader-browser', 'verify:novel-collection-refresh',
  'verify:novel-progress', 'verify:novel-progress-browser', 'verify:novel-upload-encoding', 'verify:novel-book-recovery-browser', 'verify:music-volume-browser', 'verify:manga-reader-position', 'verify:fanhao-startup-recovery-browser',
  'verify:manga-lookup', 'verify:music-facet-cache',
  'verify:music-progress', 'verify:music-progress-browser', 'verify:music-browse-navigation-browser', 'verify:manga-page-navigation-browser', 'verify:fanhao-sort-controls-browser', 'verify:gallery-fullscreen-browser', 'verify:music-library-recovery-browser', 'verify:music-track-context-browser', 'verify:novel-bookmarks-browser', 'verify:web-player-file-list', 'verify:gallery-catalog-recovery-browser', 'verify:gallery-summary-recovery-browser', 'verify:novel-author-browser',
  'verify:music-summary-cache', 'verify:studio-cache', 'verify:android-music-rendering',
  'verify:static-files', 'verify:shutdown', 'verify:gallery-rendering', 'verify:short-video-images', 'verify:actor-avatar-import', 'verify:android-update-streams',
  'verify:android-channel-rendering', 'verify:android-bottom-layout', 'verify:android-gallery-layout', 'verify:android-manga-layout', 'verify:android-novel-layout',
  'verify:gallery-search-focus',
  'verify:fanhao-prefix-search-browser', 'verify:gallery-keyboard-pan-browser', 'verify:music-sort-keyboard-browser', 'verify:novel-lan-http-browser',
  'verify:web-player-adjacent-files', 'verify:gallery-zoom-anchor-browser', 'verify:music-drawer-navigation-browser', 'verify:novel-adjacent-navigation-browser',
  'verify:fanhao-people-index-browser', 'verify:music-compact-rows-browser', 'verify:gallery-range-metadata-browser', 'verify:novel-import-navigation-browser',
  'verify:music-alphabet-browser', 'verify:manga-add-draft-browser', 'verify:manga-directory-return-browser', 'verify:manga-directory-search-browser', 'verify:music-load-more-keyboard-browser',
];

export const ANDROID_SCRIPTS = [
  'verify:android-security', 'verify:android-gradle-config', 'verify:android-client',
  'verify:android-startup-browser',
  'verify:android-system-control', 'verify:android-work-move', 'verify:android-novel-ui',
  'verify:short-video-client', 'verify:auth', 'verify:mutation-auth', 'verify:imports',
  'verify:android-music-rendering',
  'verify:android-channel-rendering', 'verify:android-bottom-layout', 'verify:android-gallery-layout', 'verify:android-manga-layout', 'verify:android-novel-layout',
];

const ANDROID_DOMAIN_BASE = ['verify:android-security', 'verify:auth', 'verify:mutation-auth', 'verify:imports'];

const SHORT_VIDEO_SCRIPTS = [
  'verify:short-video-collections', 'verify:short-video-delete-jobs',
  'verify:short-video-store', 'verify:short-video-sync', 'verify:short-video-actions',
  'verify:short-video-watch-write', 'verify:short-video-runtime', 'verify:short-video-images',
  'verify:short-video-stats-performance', 'verify:short-video-like-distribution-worker',
  'verify:short-video-build', 'verify:short-video-client', 'verify:short-video-playback',
  'verify:douyin-manager', 'verify:imports',
];
const WEB_SHORT_VIDEO_CHECKS = ['verify:short-video-web-structure', 'verify:short-video-web-controls'];
const SHORT_VIDEO_MANAGEMENT_CHECKS = ['verify:short-video-management', 'verify:short-video-workspace'];
const WEB_SHORT_VIDEO_SCRIPTS = SHORT_VIDEO_SCRIPTS.flatMap((script) =>
  script === 'verify:short-video-client' ? WEB_SHORT_VIDEO_CHECKS : [script]);

const FANHAO_SCRIPTS = [
  'verify:fanhao', 'verify:person-work-associations', 'verify:person-identity', 'verify:work-move-jobs',
  'verify:fanhao-requests-browser', 'verify:works-performance', 'verify:imports',
];

const HOST_SCRIPTS = [
  'verify:static-files', 'verify:shutdown', 'verify:products', 'verify:auth', 'verify:accounts',
  'verify:mutation-auth', 'verify:startup', 'verify:file-workflows-ui', 'verify:imports',
];

const RULES = [
  [/^(?:public\/modules\/fanhao\/features\/collections\/favorite-folder-merge\.js|src\/modules\/fanhao\/server\/(?:collections\/favorite-state-service|user-state\/routes)\.js|tests\/verify_(?:account_personal_library|web_account_folders)\.mjs)$/, ['verify:account-folders', 'verify:mutation-auth', 'verify:imports']],
  [/^(?:public\/modules\/fanhao\/file-workflows\/intake-queue-draft\.js|tests\/verify_intake_queue_draft_browser\.mjs)$/, ['verify:intake-queue-draft-browser', 'verify:imports']],
  [/^(?:public\/modules\/fanhao\/person-shortcuts\.(?:js|css)|tests\/verify_person_shortcuts_browser\.mjs$)/, ['verify:person-shortcuts-browser', 'verify:fanhao-people-index-browser', 'verify:person-profile-browser', 'verify:imports']],
  [/^(?:public\/modules\/fanhao\/ranking-page\.js|src\/modules\/fanhao\/server\/catalog\/ranking-service\.js|tests\/verify_ranking_coverage_browser\.mjs)$/, ['verify:ranking-cache', 'verify:ranking-coverage-browser', 'verify:fanhao-requests', 'verify:imports']],
  [/^(?:public\/modules\/fanhao\/features\/studios\/|tests\/verify_studio_series_picker_browser\.mjs$)/, ['verify:studio-series-picker-browser', 'verify:fanhao-requests', 'verify:imports']],
  [/^(?:public\/modules\/fanhao\/code-batch-lookup\.(?:js|css)|src\/modules\/fanhao\/server\/catalog\/code-batch-lookup\.js)$/, ['verify:code-prefixes', 'verify:fanhao-prefix-search-browser', 'verify:imports']],
  [/^(?:src\/modules\/fanhao\/server\/catalog\/(?:javdb-prefix-(?:metadata|source)|prefix-refresh)\.js|tests\/verify_(?:code_prefix_refresh|javdb_prefix_source)\.mjs)$/, ['verify:code-prefixes', 'verify:imports']],
  [/^(?:src\/modules\/fanhao\/server\/catalog\/clm-[^/]+\.js|tools\/clm-[^/]+\.mjs|tests\/verify_(?:clm_[^/]+|ltx_series_cards_browser)\.mjs)$/, ['verify:clm-catalog', 'verify:imports']],
  [/^(?:public\/modules\/fanhao\/ltx\/(?:(?:clm-source|series-cards|page|filter-views)\.js|index\.html)|src\/modules\/fanhao\/server\/catalog\/ltx-library-links\.js)$/, ['verify:clm-catalog', 'verify:ltx-filter-views-browser', 'verify:imports']],
  [/^(?:public\/modules\/fanhao\/ltx\/|tests\/verify_ltx_filter_views_browser\.mjs$)/, ['verify:ltx-filter-views-browser', 'verify:imports']],
  [/^(?:tools\/sync_ltx_catalog\.ps1|tests\/verify_ltx_catalog_sync\.(?:ps1|mjs))$/, ['verify:ltx-catalog-sync', 'verify:imports']],
  [/^src\/modules\/fanhao\/server\/catalog\/(?:ltx-catalog-service|ltx-snapshot-import|runtime)\.js$/, [...FANHAO_SCRIPTS, 'verify:ltx-filter-views-browser']],
  [/^tests\/verify_web_settings_drafts\.mjs$/, ['verify:web-settings-browser', 'verify:imports']],
  [/^tests\/verify_system_control\.mjs$/, ['verify:system-control', 'verify:imports']],
  [/^tests\/verify_short_video_stats_performance\.mjs$/, ['verify:short-video-stats-performance', 'verify:imports']],
  [/^tests\/verify_fanhao_startup\.(?:mjs|ps1)$/, ['verify:startup', 'verify:imports']],
  [/^start-fanhao\.ps1$/, ['verify:startup', 'verify:fanhao', 'verify:short-video-build', 'verify:short-video-web-structure', 'verify:douyin-manager', 'verify:imports']],
  [/^public\/modules\/system\/(?:settings-controller\.js|admin\.css)$/, ['verify:system-control', 'verify:settings', 'verify:web-settings-browser', 'verify:imports']],
  [/^(?:src\/modules\/fanhao\/server\/duplicates\/|public\/modules\/fanhao\/duplicates\/|tests\/verify_duplicate(?:_model|_identity|_index_cleanup|s|s_browser)\.mjs$)/, ['verify:duplicates', 'verify:imports']],
  [/^tests\/verify_library_refresh_receipts\.mjs$/, ['verify:library-refresh', 'verify:imports']],
  [/^src\/modules\/fanhao\/server\/library\/refresh-receipts\.js$/, ['verify:library-refresh', 'verify:file-workflows-ui', 'verify:frame-order', 'verify:duplicates', 'verify:products', 'verify:fanhao', 'verify:imports']],
  [/^src\/modules\/fanhao\/server\/library\/local-library-index-service\.js$/, [...FANHAO_SCRIPTS, 'verify:library-refresh']],
  [/^src\/modules\/fanhao\/server\/library\/core-db-service\.js$/, [...FANHAO_SCRIPTS, 'verify:core-images', 'verify:products', 'verify:work-info-cache', 'verify:library-refresh']],
  [/^(?:src\/modules\/fanhao\/server\/disk-usage\/|public\/modules\/fanhao\/disk-usage\/|tests\/verify_disk_usage(?:_(?:search_)?browser)?\.mjs$)/, [...DISK_USAGE_SCRIPTS, 'verify:imports']],
  [/^(?:tools\/clean\.py|tests\/verify_subtitle_cleanup\.py)$/, ['verify:subtitle-cleanup', 'verify:imports']],
  [/^(?:tools\/sync_javdb_sidecars\.py|tests\/verify_javdb_sidecars\.py)$/, ['verify:javdb-sidecars', 'verify:imports']],
  [/^tools\/backfill_javdb_(?:actor_page|metadata)\.py$/, ['verify:javdb-card-facts', 'verify:javdb-sidecars', 'verify:imports']],
  [/^(?:lib\/subtitle-batch-policy\.js|tools\/(?:subtitles_batch|check_subtitle_batch)\.mjs|tests\/verify_subtitle_(?:sidecars|batch|batch_policy)\.mjs)$/, ['verify:subtitles', 'verify:imports']],
  [/^(?:tools\/(?:movefile\.py|movefile_plan\.py|import_movefile_plan\.py|execute_movefile_plan\.ps1|relink_movefile_plan\.mjs)|tests\/verify_movefile_(?:identity|plan|import)\.py)$/, ['verify:movefile', 'verify:imports']],
  [/^src\/modules\/fanhao\/server\/playback\/playback-progress-service\.js$/, ['command:node tests/verify_account_personal_state.mjs', 'verify:collection-history-window', 'verify:fanhao', 'verify:works-performance', 'verify:mutation-auth', 'verify:imports']],
  [/^tests\/verify_account_personal_state\.mjs$/, ['command:node tests/verify_account_personal_state.mjs', 'verify:imports']],
  [/^public\/modules\/fanhao\/work-move-completion\.js$/, ['verify:work-move-jobs', 'verify:web-player-browser', 'verify:imports']],
  [/^public\/modules\/fanhao\/work-browse-preferences\.js$/, [...FANHAO_SCRIPTS, 'verify:fanhao-startup-recovery-browser', 'verify:fanhao-prefix-search-browser']],
  [/^(?:lib\/subtitles\.js|src\/modules\/fanhao\/server\/playback\/|public\/modules\/fanhao\/subtitle-controls\.js|tests\/verify_subtitle(?:s|cat_provider|_service|s_browser)\.mjs$)/, ['verify:subtitles', 'verify:mutation-auth', 'verify:imports']],
  [/^(?:public\/js\/(?:player-page|player-time-link|player-time-jump|player-bookmarks|player-episode-(?:navigation|picker))\.js|public\/player\.html)$/, ['verify:subtitles', 'verify:video-playback', 'verify:web-player-browser', 'verify:web-player-plyr', 'verify:web-player-time-links', 'verify:web-player-file-list', 'verify:fanhao-requests', 'verify:web-player-adjacent-files', 'verify:imports']],
  [/^android-client\/scripts\/verify-android-security\.mjs$/, ['verify:android-security', 'verify:android-update-streams', 'verify:imports']],
  [/^android-client\/scripts\/verification-java\.mjs$/, [...ANDROID_SCRIPTS, 'verify:verification-runner']],
  [/^public\/modules\/system\/access-analytics-controller\.js$/, ['verify:access-analytics', 'verify:system-control', 'verify:settings', 'verify:imports']],
  [/^tests\/verify_access_analytics\.mjs$/, ['verify:access-analytics', 'verify:imports']],
  [/^tests\/verify_access_analytics_close\.mjs$/, ['verify:access-analytics-close', 'verify:imports']],
  [/^tests\/verify_api_error_boundary\.mjs$/, ['verify:mutation-auth', 'verify:imports']],
  [/^tests\/verify_json_responses\.mjs$/, ['verify:json-responses', 'verify:imports']],
  [/^src\/platform\/server\/responses\.js$/, ['verify:json-responses', 'verify:auth', 'verify:mutation-auth', 'verify:startup', 'verify:imports']],
  [/^src\/modules\/system\/server\/access-analytics-service\.js$/, ['verify:access-analytics', 'verify:shutdown', 'verify:imports']],
  [/^(\.codex-artifacts|\.codex-remote-attachments|data\/design-audits)\//, []],
  [/^docs\//, ['command:npm --prefix docs test', 'command:npm --prefix docs run build']],
  [/^android-client\/www\/platform\/content-index\/channel-views\.js$/, [...ANDROID_DOMAIN_BASE, 'verify:android-media', 'verify:android-photos', 'verify:android-channel-rendering', 'verify:android-manga-layout', 'verify:photo-search', 'verify:browser-behavior']],
  [/^android-client\/www\/modules\/novels\//, [...ANDROID_DOMAIN_BASE, 'verify:android-novels', 'verify:android-novel-layout']],
  [/^android-client\/www\/modules\/music\//, [...ANDROID_DOMAIN_BASE, 'verify:android-music', 'verify:music-progress', 'verify:android-music-rendering', 'verify:android-bottom-layout']],
  [/^android-client\/www\/modules\/(media|anime)\//, [...ANDROID_DOMAIN_BASE, 'verify:android-media', 'verify:android-channel-paging-mount', 'verify:android-gallery-layout']],
  [/^android-client\/www\/modules\/photos\//, [...ANDROID_DOMAIN_BASE, 'verify:android-photos', 'verify:android-channel-paging-mount', 'verify:android-gallery-layout', 'verify:android-manga-layout']],
  [/^android-client\/www\/modules\/short-videos\//, [...ANDROID_DOMAIN_BASE, 'verify:short-video-client', 'verify:android-bottom-layout']],
  [/^android-client\/android\/app\/src\/main\/java\/.*Novel/i, [...ANDROID_DOMAIN_BASE, 'verify:android-novels']],
  [/^android-client\/android\/app\/src\/main\/java\/.*Music/i, [...ANDROID_DOMAIN_BASE, 'verify:android-music']],
  [/^android-client\/android\/app\/src\/main\/java\/.*ShortVideo/i, [...ANDROID_DOMAIN_BASE, 'verify:short-video-client']],
  [/^android-client\/android\/app\/src\/main\/java\/.*(Media|Video|Anime)/i, [...ANDROID_DOMAIN_BASE, 'verify:android-media']],
  [/^android-client\/android\/app\/src\/main\/java\/.*(Photo|Gallery)/i, [...ANDROID_DOMAIN_BASE, 'verify:android-photos']],
  [/^android-client\//, ANDROID_SCRIPTS],
  [/^src\/modules\/short-videos\/download-manager\/manager_core\/database\.py$/, ['verify:douyin-manager', 'verify:short-video-sync', 'verify:short-video-follow-sync', 'verify:short-video-management', 'verify:imports']],
  [/^src\/modules\/short-videos\/download-manager\/manager_core\/http_api\.py$/, ['verify:douyin-manager', 'verify:short-video-follow-sync', 'verify:short-video-management', 'verify:imports']],
  [/^src\/modules\/short-videos\/download-manager\/manager_core\/follow_sync\.py$/, ['verify:douyin-manager', 'verify:short-video-follow-sync', 'verify:imports']],
  [/^src\/modules\/short-videos\/download-manager\/manager_core\/extraction\.py$/, ['verify:douyin-manager', 'verify:short-video-management', 'verify:imports']],
  [/^src\/modules\/short-videos\/download-manager\/(?:manager_core\/library_sync\.py|tests\/test_manager_library_sync\.py)$/, ['verify:douyin-manager', 'verify:short-video-sync', 'verify:imports']],
  [/^tests\/verify_download_manager_player_order\.mjs$/, ['verify:download-manager-player-order', 'verify:imports']],
  [/^(src\/modules\/short-videos\/download-manager\/|tests\/verify_douyin_(?:download_manager|manager)_.*\.(?:mjs|ps1)$)/, ['verify:douyin-manager', 'verify:imports']],
  [/^tests\/verify_fanhao_local_marker_updates\.mjs$/, ['verify:fanhao-requests', 'verify:fanhao-favorite-browser', 'verify:imports']],
  [/^tests\/verify_(?:fanhao_requests|fanhao_collection_paging|fanhao_person_delete_refresh|work_sorting|code_prefix_catalog)\.mjs$/, ['verify:fanhao-requests', 'verify:work-sorting', 'verify:code-prefixes', 'verify:imports']],
  [/^tests\/verify_code_prefix_cache_budget\.mjs$/, ['verify:code-prefixes', 'verify:work-cache-budget', 'verify:imports']],
  [/^tests\/verify_code_prefix_cache_recovery\.mjs$/, ['verify:code-prefix-cache-recovery', 'verify:imports']],
  [/^tests\/verify_music_cover_async\.mjs$/, ['verify:music-cover-async', 'verify:imports']],
  [/^tests\/verify_music_facet_cache\.mjs$/, ['verify:music-facet-cache', 'verify:music-scale', 'verify:imports']],
  [/^tests\/verify_music_state_filter\.mjs$/, ['verify:music-state-filter', 'verify:imports']],
  [/^tests\/verify_music_empty_pages\.mjs$/, ['verify:music-empty-pages', 'verify:imports']],
  [/^tests\/verify_music_rescan_worker\.mjs$/, ['verify:music-rescan-worker', 'verify:imports']],
  [/^tests\/verify_music_scale\.mjs$/, ['verify:music-scale', 'verify:imports']],
  [/^tests\/verify_collection_query_reuse\.mjs$/, ['verify:collection-query-cache', 'verify:work-cache-budget', 'verify:imports']],
  [/^tests\/verify_collection_history_window\.mjs$/, ['verify:collection-history-window', 'verify:collection-query-cache', 'verify:imports']],
  [/^tests\/verify_account_recovery\.mjs$/, ['verify:accounts', 'verify:imports']],
  [/^tests\/verify_account_state_revision_read\.mjs$/, ['verify:account-state-revision', 'verify:account-folders', 'verify:imports']],
  [/^src\/modules\/fanhao\/server\/collections\/account-user-state-service\.js$/, ['verify:account-folders', 'verify:imports']],
  [/^tests\/verify_music_lyric_search\.mjs$/, ['verify:music-lyric-search', 'verify:imports']],
  [/^tests\/verify_music_artist_projection\.mjs$/, ['verify:music-artist-projection', 'verify:imports']],
  [/^tests\/verify_music_track_projection\.mjs$/, ['verify:music-track-projection', 'verify:imports']],
  [/^tests\/fixtures\/music-track-projection-(?:store|lyrics)-legacy\.txt$/, ['verify:music-track-projection', 'verify:imports']],
  [/^tests\/verify_music_report_projection\.mjs$/, ['verify:music-report-projection', 'verify:imports']],
  [/^tests\/verify_android_(?:mobile_action_sheet|settings_focus)\.mjs$/, ['verify:android-mobile-sheets', 'verify:imports']],
  [/^tests\/verify_android_module_loading\.mjs$/, ['verify:android-module-loading', 'verify:imports']],
  [/^tests\/verify_android_music_back\.mjs$/, ['verify:android-music', 'verify:imports']],
  [/^tests\/verify_android_bottom_layout(?:_metrics)?\.mjs$/, ['verify:android-bottom-layout', 'verify:imports']],
  [/^tests\/verify_android_gallery_mobile_layout\.mjs$/, ['verify:android-gallery-layout', 'verify:imports']],
  [/^tests\/verify_android_manga_mobile_layout\.mjs$/, ['verify:android-manga-layout', 'verify:imports']],
  [/^tests\/verify_android_manga_detail_rendering\.mjs$/, ['verify:android-manga-detail-rendering', 'verify:imports']],
  [/^tests\/verify_android_novel_mobile_layout\.mjs$/, ['verify:android-novel-layout', 'verify:imports']],
  [/^tests\/(?:serve_android_gallery_navigation_fixture\.mjs|fixtures\/android-gallery-navigation-browser\.(?:html|mjs))$/, ['verify:android-gallery-layout', 'verify:android-bottom-layout', 'verify:android-manga-layout', 'verify:android-novel-layout', 'verify:imports']],
  [/^tests\/verify_android_fanhao_player_(?:requests|lifecycle)\.mjs$/, ['verify:android-fanhao-player', 'verify:imports']],
  [/^tests\/verify_android_work_list_rendering\.mjs$/, ['verify:android-work-list-rendering', 'verify:imports']],
  [/^tests\/verify_android_novel_style_reuse\.mjs$/, ['verify:android-novel-styles', 'verify:imports']],
  [/^tests\/verify_android_novel_mobile_ui\.mjs$/, ['verify:android-novel-ui', 'verify:imports']],
  [/^tests\/verify_android_novel_catalog_filter\.mjs$/, ['verify:android-novel-catalog-filter', 'verify:imports']],
  [/^tests\/verify_android_novel_list_rendering\.mjs$/, ['verify:android-novel-list-rendering', 'verify:imports']],
  [/^tests\/verify_android_short_video_author_rendering\.mjs$/, ['verify:android-short-video-author-rendering', 'verify:imports']],
  [/^tests\/verify_android_novel_(?:source_identity|recovery_storage)\.mjs$/, ['verify:android-novels', 'verify:imports']],
  [/^tests\/(?:verify_native_text_(?:intent_claims|decoding|reads)\.mjs|fixtures\/NativeText(?:IntentClaimsHarness|ReadVerifier)\.java)$/, ['verify:android-novels', 'verify:imports']],
  [/^tests\/verify_android_novel_paging_alignment\.mjs$/, ['verify:android-novel-paging', 'verify:imports']],
  [/^tests\/verify_android_novel_categories\.mjs$/, ['verify:android-novel-categories', 'verify:imports']],
  [/^tests\/verify_android_music_search_filters\.mjs$/, ['verify:android-music-search-filters', 'verify:imports']],
  [/^tests\/verify_work_search_index_retention\.mjs$/, ['verify:work-search-retention', 'verify:imports']],
  [/^tests\/fixtures\/work-search-index-retention-legacy\.txt$/, ['verify:work-search-retention', 'verify:imports']],
  [/^tests\/verify_work_search_postings\.mjs$/, ['verify:work-search-postings', 'verify:imports']],
  [/^tests\/fixtures\/work-search-postings-legacy\.txt$/, ['verify:work-search-postings', 'verify:imports']],
  [/^tests\/verify_work_search_cache_recovery\.mjs$/, ['verify:work-search-cache', 'verify:imports']],
  [/^tests\/fixtures\/(?:work-search-cache-recovery\.mjs|(?:work-search|missing-code-search)-cache-legacy\.txt)$/, ['verify:work-search-cache', 'verify:imports']],
  [/^tests\/verify_music_played_sort\.mjs$/, ['verify:music-scale', 'verify:imports']],
  [/^tests\/verify_music_duration_sort\.mjs$/, ['verify:music-duration-sort', 'verify:music-scale', 'verify:imports']],
  [/^(?:src\/modules\/music\/server\/m3u\.js|tests\/verify_music_m3u\.mjs)$/, ['verify:music-m3u', 'verify:imports']],
  [/^tests\/verify_music_playlist_order\.mjs$/, ['verify:music-playlist-order', 'verify:imports']],
  [/^tests\/verify_music_playlist_create_replay\.mjs$/, ['verify:music-playlist-create-browser', 'verify:imports']],
  [/^tests\/verify_music_metadata_smart_counts\.mjs$/, ['verify:music-smart-counts', 'verify:imports']],
  [/^tests\/verify_person_identity_statement_reuse\.mjs$/, ['verify:person-identity-statements', 'verify:imports']],
  [/^tests\/verify_music_(?:summary_reuse|active_catalogue)\.mjs$/, ['verify:music-summary-cache', 'verify:music-scale', 'verify:imports']],
  [/^tests\/verify_studio_cache_dependencies\.mjs$/, ['verify:studio-cache', 'verify:fanhao', 'verify:imports']],
  [/^tests\/verify_android_music_list_rendering\.mjs$/, ['verify:android-music-rendering', 'verify:android-music', 'verify:imports']],
  [/^tests\/verify_android_music_fullscreen_rendering\.mjs$/, ['verify:android-music-fullscreen-rendering', 'verify:imports']],
  [/^tests\/verify_android_music_queue_rendering\.mjs$/, ['verify:android-music-queue', 'verify:android-music-playlists', 'verify:imports']],
  [/^tests\/verify_android_music(?:_catalogue|_playback|_transition|_history|_playlist)?_requests\.mjs$/, ['verify:android-music', 'verify:android-music-rendering', 'verify:imports']],
  [/^tests\/verify_android_account_folders\.mjs$/, ['verify:account-folders', 'verify:imports']],
  [/^tests\/verify_android_system_control\.mjs$/, ['verify:android-system-control', 'verify:imports']],
  [/^tests\/verify_android_media_(?:episode_navigation|play_intent|progress_refresh)\.mjs$/, ['verify:android-media', 'verify:imports']],
  [/^tests\/verify_android_media_viewer\.mjs$/, ['verify:android-media-viewer', 'verify:imports']],
  [/^tests\/verify_android_info_preview\.mjs$/, ['verify:android-info-preview', 'verify:imports']],
  [/^tests\/verify_android_storage_metrics\.mjs$/, ['verify:android-storage-metrics', 'verify:imports']],
  [/^tests\/verify_android_photo_categories\.mjs$/, ['verify:android-photo-categories', 'verify:imports']],
  [/^tests\/verify_android_fanhao_(?:search_suggestions|return_range|browse)\.mjs$/, ['verify:android-fanhao-suggestions', 'verify:imports']],
  [/^tests\/(?:verify_android_photo_viewer_requests\.mjs|fixtures\/android-photo-viewer-requests-before-fix\.json)$/, ['verify:android-photo-viewer', 'verify:imports']],
  [/^tests\/(?:verify_android_manga_task_requests\.mjs|fixtures\/android-manga-(?:task-ownership|delete-navigation)-before-fix\.json)$/, ['verify:android-manga-tasks', 'verify:imports']],
  [/^tests\/verify_music_progress_(?:writer|clients|order)\.mjs$/, ['verify:music-progress', 'verify:imports']],
  [/^tests\/verify_music_progress_requests\.mjs$/, ['verify:music-progress-browser', 'verify:music-progress', 'verify:imports']],
  [/^tests\/verify_manga_lookup_performance\.mjs$/, ['verify:manga-lookup', 'verify:manga', 'verify:imports']],
  [/^tests\/fixtures\/manga-collector-schema\.mjs$/, ['verify:manga-download', 'verify:manga-lookup', 'verify:manga-list-worker', 'verify:image-query', 'verify:imports']],
  [/^tests\/verify_manga_list_worker\.mjs$/, ['verify:manga-list-worker', 'verify:imports']],
  [/^tests\/verify_manga_metadata_file_cache\.mjs$/, ['verify:manga-metadata-cache', 'verify:manga', 'verify:imports']],
  [/^tests\/(?:verify_manga_comic_statement_cache\.mjs|fixtures\/manga-comic-reader-before-cache\.txt)$/, ['verify:manga-comic-statements', 'verify:manga-summary-reads', 'verify:imports']],
  [/^tests\/verify_manga_summary_read_budget\.mjs$/, ['verify:manga-summary-reads', 'verify:manga', 'verify:imports']],
  [/^tests\/verify_manga_detail_first_images\.mjs$/, ['verify:manga-detail-first-images', 'verify:manga', 'verify:imports']],
  [/^tests\/verify_manga_cold_entry\.mjs$/, ['verify:manga-cold-entry', 'verify:imports']],
  [/^tests\/verify_manga_download_metadata\.mjs$/, ['verify:manga-download', 'verify:imports']],
  [/^tests\/verify_manga_image_dimensions\.mjs$/, ['verify:manga-image-dimensions', 'verify:imports']],
  [/^tests\/verify_(?:manga_file_streams|stored_zip_stream_lifecycle)\.mjs$/, ['verify:manga-streams', 'verify:imports']],
  [/^tests\/verify_android_update_streams\.mjs$/, ['verify:android-update-streams', 'verify:file-streams', 'verify:imports']],
  [/^tests\/verify_music_playback_lifecycle\.mjs$/, ['verify:music-playback', 'verify:imports']],
  [/^tests\/verify_music_playback_recovery\.mjs$/, ['verify:music-playback-recovery-browser', 'verify:imports']],
  [/^tests\/verify_music_request_ownership\.mjs$/, ['verify:music-requests', 'verify:imports']],
  [/^tests\/verify_music_search_deduplication\.mjs$/, ['verify:music-search-dedup-browser', 'verify:imports']],
  [/^tests\/verify_music_reader_requests\.mjs$/, ['verify:music-reader-browser', 'verify:music-search-dedup-browser', 'verify:music-lyric-find-browser', 'verify:music-queue-context-browser', 'verify:music-queue-move-browser', 'verify:music-queue-search-browser', 'verify:music-rating-browser', 'verify:music-search-suggestions-browser', 'verify:music-playlist-dialog-browser', 'verify:music-volume-browser', 'verify:music-browse-navigation-browser', 'verify:music-library-recovery-browser', 'verify:music-track-context-browser', 'verify:music-requests', 'verify:music-sort-keyboard-browser', 'verify:music-drawer-navigation-browser', 'verify:music-compact-rows-browser', 'verify:music-alphabet-browser', 'verify:music-load-more-keyboard-browser', 'verify:imports']],
  [/^tests\/verify_music_queue_context\.mjs$/, ['verify:music-queue-context-browser', 'verify:imports']],
  [/^tests\/verify_music_queue_move_performance\.mjs$/, ['verify:music-queue-move-browser', 'verify:imports']],
  [/^tests\/verify_music_queue_search\.mjs$/, ['verify:music-queue-search-browser', 'verify:imports']],
  [/^tests\/verify_music_rating_writes\.mjs$/, ['verify:music-rating-browser', 'verify:imports']],
  [/^tests\/verify_music_search_suggestions\.mjs$/, ['verify:music-search-suggestions-browser', 'verify:imports']],
  [/^tests\/verify_music_playlist_dialog_keyboard\.mjs$/, ['verify:music-playlist-dialog-browser', 'verify:imports']],
  [/^tests\/verify_music_volume_controls\.mjs$/, ['verify:music-volume-browser', 'verify:imports']],
  [/^tests\/verify_music_browse_navigation\.mjs$/, ['verify:music-browse-navigation-browser', 'verify:imports']],
  [/^tests\/verify_music_library_recovery\.mjs$/, ['verify:music-library-recovery-browser', 'verify:imports']],
  [/^tests\/verify_music_track_context\.mjs$/, ['verify:music-track-context-browser', 'verify:imports']],
  [/^tests\/verify_music_lyric_find\.mjs$/, ['verify:music-lyric-find-browser', 'verify:imports']],
  [/^tests\/verify_browser_behavior\.mjs$/, ['verify:web-browser-behavior', 'verify:browser-behavior', 'verify:imports']],
  [/^tests\/verify_web_bootstrap_recovery\.mjs$/, ['verify:web-bootstrap-browser', 'verify:imports']],
  [/^tests\/verify_gallery_search_focus\.mjs$/, ['verify:gallery-search-focus', 'verify:imports']],
  [/^tests\/verify_gallery_image_retry\.mjs$/, ['verify:gallery-image-retry', 'verify:imports']],
  [/^tests\/verify_gallery_search_input\.mjs$/, ['verify:gallery-search-input', 'verify:imports']],
  [/^tests\/verify_gallery_control_construction\.mjs$/, ['verify:gallery-control-construction', 'verify:imports']],
  [/^tests\/verify_gallery_page_jump\.mjs$/, ['verify:gallery-page-jump', 'verify:imports']],
  [/^tests\/verify_gallery_reader_width\.mjs$/, ['verify:gallery-reader-width', 'verify:imports']],
  [/^tests\/verify_gallery_visible_loading\.mjs$/, ['verify:gallery-visible-loading', 'verify:imports']],
  [/^tests\/verify_gallery_reader_progress\.mjs$/, ['verify:gallery-reader-progress', 'verify:imports']],
  [/^tests\/verify_gallery_image_pan\.mjs$/, ['verify:gallery-image-pan', 'verify:imports']],
  [/^tests\/verify_gallery_fullscreen\.mjs$/, ['verify:gallery-fullscreen-browser', 'verify:imports']],
  [/^tests\/verify_gallery_catalog_recovery\.mjs$/, ['verify:gallery-catalog-recovery-browser', 'verify:imports']],
  [/^tests\/verify_gallery_summary_recovery\.mjs$/, ['verify:gallery-summary-recovery-browser', 'verify:imports']],
  [/^tests\/verify_gallery_list_return\.mjs$/, ['verify:gallery-list-return', 'verify:imports']],
  [/^src\/platform\/server\/stored-zip-stream\.js$/, ['verify:manga-streams', 'verify:manga-download', 'verify:imports']],
  [/^tests\/verify_web_player_lifecycle\.mjs$/, ['verify:web-player-browser', 'verify:web-player-plyr', 'verify:web-player-time-links', 'verify:web-player-file-list', 'verify:web-player-adjacent-files', 'verify:imports']],
  [/^tests\/verify_web_player_plyr\.mjs$/, ['verify:web-player-plyr', 'verify:imports']],
  [/^tests\/verify_web_player_time_links\.mjs$/, ['verify:web-player-time-links', 'verify:imports']],
  [/^tests\/verify_web_player_file_list\.mjs$/, ['verify:web-player-file-list', 'verify:imports']],
  [/^tests\/verify_photo_pager_keyboard\.mjs$/, ['verify:photo-pager-keyboard', 'verify:imports']],
  [/^tests\/verify_photo_catalog_(?:source|matching|store|intake|seed|browser)\.mjs$/, ['verify:photo-catalog', 'verify:imports']],
  [/^(?:tests\/verify_photo_analysis_browser\.mjs|public\/modules\/photos\/analysis\/)/, ['verify:photo-analysis-browser', 'verify:imports']],
  [/^tests\/verify_manga_image_layout\.mjs$/, ['verify:manga-image-layout', 'verify:imports']],
  [/^tests\/verify_manga_image_retry\.mjs$/, ['verify:manga-image-retry', 'verify:imports']],
  [/^tests\/verify_manga_chapter_navigation\.mjs$/, ['verify:manga-chapter-navigation', 'verify:imports']],
  [/^tests\/verify_manga_library_input\.mjs$/, ['verify:manga-library-input-browser', 'verify:imports']],
  [/^tests\/verify_manga_library_cards\.mjs$/, ['verify:manga-library-cards-browser', 'verify:imports']],
  [/^tests\/verify_manga_library_covers\.mjs$/, ['verify:manga-library-covers-browser', 'verify:imports']],
  [/^tests\/verify_manga_fit_position\.mjs$/, ['verify:manga-fit-position-browser', 'verify:imports']],
  [/^tests\/verify_manga_reader_position\.mjs$/, ['verify:manga-reader-position', 'verify:imports']],
  [/^tests\/verify_manga_page_navigation\.mjs$/, ['verify:manga-page-navigation-browser', 'verify:imports']],
  [/^tests\/verify_manga_directory_return\.mjs$/, ['verify:manga-directory-return-browser', 'verify:imports']],
  [/^tests\/verify_manga_directory_search\.mjs$/, ['verify:manga-directory-search-browser', 'verify:imports']],
  // The reader picker and the detail directory share chapter query normalization.
  [/^public\/modules\/photos\/manga-chapter-picker\.js$/, [
    'command:node tests/verify_manga_reader_requests.mjs "--case=reader chapter picker:"',
    'verify:manga-directory-search-browser', 'verify:imports',
  ]],
  [/^public\/modules\/photos\/manga\.css$/, ['verify:image-library', 'verify:gallery-db', 'verify:archive-images', 'verify:photo-reader', 'verify:photo-search', 'verify:manga-reader-browser', 'verify:manga-image-layout', 'verify:manga-image-retry', 'verify:manga-reader-position', 'verify:manga-page-navigation-browser', 'verify:manga-directory-return-browser', 'verify:manga-directory-search-browser', 'verify:manga-library-cards-browser', 'verify:manga-library-covers-browser', 'verify:manga-fit-position-browser', 'verify:imports']],
  [/^tests\/verify_novel_navigation_recovery\.mjs$/, ['verify:novel-navigation-recovery', 'verify:imports']],
  [/^tests\/verify_novel_reader_panels\.mjs$/, ['verify:novel-reader-panels', 'verify:imports']],
  [/^tests\/verify_novel_reader_position\.mjs$/, ['verify:novel-reader-position', 'verify:imports']],
  [/^tests\/verify_novel_ranking_recovery\.mjs$/, ['verify:novel-ranking-recovery', 'verify:imports']],
  [/^tests\/verify_novel_book_mutation\.mjs$/, ['verify:novel-book-mutation', 'verify:imports']],
  [/^tests\/verify_novel_reader_keyboard\.mjs$/, ['verify:novel-reader-keyboard', 'verify:imports']],
  [/^tests\/verify_novel_list_return\.mjs$/, ['verify:novel-list-return-browser', 'verify:imports']],
  [/^tests\/verify_novel_reader_fullscreen\.mjs$/, ['verify:novel-reader-fullscreen', 'verify:imports']],
  [/^tests\/verify_novel_upload_encoding\.mjs$/, ['verify:novel-upload-encoding', 'verify:imports']],
  [/^tests\/verify_novel_book_recovery\.mjs$/, ['verify:novel-book-recovery-browser', 'verify:imports']],
  [/^tests\/verify_novel_bookmarks\.mjs$/, ['verify:novel-bookmarks-browser', 'verify:imports']],
  [/^tests\/verify_novel_author_browser\.mjs$/, ['verify:novel-author-browser', 'verify:imports']],
  [/^public\/modules\/novels\/author-browser\.js$/, ['verify:novels', 'verify:novel-summary-cache', 'verify:novel-author-browser', 'verify:novel-reader', 'verify:imports']],
  [/^public\/modules\/novels\/(?:bookmarks|bookmark-shelf)\.js$/, ['verify:novels', 'verify:novel-summary-cache', 'verify:novel-bookmarks-browser', 'verify:novel-reader-browser', 'verify:novel-reader', 'verify:imports']],
  [/^public\/modules\/novels\/(?:chapter-search|book-text-search|read-later)\.js$/, ['verify:novel-reader-browser', 'verify:novel-reader', 'verify:imports']],
  [/^public\/modules\/novels\/reader-fullscreen\.js$/, ['verify:novels', 'verify:novel-summary-cache', 'verify:novel-reader-fullscreen', 'verify:novel-reader', 'verify:imports']],
  [/^public\/modules\/novels\/list-return\.js$/, ['verify:novels', 'verify:novel-summary-cache', 'verify:novel-list-return-browser', 'verify:novel-reader-browser', 'verify:imports']],
  [/^tests\/verify_fanhao_(?:favorite_updates|bulk_selection)\.mjs$/, ['verify:fanhao-favorite-browser', 'verify:imports']],
  [/^tests\/verify_fanhao_collection_recovery\.mjs$/, ['verify:fanhao-collection-recovery-browser', 'verify:imports']],
  [/^tests\/verify_fanhao_startup_recovery\.mjs$/, ['verify:fanhao-startup-recovery-browser', 'verify:imports']],
  [/^tests\/verify_music_alphabet_browsing\.mjs$/, ['verify:music-alphabet-browser', 'verify:imports']],
  [/^tests\/verify_manga_add_draft\.mjs$/, ['verify:manga-add-draft-browser', 'verify:imports']],
  [/^tests\/verify_fanhao_people_index_snapshot\.mjs$/, ['verify:fanhao-people-index-browser', 'verify:imports']],
  [/^tests\/verify_music_compact_rows\.mjs$/, ['verify:music-compact-rows-browser', 'verify:imports']],
  [/^tests\/verify_gallery_range_metadata\.mjs$/, ['verify:gallery-range-metadata-browser', 'verify:imports']],
  [/^tests\/verify_novel_import_navigation\.mjs$/, ['verify:novel-import-navigation-browser', 'verify:imports']],
  [/^tests\/verify_web_player_adjacent_files\.mjs$/, ['verify:web-player-adjacent-files', 'verify:imports']],
  [/^tests\/verify_gallery_zoom_anchor\.mjs$/, ['verify:gallery-zoom-anchor-browser', 'verify:imports']],
  [/^tests\/verify_music_drawer_navigation\.mjs$/, ['verify:music-drawer-navigation-browser', 'verify:imports']],
  [/^tests\/verify_novel_adjacent_navigation\.mjs$/, ['verify:novel-adjacent-navigation-browser', 'verify:imports']],
  [/^tests\/verify_fanhao_prefix_search\.mjs$/, ['verify:fanhao-prefix-search-browser', 'verify:imports']],
  [/^tests\/verify_gallery_keyboard_pan\.mjs$/, ['verify:gallery-keyboard-pan-browser', 'verify:imports']],
  [/^tests\/verify_music_sort_keyboard\.mjs$/, ['verify:music-sort-keyboard-browser', 'verify:imports']],
  [/^tests\/verify_music_load_more_keyboard\.mjs$/, ['verify:music-load-more-keyboard-browser', 'verify:imports']],
  [/^tests\/verify_novel_lan_http\.mjs$/, ['verify:novel-lan-http-browser', 'verify:imports']],
  [/^tests\/verify_fanhao_sort_controls\.mjs$/, ['verify:fanhao-sort-controls-browser', 'verify:imports']],
  [/^public\/modules\/fanhao\/people-page\.js$/, ['verify:fanhao', 'verify:person-work-associations', 'verify:person-identity', 'verify:work-move-jobs', 'verify:fanhao-requests-browser', 'verify:works-performance', 'verify:fanhao-sort-controls-browser', 'verify:fanhao-people-index-browser', 'verify:person-shortcuts-browser', 'verify:imports']],
  [/^public\/modules\/fanhao\/code-prefix-page\.js$/, ['verify:fanhao', 'verify:person-work-associations', 'verify:person-identity', 'verify:work-move-jobs', 'verify:fanhao-requests-browser', 'verify:works-performance', 'verify:fanhao-requests', 'verify:fanhao-startup-recovery-browser', 'verify:fanhao-prefix-search-browser', 'verify:imports']],
  [/^public\/modules\/fanhao\/(?:features\/works\/work-actions|features\/collections\/collection-page)\.js$/, ['verify:fanhao', 'verify:person-work-associations', 'verify:person-identity', 'verify:work-move-jobs', 'verify:fanhao-requests-browser', 'verify:works-performance', 'verify:fanhao-favorite-browser', 'verify:fanhao-collection-recovery-browser', 'verify:fanhao-sort-controls-browser', 'verify:imports']],
  [/^public\/modules\/fanhao\/styles\.css$/, ['verify:fanhao', 'verify:person-work-associations', 'verify:person-identity', 'verify:work-move-jobs', 'verify:fanhao-requests-browser', 'verify:works-performance', 'verify:fanhao-favorite-browser', 'verify:fanhao-collection-recovery-browser', 'verify:fanhao-startup-recovery-browser', 'verify:fanhao-sort-controls-browser', 'verify:fanhao-prefix-search-browser', 'verify:imports']],
  [/^public\/modules\/fanhao\/features\/works\/work-page-state\.js$/, ['verify:fanhao-requests', 'verify:fanhao-requests-browser', 'verify:work-sorting', 'verify:imports']],
  [/^public\/modules\/fanhao\/search-recovery\.js$/, ['verify:fanhao-requests', 'verify:fanhao-requests-browser', 'verify:fanhao-collection-recovery-browser', 'verify:fanhao-startup-recovery-browser', 'verify:imports']],
  [/^tests\/verify_novel_search_input\.mjs$/, ['verify:novel-search-input', 'verify:imports']],
  [/^tests\/verify_person_profile_lifecycle\.mjs$/, ['verify:person-profile-browser', 'verify:imports']],
  [/^public\/modules\/fanhao\/person-profile\.js$/, ['verify:person-organization', 'verify:person-profile-browser', 'verify:person-shortcuts-browser', 'verify:imports']],
  [/^public\/modules\/fanhao\/lazy-person-profile\.js$/, ['verify:fanhao', 'verify:person-work-associations', 'verify:person-identity', 'verify:work-move-jobs', 'verify:fanhao-requests-browser', 'verify:works-performance', 'verify:person-profile-browser', 'verify:imports']],
  [/^tests\/verify_novel_catalog\.mjs$/, ['verify:novel-catalog', 'verify:imports']],
  [/^public\/modules\/novels\/(?:styles|reader-refinements)\.css$/, ['verify:novel-catalog', 'verify:novel-navigation-recovery', 'verify:novel-reader-panels', 'verify:novel-reader-position', 'verify:novel-ranking-recovery', 'verify:novel-book-mutation', 'verify:novel-reader-keyboard', 'verify:novel-list-return-browser', 'verify:novel-reader-fullscreen', 'verify:novel-book-recovery-browser', 'verify:novel-bookmarks-browser', 'verify:novel-author-browser', 'verify:novel-search-input', 'verify:novel-reader-browser', 'verify:imports']],
  [/^tests\/verify_novel_reader_requests\.mjs$/, ['verify:novel-reader-browser', 'verify:novel-reader-position', 'verify:novel-ranking-recovery', 'verify:novel-book-mutation', 'verify:novel-reader-keyboard', 'verify:novel-list-return-browser', 'verify:novel-reader-fullscreen', 'verify:novel-upload-encoding', 'verify:novel-book-recovery-browser', 'verify:novel-bookmarks-browser', 'verify:novel-author-browser', 'verify:novel-search-input', 'verify:novel-reader', 'verify:novel-lan-http-browser', 'verify:novel-adjacent-navigation-browser', 'verify:novel-import-navigation-browser', 'verify:imports']],
  [/^tests\/verify_novel_collection_refresh\.mjs$/, ['verify:novel-collection-refresh', 'verify:imports']],
  [/^tests\/verify_novel_progress_(?:writer|order)\.mjs$/, ['verify:novel-progress', 'verify:imports']],
  [/^tests\/verify_novel_progress_requests\.mjs$/, ['verify:novel-progress-browser', 'verify:novel-progress', 'verify:novel-lan-http-browser', 'verify:imports']],
  [/^tests\/verify_web_novel_chapter_identity\.mjs$/, ['verify:novel-reader', 'verify:imports']],
  [/^public\/modules\/novels\/progress-writer\.js$/, ['verify:novel-progress', 'verify:novel-progress-browser', 'verify:novel-reader', 'verify:novel-reader-browser', 'verify:imports']],
  [/^public\/modules\/novels\/(?:novel-page|collection-admin)\.js$/, ['verify:novel-collection-refresh', 'verify:novel-catalog', 'verify:novel-navigation-recovery', 'verify:novel-reader-panels', 'verify:novel-reader-position', 'verify:novel-ranking-recovery', 'verify:novel-book-mutation', 'verify:novel-reader-keyboard', 'verify:novel-list-return-browser', 'verify:novel-reader-fullscreen', 'verify:novel-upload-encoding', 'verify:novel-book-recovery-browser', 'verify:novel-bookmarks-browser', 'verify:novel-author-browser', 'verify:novel-search-input', 'verify:novel-reader-browser', 'verify:novel-reader', 'verify:novel-progress', 'verify:novel-progress-browser', 'verify:browser-behavior', 'verify:novel-lan-http-browser', 'verify:novel-adjacent-navigation-browser', 'verify:novel-import-navigation-browser', 'verify:imports']],
  [/^tests\/verify_manga_reader_requests\.mjs$/, ['verify:manga-reader-browser', 'verify:manga-chapter-navigation', 'verify:manga-library-input-browser', 'verify:manga-reader-position', 'verify:manga-page-navigation-browser', 'verify:manga', 'verify:manga-add-draft-browser', 'verify:manga-directory-return-browser', 'verify:manga-directory-search-browser', 'verify:manga-library-cards-browser', 'verify:manga-library-covers-browser', 'verify:manga-fit-position-browser', 'verify:imports']],
  [/^public\/modules\/photos\/manga-page\.js$/, ['verify:manga-reader-browser', 'verify:manga-image-layout', 'verify:manga-image-retry', 'verify:manga-chapter-navigation', 'verify:manga-library-input-browser', 'verify:manga-reader-position', 'verify:manga-page-navigation-browser', 'verify:manga', 'verify:manga-add-draft-browser', 'verify:manga-directory-return-browser', 'verify:manga-directory-search-browser', 'verify:manga-library-cards-browser', 'verify:manga-library-covers-browser', 'verify:manga-fit-position-browser', 'verify:imports']],
  [/^public\/js\/read-focus\.js$/, ['verify:fanhao-requests', 'verify:fanhao-requests-browser', 'verify:fanhao-collection-recovery-browser', 'verify:fanhao-startup-recovery-browser', 'verify:novel-reader-browser', 'verify:gallery-rendering', 'verify:photo-reader-browser', 'verify:imports']],
  [/^public\/js\/read-timeout\.js$/, ['verify:fanhao-requests', 'verify:fanhao-collection-recovery-browser', 'verify:fanhao-startup-recovery-browser', 'verify:web-player-browser', 'verify:music-requests', 'verify:music-reader-browser', 'verify:music-playlist-create-browser', 'verify:novel-reader-browser', 'verify:novel-reader', 'verify:photo-reader-browser', 'verify:manga-reader-browser', 'verify:imports']],
  [/^public\/modules\/music\/api\.js$/, ['verify:music-requests', 'verify:music-progress', 'verify:music-progress-browser', 'verify:music-rescan-worker', 'verify:music-scale', 'verify:music-reader-browser', 'verify:music-playlist-create-browser', 'verify:imports']],
  [/^public\/modules\/music\/(?:music-progress-writer|progress-session)\.js$/, ['verify:music-progress', 'verify:music-progress-browser', 'verify:music-rescan-worker', 'verify:music-scale', 'verify:imports']],
  [/^public\/modules\/music\/views\/lyric-finder\.js$/, ['verify:music-lyric-find-browser', 'verify:music-reader-browser', 'verify:music-progress-browser', 'verify:imports']],
  [/^public\/modules\/music\/(?:music-page|views\/components)\.js$/, ['verify:music-reader-browser', 'verify:music-lyric-find-browser', 'verify:music-queue-context-browser', 'verify:music-queue-move-browser', 'verify:music-queue-search-browser', 'verify:music-rating-browser', 'verify:music-search-suggestions-browser', 'verify:music-playlist-dialog-browser', 'verify:music-volume-browser', 'verify:music-browse-navigation-browser', 'verify:music-library-recovery-browser', 'verify:music-track-context-browser', 'verify:music-requests', 'verify:music-playback', 'verify:music-playback-recovery-browser', 'verify:music-progress', 'verify:music-progress-browser', 'verify:browser-behavior', 'verify:music-sort-keyboard-browser', 'verify:music-drawer-navigation-browser', 'verify:music-alphabet-browser', 'verify:music-load-more-keyboard-browser', 'verify:imports']],
  [/^public\/modules\/music\/styles\/player\.css$/, ['verify:music-reader-browser', 'verify:music-lyric-find-browser', 'verify:music-queue-context-browser', 'verify:music-queue-move-browser', 'verify:music-queue-search-browser', 'verify:music-rating-browser', 'verify:music-volume-browser', 'verify:music-track-context-browser', 'verify:music-playback-recovery-browser', 'verify:imports']],
  [/^public\/modules\/music\/styles\/responsive\.css$/, ['verify:music-rescan-worker', 'verify:music-scale', 'verify:music-facet-cache', 'verify:music-summary-cache', 'verify:music-progress', 'verify:music-cover-async', 'verify:music-reader-browser', 'verify:music-queue-search-browser', 'verify:music-compact-rows-browser', 'verify:music-alphabet-browser', 'verify:music-load-more-keyboard-browser', 'verify:imports']],
  [/^public\/modules\/music\/styles\/library\.css$/, ['verify:music-rescan-worker', 'verify:music-scale', 'verify:music-facet-cache', 'verify:music-summary-cache', 'verify:music-progress', 'verify:music-cover-async', 'verify:music-reader-browser', 'verify:music-library-recovery-browser', 'verify:music-alphabet-browser', 'verify:music-load-more-keyboard-browser', 'verify:imports']],
  [/^public\/modules\/music\/actions\.js$/, ['verify:music-requests', 'verify:music-browse-navigation-browser', 'verify:music-library-recovery-browser', 'verify:music-track-context-browser', 'verify:music-reader-browser', 'verify:music-search-dedup-browser', 'verify:music-queue-context-browser', 'verify:music-queue-move-browser', 'verify:music-queue-search-browser', 'verify:music-rating-browser', 'verify:music-playback', 'verify:music-playback-recovery-browser', 'verify:music-progress', 'verify:music-progress-browser', 'verify:browser-behavior', 'verify:imports']],
  [/^public\/modules\/music\/format\.js$/, ['verify:music-rescan-worker', 'verify:music-scale', 'verify:music-facet-cache', 'verify:music-summary-cache', 'verify:music-progress', 'verify:music-cover-async', 'verify:music-reader-browser', 'verify:music-search-dedup-browser', 'verify:imports']],
  [/^public\/modules\/music\/player\/engine\.js$/, ['verify:music-playback', 'verify:music-playback-recovery-browser', 'verify:music-reader-browser', 'verify:music-progress', 'verify:music-progress-browser', 'verify:browser-behavior', 'verify:imports']],
  [/^tests\/verify_work_cover_async\.mjs$/, ['verify:work-cover-async', 'verify:imports']],
  [/^src\/modules\/fanhao\/server\/works\/manual-cover-state-service\.js$/, ['verify:work-cover-async', 'verify:core-images', 'verify:mutation-auth', 'verify:imports']],
  [/^tests\/verify_gallery_cover_async\.mjs$/, ['verify:gallery-cover-async', 'verify:imports']],
  [/^tests\/(?:verify_image_query_correctness|diagnose_image_query_cpu)\.mjs$/, ['verify:image-query', 'verify:imports']],
  [/^tests\/verify_movie_cold_projection\.mjs$/, ['verify:movie-cold-projection', 'verify:image-query', 'verify:imports']],
  [/^tests\/fixtures\/image-library-legacy-source-adapter\.mjs$/, ['verify:image-library', 'verify:imports']],
  [/^tests\/verify_photo_(?:library_store|shelf_collections)\.mjs$/, ['verify:image-library', 'verify:imports']],
  [/^tests\/verify_image_query_cache\.mjs$/, ['verify:image-query-cache', 'verify:image-query', 'verify:imports']],
  [/^tests\/verify_western_image_query_cache\.mjs$/, ['verify:western-query-cache', 'verify:image-query', 'verify:imports']],
  [/^tests\/verify_photo_query_cache\.mjs$/, ['verify:photo-query-cache', 'verify:image-query', 'verify:imports']],
  [/^tests\/verify_video_probe_(?:cache|lifecycle)\.mjs$/, ['verify:video-probe-cache', 'verify:imports']],
  [/^tests\/verify_video_probe_cache_recovery\.mjs$/, ['verify:video-probe-cache-recovery', 'verify:imports']],
  [/^tests\/verify_(?:media_blob_worker|remote_image_lifecycle)\.mjs$/, ['verify:media-images', 'verify:imports']],
  [/^tests\/verify_media_stream_lifecycle\.mjs$/, ['verify:media-streams', 'verify:imports']],
  [/^tests\/(?:verify_web_gallery_requests|diagnose_web_gallery_navigation)\.mjs$/, ['verify:photo-reader-browser', 'verify:gallery-image-retry', 'verify:gallery-page-jump', 'verify:gallery-reader-width', 'verify:gallery-visible-loading', 'verify:gallery-image-pan', 'verify:gallery-fullscreen-browser', 'verify:gallery-catalog-recovery-browser', 'verify:gallery-summary-recovery-browser', 'verify:photo-reader', 'verify:gallery-keyboard-pan-browser', 'verify:gallery-zoom-anchor-browser', 'verify:gallery-range-metadata-browser', 'verify:imports']],
  [/^public\/modules\/media\/watchlist\.js$/, ['verify:photo-reader-browser', 'verify:imports']],
  [/^tests\/(?:verify_archive_(?:image_service|reader_lifecycle)\.mjs|fixtures\/archive_image_helper_fixture\.mjs)$/, ['verify:archive-images', 'verify:gallery-db', 'verify:imports']],
  [/^tests\/verify_archive_list_authority\.mjs$/, ['verify:archive-list-authority', 'verify:gallery-db', 'verify:imports']],
  [/^tests\/verify_gallery_list_rendering\.mjs$/, ['verify:gallery-rendering', 'verify:gallery-control-construction', 'verify:gallery-search-input', 'verify:gallery-list-return', 'verify:photo-reader-browser', 'verify:imports']],
  [/^tests\/verify_android_channel_rendering\.mjs$/, ['verify:android-channel-rendering', 'verify:photo-search', 'verify:imports']],
  [/^tests\/verify_android_channel_paging_mount\.mjs$/, ['verify:android-channel-paging-mount', 'verify:imports']],
  [/^tests\/verify_android_(?:image_cache|cache_stats)\.mjs$/, ['verify:android-cache', 'verify:imports']],
  [/^tests\/fixtures\/image-library-channel-server\.mjs$/, ['verify:image-query', 'verify:image-query-cache', 'verify:gallery-rendering', 'verify:android-channel-rendering', 'verify:imports']],
  [/^tests\/fixtures\/android-gallery-navigation-harness\.mjs$/, ['verify:android-media', 'verify:photo-search', 'verify:imports']],
  [/^public\/modules\/content-index\/(?:catalog|styles)\.css$/, ['verify:gallery-rendering', 'verify:gallery-control-construction', 'verify:gallery-search-input', 'verify:photo-reader', 'verify:photo-reader-browser', 'verify:gallery-image-retry', 'verify:gallery-page-jump', 'verify:gallery-reader-width', 'verify:gallery-visible-loading', 'verify:gallery-image-pan', 'verify:gallery-fullscreen-browser', 'verify:gallery-catalog-recovery-browser', 'verify:gallery-summary-recovery-browser', 'verify:gallery-list-return', 'verify:photo-search', 'verify:web-browser-behavior', 'verify:imports']],
  [/^public\/modules\/content-index\/gallery-(?:page|renderer)\.js$/, ['verify:gallery-rendering', 'verify:gallery-control-construction', 'verify:gallery-search-focus', 'verify:gallery-search-input', 'verify:photo-reader', 'verify:photo-reader-browser', 'verify:photo-pager-keyboard', 'verify:gallery-image-retry', 'verify:gallery-page-jump', 'verify:gallery-reader-width', 'verify:gallery-visible-loading', 'verify:gallery-image-pan', 'verify:gallery-fullscreen-browser', 'verify:gallery-catalog-recovery-browser', 'verify:gallery-summary-recovery-browser', 'verify:gallery-list-return', 'verify:photo-search', 'verify:web-browser-behavior', 'verify:gallery-keyboard-pan-browser', 'verify:gallery-zoom-anchor-browser', 'verify:gallery-range-metadata-browser', 'verify:imports']],
  [/^public\/modules\/content-index\/gallery-image-overview\.js$/, [
    'command:node tests/verify_web_gallery_requests.mjs "--case=photo overview"',
    'command:node tests/verify_web_gallery_requests.mjs "--case=pager slideshow pauses on image"',
    'verify:imports',
  ]],
  [/^public\/(?:js\/standalone-host|standalone-app)\.js$/, ['verify:photo-reader-browser', 'verify:manga-reader-browser', 'verify:music-reader-browser', 'verify:novel-reader-browser', 'verify:photo-reader', 'verify:browser-behavior', 'verify:imports']],
  [/^lib\/cover-frame\.js$/, ['verify:work-cover-async', 'verify:gallery-cover-async', 'verify:image-library', 'verify:short-video-store', 'verify:short-video-runtime', 'verify:imports']],
  [/^tests\/verify_novel_summary_cache\.mjs$/, ['verify:novel-summary-cache', 'verify:imports']],
  [/^tests\/verify_novel_author_index\.mjs$/, ['verify:novel-author-index', 'verify:novel-author-index-migration', 'verify:imports']],
  [/^tests\/verify_novel_author_index_migration\.mjs$/, ['verify:novel-author-index-migration', 'verify:novels', 'verify:imports']],
  [/^tests\/verify_novel_recent_reading\.mjs$/, ['verify:novel-recent-reading', 'verify:novel-summary-cache', 'verify:imports']],
  [/^tests\/verify_novel_reading_page\.mjs$/, ['verify:novel-reading-page', 'verify:novel-summary-cache', 'verify:imports']],
  [/^tests\/verify_novel_empty_pages\.mjs$/, ['verify:novel-empty-pages', 'verify:imports']],
  [/^tests\/verify_media_detail_projection\.mjs$/, ['verify:media-detail-projection', 'verify:imports']],
  [/^tests\/verify_work_info_(?:detail_cache|summary_projection)\.mjs$/, ['verify:work-info-cache', 'verify:imports']],
  [/^tests\/verify_work_info_(?:cache_recovery|derived_cache_recovery|catalog_cache_recovery|prefix_cache_recovery)\.mjs$/, ['verify:work-info-recovery', 'verify:imports']],
  [/^tests\/fixtures\/work-info-cache-recovery\.mjs$/, ['verify:work-info-recovery', 'verify:imports']],
  [/^tests\/verify_person_page_cache_(?:keys|budget)\.mjs$/, ['verify:person-page-cache', 'verify:imports']],
  [/^tests\/verify_work_page_cache_keys\.mjs$/, ['verify:work-page-cache', 'verify:imports']],
  [/^tests\/verify_ranking_cache_recovery\.mjs$/, ['verify:ranking-cache', 'verify:imports']],
  [/^tests\/verify_actor_movie_cache_recovery\.mjs$/, ['verify:actor-movie-cache', 'verify:imports']],
  [/^tests\/verify_actor_movie_info_cache_recovery\.mjs$/, ['verify:actor-movie-info-cache', 'verify:imports']],
  [/^tests\/verify_work_detail_cache\.mjs$/, ['verify:work-detail-cache', 'verify:imports']],
  [/^tests\/verify_work_detail_facet_read\.mjs$/, ['verify:work-detail-facets', 'verify:work-info-cache', 'verify:work-detail-cache', 'verify:imports']],
  [/^tests\/verify_work_facet_tags\.mjs$/, ['verify:work-facet-tags', 'verify:imports']],
  [/^tests\/verify_metadata_parsers\.mjs$/, ['verify:metadata', 'verify:imports']],
  [/^tests\/verify_person_work_associations\.mjs$/, ['verify:person-work-associations', 'verify:imports']],
  [/^lib\/jasna-metadata\.js$/, ['verify:fanhao', 'verify:file-workflows-ui', 'verify:imports']],
  [/^lib\/info-metadata\.js$/, ['verify:metadata', 'verify:work-info-cache', 'verify:work-traits', 'verify:imports']],
  [/^src\/modules\/fanhao\/server\/works\/(?:work-info-service|presenter-service|work-detail-service)\.js$/, ['verify:work-info-cache', 'verify:work-detail-cache', 'verify:fanhao', 'verify:works-performance', 'verify:products', 'verify:imports']],
  [/^src\/modules\/fanhao\/server\/(?:admin\/admin-core-mutation-service|works\/(?:work-info-detail-query|routes-api)|library\/cross-store-outbox-service)\.js$/, [...FANHAO_SCRIPTS, 'verify:products']],
  [/^tests\/(verify_novel_write_worker\.mjs|fixtures\/novel-write-worker-fault\.mjs)$/, ['verify:novel-write-worker', 'verify:imports']],
  [/^tests\/verify_novel_credentials_async\.mjs$/, ['verify:novel-credentials-async', 'verify:imports']],
  [/^tests\/verify_novel_(?:storage|collection|library_identity|chapter_identity)\.mjs$/, ['verify:novels', 'verify:imports']],
  [/^tests\/(verify_novel_collection_worker\.mjs|fixtures\/novel-collection-worker-fault\.mjs)$/, ['verify:novel-collection-worker', 'verify:imports']],
  [/^(?:tests\/verify_novel_reimport_async\.mjs|tests\/verify_novel_text_formatter\.py|tools\/novel_text_formatter\.py)$/, ['verify:novel-reimport-async', 'verify:imports']],
  [/^tools\/rescan_novel_library\.py$/, ['verify:novels', 'verify:novel-summary-cache', 'verify:imports']],
  [/^src\/modules\/novels\/server\/(?:store|routes)\.js$/, ['verify:novels', 'verify:novel-progress', 'verify:novel-progress-browser', 'verify:novel-summary-cache', 'verify:imports']],
  [/^tests\/verify_work_facets\.mjs$/, ['verify:work-facets', 'verify:imports']],
  [/^(?:lib\/work-traits\.js|public\/modules\/fanhao\/browse-traits\.js|tests\/verify_(?:work_traits|work_trait_projection|work_browse_traits|browse_traits_browser)\.mjs)$/, ['verify:work-traits', 'verify:fanhao', 'verify:imports']],
  [/^(?:lib\/studio-marks\.js|public\/assets\/studio-marks\/|tests\/verify_studio_marks\.mjs)/, ['verify:studio-marks', 'verify:studio-cache', 'verify:imports']],
  [/^tests\/(verify_work_cache_budget|diagnose_work_cache_heap)\.mjs$/, ['verify:work-cache-budget', 'verify:work-facets', 'verify:code-prefixes', 'verify:imports']],
  [/^tests\/fixtures\/work-service-copy\.mjs$/, ['verify:work-cache-budget', 'verify:works-performance', 'verify:collection-query-cache', 'verify:imports']],
  [/^tests\/verify_works_cold_performance\.mjs$/, ['verify:works-performance', 'verify:imports']],
  [/^tests\/verify_(?:file_stream_lifecycle|file_server_async|file_server_conditional)\.mjs$/, ['verify:file-streams', 'verify:imports']],
  [/^tests\/verify_short_video_(?:media_representation|startup_cache|transcode_source)\.mjs$/, ['verify:short-video-runtime', 'verify:imports']],
  [/^tests\/verify_native_short_video_(?:recovery|manual_retry|player_callbacks|playback|playback_requests|gallery_continuation|gallery_readiness|gallery_recovery|gallery_image_recovery|gallery_sound|interruption_advance|gallery_rebind|gallery_segment_rebind|seek_rendering|checkpoint|session|screen_awake|first_frame|cover_ownership|frame_loading|bitmap_decode|author_requests|interaction|gestures|audio|overlay_playback|audio_focus|request_lifecycle|prefetch|cache_startup|standby|swipe)\.mjs$/, ['verify:short-video-client', 'verify:imports']],
  [/^tests\/fixtures\/native-gallery-ownership-harness\.mjs$/, ['verify:short-video-client', 'verify:imports']],
  [/^tests\/fixtures\/NativeShortVideo(?:Playback|Checkpoint|Session)Harness\.java$/, ['verify:short-video-client', 'verify:imports']],
  [/^tests\/verify_android_short_video_(?:list_lifecycle|back|suggestions)\.mjs$/, ['verify:short-video-client', 'verify:imports']],
  [/^tests\/verify_short_video_restored_actions\.mjs$/, ['verify:short-video-client', 'verify:imports']],
  [/^tests\/verify_short_video_quality_queries\.mjs$/, ['verify:short-video-quality', 'verify:short-video-store', 'verify:imports']],
  [/^tests\/verify_short_video_store\.mjs$/, ['verify:short-video-store', 'verify:imports']],
  [/^tests\/verify_short_video_collection(?:s|_busy)\.mjs$/, ['verify:short-video-collections', 'verify:imports']],
  [/^tests\/verify_short_video_delete_(?:jobs|idempotency)\.mjs$/, ['verify:short-video-delete-jobs', 'verify:imports']],
  [/^tests\/verify_short_video_(?:client_structure|delete_clients)\.mjs$/, ['verify:short-video-client', 'verify:imports']],
  [/^tests\/verify_short_video_collection_projection\.mjs$/, ['verify:short-video-collection-projection', 'verify:short-video-collections', 'verify:imports']],
  [/^tests\/verify_short_video_collection_rendering\.mjs$/, ['verify:short-video-collection-rendering', 'verify:short-video-playback', 'verify:imports']],
  [/^tests\/verify_web_short_video_author_rendering\.mjs$/, ['verify:short-video-author-rendering', 'verify:short-video-playback', 'verify:imports']],
  [/^tests\/verify_short_video_(?:keyboard|playback_settings|playback_recovery|first_frame|switch|navigation|media_cache|seek|buffered_progress|hold_speed|gestures|wheel|auto_next|watch_resume|watch_queue|gallery_handoff|gallery_metadata|gallery_checkpoint|gallery_loading|author_handoff|playback_attempts|sound_preview|sound_focus|modal_playback|panel_loading|share_lifecycle|author_opening|fullscreen|picture_in_picture|picture_controls|seek_rendering|gallery_frames|progress_loop|caption|reel_metadata|interaction_state|tap_intent|page_lifecycle|adjacent_visibility|gallery_sound|author_disposal|author_lifecycle_async|comments_lifecycle|comments_loading|prewarm_budget|startup_preload|collection_restore|collection_lifecycle|list_lifecycle|delete_playback|transcode_page|transcode_lifecycle|read_request|detail_requests|detail_loading|retry_intent)\.mjs$/, ['verify:short-video-playback', 'verify:imports']],
  [/^tests\/(?:verify_short_video_incremental_sync|fixtures\/short-video-sync-journal)\.mjs$/, ['verify:short-video-sync', 'verify:imports']],
  [/^tests\/verify_short_video_follow_sync\.mjs$/, ['verify:short-video-follow-sync', 'verify:imports']],
  [/^tests\/fixtures\/(?:short_video_manager\.py|short-video-manager\.mjs)$/, ['verify:short-video-follow-sync', 'verify:short-video-management', 'verify:imports']],
  [/^tests\/(?:verify_short_video_management|fixtures\/short-video-media-browser)\.mjs$/, ['verify:short-video-management', 'verify:imports']],
  [/^tests\/(?:verify_short_video_workspace|fixtures\/short-video-workspace)\.mjs$/, ['verify:short-video-workspace', 'verify:imports']],
  [/^tests\/verify_short_video_(?:image_sources|image_lifecycle|product_lifecycle)\.mjs$/, ['verify:short-video-images', 'verify:short-video-store', 'verify:short-video-runtime', 'verify:imports']],
  [/^tests\/verify_(?:actor_avatar_import|actor_profile_atomicity|actor_profile_reservation_guards|core_image_store)\.mjs$/, ['verify:actor-avatar-import', 'verify:core-images', 'verify:imports']],
  [/^src\/modules\/(?:fanhao\/server\/(?:people\/actor-avatar-service|admin\/admin-actor-avatar-service)|system\/server\/admin\/routes)\.js$/, ['verify:actor-avatar-import', 'verify:core-images', 'verify:fanhao', 'verify:settings', 'verify:auth', 'verify:mutation-auth', 'verify:imports']],
  [/^tests\/verify_static_file_lifecycle\.mjs$/, ['verify:static-files', 'verify:auth', 'verify:mutation-auth', 'verify:imports']],
  [/^tests\/verify_(?:module_lifecycle|server_shutdown_lifecycle)\.mjs$/, ['verify:shutdown', 'verify:imports']],
  [/^tests\/(?:verify_product_boundaries|fixtures\/product-process)\.mjs$/, ['verify:products', 'verify:imports']],
  [/^(?:src\/modules\/fanhao\/server\/workflows\/file-workflow-service\.js|tools\/fanhao_file_workflows\.mjs|tests\/verify_file_workflows\.mjs)$/, ['verify:file-workflows', 'verify:imports']],
  [/^src\/modules\/fanhao\/server\/frame-order\//, ['verify:frame-order', 'verify:imports']],
  [/^(?:tools\/check_mp4_frame_order\.mjs|tests\/verify_(?:mp4_frame_order|frame_order_(?:recovered_clock|fractional_lead|zero_tail|clock_recheck|reopen|resume_verified))\.mjs)$/, ['verify:frame-order-codec', 'verify:imports']],
  [/^(?:public\/modules\/fanhao\/frame-order\/|tests\/verify_frame_order_(?:workbench|by_drive|drive_retry|hide_fixed|remove_resolved|history_api|redownload_ui)\.mjs$)/, ['verify:frame-order-workbench', 'verify:imports']],
  [/^src\/modules\/fanhao\/server\/(?:composition|runtime|works\/routes-media)\.js$/, [...FANHAO_SCRIPTS, 'verify:frame-order-workbench']],
  [/^tests\/verify_(?:work_move_jobs|work_move_ops_ui|person_folder_mutations)\.mjs$/, ['verify:work-move-jobs', 'verify:imports']],
  [/^tests\/verify_(?:work_local_delete|fanhao_structure|local_ltx_index)\.mjs$/, ['verify:fanhao', 'verify:imports']],
  [/^src\/modules\/fanhao\/server\/workflows\/media-intake-service\.js$/, [...FANHAO_SCRIPTS, 'verify:file-workflows-ui', 'verify:web-player-browser', 'verify:products']],
  [/^src\/modules\/fanhao\/server\/(?:works\/work-local-mutation-service|workflows\/intake-[^/]+)\.js$/, [...FANHAO_SCRIPTS, 'verify:file-workflows-ui']],
  [/^src\/modules\/fanhao\/server\/workflows\/routes\.js$/, ['verify:file-workflows-ui', 'verify:web-player-browser', 'verify:products', 'verify:imports']],
  [/^tests\/verify_media_intake\.mjs$/, ['verify:file-workflows-ui', 'verify:imports']],
  [/^public\/modules\/fanhao\/file-workflows\/intake\.(?:js|html|css)$/, ['verify:intake-queue-draft-browser', 'verify:file-workflows-ui', 'verify:imports']],
  [/^public\/modules\/fanhao\/file-workflows\//, ['verify:file-workflows-ui', 'verify:imports']],
  [/^(?:src\/fanhao\/module-registry|src\/platform\/server\/server-host)\.js$/, ['verify:modules', 'verify:shutdown', 'verify:products', 'verify:startup', 'verify:imports']],
  [/^src\/platform\/server\/static-files\.js$/, [...HOST_SCRIPTS, 'verify:frame-order-workbench', ...SHORT_VIDEO_MANAGEMENT_CHECKS]],
  [/^(?:src\/platform\/server\/http-app\.js|src\/apps\/short-video-server\.js)$/, HOST_SCRIPTS],
  [/^(?:public\/short-video-app(?:\.min)?\.js|tools\/build_short_video_web\.mjs)$/, ['verify:short-video-build', ...WEB_SHORT_VIDEO_CHECKS, 'verify:web-bootstrap-browser', 'verify:short-video-collection-rendering', 'verify:short-video-author-rendering', 'verify:short-video-playback', ...SHORT_VIDEO_MANAGEMENT_CHECKS, 'verify:imports']],
  [/^public\/modules\/short-videos\/(?:list-cards|short-video-page)\.js$/, [...WEB_SHORT_VIDEO_SCRIPTS, 'verify:short-video-collection-rendering', 'verify:short-video-author-rendering', ...SHORT_VIDEO_MANAGEMENT_CHECKS]],
  [/^public\/modules\/short-videos\/(?:actions-controller|interaction-state)\.js$/, [...WEB_SHORT_VIDEO_SCRIPTS, 'verify:short-video-follow-sync']],
  [/^public\/modules\/short-videos\/manage\/manage\.js$/, [...WEB_SHORT_VIDEO_SCRIPTS, ...SHORT_VIDEO_MANAGEMENT_CHECKS, 'verify:short-video-follow-sync']],
  [/^public\/modules\/short-videos\/(?:manage\/|assets\/|(?:catalog-updates|feed-entry|feed-home|router)\.js$|styles\/home\.css$)/, [...WEB_SHORT_VIDEO_SCRIPTS, ...SHORT_VIDEO_MANAGEMENT_CHECKS]],
  [/^public\/modules\/short-videos\/author-pages\.js$/, [...WEB_SHORT_VIDEO_SCRIPTS, 'verify:short-video-author-rendering']],
  [/^public\/modules\/short-videos\/(?:(?:collections-controller|list-window)\.js|styles\/list\.css)$/, [...WEB_SHORT_VIDEO_SCRIPTS, 'verify:short-video-collection-rendering', 'verify:short-video-workspace']],
  [/^public\/modules\/short-videos\//, WEB_SHORT_VIDEO_SCRIPTS],
  [/^src\/modules\/short-videos\/server\/(?:routes|runtime|store)\.js$/, [...SHORT_VIDEO_SCRIPTS, 'verify:short-video-follow-sync', 'verify:short-video-management']],
  [/^src\/modules\/short-videos\/server\/(?:follow-[^/]+|quality-upgrades|author-delete-service)\.js$/, [...SHORT_VIDEO_SCRIPTS, 'verify:short-video-follow-sync']],
  [/^src\/modules\/short-videos\/server\/management\.js$/, [...SHORT_VIDEO_SCRIPTS, ...SHORT_VIDEO_MANAGEMENT_CHECKS, 'verify:short-video-follow-sync']],
  [/^src\/modules\/short-videos\/server\/douyin-share\.js$/, [...SHORT_VIDEO_SCRIPTS, ...SHORT_VIDEO_MANAGEMENT_CHECKS]],
  [/^src\/modules\/short-videos\/server\/(?:download-lookup|download-manager-sync-service|list-worker)\.js$/, [...SHORT_VIDEO_SCRIPTS, 'verify:short-video-management']],
  [/^src\/modules\/short-videos\//, SHORT_VIDEO_SCRIPTS],
  [/^(src\/modules\/novels\/|public\/modules\/novels\/)/, ['verify:novels', 'verify:novel-summary-cache', 'verify:imports']],
  [/^src\/modules\/music\/server\/(?:routes|schema|store)\.js$/, ['verify:music-rescan-worker', 'verify:music-scale', 'verify:music-facet-cache', 'verify:music-summary-cache', 'verify:music-progress', 'verify:music-cover-async', 'verify:music-playlist-create-browser', 'verify:imports']],
  [/^(src\/modules\/music\/|public\/modules\/music\/)/, ['verify:music-rescan-worker', 'verify:music-scale', 'verify:music-facet-cache', 'verify:music-summary-cache', 'verify:music-progress', 'verify:music-cover-async', 'verify:imports']],
  [/^src\/modules\/photos\/server\/manga-(?:service|database)\.js$/, ['verify:manga', 'verify:manga-lookup', 'verify:image-library', 'verify:gallery-rendering', 'verify:android-channel-rendering', 'verify:imports']],
  [/^src\/modules\/photos\/server\/stored-zip-stream\.js$/, ['verify:manga-streams', 'verify:manga-download', 'verify:imports']],
  [/^src\/modules\/content-index\/server\/(?:image-library(?:-index)?-service|image-query-cache)\.js$/, ['verify:image-library', 'verify:gallery-db', 'verify:archive-images', 'verify:gallery-rendering', 'verify:android-channel-rendering', 'verify:photo-reader', 'verify:photo-search', 'verify:photo-analysis-browser', 'verify:imports']],
  [/^src\/modules\/content-index\/server\/photo-album-number\.js$/, ['verify:image-library', 'verify:gallery-db', 'verify:archive-images', 'verify:photo-reader', 'verify:photo-search', 'verify:photo-analysis-browser', 'verify:imports']],
  [/^(?:src\/modules\/content-index\/server\/image-gallery-db-service|lib\/gallery-metadata-revision)\.js$/, ['verify:image-library', 'verify:gallery-db', 'verify:gallery-cover-async', 'verify:archive-images', 'verify:gallery-rendering', 'verify:android-channel-rendering', 'verify:photo-reader', 'verify:photo-search', 'verify:imports']],
  [/^src\/modules\/media\/server\/gallery-metadata-service\.js$/, ['verify:image-library', 'verify:gallery-cover-async', 'verify:video-playback', 'verify:gallery-rendering', 'verify:android-channel-rendering', 'verify:imports']],
  [/^(src\/modules\/media\/|public\/modules\/media\/)/, ['verify:image-library', 'verify:gallery-cover-async', 'verify:video-playback', 'verify:imports']],
  [/^(src\/modules\/(photos|content-index)\/|public\/modules\/(photos|content-index)\/)/, [
    'verify:image-library', 'verify:gallery-db', 'verify:archive-images', 'verify:photo-reader', 'verify:photo-search', 'verify:imports',
  ]],
  [/^src\/modules\/fanhao\/server\/library\/cache-contracts\.js$/, ['verify:studio-cache', 'verify:fanhao', 'verify:products', 'verify:imports']],
  [/^src\/modules\/fanhao\/server\/library\/table-stamp-query\.js$/, ['verify:studio-cache', 'verify:fanhao', 'verify:imports']],
  [/^src\/modules\/fanhao\/server\/catalog\/studio-service\.js$/, ['verify:studio-cache', 'verify:fanhao', 'verify:imports']],
  [/^src\/modules\/fanhao\/server\/catalog\/code-prefix-service\.js$/, ['verify:studio-cache', 'verify:fanhao', 'verify:clm-catalog', 'verify:imports']],
  [/^src\/modules\/fanhao\/server\/people\/person-organization-service\.js$/, ['verify:person-organization', 'verify:file-workflows-ui', 'verify:imports']],
  [/^(?:public\/modules\/fanhao\/person-(?:profile|organization)\.js|tools\/(?:organize_person_library\.mjs|fetch_person_organization_metadata\.py)|tests\/verify_person_organization.*)$/, ['verify:person-organization', 'verify:imports']],
  [/^(src\/modules\/fanhao\/|public\/modules\/fanhao\/)/, FANHAO_SCRIPTS],
  [/^src\/modules\/system\/server\/android-update\//, [
    'verify:android-release-workflow', 'verify:android-update-streams', 'verify:android-security', 'verify:auth',
    'verify:mutation-auth', 'verify:system-control', 'verify:imports',
  ]],
  [/^(src\/modules\/system\/|public\/modules\/system\/)/, ['verify:system-control', 'verify:settings', 'verify:imports']],
  [/^src\/platform\/server\/file-server\.js$/, [
    'verify:auth', 'verify:mutation-auth', 'verify:image-library', 'verify:video-playback', 'verify:android-update-streams', 'verify:manga-streams',
    'verify:music-scale', 'verify:music-cover-async', 'verify:short-video-images', 'verify:short-video-actions',
    'verify:archive-images', 'verify:products', 'verify:imports',
  ]],
  [/^src\/platform\/server\/(?:media-response-service|local-image-read-queue|remote-image-warm-queue|media-stream-service|media-blob-worker(?:-client)?)\.js$/, [
    'verify:auth', 'verify:mutation-auth', 'verify:image-library', 'verify:video-playback',
    'verify:music-scale', 'verify:music-cover-async', 'verify:short-video-images', 'verify:media-images', 'verify:media-streams', 'verify:cover-cache-status', 'verify:imports',
  ]],
  [/^server\.js$/, ['verify:auth', 'verify:mutation-auth', 'verify:startup', 'verify:shutdown', 'verify:static-files', 'verify:fanhao', 'verify:studio-cache', 'verify:works-performance', 'verify:video-probe-cache', 'verify:music-cover-async', 'verify:gallery-cover-async', 'verify:media-images', 'verify:media-streams', 'verify:file-streams', 'verify:android-update-streams', 'verify:manga-streams', 'verify:archive-images', 'verify:products', 'verify:image-library', 'verify:gallery-rendering', 'verify:android-channel-rendering', 'verify:imports']],
  [/^src\/platform\/server\/video-probe(?:(?:-cache)?-service|-task-pool)\.js$/, ['verify:video-probe-cache', 'verify:video-playback', 'verify:fanhao', 'verify:imports']],
  [/^src\/platform\/server\/(?:archive-image-service|archive-task-pool|image-reader-cache-service)\.js$/, ['verify:archive-images', 'verify:gallery-db', 'verify:photo-reader', 'verify:imports']],
  [/^src\/platform\/server\/accounts\//, ['verify:auth', 'verify:mutation-auth', 'verify:startup', 'verify:accounts', 'verify:imports']],
  [/^(src\/platform\/server\/|server\.js$)/, ['verify:auth', 'verify:mutation-auth', 'verify:startup', 'verify:imports']],
  [/^(package(-lock)?\.json|tests\/run_verification\.mjs|tests\/verify_verification_runner\.mjs)$/, FULL_SCRIPTS],
];

function normalizePath(value) {
  return value.replaceAll('\\', '/').replace(/^\.\//, '');
}

export function selectScripts(files) {
  const selected = new Set();
  const unknownSourceFiles = [];
  for (const rawFile of files) {
    const file = normalizePath(rawFile);
    const matching = RULES.find(([pattern]) => pattern.test(file));
    if (!matching) {
      if (/^(src|public|android-client|tools|tests)\//.test(file) || /\.(mjs|js|cjs|ts|java|py|ps1)$/.test(file)) {
        unknownSourceFiles.push(file);
        FULL_SCRIPTS.forEach((script) => selected.add(script));
      } else {
        DAILY_SCRIPTS.forEach((script) => selected.add(script));
      }
      continue;
    }
    matching[1].forEach((script) => selected.add(script));
  }
  if (files.length === 0) DAILY_SCRIPTS.forEach((script) => selected.add(script));
  // The combined client entry already checks Web structure and controls.
  if (selected.has('verify:short-video-client')) WEB_SHORT_VIDEO_CHECKS.forEach((script) => selected.delete(script));
  return { scripts: [...selected], unknownSourceFiles };
}

function splitScript(command) {
  return command.split(/\s+&&\s+/).map((part) => part.trim()).filter(Boolean);
}

export function expandCommands(entries, scripts) {
  const commands = [];
  const seen = new Set();
  const active = new Set();
  function add(command) {
    const npmScript = command.match(/^npm run ([\w:-]+)$/);
    if (npmScript && scripts[npmScript[1]]) {
      expand(npmScript[1]);
      return;
    }
    if (!seen.has(command)) {
      seen.add(command);
      commands.push(command);
    }
  }
  function expand(name) {
    if (active.has(name)) throw new Error(`Circular npm script reference: ${name}`);
    const command = scripts[name];
    if (!command) throw new Error(`Missing npm script: ${name}`);
    active.add(name);
    if (scripts[`pre${name}`]) expand(`pre${name}`);
    splitScript(command).forEach(add);
    if (scripts[`post${name}`]) expand(`post${name}`);
    active.delete(name);
  }
  for (const entry of entries) {
    if (entry.startsWith('command:')) add(entry.slice('command:'.length));
    else expand(entry);
  }
  return commands;
}

export function parseNullTerminatedPaths(output) {
  return output.toString('utf8').split('\0').filter(Boolean).map(normalizePath);
}

export function isGeneratedCacheOnlyChange(file, before, after) {
  const prefix = 'android-client/www/';
  if (!file.startsWith(prefix) || !/\.(?:js|mjs|css|html)$/i.test(file) || before === after) return false;
  const relativePath = file.slice(prefix.length);
  const beforeLf = before.replace(/\r\n/g, '\n');
  const afterLf = after.replace(/\r\n/g, '\n');
  return beforeLf !== afterLf
    && normalizeAndroidCacheSource(relativePath, before) === normalizeAndroidCacheSource(relativePath, after);
}

function runGit(args) {
  const result = spawnSync('git', args, { cwd: REPO_ROOT });
  if (result.status !== 0) throw new Error(result.stderr.toString('utf8').trim() || `git ${args.join(' ')} failed`);
  return result.stdout;
}

function gitFile(ref) {
  const result = spawnSync('git', ['show', ref], { cwd: REPO_ROOT });
  if (result.status !== 0) return null;
  return result.stdout.toString('utf8');
}

function gitChangedFiles() {
  const unstaged = parseNullTerminatedPaths(runGit(['diff', '--name-only', '-z']));
  const staged = parseNullTerminatedPaths(runGit(['diff', '--cached', '--name-only', '-z']));
  const untracked = parseNullTerminatedPaths(runGit(['ls-files', '--others', '--exclude-standard', '-z']));
  const unstagedModified = new Set(parseNullTerminatedPaths(runGit(['diff', '--name-only', '--diff-filter=M', '-z'])));
  const stagedModified = new Set(parseNullTerminatedPaths(runGit(['diff', '--cached', '--name-only', '--diff-filter=M', '-z'])));
  const files = new Set([...unstaged, ...staged, ...untracked]);
  const filteredCacheFiles = [];
  for (const file of files) {
    if (!file.startsWith('android-client/www/') || untracked.includes(file)) continue;
    let cacheOnly = true;
    if (unstaged.includes(file)) {
      if (!unstagedModified.has(file)) cacheOnly = false;
      else {
        const before = gitFile(`:${file}`);
        const after = readFileSync(path.join(REPO_ROOT, ...file.split('/')), 'utf8');
        cacheOnly &&= before !== null && isGeneratedCacheOnlyChange(file, before, after);
      }
    }
    if (staged.includes(file)) {
      if (!stagedModified.has(file)) cacheOnly = false;
      else {
        const before = gitFile(`HEAD:${file}`);
        const after = gitFile(`:${file}`);
        cacheOnly &&= before !== null && after !== null && isGeneratedCacheOnlyChange(file, before, after);
      }
    }
    if (cacheOnly) {
      files.delete(file);
      filteredCacheFiles.push(file);
    }
  }
  return { files: [...files], filteredCacheFiles };
}

function explicitRepositoryFile(input) {
  const resolved = path.resolve(REPO_ROOT, normalizePath(input));
  const relative = path.relative(REPO_ROOT, resolved);
  if (!relative || relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
    throw new Error(`--files expects a path inside the repository: ${input}`);
  }
  return normalizePath(relative);
}

function parseArgs(argv) {
  const mode = argv[0] || 'daily';
  let plan = false;
  let explicitFiles = null;
  for (let index = 1; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === '--plan') plan = true;
    else if (argument === '--files') {
      explicitFiles ??= [];
      if (!argv[index + 1] || argv[index + 1].startsWith('--')) throw new Error('--files requires at least one path');
      while (argv[index + 1] && !argv[index + 1].startsWith('--')) explicitFiles.push(argv[++index]);
    } else throw new Error(`Unknown argument: ${argument}`);
  }
  if (explicitFiles && mode !== 'changed') throw new Error('--files is only valid in changed mode');
  return { mode, plan, explicitFiles: explicitFiles === null ? null : [...new Set(explicitFiles.map(explicitRepositoryFile))] };
}

function printPlan(mode, files, entries, commands, unknownSourceFiles, filteredCacheFiles = []) {
  console.log(`Verification mode: ${mode}`);
  if (files) {
    console.log(`Changed files (${files.length}):`);
    files.forEach((file) => console.log(`  - ${file}`));
  }
  if (filteredCacheFiles.length > 0) {
    console.log(`Filtered generated Android cache-version changes (${filteredCacheFiles.length}); explicit --files still includes them.`);
  }
  console.log(`Checks (${entries.length} entry points, ${commands.length} unique commands):`);
  entries.forEach((entry) => console.log(`  - ${entry.replace(/^command:/, '')}`));
  const cacheSync = commands.find((command) => command === 'npm --prefix android-client run sync:cache');
  if (cacheSync) console.log(`Planned generated-file write before Android checks: ${cacheSync}`);
  if (unknownSourceFiles.length > 0) {
    console.warn('Unknown source scope detected; the plan conservatively includes the full verification suite:');
    unknownSourceFiles.forEach((file) => console.warn(`  - ${file}`));
  }
}

export function main(argv = process.argv.slice(2)) {
  const { mode, plan, explicitFiles } = parseArgs(argv);
  const packageJson = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  let files = null;
  let entries;
  let unknownSourceFiles = [];
  let filteredCacheFiles = [];
  if (mode === 'daily') entries = DAILY_SCRIPTS;
  else if (mode === 'web') entries = WEB_SCRIPTS;
  else if (mode === 'android') entries = ANDROID_SCRIPTS;
  else if (mode === 'full') entries = FULL_SCRIPTS;
  else if (mode === 'changed') {
    if (explicitFiles) files = explicitFiles;
    else ({ files, filteredCacheFiles } = gitChangedFiles());
    ({ scripts: entries, unknownSourceFiles } = selectScripts(files));
  } else throw new Error(`Unknown verification mode: ${mode}`);

  const commands = expandCommands(entries, packageJson.scripts);
  printPlan(mode, files, entries, commands, unknownSourceFiles, filteredCacheFiles);
  if (plan) return;
  let javaEnv;
  for (const command of commands) {
    console.log(`\n> ${command}`);
    const env = command.startsWith('node tests/verify_native_') || command === 'npm --prefix android-client run verify:security'
      ? (javaEnv ??= verificationJavaEnvironment())
      : process.env;
    const result = spawnSync(command, { cwd: REPO_ROOT, shell: true, stdio: 'inherit', env });
    if (result.status !== 0) process.exit(result.status ?? 1);
  }
  console.log(`Verification passed: ${mode} (${commands.length} commands)`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main();
