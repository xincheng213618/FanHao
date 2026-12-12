import assert from "node:assert/strict";
import { deriveWorkTraits, isWorkTraitFilter, matchesWorkTraitFilter, summarizeWorkTraits } from "../lib/work-traits.js";
import { loadedTraitFacets, tagFilterValue, workMatchesTraitFilter } from "../public/modules/fanhao/browse-traits.js";

let checks = 0;
function check(name, callback) {
  try { callback(); } catch (error) { console.error(`work-traits failed: ${name}`); throw error; }
  checks += 1;
}
function traitsForName(name, extra = {}) {
  return deriveWorkTraits({ videos: [{ name }], ...extra });
}
function activeFlags(traits) {
  return Object.keys(traits.flags).filter((key) => isWorkTraitFilter(key) && traits.flags[key] && !key.startsWith("format")).sort();
}

function versionBadges(traits) {
  return traits.editions.map(({ key }) => key).filter((key) => !key.startsWith("format"));
}

check("merge real source fields and aliases without changing inputs", () => {
  const work = { infoSummary: { tags: ["單體作品", "眼鏡", "OL"], javdbTags: ["眼镜", "含磁鏈", "可播放"] }, tags: ["美少女電影", "恋爱"], javdbTags: ["戀愛"] };
  const metadata = { tags: ["单体作品", "秘書"], javdbTags: ["絲襪"], trait_tags: ["苗條", "蕩婦"] };
  const before = JSON.stringify({ work, metadata });
  assert.deepEqual(deriveWorkTraits(work, metadata).tags, ["单体作品", "眼镜", "OL", "恋爱", "美少女电影", "秘书", "丝袜", "苗条", "荡妇"]);
  assert.equal(JSON.stringify({ work, metadata }), before);
});

check("noise availability does not become local edition evidence", () => {
  const traits = deriveWorkTraits({ hasSubtitles: true, isStreamable: true, tags: ["含磁链", "無磁鏈", "含字幕", "有字幕", "可下載", "可在線播放", "https://example.test/tag", "has_subtitles"] });
  assert.deepEqual(traits.tags, []);
  assert.deepEqual(activeFlags(traits), []);
  assert.deepEqual(traits.editions, []);
});

check("string and JSON tag collections, atomic array values and object labels", () => {
  const traits = deriveWorkTraits({ tags: "單體作品,眼鏡；戀愛|OL\n秘書", javdbTags: '["美少女電影","OL"]' }, { tags: [{ name: "制服,眼镜" }, { label: "  自定义 标签  " }, null, 4] });
  assert.deepEqual(traits.tags, ["美少女电影", "OL", "单体作品", "眼镜", "恋爱", "秘书", "制服,眼镜", "自定义 标签"]);
});

check("case folding, width folding and whitespace normalize deduplication", () => {
  const traits = deriveWorkTraits({ tags: ["ＯＬ", "ol", " OL ", "眼鏡", "眼镜", "  自定义   标签  "] });
  assert.deepEqual(traits.tags, ["OL", "眼镜", "自定义 标签"]);
  assert.deepEqual(deriveWorkTraits({ tags: ["ol", "ｏｌ", "Ol"] }).tags, ["OL"]);
});

check("tag links and counts agree across server results and loaded cards", () => {
  const cards = [
    { id: 0, traits: { tags: ["Camera Lens", "CAMERA LENS", "眼镜", "眼鏡", "OL"] } },
    { id: 1, traits: { tags: ["camera lens", "眼镜", "OL"] } },
    { id: 2, traits: { tags: ["other"] } }
  ];
  for (const name of ["ＯＬ", "ol", "眼鏡", "ＣＡＭＥＲＡ  lens"]) {
    const value = tagFilterValue(name);
    assert.deepEqual(cards.filter(work => matchesWorkTraitFilter(work.traits, value)).map(work => work.id), [0, 1]);
    assert.deepEqual(cards.filter(work => workMatchesTraitFilter(work, value)).map(work => work.id), [0, 1]);
  }
  for (const value of ["tag:%FF", "tag:%20", "tag:"]) {
    assert.equal(matchesWorkTraitFilter(cards[0].traits, value), false);
    assert.equal(workMatchesTraitFilter(cards[0], value), false);
  }
  for (const facets of [summarizeWorkTraits(cards, work => work.traits), loadedTraitFacets(cards)]) {
    assert.deepEqual(Object.fromEntries(facets.tags.map(({ name, count }) => [name, count])),
      { "Camera Lens": 2, "眼镜": 2, OL: 2, other: 1 });
  }
});

