---
title: 网页交互验证
description: 按网页搜索、设置、播放、阅读和工具交互选择私有浏览器与合成数据验证。
status: maintained
verified_at: 2026-12-13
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
  - tests/verify_gallery_reader_progress.mjs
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
  - tests/verify_web_player_plyr.mjs
  - public/player.html
  - public/js/player-page.js
  - public/js/player-time-jump.js
  - public/js/player-time-link.js
  - tests/verify_subtitles_browser.mjs
  - tests/verify_person_profile_lifecycle.mjs
  - tests/verify_web_gallery_requests.mjs
  - tests/verify_gallery_list_rendering.mjs
  - public/modules/content-index/gallery-page.js
  - public/js/standalone-host.js
  - public/modules/content-index/photo-catalog.js
  - tests/verify_photo_search_clients.mjs
  - public/modules/content-index/styles.css
  - tests/verify_manga_reader_requests.mjs
  - public/modules/photos/manga-page.js
  - public/modules/photos/manga.css
  - tests/verify_music_reader_requests.mjs
  - tests/verify_music_request_ownership.mjs
  - public/modules/music/music-page.js
  - public/modules/music/styles/player.css
  - public/modules/music/styles/library.css
  - public/modules/music/styles/responsive.css
  - tests/verify_music_scale.mjs
  - public/css/shell.css
  - public/modules/music/views/components.js
  - public/modules/music/actions.js
  - public/modules/music/format.js
  - tests/verify_music_search_deduplication.mjs
  - tests/verify_music_playback_recovery.mjs
  - public/modules/music/player/engine.js
  - tests/verify_novel_reader_requests.mjs
  - public/modules/novels/bookmarks.js
  - public/modules/novels/bookmark-shelf.js
  - public/modules/novels/author-browser.js
  - tests/verify_novel_lan_http.mjs
  - tests/verify_novel_progress_requests.mjs
  - public/modules/novels/progress-writer.js
  - tests/verify_novel_progress_writer.mjs
  - tests/verify_novel_progress_order.mjs
  - public/modules/novels/list-return.js
  - public/modules/novels/reader-fullscreen.js
  - public/modules/novels/reader-refinements.css
  - public/modules/novels/styles.css
  - tests/verify_web_novel_chapter_identity.mjs
  - public/modules/novels/novel-page.js
---

# 网页交互验证

按改动选择下表的验证入口。运行环境和组合检查见[验证矩阵](verification.md)。输入法使用合成事件，真实输入法、触控体验和设备性能需要另行验收。

## 交互与数据归属

- **人物作品**的“全选本地”只选择已加载且允许操作的本地作品。尚未显示的同批作品继承选择，后续新页默认未选。换页或权限变化后，旧控件不能改变当前选择，已提交的删除只处理确认时的作品。标记、路径和重试见[作品 A 标记网页验证](fanhao-local-marker-verification.md)。
- 切换**短视频**来源、作者或搜索条件后，迟到的旧结果不能覆盖当前列表。排序、筛选与失败重试按当前条件读取，选择搜索建议时检查实际导航结果。
- 从**漫画**书架打开作品或切换章节时，同一目标的重复操作共用在途读取。失败可重试，重新选择作品、提交查询或离开后旧请求失效。新章节确认前，阅读位置仍属于当前章节。前进和后退时按每次访问恢复页内位置。
- **音乐**收藏或评分回执迟到时，先核对账号，再更新原歌曲已确认的字段，保留较新的评分、收藏和播放状态。写入失败与写入成功后的列表刷新失败分开处理，旧错误不能覆盖当前错误。搜索追加、选择版本和队列写入见[音乐验证](music-verification.md)。
- 从**小说**书库或作者页打开书籍时检查搜索条件、返回位置和目标章节。新导航优先于旧目录及详情回包。校正按提交时的字段保存，回包不能覆盖后续编辑。进度重试读取当前章节和比例，只有已应用的回执才能确认保存。

