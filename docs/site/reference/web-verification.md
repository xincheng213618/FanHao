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
  - tests/verify_fanhao_bulk_selection.mjs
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
  - tests/verify_web_player_time_links.mjs
  - tests/verify_web_player_file_list.mjs
  - tests/verify_web_player_adjacent_files.mjs
  - tests/verify_subtitles_browser.mjs
  - tests/verify_person_profile_lifecycle.mjs
  - tests/verify_photo_pager_keyboard.mjs
  - tests/verify_web_gallery_requests.mjs
  - tests/verify_gallery_list_rendering.mjs
  - tests/verify_gallery_image_retry.mjs
  - tests/verify_gallery_page_jump.mjs
  - tests/verify_gallery_reader_width.mjs
  - tests/verify_gallery_visible_loading.mjs
  - tests/verify_gallery_image_pan.mjs
  - tests/verify_gallery_fullscreen.mjs
  - tests/verify_gallery_catalog_recovery.mjs
  - tests/verify_gallery_summary_recovery.mjs
  - tests/verify_gallery_keyboard_pan.mjs
  - tests/verify_gallery_zoom_anchor.mjs
  - tests/verify_gallery_range_metadata.mjs
  - tests/verify_gallery_list_return.mjs
  - public/modules/content-index/gallery-page.js
  - public/js/standalone-host.js
  - public/modules/content-index/photo-catalog.js
  - tests/verify_photo_search_clients.mjs
  - public/modules/content-index/styles.css
  - tests/verify_gallery_search_focus.mjs
  - tests/verify_gallery_search_input.mjs
  - tests/verify_gallery_control_construction.mjs
  - tests/verify_manga_image_layout.mjs
  - tests/verify_manga_reader_requests.mjs
  - tests/verify_manga_image_retry.mjs
  - tests/verify_manga_chapter_navigation.mjs
  - tests/verify_manga_library_input.mjs
  - tests/verify_manga_reader_position.mjs
  - tests/verify_manga_page_navigation.mjs
  - tests/verify_manga_directory_return.mjs
  - tests/verify_manga_directory_search.mjs
  - tests/verify_manga_library_cards.mjs
  - tests/verify_manga_library_covers.mjs
  - tests/verify_manga_fit_position.mjs
  - tests/verify_manga_add_draft.mjs
  - public/modules/photos/manga-page.js
  - public/modules/photos/manga.css
  - tests/verify_music_reader_requests.mjs
  - tests/verify_music_request_ownership.mjs
  - tests/verify_music_load_more_keyboard.mjs
  - public/modules/music/music-page.js
  - public/modules/music/styles/player.css
  - public/modules/music/styles/library.css
  - public/modules/music/styles/responsive.css
  - tests/verify_music_queue_context.mjs
  - tests/verify_music_queue_move_performance.mjs
  - tests/verify_music_queue_search.mjs
  - tests/verify_music_scale.mjs
  - public/css/shell.css
  - tests/verify_music_rating_writes.mjs
  - tests/verify_music_search_suggestions.mjs
  - tests/verify_music_playlist_dialog_keyboard.mjs
  - tests/verify_music_volume_controls.mjs
  - tests/verify_music_browse_navigation.mjs
  - tests/verify_music_library_recovery.mjs
  - tests/verify_music_track_context.mjs
  - tests/verify_music_sort_keyboard.mjs
  - tests/verify_music_drawer_navigation.mjs
  - tests/verify_music_compact_rows.mjs
  - tests/verify_music_alphabet_browsing.mjs
  - public/modules/music/views/components.js
  - public/modules/music/actions.js
  - public/modules/music/format.js
  - tests/verify_music_search_deduplication.mjs
  - tests/verify_music_playback_recovery.mjs
  - public/modules/music/player/engine.js
  - tests/verify_music_lyric_find.mjs
  - tests/verify_novel_reader_requests.mjs
  - tests/verify_novel_ranking_recovery.mjs
  - tests/verify_novel_book_mutation.mjs
  - tests/verify_novel_book_recovery.mjs
  - tests/verify_novel_bookmarks.mjs
  - public/modules/novels/bookmarks.js
  - public/modules/novels/bookmark-shelf.js
  - public/modules/novels/author-browser.js
  - tests/verify_novel_author_browser.mjs
  - tests/verify_novel_lan_http.mjs
  - tests/verify_novel_adjacent_navigation.mjs
  - tests/verify_novel_import_navigation.mjs
  - tests/verify_novel_progress_requests.mjs
  - public/modules/novels/progress-writer.js
  - tests/verify_novel_progress_writer.mjs
  - tests/verify_novel_progress_order.mjs
  - tests/verify_novel_reader_keyboard.mjs
  - tests/verify_novel_list_return.mjs
  - public/modules/novels/list-return.js
  - public/modules/novels/reader-fullscreen.js
  - public/modules/novels/reader-refinements.css
  - public/modules/novels/styles.css
  - tests/verify_novel_reader_fullscreen.mjs
  - tests/verify_novel_upload_encoding.mjs
  - tests/verify_web_novel_chapter_identity.mjs
  - public/modules/novels/novel-page.js
  - tests/verify_novel_catalog.mjs
  - tests/verify_novel_navigation_recovery.mjs
  - tests/verify_novel_reader_panels.mjs
  - tests/verify_novel_reader_position.mjs
  - tests/verify_novel_search_input.mjs
---

# 网页交互验证

作品 A 标记的路径合并、等待态、失败恢复、读取归属、预取缓存及结果刷新见[作品 A 标记网页验证](fanhao-local-marker-verification.md)。

人物页多选中的勾选、封面选择和全选操作原位更新卡片标记、按钮与计数，保留原控件祖先链、焦点、滚动及渐进加载队列。“全选本地”作用于全部已加载的本地作品，排除未下载项；未挂载的同批作品随后渲染时继承选择，续页新作品默认未选。进入和退出多选沿用原结构切换，旧入口、卡片与工具栏控件按挂载和导航归属失效。本地选择更新保留在途删除按钮的禁用与进度，不改变已提交的作品快照。

千卡样本的同链对照确认：原卡片与封面由全部脱离变为全部保留，原生失焦 1→0，34,834px 滚动不再跳到 518px；显式元素构造 358→0、图源赋值 16→0。旧实现仅重新挂载前 24 张卡片，不能将上述构造数解释为重建一千张卡片；封面 HTTP 增量两者均为 0，不据此宣称网络收益。最终 320×360 检查中，全选、取消及卡片和封面原生操作保持节点、焦点、滚动，全部 API 增量为 0。

此前多选修正后的完整收藏／列表入口 24 场景与原有 10 项反证通过，其中已包含 3 类多选场景；多选另有 2 项反证直接命中节点保留和旧全选控件归属断言。现有人物删除验证增加在途选择更新，共 12 场景与 3 项反证，使用合成回执，不访问真实删除接口。首次完整检查实际发现多选封面聚焦仍触发播放预热，现已取消该意图并保持零 API 断言；退出多选后，用未预热作品验证原生聚焦仍触发恰好一次预热 GET。全部证据来自私有服务、合成 API 和 SVG 封面，不证明正式库性能或实际播放。

短视频同一来源或作者范围内的排序、作品状态、账号状态及关注筛选完成后，保留原搜索表单、下拉框、选项和完整祖先链，只更新结果与数量。未提交的原始草稿、选区和输入焦点继续有效；真正改变来源、作者或页面结构时沿用原切换流程。连续来源切换读取当前状态，旧控件和迟到响应不能改动新页面；初始清单读取晚于排序确认时仍能更新当前侧栏。

相同宿主与排序操作的修前后对照确认：原下拉框、9 个选项及搜索框由全部脱离变为完整保留，额外失焦从 1 次降为 0，原控件上的第二次键盘改选由未发起请求变为恰好发起 1 次读取；新结果与数量仍正常显示。320×360 复核了连续原生排序、删除选择模式中的排序及来源往返，不执行删除或其他资料写入。

2026-10-29 实际生产 bundle 的 3 类原生控件检查、原搜索提示检查及 1 项关闭保留分支的内存打包反证通过；反证直接命中原控件祖先链断言。当前失败与成功确认均保留中文组合期草稿、反向选区及输入焦点，状态数量在原选项上更新，关注按钮能连续往返。首次执行发现测试把默认省略的 `source=liked` 当作必填参数，核对现有路由后改为同时验证规范化来源和迟到回包前后的完整 URL 不变。现有短视频播放门禁 55 个脚本通过；浏览器使用私有服务和合成 API，输入法为事件仿真，不连接正式服务或证明系统输入法、实际媒体解码及设备表现。

音乐与小说完整门禁为每个页面创建独立浏览器 context，并检查场景结束时已经释放；单轮累计创建至少 80 页后，在下一场景开始前回收本脚本拥有的私有浏览器。同一场景可能包含多页，只在场景边界回收。脚本不自动重试失败用例，启动或业务异常仍原样抛出。

音乐启动失败会记录实际页数、连接创建/关闭及活动数量、最近的 socket 错误和音乐模块请求是否到达合成服务。小说请求等待失败会记录具体等待门、当前场景的 API 命中与实际匹配门、页面启动消息和 DOM 状态；门的释放只增加观察标记，匹配与 Promise 语义保留。收藏夹初次移动失败后的焦点断言若未通过，会记录原控件及当前控件身份、活动元素、页面焦点、草稿、滚动和有界 DOM／请求快照；正常路径不新增浏览器调用或等待。断言仍使用采集前已判定的结果，诊断期间恢复焦点不能转为通过，采集异常也不能替代原业务失败。诊断有界且失败后仍抛原错误，不改变业务请求、超时或断言；它不能替代实际根因证据。

歌单初始化失败会输出有界的本场景页面、请求和门控快照，清理失败页后抛出原错误；诊断不会延长超时、放宽断言或自动重试。

漫画旧书库控件在新详情目录完成布局初始化后取快照，核对旧控件动作前后的完整 HTML、状态和路由。

从当前书架卡片打开漫画详情时，等待和失败保留原书架、封面、搜索及添加表单草稿、选区、焦点和滚动，成功确认后才切换详情。加载和错误提示位于当前视口，可原地重试；同一目标的重复原生操作只读取一次，不阻止改选其他作品。提交新查询、切换排序或导航会退休旧打开请求及重试，普通输入不取消读取；排序后仍保留的同 ID 卡片继续可用，保留的添加表单也能实际关闭。

千本合成书架的同链对照中，等待时显式 `document.createElement` 调用从 1006 降为 3，503 后累计从 1012 降为 8；这是调用次数，不包括 `innerHTML` 解析生成的全部节点。新增卡片和封面图片由各 1000 个降为 0，全部原卡片、封面和控件祖先链保留，额外失焦为 0，40,541px 书架滚动及草稿选区保持。只读取目标详情、不重新读取书库；封面 HTTP 包含自然滚动曝光请求，不据此宣称网络收益。320×360 长原因可用原生 End/Home 阅读首尾，重试按钮为 90×44px、完整可见并命中，重试期间保留原按钮及焦点。

漫画翻话在当前阅读页或目录中显示正在读取的目标，失败保留具体原因并可原地重试。同一目标的重复操作复用在途读取，目录中的不同目标仍可接管；成功确认前保留原图片、页码、按钮焦点和目录搜索草稿，不提前更改已保存的章节。等待期间仍可阅读、切宽和操作当前页码，位置记录继续属于实际显示的旧章节；失败不回放旧滚动位置，返回目录或新导航退休旧提示与回包。请求代际与挂载页面分别校验，保留页面时转交原控件归属，停止后的恢复帧不能重新拉动当前页面。

