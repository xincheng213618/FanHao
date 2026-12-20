import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { DatabaseSync } from "node:sqlite";
import { Writable } from "node:stream";
import { createMusicStore } from "../src/modules/music/server/store.js";
import { ensureSchema } from "../src/modules/music/server/schema.js";
import { writeScanRecords } from "../src/modules/music/server/scan.js";
import {
  buildArtistLanguageConsensus,
  explicitMusicLanguageForArtist,
  musicLanguageForArtist
} from "../src/modules/music/server/language.js";
import {
  buildMusicIdentityKnowledge,
  resolveMusicTrackIdentity
} from "../src/modules/music/server/identity.js";
import { musicSearchValueMatch, phoneticSearchDocument, phoneticSearchFtsTerm } from "../src/modules/music/server/search.js";
import { createFileServer } from "../src/platform/server/file-server.js";
import { audioQualityRank, bestAudioQualityTrack } from "../android-client/www/modules/music/music-state.js";
import { buildTrackVersionGroups, createTrackVersionGrouping, getTrackVersionInfo } from "../android-client/www/modules/music/track-versions.js";
import { selectTrackByVersionStrategy, shuffleTrackQueue } from "../android-client/www/modules/music/music-views.js";

globalThis.window = { location: { href: "http://localhost/", search: "", hash: "" } };
const { routeFromUrl, routeUrl } = await import("../public/js/router.js");

verifyAudioQualitySelection();
verifyIncrementalTrackVersionGrouping();
verifyMusicScaleFixtureCleanupSafety();
let fixture = null;
let store = null;

function verifyAudioQualitySelection() {
  const fallback = { id: "fallback" };
  const missing = { id: "missing" };
  const zero = { id: "zero", bitDepth: 0, sampleRate: -1, sizeBytes: NaN };
  const lossless = { id: "lossless", fileName: "a.WAV", bitDepth: "24", sampleRate: 48_000, sizeBytes: 100 };
  const tied = { ...lossless, id: "tied", fileName: "b.wav" };
  const unlimited = { ...lossless, id: "unlimited", sizeBytes: Infinity };
  const unrankable = { ...lossless, id: "unrankable", bitDepth: "unknown", sizeBytes: Infinity };
  const sparse = Array(5);
  sparse[1] = null;
  sparse[2] = lossless;
  sparse[4] = unlimited;
  const legacyWinner = tracks => (Array.isArray(tracks) ? tracks : []).reduce((best, track) => {
    if (!best) return track;
    const left = audioQualityRank(track);
    const right = audioQualityRank(best);
    const firstDifference = left.findIndex((value, index) => value !== right[index]);
    return firstDifference >= 0 && left[firstDifference] - right[firstDifference] > 0 ? track : best;
  }, null) || fallback;
  for (const tracks of [null, [], Array(3), [null], [missing], [missing, zero], [lossless, tied],
    [tied, lossless], sparse, [unrankable, unlimited], [lossless, unrankable, unlimited], [lossless, undefined, zero]]) {
    assert.equal(bestAudioQualityTrack(tracks, fallback), legacyWinner(tracks), "quality selection should return the same object as the legacy reduction");
  }

  const reads = Array(64).fill(0);
  const candidates = reads.map((_, index) => ({
    id: String(index),
    title: "Track",
    bitDepth: 64 - index,
    get codec() {
      reads[index] += 1;
      return "FLAC";
    }
  }));
  assert.equal(bestAudioQualityTrack(candidates.slice(0, 1)), candidates[0]);
  assert.equal(reads[0], 0, "a single candidate needs no quality score");
  assert.equal(selectTrackByVersionStrategy(candidates, "quality", fallback), candidates[0]);
  assert.equal(reads.reduce((total, count) => total + count, 0), candidates.length, "quality strategy should rank each candidate once");
  assert.ok(reads.every(count => count === 1), "no candidate should be repeatedly ranked while it leads");
  reads.fill(0);
  candidates.at(-1).bitDepth = 96;
  const live = { id: "live", title: "Track (Live)", codec: "FLAC", bitDepth: 128 };
  assert.equal(selectTrackByVersionStrategy([...candidates, live], "original", fallback), candidates.at(-1), "a later selection should read the current original's quality metadata");
  assert.ok(reads.every(count => count === 1), "original strategy should rank each original once");
  const remix = { id: "remix", title: "Track (Remix)" };
  assert.equal(selectTrackByVersionStrategy([live, remix], "original", remix), remix, "original strategy should retain its fallback when no original is available");
}

function verifyIncrementalTrackVersionGrouping() {
  const groupTracks = createTrackVersionGrouping();
  const track = (id, title, artist = "Fixture Artist") => Object.freeze({ id, title, artist });
  const live = track("live", "Echo (Live)");
  const other = track("other", "Another Song");
  const secondLive = track("live", "Echo (Concert)");
  const original = track("original", "Echo");
  const acoustic = track("acoustic", "Echo (Acoustic)");
  const remix = track("remix", "Echo (Remix)");
  const first = Object.freeze([live, , other, secondLive, null, track("unknown", "Echo", "待识别")]);
  const appended = Object.freeze(first.concat(original, acoustic, remix, track("live", "Unrelated")));
  const sameKey = Object.freeze(appended.with(0, track("live", "ＥＣＨＯ (Live)", " FIXTURE ARTIST ")));
  const changedKey = Object.freeze(sameKey.with(0, track("live", "Echo (Li·ve)")));
  const shifted = Object.freeze(changedKey.toSpliced(2, 1));
  const rebased = Object.freeze([track("live", "Echo (Demo)"), track("other", "Another Song (Live)")]);
  const snapshots = [];
  const verify = (tracks, previousTracks) => {
    const expected = buildTrackVersionGroups(tracks);
    const actual = groupTracks(tracks, previousTracks);
    assert.deepEqual(actual, expected, "incremental grouping preserves complete canonical group output");
    for (const group of actual) {
      for (const { track, index } of group.versions) assert.equal(track, tracks[index], "grouping preserves the source track object and position");
    }
    snapshots.push({ actual, expected });
    return actual;
  };

  verify(first);
  const appendedGroups = verify(appended, first);
  assert.deepEqual(appendedGroups[0].tracks, [original, acoustic, live, secondLive, remix], "version kind and original position both determine order");
  assert.deepEqual(groupTracks(appended), appendedGroups, "a repeated snapshot returns identical grouping content");
  assert.equal(verify(sameKey, appended)[0].artist, " FIXTURE ARTIST ", "group display metadata comes from the earliest member");
  assert.deepEqual(verify(changedKey, sameKey).slice(0, 3).map(group => group.key), ["echo(live)|fixtureartist", "anothersong|fixtureartist", "echo|fixtureartist"]);
  verify(shifted, changedKey);
  verify(rebased);
  verify(Object.freeze([]), rebased);
  verify(appended, first); // This continuation's supplied prefix is no longer the current snapshot.
  for (const { actual, expected } of snapshots) assert.deepEqual(actual, expected, "a later grouping must not mutate an earlier snapshot");

  const fresh = buildTrackVersionGroups(appended);
  assert.notEqual(fresh[0], appendedGroups[0], "the public builder returns fresh group records");
  assert.notEqual(fresh[0].versions[0].info, appendedGroups[0].versions[0].info, "the public builder returns fresh version info");
}

