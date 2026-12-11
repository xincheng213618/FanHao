export function parseVideoMarkerStem(name) {
  const [, markedName, localLtx = ""] = /^([\s\S]*?)(\s*\[LTX 本地\])?$/i.exec(name);
  const [, base, edition = "", quality = ""] = /^([\s\S]*?)((?:[-_. ](?:LTXC?(?:[-_. ]?restored)?|UC|U|C)|\s*\[(?:LTXC?|UC|U|C)\])*)([-_. ](?:4K|2160P|1080P|720P))?$/i.exec(markedName);
  const glued = /^((?:\[[^\]]+\][.\s_-]*)*(?:[A-Z]{2,12}[-_. ]?\d{2,8}|FC2[-_. ]*(?:PPV[-_. ]*)?\d{4,9}|\d{6}[-_]\d{2,4}|N\d{4}))(UC|U|C)$/i.exec(base);
  const stem = glued?.[1] || base;
  const tokens = [...edition.toUpperCase().matchAll(/LTXC?|UC|U|C/g)].map(([token]) => token);
  if (glued) tokens.push(glued[2].toUpperCase() === "UC" ? "U" : glued[2].toUpperCase());
  const hasLtxSuffix = tokens.some((token) => token.startsWith("LTX"));
  const tags = {
    ltx: Boolean(localLtx) || hasLtxSuffix,
    c: tokens.some((token) => token.endsWith("C")),
    u: tokens.some((token) => token.startsWith("U"))
  };
  return { stem, quality, localLtx, hasLtxSuffix, tags };
}
