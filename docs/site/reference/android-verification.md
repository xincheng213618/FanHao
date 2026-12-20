---
title: Android 验证环境与边界
description: 准备 Android 客户端检查依赖，区分受控浏览器、宿主 JVM、APK 构建和真机验收。
status: maintained
verified_at: 2026-11-05
sources:
  - package.json
  - android-client/package.json
  - tests/run_verification.mjs
  - tests/verify_native_short_video_actions.mjs
  - tests/verify_android_short_video_list_lifecycle.mjs
  - tests/verify_android_short_video_back.mjs
  - tests/verify_android_short_video_suggestions.mjs
  - tests/verify_android_storage_metrics.mjs
  - tests/verify_android_photo_categories.mjs
  - tests/verify_android_mobile_action_sheet.mjs
  - android-client/www/js/mobile-action-sheet.js
  - tests/verify_android_media_viewer.mjs
  - android-client/www/js/media-viewer.js
  - tests/verify_android_novel_categories.mjs
  - tests/verify_android_music_search_filters.mjs
  - tests/verify_android_music_list_rendering.mjs
  - tests/verify_android_music_fullscreen_rendering.mjs
  - android-client/www/modules/music/music-views.js
  - tests/verify_android_music_back.mjs
  - android-client/www/modules/music/music-playlist-view.js
  - android-client/www/modules/music/music-library-sort.js
  - tests/serve_android_gallery_navigation_fixture.mjs
---

# Android 验证环境与边界

Android 客户端检查同时包含源码核对、受控页面和宿主 JVM fixture。运行前先按[验证矩阵](verification.md)选择对应行为，再核对本页的依赖和副作用。脚本通过不表示已经构建、安装或完成真机验收。

## 检查入口与依赖准备

| 命令 | 注意事项 |
| --- | --- |
| `npm run setup:android-verification` | 显式在 Android 目录执行 `ci --include=dev --ignore-scripts --no-audit --no-fund`；需要包源访问并改写其依赖目录。首次运行或锁文件变化后执行。 |
| `npm run verify:android-security` | 使用已有 Android 依赖运行安全检查；不会自动执行 `npm ci`。依赖缺失时先运行上面的 setup。 |
| `npm run verify:android-gradle-config` | 调用 Android 工程自己的 Gradle 配置检查。 |
| `npm run verify:android-startup-browser` | 私有 Chromium 和合成接口验证 Android 冷启动、离线恢复、切换服务器及冷重启缓存。可用 `-- --android-startup=surface` 等参数单独复查，缓存版本文件保持原样。 |
| `npm run verify:short-video-client` | 短视频客户端检查入口；包含下述原生 JVM fixture，但不覆盖整个 Android 应用。 |
| `npm run verify:android-release` | 发布所需的工作流、鉴权、写权限、安全、Gradle 配置和导入门禁；不包含所有 Android UI 回归。 |
| `npm run verify:android-full` | 显式运行完整 Android 客户端、system control、作品移动、小说 UI、短视频原生、安全、鉴权和导入回归；runner 会把重复的缓存同步和叶子检查去重。 |

`verify:android-security` 直接检查当前源码，并在临时工程中验证 Capacitor 配置。`verify:android-client` 和 `verify:short-video-client` 会先运行 `sync:cache`，改写需要更新的 Android Web 缓存版本引用。APK 构建会自动同步缓存引用和打包资源。

不要把 `install:debug`、`publish:debug` 等发布/安装脚本混进普通检查。它们的写入对象与授权要求不同，见[开发流程](../guide/development.md)。

## JDK、Android SDK 与 Gradle 缓存

主机上的 Java 验证直接编译完整的协议和状态类，在临时目录运行。

- 准备包含 `javac` 与 `java` 的 JDK。可通过 `JAVA_HOME` 指定 JDK 21，Windows 下的短视频检查也会查找已安装的 Android OpenJDK 21。
- 短视频 actions 验证需要本地 Android platform 的 `android.jar`，可通过 `ANDROID_HOME` 或 `ANDROID_SDK_ROOT` 定位 SDK。
- 短视频 actions验证需要 Gradle 缓存中的 `org.json:json` JAR；缓存根由 `GRADLE_USER_HOME` 或用户目录下的 `.gradle` 决定。这些 fixture 不自动下载缺失 JAR。

## 短视频受控验证的覆盖边界

短视频验证按下面的边界解读。

