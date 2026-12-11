export function createShortVideoPlaybackSettings(deps) {
  const {
    activePlayer,
    bindShortVideoModalFocusLoop,
    closePlaybackSettings,
    createIcon,
    deleteShortVideo,
    focusShortVideoTransientModal,
    formatPlaybackRate,
    getBrowser,
    getWorkGrid,
    isCurrentShortVideo,
    isGalleryPost,
    isolateShortVideoTransientModal,
    loadVideos,
    normalizePlaybackRate,
    openAdjacent,
    openDouyinLink,
    openPlayerCollectionPicker,
    originalDouyinUrl,
    playbackRates,
    runShortVideoLocalAction,
    setPlaybackRate,
    shareShortVideo,
    showBrowserToast,
    showError,
    shortVideoPictureInPictureState,
    state,
    syncActivePlaybackMode,
    syncShortVideoFullscreenControl,
    toggleClearScreen,
    toggleShortVideoDislike,
    toggleShortVideoFullscreen,
    toggleShortVideoPictureInPicture,
    writeAutoNextPreference
  } = deps;

  function showPlaybackSettings(video = state.shortVideo?.current, options = {}) {
    if (options.isCurrent?.() === false) return;
    const browser = getBrowser();
    if (!browser) return;
    const galleryMode = isGalleryPost(video);
    const speedOnly = Boolean(options.speedOnly && !galleryMode);
    const existingOverlay = browser.querySelector(".short-video-more-overlay");

    const overlay = document.createElement("div");
    overlay.className = `short-video-more-overlay${speedOnly ? " is-speed-picker" : ""}`;
    overlay._shortVideoReturnFocus = options.trigger || null;
    overlay.addEventListener("click", (event) => {
      if (event.target === overlay) closePlaybackSettings(overlay);
    });

    const sheet = document.createElement("section");
    sheet.className = `short-video-more-sheet${speedOnly ? " is-speed-picker" : ""}`;
    sheet.setAttribute("role", "dialog");
    sheet.setAttribute("aria-modal", "true");
    sheet.setAttribute("aria-labelledby", "short-video-playback-settings-title");
    sheet.tabIndex = -1;

    const header = document.createElement("header");
    header.className = "short-video-more-head";
    const headingWrap = document.createElement("div");
    const eyebrow = document.createElement("span");
    eyebrow.textContent = "本地播放器";
    const heading = document.createElement("h2");
    heading.id = "short-video-playback-settings-title";
    heading.textContent = speedOnly ? "播放速度" : "更多功能";
    headingWrap.append(eyebrow, heading);
    const close = document.createElement("button");
    close.type = "button";
    close.className = "short-video-more-close";
    close.append(createIcon("close"));
    close.setAttribute("aria-label", speedOnly ? "关闭播放速度" : "关闭更多功能");
    close.addEventListener("click", () => closePlaybackSettings(overlay));
    header.append(headingWrap, close);

    const speedSection = document.createElement("section");
    speedSection.className = "short-video-speed-section";
    const speedHead = document.createElement("div");
    const speedTitle = document.createElement("strong");
    speedTitle.textContent = "播放速度";
    const speedCurrent = document.createElement("span");
    speedHead.append(speedTitle, speedCurrent);
    const speedGrid = document.createElement("div");
    speedGrid.className = "short-video-speed-grid";
    const speedButtons = new Map();
    const syncSpeedButtons = () => {
      const currentRate = normalizePlaybackRate(state.shortVideo?.playbackRate);
      speedCurrent.textContent = `当前 ${formatPlaybackRate(currentRate)}`;
      for (const [value, button] of speedButtons) {
        const active = value === currentRate;
        button.classList.toggle("active", active);
        button.setAttribute("aria-pressed", String(active));
      }
    };
    for (const value of playbackRates) {
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = formatPlaybackRate(value);
      button.addEventListener("click", () => {
        setPlaybackRate(value);
        syncSpeedButtons();
        if (speedOnly) closePlaybackSettings(overlay);
      });
      speedButtons.set(value, button);
      speedGrid.append(button);
    }
    speedSection.append(speedHead, speedGrid);

    let syncPictureInPicture = () => {};
    const mountSettings = (initialFocus) => {
      overlay.append(sheet);
      browser.append(overlay);
      isolateShortVideoTransientModal(overlay);
      if (existingOverlay) closePlaybackSettings(existingOverlay, { restoreFocus: false });
      syncPictureInPicture();
      bindShortVideoModalFocusLoop(overlay, sheet, () => closePlaybackSettings(overlay));
      focusShortVideoTransientModal(sheet, initialFocus);
    };
    if (speedOnly) {
      sheet.append(header, speedSection);
      syncSpeedButtons();
      mountSettings(speedButtons.get(normalizePlaybackRate(state.shortVideo?.playbackRate)) || close);
      return;
    }

    const actions = document.createElement("div");
    actions.className = "short-video-more-actions is-primary-actions";
    const player = activePlayer();
    const pip = playbackSettingsAction(
      "画中画",
      "悬浮在其他窗口上方",
      "pictureInPicture",
      () => {
        pip.shortVideoSyncPictureInPicture();
        if (pip.disabled) return;
        toggleShortVideoPictureInPicture(player);
        closePlaybackSettings(overlay, { restoreFocus: false });
      }
    );
    pip.dataset.shortVideoPictureInPictureControl = "settings";
    pip.shortVideoSyncPictureInPicture = () => {
      const contextCurrent = Boolean(overlay.isConnected && getBrowser() === browser && isCurrentShortVideo(video));
      const current = Boolean(player && contextCurrent && activePlayer() === player);
      const status = shortVideoPictureInPictureState?.() || {};
      const active = Boolean(current && status.active);
      const pending = Boolean(current && status.pending);
      const supported = Boolean(current && status.supported && typeof toggleShortVideoPictureInPicture === "function");
      const ready = status.ready !== false;
      const label = active ? "退出画中画" : "画中画";
      pip.disabled = !current || typeof toggleShortVideoPictureInPicture !== "function"
        || pending || !(active || (supported && ready));
      pip.classList.toggle("active", active);
      pip.setAttribute("aria-label", label);
      pip.title = label;
      pip.setAttribute("aria-pressed", String(active));
      pip.setAttribute("aria-busy", String(pending));
      pip.querySelector("b").textContent = label;
      pip.querySelector("small").textContent = !contextCurrent || (player && !current) ? "当前作品已切换"
        : pending ? (active ? "正在退出画中画" : "正在打开画中画")
        : active ? "返回页面内播放"
        : supported ? (ready ? "悬浮在其他窗口上方" : "视频加载后可用") : (status.unavailableReason || "当前作品不支持");
    };
    syncPictureInPicture = pip.shortVideoSyncPictureInPicture;

    const fullscreen = playbackSettingsAction("全屏播放", "沉浸观看当前作品", "fullscreen", () => {
      closePlaybackSettings(overlay, { restoreFocus: false });
      toggleShortVideoFullscreen();
    });
    fullscreen.dataset.shortVideoFullscreenControl = "settings";
    syncShortVideoFullscreenControl(fullscreen);

    const autoNext = playbackSettingsAction("连播", "播完自动切换下一条", "repeat", () => {
      state.shortVideo.autoNext = !state.shortVideo.autoNext;
      writeAutoNextPreference(state.shortVideo.autoNext);
      syncActivePlaybackMode();
      autoNext.classList.toggle("active", state.shortVideo.autoNext);
      autoNext.setAttribute("aria-pressed", String(state.shortVideo.autoNext));
      autoNext.querySelector("small").textContent = state.shortVideo.autoNext ? "已开启，播完切换下一条" : "播完自动切换下一条";
      getWorkGrid()?.querySelector?.(".short-video-control-auto")?.classList.toggle("active", state.shortVideo.autoNext);
    });
    autoNext.classList.toggle("active", Boolean(state.shortVideo.autoNext));
    autoNext.setAttribute("aria-pressed", String(Boolean(state.shortVideo.autoNext)));
    if (state.shortVideo.autoNext) autoNext.querySelector("small").textContent = "已开启，播完切换下一条";

    const clearScreenHint = window.matchMedia?.("(max-width: 680px)")?.matches
      ? "进入后轻触画面恢复"
      : "快捷键 J，再按恢复";
    const clearScreen = playbackSettingsAction("清屏播放", clearScreenHint, "clearScreen", () => {
      closePlaybackSettings(overlay, { restoreFocus: false });
      toggleClearScreen({ returnFocus: overlay._shortVideoReturnFocus });
    });
    const copyLink = playbackSettingsAction("分享作品", "复制链接或打开系统分享", "link", () => {
      shareShortVideo(video, { trigger: overlay._shortVideoReturnFocus });
    });
    const addToCollection = playbackSettingsAction("加入清单", "选择要保存作品的清单", "plusBadge", () => {
      if (!overlay.isConnected || getBrowser() !== browser || !isCurrentShortVideo(video)) return;
      if (openPlayerCollectionPicker(video, { trigger: overlay._shortVideoReturnFocus, playerBrowser: browser })) {
        closePlaybackSettings(overlay, { restoreFocus: false });
      }
    });
    addToCollection.classList.add("is-collection");
    addToCollection.disabled = !video?.id;
    const originalUrl = originalDouyinUrl(video);
    const original = playbackSettingsAction("抖音原视频", originalUrl ? "在新窗口打开" : "当前作品没有原始链接", "external", () => {
      closePlaybackSettings(overlay, { restoreFocus: false });
      openDouyinLink(video);
    });
    original.disabled = !originalUrl;
    const dislike = playbackSettingsAction(
      video?.actions?.disliked ? "撤销不感兴趣" : "不感兴趣",
      video?.actions?.disliked ? "重新允许出现在推荐中" : "减少此类内容推荐",
      "eyeOff",
      async () => {
        closePlaybackSettings(overlay, { restoreFocus: false });
        const disliked = await toggleShortVideoDislike(video);
        if (!disliked || state.shortVideo?.source !== "recommended" || !isCurrentShortVideo(video)) return;
        if (state.shortVideo.nextId) {
          openAdjacent(1).catch(showError);
          return;
        }
        state.shortVideo.current = null;
        state.shortVideo.data = null;
        loadVideos({ replaceRoute: true }).catch(showError);
      }
    );
    const deleteCurrent = playbackSettingsAction("删除作品", "删除本地记录与文件", "trash", () => {
      closePlaybackSettings(overlay, { restoreFocus: false });
      deleteShortVideo(video, { fromBrowser: true }).catch(showError);
    });
    deleteCurrent.classList.add("is-danger");
    const deleteGroup = playbackSettingsAction("删除同组", "清理同一文件夹作品", "folderTrash", () => {
      closePlaybackSettings(overlay, { restoreFocus: false });
      deleteShortVideo(video, { fromBrowser: true, scope: "group" }).catch(showError);
    });
    deleteGroup.classList.add("is-danger");
    const primarySection = document.createElement("section");
    primarySection.className = "short-video-more-section";
    const primaryTitle = document.createElement("strong");
    primaryTitle.textContent = "播放与分享";
    actions.append(pip, fullscreen, autoNext, clearScreen, copyLink, original);
    primarySection.append(primaryTitle, actions);

    const localSection = document.createElement("section");
    localSection.className = "short-video-more-section";
    const localTitle = document.createElement("strong");
    localTitle.textContent = "本地文件";
    const localActions = document.createElement("div");
    localActions.className = "short-video-more-actions is-primary-actions";
    const downloadOriginal = playbackSettingsAction(
      "下载原文件",
      galleryMode ? "图集请在作品目录中查看" : "保存当前视频文件",
      "download",
      () => {
        closePlaybackSettings(overlay, { restoreFocus: false });
        runShortVideoLocalAction(video, "download");
      }
    );
    downloadOriginal.disabled = galleryMode || !video?.id;
    const revealOriginal = playbackSettingsAction("定位原文件", "在资源管理器中选中", "search", () => {
      closePlaybackSettings(overlay, { restoreFocus: false });
      runShortVideoLocalAction(video, "reveal");
    });
    revealOriginal.disabled = !video?.id;
    const openAuthorFolder = playbackSettingsAction("作者文件夹", "打开作者本地目录", "folder", () => {
      closePlaybackSettings(overlay, { restoreFocus: false });
      runShortVideoLocalAction(video, "open-author-folder");
    });
    openAuthorFolder.disabled = !video?.id;
    localActions.append(downloadOriginal, revealOriginal, openAuthorFolder);
    localSection.append(localTitle, localActions);

    const manageSection = document.createElement("section");
    manageSection.className = "short-video-more-section";
    const manageTitle = document.createElement("strong");
    manageTitle.textContent = "内容管理";
    const manageActions = document.createElement("div");
    manageActions.className = "short-video-more-actions is-manage-actions";
    manageActions.append(addToCollection, dislike, deleteCurrent, deleteGroup);
    manageSection.append(manageTitle, manageActions);

    const shortcuts = document.createElement("details");
    shortcuts.className = "short-video-shortcuts";
    const shortcutsSummary = document.createElement("summary");
    const shortcutsTitle = document.createElement("strong");
    shortcutsTitle.textContent = "快捷操作";
    const shortcutsHint = document.createElement("span");
    shortcutsHint.textContent = "键盘与手势";
    shortcutsSummary.append(shortcutsTitle, shortcutsHint);
    const shortcutGrid = document.createElement("div");
    const shortcutItems = [
      ["Space", galleryMode ? "播放 / 暂停图集" : "播放 / 暂停视频"],
      ["M", galleryMode ? "开启 / 关闭图集音乐" : "静音"],
      ["F", "进入 / 退出全屏"],
      ["J", "清屏"],
      ...(!galleryMode ? [["按住画面", "临时 2×，松开恢复"]] : []),
      ["双击画面", "点赞当前作品"],
      ["←  →", galleryMode ? "切换图集内容" : "视频快退 / 快进 5 秒"],
      ["↑  ↓", "切换作品"],
      ["Esc", "关闭 / 返回"]
    ];
    for (const [key, label] of shortcutItems) {
      const item = document.createElement("span");
      const keyboard = document.createElement("kbd");
      keyboard.textContent = key;
      item.append(keyboard, document.createTextNode(label));
      shortcutGrid.append(item);
    }
    shortcuts.append(shortcutsSummary, shortcutGrid);

    sheet.append(header);
    if (!galleryMode) sheet.append(speedSection);
    sheet.append(primarySection, localSection, manageSection, shortcuts);
    if (!galleryMode) syncSpeedButtons();
    const initialFocus = options.focusSpeed && !galleryMode
      ? speedButtons.get(normalizePlaybackRate(state.shortVideo?.playbackRate))
      : close;
    mountSettings(initialFocus);
  }

  function playbackSettingsAction(label, description, icon, action) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "short-video-more-action";
    const visual = document.createElement("span");
    visual.append(createIcon(icon));
    const copy = document.createElement("span");
    const title = document.createElement("b");
    title.textContent = label;
    const detail = document.createElement("small");
    detail.textContent = description;
    copy.append(title, detail);
    button.append(visual, copy);
    button.addEventListener("click", action);
    return button;
  }


  return showPlaybackSettings;
}
