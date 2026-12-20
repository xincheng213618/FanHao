// Jasna stores its render settings in a JSON container comment. Only expose
// known scalar settings, never the original comment or a model's directory.
function token(value) {
  return typeof value === "string" && /^[\w.+-]{1,96}$/.test(value) ? value : undefined;
}

function filename(value) {
  return typeof value === "string" ? token(value.split(/[\\/]/).at(-1)) : undefined;
}

function number(value, max = Number.MAX_SAFE_INTEGER) {
  if (typeof value === "string" && /^\d{1,16}(?:\.\d+)?$/.test(value)) value = Number(value);
  return Number.isFinite(value) && value >= 0 && value <= max ? value : undefined;
}

function flag(value) {
  return typeof value === "boolean" ? value : undefined;
}

export function parseJasnaComment(comment) {
  if (typeof comment !== "string" || comment.length > 32768) return null;
  let data;
  try { data = JSON.parse(comment); } catch { return null; }
  const version = token(data?.jasna);
  const ltx = data?.ltx;
  const weights = filename(ltx?.weights);
  if (!version || !weights) return null;
  const detection = data.detection;
  const output = data.output;
  const options = output?.encoder_options;
  const threshold = number(detection?.threshold, 1);
  const model = /^ltx-restore-([a-z]+\d+)-(?:distill(\d+)-)?([\w-]+)(?:\.safetensors)?$/i.exec(weights);
  const settings = {
    version, weights, release: token(ltx.weights_release),
    model: model?.[1].toLowerCase(), steps: number(model?.[2], 1000), precision: token(model?.[3]),
    detector: filename(detection?.model), threshold: threshold == null ? undefined : Number(threshold.toFixed(6)),
    maxGap: number(detection?.max_gap), minDuration: number(detection?.min_duration), sceneCuts: flag(detection?.scene_cuts),
    vaeEncoder: token(ltx.vae_encoder), vaeDecoder: token(ltx.vae_decoder),
    windowHop: number(ltx.window_hop), largeCanvas: flag(ltx.large_canvas), seed: number(ltx.seed),
    superRes: token(ltx.super_res?.quality), denoise: token(ltx.super_res?.denoise), deblur: token(ltx.super_res?.deblur),
    basicVsr: number(ltx.basicvsrpp_below?.percent, 100), basicVsrModel: filename(ltx.basicvsrpp_below?.model),
    basicVsrDenoise: token(ltx.basicvsrpp_below?.denoise),
    frameGeneration: token(output?.frame_generation), retargetFps: flag(output?.retarget_high_fps),
    upscale: token(output?.upscale) ?? token(output?.upscale?.model), sharpen: number(output?.sharpen),
    deinterlace: token(output?.deinterlace), lut: filename(output?.lut),
    codec: token(output?.codec), encoder: token(output?.encoder), preset: token(options?.preset),
    profile: token(options?.profile), tune: token(options?.tune), rc: token(options?.rc),
    cq: number(options?.cq, 255), crf: number(options?.crf, 255), maxRate: number(options?.maxrate)
  };
  return Object.fromEntries(Object.entries(settings).filter(([, value]) => value !== undefined));
}

export function isJasnaCandidate(file) {
  return /ltx|jasna|restored/i.test(file.name || file.path?.split(/[\\/]/).at(-1) || "");
}

export function jasnaProbeFields(format, file) {
  const metadata = parseJasnaComment(format?.tags?.comment ?? format?.tags?.COMMENT);
  // A checked file with no settings is distinct from an old, uninspected probe.
  return metadata || isJasnaCandidate(file) ? { jasna: metadata } : {};
}
