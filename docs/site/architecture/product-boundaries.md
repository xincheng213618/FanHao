---
title: 独立产品与文件工作流
description: 番号、短视频与聚合应用的启动、数据所有权及整理迁移界面。
status: maintained
verified_at: 2026-12-19
sources:
  - server.js
  - server-fanhao.js
  - server-short-videos.js
  - src/bootstrap/product-profile.js
  - src/bootstrap/server-config.js
  - src/apps/short-video-server.js
  - src/modules/short-videos/server/product.js
  - src/modules/fanhao/server/admin/product-processes.js
  - src/modules/fanhao/server/workflows/file-workflow-service.js
  - src/modules/fanhao/server/workflows/media-intake-service.js
  - src/modules/fanhao/server/workflows/routes.js
  - src/modules/fanhao/server/library/refresh-receipts.js
  - src/modules/fanhao/server/library/local-library-index-service.js
  - src/modules/fanhao/server/library/core-db-service.js
  - src/modules/fanhao/server/works/image-service.js
  - src/modules/fanhao/server/works/presenter-service.js
  - src/modules/fanhao/server/duplicates/index-cleanup.js
  - src/modules/fanhao/server/frame-order/runtime.js
  - src/modules/fanhao/server/frame-order/replace.js
  - src/modules/fanhao/server/frame-order/deletions.js
  - public/modules/fanhao/duplicates/app.js
  - public/modules/fanhao/frame-order/app.js
  - public/modules/fanhao/file-workflows/intake.js
  - public/js/player-page.js
  - public/modules/fanhao/file-workflows/intake-job-lookup.js
  - src/modules/fanhao/server/people/person-organization-service.js
  - src/modules/fanhao/server/works/work-local-mutation-service.js
  - tools/fanhao_file_workflows.mjs
  - tests/verify_product_boundaries.mjs
  - tests/fixtures/product-process.mjs
  - tests/verify_core_image_store.mjs
  - tests/verify_work_info_cache_recovery.mjs
  - tests/verify_file_workflows.mjs
  - tests/verify_media_intake.mjs
  - tests/verify_library_refresh_receipts.mjs
  - tests/verify_duplicate_index_cleanup.mjs
  - tests/verify_frame_order_workbench.mjs
  - tests/verify_web_player_lifecycle.mjs
---

# 独立产品与文件工作流

同一份源码提供聚合应用、番号产品和短视频产品三个启动入口。各产品拥有自己的业务数据库、任务记录、配置与缓存；HTTP、鉴权、文件响应等基础代码可以复用。

## 当前运行边界

| 入口 | 默认端口 | 加载的业务 | 默认数据目录 |
| --- | --- | --- | --- |
| `npm start` | 29998 | 全部已发现模块 | `data/` |
| `npm run start:fanhao` | 29997 | 番号及其管理模块 | `data/products/fanhao/` |
| `npm run start:short-videos` | 29996 | 短视频 | `data/products/short-videos/` |

注册器在导入前过滤未启用模块。番号入口不要求安装短视频、图库或影视的业务源码；短视频入口不加载番号库。Web 导航读取产品信息，独立短视频页只显示本产品入口。

聚合应用仍在一个进程内装配各业务；本轮没有引入跨服务网关、统一业务数据库或新的 Android 安装包。代码仍在同一仓库，尚未制作独立发布包。

```text
聚合入口 ── 番号运行时 ── 番号库、图片库、文件任务记录
         ├─ 短视频产品 ── 短视频库、设置、缓存 ── 下载管理器
         └─ 其他已注册模块

番号入口 ── 番号运行时 + 管理模块
短视频入口 ── 短视频产品
```

8765 下载管理器属于短视频产品，继续作为独立 Python 进程管理。现有同步还需要下载器 SQLite 的文件访问，因此“查看服务与下载器跨机器部署”尚需后续把这部分协议改为 API。

主服务将作者关注保存在本地，再向下载管理器发送最新目标。按视频关注只影响本地。回执、失败恢复与升级顺序见[短视频增量同步](./short-video-sync.md)。

