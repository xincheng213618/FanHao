---
title: 磁盘空间与扫描缓存
description: 区分容量查询、缓存搜索和手动扫描，判断超时后应重读哪项数据。
status: maintained
verified_at: 2026-12-13
sources:
  - server.js
  - src/platform/server/static-files.js
  - src/modules/fanhao/server/disk-usage/runtime.js
  - src/modules/fanhao/server/disk-usage/routes.js
  - src/modules/fanhao/server/disk-usage/store.js
  - src/modules/fanhao/server/disk-usage/scan-worker.js
  - public/modules/fanhao/disk-usage/index.html
  - public/modules/fanhao/disk-usage/app.js
  - public/js/read-timeout.js
  - tests/verify_disk_usage.mjs
  - tests/verify_disk_usage_browser.mjs
  - tests/verify_disk_usage_search_browser.mjs
  - tests/run_verification.mjs
---

# 磁盘空间与扫描缓存

打开 `/disk-usage` 后，磁盘卡片可以显示当前容量，目录列表和占用图使用上次扫描保存的结果。新文件还没出现在列表里时，先看页面上的缓存时间。浏览目录、搜索和重试读取都不会自动遍历磁盘。

## 哪些操作会访问磁盘

| 操作 | 数据来源 | 失败后如何处理 |
| --- | --- | --- |
| 查看磁盘卡片 | `summary` 查询容量、已发布的缓存和最近的扫描任务 | 容量查询有并发和时间限制。暂时无法获取容量时，已有缓存仍可浏览。 |
| 展开文件夹 | `tree` 按监控范围和目标路径读取 SQLite 缓存 | 若旧链接指向已经失效的文件夹，页面尝试回到该磁盘根目录。普通读取失败可重试原目标。 |
| 查找文件或文件夹 | `search` 按缓存中的名称匹配 | 一块磁盘失败时，其他结果仍可使用。重试只读取失败的磁盘。 |
| 打开或定位 | 服务端校验来源、缓存路径和文件当前状态，再请求系统处理 | 回执中的操作和路径都要匹配。页面只能确认系统操作已请求。回执不明时先检查实际结果，页面不会自动重发。 |
| 手动刷新缓存 | 本机管理员确认后，服务端检查根目录并启动扫描线程 | 旧缓存继续提供浏览和搜索。扫描失败时查看任务提示，不必为了重读旧数据再扫描一次。 |

## 搜索和读取超时

搜索词至少两个字符。可以只查当前磁盘，也可以查全部已有缓存的磁盘。页面最多同时读取三块磁盘，合并后最多显示 120 项。若搜索链接指向尚无缓存的磁盘，首次扫描发布后会继续执行原查询。

每次缓存读取等待至多 15 秒，包含接收和解析响应正文的阶段。超时会释放搜索名额，后续磁盘可以继续读取。更换查询、范围或目录后，原请求即使稍后才返回，也不能替换新的结果。

## 扫描完成后如何切换

1. 页面只在确认后提交一次扫描请求。同一个服务实例同时只运行一个磁盘扫描任务。扫描线程写入单独的 SQLite 文件，并在结束前复核根目录和允许访问的链接目录。
2. 如果 15 秒内没有收到有效的启动回执，页面查询任务摘要以核实状态。等待回执超时不会取消服务端任务，也不会自动发起第二次扫描。
3. 服务端检查扫描标识、输出路径和结果文件，再更新指向新缓存的清单。页面按扫描标识区分新旧结果。上一轮轮询的迟到响应不能结束新任务。
4. 新缓存已经发布但首次读取失败时，页面保留可用的旧目录并继续检查。正在搜索时，只更新缓存有变化的磁盘。

服务开始停止后，未完成的扫描不能再更新进度或替换清单。并发停止请求一起等待扫描线程退出，确认退出后才清理未发布的文件。旧实例的延迟清理不会删除下一次扫描的输出。

## 隔离验证

```powershell
npm run verify:disk-usage
node tests/verify_disk_usage_browser.mjs
node tests/verify_disk_usage_search_browser.mjs
```

第一项使用临时目录、合成文件和隔离的数据库验证扫描、发布和存储。后两项在私有 Chromium 中用模拟接口检查目录切换、键盘焦点、部分失败、迟到回执和搜索恢复。受控时钟用于核对超时边界，不能据此推断实际磁盘的扫描时长。更多入口见[网页交互验证](../reference/web-verification.md)。
