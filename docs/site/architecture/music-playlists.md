---
title: 播放队列与歌单排序
description: 何时移动歌曲会写回歌单，服务端如何处理部分顺序，两端怎样使用排序回执。
status: maintained
verified_at: 2026-12-13
sources:
  - src/platform/server/http-app.js
  - src/modules/music/server/routes.js
  - src/modules/music/server/m3u.js
  - src/modules/music/server/store.js
  - src/modules/music/server/serializers.js
  - src/modules/music/server/progress-receipts.js
  - public/modules/music/player/engine.js
  - public/modules/music/music-progress-writer.js
  - public/modules/music/progress-session.js
  - android-client/www/modules/music/progress-transport.js
  - public/modules/music/api.js
  - public/modules/music/actions.js
  - public/modules/music/music-page.js
  - public/modules/music/prefs.js
  - android-client/www/modules/music/music-views.js
  - tests/verify_music_playlist_order.mjs
  - tests/verify_music_summary_reuse.mjs
  - tests/verify_music_request_ownership.mjs
  - tests/verify_music_reader_requests.mjs
  - tests/verify_android_music_playlist_requests.mjs
  - tests/verify_android_music_playback_requests.mjs
  - tests/verify_android_music_transition_requests.mjs
  - tests/verify_music_playback_lifecycle.mjs
  - tests/verify_music_progress_clients.mjs
  - tests/verify_music_progress_requests.mjs
  - tests/verify_music_progress_order.mjs
  - package.json
---

# 播放队列与歌单排序

播放队列决定接下来播放什么。歌单保存一组曲目及其顺序。用户从队列中移除一首歌后，这首歌仍可保留在原歌单。

## 哪些移动可以写回

| 操作 | 保存行为 |
| --- | --- |
| 播放某张歌单，在该歌单内调整关联队列 | 发送排序请求。只剩部分曲目时也可以提交。 |
| 保留原队列，浏览另一张歌单 | 浏览操作不会把原队列的排序写给新歌单。 |
| 从另一个列表加入新曲目，随后回到原歌单 | Web 和 Android 都只在本地调整队列。跨列表混合以后，原歌单也不能接收这份顺序。 |
| 跨列表多选，所选曲目全在队列里 | 没有新增成员，保留原归属。 |
| Android 恢复上次保存的播放队列 | 只有保存的服务器、账号和歌单来源与当前环境匹配时，才能向该歌单保存顺序。缺少歌单来源的旧记录只能在本地调序。 |
| Android 歌单读取失败后，从链接加入一首队列外的歌 | 本地队列可以继续播放和调序。由于无法确认该歌属于原歌单，调整后的顺序不再写回。 |
| 明确从歌单重新开始播放 | 以新选择的歌单确定队列来源。 |

例如，歌单甲的顺序为 A、P、B。正在播放 P 时保留 P，从歌单乙加入 X、Y，再回到甲调整 X 的位置。此时甲应保持 A、P、B。即使服务端会跳过 X、Y，误提交 P、X、Y 也会把 P 提到甲的首位。

## 服务端如何保存顺序

`PUT` 和 `PATCH` 都支持 `/api/music/playlists/{id}/tracks/order`。请求沿用主服务的来源与会话检查。携带的 `X-FanHao-Account-Owner` 与当前账号不一致时，入口返回 `409 ACCOUNT_CHANGED`，客户端应先重新确认账号。

请求体优先使用 `trackIds` 数组，也兼容 `tracks`。服务端去掉空 ID 和重复项，保留首次出现的顺序。它把属于该歌单的请求项排到前面，然后按原顺序追加其余成员。请求不增加或删除成员。

| 歌单原顺序 | 请求中的 ID | 写入顺序 | 可见 ID |
| --- | --- | --- | --- |
| A、P、B | B、P、B、X | B、P、A | B、P、A |
| A、P、B，P 暂不可用 | B、P | B、P、A | B、A |

排序、修正旧序号、更新歌单时间戳及生成回执都在同一次写事务中完成。序号不变的歌曲行跳过更新，歌单时间戳仍会更新。找不到歌单返回 404，空顺序或没有任何现有成员可排时返回 400。

## 两种成功响应

默认响应是完整歌单详情，包括曲目、汇总和筛选项。Web 和 Android 的排序请求带 `?return=receipt`，只取三个字段。

| 字段 | 含义 |
| --- | --- |
| `playlist` | 歌单元数据，含 `id`、`updatedAt` 和可见曲目数 `trackCount`。 |
| `trackIds` | 按保存顺序排列的全部可见曲目 ID。与详情查询一样，只包含状态为 `ok` 的曲目。 |
| `total` | 与 `trackIds.length` 和 `playlist.trackCount` 一致。 |

两端也接受旧服务返回的完整详情。只有列表仍属于当前歌单、曲目齐全且能逐项匹配时，客户端才会按确认顺序重排现有行，保留较新的评分和收藏。仅有歌单摘要时，客户端无法据此推断剩余成员的顺序。