2026-10-29 翻话反馈与页面保留修正后，完整漫画复核 129 场景通过，新增 4 项已包含在内，不与专项重复相加。目录返回 5+3、页码 7+3、适宽位置 5+3 通过；阅读位置 11 项正向与 3 项反证分项通过。旧几何负控曾未产生预期失败，现精确模拟仅首次定位、不处理后续几何，仍直接命中原位置比例断言；页码与目录返回负控同步当前归属实现，业务断言保留。

同一实际宿主、300 张合成图片的中段翻话对照中，等待时显式元素构造 611→3，503 后累计构造 1222→3；新建图片由累计 600 张降为 0，仅首次创建反馈容器、说明与重试按钮。原图片与控件完整祖先、原生焦点、滚动、页内位置、章节进度及 URL 保留，目录原始搜索词和选区保持；图片 HTTP 增量两者均为 0，不据此宣称网络收益。320px 长错误可原生键盘读到首尾，展开跳页表单时重试、页码、切宽和输入/提交/取消共 6 个控件均有完整 44px 高度与实际命中；合法控制器重绘后错误仍可重试，旧重试控件失效。这些证据来自私有 Chromium 与合成 API/图片，不操作正式漫画或证明实际图库时延。

此前长列表优化后的完整漫画复核为 125 场景，默认卡片入口 4+4 和原输入入口 6+3 同轮通过；书架兼容字符修正曾使用 10 对单次浏览器核对。卡片默认入口先前一次新页初始化超时在后续完整执行中未复现，首次异常原因仍未确认。

音乐收藏回包复核账号、导航、前台歌曲和列表条件。同账号的迟到确认仍更新已知歌曲副本及原始前缀中的收藏字段，但不重建新播放页、重读新列表或显示旧错误；与新读取交错时保留其标题和评分。当前上下文有读取在途时先等待其结果，成功追加后仍能维护收藏筛选、排序或智能列表，失败则保留当前读取错误；既有失败页上的再次收藏操作仍可从首屏重试。及时回包沿用完整元数据更新，原有队列搜索及确认后列表失败合同保留。

同页确认评分后，早先的收藏回包只更新收藏字段，不回退新评分。当前收藏保存失败会显示具体原因；收藏已确认而后续列表刷新失败时，提示区分这两个结果，已有同原因的列表恢复面板则不重复显示。较新的收藏错误优先于旧刷新错误，成功重试、新读取、导航、切歌或账号失效会退休相应提示；旧收藏成功后的必要列表维护仍发布成功数据，并保留较新错误。较新收藏成功清除提示后，共享读取若失败仍显示真实原因并可重试，不把失败当成刷新成功。长提示可聚焦并使用原生键盘滚动，跟随播放页和桌面固定播放器的实际尺寸留出空间；提示退休、重绘和播放器替换时释放或改绑当前观察器。

2026-10-29 收藏归属与可见反馈修正后的完整音乐复核 456 场景通过；其中 6 项收藏归属专项增加了同页评分及错误交错子链，另有 135 项动作归属检查、原收藏调用方 2 项、及时队列元数据 1 项及评分 6 项负控通过。修前源码在相同链中把已确认的 5 分回退为 0；仅关闭旧刷新错误退休分支的精准反证会在后续重绘中复活旧重试面板，两项均直接命中业务断言。当前链保留 5 分及较新可见错误，旧刷新失败新建元素为 0；补充窄验确认，新收藏失败时仍在途的列表读取保留 loading 与忙碌属性。

可见反馈另有 10 条私有检查链通过，覆盖保存失败与已保存后刷新失败、同原因去重、成功重试、切歌等待与同曲提前返回、导航/读取/账号失效、较新提示保留及观察器清理。320/390px、桌面宽度和高度调整均保留当前提示节点，并按实际固定播放器留出 12px 间距；原生键盘滚动不改变播放位置或音量。首次长提示检查实际发现了手机播放栏被遮挡的问题，已改用实际尺寸定位后复核；私有探针另一次参数错误在修复后重新执行，不计为产品回归通过。此前收藏跨页优化的宿主对照仍记录新播放页重建 224→0 个新元素、新收藏列表额外读取 1→0 次，草稿、选区、完整祖先、焦点与滚动保持。这些证据来自合成 API 与受控 Audio，不证明正式库持久化、音频解码或设备播放。

音乐评分失败持续显示具体原因和最近确认分数，开始重试仍保留提示，确认后清除；评分已保存但列表刷新失败时显示对应结果，同原因的列表恢复面板不重复提示。迟到确认只同步已知歌曲的评分字段，不重建新歌曲播放页；普通排序中已有的同上下文读取也先等待，成功后补回确认分数，不取消该读取或额外重读。共享维护读取的失败仍交给当前界面处理，较新的评分失败保持优先。收藏和评分的内部列表维护会延续另一项尚未解决的提示，显式新读取、导航、切歌和账号失效仍退休旧提示；两个提示分别保留节点与原生键盘滚动，共同按播放器实际尺寸定位。

评分修正的同链合成对照确认：普通保存失败由整页重建 2,133 个元素变为仅新增 1 个可见提示；旧 A 成功回包在 B 播放页由重建 224 个元素变为 0，失败侧也为 0，保留完整节点链、歌词草稿、选区、焦点、112/321px 滚动和 42 秒播放位置。320×360 的评分、收藏长提示分别保留 90/126px 可滚区域，间距 8px；桌面提示与实际固定播放器相隔 12px。原生滚动键、各自成功清除、播放器替换及观察器退休均复核，导航后不复活旧提示。受控动作还验证普通列表旧快照不会回退确认分数，以及共享读取失败由恰好一个调用者交给界面；这些结果不证明正式库持久化或音频解码。

纯文本歌词的键盘阅读检查在空格键前监听真实滚动结束事件，先核对播放状态，再等待本次原生滚动完成后开始翻段，保留原有目标行可见性断言。修前和当前源码的对照均曾在已居中后收到上一按键迟到的滚动，等待滚动结束后目标行稳定可见；该阶段边界不修改产品定位或放宽几何范围。

2026-10-29 搜索增量去重后的完整音乐复核 450 场景通过。同轮首次完整执行在通过 306 项后，下一页的音乐模块请求报告 `net::ERR_NO_BUFFER_SPACE`，尚未创建该页 fixture；随后改为按实际页面预算回收并加入连接诊断，完整复核未复现，首次异常根因仍未确认。更早一次整包在歌单页初始化超时，前 376 项通过，后续单独 6 项歌单编辑与当时完整 448 项通过；该次异常原因也未确认。额外直接执行的 `node tests/verify_music_scale.mjs` 曾停在 Android 音乐主页样式断言，未完成该跨端脚本，不能由网页浏览器结果推导其通过。

普通与作者书库打开已显示书籍的详情或正文时，等待态保留当前列表、搜索草稿、按钮焦点和滚动，只更新目标按钮的“正在打开”或“正在翻开”与忙碌属性；重复原生按键不重复读取，同书详情与阅读、其他书籍或新查询可以取代当前选择。公共异步调用仍分别等待自己的读取；开始阅读和继续阅读沿用原章节与进度恢复规则。确认源列表中的 A 改选 B 后仍可复用原返回范围，真正的书库条件读取尚未确认时则返回重读。未知成员和其他页面沿原布局处理，详情失败进入原目标恢复页，首次正文失败沿原列表报错；不复用旧书籍冒充新目标。

同轮私有 Chromium 对照中，1000 本合成书的元数据等待态从新建 14,046 个元素变为 0，保留全部旧行、完整控件祖先链、焦点及滚动；原生 Enter/Space 重复激活仍只发送一次元数据请求。新增 6 个行为场景与原未知目标/布局 2 个场景通过，公共调用重入后的等待与属性恢复另作一次核对。320px 按钮完整可见并命中，沿用现有尺寸；这是合成列表的 DOM 工作量与交互证据，不证明真实书库或设备时延。

正文等待的私有 Chromium 对照覆盖普通／作者书库与开始／继续阅读四组。1000 本合成书等待章节时，普通书库的新建元素从 14,047 个、作者书库从 14,036 个均降为 0；全部原行、完整控件祖先链、草稿选区、焦点和滚动保留，重复 Enter/Space 仍只有一次目标章节读取。实际正文身份、从头开始与约 42% 的继续位置保持一致；公共同目标调用分别等待各自回执，取消后原按钮属性恢复，旧回执不能释放新书库请求。320px 控件可见、命中且保留焦点，沿用原 30px 高度；这些是合成数据的工作量与交互证据，不代表真实设备延迟或触控尺寸验收。

同一书籍详情的目录完成、失败与重试只更新目录区块，并原位刷新“上次读到”的章节标题；返回、菜单、搜索、阅读操作和展开的书籍工具保持原节点。只复用当前书籍对象与导航对应的详情，元数据变化时按需完整渲染，旧版本和导航的目录回包仍丢弃。320/390px、成功/503 与两种传输共 8 个组合核对完整祖先链、焦点零丢失、草稿选区和来源返回，包含在既有窄屏返回的 2 个场景中；22 个详情元数据场景及 6 个开书场景同轮通过。目录回包后整页重建的精准反证另行执行，原目录错误、当前目标重试和旧目录让位断言保留。

小说校正每次只提交当时的书名、作者、分类和简介快照。成功回包确认该版本，期间继续编辑或仍在组合输入时保留原弹窗与四个控件，并提示“提交内容已保存，当前修改尚未保存”，由用户再次保存；没有新编辑时沿用自动关闭。失败仍保留当前草稿和具体原因。删除确认使用最后已确认书名，再次保存会解除旧删除确认；旧弹窗、导航及书籍快照归属保持。相同合成回包对照中，旧实现移除了 V2 草稿并产生一次失焦，修正后保留完整祖先链、原生选区、417px 文本框滚动和焦点。320×360 与 390px 窄屏的操作按钮、关闭按钮均为 44px，宽度不足时自动分排，保留原生 Tab/ShiftTab、确认及失败提示；尺寸规则仅作用于书籍校正弹窗。不据合成回执宣称正式库持久化通过。

小说普通进度保存失败提供独立的持续提示和“重试保存进度”，不再随短暂的章节状态消失；章节读取重试仍保留原目标。重试现场测量当前章节与比例，经原 writer 生成新序号；继续滚动的自动保存可合并，但开始写入或结束忙态不算保存成功，`applied:false` 也不能清除失败提示。只有当前有效回执才确认保存；同序号 keepalive 已确认后，普通请求的迟到错误不能重新制造未保存提示。切章、切书或账号失效使旧反馈失效，旧按钮不能再提交；打开设置或目录时保留模型并隐藏操作，关闭后恢复。

2026-10-29 进度反馈修正后的完整小说复核 324 场景通过；进度专项 11 项通过，保留原 8 项并新增持续错误、现场重试/自动合并、未应用回执及迟到归属检查；使用实际 store 与临时 SQLite，不以页面乐观位置推断保存成功。非安全 HTTP 的 4 项宿主、同 11 项 SQLite 场景及 2 项 UUID 反证通过；writer 18 项、服务端顺序 12 组、身份 VM 7+3 与章节恢复 12+3 通过，重复子集不合并计数。修前私有实证中，约 70% 的 POST 失败后服务端仍为 10%，提示却在 3.6 秒后消失；当前错误持续可重试。同序号补发回执的独立前后对照确认，已应用的 keepalive 先到后，迟到普通失败不再重建错误。

1000 段正文的实际宿主检查保留原正文，以及错误到来和主题调整前后的非空选区，长错误可原生键盘读到首尾且不误翻章。320px 常规高度及 320×360、640×360 短屏下，两种重试均有完整 44px 高度和实际命中，原因区可滚动且不遮阅读工具栏；短屏不再将原因挤成窄列。目录与设置对正文应用 inert 时的浏览器原生选区变化不冒充主题重建；私有检查分别在失败到来与外观操作前取真实选区。合法重绘保留当前错误，旧页面及账号失效的按钮不能写入新上下文。合成 pagehide/受控恢复帧用于收据顺序验证，不代表真实 BFCache 或正式书库验收。