115 属于番号下载链路。本轮处理的是 **115 下载到本地之后** 的文件整理和迁移，未接管 115 登录、离线下载或下载任务调度。

## 配置独立部署

下列命令会启动真实服务并初始化运行数据。先准备产品目录、媒体根目录和备份，确认配置后再运行。两个入口默认读取仓库 `.env`；独立部署可设 `FANHAO_LOAD_ENV=0` 避免继承聚合应用配置。

番号沿用现有核心库初始化与迁移机制，必须提供已初始化的番号库；入口会拒绝缺失数据库，避免悄悄创建一个无法使用的空库。不要把两个正在运行的实例指向同一个业务库、任务目录或同一批待迁移文件。

```powershell
# 在独立 PowerShell 窗口配置；示例目录应先准备好。
$env:FANHAO_LOAD_ENV = '0'
$env:PORT = '29997'
$env:FANHAO_DATA_DIR = (Resolve-Path '.\deploy\fanhao\data').Path
$env:FANHAO_CORE_DB = Join-Path $env:FANHAO_DATA_DIR 'fanhao-core-v2.sqlite'
$env:FANHAO_CORE_IMAGE_DB = Join-Path $env:FANHAO_DATA_DIR 'fanhao-core-images.sqlite'
$env:LIBRARY_ROOTS = (Resolve-Path '.\deploy\fanhao\library').Path
$env:FANHAO_WESTERN_ROOTS = (Resolve-Path '.\deploy\fanhao\western').Path
npm run start:fanhao
```

短视频首次启动可初始化自己的数据库。媒体目录、下载器库和服务 URL 必须指向这一个产品的配置；下列查看服务不会启动或停止下载器。

```powershell
# 使用另一个 PowerShell 窗口。
$env:FANHAO_LOAD_ENV = '0'
$env:PORT = '29996'
$env:FANHAO_DATA_DIR = (Resolve-Path '.\deploy\short-videos\data').Path
$env:FANHAO_SHORT_VIDEO_DB = Join-Path $env:FANHAO_DATA_DIR 'short-videos.sqlite'
$env:FANHAO_SHORT_VIDEO_ROOTS = (Resolve-Path '.\deploy\short-videos\media').Path
$env:FANHAO_DOUYIN_DOWNLOAD_MANAGER_DB = (Resolve-Path '.\deploy\short-videos\downloader\douyin_downloads.sqlite').Path
$env:FANHAO_DOUYIN_DOWNLOAD_MANAGER_URL = 'http://127.0.0.1:8765'
npm run start:short-videos
```

短视频数据库旁的 `short-video-settings.json`、`short-video-cache/` 由短视频产品管理。未保存新设置时兼容读取原 `app-config.json` 的转码并发数；后续短视频设置写入自己的配置。旧共享缓存不会自动搬迁或删除。

## 媒体工作台与维护

聚合应用和独立番号均提供 `/fanhao/file-workflows/intake` 的视频洗版工作台。追加 `?mode=subtitle` 可进入字幕工作台。已入库作品可从作品详情发起“作品迁移”，由 `work_move_jobs` 同步数据库关系与文件路径。

入库、人物整理或 A 标记冲突提示中如有入库任务编号，请在服务电脑上以本机管理员身份打开洗版工作台，进入“迁移记录”，粘贴编号或整段提示并点击“定位任务”。也可展开“查看历史失败记录”，每页最多 30 项。定位只读取任务信息。

最近 30 条记录之外，排队中、执行中、中断和已提交待收尾的任务仍出现在队列。未排队的失败任务可从历史重新定位。先核对源文件、目标位置和失败原因，再决定是否重试。已提交的任务只继续收尾，收尾可能包含清理原文件或备份。

通用文件整理与迁移可通过 CLI `tools/fanhao_file_workflows.mjs` 运行。必须显式传入 `--data-dir`、`--root` 和 `--core-db`。CLI 以只读方式查询核心库，保护已入库文件。运行 `--help` 可查看预览和按计划 ID 执行的参数。

