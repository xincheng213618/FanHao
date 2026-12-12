---
title: 小说书架、进度与章节目录
description: 区分 Android 离线导入与服务端章节目录，核对阅读状态、字数榜更新和稀疏章节的定位方式。
status: maintained
verified_at: 2026-12-13
sources:
  - public/modules/novels/bookmarks.js
  - public/modules/novels/bookmark-shelf.js
  - tests/verify_novel_bookmarks.mjs
  - tests/verify_novel_reader_requests.mjs
  - android-client/www/modules/novels/novel-views.js
  - android-client/www/js/local-novels.js
  - src/modules/novels/server/store.js
  - tests/verify_android_novel_mobile_ui.mjs
  - tests/verify_android_novel_catalog_filter.mjs
  - tests/verify_novel_storage.mjs
  - tests/verify_novel_reading_page.mjs
  - tests/verify_novel_recent_reading.mjs
  - tests/verify_novel_summary_cache.mjs
  - tests/verify_novel_empty_pages.mjs
  - tests/verify_novel_catalog.mjs
  - package.json
---

# 小说书架、进度与章节目录

Android 离线书架的「目录」用来从设备选择一个文件夹。书籍详情和阅读器里的章节目录用来定位正文。排查书架缺书时，先确认用户打开的是设备上的离线书架，还是主服务返回的小说库。

## Android 离线导入

1. 离线书架同时提供「导入 TXT」和「目录」。只有原生插件同时提供 `openTextDirectoryPicker` 与 `readScannedTextFile` 时才显示目录按钮。检查普通浏览器页面无法验证原生选目录的能力。
2. 在系统选择器里选取可读文件夹。客户端请求最多扫描 5,000 个文件、32 层目录和 20,000 个节点。达到上限时，结果可能不完整。目录无法访问、没有候选 TXT 和部分子目录失败会显示不同提示。
3. 从扫描结果中选择要导入的文件。确认后客户端按文件读取并保存到本机书架。若取消扫描或放弃选择，导入流程结束。导入期间两个入口都禁用，界面区分扫描和导入。

## 服务端阅读列表

`listBooks` 只列出有效书籍。`reading=1` 筛选检查是否有阅读记录，待确认的旧进度也会入选。它可以与 `readingStatus` 同时使用，两个条件取交集。

| `readingStatus` | 进入结果的条件 |
| --- | --- |
| `unread` | 没有阅读记录。 |
| `reading` | 进度可用，尚未读完。 |
| `finished` | 进度可用，读到最后一章末尾。 |
| `review` | 有记录但需要重新确认，例如记录引用了旧目录版本。 |

进度可用需要状态为 `resolved`、目录版本与当前书籍一致、章节序号大于零。判断读完还要求章内比例达到 1。若记录与书籍均有章节 ID，直接比较记录与末章的 ID。否则取现存章节最大序号，缺少该值时才回退到书籍记录的章节数。旧书库的章节序号可以有缺口。

### 计数和排序

- 单独筛选 `reading=1` 时，计数从阅读记录出发，按主键找到书籍。孤立记录和失效书籍不计入结果。按阅读时间分页还会核对表结构和索引条件。
- 对 `readingStatus=reading` 和 `finished`，书籍表至少有 8,192 行且阅读记录至多 128 行时，才考虑从记录表开始查询。还需确认原计划扫描书籍，改写后能按索引查书。已有合适查询计划时沿用它。
- `review` 对应的门槛是书籍表至少 1,025 行，阅读记录至多 1,024 行。没有记录的 `unread` 仍需从书籍出发。
- 对这些状态筛选，若切换扫描顺序会改变排序键相同的书籍顺序，分页继续使用原查询。计数和分页在同一读快照内完成，返回原有的 `sourceRealm`、`listRevision` 和偏移信息。

### 字数榜和作者页