for (const name of ["MIDA-744-U.mp4", "ABF-158-UN.mkv", "MIDA-744U.mp4", "MIDA-744UC.mp4", "www.example.test@MIDA-744U.mp4", "sample_UN.mkv", "MIDA-744.uncensored.mp4"]) {
  check(`explicit uncensored name: ${name}`, () => {
    const traits = traitsForName(name);
    assert.deepEqual(activeFlags(traits), ["uncensored"]);
    assert.deepEqual(versionBadges(traits), ["uncensored"]);
    assert.match(traits.editions[0].evidence[0], /文件名/);
  });
}

for (const name of ["MIDA-744C.mp4", "MIDA-744CH.mp4", "MIDA-744-SUB.mp4", "MIDA-744.中字.mp4", "MIDA-744-中文字幕.mp4", "sample.C.mp4"]) {
  check(`explicit subtitle name: ${name}`, () => assert.deepEqual(activeFlags(traitsForName(name)), ["subtitled"]));
}

for (const name of ["MIDA-744-无码破解.mp4", "MIDA-744-AI去碼.mp4", "MIDA-744-AI-UNCENSORED.mp4", "MIDA-744-[破解].mp4"]) {
  check(`AI badge is more specific: ${name}`, () => {
    const traits = traitsForName(name);
    assert.equal(traits.flags.uncensoredAi, true);
    assert.equal(traits.flags.uncensored, true);
    assert.deepEqual(versionBadges(traits), ["uncensoredAi"]);
    assert.equal(matchesWorkTraitFilter(traits, "uncensored"), true);
  });
}

for (const name of ["MIDA-744-4K.mp4", "MIDA-744-2160p.mkv", "4K.MIDA-744.mkv", "movie.2160p.mkv"]) {
  check(`explicit resolution name: ${name}`, () => assert.equal(traitsForName(name).flags.quality4k, true));
}

for (const name of ["MIDA-744.mp4", "U-123.mp4", "C-123.mp4", "UC-123.mp4", "UN-123.mp4", "SUB-123.mp4", "UNCLE-123.mp4", "MIDA-744UNCLE.mp4", "MIDA-744CHD.mp4", "MUSIC.mp4", "DOCUMENT-U-EXPERIENCE.mp4", "u.com@MIDA-744.mp4", "ABC-2160P.mp4", "4K-123.mp4", "MIDA-744-4KIDS.mp4", "MIDA-744AI.mp4", "MIDA-744-SUBWAY.mp4", "010123-001.mp4", "20261023-001.mp4", "FC2-PPV-1234567.mp4", "FC2-1234567.mp4", "N-1234.mp4", "NAME-N123456.mp4", "myheyzo-1234.mp4", "MIDA-744-无码角色扮演.mp4"]) {
  check(`ambiguous text does not become an edition: ${name}`, () => assert.deepEqual(activeFlags(traitsForName(name)), []));
}

check("never inspect synopsis, title, ancestor path or video path for edition words", () => {
  const traits = deriveWorkTraits({
    title: "无码破解 中文字幕 4K", relativePath: "G:\\无码\\4K\\sample",
    directoryName: "G:\\无码\\4K\\MIDA-744", videos: [{ name: "MIDA-744.mp4", path: "G:\\无码破解\\MIDA-744.mp4" }],
    infoSummary: { title: "HEYZO-1234 无码 中文字幕", description: "AI去码" }
  });
  assert.deepEqual(activeFlags(traits), []);
});

check("only last directory/file component is used", () => {
  assert.deepEqual(activeFlags(deriveWorkTraits({ directoryName: "G:\\uncensored\\MIDA-744" })), []);
  assert.deepEqual(activeFlags(deriveWorkTraits({ directoryName: "G:\\plain\\MIDA-744-UC\\" })), ["subtitled", "uncensored"]);
  assert.deepEqual(activeFlags(deriveWorkTraits({ videos: [{ name: "/uncensored/4K/MIDA-744.mp4" }] })), []);
});

