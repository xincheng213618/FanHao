---
title: 音乐验证
description: 按歌单、播放进度、曲库查询或 Android 界面改动选择验证入口，区分合成测试和真机检查。
status: maintained
verified_at: 2026-12-13
sources:
  - package.json
  - android-client/scripts/sync-cache-version.mjs
  - src/modules/music/server/store.js
  - src/modules/music/server/track-query.js
  - src/modules/music/server/runtime.js
  - src/modules/music/server/scan-service.js
  - src/modules/music/server/scan-worker-client.js
  - src/modules/music/server/played-track-page.js
  - src/modules/music/server/schema.js
  - src/modules/music/server/helpers.js
  - src/modules/music/server/smart-mix.js
  - tests/verify_music_duration_sort.mjs
  - tests/verify_music_played_sort.mjs
  - tests/verify_music_track_projection.mjs
  - tests/verify_music_state_filter.mjs
  - android-client/www/modules/music/music-views.js
  - android-client/www/modules/music/music-list-pagination.js
  - tests/verify_android_music_playlist_requests.mjs
  - public/modules/music/music-page.js
  - public/modules/music/actions.js
  - public/modules/music/format.js
  - tests/verify_music_search_deduplication.mjs
  - public/modules/music/views/components.js
  - public/modules/music/styles/player.css
  - tests/verify_music_queue_search.mjs
  - tests/verify_music_playback_recovery.mjs
  - tests/verify_music_queue_context.mjs
  - tests/verify_android_music_back.mjs
  - tests/verify_music_cover_async.mjs
  - tests/verify_music_facet_cache.mjs
  - tests/verify_music_lyric_search.mjs
  - tests/verify_music_m3u.mjs
  - tests/verify_music_playlist_order.mjs
  - tests/verify_music_summary_reuse.mjs
  - tests/verify_music_active_catalogue.mjs
  - tests/verify_music_empty_pages.mjs
  - tests/verify_android_music_list_rendering.mjs
  - tests/verify_android_music_fullscreen_rendering.mjs
  - tests/verify_android_music_queue_rendering.mjs
  - tests/verify_android_music_catalogue_requests.mjs
  - tests/verify_android_music_playback_requests.mjs
  - tests/verify_android_music_transition_requests.mjs
  - tests/verify_android_music_history_requests.mjs
  - tests/verify_music_playback_lifecycle.mjs
  - tests/verify_music_request_ownership.mjs
  - tests/verify_music_reader_requests.mjs
  - tests/verify_music_progress_writer.mjs
  - tests/verify_music_progress_clients.mjs
  - tests/verify_music_progress_order.mjs
  - tests/verify_music_progress_requests.mjs
  - tests/verify_music_report_projection.mjs
  - tests/verify_music_rescan_worker.mjs
  - tests/verify_music_queue_move_performance.mjs
  - tests/verify_android_music_audio_source.mjs
  - tests/verify_android_music_requests.mjs
  - tests/verify_android_music_search_filters.mjs
---

# 音乐验证

服务端排序、客户端队列和播放进度可以独立改动。先按下表选择入口，跨端修改再组合对应检查。所有命令都从仓库根目录执行。合成曲目、临时 SQLite、受控 Audio 和私有浏览器能验证状态与界面，实际音频解码、后台播放和 Android 系统手势仍需单独验收。