## 运行与诊断

音乐与小说完整门禁为每个页面创建独立浏览器 context，并检查场景结束时已经释放；单轮累计创建至少 80 页后，在下一场景开始前回收本脚本拥有的私有浏览器。同一场景可能包含多页，只在场景边界回收。脚本不自动重试失败用例，启动或业务异常仍原样抛出。

音乐页面启动失败时检查连接、请求和页面错误。小说请求超时时先核对场景中的 API 请求、等待条件和页面状态。歌单初始化失败时可查页面与请求快照。诊断信息仅用于定位失败。

曲库查询可单独运行 `node tests/verify_music_scale.mjs`。它与网页交互使用不同的验证入口，执行结果需分开记录。

## 验证命令

脚本使用私有浏览器、本机临时服务和合成 API 或文件，不需要重启主服务或下载管理器。合成 MP4 字幕检查需 FFmpeg；输入法候选事件与真实系统输入法、受控媒体与实际解码的区别分别写在执行边界中。

| 命令 | 检查内容 | 执行边界 |
| --- | --- | --- |
| `npm run verify:fanhao-favorite-browser` | 人物多选、本地作品权限、续页、收藏与移夹、标记更新、失败重试和迟到回执。 | 实际网页与合成 API。另见[作品标记的失败恢复与写入回执](./fanhao-local-marker-verification.md)。 |
| `node tests/verify_browser_behavior.mjs --short-video-controls` | 独立短视频网页的排序、筛选、来源切换、列表加载和搜索建议。检查请求重叠、失败重试及旧操作失效。 | 实际 HTML、生产包、私有 Chromium 和合成 GET。用 `npm run verify:short-video-build` 另查发布字节和两处入口版本。 |
| `npm run verify:music-search-dedup-browser` | 音乐搜索按原始 offset 追加，保留首次出现的组顺序、成员 ID 和收藏、评分、播放次数的聚合值。确认写入后立即重选版本，检查可见行及其操作是否指向同一文件，并核对后续追加和换账号。 | 用全量去重结果逐页对照 Web 与 Android。播放位置使用受控音频，真实解码耗时需另测。 |
| `npm run verify:manga-reader-browser` | 在独立漫画宿主中切换书库、目录和章节，检查图片、目录锚点、页码、请求先后顺序、失败重试。浏览器前进、后退需区分同一章节的多次访问。 | 合成图片和浏览器本地存储。连续访问第一话、第二话、第一话，后退再前进时核对每次的页内比例。另检查新的同章位置、进度清空、账号版本、漫画来源与目标图变化。覆盖冷启动，未运行真实采集。 |
| `npm run verify:web-bootstrap-browser` | 共同入口脚本及依赖模块失败时提供原生重载按钮，保留当前完整 URL 并防止重复刷新；迟到失败和已移除控件让位于新视图。短视频保留提前导入，已知致命失败可在样式仍未完成时独立显示恢复提示；样式失败继续以非致命提示降级启动。 | 私有 Chromium 和合成的模块加载错误，覆盖启动重试和旧页面退出。 |
| `npm run verify:photo-reader-browser` | 图库概览重试、相册与章节分页、图片加载、深链接、导航取消及阅读位置恢复。 | 使用私有宿主和合成图片。 |
| `npm run verify:web-settings-browser` | 设置模块切换、读取和保存期间的草稿保护。不同分组可并行保存，回执只合并自己提交的字段。`writeOnly` 只清除本次已确认且未再编辑的值。检查失败重试、旧读取失效、动作使用已保存配置及离页后的写入限制。 | 使用私有 Chromium 和合成设置接口，不写入本机设置或凭据。 |
| `npm run verify:web-core`（预览：`npm run verify:web-core -- --plan`） | 验证相对导入、命令路由、共同启动恢复、番号列表、播放器、图库、漫画、小说、音乐和人物资料。 | 按执行计划去重，前项失败即停止。需要 Chrome 或 Edge，不启动正式服务，不执行 Android 构建或资源同步。后端、权限及跨端回归另跑对应入口。 |
| `npm run verify:fanhao-people-index-browser` | 人物列表续页保留当前筛选。范围改变或离开后，旧按钮、观察器和定时器不能追加结果。 | 私有 Chromium、合成人物列表和受控翻页。 |
| `npm run verify:fanhao-prefix-search-browser` | 用番号前缀、主要厂商或其他厂商名称搜索已加载目录，核对大小写、空白、中文、排序和清空。初次读取完成时保留当前查询，旧输入或观察器不能干扰新页面。 | 私有 Chromium 与合成目录。输入不额外请求目录，自动加载使用受控回调。 |
| `npm run verify:novel-lan-http-browser` | 普通 LAN HTTP 缺少 secure-context randomUUID 时，以 getRandomValues 生成合规 UUIDv4，书籍详情、章节深链和进度写入可以正常完成；安全上下文继续使用原生 UUID，保留既有服务端时钟与会话规则。 | 测试域名只解析到回环地址。用临时 SQLite 验证翻章、离页、重载、跨书与会话续期。未连接真实局域网客户端或书库。 |
| `npm run verify:fanhao-sort-controls-browser` | 在收藏、观看记录、VR、搜索和人物列表中切换排序或筛选。检查结果、重试和续页使用当前条件。 | 实际 Web 页面与合成作品，核对请求偏移和跨页去重。 |
| `npm run verify:fanhao-startup-recovery-browser` | 资料库首次读取或切换范围失败后可重试。重试保留目标地址和历史，新草稿与导航优先。背景错误不能替换独立搜索结果。 | 实际网页、私有 Chromium 和受控请求，覆盖重试、迟到成功和迟到失败。 |
| `npm run verify:fanhao-collection-recovery-browser` | 收藏、观看记录与 VR 首次读取失败后，可按当前收藏夹、日期、排序、筛选和网址重试。列表与资料库元数据先后返回时，避免重复请求或复用失败的预取。 | 私有 Chromium 和合成列表。 |
| `npm run verify:web-browser-behavior` | 番号搜索建议、请求取消与中文组合输入，小说书库加载、追加重试、排行榜历史及离开管理页后停止轮询。 | 使用本机临时 HTTP 服务和合成 API。 |
| `npm run verify:web-player-browser` | 切换文件、迟到的媒体事件和播放请求、手动跳转、重播、末尾停止和[进度回执](./account-library.md#网页视频的保存顺序)。核对暂停、定时器和后台补交与新跳转交错时的写入。 | 私有 Chromium 运行实际 `player.html`，使用合成 API 和受控媒体事件。分块 HTTP 的先后次序另用 `node tests/verify_account_personal_state.mjs` 验证。 |
| `node tests/verify_disk_usage_browser.mjs` 和 `node tests/verify_disk_usage_search_browser.mjs` | [磁盘空间](../architecture/disk-usage.md)的大目录翻页、返回位置、空间图、搜索和扫描回执。验证超时后只重读失败项，新缓存发布后恢复原搜索。 | 私有 Chromium 与合成目录，检查分页上限和迟到响应。扫描与打开文件均由模拟接口接收。 |
| `npm run verify:access-analytics` | 访问方式、省份、字面搜索、输入法合成和账号切换。读取超时或数据不完整时保留原列表。访客减少使当前页消失时，按相同条件重读一次末页。 | 临时 SQLite 与合成控件事件。用 10 万行样本核对完整响应、跨日记录和执行计划，再检查默认分页、滚动时间范围和服务关闭。 |
| `npm run verify:web-player-plyr` | Plyr 直连和兼容模式切换时的播放归属、旧媒体事件、字幕、音量、静音和倍速。核对慢加载前的暂停、页面返回、时间链接和手动定位后的播放状态。 | 实际播放器页面和随附的 Plyr，配合私有 Chromium 和合成 API。设备输出和真实视频解码需另测。 |
| `npm run verify:subtitles` | 字幕解析、匹配、服务、批处理及两种网页播放器中的 VTT 显示。检查字幕切换与检索、手动定位、时间链接、末尾停止和重播后的播放进度。 | 临时文件、私有 Chromium 与模拟接口。使用 FFmpeg 生成的中性 MP4 做实际解码，在直连、兼容及全屏模式下核对字幕和播放时间。真实媒体和设备仍需另测。 |
| `npm run verify:person-profile-browser` | 人物映射编辑器关闭、重开、切换人物或视图时的读取取消与写入后续动作归属；保存失败重试、幂等重试、合并预览、异步保存回执、同人物重绘保留草稿及封面选择器重开。 | 私有 Chromium 和合成 API，已发出的写入可完成，过期结果不能触发新操作。不修改真实人物或文件夹。 |
| `npm run verify:fanhao-requests` | 生产请求服务、分页控制器及 shell 的取消、预取与归属；八类作品列表按原始响应行数推进，去重、空页停载、失败原位重试，旧响应/旧 finally 不释放新请求；人物批量删除的回执只更新原导航。 | 受控请求、DOM 和计时器。覆盖重入、预取失败与过期响应，不访问正式服务。 |
| `npm run verify:fanhao-requests-browser` | 实际网页中的范围切换、迟到响应、筛选、搜索建议和分页。收藏移除后按新列表续页。搜索失败与空结果分开处理，可保留条件重试或清空，旧操作不能改变新查询。 | 私有回环服务与无头浏览器，合成输入法和 API 事件。核对追加偏移、收藏移除后的续页和重试期间的新输入。 |
| `npm run verify:gallery-rendering` | 筛选和搜索、长列表返回、分页去重、失败重试与延迟加载。 | 私有 Chromium 和合成图片。 |
| `npm run verify:music-reader-browser` | 在音乐馆检查深链接、历史导航、组合输入、跨页合并和歌曲选择。切歌、播放、队列增删及连续移动需保留各自的进度与目标。覆盖歌单编辑、清空历史、收藏及评分的迟到回执、请求前后顺序和失败重试。 | 私有 Chromium、按请求控制返回时机的合成 API 及受控音频。检查其他标签页改动保存队列后的恢复、错误歌曲回执、同曲连续操作、确认后重新选择展示版本及播放位置。去重、队列、时间轴和歌词等专项与本入口有重叠。实际音频解码和设备播放需另测。 |
| `npm run verify:music-playback-recovery-browser` | 音频错误重试保留位置、音量、倍速及暂停意图；metadata 前显式跳转优先于旧保存点并穿过失败重试，换源/账号释放旧意图。手动上下曲在循环模式跨队首/尾，显式不循环仍优先，顺序/单曲与随机遵守各自边界，移除当前曲/清空其他曲不误停播放。 | 在私有 Chromium 中使用合成 WAV 和受控媒体事件，检查位置、暂停、倍速、队列和进度，不读取正式音频。 |
| `npm run verify:novel-progress-browser` | 进度保存失败后可重试，并使用当前阅读位置和新序号。检查自动合并、离页补发、显式旧进度确认和会话续期。未应用回执和旧页面响应不能确认新进度。 | 私有 Chromium、合成正文和临时 SQLite。核对实际数据库位置和回执，离页与恢复帧受控。 |
| `npm run verify:novel-reader-browser` | 独立小说馆的深链接、历史导航、目录搜索、章节切换、书签、校正和进度恢复。检查乱序读取、预取取消、原始偏移、版本或来源变化后的补齐与限次重试。 | 私有 Chromium、合成文本与 API。取消和迟到响应分别覆盖请求中止和忽略中止的情况，常规操作只执行一次。 |
| `node tests/verify_novel_reader_requests.mjs "--case=library date formatting"` | 小说书库与排行榜对有效、无效和缺失日期的处理。 | 完整小说入口中的日期子集，使用合成书目。 |
