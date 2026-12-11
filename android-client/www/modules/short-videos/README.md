# Android 短视频模块

`android-module.js` 注册列表与搜索路由，`index.js` 的 `createShortVideoViews()` 负责组合模块内部的页面和控制器。

- `api.js`：服务端请求适配。
- `shared.js`：常量、参数规范化和纯格式化函数。
- `list/`：列表状态、分页、搜索、作者索引和列表 DOM。
- `player/native-feed.js`：把当前列表范围或作者范围交给原生短视频播放器。
- `ui/`：短视频图标。
- `styles/`：列表与作者索引样式。

模块运行时公开列表、搜索和 `deactivate`。短视频播放与作者主页统一由 `NativeShortVideoActivity` 负责，Android WebView 不再维护第二套播放或作者界面。
