import {
  DEFAULT_SHORT_VIDEO_SORT,
  DEFAULT_SHORT_VIDEO_SOURCE,
  canonicalShortVideoViewParams,
  normalizeAuthorAccountStatus,
  normalizeFollowingAuthorFilter,
  normalizeFollowingAuthorSort,
  normalizeShortVideoSearchTab,
  normalizeShortVideoSort,
  normalizeShortVideoSortForSource,
  normalizeShortVideoSource
} from "../../js/short-video-route-contract.js?v=assets-c54e60da5230";

export const DEFAULT_LIMIT = 12;
export const AUTHOR_INITIAL_COUNT = 24;
export const AUTHOR_APPEND_COUNT = 18;
export const DEFAULT_SORT = DEFAULT_SHORT_VIDEO_SORT;
export const DEFAULT_SOURCE = DEFAULT_SHORT_VIDEO_SOURCE;
export const SHORT_VIDEO_SORT_OPTIONS = [
  ["recommended", "推荐排序"],
  ["watched", "最近观看"],
  ["published", "时间倒序"],
  ["publishedAsc", "时间正序"],
  ["liked", "最近点赞"],
  ["likes", "点赞最多"],
  ["likesAsc", "点赞最少"],
  ["comments", "评论最多"],
  ["duration", "时长最长"],
  ["size", "文件大小"]
];
export const FOLLOWING_AUTHOR_SORT_OPTIONS = [
  ["followed", "最近关注"],
  ["count", "视频数量"],
  ["liked", "喜欢视频数"]
];

export function normalizeSort(value) {
  return normalizeShortVideoSort(value);
}

export function normalizeSource(value) {
  return normalizeShortVideoSource(value);
}

export function normalizeSortForSource(sourceValue, sortValue) {
  return normalizeShortVideoSortForSource(sourceValue, sortValue);
}

export function normalizeSearchTab(value) {
  return normalizeShortVideoSearchTab(value);
}

export {
  canonicalShortVideoViewParams,
  normalizeAuthorAccountStatus,
  normalizeFollowingAuthorFilter,
  normalizeFollowingAuthorSort
};

export function formatDate(value) {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

export function initials(value) {
  return String(value || "?").trim().slice(0, 2).toUpperCase();
}
