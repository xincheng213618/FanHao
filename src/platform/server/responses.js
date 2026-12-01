import { constants as zlibConstants, brotliCompress, createBrotliCompress, createGzip, gzip } from "node:zlib";

const JSON_COMPRESSION_MIN_BYTES = 4 * 1024;
const MAX_CACHED_JSON_BYTES = 16 * 1024 * 1024;

export function sendJson(res, status, payload) {
  sendJsonParts(res, status, [Buffer.from(JSON.stringify(payload))]);
}

export function sendJsonParts(res, status, parts) {
  writeJsonParts(res, status, parts);
}

// Use only for payloads that are replaced rather than mutated. Encodings are
// released with their payload, and clients still receive Cache-Control: no-store.
export function createCachedJsonSender() {
  const cache = new WeakMap();
  return (res, status, payload) => {
    if (res.destroyed || res.writableEnded) return;
    let prepared = cache.get(payload);
    if (!prepared) {
      const body = Buffer.from(JSON.stringify(payload));
      if (body.length > MAX_CACHED_JSON_BYTES) {
        sendJsonParts(res, status, [body]);
        return;
      }
      prepared = { parts: [body], variants: new Map() };
      cache.set(payload, prepared);
    }
    writeJsonParts(res, status, prepared.parts, prepared.variants);
  };
}

function writeJsonParts(res, status, parts, variants) {
  if (res.destroyed || res.writableEnded) return;
  const size = parts.reduce((bytes, part) => bytes + part.length, 0);
  const { encoding, identityAllowed } = acceptedJsonEncoding(res, size);
  if (encoding === null) {
    writeJson(res, 406, [], 0);
    return;
  }
  if (!encoding) {
    writeJson(res, status, parts, size);
    return;
  }

  const finish = (error, compressed) => {
    if (res.destroyed || res.writableEnded) return;
    if (error) {
      // A compressor failure may only fall back to a representation the
      // client accepts. Negotiation succeeded, so this is not a 406.
      writeJson(res, identityAllowed ? status : 500, identityAllowed ? parts : [], identityAllowed ? size : 0);
      return;
    }
    writeJson(res, status, [compressed], compressed.length, encoding);
  };
  if (!variants) {
    compressJson(parts, encoding, finish);
    return;
  }
  const variant = variants.get(encoding);
  if (variant?.body) {
    finish(null, variant.body);
  } else if (variant) {
    variant.waiters.push(finish);
  } else {
    const waiters = [finish];
    variants.set(encoding, { waiters });
    compressJson(parts, encoding, (error, compressed) => {
      if (error) variants.delete(encoding);
      else variants.set(encoding, { body: compressed });
      for (const waiter of waiters) waiter(error, compressed);
    });
  }
}

function compressJson(parts, encoding, finish) {
  const brotli = encoding === "br";
  const options = brotli ? { params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 4 } } : { level: 5 };
  if (parts.length === 1) {
    const compress = brotli ? brotliCompress : gzip;
    compress(parts[0], options, finish);
    return;
  }

  // Reuse the pre-encoded input parts and collect only compressed output.
  const compressor = brotli ? createBrotliCompress(options) : createGzip(options);
  const chunks = [];
  let size = 0;
  compressor.on("data", (chunk) => {
    chunks.push(chunk);
    size += chunk.length;
  });
  compressor.once("error", finish);
  compressor.once("end", () => finish(null, chunks.length === 1 ? chunks[0] : Buffer.concat(chunks, size)));
  for (let index = 0; index < parts.length - 1; index++) compressor.write(parts[index]);
  compressor.end(parts.at(-1));
}

function acceptedJsonEncoding(res, size) {
  const accepted = String(res.req?.headers?.["accept-encoding"] || "").trim().toLowerCase();
  const qualities = new Map();
  for (const entry of accepted.split(",")) {
    const [name, ...parameters] = entry.split(";");
    const coding = name.trim();
    if (!["br", "gzip", "identity", "*"].includes(coding)) continue;
    const weight = /^q=(0(?:\.\d{0,3})?|1(?:\.0{0,3})?)$/.exec(parameters.join(";").trim());
    const quality = parameters.length ? (weight ? Number(weight[1]) : 0) : 1;
    // Match static responses: malformed or duplicate preferences cannot undo q=0.
    qualities.set(coding, Math.min(qualities.get(coding) ?? 1, quality));
  }
  let encoding = "", quality = 0;
  if (size >= JSON_COMPRESSION_MIN_BYTES) {
    for (const coding of ["br", "gzip"]) {
      const candidate = qualities.get(coding) ?? qualities.get("*") ?? 0;
      if (candidate > quality) { encoding = coding; quality = candidate; }
    }
  }
  // Implicit identity is a fallback. An explicit preference competes by
  // weight, while *;q=0 also excludes identity unless explicitly allowed.
  const identity = qualities.get("identity") ?? (qualities.get("*") === 0 ? 0 : 1);
  const identityAllowed = identity > 0;
  if (quality > 0 && (!qualities.has("identity") || quality >= identity)) return { encoding, identityAllowed };
  return { encoding: identityAllowed ? "" : null, identityAllowed };
}

function writeJson(res, status, parts, size, encoding = "") {
  const vary = String(res.getHeader?.("Vary") || "").split(",").map(value => value.trim()).filter(Boolean);
  if (!vary.some(value => value === "*" || value.toLowerCase() === "accept-encoding")) vary.push("Accept-Encoding");
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "Content-Length": size,
    Vary: vary.join(", "),
    ...(encoding ? { "Content-Encoding": encoding } : {})
  });
  for (let index = 0; index < parts.length - 1; index += 1) res.write(parts[index]);
  res.end(parts.at(-1));
}

export function sendText(res, status, text) {
  res.writeHead(status, { "Content-Type": "text/plain; charset=utf-8" });
  res.end(text);
}

export function sendHtml(res, status, html, headers = {}) {
  res.writeHead(status, {
    "Content-Type": "text/html; charset=utf-8",
    "Cache-Control": "no-store",
    "Content-Length": Buffer.byteLength(html),
    ...headers
  });
  res.end(html);
}

export function redirect(res, location, status = 303, headers = {}) {
  res.writeHead(status, {
    Location: location,
    "Cache-Control": "no-store",
    ...headers
  });
  res.end();
}

export function notFound(res) {
  sendJson(res, 404, { error: "Not found" });
}