连续移动时，同一歌单保留一个已发出的请求和最新一份待发顺序。当前调整失败时，按最近确认的顺序恢复仍在队列中的成员。若网络中断使结果不明，可重新读取歌单确认最终顺序。切换页面只影响回执能否更新当前界面，不能撤销服务端已落库的变更。

## Web 恢复和切歌

打开音乐馆时，客户端记下当前账号及其版本、队列和本机保存的播放记录。歌曲详情返回时会再次核对。若另一个标签页已经改动、重排或清空保存的队列，旧请求的成功或失败都不能把原队列写回。

切歌前会核对回执中的歌曲 ID 和音频地址。超时、返回了另一首歌或音频地址无效时，保留原记录供重试。自动恢复遇到 404 或 410 时，只有原记录仍有效才会移除相应歌曲。未登录时也会检查上次保存的歌曲。

同一页面内，同一账号版本对同一首歌的收藏写入依次发送。等待期间只保留最后一次尚未发送的选择，其他歌曲互不阻塞。评分有自己的写入顺序。确认收藏和评分时分别校验 ID 和字段值，先发出的列表或详情请求若稍后返回，会沿用已确认的相应字段。搜索列表可能因此切换[展示版本](./music-search.md#web-搜索如何选择歌曲版本)。

### 筛选结果仍在加载时

例如，刚点收藏就切到“收藏”筛选，服务器可能在收藏写入前已经生成了一张不含该曲的列表。只更新可见行的星标无法把缺少的歌曲放回正确的位置。

如果收藏或评分在切换视图后才确认，而且新视图的首屏仍在加载，页面会检查这次保存是否影响成员或顺序。收藏筛选、按收藏、评分或最近播放排序的曲库，以及依赖这些字段的智能歌单会在必要时重读首屏。普通标题排序不会仅因此重读。

重读沿用当前页面的请求，多次确认可合并。最多再读两次，期间仍反复变化时给出重试提示。追加页和已经显示的新视图不会因旧页面的保存回执而重新打开。

## 播放和进度回执

调整队列时，当前歌曲可以继续播放。播放器按播放代次、音频来源和当前歌曲核对 `play()` 的异步结果。换源、暂停或重新播放后，旧错误不会附到新歌曲。当前播放请求失败时，界面显示错误并允许重试。

Web 在暂停状态下恢复上次位置时，音频元数据和 `timeupdate` 事件只更新预览。仅打开再关闭页面不会占用另一个标签页的进度会话。播放、主动跳转或实际移动音频位置后，本页才能保存进度。主动跳转到零秒或与预览相同的位置也有效。

页面切到后台时，Web 会先尝试提交一次进度。如果音频还在播放，进度继续沿用原会话发送。隐藏本身不会抢占其他标签页后来获得的会话。真正离页后，旧页面的迟到事件不能重启发送。

Web 与 Android 客户端按来源和歌曲串行合并进度。捕获时固定账号、来源和序号，旧请求不能继承切换后的账号。普通请求总并发最多 4 个，最多保留 64 个键和 128 个播放回执。队列满时可另外保留一份当前歌曲的进度，等恢复后有空位再发送。

离页时优先发送当前歌曲的 keepalive 请求。退出请求共享 48 KiB 估算记录预算，最多 192 个在途。有效的 UUID 播放回执可在离页时重送，旧格式播放计数不会重复发送。只有实际 API 回执才能证明请求已完成，浏览器卸载和网络仍可能影响送达。

单曲详情和只读 `progress-clock` 提供服务器时钟。播放及显式跳转通过 `progress-session` 申领持久递增的会话开始时间。仍有效的当前会话可以复用，预留会话要在合法进度提交后才接管位置。旧会话和迟到序号不能覆盖新位置，较新序号可以合法向前回听。

SQLite 在同一事务中保存序号、位置和独立播放 UUID 回执。响应中的 `progressApplied` 和 `playedApplied` 分别说明位置和计数是否生效。会话及回执有效期为 24 小时，持久时钟下界防止回拨复活。会话总数最多 8192，每曲最多 128，播放回执最多 8192。系统只清理过期记录，容量用尽会明确拒绝写入。

未提供身份字段的旧客户端仍按到达顺序处理。旧自定义会话的同时间到达顺序规则不适用于服务端预留的会话。

## 验证

```powershell
npm run verify:music-playlist-order
npm run verify:music-summary-cache
npm run verify:music-requests
npm run verify:music-reader-browser
npm run verify:android-music-playlists
npm run verify:music-progress
```

这些验证使用合成歌单和隔离的 SQLite、浏览器或受控客户端环境。它们覆盖旧接口兼容、部分排序、连续移动失败、跨列表归属及回执乱序。音频解码和 Android 真机操作需要单独验证。其他入口见[音乐验证](../reference/music-verification.md)。
