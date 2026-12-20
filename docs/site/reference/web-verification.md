---
title: 网页交互验证
description: 按网页搜索、设置、播放、阅读和工具交互选择私有浏览器与合成数据验证。
status: maintained
verified_at: 2026-12-20
sources:
  - public/index.html
  - tests/verify_web_bootstrap_recovery.mjs
  - public/admin.js
  - public/admin.html
  - public/modules/system/access-analytics-controller.js
  - src/modules/system/server/access-analytics-service.js
  - tests/verify_access_analytics.mjs
  - public/modules/fanhao/disk-usage/app.js
  - src/modules/fanhao/server/disk-usage/routes.js
  - tests/verify_disk_usage_browser.mjs
  - tests/verify_disk_usage_search_browser.mjs
  - public/js/read-timeout.js
  - public/modules/system/settings-controller.js
  - public/modules/system/admin.css
  - tests/verify_web_settings_drafts.mjs
  - tests/verify_module_settings.mjs
  - tests/verify_system_control.mjs
  - package.json
  - tests/run_verification.mjs
  - tests/verify_verification_runner.mjs
  - tests/verify_browser_behavior.mjs
  - public/modules/short-videos/short-video-page.js
  - tests/verify_short_video_collection_rendering.mjs
  - tests/verify_web_short_video_author_rendering.mjs
  - public/modules/content-index/gallery-renderer.js
  - public/modules/short-videos/filter-controls.js
  - tools/build_short_video_web.mjs
  - tests/verify_short_video_list_lifecycle.mjs
  - public/app.js
  - public/modules/fanhao/features/works/query.js
  - public/modules/fanhao/code-prefix-page.js
  - public/modules/fanhao/search-recovery.js
  - public/modules/fanhao/styles.css
  - public/modules/fanhao/work-cards.css
  - public/modules/fanhao/features/works/work-page-state.js
  - public/modules/fanhao/features/works/work-actions.js
  - public/modules/fanhao/features/collections/collection-page.js
  - public/modules/fanhao/ranking-page.js
  - tests/verify_fanhao_requests.mjs
  - tests/verify_fanhao_structure.mjs
  - tests/verify_fanhao_people_index_snapshot.mjs
  - public/modules/fanhao/people-page.js
  - tests/verify_fanhao_collection_paging.mjs
  - tests/verify_fanhao_person_delete_refresh.mjs
  - tests/verify_fanhao_favorite_updates.mjs
  - tests/verify_fanhao_collection_recovery.mjs
  - tests/verify_fanhao_startup_recovery.mjs
  - tests/verify_fanhao_sort_controls.mjs
  - tests/verify_fanhao_prefix_search.mjs
  - tests/verify_web_player_lifecycle.mjs
  - tests/verify_account_personal_state.mjs
  - public/player.html
  - public/js/player-page.js
  - public/js/player-time-jump.js
  - public/js/player-time-link.js
  - tests/verify_subtitles_browser.mjs
  - tests/verify_person_profile_lifecycle.mjs
  - tests/verify_web_gallery_requests.mjs
  - public/modules/content-index/gallery-page.js
  - public/js/standalone-host.js
  - tests/verify_manga_reader_requests.mjs
  - public/modules/photos/manga-page.js
  - public/modules/music/music-page.js
  - tests/verify_music_playback_recovery.mjs
  - public/modules/music/player/engine.js
  - tests/verify_novel_reader_requests.mjs
  - tests/verify_music_progress_requests.mjs
  - tests/verify_music_playlist_create_replay.mjs
  - tests/verify_novel_lan_http.mjs
  - tests/verify_novel_progress_requests.mjs
  - public/modules/novels/novel-page.js
---

# 网页交互验证

按改动选择下表的验证入口。运行环境和组合检查见[验证矩阵](verification.md)。输入法使用合成事件，真实输入法、触控体验和设备性能需要另行验收。

## 交互与数据归属

