import { fetchJson } from "../../../../js/api.js?v=assets-c4f42b9a8348";
import { captureAccountOwner, isAccountOwnerCurrent } from "../../../../js/account-owner.js";
import { createDetailSectionTitle } from "../../../../js/detail-ui.js";
import { formatNumber } from "../../../../js/format.js";
import { absoluteUrl } from "../../../../js/image.js";
import { updateCachedWorkDetail } from "./detail-cache.js";

const COVER_FIELDS = ["coverId", "manualCoverId", "autoCoverId", "cachedCover", "remoteCoverUrl", "canGenerateCover"];

export function createWorkPreviewMedia(deps) {
  const { detailErrorMessage, getActiveUrl, mediaViewer, renderMessage, refreshDetail } = deps;
  const currentBaseUrl = () => String(getActiveUrl() || "").replace(/\/+$/u, "");
  const coverOwners = new WeakMap();

  function coverOwner(isActive, workId, baseUrl) {
    const previous = coverOwners.get(isActive);
    if (previous?.workId === workId && previous.baseUrl === baseUrl && isAccountOwnerCurrent(previous.accountScope)) return previous;
    const owner = { isActive, workId, baseUrl, accountScope: captureAccountOwner(baseUrl), mount: null, pending: null };
    coverOwners.set(isActive, owner);
    return owner;
  }

  function ownsCurrentPreview(owner) {
    return owner.mount?.section.isConnected && coverOwners.get(owner.isActive) === owner && owner.isActive()
      && currentBaseUrl() === owner.baseUrl && isAccountOwnerCurrent(owner.accountScope);
  }

  function render(work, { isActive = () => true } = {}) {
    const info = work.infoMetadata || work.infoSummary || {};
    const activeUrl = currentBaseUrl();
    const owner = coverOwner(isActive, String(work.id || ""), activeUrl);
    const images = uniqueItems([
      ...localItems(work).map((item) => ({ ...item, url: absoluteUrl(activeUrl, item.url) })),
      ...remoteItems(info.previewImages || [])
    ]).slice(0, 12);
    const videoUrl = cleanRemoteUrl(info.previewVideoUrl);
    if (!images.length && !videoUrl) {
      owner.mount = null;
      return null;
    }

    const section = document.createElement("div");
    section.className = "detail-block work-preview-media-block";
    const mount = { section, work, controls: [] };
    owner.mount = mount;
    const titleRow = document.createElement("div");
    titleRow.className = "work-preview-title-row";
    titleRow.append(createDetailSectionTitle("预览媒体", images.length ? `${formatNumber(images.length)} 张` : ""));
    if (work.manualCoverId) {
      const reset = document.createElement("button");
      reset.type = "button";
      reset.className = "work-preview-cover-reset";
      reset.textContent = "恢复默认封面";
      bindCoverControl(owner, mount, reset, "");
      titleRow.append(reset);
    }
    section.append(titleRow);

    if (images.length) {
      const strip = document.createElement("div");
      strip.className = "work-preview-strip";
      for (const item of images) strip.append(createImageFrame(work, item, owner, mount));
      section.append(strip);
    }
    if (videoUrl) {
      const actions = document.createElement("div");
      actions.className = "work-preview-actions";
      const button = document.createElement("button");
      button.type = "button";
      button.className = "work-preview-video";
      button.textContent = "打开预览视频";
      button.addEventListener("click", () => window.open(videoUrl, "_blank", "noreferrer"));
      actions.append(button);
      section.append(actions);
    }
    syncCoverControls(owner);
    return section;
  }

  function createImageFrame(work, item, owner, mount) {
    const frame = document.createElement("div");
    frame.className = `work-preview-item${item.imageId && item.imageId === work.manualCoverId ? " selected" : ""}`;
    const button = document.createElement("button");
    button.type = "button";
    button.className = "work-preview-thumb";
    button.setAttribute("aria-label", "打开预览图");
    const img = document.createElement("img");
    img.loading = "lazy";
    img.decoding = "async";
    img.alt = "";
    img.src = item.url;
    button.append(img);
    button.addEventListener("click", () => mediaViewer?.openImage?.(item.url, work.title || work.directoryName || "预览图"));
    frame.append(button);
    if (item.imageId) {
      const coverButton = document.createElement("button");
      coverButton.type = "button";
      coverButton.className = "work-preview-cover-action";
      if (item.imageId === work.manualCoverId) {
        coverButton.textContent = "当前封面";
        coverButton.disabled = true;
      } else if (!work.manualCoverId && item.imageId === work.coverId) {
        coverButton.textContent = "默认封面";
        coverButton.disabled = true;
      } else {
        coverButton.textContent = "设为封面";
        bindCoverControl(owner, mount, coverButton, item.imageId);
      }
      frame.append(coverButton);
    }
    return frame;
  }

  function bindCoverControl(owner, mount, button, imageId) {
    mount.controls.push({ button, imageId, label: button.textContent });
    button.addEventListener("click", () => setCover(owner, mount, imageId));
  }

  function syncCoverControls(owner) {
    for (const { button, imageId, label } of owner.mount.controls) {
      button.disabled = owner.pending !== null;
      button.textContent = owner.pending === imageId ? (imageId ? "设置中" : "恢复中") : label;
    }
  }

  async function setCover(owner, mount, imageId) {
    const { baseUrl, accountScope, workId } = owner;
    if (!workId || owner.pending !== null || owner.mount !== mount || !ownsCurrentPreview(owner)) return;
    owner.pending = imageId;
    syncCoverControls(owner);
    try {
      const data = await fetchJson(baseUrl, `/api/works/${encodeURIComponent(workId)}/cover`, {
        method: "PUT", body: { imageId }, timeoutMs: 0, accountScope
      });
      if (!ownsCurrentPreview(owner)) return;
      const patch = {};
      for (const field of COVER_FIELDS) {
        if (Object.hasOwn(data.work || {}, field)) patch[field] = data.work[field];
      }
      const currentMount = owner.mount;
      await updateCachedWorkDetail({ ...currentMount.work, ...patch }, baseUrl, accountScope, {
        isCurrent: () => owner.mount === currentMount && ownsCurrentPreview(owner), signal: owner.isActive.signal
      }).catch(() => null);
      if (!ownsCurrentPreview(owner)) return;
      Object.assign(owner.mount.work, patch);
      renderMessage(imageId ? "封面已更新。" : "已恢复默认封面。", "quiet", false);
      refreshDetail();
    } catch (error) {
      if (ownsCurrentPreview(owner)) renderMessage(detailErrorMessage(error, "封面设置失败，请稍后重试"), "error", false);
    } finally {
      owner.pending = null;
      if (ownsCurrentPreview(owner)) syncCoverControls(owner);
    }
  }

  return { render };
}