- JavaScript 检查播放入口传给原生桥的查询、来源、起始作品、翻页偏移和首批作品。作者切换、离页和同一地址重新请求时，过期结果不能触发播放或覆盖缓存。
- JVM 检查分页取消与重试、HTTP 响应读取、账号作用域、操作回执与删除恢复。
- Activity 生命周期、滑动与图片采样、封面和视频预取、Media3 音频与解码、断点恢复、原生下载权限和系统回收后的行为需要在设备上核验。
- Android 短视频列表验证执行实际页面工厂与控制器，检查离开模块后迟到的分页、刷新及失败回调不再更新页面，并保留重新进入和正常追加行为。
- 排序弹层检查返回时优先关闭当前弹层，保留底层读取，并拒绝旧控件操作。系统返回键仍需真机验收。
- 搜索建议验证执行实际页面与搜索控制器，在受控定时器和 API 下检查请求乱序、失焦、离页、来源切换以及旧建议按钮失效，保留正常搜索、历史和作者筛选。

执行会创建并清理临时目录与编译产物，部分 fixture 会写入测试状态或使用本机 HTTP 服务。它们不构建 APK，也不替代 Android 真机验收。浏览器定位、临时服务和结果报告要求见[验证矩阵](verification.md)。

## 界面易用性专项

| 命令 | 覆盖与边界 |
| --- | --- |
| `npm run verify:android-storage-metrics` | 在受控 DOM 和合成数据中区分已获取的零字节与缺失或异常的存储指标，核对非零值和计数。不读取真实存储。 |
| `npm run verify:android-mobile-sheets` | 检查共享操作面板和设置面板的关闭顺序、确认框返回、历史导航以及过期回调失效。使用受控 DOM 和导航，不执行真实设置写入。 |
| `npm run verify:android-media-viewer` | 在私有 Chromium 中操作当前预览器，检查图片加载、失败重试、切换、关闭后旧回调失效及头像预览。仅使用合成图片，读屏与真机体验需另测。 |
| `npm run verify:android-photo-categories` | 用受控 DOM 和路由核对照片的固定与动态分类，检查快捷标签和菜单是否进入相同分类。 |
| `npm run verify:android-novel-categories` | 执行当前小说模块，检查分类重绘后显露当前选项且不触发页面纵向滚动；受控几何不替代实际长标签、窄屏和横向滑动验收。 |
| `npm run verify:android-music-search-filters` | 执行当前音乐工厂，检查综合页仍生效的歌曲筛选可见、可清除，保留关键词与搜索范围；DOM 与接口受控，触控区、菜单换行及窄屏布局另用浏览器检查。 |
| `npm run verify:android-music-rendering` | 私有 Chromium 加载 Android 音乐页，检查分页、筛选、搜索去重、版本选择、队列编辑、重试和播放状态。使用合成接口与受控音频。 |
| `npm run verify:android-music-back` | 验证 JavaScript 返回键分发和弹层关闭顺序，核对搜索、歌手或专辑的返回条件。离页或更换账号后旧操作失效。使用受控 DOM 和音频，系统返回键需真机验收。 |

`npm run verify:android-music-fullscreen-rendering` 随音乐返回和渲染检查运行。验证全屏播放时换曲、队列和歌词的更新，核对关闭或重新进入后旧控件不能改动播放状态。设备音频输出和系统手势需另行验收。

`node tests/serve_android_gallery_navigation_fixture.mjs` 提供真实 Android 页面和完整 CSS 的只读合成预览，启动器包含以下场景：

- 普通图库导航、图库 30 项长分类、小说 8 分类书库，用于检查长名称、末项选择及当前分类可见性。
- 音乐搜索筛选含 2 首普通歌曲和 1 首收藏歌曲，用于检查切换范围后的有效条件、清除及窄屏菜单，不提供音频或收藏写入。
- 音乐详情包含 1 位长名歌手、2 张有/无封面的长名专辑和 4 首歌曲，通过真实列表进入详情；不提供歌曲详情或音频。
- 歌单场景从首页进入长名自建歌单、空歌单、真实 `hires` 智能歌单与 2 条合成最近播放；可打开本地管理菜单，不提供写入、歌曲详情、音频或导出。
- 主库搜索含 3 个状态不同的作品和 1 位匹配人物，用于检查输入、筛选排序与详情往返；已知作品的迁移状态只返回空任务，不提供任务操作。

所有场景均拒绝业务写入且不代理真实服务。`--smoke` 仅核对 HTTP、数据与资源隔离，不能替代页面截图和实际交互验证。