try {
  fixture = createMusicScaleFixture();
  store = createMusicStore({
    dbPath: fixture.dbPath,
    roots: [fixture.musicRoot]
  });
  const versionStrategyTracks = [
    { id: "original", title: "Belief", artist: "S.H.E", fileName: "Belief.mp3", sizeBytes: 8_000_000, bitDepth: 0, sampleRate: 44_100 },
    { id: "live", title: "Belief (Live)", artist: "S.H.E", fileName: "Belief (Live).flac", sizeBytes: 32_000_000, bitDepth: 24, sampleRate: 96_000 },
    { id: "remix", title: "Belief (Remix)", artist: "S.H.E", fileName: "Belief (Remix).flac", sizeBytes: 18_000_000, bitDepth: 16, sampleRate: 48_000 }
  ];
  assert.equal(selectTrackByVersionStrategy(versionStrategyTracks, "smart", versionStrategyTracks[2]).id, "remix");
  assert.equal(selectTrackByVersionStrategy(versionStrategyTracks, "original", versionStrategyTracks[2]).id, "original");
  assert.equal(selectTrackByVersionStrategy(versionStrategyTracks, "quality", versionStrategyTracks[0]).id, "live");
  assert.equal(selectTrackByVersionStrategy(versionStrategyTracks, "compact", versionStrategyTracks[1]).id, "original");
  const shuffledVersionTracks = shuffleTrackQueue(versionStrategyTracks, () => 0);
  assert.deepEqual(shuffledVersionTracks.map((track) => track.id), ["live", "remix", "original"]);
  assert.deepEqual(versionStrategyTracks.map((track) => track.id), ["original", "live", "remix"]);

  const identityKnowledge = buildMusicIdentityKnowledge([
    { artist: "刘若英", title: "后来" },
    { artist: "刘若英", title: "后来" },
    { artist: "林俊杰", title: "江南" },
    { artist: "林俊杰", title: "江南" },
    { artist: "Hillsong Young & Free", title: "Wake (Live)" },
    { artist: "王菲", title: "容易受伤的女人" },
    { artist: "高胜美", title: "容易受伤的女人" }
  ]);
  assert.deepEqual(
    resolveMusicTrackIdentity({ fileStem: "后来(刘若英)", title: "后来(刘若英)" }, identityKnowledge),
    { artist: "刘若英", title: "后来", recovered: true, source: "filename-suffix" }
  );
  assert.equal(resolveMusicTrackIdentity({ fileStem: "江南", title: "江南" }, identityKnowledge).artist, "林俊杰");
  assert.equal(resolveMusicTrackIdentity({ fileStem: "Wake (Live) - Hillsong Young & Free", parsedArtist: "Wake (Live)", parsedTitle: "Hillsong Young & Free" }, identityKnowledge).artist, "Hillsong Young & Free");
  assert.equal(resolveMusicTrackIdentity({ fileStem: "Wake (Live) - Hillsong Young & Free", parsedArtist: "Wake (Live)", parsedTitle: "Hillsong Young & Free" }).artist, "Hillsong Young & Free", "a version marker on the left should identify title - artist order without library knowledge");
  const ambiguousHyphen = resolveMusicTrackIdentity({ fileStem: "九黎如嫣 - 少年", title: "九黎如嫣 - 少年", parsedArtist: "九黎如嫣", parsedTitle: "少年" }, identityKnowledge);
  assert.equal(ambiguousHyphen.source, "filename", "unknown A - B pairs should not be promoted as high-confidence identities");
  assert.equal(ambiguousHyphen.title, "九黎如嫣 - 少年", "ambiguous A - B pairs should preserve the original title");
  assert.equal(resolveMusicTrackIdentity({ fileStem: "Everything I Do (I Do it for You)", title: "Everything I Do (I Do it for You)" }, identityKnowledge).artist, "待识别");
  assert.equal(resolveMusicTrackIdentity({ fileStem: "容易受伤的女人", title: "容易受伤的女人" }, identityKnowledge).artist, "待识别", "ambiguous cover titles must remain unresolved");

  const versionGroups = buildTrackVersionGroups([
    { id: "belief-original", title: "Belief", artist: "S.H.E", album: "青春株式会社", durationMs: 271_040 },
    { id: "belief-live", title: "Belief(Live)", artist: "S.H.E", album: "_单曲", durationMs: 264_307 },
    { id: "belief-concert", title: "Belief（演唱会版）", artist: "S.H.E", album: "奇幻乐园演唱会", durationMs: 81_187 },
    { id: "belief-truth", title: "Belief(The Truth)", artist: "S.H.E", album: "_单曲", durationMs: 240_000 }
  ]);
  assert.equal(versionGroups.length, 2, "recognized version suffixes should group without absorbing unrelated bracketed titles");
  assert.deepEqual(versionGroups[0].tracks.map((track) => track.id), ["belief-original", "belief-live", "belief-concert"]);
  assert.equal(versionGroups[0].primary.id, "belief-original", "the original should lead a same-song version group");
  assert.equal(getTrackVersionInfo({ title: "Belief - Remix", artist: "S.H.E" }).label, "Remix");
  assert.equal(getTrackVersionInfo({ title: "Belief (Unplugged)", artist: "S.H.E" }).label, "不插电");
  assert.equal(getTrackVersionInfo({ title: "后来（现场版）", artist: "刘若英" }).baseTitle, "后来");
  assert.equal(buildTrackVersionGroups([
    { id: "unknown-a", title: "同名歌曲", artist: "未知歌手" },
    { id: "unknown-b", title: "同名歌曲", artist: "未知歌手" }
  ]).length, 2, "unknown artists should not be merged into a speculative version group");

  const editedVersionTrack = { id: "shared-id", title: "", fileName: "Ｂｅｌｉｅｆ（现场版）", artist: " Ｓ．Ｈ．Ｅ " };
  const expectedLiveVersion = {
    baseTitle: "Belief", descriptor: "现场版", kind: "live", label: "现场版", key: "belief|s.h.e"
  };
  const liveVersion = getTrackVersionInfo(editedVersionTrack);
  assert.deepEqual(liveVersion, expectedLiveVersion, "file name fallback should normalize full-width metadata");
  liveVersion.label = "changed by caller";
  assert.deepEqual(getTrackVersionInfo(editedVersionTrack), expectedLiveVersion, "version info should be fresh on each call");
  const liveGroup = buildTrackVersionGroups([editedVersionTrack])[0];
  liveGroup.versions[0].info.kind = "original";
  const nextLiveGroup = buildTrackVersionGroups([editedVersionTrack])[0];
  assert.deepEqual(nextLiveGroup.versions[0].info, expectedLiveVersion, "group info should be fresh on each call");
  assert.equal(nextLiveGroup.primary, editedVersionTrack, "grouping should preserve the track object");

  editedVersionTrack.title = "Belief - Remix";
  assert.deepEqual(getTrackVersionInfo(editedVersionTrack), {
    baseTitle: "Belief", descriptor: "Remix", kind: "remix", label: "Remix", key: "belief|s.h.e"
  }, "the same track object should reflect edited title metadata");
  const sameIdTrack = { id: editedVersionTrack.id, title: "Other (Acoustic)", artist: "S.H.E" };
  assert.deepEqual(getTrackVersionInfo(sameIdTrack), {
    baseTitle: "Other", descriptor: "Acoustic", kind: "acoustic", label: "不插电", key: "other|s.h.e"
  }, "a track ID can occur on different track objects with different metadata");
  assert.deepEqual(buildTrackVersionGroups([editedVersionTrack, sameIdTrack]).map((group) => group.key), ["belief|s.h.e", "other|s.h.e"]);

  const editedArtist = ["Artist One"];
  editedVersionTrack.artist = editedArtist;
  assert.equal(getTrackVersionInfo(editedVersionTrack).key, "belief|artistone");
  editedArtist[0] = " 待识别 ";
  assert.equal(getTrackVersionInfo(editedVersionTrack).key, "id:shared-id", "in-place edits to non-string artist metadata should update the fallback key");
  editedVersionTrack.id = 47;
  assert.equal(getTrackVersionInfo(editedVersionTrack).key, "id:47", "fallback keys should use the current track ID");
  editedVersionTrack.id = "";
  assert.equal(getTrackVersionInfo(editedVersionTrack).key, "id:Belief - Remix", "an empty track ID should fall back to the full title");

  assert.equal(explicitMusicLanguageForArtist("S.H.E"), "中文");
  assert.equal(explicitMusicLanguageForArtist("坂本龍一"), "日文");
  assert.equal(explicitMusicLanguageForArtist("BLACKPINK"), "韩文");
  assert.equal(explicitMusicLanguageForArtist("Selena Gomez&BLACKPINK"), "", "a featured Korean artist must not reclassify the primary artist");
  const languageConsensus = buildArtistLanguageConsensus([
    { artist: "陈奕迅", language: "中文" },
    { artist: "陈奕迅", language: "中文" },
    { artist: "陈奕迅", language: "其他" },
    { artist: "Various Artists", language: "英文" },
    { artist: "Various Artists", language: "韩文" }
  ]);
  assert.equal(musicLanguageForArtist("陈奕迅", "其他", languageConsensus), "中文");
  assert.equal(musicLanguageForArtist("Various Artists", "韩文", languageConsensus), "韩文", "mixed compilations should keep their path language");

  const summary = store.summary();
  assert.equal(summary.totals?.tracks, fixture.trackCount, "music summary should count every fixture track");
  assert.equal(summary.totals?.artists, fixture.artistCount, "music summary should count every fixture artist");
  assert.equal(summary.totals?.albums, fixture.albumCount, "music summary should count every fixture album");
  assert.deepEqual(
    Object.fromEntries(summary.languages.map((item) => [item.name, item.trackCount])),
    fixture.languageTrackCounts,
    "music summary language counts should come only from the controlled fixture"
  );

  store.facets();
  const startedAt = performance.now();
  const page = store.listTracks(new URL("http://localhost/api/music/tracks?limit=1000"));
  const pageMs = performance.now() - startedAt;
  assert.equal(page.tracks.length, 300, "track page must clamp oversized requests");
  assert.equal(page.limit, 300);
  assert.ok(page.hasMore, "large libraries should expose incremental loading");
  assert.ok(page.artists.length <= 48, "track responses must keep artist facets compact");
  assert.ok(page.albums.length <= 60, "track responses must keep album facets compact");
  assert.ok(Buffer.byteLength(JSON.stringify(page)) < 350_000, "track response should stay below 350 KB");
  assert.ok(pageMs < 500, `warm track page should finish under 500 ms (actual ${pageMs.toFixed(1)} ms)`);

  const rangedTrack = page.tracks.find((track) => Number(track.sizeBytes || 0) > 2 * 1024 * 1024);
  assert.ok(rangedTrack, "scale fixture should include an audio file larger than the stream chunk");
  const rangedFile = store.trackFile(rangedTrack.id);
  assert.ok(rangedFile?.path);
  let rangeStatus = 0;
  let rangeHeaders = {};
  const fileServer = createFileServer({
    defaultChunkBytes: 2 * 1024 * 1024,
    mimeTypes: { [rangedFile.ext]: "audio/test" },
    normalizeExt: (filePath) => path.extname(filePath).toLowerCase(),
    notFound: () => assert.fail("ranged music fixture should exist")
  });
  const request = Object.assign(new EventEmitter(), { method: "HEAD", headers: { range: "bytes=0-" } });
  const response = new Writable({ write() { assert.fail("HEAD must not write media bytes"); } });
  response.writeHead = (status, headers) => { rangeStatus = status; rangeHeaders = headers; };
  await fileServer.serveRangedFile(request, response, { ...rangedFile, maxRangeBytes: 2 * 1024 * 1024 });
  assert.equal(rangeStatus, 200, "HEAD must ignore Range and describe the full representation");
  assert.equal(Number(rangeHeaders["Content-Length"]), fs.statSync(rangedFile.path).size);
  assert.equal(rangeHeaders["Content-Range"], undefined);
  assert.equal(response.writableFinished, true);

  const searchStartedAt = performance.now();
  const search = store.listTracks(new URL("http://localhost/api/music/tracks?q=周杰伦&limit=120"));
  const searchMs = performance.now() - searchStartedAt;
  assert.ok(search.total > 0, "trigram search should find Chinese artists");
  assert.ok(search.tracks.length <= 120);
  assert.ok(searchMs < 800, `indexed search should finish under 800 ms (actual ${searchMs.toFixed(1)} ms)`);
  assert.equal(search.relevance, true, "unsorted searches should use relevance ranking");

  const combinedStartedAt = performance.now();
  const combinedSearch = store.listTracks(new URL("http://localhost/api/music/tracks?q=周杰伦%20青花瓷&limit=20"));
  const combinedSearchMs = performance.now() - combinedStartedAt;
  assert.ok(combinedSearch.total > 0, "artist and title terms should match across FTS fields");
  assert.equal(combinedSearch.relevance, true);
  assert.ok(combinedSearchMs < 250, `combined FTS search should finish under 250 ms (actual ${combinedSearchMs.toFixed(1)} ms)`);
  assert.ok(combinedSearch.tracks.slice(0, 5).some((track) => track.title.includes("青花瓷") && `${track.title} ${track.artist}`.includes("周杰伦")), "combined search should rank the intended track near the top");
  const compactSearch = store.listTracks(new URL("http://localhost/api/music/tracks?q=周杰伦青花瓷&limit=20"));
  assert.ok(compactSearch.total > 0, "concatenated Chinese artist and title should be segmented");
  assert.ok(compactSearch.tracks.slice(0, 5).some((track) => track.title.includes("青花瓷")));
  const englishCombinedSearch = store.listTracks(new URL("http://localhost/api/music/tracks?q=Taylor%20Love%20Story&limit=20"));
  assert.ok(englishCombinedSearch.total > 0, "multi-word English artist and title search should match");
  assert.ok(englishCombinedSearch.tracks.slice(0, 5).some((track) => /Love Story/i.test(track.title) && /Taylor/i.test(track.artist)));
  const combinedSuggest = store.suggest("Taylor Love Story");
  assert.ok(combinedSuggest.tracks.slice(0, 5).some((track) => /Love Story/i.test(track.title) && /Taylor/i.test(track.artist)), "suggestions should use the same multi-term relevance logic");
  const exactTitleSearch = store.listTracks(new URL("http://localhost/api/music/tracks?q=青花瓷&limit=10"));
  assert.equal(exactTitleSearch.tracks[0]?.title, "青花瓷", "exact song titles should outrank partial title matches");
  assert.match(phoneticSearchDocument("周杰伦"), /zhou jie lun/);
  assert.match(phoneticSearchDocument("周杰伦"), /zhoujielun/);
  assert.match(phoneticSearchDocument("周杰伦"), /zjl/);
  assert.match(phoneticSearchFtsTerm("zhou jie lun"), /zhou/);
  assert.deepEqual(musicSearchValueMatch("青花瓷", "qinghuaci").highlights, ["青花瓷"], "full pinyin should map back to visible Chinese title text");
  assert.deepEqual(musicSearchValueMatch("周杰伦", "zjl").highlights, ["周杰伦"], "initials should map back to visible Chinese artist text");
  store.listTracks(new URL("http://localhost/api/music/tracks?q=zhoujielun&limit=10"));
  const pinyinStartedAt = performance.now();
  const pinyinArtistSearch = store.listTracks(new URL("http://localhost/api/music/tracks?q=zhoujielun&limit=10"));
  const pinyinSearchMs = performance.now() - pinyinStartedAt;
  assert.equal(pinyinArtistSearch.searchMode, "phonetic");
  assert.ok(pinyinArtistSearch.tracks.slice(0, 5).some((track) => track.artist === "周杰伦"), "full pinyin should find the intended Chinese artist near the top");
  assert.ok(pinyinSearchMs < 300, `warm pinyin search should finish under 300 ms (actual ${pinyinSearchMs.toFixed(1)} ms)`);
  const initialArtistSearch = store.listTracks(new URL("http://localhost/api/music/tracks?q=zjl&limit=10"));
  assert.ok(initialArtistSearch.tracks.slice(0, 5).filter((track) => track.artist === "周杰伦").length >= 3, "artist initials should keep the intended popular artist near the top");
  const pinyinTitleSearch = store.listTracks(new URL("http://localhost/api/music/tracks?q=qinghuaci&limit=10"));
  assert.equal(pinyinTitleSearch.tracks[0]?.title, "青花瓷", "full title pinyin should rank the intended song first");
  assert.deepEqual(pinyinTitleSearch.tracks[0]?.searchMatch?.highlights?.title, ["青花瓷"], "track results should expose server-backed pinyin highlight terms");
  const homophoneTypoSearch = store.listTracks(new URL(`http://localhost/api/music/tracks?q=${encodeURIComponent("青花次")}&limit=10`));
  assert.equal(homophoneTypoSearch.tracks[0]?.title, "青花瓷", "a same-pinyin Chinese typo should recover the intended song");
  const pinyinTypoSearch = store.listTracks(new URL("http://localhost/api/music/tracks?q=zhoujieln&limit=10"));
  assert.equal(pinyinTypoSearch.correctedQuery, "zhoujielun", "a bounded Latin typo should expose its correction");
  assert.equal(pinyinTypoSearch.tracks[0]?.artist, "周杰伦");
  const multiTermTypoSearch = store.listTracks(new URL("http://localhost/api/music/tracks?q=tayor%20love%20story&limit=10"));
  assert.equal(multiTermTypoSearch.correctedQuery, "taylor love story");
  assert.ok(multiTermTypoSearch.tracks.some((track) => /Taylor/i.test(track.artist) && /Love Story/i.test(track.title)));
  const pinyinArtists = store.listArtists(new URL("http://localhost/api/music/artists?q=zjl&limit=5"));
  assert.equal(pinyinArtists.artists[0]?.name, "周杰伦", "artist browsing should understand initials as well as track search");
  const typoArtists = store.listArtists(new URL("http://localhost/api/music/artists?q=zhoujieln&limit=5"));
  assert.equal(typoArtists.artists[0]?.name, "周杰伦", "artist overview should follow the bounded pinyin correction used by track search");
  const pinyinAlbums = store.listAlbums(new URL("http://localhost/api/music/albums?q=qinghuaci&limit=5"));
  assert.ok(pinyinAlbums.albums.some((album) => album.title.includes("青花瓷")), "album browsing should understand full pinyin");

  store.searchLyrics(new URL(`http://localhost/api/music/lyrics/search?q=${encodeURIComponent("没有什么能够阻挡")}&limit=5`));
  const lyricSearchStartedAt = performance.now();
  const lyricSearch = store.searchLyrics(new URL(`http://localhost/api/music/lyrics/search?q=${encodeURIComponent("没有什么能够阻挡")}&limit=5`));
  const lyricSearchMs = performance.now() - lyricSearchStartedAt;
  assert.ok(lyricSearch.total > 0, "full-text lyric search should find matching songs");
  assert.equal(lyricSearch.matches[0]?.track?.title, "蓝莲花");
  assert.equal(lyricSearch.matches[0]?.text, "没有什么能够阻挡");
  assert.ok(Number(lyricSearch.matches[0]?.timeMs || 0) > 0, "lyric matches should expose their playback timestamp");
  assert.deepEqual(lyricSearch.matches[0]?.highlights, ["没有什么能够阻挡"]);
  assert.ok(lyricSearchMs < 150, `warm indexed lyric search should finish under 150 ms (actual ${lyricSearchMs.toFixed(1)} ms)`);
  store.listTracks(new URL(`http://localhost/api/music/tracks?q=${encodeURIComponent("没有什么能够阻挡")}&limit=20`));
  const lyricPhraseTrackStartedAt = performance.now();
  const lyricPhraseTracks = store.listTracks(new URL(`http://localhost/api/music/tracks?q=${encodeURIComponent("没有什么能够阻挡")}&limit=20`));
  const lyricPhraseTrackMs = performance.now() - lyricPhraseTrackStartedAt;
  assert.equal(lyricPhraseTracks.total, lyricSearch.total, "general search should count the same lyric phrase documents without a join scan");
  assert.ok(lyricPhraseTrackMs < 150, `warm general lyric phrase search should finish under 150 ms (actual ${lyricPhraseTrackMs.toFixed(1)} ms)`);
  const shortLyricStartedAt = performance.now();
  const shortLyricSearch = store.searchLyrics(new URL(`http://localhost/api/music/lyrics/search?q=${encodeURIComponent("爱你")}&limit=20`));
  const shortLyricMs = performance.now() - shortLyricStartedAt;
  assert.ok(shortLyricSearch.total > 0, "two-character lyric search should remain available");
  assert.ok(shortLyricSearch.matches.every((match) => String(match.text || "").includes("爱你")));
  assert.ok(shortLyricMs < 250, `bounded short lyric search should finish under 250 ms (actual ${shortLyricMs.toFixed(1)} ms)`);

  const favoriteFilter = store.listTracks(new URL("http://localhost/api/music/tracks?favorite=1&limit=300"));
  assert.ok(favoriteFilter.total > 0, "favorite quick filter should return the persisted favorites fixture");
  assert.ok(favoriteFilter.tracks.every((track) => track.favorite), "favorite quick filter must exclude non-favorites");
  const lyricsFilter = store.listTracks(new URL("http://localhost/api/music/tracks?lyrics=1&limit=300"));
  assert.ok(lyricsFilter.total > 0, "lyrics quick filter should return indexed lyric tracks");
  assert.ok(lyricsFilter.tracks.every((track) => track.hasLyrics), "lyrics quick filter must exclude tracks without lyrics");
  const ratingFilter = store.listTracks(new URL("http://localhost/api/music/tracks?minRating=4&limit=300"));
  assert.ok(ratingFilter.total > 0, "rating quick filter should return the persisted rated fixture");
  assert.ok(ratingFilter.tracks.every((track) => Number(track.rating || 0) >= 4), "rating quick filter must enforce its minimum rating");
  const losslessFilter = store.listTracks(new URL("http://localhost/api/music/tracks?quality=lossless&limit=300"));
  assert.ok(losslessFilter.total > 0, "lossless quick filter should return high-quality local tracks");
  assert.ok(losslessFilter.tracks.every((track) => {
    const codec = String(track.codec || "").toLowerCase();
    const fileName = String(track.fileName || "").toLowerCase();
    return ["flac", "wav", "alac"].includes(codec)
      || [".flac", ".wav", ".aiff", ".ape", ".dff", ".dsf"].some((ext) => fileName.endsWith(ext))
      || Number(track.bitDepth || 0) >= 24
      || Number(track.sampleRate || 0) >= 48000;
  }), "lossless quick filter must enforce the server quality predicate");

  const shortSearchStartedAt = performance.now();
  const shortSearch = store.listTracks(new URL(`http://localhost/api/music/tracks?q=${encodeURIComponent("许巍")}&limit=120`));
  const shortSearchMs = performance.now() - shortSearchStartedAt;
  assert.ok(shortSearch.tracks.some((track) => track.artist === "许巍"), "two-character artist searches should keep complete results");
  assert.ok(shortSearchMs < 150, `short indexed search should finish under 150 ms (actual ${shortSearchMs.toFixed(1)} ms)`);
  const broadSingleStartedAt = performance.now();
  const broadSingleSearch = store.listTracks(new URL("http://localhost/api/music/tracks?q=a&limit=120"));
  const broadSingleSearchMs = performance.now() - broadSingleStartedAt;
  assert.ok(broadSingleSearch.total > 10000, "the high-cardinality one-character fixture should exercise the broad search path");
  assert.ok(broadSingleSearchMs < 100, `broad one-character search should finish under 100 ms (actual ${broadSingleSearchMs.toFixed(1)} ms)`);
  const verificationDb = new DatabaseSync(fixture.dbPath, { readOnly: true });
  try {
    const indexedTracks = Number(verificationDb.prepare("SELECT COUNT(*) AS count FROM music_search_short").get()?.count || 0);
    assert.equal(indexedTracks, Number(summary.totals.tracks || 0), "the short search index should cover every active track");
    const phoneticIndexedTracks = Number(verificationDb.prepare("SELECT COUNT(*) AS count FROM music_search_phonetic").get()?.count || 0);
    assert.equal(phoneticIndexedTracks, Number(summary.totals.tracks || 0), "the phonetic search index should cover every active track");
    assert.equal(verificationDb.prepare("SELECT value FROM music_meta WHERE key = 'music_phonetic_index_version'").get()?.value, "1");
    const legacyShortCount = verificationDb.prepare(`
      SELECT COUNT(*) AS count
      FROM music_tracks
      WHERE status = 'ok' AND (
        title LIKE ? OR display_artist LIKE ? OR album_title LIKE ? OR genre LIKE ? OR file_name LIKE ?
      )
    `);
    for (const query of ["许巍", "王菲", "a", "的", "ab"]) {
      const like = `%${query}%`;
      const expected = Number(legacyShortCount.get(like, like, like, like, like)?.count || 0);
      const indexed = store.listTracks(new URL(`http://localhost/api/music/tracks?q=${encodeURIComponent(query)}&limit=20`));
      assert.equal(indexed.total, expected, `short index should preserve all matches for ${query}`);
    }
    const filteredLike = "%王%";
    const expectedFiltered = Number(verificationDb.prepare(`
      SELECT COUNT(*) AS count
      FROM music_tracks
      WHERE status = 'ok' AND language = '中文' AND (
        title LIKE ? OR display_artist LIKE ? OR album_title LIKE ? OR genre LIKE ? OR file_name LIKE ?
      )
    `).get(filteredLike, filteredLike, filteredLike, filteredLike, filteredLike)?.count || 0);
    const filteredShort = store.listTracks(new URL(`http://localhost/api/music/tracks?language=${encodeURIComponent("中文")}&q=${encodeURIComponent("王")}&limit=20`));
    assert.equal(filteredShort.total, expectedFiltered, "short search should preserve language-filtered totals when vocabulary counts cannot be used");
  } finally {
    verificationDb.close();
  }

  const korean = store.listTracks(new URL("http://localhost/api/music/tracks?language=韩文&limit=80"));
  assert.ok(korean.total > 0, "Korean partition should contain tracks");
  assert.ok(korean.tracks.every((track) => track.language === "韩文"));
  const waitingLanguage = summary.languages.find((item) => item.name === "待识别");
  assert.ok(Number(waitingLanguage?.trackCount || 0) <= 3500, "high-confidence identity recovery should keep the unresolved partition at or below 3,500 tracks");
  const recoveredLiu = store.listTracks(new URL(`http://localhost/api/music/tracks?language=${encodeURIComponent("中文")}&q=${encodeURIComponent("刘若英 后来")}&limit=20`));
  assert.ok(recoveredLiu.tracks.some((track) => track.artist === "刘若英" && track.title === "后来"), "title(artist) filenames should recover both fields");
  const recoveredJiangnan = store.listTracks(new URL(`http://localhost/api/music/tracks?language=${encodeURIComponent("中文")}&q=${encodeURIComponent("林俊杰 江南")}&limit=20`));
  assert.ok(recoveredJiangnan.tracks.some((track) => track.artist === "林俊杰" && track.title === "江南"), "unique local title consensus should recover known artists");
  const reversedIdentity = store.listTracks(new URL(`http://localhost/api/music/tracks?q=${encodeURIComponent("Hillsong Wake")}&limit=20`));
  assert.ok(reversedIdentity.tracks.some((track) => track.artist === "Hillsong Young & Free" && track.title === "Wake (Live)"), "title - artist filenames should recognize a versioned title on the left");
  const sheTracks = store.listTracks(new URL("http://localhost/api/music/tracks?language=中文&q=S.H.E&limit=300"));
  assert.ok(sheTracks.total >= 300, "S.H.E should be grouped with Chinese artists");
  assert.ok(sheTracks.tracks.every((track) => track.language === "中文"));
  const sakamotoTracks = store.listTracks(new URL(`http://localhost/api/music/tracks?language=${encodeURIComponent("日文")}&q=${encodeURIComponent("坂本龍一")}&limit=20`));
  assert.equal(sakamotoTracks.total, 1, "Ryuichi Sakamoto should be grouped with Japanese artists");
  assert.equal(sakamotoTracks.tracks[0]?.language, "日文");
  for (const koreanArtist of ["BLACKPINK", "BIGBANG", "IU", "EXO"]) {
    const result = store.listTracks(new URL(`http://localhost/api/music/tracks?language=${encodeURIComponent("韩文")}&q=${encodeURIComponent(koreanArtist)}&limit=80`));
    assert.ok(result.total > 0, `${koreanArtist} should be grouped with Korean artists`);
    assert.ok(result.tracks.every((track) => track.language === "韩文"));
  }

  const artists = store.listArtists(new URL("http://localhost/api/music/artists?language=中文&sort=name&limit=40"));
  assert.ok(artists.total > artists.artists.length, "artist endpoint should be paginated");
  assert.ok(artists.artists.every((artist) => artist.language === "中文"));
  assert.equal(artists.limit, 40);
  assert.ok(artists.hasMore);
  const nextArtists = store.listArtists(new URL("http://localhost/api/music/artists?language=中文&sort=name&limit=40&offset=40"));
  assert.equal(nextArtists.artists.length, 40);
  assert.notEqual(nextArtists.artists[0]?.id, artists.artists[0]?.id, "artist pages should advance by offset");
  const artistSearch = store.listArtists(new URL("http://localhost/api/music/artists?language=中文&q=周&sort=name&limit=40"));
  assert.ok(artistSearch.total > 0);
  assert.ok(artistSearch.artists.every((artist) => artist.name.includes("周")));
  const selectedArtist = artists.artists[0];
  const selectedArtistTracks = store.listTracks(new URL(`http://localhost/api/music/tracks?artist=${encodeURIComponent(selectedArtist.id)}&language=中文&limit=20`));
  assert.ok(selectedArtistTracks.artists.some((artist) => artist.id === selectedArtist.id), "selected artist must remain available outside the popular facet");
  assert.ok(selectedArtistTracks.tracks.every((track) => track.artistId === selectedArtist.id));

  const albumStartedAt = performance.now();
  const albums = store.listAlbums(new URL("http://localhost/api/music/albums?language=中文&sort=title&limit=40"));
  const albumMs = performance.now() - albumStartedAt;
  assert.ok(albums.total > albums.albums.length, "album endpoint should be paginated");
  assert.equal(albums.albums.length, 40);
  assert.equal(albums.limit, 40);
  assert.equal(albums.offset, 0);
  assert.ok(albums.hasMore);
  assert.equal(albums.languages.find((item) => item.name === "中文")?.albumCount, albums.total, "album language counts should match the browser total");
  assert.ok(albumMs < 500, `album page should finish under 500 ms (actual ${albumMs.toFixed(1)} ms)`);
  const nextAlbums = store.listAlbums(new URL("http://localhost/api/music/albums?language=中文&sort=title&limit=40&offset=40"));
  assert.equal(nextAlbums.albums.length, 40);
  assert.notEqual(nextAlbums.albums[0]?.id, albums.albums[0]?.id, "album pages should advance by offset");
  const albumSearch = store.listAlbums(new URL("http://localhost/api/music/albums?language=中文&q=周杰伦&sort=tracks&limit=40"));
  assert.ok(albumSearch.total > 0, "album search should match album artists");
  const selectedAlbum = albums.albums[0];
  const selectedAlbumTracks = store.listTracks(new URL(`http://localhost/api/music/tracks?album=${encodeURIComponent(selectedAlbum.id)}&language=中文&limit=20`));
  assert.ok(selectedAlbumTracks.albums.some((album) => album.id === selectedAlbum.id), "selected album must remain available outside the popular facet");
  assert.ok(selectedAlbumTracks.tracks.every((track) => track.albumId === selectedAlbum.id));

  const albumRoute = routeFromUrl("http://localhost/music/albums?language=中文&q=现场&sort=tracks");
  assert.equal(albumRoute.musicMode, "albums");
  assert.equal(albumRoute.musicLanguage, "中文");
  assert.equal(albumRoute.musicQuery, "现场");
  assert.equal(albumRoute.musicSort, "album");
  assert.equal(albumRoute.musicAlbumSort, "tracks");
  assert.equal(routeUrl(albumRoute, { initialParams: new URLSearchParams(), hash: "" }), "/music/albums?q=%E7%8E%B0%E5%9C%BA&language=%E4%B8%AD%E6%96%87&sort=tracks");
  const androidAlbumUrl = routeUrl(albumRoute, {
    initialParams: new URLSearchParams("client=android&returnTo=capacitor%3A%2F%2Flocalhost%2F"),
    hash: ""
  });
  assert.equal((androidAlbumUrl.match(/\?/g) || []).length, 1, "music catalog routes must compose one query string");
  const androidAlbumParams = new URL(androidAlbumUrl, "http://localhost").searchParams;
  assert.equal(androidAlbumParams.get("client"), "android");
  assert.equal(androidAlbumParams.get("returnTo"), "capacitor://localhost/");
  assert.equal(androidAlbumParams.get("q"), "现场");
  assert.equal(androidAlbumParams.get("language"), "中文");
  assert.equal(androidAlbumParams.get("sort"), "tracks");

  console.log(JSON.stringify({
    ok: true,
    tracks: summary.totals.tracks,
    artists: summary.totals.artists,
    pageMs: Number(pageMs.toFixed(2)),
    searchMs: Number(searchMs.toFixed(2)),
    shortSearchMs: Number(shortSearchMs.toFixed(2)),
    broadSingleSearchMs: Number(broadSingleSearchMs.toFixed(2)),
    combinedSearchMs: Number(combinedSearchMs.toFixed(2)),
    albumMs: Number(albumMs.toFixed(2)),
    pageBytes: Buffer.byteLength(JSON.stringify(page)),
    chineseArtists: artists.total,
    chineseAlbums: albums.total,
    languages: summary.languages.map((item) => ({ name: item.name, tracks: item.trackCount }))
  }, null, 2));
} finally {
  store?.invalidate();
  fixture?.cleanup();
}

