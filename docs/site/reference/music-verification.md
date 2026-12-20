---
title: 音乐验证
description: 选择歌单、播放、进度与曲库查询的验证入口，区分合成音频、临时数据库和真机验收。
status: maintained
verified_at: 2026-12-20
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
  - tests/verify_android_music_selection_overlap.mjs
  - tests/verify_music_playlist_create_replay.mjs
  - tests/verify_music_scale.mjs
  - tests/verify_music_metadata_smart_counts.mjs
  - tests/verify_music_artist_projection.mjs
  - tests/verify_music_playback_recovery.mjs
  - tests/verify_music_cover_async.mjs
  - tests/verify_music_facet_cache.mjs
  - tests/verify_music_lyric_search.mjs
  - tests/verify_music_m3u.mjs
  - tests/verify_music_playlist_order.mjs
  - tests/verify_music_summary_reuse.mjs
  - tests/verify_music_active_catalogue.mjs
  - tests/verify_music_empty_pages.mjs
  - tests/verify_music_progress_order.mjs
  - tests/verify_music_progress_requests.mjs
  - tests/verify_music_report_projection.mjs
  - tests/verify_music_rescan_worker.mjs
---

# 音乐验证

从仓库根目录运行下列命令。浏览器检查需要 Chrome 或 Edge，使用本机临时服务和合成曲目。涉及写入的服务端检查使用隔离的 SQLite 数据库。

## 播放和进度

| 命令 | 验证范围 |
| --- | --- |
| `npm run verify:music-playback-recovery-browser` | Chromium 解码合成 WAV。检查循环队列的手动切歌、播完后自动衔接，以及音频请求失败后手动重试同一首歌。 |
| `npm run verify:music-progress` | 检查服务端进度顺序、播放去重、会话过期、时钟回拨和旧库迁移。 |
| `npm run verify:music-progress-browser` | 使用受控音频和实际存储接口，核对切歌、离页补发、迟到回执和会话续期后的播放位置与次数。 |

离页检查只能确认本次请求写入了临时数据库。断网、系统终止进程和设备后台播放需要另行验收。

## 歌单和播放队列

| 命令 | 验证范围 |
| --- | --- |
| `npm run verify:music-playlist-create-browser` | 通过 Chromium、实际 HTTP 路由和临时 SQLite 创建歌单、导入 M3U，检查账号隔离、幂等回执、失败回滚、重启和删除后重试。 |
| `npm run verify:music-playlist-order` | 在内存 SQLite 中核对部分排序、暂不可用曲目、完整歌单与精简回执、旧序号和事务回滚。 |
| `npm run verify:music-m3u` | 检查网络主机与本地路径身份、编码路径、同名歧义和解析顺序。 |

排序写回与兼容规则见[播放队列与歌单排序](../architecture/music-playlists.md)。

## 曲库查询和扫描

`npm run verify:music-scale` 组合运行 M3U、歌单排序、歌词搜索、曲目与歌手查询、状态筛选和分页检查。按改动可单独运行以下命令。计时只用于诊断，真实曲库的延迟需另测。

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

### 翻页与状态写入交错

对照[翻页期间歌曲顺序变化](../architecture/music-search.md#翻页期间歌曲顺序变化)检查以下场景。

- `node tests/verify_music_played_sort.mjs` 通过两个连接在分页之间写入状态，核对第 121 首提前、原末行重复、移除收藏后空尾页，以及七类智能歌单的版本。
- `node tests/verify_music_active_catalogue.mjs` 让时间越过重温收藏的 30 天边界。成员变化才需要刷新，单纯推进时钟仍可续页。

## Android 界面和播放

`npm run verify:android-music` 会先同步静态资源缓存版本，可能改写 `android-client/www/`。脚本用私有 Chromium 打开 Android 音乐列表，检查加载列表时不下载音频，点歌后读取曲目详情并播放合成 WAV。设备音频输出和后台播放需在真机上验收，环境要求见 [Android 验证](./android-verification.md)。