function localItems(work) {
  return [...(work.images || [])]
    .filter((image) => image?.id)
    .sort((a, b) => rank(a) - rank(b) || String(a.relativePath || a.name || "").localeCompare(String(b.relativePath || b.name || "")))
    .map((image) => ({ imageId: image.id, url: `/media/image/${encodeURIComponent(image.id)}` }));
}

function rank(image) {
  const text = `${image?.relativePath || ""} ${image?.name || ""}`.toLowerCase();
  if (/(?:extra[-_ ]?fanart|sample|screenshot|preview|fanart)/.test(text)) return 0;
  if (/(?:poster|cover|folder|front|thumb|thumbnail)/.test(text)) return 2;
  return 1;
}

function cleanRemoteUrl(value) {
  const text = String(value || "").trim();
  return /^https?:\/\//i.test(text) ? text : "";
}

function remoteItems(values) {
  const seen = new Set();
  return (Array.isArray(values) ? values : []).flatMap((value) => {
    const url = cleanRemoteUrl(value);
    const key = url.toLowerCase();
    if (!url || seen.has(key)) return [];
    seen.add(key);
    return [{ imageId: "", url }];
  });
}

function uniqueItems(items) {
  const seen = new Set();
  return (Array.isArray(items) ? items : []).flatMap((item) => {
    const imageId = String(item?.imageId || "");
    const url = cleanRemoteUrl(item?.url);
    const key = imageId ? `image:${imageId}` : `url:${url.toLowerCase()}`;
    if (!url || seen.has(key)) return [];
    seen.add(key);
    return [{ imageId, url }];
  });
}