function createMusicScaleFixture(options = {}) {
  const ownedDirectory = createOwnedMusicFixtureDirectory(options);
  const fixtureDir = ownedDirectory.fixtureDir;
  const musicRoot = path.join(fixtureDir, "library");
  const dbPath = path.join(fixtureDir, "music.sqlite");
  const scannedAt = "2026-08-11T00:00:00.000Z";
  let completed = false;
  try {
    fs.mkdirSync(musicRoot, { recursive: true });

    const records = { artists: [], albums: [], tracks: [], lyrics: [] };
    const artists = new Map();
    const albums = new Map();
    const states = [];
    const rangePath = path.join(musicRoot, "fixture-range.flac");
    fs.writeFileSync(rangePath, Buffer.alloc(2 * 1024 * 1024 + 1, 7));
    if (options.failAt === "after-range-file") throw new Error("music scale fixture failure injection");

    function addTrack({ artist, title, album, language, genre = "流行", ext = ".mp3", codec = "mp3", sizeBytes = 640_000, durationMs = 210_000, bitDepth = 16, sampleRate = 44_100, hasLyrics = false, sourcePath = "" }) {
    let artistRecord = artists.get(artist);
    if (!artistRecord) {
      artistRecord = { id: `artist-${artists.size + 1}`, name: artist, language, tracks: [] };
      artists.set(artist, artistRecord);
    }
    const albumKey = `${artistRecord.id}\u0000${album}`;
    let albumRecord = albums.get(albumKey);
    if (!albumRecord) {
      albumRecord = { id: `album-${albums.size + 1}`, artist: artistRecord, title: album, tracks: [] };
      albums.set(albumKey, albumRecord);
    }
    const trackNumber = records.tracks.length + 1;
    const fileName = `${trackNumber}${ext}`;
    const track = {
      id: `track-${trackNumber}`,
      artistId: artistRecord.id,
      albumId: albumRecord.id,
      title,
      sortTitle: title,
      displayArtist: artist,
      albumTitle: album,
      trackNo: albumRecord.tracks.length + 1,
      discNo: 1,
      genre,
      language,
      sourceRoot: musicRoot,
      sourcePath: sourcePath || path.join(musicRoot, "virtual", fileName),
      relativePath: fileName,
      fileName,
      ext,
      sizeBytes,
      mtimeMs: 1_755_000_000_000,
      durationMs,
      codec,
      sampleRate,
      bitDepth,
      channels: 2,
      lrcPath: hasLyrics ? path.join(musicRoot, `${trackNumber}.lrc`) : "",
      hasLrc: hasLyrics ? 1 : 0,
      status: "ok",
      error: "",
      updatedAt: scannedAt
    };
    records.tracks.push(track);
    artistRecord.tracks.push(track);
    albumRecord.tracks.push(track);
    return track;
  }

    const rangeTrack = addTrack({
    artist: "Fixture Range",
    title: "Fixture Range Track",
    album: "00 Fixture Range",
    language: "英文",
    ext: ".flac",
    codec: "flac",
    sizeBytes: fs.statSync(rangePath).size,
    bitDepth: 24,
    sampleRate: 96_000,
    sourcePath: rangePath
  });
    const blueLotus = addTrack({ artist: "许巍", title: "蓝莲花", album: "中文精选", language: "中文", hasLyrics: true });
  addTrack({ artist: "周杰伦", title: "青花瓷", album: "青花瓷", language: "中文" });
  addTrack({ artist: "周杰伦", title: "周杰伦 Fixture One", album: "青花瓷", language: "中文" });
  addTrack({ artist: "周杰伦", title: "周杰伦 Fixture Two", album: "青花瓷", language: "中文" });
  addTrack({ artist: "王菲", title: "红豆", album: "中文精选", language: "中文" });
  addTrack({ artist: "刘若英", title: "后来", album: "中文精选", language: "中文" });
  addTrack({ artist: "林俊杰", title: "江南", album: "中文精选", language: "中文" });
  addTrack({ artist: "Hillsong Young & Free", title: "Wake (Live)", album: "Live", language: "英文" });
  addTrack({ artist: "Taylor Swift", title: "Love Story", album: "Fearless", language: "英文" });
  addTrack({ artist: "坂本龍一", title: "Merry Christmas Mr. Lawrence", album: "Japanese Classics", language: "日文" });
  for (const artist of ["BLACKPINK", "BIGBANG", "IU", "EXO"]) addTrack({ artist, title: `${artist} Fixture Song`, album: "Korean Hits", language: "韩文" });
  for (let index = 0; index < 300; index += 1) addTrack({ artist: "S.H.E", title: `SHE Fixture ${index + 1}`, album: "SHE Collection", language: "中文" });
  for (let index = 0; index < 90; index += 1) addTrack({ artist: `中文歌手${index + 1}`, title: `中文歌曲${index + 1}`, album: `中文专辑${index + 1}`, language: "中文" });
  for (let index = 0; index < 10_010; index += 1) addTrack({ artist: "Scale Artist", title: `a scale fixture ${index + 1}`, album: "Scale Data", language: "英文" });

  records.lyrics.push({
    trackId: blueLotus.id,
    lrcPath: blueLotus.lrcPath,
    rawText: "[00:01.000]没有什么能够阻挡\n[00:02.000]我对爱的向往\n[00:03.000]爱你",
    parsedJson: JSON.stringify([
      { timeMs: 1000, text: "没有什么能够阻挡" },
      { timeMs: 2000, text: "我对爱的向往" },
      { timeMs: 3000, text: "爱你" }
    ]),
    updatedAt: scannedAt
  });
  states.push({ trackId: blueLotus.id, favorite: 1, rating: 5, playCount: 3 });
  states.push({ trackId: rangeTrack.id, favorite: 0, rating: 4, playCount: 1 });

  for (const artist of artists.values()) {
    const artistAlbums = [...albums.values()].filter((album) => album.artist === artist);
    artist.tracks.forEach((track) => { track.artistId = artist.id; });
    records.artists.push({
      id: artist.id,
      name: artist.name,
      sortName: artist.name,
      language: artist.language,
      sourceRoot: musicRoot,
      sourcePath: path.join(musicRoot, artist.id),
      relativePath: artist.id,
      albumCount: artistAlbums.length,
      trackCount: artist.tracks.length,
      durationMs: artist.tracks.reduce((total, track) => total + track.durationMs, 0),
      sizeBytes: artist.tracks.reduce((total, track) => total + track.sizeBytes, 0),
      updatedAt: scannedAt
    });
  }
  for (const album of albums.values()) {
    records.albums.push({
      id: album.id,
      artistId: album.artist.id,
      title: album.title,
      sortTitle: album.title,
      year: "2026",
      coverPath: "",
      introPath: "",
      introText: "",
      sourceRoot: musicRoot,
      sourcePath: path.join(musicRoot, album.id),
      relativePath: album.id,
      trackCount: album.tracks.length,
      durationMs: album.tracks.reduce((total, track) => total + track.durationMs, 0),
      sizeBytes: album.tracks.reduce((total, track) => total + track.sizeBytes, 0),
      updatedAt: scannedAt
    });
  }

  const database = new DatabaseSync(dbPath);
  try {
    ensureSchema(database);
    writeScanRecords(database, records, [musicRoot], scannedAt);
    const insertState = database.prepare(`
      INSERT INTO music_track_state (track_id, favorite, rating, position_ms, duration_ms, play_count, last_played_at, updated_at)
      VALUES (?, ?, ?, 0, 0, ?, ?, ?)
    `);
    for (const state of states) insertState.run(state.trackId, state.favorite, state.rating, state.playCount, scannedAt, scannedAt);
  } finally {
    database.close();
  }

    const languageTrackCounts = Object.fromEntries(
    [...new Set(records.tracks.map((track) => track.language))]
      .sort()
      .map((language) => [language, records.tracks.filter((track) => track.language === language).length])
  );
    completed = true;
    return {
    dbPath,
    musicRoot,
    trackCount: records.tracks.length,
    artistCount: records.artists.length,
    albumCount: records.albums.length,
    languageTrackCounts,
      cleanup: ownedDirectory.cleanup
    };
  } finally {
    if (!completed) ownedDirectory.cleanup();
  }
}

