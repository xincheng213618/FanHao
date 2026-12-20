---
title: 作品 A 标记网页验证
description: 核对 A 标记保存时的原位更新、失败恢复、目录路径、读取归属、预取缓存和筛选续页。
status: maintained
verified_at: 2026-10-30
sources:
  - public/app.js
  - public/modules/fanhao/work-cards.css
  - public/modules/fanhao/people-page.js
  - public/modules/fanhao/code-prefix-page.js
  - public/modules/fanhao/features/studios/studio-page.js
  - public/modules/fanhao/features/collections/collection-page.js
  - public/modules/fanhao/search-request-service.js
  - public/js/api.js
  - src/modules/fanhao/server/works/work-local-mutation-service.js
  - src/modules/fanhao/server/works/presenter-service.js
  - tests/verify_fanhao_favorite_updates.mjs
  - tests/verify_fanhao_local_marker_updates.mjs
  - tests/verify_fanhao_requests.mjs
  - tests/verify_fanhao_collection_paging.mjs
  - package.json
  - tests/run_verification.mjs
---

# 作品 A 标记网页验证

在作品上添加或移除 A 标记时，同一笔保存只发送一次请求。失败后仍显示最近确认的标记状态，可以重试。保存期间发起的新查询或收藏操作有独立的结果。

## 保存失败后的恢复

当前保存失败时，作品卡片提供错误原因和重试入口。重试不会打开播放页，也不会重复提交仍在进行的保存。

重试沿用原先的添加或移除意图。再次失败时显示新原因，有效确认后清除错误。切换查询后，迟到的失败不能覆盖当前搜索错误或用户尚未提交的草稿。

## 标记与路径

真实服务的 A 标记会重命名本地目录，并更新数据库和内存路径。网页验证通过私有合成服务接收 POST，不调用真实标记接口或修改用户文件。

| 回包内容 | 客户端处理 |
| --- | --- |
| `localMarkers`、`directoryName`、`relativePath` | 合并到原记录、当前列表、已知资料库副本及当前详情。公开目录名可能已经去掉 `[A]`，不依靠显示名称推断标记。 |
| `videos`、`images`、`infos` | 按文件 ID 更新 `sourcePath`、`relativePath`；保留较新的成员、标题与进度。 |
| 收藏、评分、封面、标题及其他元数据 | 保留当前值，避免迟到的完整作品 DTO 回退其他操作。 |

保存前发出的读取仍可能返回旧路径。按作品和文件 ID 合并已确认的标记与路径时，保留先前快照、总数和游标。精简响应没有媒体数组时，不补入局部文件列表。读取完成、失败或取消后，新请求不再继承这次修正。

## 筛选与请求归属

`localMarkedA` 筛选和精确 `[A]` 搜索可能因标记变化而增减成员。确认后从偏移量 0 重新读取当前结果，后续页按新结果继续。旧响应不能把已取消标记的作品带回来。

刷新保留当前查询、排序和路由语义。片商读取刷新实际请求的目标与系列；搜索刷新保留原 push、replace、skipRoute 行为及未提交草稿，并使用新的请求归属。历史导航正在等待资料库时，迟到标记不能重启旧条件。

保存期间切换到 A 筛选或 `[A]` 搜索，即使新结果已先返回，确认后也应按当前条件刷新。验证同时覆盖空结果、已含其他成员的列表和已追加的列表。若较新的读取失败，保留它的错误和重试入口。

有效确认后，搜索、人物、片商和收藏页的未消费预取缓存失效，包括已完成的空结果；`changed:false` 的有效回包也执行该步骤。已消费并交给前台的读取保持原请求归属，不因清缓存被取消。失败或无效回包保留缓存；清缓存本身不发起 GET，不取消新的草稿预取计时器。

## 验证入口

| 入口 | 范围与证据 |
| --- | --- |
| `npm run verify:fanhao-favorite-browser` | 用合成 API 检查收藏、移夹、人物多选、标记保存与重试，核对旧回执和新操作的先后顺序。 |
| `node tests/verify_fanhao_local_marker_updates.mjs` | 单独运行标记场景与元数据、API 检查。加 `--metadata-only` 可以只运行 Node 部分。 |
| `npm run verify:fanhao-requests` | 包含上述元数据与 API 检查，并保留请求／分页及删除回执检查；实际前台 hook 检查覆盖等待、缓存和预取消费、取消清理及片商目标。缓存检查覆盖已完成空结果、未消费在途请求和已消费前台请求；集合分页和普通收藏写入覆盖分页归属和重复写入。变更检测也会选择相应 Node 与浏览器入口。 |

筛选续页检查会在确认前后改变成员，核对重新读取的起点、后续偏移和最终作品 ID，避免分页边界漏项或重复。缓存检查区分已完成的空预取、尚未完成的请求和已供当前页面使用的结果。

## 对照与限制

浏览器只连接私有服务，以合成作品、文件路径和封面检查请求与回执。真实目录重命名、磁盘写入和正式资料库性能需要单独验证。