check("mixed copies preserve all positive evidence but only one uncensored badge", () => {
  const traits = deriveWorkTraits({ directoryName: "MIDA-744", videos: [{ name: "MIDA-744.mp4" }, { name: "MIDA-744U-C.mp4" }, { name: "MIDA-744-4K-AI去码.mp4" }] });
  assert.deepEqual(activeFlags(traits), ["quality4k", "subtitled", "uncensored", "uncensoredAi"]);
  assert.deepEqual(versionBadges(traits), ["uncensoredAi", "subtitled", "quality4k"]);
});

check("compact version suffixes are independent from measured resolution and container", () => {
  const work = { directoryName: "[A].[4K].ABC-123", videos: [
    { name: "ABC-123 title-LTXC-4K.mkv", width: 1920, height: 1080 },
    { name: "ABC-123-UC.wmv", width: 1280, height: 720 }
  ] };
  const traits = deriveWorkTraits(work);
  assert.deepEqual(activeFlags(traits), ["ltx", "quality1080p", "quality720p", "subtitled", "uncensored"]);
  assert.equal(traits.flags.formatMkv, true);
  assert.equal(traits.flags.formatWmv, true);
  assert.equal(traits.flags.quality4k, false);
  assert.deepEqual(activeFlags(traitsForName("ABC-123-LTX.mp4")), ["ltx"]);
  assert.deepEqual(activeFlags(traitsForName("ABC-123_LTXrestored.mp4")), ["ltx"]);
  assert.deepEqual(activeFlags(traitsForName("ABC-123UC-1080p.mp4")), ["quality1080p", "uncensored"]);
  assert.deepEqual(activeFlags(traitsForName("ABC-123-UC-1080p.mp4")), ["quality1080p", "subtitled", "uncensored"]);
  assert.deepEqual(activeFlags(deriveWorkTraits({ directoryName: "[A][LTX][UC]ABC-123" })), ["ltx", "subtitled", "uncensored"]);
  assert.deepEqual(activeFlags(traitsForName("ABC-123_restored.mp4")), []);
  assert.equal(deriveWorkTraits({ ...work, relativePath: "V:/[A]/ABC-123" }).flags.quality1080p, false);
  assert.equal(traitsForName("DSVR-123-4K.mp4").flags.quality4k, false);
  assert.equal(traitsForName("GOPJ-123-4K.mp4").flags.quality4k, false);
  assert.equal(traitsForName("ABC-123-4K.mp4", { tags: ["ＶＲ"] }).flags.quality4k, false);
  assert.equal(deriveWorkTraits({ videos: [{ name: "ABC-123-4K.mp4", width: 3840, height: 1200 }] }).flags.quality4k, false);
  assert.equal(deriveWorkTraits({ videos: [{ name: "ABC-123.mp4", width: 4096, height: 1716 }] }).flags.quality4k, true);
});

check("local LTX marker applies only to the tagged video copy", () => {
  const traits = traitsForName("ABC-123-LTXC-4K [LTX 本地].mp4");
  assert.deepEqual(activeFlags(traits), ["ltx", "ltxLocal", "quality4k", "subtitled"]);
  assert.deepEqual(versionBadges(traits), ["subtitled", "ltxLocal", "quality4k"]);
  assert.deepEqual(activeFlags(traitsForName("sample.C [LTX 本地].mp4")), ["ltx", "ltxLocal", "subtitled"]);
  assert.equal(traitsForName("ABC-123-LTX.mp4").flags.ltxLocal, false);
  assert.equal(deriveWorkTraits({ directoryName: "ABC-123 [LTX 本地]" }).flags.ltxLocal, false);
});

check("metadata edition labels are evidence, not genre chips or visual verification", () => {
  const traits = deriveWorkTraits({ tags: ["眼鏡", "無碼", "無碼破解", "ai去碼", "中文字幕", "4k"] });
  assert.deepEqual(traits.tags, ["眼镜"]);
  assert.deepEqual(activeFlags(traits), ["quality4k", "subtitled", "uncensored", "uncensoredAi"]);
  for (const edition of traits.editions) {
    assert.ok(edition.evidence.length > 0);
    assert.ok(edition.evidence.every((text) => text.includes("资料标签") && text.includes("未核验本地画面")));
  }
});