function createOwnedMusicFixtureDirectory(options = {}) {
  const fixtureDir = fs.mkdtempSync(path.join(os.tmpdir(), "fanhao-music-scale-"));
  let ownership = null;
  let handedOff = false;
  try {
    ownership = captureMusicFixtureOwnership(fixtureDir);
    options.onFixtureDirectory?.(fixtureDir);
    handedOff = true;
    return createMusicFixtureOwner(fixtureDir, ownership);
  } finally {
    if (!handedOff && ownership) cleanupMusicFixtureDirectory(fixtureDir, ownership);
  }
}

function createMusicFixtureOwner(fixtureDir, ownership = captureMusicFixtureOwnership(fixtureDir)) {
  let cleaned = false;
  return {
    fixtureDir,
    cleanup() {
      if (cleaned) return;
      cleanupMusicFixtureDirectory(fixtureDir, ownership);
      cleaned = true;
    }
  };
}

function captureMusicFixtureOwnership(fixtureDir) {
  const tempRootPath = path.dirname(fixtureDir);
  const targetStat = fs.statSync(fixtureDir);
  return {
    fixtureDir,
    tempRootPath,
    tempRoot: canonicalMusicFixturePath(tempRootPath),
    target: canonicalMusicFixturePath(fixtureDir),
    device: String(targetStat.dev),
    inode: String(targetStat.ino)
  };
}