| 改动 | 优先运行 |
| --- | --- |
| 服务端保存歌单顺序 | `npm run verify:music-playlist-order` 和 `npm run verify:music-summary-cache` |
| Web 移动曲目、回滚和混合队列 | `npm run verify:music-requests` 和 `npm run verify:music-reader-browser` |
| Android 歌单和播放队列 | `npm run verify:android-music-playlists`，涉及列表渲染时另看下方[缓存同步](#android-界面和播放) |
| 进度、播放次数和会话 | `npm run verify:music-progress` 和 `npm run verify:music-progress-browser` |
| 大库筛选和分页 | `npm run verify:music-scale`，按改动补充汇总或筛选缓存检查 |

## 歌单和播放队列

`npm run verify:music-playlist-order` 使用内存 SQLite，对照完整歌单和精简回执。它检查部分排序、暂不可用曲目、旧序号、时间戳与事务回滚。已经处于目标位置的曲目没有 UPDATE，恢复旧的全量写入会超出写入预算。

`npm run verify:music-m3u` 检查网络主机与本地路径身份、编码路径、同名歧义和解析顺序。两项都包含在 `verify:music-scale` 中，无需打开音频或扫描真实目录。

| 客户端检查 | 重点 |
| --- | --- |
| `npm run verify:music-requests` | 检查列表、单曲、旁栏与恢复请求的归属。覆盖歌单编辑、扫描和清空历史与导航交错，同曲连续收藏和评分，以及不同账号或歌曲互不阻塞。切换筛选时分别验证[首屏重读](../architecture/music-playlists.md#筛选结果仍在加载时)、成员增减、排序、重读上限与手动重试。 |
| `npm run verify:music-reader-browser` | 在实际音乐页检查部分队列、旧详情与精简回执，跨标签页重排或清空后的恢复，以及错误歌曲回执。混合队列回到原歌单后仍只在本地移动，当前音频位置和焦点不被重置。 |
| `npm run verify:music-queue-move-browser` | 完整队列中相邻移动应复用原行。核对首尾按钮、滚动、焦点、后续播放与删除目标，并覆盖分页未完和回滚。 |
| `npm run verify:music-queue-search-browser` | 本地查找覆盖整个已加载队列，验证分批追加、键盘定位、操作对象和输入保留。 |
| `npm run verify:music-search-dedup-browser` | 用独立的全量函数对照增量去重和会话归属。收藏、评分确认后立即检查[展示版本](../architecture/music-search.md#web-搜索如何选择歌曲版本)、行内操作与播放队列，再检查后续追加。 |

Web 请求测试用受控 API、状态和存储验证并发。每个歌单最多保留一个在途请求和一个最新待办，最多八个活跃歌单。容量用尽、切换账号或保存失败时应释放正确的操作。回滚保留当前成员与已更新的对象。没有确认顺序的新成员保持末次调整前的局部位置。

具体写回条件和兼容规则见[播放队列与歌单排序](../architecture/music-playlists.md)。Web 浏览器检查需要 Chrome 或 Edge，其他交互场景见[网页交互验证](./web-verification.md)。

### 切换歌单时的检查

- `node tests/verify_music_reader_requests.mjs --case="playlist stale remove"` 在浏览器中切换两张含同一首歌的歌单。检查目的歌单含有该曲、不含该曲或加载失败时，“移出歌单”和“清空”操作的可用性及实际请求目标。
- `npm run verify:android-music-playlists` 覆盖歌单详情迟到、缺少歌曲列表、返回另一张歌单、切换账号或服务器、重试搜索和点歌失败后的队列。用 `npm run verify:android-music-back` 检查管理菜单打开后切换歌单。
- 同一组歌单测试还会恢复超过 300 首的队列，检查第 300 首之后的衔接、顺序播放与列表循环的队尾、两处循环按钮，以及移动恢复片段里的歌曲时是否误写整张歌单。
- `node tests/verify_android_music_list_rendering.mjs --startup-catalogue-only` 验证加载期间的点播。换成 `--queue-pagination-only` 可检查分页与队列编辑交错时的结果。两项都使用私有 Chromium。

## 播放和进度

| 命令 | 覆盖范围 |
| --- | --- |
| `npm run verify:music-playback` | 播放 Promise 成功或拒绝、换源、同源重载、失败重试、暂停、睡眠定时和迟到的媒体事件。使用实际播放器源码及受控 Audio、DOM 和时钟。 |
| `npm run verify:music-progress` | 两端写入合并、普通与退出容量、账号归属、显式跳转及衔接切歌。实际 store 和路由配合临时 SQLite 验证持久顺序、播放去重、预留复用、过期、时钟回拨、竞争与迁移。 |
| `npm run verify:music-progress-browser` | 在私有 Chromium 和动态本机端口核对迟到进度、最新 keepalive、真实文档离开、播放去重和会话续期。固定时钟核对两个页面争用同一首歌，后台继续播放不能重占新会话，离页后旧事件不能恢复发送。 |

浏览器检查会触发页面离开。测试收到回执只能确认当次合成请求完成，无法保证设备断网或进程被系统结束时仍能送达。

Android 切换歌曲时，用 `node tests/verify_android_music_playback_requests.mjs` 验证空响应、错误 ID、音频地址缺失或指向其他歌曲。用 `node tests/verify_android_music_transition_requests.mjs` 检查自动衔接后补充的详情。两项都要确认原歌曲仍可继续记录进度。

## 曲库查询和扫描

| 命令 | 重点和判据 |
| --- | --- |
| `npm run verify:music-rescan-worker` | 使用临时音乐文件、数据库、假探测器和子进程检查扫描、锁竞争与重启。封面读取尚未结束时，停机应立即拒绝新扫描，取消尚未提交的发布。已提交的事务保留，等待封面读取完成后再关闭共享连接。 |
| `npm run verify:music-cover-async` | 受控文件读取、私有 SQLite 和模拟响应覆盖封面来源与数据库变化、缓存锁回退、容量、迟到写入、停止与重启。 |
| `npm run verify:music-facet-cache` | 等价字母键、歌手排序与分页、专辑计数关联、分页和筛选字段、默认与最大页、旧列迁移与缺列回退。核对详情简介、完整响应、查询计划、权重淘汰、键碰撞、超大条目回退与 GC 子进程中的弱引用释放。 |
| `npm run verify:music-lyric-search` | 联想关联去重、专辑字段与旧库回退、短词和全文搜索的有效总数、分页与歌词上下文。核对完整响应、SQL 参数、查询计划、错误和下一请求更新。 |
| `npm run verify:music-summary-cache` | 曲库汇总与有效目录、播放状态、报告字段、写入、回滚和扫描失效。单独修改歌单时应命中原汇总，不能延长五秒有效期。 |
| `npm run verify:music-state-filter` 和 `npm run verify:music-empty-pages` | 智能歌单计数、稀疏状态、空页、越界访问、旧类型和关联回退、快照一致性。 |
| `npm run verify:music-duration-sort` | 检查[时长排序](../architecture/music-search.md#时长排序)的末级 ID 顺序、索引、列表、相邻歌曲与长曲的一致性，以及缺列旧库和初始化边界。 |
| `node tests/verify_music_played_sort.mjs` | 覆盖最近播放的同时间并列、单条分页、未播放补页，以及收藏和评分的候选范围。对照完整查询的排序、返回字段和快照。 |
| `npm run verify:music-track-projection` | 核对曲目列表的字段、关联、兼容回退及不同排序下的完整结果。 |

歌词、状态筛选、空页和时长排序都在 `verify:music-scale` 中。汇总和筛选缓存另有独立入口。查询检查使用私有 SQLite 与合成元数据，计时只用于诊断。恢复宽记录读取应超出分页或简介字节预算，恢复逐项查找应超出关联次数预算。排序测试也对比同一明确顺序下无索引的完整响应和原生错误，停用新索引应超出访问预算。

### 翻页与状态写入交错

对照[翻页期间歌曲顺序变化](../architecture/music-search.md#翻页期间歌曲顺序变化)检查以下场景。

- `node tests/verify_music_played_sort.mjs` 通过两个连接在分页之间写入状态，核对第 121 首提前、原末行重复、移除收藏后空尾页，以及七类智能歌单的版本。
- `node tests/verify_music_active_catalogue.mjs` 让时间越过重温收藏的 30 天边界。成员变化才需要刷新，单纯推进时钟仍可续页。
- `node tests/verify_music_reader_requests.mjs --case="list more smart playlist refresh"` 覆盖直接进入歌单和带搜索词的歌单。重读期间再次换版、错歌单或错关键词时，原队列仍可播放。
- `node tests/verify_android_music_requests.mjs` 核对换版重读、旧服务的扫描时间、搜索词与页起点，以及切换歌单或账号后的迟到响应。

## Android 界面和播放

`npm run verify:android-music`、`npm run verify:android-music-rendering` 和 `npm run verify:android-music-queue` 的前置脚本会同步 Android 静态资源的缓存版本，可能改写 `android-client/www/`。存在并行改动时，先在隔离副本中准备依赖和资源。环境要求见 [Android 验证](./android-verification.md)。

| 命令 | 重点 |
| --- | --- |
| `npm run verify:android-music` | 音频 Blob 生命周期、翻页、后台歌单、详情与播放 Promise 乱序、首屏恢复、自动衔接和新选歌。检查收藏与评分的来源、账号、字段顺序及已接受写入与离页、连续操作、迟到读取和恢复记录的交错。 |
| `npm run verify:android-music-back` | 弹层、全屏、搜索到根目录的分层返回，保留播放和目录上下文。迷你播放器、队列入口、设置、评分、焦点往返、手势取消与旧控件失效，覆盖关闭、重开、切歌和停用。 |
| `npm run verify:android-music-history` 和 `npm run verify:android-music-playlists` | 清空历史、创建、编辑、删除歌单、保存队列和增删歌曲。验证连续排序合并、回滚、容量释放、跨列表归属，以及关闭重开、导航和选歌抢先完成。失败允许重试，旧回执不得改写新页面。 |
| `npm run verify:android-music-rendering` | 私有 Chromium 使用实际音乐页和 CSS。检查增量翻页、重试、取消、去重、播放标记、屏幕外布局、滚动、焦点、封面懒加载、长标题、44px 操作、匹配与版本标记、键盘激活、中文组合输入和请求乱序。 |
| `npm run verify:android-music-queue` | 300 和 1000 首队列的相邻移动与单曲移出。核对播放器、焦点、滚动、首尾按钮和计数，覆盖空态、预览、回执、回滚与失效控件。 |

全屏检查随返回和渲染入口运行，验证迷你播放器入口、设置与评分、Tab 和 Escape、深列表位置及后台歌曲节点零重建。队列检查也随渲染入口运行，比较整页重绘和局部重编号对 DOM 创建、修改与读取次数的影响，并用实际布局文字核对 01、99、100、1000 的 CSS 序号。受控浏览器无法代替真机播放、TalkBack 或 Android 输入法兼容性验收。