check("the U cover marker follows the same filename markers as correction", () => {
  const metadata = { trait_tags: ["无码破解"] };
  const work = { directoryName: "ABC-123-U", videos: [{ name: "ABC-123-4K.mp4" }] };
  const traits = deriveWorkTraits(work, metadata);
  assert.equal(matchesWorkTraitFilter(traits, "uncensored"), true);
  assert.equal(traits.flags.localUncensoredMarker, false);
  for (const name of ["ABC-123-U-4K.mp4", "ABC-123-UC.mkv", "ABC-123UC.mp4", "ABC-123-LTX-U-4K [LTX 本地].mp4"]) {
    const videos = [...work.videos, { name }];
    assert.equal(deriveWorkTraits({ ...work, videos }, metadata).flags.localUncensoredMarker, true);
    assert.equal(deriveWorkTraits({ ...work, videos, missingLocal: true }, metadata).flags.localUncensoredMarker, false);
  }
});

check("cover markers distinguish filename C, matched Chinese sidecars and generic source metadata", () => {
  const videos = [{ name: "ABC-123-LTXC-CD1.mp4" }, { name: "ABC-123-CD2.mp4" }];
  const project = (infos) => deriveWorkTraits({ videos, infos: infos.map((name) => ({ name })) }).flags;
  const chinese = project(["ABC-123-CD2.zh-TW.srt"]);
  assert.equal(chinese.embeddedChinese, true);
  assert.equal(chinese.hasSidecar, true);
  assert.equal(chinese.hasChineseSidecar, true);
  const unknown = project(["ABC-123-CD2.vtt", "ABC-123-CD3.zh-CN.srt"]);
  assert.equal(unknown.hasSidecar, true);
  assert.equal(unknown.hasChineseSidecar, false);
  const externalOnly = deriveWorkTraits({ videos: [videos[1]], infos: [{ name: "ABC-123-CD2.chs.ass" }] });
  assert.equal(externalOnly.flags.hasChineseSidecar, true);
  assert.equal(externalOnly.flags.embeddedChinese, false);
  assert.equal(matchesWorkTraitFilter(externalOnly, "subtitled"), true);
  assert.match(externalOnly.editions.find(({ key }) => key === "subtitled").evidence[0], /ABC-123-CD2.chs.ass/);
  const unmatched = deriveWorkTraits({ videos: [videos[1]], infos: [{ name: "ABC-123-CD3.zh-CN.srt" }, { name: "ABC-123-CD2.en.srt" }] });
  assert.equal(matchesWorkTraitFilter(unmatched, "subtitled"), false);
  const remote = deriveWorkTraits({ tags: ["外挂字幕"], hasSubtitles: true }).flags;
  assert.equal(remote.subtitled, true);
  assert.equal(remote.embeddedChinese, false);
  assert.equal(remote.hasSidecar, false);
});

check("evidence is deduplicated for duplicated metadata sources", () => {
  const traits = deriveWorkTraits({ tags: ["無碼", "无码"], infoSummary: { javdbTags: ["无码"] } }, { trait_tags: ["无码"] });
  assert.equal(traits.editions[0].evidence.length, 1);
});

for (const work of [{ code: "HEYZO-1234" }, { infoSummary: { code: "n1234" } }, { directoryName: "HEYZO-1234" }, { videos: [{ name: "n1234.mp4" }] }, { infoSummary: { maker: "1Pondo" } }, { videos: [{ name: "Caribbeancom-010123-001.mp4" }] }]) {
  check("reliable native release identifiers and suppliers", () => {
    const traits = deriveWorkTraits(work);
    assert.equal(traits.flags.uncensored, true);
    assert.equal(traits.flags.uncensoredAi, false);
    assert.ok(traits.editions[0].evidence.some((text) => text.includes("发行规则")));
  });
}

check("suppliers are restricted fields and require token boundaries", () => {
  assert.equal(deriveWorkTraits({ infoSummary: { maker: "fakeHEYZO", title: "Caribbeancom" } }).flags.uncensored, false);
  assert.equal(deriveWorkTraits({ infoSummary: { maker: "FC2" } }).flags.uncensored, false);
  assert.equal(deriveWorkTraits({}, { code: "010123-001" }).flags.uncensored, false);
  assert.equal(deriveWorkTraits({}, { maker: "Tokyo-Hot" }).flags.uncensored, true);
});