## 文件已处理，馆藏待刷新

文件或索引已经变更，页面可能还在显示上次装载的馆藏。看到“待刷新”时，可从原工作台重试。只刷新馆藏会重新装载索引与缓存，不会再次复制、改名、删除文件或清理失效索引。

| 入口 | 怎样处理 |
| --- | --- |
| 视频洗版的“执行队列” | 认准原任务的“仅刷新馆藏”。如还要设置 A 标记，单独点击“继续设置 A 标记”，这一步可能改目录名。 |
| 视频洗版或字幕工作台 | 导入、复制或移除馆藏字幕后，服务会先尝试刷新，失败后再自动重试一次。仍有提示时点击“仅刷新馆藏”。 |
| 播放器的标签订正 | 从原任务继续。只刷新后会重新核对所选视频的 LTX、C、U 标签。读回结果不一致时，先核对当前标签。 |
| MP4 帧序检查 | 批次结束后会尝试刷新。若提示待刷新，点击“仅刷新馆藏”。重下清单同步异常有单独提示。 |
| 重复文件比对 | 失效索引已经清理，候选为空也可点击“仅重试馆藏刷新”。 |

**注意区分“重试收尾”和“仅刷新馆藏”。** 收尾仍可能清理原文件或备份。旧删除任务只有在操作类型、已提交的删除结果和旧版明确的刷新失败记录都吻合时，才可补认文件清理完成。缺少这些证据时仍执行原收尾校验。

洗版任务通过 `media_intake_jobs.plan_json` 分别记录清理和刷新进度。帧序、重复清理与馆藏字幕使用 `library_refresh_receipts`，在索引事务内按流程更新版本，每个流程保留一行。读回执不会初始化表。重试只确认对应流程的版本，刷新期间若有新提交，新版本会继续显示待刷新。数据库暂时不可用时请恢复连接后再核对。

## 验证与下一步

```powershell
npm run verify:products
node tests/verify_product_boundaries.mjs --browser
npm run verify:file-workflows
npm run verify:file-workflows-ui
npm run verify:library-refresh
npm run verify:frame-order
npm run verify:duplicates
npm run verify:web-player-browser
```

产品验证在临时源码副本、临时 SQLite 和随机端口测试独立启动、聚合启动、模块隔离与停机。文件任务和媒体洗版验证使用合成小文件，覆盖路径校验、冲突、源文件变化与中断恢复。

`verify:web-player-browser` 在独立浏览器中加载播放器，用模拟媒体事件核对直接播放、兼容播放和进度回传。标签订正后的馆藏刷新和真实视频解码需要另行确认。

### 复测刷新耗时

核心库初始化时会检查 `local_works` 和 `work_people`。已有以 `work_id` 开头的主键或完整索引就复用，缺失时才补建。旧库首次补建可能增加启动时间。人物缺头像时，若本批查询已确认作品没有封面，且没有已知远程图，就跳过该作品的详情查询。断库、查询失败和旧缓存中的空值仍走原有回退路径。

可选运行 `node tests/verify_product_boundaries.mjs --profile-refresh`。它为同一位无封面人物生成 100、2,000、5,000 部作品，最后仅在临时库中去掉这两个索引，再测 5,000 部作为对照。每组预热一次，输出五次测量的中位数，单位为毫秒。

| 指标 | 计时范围 |
| --- | --- |
| `reloadMs` | 从发起刷新请求到收到确认 |
| `visibleMs` | 从发起刷新请求到作品详情 API 读到新片名，不含浏览器绘制 |
| `loopPeakMs` | 刷新和读取详情期间，服务进程事件循环的峰值延迟 |
| `replayMs` | 再次提交已确认版本的请求耗时 |

该场景用于定位关联查询和同步加载的开销。人物分布、缓存状态及机器负载都会影响结果，计时不作为通过门槛。

### 后续迭代

后续迭代可依次完成：下载器文件同步的 API 化、115 下载适配器、番号装配入口继续内聚、按产品打包发布和独立 Android 客户端。每一步保留聚合装配方式，不引入共享业务库。