- **人物作品**的“全选本地”只选择已加载且允许操作的本地作品。尚未显示的同批作品继承选择，后续新页默认未选。换页或权限变化后，旧控件不能改变当前选择，已提交的删除只处理确认时的作品。标记、路径和重试见[作品 A 标记网页验证](fanhao-local-marker-verification.md)。
- 切换**短视频**来源、作者或搜索条件后，迟到的旧结果不能覆盖当前列表。排序、筛选与失败重试按当前条件读取，选择搜索建议时检查实际导航结果。
- **音乐**播放、歌单回执和进度写入分别验证。曲库分页、扫描和 Android 点播见[音乐验证](music-verification.md)。
- **小说**上传和重新导入检查文件解码。阅读页另用临时 SQLite 核对进度。**漫画和图库**在重新打开作品或相册后检查续读位置。

## 验证命令

默认使用本机临时服务、私有浏览器和合成数据，无需重启主服务或下载管理器。字幕检查需要 FFmpeg 生成临时 MP4。

| 命令 | 检查内容 | 执行边界 |
| --- | --- | --- |
| `npm run verify:fanhao-favorite-browser` | 人物多选、本地作品权限、续页、收藏与移夹、标记更新、失败重试和迟到回执。 | 实际网页与合成 API。另见[作品标记的失败恢复与写入回执](./fanhao-local-marker-verification.md)。 |
| `node tests/verify_browser_behavior.mjs --short-video-controls` | 独立短视频网页的排序、筛选、来源切换、列表加载和搜索建议。检查请求重叠、失败重试及旧操作失效。 | 实际 HTML、生产包、私有 Chromium 和合成 GET。用 `npm run verify:short-video-build` 另查发布字节和两处入口版本。 |
| `npm run verify:manga-reader-browser` | 从书架打开漫画，选择章节并加载图片。重新打开作品后从上次章节续读。 | 实际漫画页、合成目录和图片。 |
| `npm run verify:web-bootstrap-browser` | 共同入口脚本及依赖模块失败时提供原生重载按钮，保留当前完整 URL 并防止重复刷新；迟到失败和已移除控件让位于新视图。短视频保留提前导入，已知致命失败可在样式仍未完成时独立显示恢复提示；样式失败继续以非致命提示降级启动。 | 私有 Chromium 和合成的模块加载错误，覆盖启动重试和旧页面退出。 |
| `npm run verify:photo-reader-browser` | 从相册目录进入阅读，翻图后退出并重新打开相册，检查能否继续查看上次的图片。 | 使用合成图片并核对浏览器解码结果。 |
| `npm run verify:web-settings-browser` | 设置模块切换、读取和保存期间的草稿保护。不同分组可并行保存，回执只合并自己提交的字段。`writeOnly` 只清除本次已确认且未再编辑的值。检查失败重试、旧读取失效、动作使用已保存配置及离页后的写入限制。 | 使用私有 Chromium 和合成设置接口，不写入本机设置或凭据。 |
| `npm run verify:web-core` | 组合检查网页入口、番号列表、播放器、图库、漫画、小说上传、音乐播放、短视频与人物资料。 | 用 `npm run verify:web-core -- --plan` 预览执行计划。小说和音乐的进度持久化单独验证。 |
| `npm run verify:fanhao-people-index-browser` | 人物列表续页保留当前筛选。范围改变或离开后，旧按钮、观察器和定时器不能追加结果。 | 私有 Chromium、合成人物列表和受控翻页。 |
| `npm run verify:fanhao-prefix-search-browser` | 用番号前缀、主要厂商或其他厂商名称搜索已加载目录，核对大小写、空白、中文、排序和清空。初次读取完成时保留当前查询，旧输入或观察器不能干扰新页面。 | 私有 Chromium 与合成目录。输入不额外请求目录，自动加载使用受控回调。 |
| `npm run verify:novel-lan-http-browser` | 在普通 HTTP 环境下验证阅读进度会话、离页和重载。 | 测试域名只解析到回环地址，使用临时 SQLite。 |
| `npm run verify:fanhao-sort-controls-browser` | 在收藏、观看记录、VR、搜索和人物列表中切换排序或筛选。检查结果、重试和续页使用当前条件。 | 实际 Web 页面与合成作品，核对请求偏移和跨页去重。 |
| `npm run verify:fanhao-startup-recovery-browser` | 资料库首次读取或切换范围失败后可重试。重试保留目标地址和历史，新草稿与导航优先。背景错误不能替换独立搜索结果。 | 实际网页、私有 Chromium 和受控请求，覆盖重试、迟到成功和迟到失败。 |
| `npm run verify:fanhao-collection-recovery-browser` | 收藏、观看记录与 VR 首次读取失败后，可按当前收藏夹、日期、排序、筛选和网址重试。列表与资料库元数据先后返回时，避免重复请求或复用失败的预取。 | 私有 Chromium 和合成列表。 |
| `npm run verify:web-browser-behavior` | 番号搜索建议、中文组合输入与请求取消。 | 本机临时 HTTP 服务和合成 API。 |
| `npm run verify:web-player-browser` | 使用随附的 Plyr 切换视频，检查直连播放恢复位置，以及兼容播放暂停时按绝对时间提交[进度](./account-library.md#网页视频的保存顺序)。 | 实际 `player.html` 和受控媒体事件，不解码视频。 |
| `node tests/verify_disk_usage_browser.mjs` 和 `node tests/verify_disk_usage_search_browser.mjs` | [磁盘空间](../architecture/disk-usage.md)的大目录翻页、返回位置、空间图、搜索和扫描回执。验证超时后只重读失败项，新缓存发布后恢复原搜索。 | 私有 Chromium 与合成目录，检查分页上限和迟到响应。扫描与打开文件均由模拟接口接收。 |
| `npm run verify:access-analytics` | 访问方式、省份、字面搜索、输入法合成和账号切换。读取超时或数据不完整时保留原列表。访客减少使当前页消失时，按相同条件重读一次末页。 | 临时 SQLite 与合成控件事件。用 10 万行样本核对完整响应、跨日记录和执行计划，再检查默认分页、滚动时间范围和服务关闭。 |
| `npm run verify:subtitles` | 字幕解析、匹配、服务和批处理。浏览器核对 VTT 显示、切换、搜索下载及本地字幕上传保留原始字节。预览缺失片段不会改播其他文件，退出也不写观看进度。 | 使用 FFmpeg 生成的临时 MP4、实际解码和合成字幕接口。 |
| `npm run verify:person-profile-browser` | 人物映射编辑器关闭、重开、切换人物或视图时的读取取消与写入后续动作归属；保存失败重试、幂等重试、合并预览、异步保存回执、同人物重绘保留草稿及封面选择器重开。 | 私有 Chromium 和合成 API，已发出的写入可完成，过期结果不能触发新操作。不修改真实人物或文件夹。 |
| `npm run verify:fanhao-requests` | 生产请求服务、分页控制器及 shell 的取消、预取与归属；八类作品列表按原始响应行数推进，去重、空页停载、失败原位重试，旧响应/旧 finally 不释放新请求；人物批量删除的回执只更新原导航。 | 受控请求、DOM 和计时器。覆盖重入、预取失败与过期响应，不访问正式服务。 |
| `npm run verify:fanhao-requests-browser` | 实际网页中的范围切换、迟到响应、筛选、搜索建议和分页。收藏移除后按新列表续页。搜索失败与空结果分开处理，可保留条件重试或清空，旧操作不能改变新查询。 | 私有回环服务与无头浏览器，合成输入法和 API 事件。核对追加偏移、收藏移除后的续页和重试期间的新输入。 |
| `npm run verify:music-playback-recovery-browser` | 队列切歌、自动衔接和音频错误后的手动重试。 | 使用 Chromium 原生音频解码合成 WAV。 |
| `npm run verify:music-progress-browser` | 核对切歌、离页补发、会话续期与播放次数去重。 | 受控音频、实际 HTTP 路由和临时 SQLite。 |
| `npm run verify:music-playlist-create-browser` | 创建歌单和导入 M3U 时检查重试、账号隔离与幂等回执。 | 实际 HTTP 路由和临时 SQLite。 |
| `npm run verify:novel-reader-browser` | 上传和重新导入 TXT，检查 UTF-8、UTF-16、GB18030 解码、损坏文件与混合批次。 | 用合成文件经过真实网页解码，将提交的文本交给实际解析器并核对临时 SQLite 中的章节。 |
| `npm run verify:novel-progress-browser` | 章节阅读、切书、离页与重载后的位置恢复，以及保存重试和会话续期。 | 合成正文、实际阅读页和临时 SQLite，核对持久化位置与回执。 |