check("known filters use exact canonical labels and one URI decode", () => {
  const traits = deriveWorkTraits({ tags: ["眼鏡", "制服,眼镜", "100%自然", "tag:%E7%9C%BC"] });
  for (const tag of traits.tags) assert.equal(matchesWorkTraitFilter(traits, `tag:${encodeURIComponent(tag)}`), true);
  assert.equal(matchesWorkTraitFilter(traits, `tag:${encodeURIComponent("眼鏡")}`), true);
  assert.equal(matchesWorkTraitFilter(traits, `tag:${encodeURIComponent("制服")}`), false);
  assert.equal(matchesWorkTraitFilter(traits, "tag:%E7%"), false);
  assert.equal(matchesWorkTraitFilter(traits, "tag:"), false);
  assert.equal(matchesWorkTraitFilter(traits, "favorite"), null);
  assert.equal(matchesWorkTraitFilter(traits, "uncensoredUnknown"), null);
});

check("summary counts works distinctly, not copies or duplicated tags", () => {
  const one = { id: "one", tags: ["眼鏡", "眼镜", "OL"], videos: [{ name: "MIDA-744-U.mp4" }, { name: "MIDA-744U.mp4" }] };
  const two = { id: "two", tags: ["眼鏡", "无碼破解"], videos: [{ name: "ABF-158-AI去码-C.mp4" }] };
  const summary = summarizeWorkTraits([one, one, { ...one }, two]);
  assert.equal(summary.total, 2);
  assert.deepEqual(summary.tags.find((tag) => tag.name === "眼镜"), { name: "眼镜", count: 2 });
  assert.deepEqual(summary.tags.find((tag) => tag.name === "OL"), { name: "OL", count: 1 });
  assert.equal(summary.editions.find(({ key }) => key === "uncensored").count, 2);
  assert.equal(summary.editions.find(({ key }) => key === "uncensoredAi").count, 1);
  assert.equal(summary.editions.find(({ key }) => key === "subtitled").count, 1);
  assert.equal(summary.tags.some(({ name }) => name.includes("碼")), false);
});

check("summary supports injected traits and absent identifiers", () => {
  const one = {}, two = {};
  const summary = summarizeWorkTraits([one, one, two, null], () => ({ tags: ["眼鏡", "眼镜", "OL", "OL"], flags: { uncensoredAi: true }, editions: [] }));
  assert.equal(summary.total, 2);
  assert.deepEqual(Object.fromEntries(summary.tags.map(({ name, count }) => [name, count])), { OL: 2, "眼镜": 2 });
  assert.deepEqual(summary.editions.map(({ key, count }) => [key, count]), [["uncensoredAi", 2], ["uncensored", 2]]);
});

check("alternating and nested marker reads preserve ordered flags and distinct evidence", () => {
  const directory = "目录名：ABC-123-UC（名称标记，未核验本地画面）";
  const file = "文件名：ABC-123-UC-1080p.mp4（名称标记，未核验本地画面）";
  const expected = JSON.stringify({
    tags: ["标签"],
    editions: [
      { key: "uncensored", label: "无码", evidence: [directory, file] },
      { key: "subtitled", label: "中字", evidence: ["资料标签：中文字幕（未核验本地画面）", directory, file] },
      { key: "quality1080p", label: "1080p", evidence: [file] },
      { key: "formatMp4", label: "MP4", evidence: ["文件扩展名：MP4"] }
    ],
    flags: {
      uncensoredAi: false, uncensored: true, subtitled: true, ltx: false, ltxLocal: false,
      quality4k: false, quality1080p: true, quality720p: false, formatMp4: true, formatMkv: false,
      formatWmv: false, localUncensoredMarker: true, embeddedChinese: true, hasSidecar: false, hasChineseSidecar: false
    }
  });
  const video = { name: "ABC-123-UC-1080p.mp4", get ext() {
    assert.deepEqual(versionBadges(traitsForName("scene.U-noise-U-SUB.mkv")), ["uncensored", "subtitled"]);
    return ".mp4";
  } };
  const work = { directoryName: "ABC-123-UC", tags: ["中文字幕", "中文字幕", "标签"], videos: [video, video] };
  for (let i = 0; i < 3; i++) {
    assert.equal(JSON.stringify(deriveWorkTraits(work)), expected);
    assert.deepEqual(versionBadges(deriveWorkTraits({ directoryName: "ABC-123UC" })), ["uncensored"]);
    assert.deepEqual(versionBadges(deriveWorkTraits({ directoryName: "PRD-001-LTX-U", tags: ["無碼破解"] }, { local_edition: "ltx" })), ["ltx"]);
    assert.deepEqual(deriveWorkTraits({ directoryName: "plain" }, { local_edition: "ltx" }).editions, []);
  }
});