按 `chars` 排序时，先按字数降序，再按书名 `NOCASE` 升序。标准表扫描下，并列书籍按数据库行号升序排列。已有有效静态汇总、至少 4,096 本有效书、单页至多 256 本且请求完全落在前 1,024 个名次内时，可以复用排名。只保留 1,024 个行号，占 8 KiB。每次仍按当前快照读取正文之外的书籍信息与进度。

只有选择全部分类、未指定关键词和作者、未启用阅读筛选时才能复用排名。表结构、查询计划或页长度不符合条件时使用原查询。

作者页可以复用总数、分类和来源汇总。数据库或 WAL 文件、来源、表结构、扫描标记和读取版本变化后，旧汇总失效。若作者页无法确认文件状态，本次直接读取，不登记缓存。作者分组、排序和近期阅读仍按请求计算。作者筛选的索引和旧库兼容见[小说作者查询](./novel-author-queries.md)。

## 章节定位

`catalog` 先核对书籍和请求提供的来源、目录版本，再按章节标题或序号筛选。普通分页默认每页 120 章，可指定 20 至 200 章。章节目录返回的筛选总数只用于定位，不会覆盖书籍原有的章节总数。

无关键词且未请求全量目录时，可用 `anchor` 指定目标章节序号。服务端在请求指定的排序方向上数出排在目标之前的章节，再计算目标所在页。假设序号从 19 直接跳到 100，升序、每页 20 章时，第 100 章仍在第一页。靠近末尾且章节顺序唯一时，服务端可以从另一端读取同一页，再恢复展示顺序。

计数结果为零时，常规分页语句会加上恒假条件，保留参数校验和错误处理。符合条件的大目录搜索也可以一次收集匹配项并取得总数与分页。两条路径都在同一读快照中定位。

### Android 离线章节筛选

每段显示 80 章。先输入「第 9」，再输入「第 99」时，所有可能命中的章节都在上一批结果中。退格或改用其他关键词时，客户端会重新检查完整目录。标题和章节序号都参与匹配。切换倒序只需取出当前段再反转，最后一段可能不足 80 章。

标题小写转换的结果只供当前目录使用。章节改名、增删或换序后，即使仍传入同一个数组，也会重新匹配。远程目录由服务端筛选和分页。

### 在书内搜索正文

搜索中英文混排的正文时，服务端可以先用不含大小写字母的连续片段缩小检查范围。例如，搜索「第07号A」时，SQLite 可以先筛出包含「第07号」的章节，再由 JavaScript 按完整关键词核对。没有合适的片段时会直接核对全文。每次最多返回 20 个匹配章节。

有些旧库将正文保存为二进制数据。阅读、搜索和导出 TXT 时，服务端会解码其中有效的 UTF-8 正文。搜索会跳过无法解码的二进制内容。读取不会改写数据库，重新导入仍按原始存储类型校验，失败时回滚。

## Web 书签和键盘焦点

阅读器、书籍详情和书签列表按书签身份追踪焦点。其他标签页移除当前书签时，原来的删除按钮会消失，焦点回到书签摘要或筛选输入框。此时再按 Enter 不会误删相邻书签。只有在本页主动移除并保存成功后，才可以继续用键盘移除相邻项。

例如，一章里有 20% 和 65% 两条书签。光标停在 65% 的移除按钮时，另一页先删掉这一条。即使旧按钮还没收到存储事件，点击时也会重新读取书签，保留 20% 的位置。

## 隔离验证

以下命令使用合成书籍和独立测试环境，部分检查会写入临时 SQLite。移动端界面测试覆盖窄屏布局和按钮交互。系统文件选择器、设备授权和实际读取速度仍需在 Android 设备上确认。

~~~powershell
npm run verify:android-novel-ui
npm run verify:android-novel-catalog-filter
$env:FANHAO_NOVEL_VERIFY_SYNTHETIC_ONLY = '1'
node tests/verify_novel_storage.mjs
npm run verify:novel-bookmarks-browser
npm run verify:novel-summary-cache
npm run verify:novel-catalog
~~~

返回[列表、搜索与统计](./list-queries.md)。
