const fields = new Map([
  ["version", "Jasna"], ["model", "模型"], ["steps", "步数"], ["precision", "精度"],
  ["release", "权重版本"], ["detector", "检测模型"], ["threshold", "阈值"],
  ["windowHop", "窗口步长"], ["largeCanvas", "大画布"], ["superRes", "超分"],
  ["basicVsr", "BasicVSR++"], ["frameGeneration", "补帧"], ["encoder", "编码器"],
  ["cq", "CQ"], ["crf", "CRF"]
]);
const detailFields = new Map([...fields, ["weights", "权重文件"], ["maxGap", "最大间隔"],
  ["minDuration", "最短持续时间"], ["sceneCuts", "场景切分"], ["vaeEncoder", "VAE 编码"],
  ["vaeDecoder", "VAE 解码"], ["seed", "种子"], ["denoise", "降噪"], ["deblur", "去模糊"],
  ["basicVsrModel", "BasicVSR++ 模型"], ["basicVsrDenoise", "BasicVSR++ 降噪"],
  ["retargetFps", "高帧率重定向"], ["upscale", "放大"], ["sharpen", "锐化"], ["deinterlace", "去隔行"],
  ["lut", "LUT"], ["codec", "编码"], ["preset", "预设"], ["profile", "Profile"], ["tune", "调优"],
  ["rc", "码率控制"], ["maxRate", "最高码率 (bps)"]]);

function label(key, value) {
  if (key === "steps") return value + " 步";
  if (key === "basicVsr") return "BasicVSR++ < " + value + "%";
  if (key === "model") return String(value).replace(/^alpha/i, "Alpha ");
  const text = ["false", "none", "off"].includes(String(value)) ? "关" : String(value) === "true" ? "开" : value;
  return detailFields.get(key) + " " + text;
}

export function jasnaSummary(info) {
  if (!info) return "";
  return ["version", "model", "steps", "cq", "crf", "superRes"].filter(key => info[key] != null)
    .map(key => label(key, info[key])).join(" · ");
}

export function jasnaDetails(info) {
  const details = document.createElement("details");
  details.className = "jasna-details";
  const summary = document.createElement("summary");
  summary.textContent = jasnaSummary(info);
  details.append(summary);
  for (const key of detailFields.keys()) {
    if (info[key] == null) continue;
    const row = document.createElement("div");
    row.textContent = label(key, info[key]);
    details.append(row);
  }
  return details;
}

// Keep file-level details out of paginated cards. One profile per copy is
// necessary to match combinations (e.g. step count and CQ) on the same file.
export function jasnaProfile(info) {
  const profile = {};
  for (const key of fields.keys()) if (info[key] != null) profile[key] = info[key];
  return profile;
}

export function jasnaFilterLabel(filter) {
  if (filter === "jasna") return "有 LTX 参数";
  if (typeof filter !== "string" || !filter.startsWith("jasna:")) return "";
  const match = /^jasna:(\w+):([\w.+-]{1,96})$/.exec(filter);
  return match && fields.has(match[1]) ? label(match[1], match[2]) : "";
}

export function matchesJasna(profiles, filter) {
  if (filter === "jasna") return Boolean(profiles?.length);
  const [, key, value] = filter.split(":");
  return Boolean(profiles?.some(profile => profile[key] != null && String(profile[key]) === value));
}

export function prepareJasnaFilters(filters) {
  const selected = filters.filter(jasnaFilterLabel);
  if (selected.length < 2) return matchesJasna;
  const pairs = selected.filter(value => value !== "jasna").map(value => value.split(":"));
  return (profiles, filter) => {
    if (!selected.includes(filter)) return matchesJasna(profiles, filter);
    return Boolean(profiles?.some(profile => pairs.every(([, key, value]) =>
      profile[key] != null && String(profile[key]) === value)));
  };
}

export function createJasnaCounter() {
  const counts = new Map();
  function add(profiles) {
    if (!profiles?.length) return;
    const keys = new Set(["jasna"]);
    for (const profile of profiles) {
      for (const key of fields.keys()) {
        if (profile[key] != null) keys.add("jasna:" + key + ":" + profile[key]);
      }
    }
    for (const key of keys) counts.set(key, (counts.get(key) || 0) + 1);
  }
  function result() {
    if (!counts.size) return {};
    const order = ["", ...fields.keys()];
    const index = key => order.indexOf(key.split(":")[1] || "");
    const jasna = [...counts].map(([key, count]) => ({ key, count, name: jasnaFilterLabel(key) }))
      .filter(item => item.name)
      .sort((a, b) => index(a.key) - index(b.key) || b.count - a.count || a.name.localeCompare(b.name, "zh-CN", { numeric: true }));
    return { jasna };
  }
  return { add, result };
}