check("path boundaries, glued editions and later resolution matches survive repeated reads", () => {
  const cases = [
    ["上层/ABC-101-UC.MKV///", ["uncensored", "subtitled", "formatMkv"]],
    ["C:\\ABC-101-U\\plain.MP4", ["formatMp4"]],
    ["😀/abc-123uc.avi", ["uncensored"]],
    ["前缀.U-NOISE-U-SUB.mkv", ["uncensored", "subtitled", "formatMkv"]],
    ["ROOT/AB-2160P_4K-55-1080P.MKV", ["quality1080p", "formatMkv"]],
    ["ROOT/AB-2160P_4K-55-4K.MKV", ["quality4k", "formatMkv"]],
    ["ABC-123", []], [null, []], ["/\\", []]
  ];
  for (const [name, expected] of [...cases, ...cases.toReversed()]) {
    assert.deepEqual(traitsForName(name).editions.map(item => item.key), expected);
  }
});

check("empty projections stay independent as custom labels and corrections change", () => {
  const metadata = { trait_tags: null, local_edition: "ltx" };
  const work = { directoryName: "ABC-123" };
  const initial = deriveWorkTraits(work, metadata);
  const serialized = JSON.stringify(initial);
  initial.tags.push("extra");
  initial.flags.uncensored = true;
  initial.editions.push({});
  metadata.trait_tags = [{ label: "  自定义 Ａ  " }, "自定义 a", "ＡＩ去码", "無碼破解", "无碼破解"];
  const tagged = deriveWorkTraits(work, metadata);
  assert.deepEqual(tagged.tags, ["自定义 A"]);
  assert.deepEqual(versionBadges(tagged), ["uncensoredAi"]);
  assert.equal(tagged.editions[0].evidence.length, 2);
  work.directoryName = "ABC-123-LTX";
  assert.deepEqual(versionBadges(deriveWorkTraits(work, metadata)), ["ltx"]);
  metadata.trait_tags = [];
  work.directoryName = "ABC-123";
  assert.equal(JSON.stringify(deriveWorkTraits(work, metadata)), serialized);
});

check("plain directories do not allocate per-work patterns or evidence collections", () => {
  const { RegExp: NativeRegExp, Set: NativeSet, Map: NativeMap } = globalThis;
  let patterns = 0, sets = 0, maps = 0;
  try {
    globalThis.RegExp = class extends NativeRegExp { constructor(...args) { super(...args); patterns++; } };
    globalThis.Set = class extends NativeSet { constructor(...args) { super(...args); sets++; } };
    globalThis.Map = class extends NativeMap { constructor(...args) { super(...args); maps++; } };
    for (let index = 0; index < 64; index++) deriveWorkTraits({ directoryName: `PRD-${100000 + index}` });
  } finally {
    globalThis.RegExp = NativeRegExp;
    globalThis.Set = NativeSet;
    globalThis.Map = NativeMap;
  }
  assert.deepEqual({ patterns, sets, maps }, { patterns: 0, sets: 0, maps: 0 });
});

check("empty inputs are safe and do not invent a censored classification", () => {
  assert.deepEqual(deriveWorkTraits(null).tags, []);
  assert.deepEqual(deriveWorkTraits().editions, []);
  assert.deepEqual(activeFlags(deriveWorkTraits()), []);
  assert.equal(Object.hasOwn(deriveWorkTraits().flags, "censored"), false);
  assert.deepEqual(summarizeWorkTraits(), { tags: [], editions: [], total: 0 });
  assert.equal(matchesWorkTraitFilter(null, "quality4k"), false);
});

console.log(`work-traits: ok (${checks} behavior checks: labels, source noise, filenames, edition evidence, filters and distinct counts)`);
