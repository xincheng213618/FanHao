import { extractWorkCodes, workCodeKey } from "../../../../../lib/code-parser.js";
import { convertSubtitle, isSubtitleFile } from "../../../../../lib/subtitles.js";
import { intakeError } from "./intake-files.js";

export const MAX_INTAKE_SUBTITLE_BYTES = 2 * 1024 * 1024;
const subtitleCodes = (name) => new Set(extractWorkCodes(name.replace(/(\d)(?=(?:restored|ltxc?|uc)\b)/ig, "$1 ")).map(workCodeKey));
const preferredLanguages = new Map([["zh-CN", 0], ["zh-TW", 1]]);

function subtitleChoiceRank(file) {
  const format = /\.ass$/i.test(file.name) ? 0 : 3;
  return format + (preferredLanguages.get(file.languageCode || file.language) ?? 2);
}

export function intakeSubtitleChoices(files) {
  return files.filter((file) => isSubtitleFile(file.name)).sort((a, b) => subtitleChoiceRank(a) - subtitleChoiceRank(b));
}

export function intakeSubtitleLanguage(name) {
  const tag = /[._ -](en|eng|ja|jpn|jp|ko|kor|es|fr|de|pt|ru|und)\.[^.]+$/i.exec(name)?.[1].toLowerCase();
  if (tag) return ({ eng: "en", jpn: "ja", jp: "ja", kor: "ko" })[tag] || tag;
  return /(?:^|[-_. ])(?:zh[-_. ]?(?:tw|hant)|cht|繁[體体中])(?=[-_. ()]|$)/i.test(name) ? "zh-TW" : "zh-CN";
}

export function importedIntakeSubtitle({ name, contentBase64 }) {
  if (!isSubtitleFile(name) || name.length > 260 || /[\\/\x00-\x1f]/.test(name)) {
    throw intakeError("请选择 SRT、ASS、SSA 或 VTT 字幕", 400);
  }
  if (typeof contentBase64 !== "string" || contentBase64.length > Math.ceil(MAX_INTAKE_SUBTITLE_BYTES / 3) * 4
    || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(contentBase64)) {
    throw intakeError("字幕文件编码无效或超过 2 MiB", 400);
  }
  return { name, language: intakeSubtitleLanguage(name), bytes: Buffer.from(contentBase64, "base64") };
}

export function validateIntakeSubtitle({ name, bytes }, code) {
  if (!isSubtitleFile(name) || !(bytes instanceof Uint8Array) || !bytes.length || bytes.length > MAX_INTAKE_SUBTITLE_BYTES) {
    throw intakeError("请选择可读取且不超过 2 MiB 的字幕文件", 400);
  }
  const codes = subtitleCodes(name);
  if (codes.size && !(codes.size === 1 && codes.has(workCodeKey(code)))) {
    throw intakeError("字幕文件名中的番号与所选视频不一致", 422);
  }
  convertSubtitle(bytes, { name });
}