此前正文等待优化后的完整小说复核 324 场景通过，新增阅读等待的 6 个场景包含在内；元数据恢复与来源返回的 10 项行为负控、书签专项 18 正向与 6 项行为负控同轮通过。首次整包在通过 24 项后停于原书签白名单断言；受控帧对照中，修前、修后均可因旧设置恢复帧覆盖测试手动定位而命中重复位置、不写入规范化记录。测试现先完成已有恢复帧，再定位并断言真实滚动目标，原字段白名单、存储失败、去重与容量断言保留，书签产品代码未改。

此前详情等待与目录更新后的完整小说复核为 318 场景，元数据恢复与来源返回的 10 项行为负控通过。该轮一次整包通过 240 项后遇到新请求等待 5 秒超时，原日志未区分正在等待元数据还是目录；增加具体门控、实际请求与启动诊断并按实际页数回收后，完整复核未复现该次超时，原因仍未确认。诊断的故意错查询核对仍在原 5 秒超时抛错，并能显示已到达合成服务的不同查询，不将诊断输出或浏览器回收视为根因证明。


本轮图库控件专项曾在首个测试页等待初始化时超时，尚未运行行为场景；补充有限的页面错误、请求失败和文档状态诊断后，五模式专项与负控通过，首次原因仍未确认。诊断不重试用例、不延长原等待限制，不能视为已修复启动根因。

合集名称排序复用同 locale 与 numeric/base 配置的比较器。一次私有 Node 对照中，5000 条合成合集在更新、期数、容量和名称四种排序下的完整 ID 顺序一致；同名、空标题、无效日期、首 ID 去重及输入不变性均核对。名称排序的带选项 `localeCompare` 调用从 53,277 次降至 0，当前模块显式构造一份 Collator；计数口径为携带选项的 API 调用，耗时仅作本机诊断。

番号相关名称排序复用模块级的默认 locale、numeric/base 比较器，来源优先级、计数主序、自然数序、同名稳定顺序及查询回调保持原逻辑。一轮 1000 条合成记录的真实网页分页对照中，带选项 `localeCompare` 从 17,454 次变为 0，模块初始化显式构造 2 次 Collator，比较仍为 17,454 次；完整 ID、原字段、34 次前缀调用与 18 次已记录读取参数一致，无额外写入。独立旧源与当前 helper 的 5000 条混排、13 种排序共 42 组输出/引用/输入及回调覆盖对照通过，标题比较仍为 35,771 次、导入构造 1 次；另有真实人物与筛选函数的 7 组和 15 组等价检查。既有排序 11+4、收藏 21+10 与 `verify_browser_behavior.mjs --web-only` 同轮通过；不新增常驻门禁，不把配置复用计数解释为比较次数减少或真实资料库时延保证。

漫画卡片点击按最新数据查找目标 ID，并复用原单条 NFKC 查询匹配，保留当前视图与卡片归属检查。一轮私有 Chromium 前后对照中，1000 本无搜索时，单次打开详情的标题比较从 17,290 次降至 8,645 次；全角查询匹配 500 本时，比较从 7,644 次降至 3,822 次，归一化从 2,004 次降至 1,005 次。完整书架顺序、原始查询形式、过滤拒绝及单次详情请求均相同；加载状态渲染仍会排序一次。这是重复工作计数，不作为真实资料库响应时延保证；未新增常驻用例。

网页搜索、播放和阅读的浏览器专项集中在本页。依赖安装、按改动选择脚本、完整门禁和结果报告方式见[验证矩阵](verification.md)。

脚本使用私有浏览器、本机临时服务和合成 API 或文件，不需要重启主服务或下载管理器。合成 MP4 字幕检查需 FFmpeg；输入法候选事件与真实系统输入法、受控媒体与实际解码的区别分别写在执行边界中。

