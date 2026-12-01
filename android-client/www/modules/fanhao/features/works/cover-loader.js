import { createViewportImageLoader } from "../shared/viewport-image-loader.js?v=assets-7b1ec4efd8a5";

const WORK_COVER_ROOT_MARGIN = "720px 0px";

export function createWorkCoverLoader(options) {
  return createViewportImageLoader({
    ...options,
    rootMargin: WORK_COVER_ROOT_MARGIN
  });
}
