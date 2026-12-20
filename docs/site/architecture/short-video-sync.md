---
title: 短视频增量同步
description: 下载器变更如何进入本地目录，作者关注如何提交、确认和恢复。
status: maintained
verified_at: 2026-12-19
sources:
  - src/modules/short-videos/download-manager/manager_core/library_sync.py
  - src/modules/short-videos/download-manager/manager_core/database.py
  - src/modules/short-videos/download-manager/manager_core/follow_sync.py
  - src/modules/short-videos/download-manager/manager_core/http_api.py
  - src/modules/short-videos/server/follow-outbox.js
  - src/modules/short-videos/server/follow-sync.js
  - src/modules/short-videos/server/quality-upgrades.js
  - src/modules/short-videos/server/routes.js
  - src/modules/short-videos/server/runtime.js
  - public/modules/short-videos/manage/manage.js
  - src/modules/short-videos/server/download-manager-change-journal.js
  - src/modules/short-videos/server/download-manager-metadata-sync.js
  - src/modules/short-videos/server/download-manager-sync-service.js
  - src/modules/short-videos/server/sync-worker.js
  - src/modules/short-videos/server/store.js
  - tests/verify_short_video_incremental_sync.mjs
  - tests/verify_short_video_follow_sync.mjs
  - src/modules/short-videos/download-manager/tests/test_manager_library_sync.py
---

# 短视频增量同步

下载管理器拥有采集与下载状态，主服务拥有展示目录和本地用户状态。主服务从下载库只读导入目录变更，通过 HTTP 把作者关注状态发给管理器。两个方向独立运行。

## 作者关注

按视频调用 `/api/short-videos/{videoId}/author-follow` 只改变本地兴趣。按作者调用 `PUT /api/short-videos/authors/{id}/follow` 则同时请求更新下载器里已有的作品主页。建议传入布尔值 `active`。两种操作仍使用本地共享身份。

主服务把本地关注、作品关注标记和待同步指令写在同一个事务里。返回 200 表示本地已提交。下载器不可用时，工作台显示待同步数量，主服务会退避重试。主服务重启后继续读取未确认记录。本地数据库写锁被占用时返回可重试的 503。

向同一个作者地址发送 GET 可核对本地 `active` 和最近一条作者指令的 `managerSync`。按视频修改过兴趣后，两者的目标值可能不同。只有当前下载器已确认且目标值仍与本地一致时，`managerUpdated` 才为真。

| `managerSync.status` | 含义与处理 |
| --- | --- |
| `pending` | 等待确认。若 `reason` 为 `upgrade_required`，请升级下载器。 |
| `synced` | 下载器已确认该指令。用 `matchesLocal` 核对本地状态是否仍一致。 |
| `unmatched` | 作者缺少可用标识，或下载器没有匹配的作品主页。不会新建主页。 |
| `local_only`、`not_configured` | 只有本地记录，或没有配置下载数据库。 |
| `attention` | 同步目标已更换或指令被拒绝。核对下载器、数据目录和当前意图后重新提交。 |

同一作者只保留最新指令。下载器通过 `POST /api/profiles/follow` 校验目标，按来源、作者和递增序号处理请求。主页更新和回执一起提交。丢失响应后重放会得到已保存的回执，旧序号不能覆盖新状态。停止主服务会取消发送并保留未确认记录。

高清重下仍通过本机管理员接口直接写下载队列，支持下载器停机期间排队。若队列正忙，调用方收到可重试的 503，需稍后再提交。

## 来源变更

下载器初始化迁移安装事务触发器，作品元数据、来源关系和作者资料分别记录变更。同一实体多次修改只保留最新序号，删除保留记录；业务事务回滚时，投影和日志也回滚。

| 数据 | 用途 |
| --- | --- |
| `library_sync_state` | 日志版本和来源代际；修复缺失触发器时生成新代际 |
| `library_sync_changes` | 按实体合并的最新变更序号，包括删除记录 |
| `library_sync_memberships` | 轻量来源关系、最后观测时间和缺失标记 |

关系投影避免更新观测时间时读取作品的大段 JSON。任务心跳、重试次数和无关设置不触发资料同步。

## 批次与恢复

主服务默认每分钟检查日志，在同一 WAL 快照中按序号取最多 500 条变更，按作品和作者索引读取受影响记录。目标数据和持久游标在同一事务中提交；失败回滚后可重试，快照期间的新写入留给下一批。

首次迁移、来源代际变化或导入范围变化时，分批核对旧目录关系并消费初始化日志。有积压时让出执行机会后继续下一批，每批释放目标库写锁；停止服务会取消后续批次。没有变更时只读日志头和游标，不执行全库关系、最大时间戳或封面核对。

来源删除只更新资料关系，不删除本地媒体；本地用户动作保留原有优先级。作品导入后重新核对这些作品涉及的作者，防止旧下载记录覆盖较新的昵称或账号状态。封面清理只核对本批涉及的作品。

## 部署与验证

先升级并初始化下载管理器，再升级主服务。关注同步需要管理器 HTTP 地址与本机下载数据库指向同一个实例。只升级主服务时，旧管理器缺少关注接口，待发记录会保留。

`npm run verify:short-video-follow-sync` 需要 Node.js 和 Python。它使用临时 SQLite、合成记录和随机本机端口，检查事务回滚、锁竞争、回执丢失、重启重放、状态切换及离线高清重下。

先通过下载器的初始化迁移安装日志，再让主服务加载新代码。旧下载器尚未安装日志时，自动同步返回升级提示并停止全量回退；显式导入旧数据库仍保留兼容入口。第一次投影初始化会读取已有来源记录，这是一次性迁移成本。

`npm run verify:short-video-sync` 使用临时 SQLite 和合成媒体验证分页初始化、更新与删除、回滚、并发提交、重启和查询预算，并比较进程逻辑读取量。逻辑 I/O 包含系统缓存命中的读取，不等于物理磁盘吞吐。下载器初始化另由 `tests.test_manager_library_sync` 与 `tests.test_manager_database_lifecycle` 验证。

回到[数据与请求流](./data-flow.md)或[验证矩阵](../reference/verification.md)。
