import { postJson } from "../../../../js/api.js?v=assets-c54e60da5230";
import { updateCachedWorkDetail } from "./detail-cache.js";
import { accountChangedError, captureAccountOwner, isAccountOwnerCurrent } from "../../../../js/account-owner.js";
import { openFanhaoSheet } from "../../sheet.js?v=assets-c54e60da5230";
import { favoriteToggleBody, syncFavoriteButton } from "./favorite-folders.js?v=assets-c54e60da5230";
export function createWorkActions(deps) {
  const {
    detailErrorMessage,
    extractWorkCode,
    favoriteFolders,
    formatNumber,
    getActiveUrl,
    invalidateWorkDetail,
    onUserStateChange,
    renderMessage, renderWorkDetail, workMove
  } = deps;
  const currentBaseUrl = () => String(getActiveUrl() || "").replace(/\/+$/u, "");
  const pendingFavorites = new Map();
  const pendingMarkers = new Map();

  function createActionRow(work) {
    const actions = document.createElement("div");
    actions.className = "detail-action-row";
    const owner = captureLocalAction(actions);
    const workKey = JSON.stringify([owner.baseUrl, owner.accountScope.owner, owner.accountScope.revision, String(work.id)]);
    const markerButton = actionButton("local-marker-action", "", () => toggleLocalMarker(markerTarget));
    const markerTarget = { work, button: markerButton, owner, key: workKey };
    syncMarkerButton(markerButton, work, "A");
    const pendingMarker = pendingMarkers.get(workKey);
    if (pendingMarker) {
      pendingMarker.target = markerTarget;
      markMarkerPending(markerButton, pendingMarker.enabled);
    }
    const favoriteButton = actionButton("favorite-action", "", () => toggleFavorite(favoriteTarget));
    const favoriteTarget = { work, button: favoriteButton, owner, key: workKey };
    syncFavoriteButton(favoriteButton, work);
    const pending = pendingFavorites.get(workKey);
    if (pending) {
      pending.target = favoriteTarget;
      markFavoritePending(favoriteButton, pending.text);
    }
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

  function markMarkerPending(button, enabled) {
    button.disabled = true;
    button.textContent = enabled ? "标记中" : "移除中";
  }

  async function toggleLocalMarker(target) {
    const { work, button, key, owner: { baseUrl, accountScope, ownsView } } = target;
    if (!ownsView() || button.disabled || pendingMarkers.has(key)) return;
    const original = structuredClone(work);
    const marked = new Set(work.localMarkers || []);
    const enabled = !marked.has("A");
    const pending = { target, enabled };
    pendingMarkers.set(key, pending);
    markMarkerPending(button, enabled);
    try {
      const data = await postJson(baseUrl, `/api/works/${encodeURIComponent(original.id)}/local-marker`, { marker: "A", enabled });
      if (!isAccountOwnerCurrent(accountScope)) return;
      if (enabled) marked.add("A");
      else marked.delete("A");
      const receipt = data.work || { localMarkers: [...marked] };
      const active = pending.target;
      const visible = active.owner.ownsView();
      invalidateWorkDetail?.(baseUrl, original.id);
      if (visible) applyMarkerReceipt(active.work, receipt);
      const cached = visible ? structuredClone(active.work) : { ...original, ...receipt };
      void updateCachedWorkDetail(cached, baseUrl, accountScope).catch(() => {});
      if (visible) renderMessage(enabled ? "A 标记已添加。" : "A 标记已移除。", "quiet", false);
    } catch (error) {
      if (pending.target.owner.ownsView()) renderMessage(detailErrorMessage(error, "更新作品标记失败，请稍后重试"), "error", false);
    } finally {
      pendingMarkers.delete(key);
      for (const active of new Set([target, pending.target])) {
        active.button.disabled = false;
        if (active.owner.ownsView()) syncMarkerButton(active.button, active.work);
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

  function markFavoritePending(button, text) {
    button.disabled = true;
    button.classList.add("pending");
    button.textContent = text;
  }

  async function toggleFavorite(target) {
    const { work, button, key, owner: { baseUrl, accountScope, ownsView } } = target;
    if (!ownsView() || button.disabled || pendingFavorites.has(key)) return;
    const cacheWork = structuredClone(work);
    const pending = { target, text: work.favorite ? "取消中" : "收藏中" };
    pendingFavorites.set(key, pending);
    markFavoritePending(button, pending.text);
    try {
      const data = favoriteFolders
        ? await favoriteFolders.toggleFavorite(work, () => {
          if (!ownsView()) return;
          syncFavoriteButton(button, work);
          markFavoritePending(button, pending.text);
        })
        : await postJson(baseUrl, `/api/favorites/${encodeURIComponent(work.id)}`, favoriteToggleBody());
      if (!isAccountOwnerCurrent(accountScope)) throw accountChangedError();
      const patch = { favorite: Boolean(data.favorite), favoriteFolderId: String(data.favoriteFolder?.folderId || ""),
        favoriteFolderName: String(data.favoriteFolder?.folderName || "") };
      if (!favoriteFolders) Object.assign(work, patch);
      if (!favoriteFolders && data.user && currentBaseUrl() === baseUrl) onUserStateChange?.(data.user);
      const latest = pending.target;
      const replacement = latest !== target && latest.owner.ownsView() ? latest.work : null;
      if (replacement) Object.assign(replacement, patch);
      if (baseUrl) {
        const cached = replacement ? structuredClone(replacement) : Object.assign(cacheWork, patch);
        updateCachedWorkDetail(cached, baseUrl, accountScope).catch(() => {});
      }
    } catch (error) {
      if (pending.target.owner.ownsView()) renderMessage(detailErrorMessage(error, "收藏状态更新失败，请稍后重试"), "error", false);
    } finally {
      pendingFavorites.delete(key);
      for (const active of new Set([target, pending.target])) {
        active.button.disabled = false;
        active.button.classList.remove("pending");
        if (active.owner.ownsView()) syncFavoriteButton(active.button, active.work);
      }
    }
  }

  return { createActionRow };
}

function applyMarkerReceipt(work, receipt) {
  if (Array.isArray(receipt.localMarkers)) work.localMarkers = [...receipt.localMarkers];
  for (const field of ["directoryName", "relativePath"]) {
    if (Object.hasOwn(receipt, field)) work[field] = receipt[field];
  }
  for (const field of ["videos", "images", "infos"]) {
    if (!Array.isArray(work[field]) || !Array.isArray(receipt[field])) continue;
    const files = new Map(receipt[field].filter(file => file?.id != null).map(file => [String(file.id), file]));
    for (const file of work[field]) {
      const confirmed = file?.id == null ? null : files.get(String(file.id));
      if (!confirmed) continue;
      for (const name of ["sourcePath", "relativePath"]) {
        if (Object.hasOwn(confirmed, name)) file[name] = confirmed[name];
      }
    }
  }
}