function cleanupMusicFixtureDirectory(fixtureDir, ownership) {
  const tempRoot = canonicalMusicFixturePath(ownership.tempRootPath);
  const target = canonicalMusicFixturePath(fixtureDir);
  const separator = path.sep;
  if (target === tempRoot) throw new Error("music scale fixture cleanup refused to remove its temp root");
  if (!path.basename(target).startsWith("fanhao-music-scale-")) throw new Error("music scale fixture cleanup refused an unexpected target name");
  if (!target.startsWith(`${tempRoot}${separator}`)) throw new Error("music scale fixture cleanup refused a target outside its temp root");
  if (tempRoot !== ownership.tempRoot || target !== ownership.target) throw new Error("music scale fixture cleanup refused a replaced path");
  const targetStat = fs.statSync(fixtureDir);
  if (String(targetStat.dev) !== ownership.device || String(targetStat.ino) !== ownership.inode) {
    throw new Error("music scale fixture cleanup refused a replacement target");
  }
  fs.rmSync(fixtureDir, { recursive: true, force: false });
}

function canonicalMusicFixturePath(value) {
  const resolved = path.normalize(fs.realpathSync.native(value)).replace(/[\\/]+$/u, "");
  return process.platform === "win32" ? resolved.toLocaleLowerCase("en-US") : resolved;
}