| 命令 | 检查内容 | 执行边界 |
| --- | --- | --- |
| `node tests/verify_fanhao_bulk_selection.mjs` | 人物多选的连续原生勾选、封面选择与全选、完整控件祖先链、已加载本地范围、渐进渲染及续页、旧控件归属；多选期间无播放预热，退出后恢复普通预热。 | 复用实际 shell 与收藏 fixture，3 类场景已纳入完整入口 38 场景，另有 2 项行为反证；可用 `--negative-only` 单独执行反证。合成 API 拒绝所有写入，未点击删除或触发确认，含千卡与 390px；最终 320px 私有检查另核对实际命中和全部 API 增量。 |
| `node tests/verify_browser_behavior.mjs --short-video-controls` | 独立短视频网页的连续原生排序、作者作品状态、账号状态、关注筛选、草稿与选区、失败重试、来源乱序及旧控件失效，另保留原搜索提示检查。 | 实际 HTML 与生产 bundle、私有 Chromium 和合成 GET；3 类控件及 1 项搜索提示检查，1 项内存打包反证，不写 bundle、不执行 Android 分支或正式资料操作。发布字节与两处入口版本另用 `npm run verify:short-video-build` 核对。 |
| `npm run verify:music-search-dedup-browser` | 音乐搜索按原始 offset 追加，保留首次出现的组顺序、成员 ID 和收藏、评分、播放次数的聚合值。确认写入后立即重选版本，检查可见行及其操作是否指向同一文件，并核对后续追加和换账号。 | 用独立的全量去重函数逐页对照 Web 与 Android。12,000 条合成记录分 100 页时，增量函数和 Web 控制器各做 24,000 次 NFKC 规范化。Chromium 覆盖 7 项追加和 2 项版本切换，另有 5 项反向检查。播放位置用受控音频核对，数组复制和真实解码耗时需另测。 |
| `npm run verify:manga-reader-browser` | 在独立漫画宿主中切换书库、目录和章节，检查图片、目录锚点、页码、请求先后顺序、失败重试和焦点。浏览器前进、后退需区分同一章节的多次访问。 | 合成图片和浏览器本地存储。连续访问第一话、第二话、第一话，后退再前进时核对每次的页内比例。另检查新的同章位置、进度清空、账号版本、漫画来源与目标图变化。覆盖冷启动，未运行真实采集。 |
| `npm run verify:manga-fit-position-browser` | 漫画中段在适宽和原始宽度间切换时保留当前页、页内比例及原图片节点；合法尺寸预留未解码页，避免远图因占位塌陷而集中加载。手机页码旁提供切宽按钮，跳页表单展开时仍可操作。切换的后续位置校正让位于新滚动、焦点和章节导航，离页或隐藏前保存当前布局的进度。 | 实际漫画宿主、完整样式、私有 Chromium 与合成章节/图片；5 类行为与 3 项精准反证通过，核对自然图片请求、可见图解码和 320px 原生点击/Enter/Space/44px 命中。桌面 100 页合成场景的原始宽度切换额外请求从 49 次降至 1 次，切回适宽为 0 次，保留第 50 页及页内比例、0 元素重建；门禁使用宽松局部窗口预算，不作为设备性能保证。pagehide/hidden 使用合成事件，不代表真实 BFCache 验收；不使用真实漫画或全章预加载。 |
| `npm run verify:web-bootstrap-browser` | 共同入口脚本及依赖模块失败时提供原生重载按钮，保留当前完整 URL 并防止重复刷新；迟到失败和已移除控件让位于新视图。短视频保留提前导入，已知致命失败可在样式仍未完成时独立显示恢复提示；样式失败继续以非致命提示降级启动。 | 实际共同 HTML、私有 Chromium 与合成 HTTP 错误；6 类行为与 4 项精准反证通过，覆盖三个入口分支、正常工具页、原生 Enter/Space、320px 控件和文档归属。慢样式阶段使用受控短视频模块验证实际执行与拒绝，320px 截图目视通过；未执行真实短视频业务或证明线上网络恢复，不连接正式服务或修改资料。 |
| `npm run verify:gallery-summary-recovery-browser` | 首次图库概览读取失败时显示具体错误并原位重试，重试只执行 GET；重复失败仍能恢复，忙碌期间保留原生按钮焦点且重复 Enter/Space 不重复读取。成功后按当前查询和筛选继续载入列表，首列表失败继续使用原有重试。回包保留搜索控件完整祖先链、IME、草稿与选区，新阅读器、导航、焦点和滚动意图优先；新阅读器仍可接收全局概览元数据。 | 当前图库宿主/模块/CSS、私有 Chromium 与合成概览/列表/图片；6 类场景与 4 项反向检查。320px 检查完整 44px 触摸目标与命中；专属主题样式补齐后，原生键盘重试单项复核与截图目视通过。读取和扫描通过方法计数区分，未连接正式服务、操作真实资料或触发扫描。IME 使用合成事件。 |
| `npm run verify:manga-library-covers-browser` | 书架封面初建和换 URL 时同步带原生按需加载与异步解码提示；保留完整卡片目录，滚动和原生键盘定位后可见封面正常显示。同 URL 图片和失败占位沿用当前节点，详情封面和章节图片各自沿用原加载策略。 | 实际漫画宿主、私有 Chromium、千本合成书架与 SVG；4 类场景与 3 行为负控、完整漫画 125 场景通过；旧卡片 4+4、旧输入 6+3 通过。1280×900 首屏的封面请求实测从 1000 降至 25，10 张可见封面自然加载后实际解码，第 500/1000 本初始未请求；滚动后用原生 Tab 到末项，核对可见性和解码；远处换封面先核对零请求，再曝光并解码。门禁使用不超过 100 个首屏请求的宽松预算，具体加载距离和数量由浏览器策略决定，不作为真实站点带宽或设备基准。 |
| `npm run verify:manga-library-cards-browser` | 添加作业的后台回包保留书架网格、封面、焦点与顺序，按 ID 就地更新字段及成员，只构造新卡片。原生卡片打开详情时保留当前库和表单，失败原因在视口内可见且可重试；同目标单飞，其他目标可接管，旧回包不释放新忙态。显式查询、排序和路由退休旧打开及反馈，已筛掉或旧页面的卡片不能作用于新页面。 | 实际漫画宿主、私有 Chromium、千本合成书架/作业 API/图片；8 类场景与 5 行为负控、完整漫画 133 场景通过；原搜索表单 6+3、添加草稿 5+3 同轮通过，正向子集不重复累计。原 1200ms 后台轮询保留千卡及封面，显式构造调用 1006→6；新详情等待对照为 1006→3、0 新卡/图片，保留原生焦点与完整祖先链。两类计数均不代表设备时延或网络收益；不使用实际采集或媒体。 |
| `npm run verify:music-queue-search-browser` | 按歌名、歌手和专辑本地查找完整已加载队列，支持全角与大小写、计数、空结果和清除；匹配按 120 条追加，保留已有行，清除恢复原来的摘要或展开窗口。Enter/向下键先聚焦真实歌曲，筛选后的移动与移除仍按完整队列身份，保存和清空也明确作用于完整队列。后台元数据、成员变化与排序回滚保留输入祖先链、IME、草稿和选区，新弹层焦点与离页/账号归属优先。 | 实际音乐模块与真实基础/音乐 CSS、私有 Chromium、2400 首合成队列/API 和受控 Audio；查询不发 API、不改变播放位置、曲目或队列。新专项 7 类场景和 4 行为负控通过，正向同时纳入完整音乐入口；追加匹配保留原 120 行、移除 0 行、只新建下一批的 721 个元素；320px 核对完整触摸目标与命中，输入法使用合成事件，不证明系统输入法或真实音频解码。 |
| `npm run verify:manga-directory-search-browser` | 长篇漫画目录按标题和真实话数本地筛选，支持全角和大小写匹配、计数、无结果提示和清除；查找条在目录内保持可达，Enter/向下键先聚焦可读结果，下一次原生 Enter 打开对应章节。后台更新保留输入祖先链、草稿、IME、选区和焦点，旧控件不能覆盖新视图；阅读或显式导航开始新的查找上下文。 | 实际漫画宿主、私有 Chromium、合成千话目录/API/图片；6 场景与 4 行为负控、完整漫画 125 场景通过。覆盖两种 229 候选确认和迟到提交、稀疏索引、新章节抢占旧读取及 320px 命中检查；查询自身不增加 API 调用。千话匹配从 110 缩至 10 时保留全部原行、创建元素 0、仅更新 100 个 hidden 状态。未采集实际站点或操作真实漫画。 |
| `npm run verify:web-settings-browser` | 设置模块切换、读取和保存回包保留原生控件、完整祖先链、草稿、焦点与选区；不同分组可并行保存，回执仅合并自己字段，writeOnly 只清本次确认且未再编辑的值，保存提示区分提交内容与后续编辑。等待期间只改选区或改后回旧值也保留后续意图，未触摸字段正常刷新。失败可原位重试，旧 GET 不倒灌确认值，动作读取已保存配置，隐藏模块和离页控件不能发起写入。 | 实际设置 controller 与样式、私有 Chromium、原生 Enter/Space/Tab 和合成组合事件；11 场景与 6 行为负控、320px 独立视觉检查通过。使用合成 Promise API；宿主缓存/激活接线经源码核对，相邻 `verify:settings` 与 `verify:system-control` 通过。controller 不持久化未提交草稿；验证不连接正式设置服务，系统输入法未实测。 |
| `npm run verify:music-alphabet-browser` | 歌手和专辑首字母筛选提供明确“全部”恢复入口、可见选中样式及原生 aria-pressed，数字、待分类和特殊字符沿用原协议。清除字母保留查询、排序、语种、播放与队列，同目录更新保留键盘焦点，新输入和新目录优先。 | 当前音乐宿主、320/390px 私有 Chromium 与合成 API/受控 Audio；7 正向与 4 行为负控，覆盖空 Z 结果恢复、原生 Enter/Space、无溢出的 44px 触摸目标、特殊字母、42 秒播放和旧控件。输入法/触摸为受控或模拟事件，不代表真机验收。 |
| `npm run verify:manga-add-draft-browser` | 漫画添加表单在同列表的后台更新和排序后保留未提交 URL、选区、IME 状态与原生焦点；保留完整表单祖先链，自己的提交/运行/失败回执仍更新按钮和状态，旧表单不能触发新路由或漫画的请求。 | 实际漫画宿主、私有 Chromium、原生 Tab/ShiftTab/Enter 与合成添加/更新回执；5 正向与 3 行为负控，旧书库输入 6+3、跳页 7+3 及完整漫画 125 场景通过。整包发现的旧滚轮测试改为等待本场景新图片请求，保留滚动与让位断言；未实际采集站点或操作正式漫画。 |
| `npm run verify:manga-directory-return-browser` | 从阅读器返回目录时，按漫画与真实章节索引定位刚读的话并标记当前项；键盘返回将焦点交回章节按钮，指针返回保留原生焦点策略。显式打开详情仍从顶部开始，旧阅读控件不能覆盖新漫画或章节，后台重绘不重复抢滚动。 | 实际漫画宿主、私有 Chromium、1000 话合成目录与原生键盘/指针；5 正向与 3 行为负控、完整漫画 129 场景通过。320px 返回第 777 话时当前项在视口内可点击；未使用真实漫画或正式服务。 |
| `npm run verify:music-load-more-keyboard-browser` | 歌曲、歌手和专辑的加载更多按钮在忙碌时保留原生焦点并阻止重复请求，连续空格不会意外播放；追加后交给首条真正新增结果，失败原位重试。搜索去重替换旧组代表时按歌曲组身份定位，重复页与末页保留键盘出口，新焦点、滚动、账号和导航优先。 | 实际音乐模块、私有 Chromium、原生 Space/Tab/Enter、320px 可见性与命中检查、合成 API 和受控 Audio；13 项正向与 5 个行为负控、旧追加 36 项和失败恢复 35+8 通过。等待期间真实滚轮的位置保留覆盖整体重绘路径；布局产生的 scroll 事件不当作用户输入。未实际解码音频或操作正式音乐库。 |
| `npm run verify:web-core`（预览：`npm run verify:web-core -- --plan`） | 主资料库网页核心回归按 23 个入口执行相对导入、runner 自测、网页综合、共同启动恢复与番号列表、独立播放器/Plyr、图库（含阅读进度专项）、漫画、小说、音乐和人物资料的现有完整父 fixture，公共叶子命令去重。 | 默认执行 28 条去重命令，前项失败即停止。不启动正式服务，不执行 Android 界面/构建或缓存同步，默认 daily/changed/full/Android 规则保留。范围为主资料库网页核心流程；共同 HTML 的短视频启动协议、Web 清单与作者分页已纳入；完整短视频业务及后端/权限/跨端回归继续使用对应入口。需要私有 Chrome/Edge，受控媒体与实际解码的边界仍按各脚本记录。 |
| `npm run verify:novel-import-navigation-browser` | 批量 TXT 导入按原编码和上传规则继续，回包只更新上传页的回执与按钮，不再打断其它书籍的阅读、选区或导航。确认写入使来源列表缓存失效；同账号批次单飞，账号切换停止尚未投递的文件。返回上传页按需只读刷新过期统计并原位更新，旧统计不能覆盖新页面或较新结果，成功读取清除旧统计错误；读取期间又确认新文件时丢弃旧统计并重读，避免只保留过期标记而不更新数字。 | 当前小说宿主、真实 file input 和合成 TXT/API；14 正向与 6 行为负控，涵盖忽略/尊重 abort 两种传输。覆盖两文件后台导入、正文/Range/scroll/URL、来源重读、管理子页焦点、重复失败/成功、账号更替、已提交结果与统计错误区分；旧编码 8+3 和身份 VM 7+3 通过。回执仅存本页状态，未改后端；完整小说 312 场景通过；未读取用户文件或操作正式书库。 |
| `npm run verify:fanhao-people-index-browser` | 人物索引追加直接使用当前列表快照，避免每页重新筛整库；保持旧卡片、焦点和既有性别过滤。新数组或人物范围重建快照，旧按钮、已排队观察器和定时器不能追加或干扰新范围，离开时清理追加调度。 | 实际 FanHao shell、390px 私有 Chromium 和 10000 人合成库；3 正向与 3 行为负控。每次追加 48 卡的 actorProfile 属性检查从 10096 次降为 96 次，连续三页一致，无额外目录 GET；覆盖主/欧美切换和 Back，IO/计时器投递受控，不将属性计数解释为网络或硬件时延。原请求生命周期、73+4 分页、11+2 回执及启动恢复 12+5 通过；全项目结构入口目前停在 Android 作品操作栏布局断言，未计为通过。 |
| `npm run verify:music-compact-rows-browser` | 560px 以下歌曲行将操作移至第二行，让序号、歌名和时长拥有独立空间，三个操作提供至少 44px 触摸区域；保留原 DOM、鼠标/键盘和操作事件，桌面沿用原布局。 | 当前宿主与真实组件、私有 Chromium/模拟触摸；6 正向与 2 CSS 行为负控、旧行键盘 4 场景通过。320px 歌名列从 20px 增至 202px，390px 为 272px，覆盖短/长标题、真实 hit-test、三种操作及 Enter 不冒泡；小屏行高及 content-visibility 占位均为 104px，768px 保留原 52px。未验证真实触屏设备。 |
| `npm run verify:gallery-range-metadata-browser` | 大图原生进度条拖动时，同相册完整目录补齐不会改变当前手势的值域或丢掉预览；松手后一次提交所选位置并扩展目录，取消只扩目录、保留原图与缩放，关闭和新导航丢弃旧暂存。 | 私有 Chromium、合成 10000 张目录、真实鼠标和 CDP 原生触摸；4 项场景与 3 项反向检查。拖至 109 时仍保留 value/max=109/160 且不请求预览图，松手后提交 109/10000；touchCancel 保留原第 3 张、125% 与原节点，旧 range 不能更改新相册。不代表真机手势验收或操作正式相册。 |
| `npm run verify:gallery-zoom-anchor-browser` | 大图放大或缩小时保留视口中心正在看的图像细节，实际边缘按可滚范围夹取；短期跟随原尺寸动画，新的滚轮、拖动、按键、焦点、尺寸或图片意图优先，换图和关闭释放跟随。100% 重置沿用原语义，同图完整目录到达不打断当前缩放。 | 私有 Chromium、已解码合成图片和真实尺寸动画；8 项场景与 3 项反向检查，覆盖 320px 中心细节、桌面边界、同图元数据、受控延后 RAF 的新意图和旧帧归属。旧往返手势用例显式设置其起点，保留原断言；不操作正式图片或证明真实设备帧率。 |
| `npm run verify:web-player-adjacent-files` | 播放器标题栏提供前后文件与当前位置，侧栏隐藏时可连续选择；沿用原文件顺序、最新描述和保存进度，切换先提交旧文件位置，待加载文件可被新选择取代。首尾不循环，边界保留原生焦点且不误恢复静音音频，单文件隐藏控制组。 | 当前 player.html/host、私有 Chromium；受控 UI 和真实 bundled Plyr 各 3 场景，另 4 行为负控。覆盖作品、影视资料、磁盘来源、迟到回包、元数据刷新/删除成员、320px 的 44px 按钮；完整生命周期 68+18、原 Plyr 25+3 通过，媒体受控，不代表实际解码。 |
| `npm run verify:music-drawer-navigation-browser` | 移动端资料库中的集合、歌手、专辑、歌单、风格和查看全部入口在选择时立即收起抽屉并聚焦可见入口，等待或失败后不会继续遮挡结果；桌面内嵌侧栏和新建/导入/刷新等管理流程沿用原语义，旧卸载导航控件失效。 | 实际音乐宿主、320/390px 原生鼠标与 Enter/Space，私有合成 API/受控 Audio；7 正向与 4 行为负控、原浏览导航 20+4 通过。覆盖延迟读取前已移除遮罩、结果 hit-test、错误重试可见、新焦点优先、管理上下文以及原 42 秒播放和队列；未验证真实音频解码。 |
| `npm run verify:novel-adjacent-navigation-browser` | 连续点击或按键前往同一待加载章节时复用当前命令及已提升的预取，不再反复取消重读；仍可立即换方向或换路由，失败结束后可明确重试，旧完成处理不能释放新命令或覆盖新页面。 | 当前小说宿主、原生按钮和方向键、私有 Chromium 与合成文本；6 正向与 3 行为负控，同一目标章节 GET 由 4 次降为 1 次，保留当前正文和 Range。原章节恢复 12+3、预取提升及正式恢复各 2 场景通过；未跑全量小说浏览器门禁或读取正式书库。 |
| `npm run verify:music-sort-keyboard-browser` | 歌曲、歌手和专辑列表的排序读取保留原生 select、选项和父节点，连续方向键选择不中断；排序失败仍可重试或改选，新模式、新查询和新页面按原规则重建，旧控件不能发起新读取，不抢走用户的新焦点。 | 当前音乐宿主与原生键盘、私有 Chromium、合成 API/受控 Audio；8 正向与 5 行为负控，覆盖三类连续排序、等待/失败、原节点和零 blur、新焦点及旧控件。旧搜索建议 25+4、列表恢复 35+8 通过（21 个恢复场景及调整后的 14 个既有 list-error 场景），追加失败仍保留原有 120 条内容和 offset。仅行为与构造数量证据，不代表真实音频解码或硬件时延。 |
| `npm run verify:fanhao-prefix-search-browser` | 番号索引可按前缀、主要厂商和其他厂商名称搜索完整已加载目录，支持大小写、空白、中文、当前排序和清空；匹配快照供追加使用，避免每页重排全目录。首读到达保留输入、选区和原生焦点，旧行、旧输入及已排队观察器不能干扰新页面或自动加载。 | 实际 FanHao shell、私有 Chromium 与 1200 条合成前缀；4 正向与 5 行为负控，含初始 64 条之外的前缀、其他厂商命中、100 条匹配分批追加、320px 布局。仅一次目录 GET，输入不发请求；自动加载回调受控，不代表真实大库时延或系统输入法验收。既有请求生命周期、73+4 分页、11+2 删除回执及后端前缀目录门禁通过。 |
| `npm run verify:gallery-keyboard-pan-browser` | 焦点在已解码的放大图片区域时，方向键及 Page Up/Down 使用浏览器原生滚动查看细节，边缘不误切图；100% 图片和其他控件保留原有翻图、跳转、关闭语义，区域说明随缩放更新。 | 私有 Chromium 与真实解码的合成图片；4 正向与 3 行为负控，验证纵向/横向原生滚动、320/1280px 边界、1x 翻图、其他焦点控件和关闭后的按键释放。只使用合成相册。 |
| `npm run verify:novel-lan-http-browser` | 普通 LAN HTTP 缺少 secure-context randomUUID 时，以 getRandomValues 生成合规 UUIDv4，书籍详情、章节深链和进度写入可以正常完成；安全上下文继续使用原生 UUID，保留既有服务端时钟与会话规则。 | 私有 Chromium 将测试域名仅解析到 127.0.0.1，真实非 secure HTTP 能力，无 crypto polyfill 或系统网络修改。4 宿主场景与原 8 个临时 SQLite 进度场景、2 行为负控通过；另有原安全上下文 SQLite 1 场景和身份 VM 7+3。覆盖翻章/keepalive/reload、旧包/双书/会话续期及缓存旧时钟；未用真实 LAN 客户端或书库。 |
| `npm run verify:web-player-file-list` | 切换文件时复用同一作品、同顺序的文件按钮，保留原生焦点与 Tab 顺序，当前文件提供 aria-current；名称/路径/进度刷新使用最新 descriptor，增删/重排/新作品仍重新构建，旧按钮不能启动新快照中的播放。 | 当前 player.html/host、私有 Chromium；受控 UI 与真实 bundled Plyr 各 3 场景、另有 3 行为负控。1000 文件切换由重建 3000 个列表元素变为 0，保留 1000 按钮且 0 blur；覆盖待载 B→C、合成快照更新及退休控件，完整旧生命周期 68+18 与 Plyr 25+3 通过。媒体受控，不代表实际解码或硬件时延。 |
| `npm run verify:gallery-catalog-recovery-browser` | 大相册完整目录读取失败后在大图面板内提示并原地重试，避免静默卡在最初 160 张；工具栏和单图入口共用同一加载与恢复路径。保留原图、缩放、页码、焦点和跳转草稿，关闭/新相册的旧回包不能释放新请求。 | 当前图库 renderer/局部 CSS、私有 Chromium与合成 10000 张目录；6 项场景与 3 项反向检查。两入口均覆盖初败/再败/成功，保留原 160 figures 与 pager image，每次仅 14–18 个图片请求；320px 图像重试与目录重试均独立命中 44px，不加载全部图片或操作正式相册。 |
| `npm run verify:music-track-context-browser` | 单曲页可直接浏览当前歌手/专辑，有 ID 才显示可操作入口；清掉无关筛选，专辑不限制为单一歌手。浏览器 Back 回原播放页、再返回库时按本历史条目的来源条件重读，避免新合集冒充旧来源；历史只保存小型 route/scroll，账号信息留在内存并以本页随机代际隔离。普通 live openPage 返回保留已接受的列表与排序，仅 route/history 的 fresh 来源重新读取；无 route 的标记不写入来源历史。 | 实际音乐宿主/原生按钮/真实 Back、私有 Chromium和合成 API/受控 Audio；15 正向与 6 行为负控，相关 list-control 20 场景通过，覆盖 genre+language、歌手/专辑/歌单来源、同曲 URL 的不同条目、外来 token、无 ID/旧控件/账号失效和 320/390px。保持同一个 Audio、曲目、42 秒位置、队列及暂停意图；不证明真实解码。 |
| `npm run verify:novel-author-browser` | 书库提供全库作者浏览、名称搜索、排序与 48 条分页，选中后进入既有作者作品页；目录中的真实“未知作者”组可进入，书卡占位文字保留原行为。关闭保留原书库节点、滚动和焦点，失败按原条件重试，旧读取/旧弹层随导航退出。 | 实际小说宿主/原生 dialog与合成作者 API；16 正向与 7 行为负控（原 14+6 及新增真实组 2+1），相关搜索 14+2、身份 VM 7+3。覆盖 raw offset、空页/末页 clamp、重复失败、IME 合成事件、Tab/Escape 和 320px 固定分页/44px 控件；未改后端或读取正式书库，不代表系统输入法验收。 |
| `npm run verify:music-library-recovery-browser` | 歌曲、歌手和专辑新条件读取失败时显示当前错误与原地重试，避免把上一次结果冒充新列表；保留查询、筛选、URL、播放和队列。等待时保留重试按钮焦点，重复 Enter/Space 不重复读取或误触播放；新输入/路由、账号失效及新歌曲前台意图优先，追加失败仍保留原列表与 offset。 | 实际音乐宿主/列表控制器、私有 Chromium 与合成 API/受控 Audio；35 正向（21 个新恢复场景及原 list-error 的 14 个子集）和 8 行为负控，另有 111 请求归属检查。覆盖重复失败/成功、原生键盘、草稿选区、真实 popstate、账号 owner/revision 与 invalid、迟到旧控件，不访问真实音乐或凭据。 |
| `npm run verify:novel-bookmarks-browser` | 阅读设置、详情和书签列表按账号、来源与书籍隔离。每书最多 50 条。同章保留正文和选择范围，跨章核对身份，修订过期仍可删除。另一页移除焦点所在书签后，再按 Enter 必须保留邻项。 | Chromium 使用合成章节与本地存储，覆盖 36 个场景和 6 项反向检查。核对跨章跳转、96 本书的列表返回、额度不足、损坏数据、旧控件、焦点归属和账号失效。书签不保存正文。 |
| `npm run verify:fanhao-sort-controls-browser` | 收藏、观看记录、VR、搜索与人物作品列表更新统计或追加时保留排序控件和键盘焦点。切换显示条件不会带回上一次的搜索结果，也不能丢失当前请求的重试入口或续页按钮。 | 实际 Web 页面与合成作品。用键盘、滚动和受控失败检查 19 个场景及 6 项反向检查。两页各 48 条时只请求偏移量 0 和 48，展示 96 张卡及 96 个不同的作品 ID。 |
| `npm run verify:gallery-fullscreen-browser` | 图库大图全屏入口遵循原生能力与浏览器策略；切换单飞，暂时拒绝在当前面板内提示并可重试，成功更新按钮状态并保留图片/缩放。关闭/新查看器后的旧 Promise/帧不触新界面，仅退出本查看器取得的全屏。 | 当前图片 pager/局部 CSS、私有 Chromium 和合成图片；7 项场景与 4 项反向检查。真实 Permissions-Policy 与原生进入/退出全屏，另用延后/拒绝的 native Promise 核对归属；320px 反馈截图已目视，不替代设备权限验收，未改视频播放器。 |
| `npm run verify:novel-book-recovery-browser` | 书籍元数据读取失败时明确显示目标书籍错误并原地重试，避免误报空书库或继续显示上一册。保留当前地址、来源与搜索输入；重复失败可重试，新书/新页面导航、输入与滚动优先，旧重试按钮不能重新打开旧书。 | 实际小说宿主/书籍菜单、私有 Chromium 与合成书籍 API；14 正向与 4 行为负控，覆盖深链失败、旧 A→B 失败、重复恢复、单飞、迟到读取、搜索草稿/选区、来源返回及 320px 控件命中。仅测试读取与合成进度，不读取实际书籍或改正式书库。 |
| `npm run verify:music-browse-navigation-browser` | 点击全部歌曲、喜欢、歌手、专辑和风格入口时清掉前一个上下文的搜索词，避免新栏目继续显示旧词的空结果；列表内排序/收藏筛选保留搜索词，深链及历史恢复其原有查询。迟到建议和列表不能重建旧上下文，切换保留播放状态与队列。 | 实际音乐宿主/侧栏/目录卡、私有 Chromium 与合成 API/受控 Audio；20 正向与 4 行为负控，核对真实请求参数、URL、可见曲目、原生导航和 goBack；另有 111 请求归属检查，不读取实际音乐或修改正式歌单。 |
| `npm run verify:manga-page-navigation-browser` | 长章滚动时可见当前页码，按需展开数字定位，支持页首/末页、Enter/Escape、取消和非法值提示；复用原图/阅读节点及章内位置会话，新导航/滚动优先。固定表单与紧凑图片重试区纵向分开，定位留出 sticky 工具栏。 | 当前漫画模块/局部 CSS、私有 Chromium/合成图片；7 正向与 3 行为负控，完整漫画 129 场景、续读 11+3 分项通过。千页第 500→1000 页保持原节点、0 API 重读、仅 3 个新增图片请求；320px 检查表单/重试 44px 命中并目视截图，包含未知几何、旧控件、IME 合成事件，不代表系统输入法或真实漫画验收。 |
| `npm run verify:fanhao-startup-recovery-browser` | 资料库首次读取或切换资料范围失败后可原地“重新载入”，保留目标地址与浏览器历史；重复失败仍可重试，成功回到请求的栏目。重试期间的新搜索草稿/选区/焦点和导航优先，旧按钮与迟到回执退出；独立搜索不被背景资料库错误替换。 | 实际 shell/router/番号模块、共用读取恢复组件和私有 Chromium；12 正向与 5 行为负控，覆盖资料与集合同时离线、首页/收藏/欧美范围、Enter/Space、320px 长错误与 44px 命中、重复失败、新输入、迟到成功/失败、真实 goBack 和范围缓存隔离；仅合成 API，不读取正式资料库或重启服务。 |
| `npm run verify:fanhao-collection-recovery-browser` | 收藏、观看记录和 VR 首次读取失败时提供原地“重新读取”，保留当前收藏夹、日期范围、排序/筛选与 URL；重复失败回到新重试按钮，成功交给当前标题，用户后续输入和焦点优先。启动首读先完成、资料库元数据后完成时，成功或失败均只消费一次结果，显式重试再读；普通导航预取失败仍丢弃。 | 实际 shell/集合控制器与共用恢复组件、私有 Chromium/合成 API；18 场景与 4 行为负控。三个栏目均覆盖启动请求计数、重复失败、原生 Enter/Space、非默认条件、迟到新视图和输入草稿/选区；320px 长错误文本下核对 44px 控件与 elementFromPoint，不操作正式收藏/记录或服务。 |
| `npm run verify:music-volume-browser` | 音乐库与单曲播放页均可调音量，零音量可原地恢复；视图往返、换曲和偏好存储不可用时显示当前音量，旧滑杆不能覆盖新页。原生范围控件保留方向键、Home/End、Tab 操作，调音量不重建音源或改变播放位置/暂停意图。 | 当前音乐宿主/局部 CSS、私有 Chromium；7 个 UI 场景与 4 行为负控，另有 2 个原生 Audio 合成 WAV 场景。320/390px 检查 44px 命中区域与歌词可达，合成媒体不代表真实音乐文件或设备音效验收。 |
| `npm run verify:novel-upload-encoding` | 小说上传与重新导入识别带 BOM 的 UTF-16 LE/BE，保留中文章节、正文与有效 emoji；无效代理项或不完整字节本地报错且不提交。混合批次继续有效文件，最终回执保留最多三个文件名及原因，修正文件后可再选。 | 实际管理页/文件控件、私有 Chromium/合成 TXT 与 POST；8 正向与 3 行为负控，提交值再交真实上传解析器和临时 SQLite 核对章节、正文、作者，同时覆盖原 UTF-8 BOM/GB18030。坏文件不写入正式书库，不操作实际文件或数据库。 |
| `npm run verify:music-playlist-dialog-browser` | “加入歌单”弹窗挂载后同步获得焦点，Escape 可立即关闭、Tab/Shift+Tab 动态圈定可用控件，支持无可用项回落与程序焦点防逃；输入法候选键及 Enter 保留原语义。重绘保留歌单 ID、输入选区，关闭还焦点；新路由清掉旧弹窗，迟到列表/旧弹窗不重开或拉回焦点。 | 实际音乐宿主、私有 Chromium、合成歌单 API 与受控 Audio；16 正向与 7 行为负控，另有原歌单写入 20 场景。冻结 RAF 验证首次挂载、选项重绘与整页重绘的即时按键；覆盖真实 popstate/goBack、动态禁用、IME/229、旧弹窗与迟到读取，音频来源/42 秒位置/播放保持；不操作正式歌单或证明设备播放。 |
| `npm run verify:manga-library-input-browser` | 书名、作者、简介和标签在本地以 NFKC 与小写文本匹配，支持全角/半角及组合字符；输入和地址保留原查询形式，提交仍沿用原有 trim 规则。排序不隐式提交或清空搜索草稿，保留原表单、输入和排序控件及祖先连接；同次库页的后台回包不打断中文组合、选区或新焦点。已提交查询可清空；新路由/漫画换代，旧表单不能作用于新页面。 | 当前漫画模块/CSS、私有 Chromium、合成目录和 API；本项 6 正向与 3 独立负控通过；兼容字符另以 10 对真实浏览器匹配单次核对，保留原查询形式且没有额外 API 读取。实际 Tab/Shift+Tab/Enter、native blur 与节点身份、组合事件/选区、清空与旧控件归属均覆盖，不增加 API；中文合成事件不代表系统输入法候选窗验收。 |
| `npm run verify:manga-reader-position` | 继续阅读和重开同章时恢复图页与页内比例。点目录、上一话或下一话从章首开始。离开或隐藏时保存，合并滚动写入，保留旧数字章节进度。 | 16 个场景与 5 项反向检查。使用 40 页合成图片验证窗口缩放、迟到的图片尺寸、窄屏、刷新、长距离跳页和旧数据。检查复用原图、懒加载、定位工作量及新操作能否停止旧恢复。 |
| `npm run verify:novel-reader-fullscreen` | 设置面板提供受浏览器能力约束的全屏阅读/退出入口；原生切换保留千段正文、Range、焦点和阅读锚点，翻章及章节历史保持全屏，返回来源先退出再恢复位置。仅退出本模块取得的全屏，拒绝可重试，迟到 Promise/滚动/导航会释放旧恢复。 | 实际小说宿主/新 helper/CSS、私有 Chromium 与合成千段章节；14 正向与 4 行为负控，旧身份 VM 7+3。覆盖真实 DOM Fullscreen、A2→back A1→forward A2、320/390px 44px 与 reflow、拒绝/单飞、外部全屏/不支持和 96 本来源返回；拒绝及晚 Promise 为受控注入，不替代真机或 OS 权限验收。 |
| `npm run verify:web-browser-behavior` | 番号请求与中文输入法搜索、独立页面样式、小说书库异步与可访问性、套图移动布局。 | 复用同一浏览器验证器的网页检查分组、动态本机临时 HTTP fixture 和合成 API；原综合入口继续执行全部原有分组。 |
| `npm run verify:web-player-browser` | 切换文件、迟到的加载与播放请求、手动跳转、重播、末尾停止和[进度回执](./account-library.md#网页视频的保存顺序)。验证暂停、定时器、后台补交与新跳转交错时的写入。 | 私有 Chromium 运行实际 `player.html`，用合成 API 和受控媒体事件检查 320px 布局、焦点、快捷键、输入法与静音状态。分块 HTTP 的先后次序另用 `node tests/verify_account_personal_state.mjs` 验证。 |
| `node tests/verify_disk_usage_browser.mjs` 和 `node tests/verify_disk_usage_search_browser.mjs` | [磁盘空间](../architecture/disk-usage.md)的大目录翻页、返回位置、空间图、搜索和扫描回执。验证超时后只重读失败项，新缓存发布后恢复原搜索。 | 私有 Chromium 与合成目录。检查 2,003 项分四页浏览、每页最多 600 行、320 至 1,024 像素宽的控件、键盘焦点和迟到响应。扫描与打开文件均由模拟接口接收。 |
| `npm run verify:access-analytics` | 访问方式、省份、字面搜索、输入法合成和账号切换。读取超时或数据不完整时保留原列表。访客减少使当前页消失时，按相同条件重读一次末页。 | 临时 SQLite 与合成控件事件。用 10 万行样本核对完整响应、跨日记录和执行计划，再检查默认分页、滚动时间范围和服务关闭。 |
| `npm run verify:web-player-time-links` | 时间链接打开指定文件/秒数，零位置覆盖历史、失败重试保留请求意图、缺失文件不套用其时间；复制当前来源/文件/时间并清除无关参数；剪贴板单飞、320px 手动复制及切文件/释放/BF 旧回包归属；兼容片段保留小数秒。复制按钮、手动复制按键和关闭弹窗均保留静音/暂停，直接点击视频仍可恢复声音。 | 当前播放器和私有 Chromium，20 个场景与 8 个负控；覆盖作品、影视、磁盘三个入口及复制时播放/暂停 × 剪贴板/手动方式。Clipboard API 与媒体受控，不修改系统剪贴板或读取真实文件；原生 MP4 定位另见字幕浏览器检查。 |
| `npm run verify:web-player-plyr` | 真实 Plyr 直连与兼容模式快速切换后的可见视频归属、旧节点事件、字幕上下文、音量/静音/速率与唯一进度控件；点击、焦点 K/Space 在慢加载前暂停，延后兼容播放与页面返回；快捷键帮助、时间链接复制与手动时间定位保持播放状态、焦点和键盘归属。 | 当前 `player.html`、宿主源码和 bundled Plyr、私有 Chromium 与合成 API；25 个行为场景与 3 个当前源码负控，含帮助 4 项、时间定位 8 项、复制 4 项在真实 Plyr 中的重复边界验证；媒体状态与事件受控，不读取真实视频或证明实际解码。 |
| `npm run verify:subtitles` | 字幕解析、匹配、服务、批处理与两种网页播放器的实际 VTT 显示；浏览器另查 metadata 前跳末尾、偏长时长提示、正确进度和明确重播，以及直连/兼容时间链接的小数秒定位与加载前暂停、手动定位保留暂停。 | 合成字幕、临时文件/服务和私有 Chromium；浏览器使用 FFmpeg 生成的 60 秒中性 MP4 实际解码，末尾覆盖 60/600 秒提示，链接定位覆盖直连 6.5 秒和兼容绝对 20.25 秒，手动定位覆盖直连 11.75 秒及全屏 G 入口 6.25 秒；不读取真实媒体或代表设备验收。 |
| `npm run verify:person-profile-browser` | 人物映射编辑器关闭、重开、切换人物或视图时的读取取消与写入后续动作归属；保存失败重试、幂等重试、合并预览、异步保存回执、同人物重绘保留草稿及封面选择器重开。 | 当前 lazy wrapper 和人物资料组件、私有 Chromium、受控宿主和合成 API；18 个行为场景与 3 个负控，已发写入继续完成，过期结果不再触发确认、导航或后续任务，不操作真实人物、文件夹或身份。 |
| `npm run verify:fanhao-requests` | 生产请求服务、分页控制器及 shell 的取消、预取与归属；八类作品列表按原始响应行数推进，去重、空页停载、失败原位重试，旧响应/旧 finally 不释放新请求；人物批量删除的回执只更新原导航。 | VM、可控 HTTP Promise 与真实 helper；集合分页及普通收藏写入 93 场景与 5 负控，新增同作品去重、不同作品并行、完成释放、setup 异常及同步重入保护，含启动失败消费、普通预取失败丢弃和旧失败不清除新缓存，另含人物/番号/片商链。人物删除 12 场景与 3 负控：新人物/范围/同人新导航的多选、游标、请求不被旧回执改动，原页完成则禁预取、从 offset 0 重读，刷新期间新导航抑制旧错误。不访问正式服务/数据库或执行真实删除。 |
| `npm run verify:fanhao-requests-browser` | 实际 shell 中范围乱序、迟到响应、筛选、搜索输入法/快捷键；七类作品分页及收藏确认移除后的续页；搜索失败区分无结果，可保留条件重试或清空，旧面板不能回跳，恢复焦点尊重新操作。 | 私有 loopback 与无头 Chrome/Edge；append offset 3/6/7，空页 total 999 停载，排行展示总数独立。390px 收藏移除后 offset 48→47 且不漏原第 48 项。搜索 320px 长错误、44px 实际点击与 Enter/Space、重复失败/成功、历史不增、重试前/期间中文草稿与选区、新焦点或单独 wheel、不同/同查询新导航的迟到成功失败均覆盖。API/输入法均合成，不访问正式服务。 |
| `npm run verify:fanhao-favorite-browser` | 普通作品列表收藏确认就地更新星标；失败仅恢复客户端快照，并在原卡持续显示“收藏操作未确认”与纯文本原因，保留卡片、封面、滚动和焦点。提示可用键盘滚动原因和 44px 关闭按钮；关闭不发请求，等待时保留提示并阻止关闭，有效确认后清除，后续输入和视口手势优先；同一作品的在途切换按作品去重，替换卡片继承原生禁用与等待状态，收藏夹回执也不能提前解锁；成功或失败在当前呈现同步前释放占位，不同作品继续并行，旧收尾不清除同步重入的新请求，退休星标不能再提交；迟到回执不重画新搜索错误或抢占新输入，同 ID 的新卡同步星标，收藏成员移除和“仅收藏”筛选沿用各自分页归属；移夹留在“全部”页时同步当前选择/计数并保留焦点，新网格同 ID 仍反映在途禁用，目标夹成员变化按当前条件重新读取。移夹失败在原卡片内持续显示原因和重试，选择框回滚后重试仍使用失败目标；等待保留反馈并去重，成功清除反馈时保护后续输入焦点。长列表中单独的滚动通知不再否决收藏夹原控件的焦点恢复，真实指针、按键、滚轮、触摸或新焦点仍优先；需要恢复的选择框若被顶栏遮挡，只按当前顶栏和视口边界滚动必要距离。重试等待期间较新的滚轮和页面滚动按键保留新位置；成功清除错误区仍以 preventScroll 返回选择框，没有新视口手势时继续显露正常重试及原因区返回的控件，重复按键或再次点击原重试不取消显露。 | 实际 shell、私有 Chromium、合成 API 与 SVG 封面，42 场景与 24 行为负控。1000 卡成功/回滚均保留全部原卡和封面，成功无新网格元素，失败仅新增本卡提示子树，封面赋值为 0、滚动偏差小于 1px；同探针旧实现脱离全部原卡且焦点丢失。普通失败的原生对照中，旧实现弹出一次 alert，关闭后原因不可再读；新面板保留原因、原输入框完整链及后续中文草稿和反向选区。重复失败复用原节点，busy 关闭不生效，退休关闭与挂载旧卡的迟到失败均不影响新导航；不自动核对或重发 toggle。新增真实操作对照中，旧实现等待期间切到同 ID 新卡仍能原生 Enter 提交两次，toggle 回执互相抵消；修正后新卡保持禁用、仅一次 POST 且确认收藏，草稿、反向选区、当前焦点和完整新节点链保留。成功／失败均恢复当前按钮，旧节点受控事件失效，当前按钮随后仍能原生切换；另核对收藏夹 PUT 与普通 POST 交错不解除等待。跨页收藏移除保留新卡、焦点和续页入口，原始游标 48→47；人物“仅收藏”重新按当前条件读取。原/替换后的搜索网格等待后退目录回包时，旧收藏回执不能重发旧查询；真实新筛选页仍可刷新。已稳定封面的 HTTP 增量两者均为 0，不据此宣称网络收益；移夹后“全部”页 1000 卡也保留全部原卡、0 新网格元素/图源赋值/滚动变化；选定夹移出仍 48→47，目标空夹/持有旧快照的读取完成后能出现新成员，新错误面板不被重画。320px 移夹失败另核对长原因键盘滚动、至少 44px 的原生重试、重复失败、退休控件失效及明确目标保留。另含 30 条列表原生方向键及浏览器滚动／真实滚轮／PageDown／较新输入五种归属检查，恢复控件须完整位于实际吸顶栏下并可命中；反证分别关闭焦点归属和可见性校正。收藏夹重试另有八分支及三项精准反证，其中两支用真实浏览器滚动 API 受控触发遮挡并验证显露许可，核对新视口优先、正常显露和原重试重复点击；同链真实滚轮的旧实现把 1111px 拉回 1015px，修正后保持 1111px，原卡片、输入链及两次明确目标 PUT 保留。A 标记重试成功后，原按钮也按实际顶栏边界显露；七种原生键盘／指针分支同时核对原因区返回、重复按键／点击去重及后续输入／滚轮／PageDown 优先，14 类标记子集与九项专项反证见[标记验证页](./fanhao-local-marker-verification.md)，不重复相加。不操作正式收藏或读取真实媒体。 |
| `npm run verify:photo-pager-keyboard` | 单页图片弹层的 Tab 边界、背景焦点拦截、入口焦点恢复、翻页和迟到元数据下的缩略图焦点，以及聚焦控件显隐、组合快捷键与输入法按键。 | 当前完整图片查看器与私有 Chromium、合成图片/API；完整查看器 95 个场景中的 4 项正向子集，另有 4 个负控，不访问正式图库。 |
| `npm run verify:gallery-image-retry` | 大图模式当前图失败提示、原地重试和重复点击去重；再次失败、翻邻图、关闭重开及迟到目录归属，保留缩放、查看器/缩略图节点、页码和后续焦点。 | 当前完整大图查看器与样式、私有 Chromium、合成图片失败与门控 API；完整查看器 95 个场景中的 6 项正向子集，另有 2 个负控，含 320px 真实按钮点击，不读取正式图库或重载相邻图片。 |
| `npm run verify:gallery-page-jump` | 点击原页码进入数字跳转，首/末张、严格整数和当前目录范围校验；迟到全目录不覆盖草稿与焦点，面板键盘/IME、取消和旧控件归属；同页保留缩放，不同页沿用原翻页规则。 | 实际查看器和独立宿主、私有 Chromium；完整查看器 95 个场景已包含本专项 6 项正向，3 个负控另作反证，不相加为独立场景总数；含 320px/1280px、10000 张合成 DTO，不读取真实相册。 |
| `npm run verify:gallery-reader-width` | 长页套图原位切换宽度，保留图片、队列、焦点和已读位置。旋转前已排队的进度回调要等新布局就绪后再采样。 | 11 项浏览器场景与 5 项反向检查。观察器模式 1000 张、回退模式 300 张，宽度切换均未新建元素。覆盖延迟图片、滚轮和离开页面。 |
| `npm run verify:gallery-visible-loading` | 长相册滚动后的实际可见图片能完成解码；应用队列分配槽位时启动原生请求，避免浏览器 lazy 延后占满全部槽，保留原 4 并发、预加载窗口、释放与代际边界。 | 当前 renderer/CSS、私有 Chromium 与合成 SVG；8 项场景与 2 项反向检查。用 decode、视口交集及 elementFromPoint 核对可见像素；1000 张 IO / 300 张 fallback 各三次远距离定位，请求数门禁均不超过 52，不加载整相册或推断正式网络耗时。 |
| `npm run verify:gallery-image-pan` | 大图放大后用鼠标、触摸主指针拖动平移；取消/丢失捕获、换倍率、换图、换源或关闭释放手势，同图迟到目录保留当前拖动；拟合态仍用原滑动翻页，保留缩放、页码、DOM与图片来源。 | 实际查看器、私有 Chromium、合成已解码 SVG；4 项场景与 2 项反向检查。1280px 鼠标与 320px CDP 触摸均查双向拖动后的可见图片坐标、elementFromPoint、capture 清理及 0 新图请求；触摸为浏览器仿真，不代表真机验收。 |
| `npm run verify:gallery-list-return` | 从阅读页返回长列表时，按相册 ID 恢复滚动位置。键盘打开时恢复焦点，后续滚动、查询或导航可取消恢复。 | 在 1280px 和 390px 视口用 1000 本合成相册检查卡片位置、封面解码和实际命中。浏览器前进和后退另见[套图返回与旋转](../architecture/gallery-lists.md#web-套图返回与旋转)。 |
| `npm run verify:manga-image-layout` | 300 页与 1000 页漫画的图片空间预留、解码前后的页高与滚动位置、零布局位移，以及未知/无效尺寸的回退。 | 当前漫画阅读页与完整样式、私有 Chromium、门控合成图片；完整阅读器 125 个场景中的 3 项正向子集，另有 1 个负控，核对布局和 fixture 请求预算，不推导正式图库首屏请求数下降或真实网络性能。 |
| `npm run verify:manga-image-retry` | 漫画单页加载失败后重试、重复点击去重、再次失败、切章后的旧回调，以及保留相邻图片、章节 DOM、路线、阅读进度、宽度与滚动；覆盖已知矮横图和未知尺寸窄屏，连续矮图失败的操作进入限高恢复条，键盘连续重试、成功后的焦点交接只滚动条内内容。 | 当前阅读器、私有 Chromium 和合成失败图片/API；完整阅读器 125 个场景已包含本专项 9 项正向，4 个负控另作反证，不相加为独立场景总数；错误控件按需创建，重试仅重载对应图片，不读取实际漫画。 |
| `npm run verify:manga-chapter-navigation` | 后台漫画更新完成时就地更新当前阅读页的上一话/下一话，新增已下载章节可直接续读；未完成的紧邻章保持禁用并说明原因，不跳过故事。点击始终根据当前目录定位，旧漫画/旧章节回包不能改变新阅读页。 | 当前漫画模块/CSS、私有 Chromium 与合成更新/章节/图片；完整阅读器 125 场景含专项 4 项，另有 2 行为负控。元数据刷新新建元素及 img 均为 0，原阅读页/图片节点、420px 滚动、进度与宽度按钮焦点保留；不连接真实下载任务或图库。 |
| `npm run verify:gallery-search-focus` | 套图和影视搜索提交后切换筛选控件、移动光标及空结果重绘后的继续搜索，拒绝迟到回调夺走新的焦点或选区。 | 当前图库页面、私有 Chromium 和合成 API；完整列表 87 个场景中的 4 项正向子集，另有 2 个恢复旧延迟回调的负控，不操作正式资料库。 |
| `npm run verify:gallery-search-input` | 套图/影视搜索的中文合成确认、取消、尾随 229 与清空；后台摘要/列表刷新保留搜索框及祖先节点连接，不触发 blur 或覆盖草稿、焦点和选区，合成结束后普通搜索仍可使用。 | 当前完整图库、私有 Chromium 与合成 API；完整列表 87 个场景已包含本专项 8 项正向，3 个行为负控另作反证，不相加为独立场景总数；未驱动系统原生输入法候选窗或操作真实资料。 |
| `npm run verify:gallery-control-construction` | 仅创建当前模式展示的筛选 select/Option；同模式追加和摘要刷新保留搜索 field、原生 select、group 与 row 的完整祖先链，相同 facets 不重造选项，变化时按值与出现顺序同步名称、计数标题和缺失选中项回退。套图分类条及展开菜单原位更新，保留焦点和菜单滚动；分类重排不移动仍聚焦的按钮，删除当前按钮或跨越四分类边界时回到可用控件。保留排序规范化、搜索草稿/IME、照片相关性禁用规则；新搜索首包等待期间仍可操作现有分类控件，导航后退休的点击、Escape 与下拉事件失效。 | 当前图库与私有 Chromium；5 模式各 3 次样本，另有旧 eager 构建、临时移出原生 select 或展开分类菜单后补焦点的 3 项行为负控，均直接命中相应断言。1000 分类/300 人物的相同数据刷新中，电视/人物视图的 1302、影视视图的 1006 个原选项全部保留，select/Option 新建均为 0、blur/断连均为 0；初建套图无搜索样本仍保留原 1305→3 优化；套图相同千分类回包保留全部 1005 个分类按钮、新建 0，菜单展开、完整祖先、焦点及滚动保留。分类重排、删除、四／五分类边界、重复值及搜索等待期间的真实分类跳转均核对，320px 聚焦分类重排后仍可见且命中。变化 facets 的数量、标题、回退及后续原生键盘 API 请求与宿主式真实 router 序列化已核对，不把最终 refocus 误算为持续保焦点；未证明系统弹出窗行为或实际资料库时延。 |
| `npm run verify:music-reader-browser` | 在音乐馆检查深链接、历史导航、输入法、跨页合并和行内键盘操作。切歌、播放、队列增删及连续移动需保留各自的进度与目标。覆盖歌单编辑、清空历史、收藏及评分的迟到回执、请求前后顺序和失败重试。 | 私有 Chromium、按请求控制返回时机的合成 API 及受控音频。检查其他标签页改动保存队列后的恢复、错误歌曲回执、同曲连续操作、确认后重新选择展示版本及播放位置。去重、队列、时间轴和歌词等专项与本入口有重叠。实际音频解码和设备播放需另测。 |
| `npm run verify:music-queue-context-browser` | 长队列移动、移除、清空、折叠、分页和开始播放后保留滚动及操作焦点；首尾按钮禁用时回落到可用动作，移除后落到相邻歌曲，尊重新的外部焦点；覆盖尚未播放时的首曲重排与当前歌曲面板替换。 | 真实音乐页与完整 CSS、私有 Chromium、合成 API 和受控 Audio；音乐完整入口中的 48 项正向子集，另有 5 个局部负控；覆盖 1440/390px、长标题和内容可见性占位，不使用实际歌库或证明音频解码。 |
| `npm run verify:music-queue-move-browser` | 完整展开队列按明确相邻 delta 搬动原行；连续移动后播放/删除仍操作同一歌曲，保留全部顺序、标记、首尾按钮、焦点和滚动；部分分页、DOM 不匹配与失败回滚继续原刷新路径。 | 私有 Chromium、实际按钮与受控 Audio；音乐完整入口中的 16 项正向子集，另有 4 个负控。240/2400 项各三次交互仅为重复采样，2400 项新建元素 14410→0、行全部保留；本机同步处理约 45–65→13–14ms，仅诊断，非持久化或设备延迟保证。 |
| `npm run verify:music-rating-browser` | 同账号、同歌曲顺序写入并合并未发送选择，不同歌曲可并行，清分 0 保留。末次失败显示原因和最近确认分数，开始重试保留提示；旧歌曲回包不重建新播放页。普通排序读取等待确认值补回，评分排序或智能列表保留必要维护；共享刷新失败可见且不覆盖较新失败。评分已保存后的列表失败与保存失败分别提示，已有同原因恢复面板不重复。 | 实际音乐宿主/星标、私有 Chromium、合成 API 评分映射与受控 Audio；18 场景、6 行为负控及 147 请求归属检查通过。覆盖 3→4→5 只提交 3/5、失败回退/重试、跨曲并行、账号切换、评分重排和迟到错误归属；强化既有场景核对 320px 提示命中、重试节点保留及 B 歌词页两种旧回包的完整节点链、草稿、选区、焦点、滚动与零新元素。动作检查另覆盖内部维护延续提示、已有读取不取消且各副本保留确认分数、容量拒绝恢复及共享失败恰好交给一个调用者；不操作正式评分或证明真实持久化、音频解码或设备输出。 |
| `npm run verify:music-search-suggestions-browser` | 同一查询的自动列表刷新保留慢返回的搜索联想，建议可通过指针和 Tab/Enter 快选；同查询重绘按稳定歌曲 ID 保留焦点，旧查询/卸载按钮不能操作新页面。选中缓存建议时消费尾随自动搜索，歌曲/歌手/专辑仅执行一次相应导航；新焦点、IME、Enter、Escape 与离页遵循原有取消规则。 | 实际音乐宿主与样式、私有 Chromium、合成 API 和受控 Audio；25 正向与 4 行为负控，其中 13 项快选、复用 IME 10 项与路由取消 2 项。覆盖慢/早返回及忽略 Abort、320/390px 44px 可点击区域、真实键盘和稳定项目调序；不驱动系统输入法或读取真实歌库。 |
| `npm run verify:music-playback-recovery-browser` | 音频错误重试保留位置、音量、倍速及暂停意图；metadata 前显式跳转优先于旧保存点并穿过失败重试，换源/账号释放旧意图。手动上下曲在循环模式跨队首/尾，显式不循环仍优先，顺序/单曲与随机遵守各自边界，移除当前曲/清空其他曲不误停播放。 | 当前音乐页、引擎和 actions、私有 Chromium；40 场景与 15 负控，其中 25 项原生 Audio 解码合成 WAV、15 项受控媒体。含 0/5/连续 10 秒新跳转、503 重试、同 URL 新曲 0/17 秒、storage→reload、真实模式/队列按钮与单首不重载；核对位置/暂停/倍速/队列/进度，不读取正式音频或证明设备输出。 |
| `npm run verify:music-lyric-find-browser` | 当前时间轴或纯文本歌词逐行查找、计数、上下循环及 Enter/Shift+Enter；IME 和旧控件归属。时间轴行可跳转且保留播放/暂停状态；纯文本保留空行、可选择复制，标明无时间轴，点击或键盘阅读均不跳转、不改变播放。 | 当前音乐页、完整样式、私有 Chromium 与受控 Audio；音乐完整入口中的 42 项正向子集，另有 16 个负控。5000 行按最多 120 行分段，查找/手动选段及有时间轴时的跟随同步段号；同 raw 重绘保留查询，换源和旧控件有归属。覆盖 320/390px、44px 控件、正文在播放栏上方、慢详情回包；不扩展库级检索，不使用真实歌库或证明音频解码。 |
| `npm run verify:novel-progress-browser` | 普通进度保存失败持续提供原地重试，现场读取新位置并生成新序号；自动合并期间保留失败及忙态归属，有效回执才清提示，未应用回执、旧页面和迟到失败不能伪造保存结果。保留旧串行、离页补发、显式旧进度确认与会话刷新合同。 | 私有 Chromium、合成正文与实际 store 的临时 SQLite；完整 11 项通过，新增 3 项不与整包重复相加。正文、Range、焦点和滚动保留，断言实际数据库位置及回执；另有同序号 keepalive 确认后迟到普通失败的实际前后对照。pagehide/恢复帧受控，不访问正式书库。 |
| `npm run verify:novel-reader-browser` | 独立小说馆的深链接、历史导航、书库与章节乱序、目录和预取取消；加载期间卡片保留、重复 ID 更新、原始 offset、版本/来源变化后的补齐与限次重试，以及滚动和进度归属；千段正文的设置就地更新、焦点/步进边界与阅读比例保持，长目录分页、搜索、排序和当前章节定位；普通/作者书库打开详情或正文时保留等待态，同书详情的目录局部更新，校正回包保留提交后的新草稿。 | 当前宿主与阅读页、完整样式，完整 326 场景通过；私有 Chromium、合成文本与 API。日期、开书等待、目录、校正、恢复、面板、位置、搜索与排行重试专项均包含在完整入口中；完整场景数以当次脚本输出为准，不将专项数相加，负控另作反证，不使用真实书库或采集任务。 |
| `npm run verify:novel-ranking-recovery` | 排行榜初次/跨页失败均显示当前错误及重试，保留排序、页码和旧结果真实序号；重复失败、成功后焦点恢复让位于用户新焦点，旧重试/迟到结果不改新排序或新书详情。 | 当前实际宿主、私有 Chromium 与合成书/API；4 项正向与 3 个行为负控，含 320px 可见文本、真实点击/Enter、失败保留 offset 48 及旧 offset 0 不被新页码覆盖；不读取真实书库或证明后台采集成功。 |
| `npm run verify:novel-book-mutation` | 保存/删除互斥单飞，均可取消。PATCH 等待时可继续编辑，成功回包保留提交后的新草稿和进行中的组合输入，明确未保存状态；再次原生保存提交 V2，无新编辑的确认仍关闭。失败保留 V2 重试；删除提示使用确认书名，PATCH 解除旧删除确认。迟到回包和删除后读取仍遵守原弹窗、书籍与导航归属。 | 实际 `/novels` 宿主与私有 Chromium，20 场景与 6 行为负控；normal/ignore-abort 均核对四字段、完整控件祖先链、原生选区、焦点零丢失、文本框滚动、精确 V1/V2 请求体和确认后的详情。组合输入使用合成事件，不宣称真实系统输入法验收；原 Escape/关闭、独立重开、busy 隔离和 B 正文 DOM/Range/滚动合同保留。PATCH/DELETE 仅为明确 A/B 的合成回执，不操作正式书库，也不代表服务器写入可取消。 |
| `npm run verify:novel-reader-keyboard` | 正文裸左右键继续切章，Alt/Ctrl/Meta/Shift 修饰方向键留给浏览器与原生文本选择；面板 Escape、目录 Tab/Shift+Tab 和嵌套输入控件保护继续生效。 | 实际小说宿主、私有 Chromium，4 场景与 2 负控；1000 段 Shift 选择 10→11→10、节点/滚动/URL、事件 defaultPrevented 与真实历史前进后退均核对。无头浏览器未执行 Alt 加速器时使用 goBack/goForward 补证，不据此宣称 OS 组合键全链。 |
| `npm run verify:novel-list-return-browser` | 从书库、搜索、作者、我的小说或排行榜打开书后，详情/正文提供“返回列表”，保留来源条件、页码、已载范围与目标位置；既有“小说书库”仍回完整书库。未变更的普通来源可复用缓存，校正/删除或来源版本变化后重读；失败重试仍保留来源，新的查询、焦点和滚动使延后恢复失效。同书目录完成或失败时保留已可操作的详情与返回控件。 | 实际小说宿主/CSS、私有 Chromium、合成书库与门控 API；40 正向与 6 行为负控，含正常及忽略 Abort 两种传输。核对缓存 0 重读、正文进度、作者条件、我的阅读记录和排行页码；来源重读沿既有真实服务 limit 上限与 nextOffset 协议；6004 原始响应/6000 本去重书籍、5000 请求仅交 4980 条后从 4980 续读、空页停载均覆盖。320/390px 目录成功/503核对焦点、草稿及完整祖先链。旧校正/删除/重导入只使来源缓存失效，不重画新书；深链不构造虚假来源。不操作正式小说、收藏或采集任务。 |
| `node tests/verify_novel_reader_requests.mjs "--case=library date formatting"` | 共享固定中文日期格式器，逐项保留日期、无效/缺失值、排行榜格式和全部卡片。 | 小说完整入口中的 2 项正向子集，每例 1000 本书、三轮完整重绘；渲染期日期格式器构造 2994→0（模块初始化 1 次），JS/布局耗时仅作本机诊断，不证明真实 API 或端到端延迟。 |
| `npm run verify:novel-catalog` | 一万章目录每页最多 120 个章节按钮，深页定位、页码边界、完整目录搜索、正倒序、当前章节定位、窄屏/键盘，以及选章后的迟到响应归属；详情翻页复用已读目录，小目录搜索空结果时 Tab 跳过隐藏分页控件。 | 当前完整小说页、私有 Chromium、合成章节和门控 API；小说完整入口中的 10 项正向子集，另有 6 个负控。目录分组保留原 DOM 上限、定位计算与可见焦点断言；10000 章阅读目录/5000 章详情目录的中文组合期不提交查询或重建结果，最终文字只过滤一次，候选 Escape 不关目录，旧输入不能改新书，不读取真实书库或证明实际资料库延迟。 |
| `npm run verify:novel-navigation-recovery` | 已有正文时章节切换失败保留原文、滚动和目标，当前上下文一键重试；再次失败、设置/目录重绘和进度保存失败后仍保留动作，新导航及新的焦点意图使旧动作或恢复焦点失效。 | 当前小说页、私有 Chromium、合成章节与门控 API；小说完整入口中的 12 项正向子集，另有 3 个负控；含 320px 长错误下实际点击，不覆盖首次直达详情/章节失败，不使用真实书库。 |
| `npm run verify:novel-reader-panels` | 开关目录和设置、目录加载和迟到响应时就地更新固定面板；保留千段正文、工具栏节点、文字选择、阅读比例与焦点，维护目录打开时的 inert、展开状态和 Escape 返回。 | 当前完整小说页、私有 Chromium、合成文本和门控 API；小说完整入口中的 6 项正向子集，另有 1 个关闭复用的负控；一万章目录仍按页渲染，不读取真实书库。 |
| `npm run verify:novel-reader-position` | 设置中的章节位置输入支持 0–100 与小数、Enter/前往；原正文、选区、焦点和路线保留，复用原进度 writer；近零百分比关开面板或再读章节不归零，旧表单/迟到帧与新滚动意图有归属。 | 当前完整小说页、实际宿主和私有 Chromium；小说完整入口中的 8 项正向子集，另有 2 个负控；含 1000 段正文、320px、0/0.05/0.1/37.5/100 及 50.123% 等多位小数，不读取真实书库。 |
| `npm run verify:novel-search-input` | 书库搜索成功/失败回包保留搜索框、后续中文草稿、焦点和选区；同书库或作者列表的排序保留原生下拉框、选项与完整祖先链，连续方向键选择不中断。新查询、分类、阅读和历史导航按原规则重建，旧搜索或排序控件不能向新页面发起读取，不抢走用户的新焦点。 | 当前小说页、私有 Chromium、原生方向键与合成门控 API；14 项搜索和 6 项排序正向子集、4 个行为负控及完整小说 312 场景通过，包含 320px 失败重试与桌面成功后的连续排序。组合输入通过事件投递与实际输入节点保留验证，未实测系统输入法。 |
