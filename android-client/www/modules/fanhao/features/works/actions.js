import { postJson } from "../../../../js/api.js?v=assets-c4f42b9a8348";
import { updateCachedWorkDetail } from "./detail-cache.js";
import { accountChangedError, captureAccountOwner, isAccountOwnerCurrent } from "../../../../js/account-owner.js";
import { openFanhaoSheet } from "../../sheet.js?v=assets-c4f42b9a8348";
import { syncFavoriteButton } from "./favorite-folders.js?v=assets-c4f42b9a8348";
export function createWorkActions(deps) {
  const {
    detailErrorMessage,
    extractWorkCode,
    favoriteFolders,
    formatNumber,
    getActiveUrl,
    onUserStateChange,
    renderMessage, renderWorkDetail, workMove
  } = deps;
  const currentBaseUrl = () => String(getActiveUrl() || "").replace(/\/+$/u, "");

  function createActionRow(work) {
    const actions = document.createElement("div");
    actions.className = "detail-action-row";
    const owner = captureLocalAction(actions);
    const markerButton = actionButton("local-marker-action", "", () => toggleLocalMarker(work, "A", markerButton, owner));
    syncMarkerButton(markerButton, work, "A");
    const favoriteButton = actionButton("favorite-action", "", () => toggleFavorite(work, favoriteButton));
    syncFavoriteButton(favoriteButton, work);
    const moreButton = actionButton("work-more-action", "更多", () => openMoreActions(work, favoriteButton, moreButton, owner));
    actions.append(markerButton, favoriteButton, moreButton);
    return actions;
  }

  function openMoreActions(work, favoriteButton, trigger, owner) {
    if (!owner.ownsView()) return;
    const code = extractWorkCode(work);
    openFanhaoSheet({
      title: "更多操作",
      options: [
        { label: "迁移作品 / 查看状态", hidden: !work?.id || work.missingLocal, select: () => workMove?.openForWork?.(work) },
        {
          label: work.favoriteFolderName ? `收藏到… · 当前 ${work.favoriteFolderName}` : "收藏到…",
          hidden: !work?.id || work.missingLocal || !favoriteFolders,
          closeOnSelect: false,
          select: (_value, _button, close) => {
            close();
            favoriteFolders.openSavePicker(work, {
              trigger,
              onSaved: () => syncFavoriteButton(favoriteButton, work)
            });
          }
        },
        {
          label: "复制番号",
          hidden: !code,
          select: () => copyWorkCode(code)
        },
        {
          label: "打开资料来源",
          hidden: !work.javdbUrl,
          select: () => window.open(work.javdbUrl, "_blank", "noreferrer")
        },
        {
          label: "删除本地文件",
          variant: "danger wide",
          hidden: !work?.id || work.missingLocal,
          select: (_value, button) => deleteLocalFiles(work, button, owner)
        }
      ]
    });
  }

  async function copyWorkCode(code) {
    try {
      if (!navigator.clipboard?.writeText) throw new Error("clipboard unavailable");
      await navigator.clipboard.writeText(code);
      renderMessage(`番号 ${code} 已复制。`, "quiet", false);
    } catch {
      renderMessage("复制番号失败，请长按番号手动复制。", "error", false);
    }
  }

  function actionButton(className, text, onClick) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = className;
    button.textContent = text;
    button.addEventListener("click", onClick);
    return button;
  }

  function syncMarkerButton(button, work, marker = "A") {
    const key = String(marker || "A").toUpperCase();
    const active = (work.localMarkers || []).includes(key);
    button.hidden = Boolean(work.missingLocal);
    button.textContent = active ? `${key} 已标记` : `标记 ${key}`;
    button.title = active ? `移除 ${key} 标记` : `添加 ${key} 标记`;
    button.classList.toggle("active", active);
  }

  function syncDeleteButton(button, work) {
    const available = Boolean(work?.id && !work.missingLocal);
    button.hidden = !available;
    button.disabled = !available;
    button.textContent = "删除文件";
    button.title = available ? "删除这个作品的本地文件夹，数据库资料会保留" : "";
  }

  function captureLocalAction(control) {
    const baseUrl = currentBaseUrl();
    const accountScope = captureAccountOwner(baseUrl);
    const ownsView = () => control.isConnected && currentBaseUrl() === baseUrl && isAccountOwnerCurrent(accountScope);
    return { baseUrl, accountScope, ownsView };
  }

  async function toggleLocalMarker(work, marker, button, { baseUrl, accountScope, ownsView }) {
    if (!ownsView()) return;
    const original = structuredClone(work);
    const key = String(marker || "A").toUpperCase();
    const markers = new Set(work.localMarkers || []);
    const nextEnabled = !markers.has(key);
    button.disabled = true;
    button.textContent = nextEnabled ? "标记中" : "移除中";
    try {
      const data = await postJson(baseUrl, `/api/works/${encodeURIComponent(original.id)}/local-marker`, { marker: key, enabled: nextEnabled });
      if (nextEnabled) markers.add(key);
      else markers.delete(key);
      const patch = data.work || { localMarkers: [...markers] };
      void updateCachedWorkDetail({ ...original, ...patch }, baseUrl, accountScope).catch(() => {});
      if (!ownsView()) return;
      Object.assign(work, patch);
      renderMessage(nextEnabled ? `${key} 标记已添加。` : `${key} 标记已移除。`, "quiet", false);
    } catch (error) {
      if (ownsView()) renderMessage(detailErrorMessage(error, "更新作品标记失败，请稍后重试"), "error", false);
    } finally {
      if (ownsView()) {
        button.disabled = false;
        syncMarkerButton(button, work, key);
      }
    }
  }

  async function deleteLocalFiles(work, button, { baseUrl, accountScope, ownsView }) {
    if (!ownsView() || !work?.id || work.missingLocal) return;
    const title = work.title || work.directoryName || extractWorkCode(work) || "这个作品";
    if (!window.confirm(`确认删除「${title}」的本地文件夹？\n\n数据库资料会保留，删除后会显示为未下载。`)) return;
    const original = structuredClone(work);
    button.disabled = true;
    button.textContent = "删除中";
    try {
      const data = await postJson(baseUrl, `/api/works/${encodeURIComponent(original.id)}/local-files/delete`);
      const patch = data.work || { missingLocal: true };
      await updateCachedWorkDetail({ ...original, ...patch }, baseUrl, accountScope).catch(() => null);
      if (!ownsView()) return;
      Object.assign(work, patch);
      const removedEmpty = data.emptyRemovedPaths?.length ? `，并清理 ${formatNumber(data.emptyRemovedPaths.length)} 个空目录` : "";
      renderMessage(`本地文件已删除${removedEmpty}。`, "quiet", false);
      renderWorkDetail(original.id);
    } catch (error) {
      if (!ownsView()) return;
      button.disabled = false;
      button.textContent = "删除失败";
      renderMessage(detailErrorMessage(error, "删除本地文件失败，请稍后重试"), "error", false);
      window.setTimeout(() => { if (ownsView()) syncDeleteButton(button, work); }, 1400);
    }
  }

  async function toggleFavorite(work, button) {
    const activeBaseUrl = currentBaseUrl();
    const accountScope = captureAccountOwner(activeBaseUrl);
    const cacheWork = structuredClone(work);
    const wasFavorite = Boolean(work.favorite);
    button.disabled = true;
    button.classList.add("pending");
    button.textContent = wasFavorite ? "取消中" : "收藏中";
    try {
      const data = favoriteFolders
        ? await favoriteFolders.toggleFavorite(work, () => syncFavoriteButton(button, work))
        : await postJson(activeBaseUrl, `/api/favorites/${encodeURIComponent(work.id)}`);
      if (!isAccountOwnerCurrent(accountScope)) throw accountChangedError();
      if (!favoriteFolders) {
        work.favorite = Boolean(data.favorite);
        work.favoriteFolderId = String(data.favoriteFolder?.folderId || "");
        work.favoriteFolderName = String(data.favoriteFolder?.folderName || "");
      }
      syncFavoriteButton(button, work);
      if (!favoriteFolders && data.user) onUserStateChange?.(data.user);
      Object.assign(cacheWork, { favorite: Boolean(data.favorite), favoriteFolderId: String(data.favoriteFolder?.folderId || ""),
        favoriteFolderName: String(data.favoriteFolder?.folderName || "") });
      if (activeBaseUrl) updateCachedWorkDetail(cacheWork, activeBaseUrl, accountScope).catch(() => {});
    } catch (error) {
      syncFavoriteButton(button, work);
      renderMessage(detailErrorMessage(error, "收藏状态更新失败，请稍后重试"), "error", false);
    } finally {
      button.disabled = false;
      button.classList.remove("pending");
      syncFavoriteButton(button, work);
    }
  }

  return { createActionRow };
}