function verifyMusicScaleFixtureCleanupSafety() {
  const normal = createOwnedMusicFixtureDirectory();
  normal.cleanup();
  assert.equal(fs.existsSync(normal.fixtureDir), false, "a normally owned music fixture must be removed");

  let failedFixtureDir = "";
  assert.throws(
    () => createMusicScaleFixture({
      failAt: "after-range-file",
      onFixtureDirectory: (fixtureDir) => { failedFixtureDir = fixtureDir; }
    }),
    /music scale fixture failure injection/
  );
  assert.ok(failedFixtureDir, "the failure injection must create a fixture directory first");
  assert.equal(fs.existsSync(failedFixtureDir), false, "a mid-creation failure must clean its owned fixture");

  const replaced = createOwnedMusicFixtureDirectory();
  const movedPath = `${replaced.fixtureDir}-moved`;
  try {
    fs.renameSync(replaced.fixtureDir, movedPath);
    fs.mkdirSync(replaced.fixtureDir);
    const replacementSentinel = path.join(replaced.fixtureDir, "replacement-sentinel.txt");
    fs.writeFileSync(replacementSentinel, "must survive refused cleanup");
    assert.throws(() => replaced.cleanup(), /music scale fixture cleanup refused/);
    assert.equal(fs.existsSync(replacementSentinel), true, "a replacement directory must not be removed");
  } finally {
    cleanupExistingMusicFixtureDirectory(replaced.fixtureDir);
    cleanupExistingMusicFixtureDirectory(movedPath);
  }

  const linked = createOwnedMusicFixtureDirectory();
  const linkedMovedPath = `${linked.fixtureDir}-moved`;
  const outside = createOwnedMusicFixtureDirectory();
  try {
    const outsideSentinel = path.join(outside.fixtureDir, "outside-sentinel.txt");
    fs.writeFileSync(outsideSentinel, "must survive replaced-link cleanup");
    fs.renameSync(linked.fixtureDir, linkedMovedPath);
    fs.symlinkSync(outside.fixtureDir, linked.fixtureDir, process.platform === "win32" ? "junction" : "dir");
    assert.throws(() => linked.cleanup(), /music scale fixture cleanup refused/);
    assert.equal(fs.existsSync(outsideSentinel), true, "a replaced link must not reach outside its original fixture");
  } finally {
    const linkStat = fs.lstatSync(linked.fixtureDir, { throwIfNoEntry: false });
    if (linkStat?.isSymbolicLink()) fs.unlinkSync(linked.fixtureDir);
    cleanupExistingMusicFixtureDirectory(linked.fixtureDir);
    cleanupExistingMusicFixtureDirectory(linkedMovedPath);
    outside.cleanup();
  }
}

function cleanupExistingMusicFixtureDirectory(fixtureDir) {
  if (!fs.statSync(fixtureDir, { throwIfNoEntry: false })) return;
  createMusicFixtureOwner(fixtureDir).cleanup();
}
