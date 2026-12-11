import { parseWorkCode, workCodeKey } from "../../../../../lib/code-parser.js";

const quality4k = /(?:^|[^a-z0-9])(?:4k|2160p|uhd|3840\s*[x×]\s*2160)(?:[\s._-]*(\d{2,3})\s*fps)?(?![a-z0-9])/i;
const frameRateToken = /(?:^|[^a-z0-9])(\d{2,3})\s*fps(?![a-z0-9])/i;
const releaseTagSuffix = /@\s*(?:\[\s*([a-z0-9][a-z0-9_-]{0,31})\s*\]|([a-z0-9][a-z0-9_-]{0,31}))(?=\s*(?:\.(?:mkv|mp4|avi|wmv|mov|m4v|ts|torrent))?\s*$)/i;
const qualityLabel = /^(?:(?:[248]k|\d{3,4}p)(?:\d{2,3}fps)?|\d{2,3}fps|[uf]?hd|sd)$/i;
const packQuantity = /(?<![a-z0-9])pack[\s._-]+x\s*\d+[a-z]?(?![a-z0-9])/gi;
const datedTitle = /\b(?:\d{1,2}(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)\d{2,4}|\d{1,2}[./-]\d{1,2}[./-](?:19|20)\d{2})\b/gi;

export function clmTitleMetadata(title) {
  const text = (typeof title === "string" ? title : "").normalize("NFKC").trim();
  const suffix = releaseTagSuffix.exec(text);
  const possibleTag = suffix?.[1] ?? suffix?.[2] ?? "";
  const releaseTag = /[a-z]/i.test(possibleTag) && !qualityLabel.test(possibleTag) ? possibleTag : "";
  const mediaTitle = releaseTag ? text.slice(0, suffix.index) : text;
  const quality = quality4k.exec(mediaTitle);
  const rate = quality?.[1] ?? frameRateToken.exec(mediaTitle)?.[1];
  const candidate = parseWorkCode(mediaTitle.replace(quality4k, " ").replace(frameRateToken, " ")
    .replace(packQuantity, " ").replace(datedTitle, " "));

  let code = candidate?.type === "western-date" ? "" : candidate?.code ?? "";
  const yearCode = /^([A-Z]{2,12})-((?:19|20)\d{2})$/.exec(code);
  if (yearCode) {
    const [, prefix, year] = yearCode;
    const notation = new RegExp(`(?:^|[^a-z0-9])${prefix}[-_‐‑–—]?${year}(?![a-z0-9])`, "i");
    if (!notation.test(mediaTitle)) code = "";
  }

  return { code, is4k: Boolean(quality), releaseTag, frameRate: rate ? Number(rate) : null };
}

export function clmStoredCode(seed) {
  const { code } = clmTitleMetadata(seed?.title);
  return code && workCodeKey(code) === workCodeKey(seed?.code) ? code : "";
}
