export const LOCAL_LTX_MARKER = /\s*\[LTX 本地\]$/i;
export const LOCAL_LTX_OUTPUT_SUFFIX = "-LTX [LTX 本地].mp4";
export const LOCAL_LTX_LEGACY_SUFFIX = "-LTX.mp4";
const OUTPUT_NAME = /^(.*?)-LTX(?: \[LTX 本地\])?\.mp4$/i;

export function localLtxSourceStem(name) {
  return typeof name === "string" ? OUTPUT_NAME.exec(name)?.[1] || "" : "";
}
