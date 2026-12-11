import assert from "node:assert/strict";
import { fetchJavdbPrefix, fetchJavdbWorkActors } from "../src/modules/fanhao/server/catalog/javdb-prefix-source.js";

const row = (code, fields = {}) => ({ code, href: "/v/Example1", ...fields });
const visited = [];
const progress = [];
const snapshot = await fetchJavdbPrefix("sone", {
  loadPage(url, prefix) {
    assert.equal(prefix, "SONE");
    visited.push(url.href);
    return url.searchParams.has("page") ? {
      rows: [row("SONE-001", { covers: ["https://c0.jdbstatic.com/covers/a.jpg"] }),
        row("SONE-002", { href: "/v/Example2", covers: ["data:image/png,empty", "https://example.invalid/missing.jpg"], actors: ["A", "A"] })],
      currentPage: "2"
    } : {
      rows: [row("sone-001", { title: " Work   one ", date: "2026/1/2" }), row("SNOS-001")],
      nextHref: "https://javdb.com/video_codes/SONE?page=2",
      currentPage: "1"
    };
  },
  onProgress: (item) => progress.push(item)
});
assert.deepEqual(visited, ["https://javdb.com/video_codes/SONE", "https://javdb.com/video_codes/SONE?page=2"]);
assert.deepEqual(progress.map(({ phase, current }) => [phase, current]), [["search", 1], ["search", 2]]);
assert.equal(snapshot.complete, true);
assert.equal(snapshot.reportedPages, 2);
assert.equal(snapshot.pagesFetched, 2);
assert.deepEqual(snapshot.items, [
  { code: "SONE-001", title: "Work one", coverUrl: "https://c0.jdbstatic.com/covers/a.jpg", detailUrl: "https://javdb.com/v/Example1", date: "2026-01-02" },
  { code: "SONE-002", title: "", coverUrl: "", detailUrl: "https://javdb.com/v/Example2", date: "", actors: ["A"] }
]);

let requests = 0;
const offsite = await fetchJavdbPrefix("SONE", { loadPage() {
  requests++;
  return { rows: [row("SONE-001")], nextHref: "https://elsewhere.invalid/video_codes/SONE?page=2" };
} });
assert.equal(requests, 1);
assert.equal(offsite.complete, false);
assert.equal(offsite.items.length, 1);
assert.match(offsite.warnings[0], /下一页链接无效/);

const repeat = await fetchJavdbPrefix("SONE", { loadPage: () => ({
  rows: [row("SONE-001")], numericHrefs: ["https://javdb.com/video_codes/SONE?page=2"]
}) });
assert.equal(repeat.complete, false);
assert.equal(repeat.pagesFetched, 1);
assert.match(repeat.warnings[0], /重复返回/);

const stopper = new AbortController();
await assert.rejects(fetchJavdbPrefix("SONE", {
  signal: stopper.signal, onProgress: () => stopper.abort(), loadPage: () => ({ rows: [row("SONE-001")] })
}), { name: "AbortError" });

await assert.rejects(() => fetchJavdbPrefix("https://example.invalid", {
  loadPage: () => assert.fail("invalid prefix started a browser read")
}), /番号系列无效/);

const actorVisits = [];
const actorProgress = [];
const enriched = await fetchJavdbPrefix("SONE", {
  actorDetailKeys: new Set(["sone001", "sone002", "sone003", "sone004", "sone005"]),
  loadPage: () => ({ rows: [
    row("SONE-001", { covers: ["https://c0.jdbstatic.com/covers/a.jpg"] }),
    row("SONE-002", { href: "/v/HasActor", actors: ["Listing actor"] }),
    row("SONE-003", { href: "/v/WrongCode" }),
    row("SONE-004", { href: "/v/Blocked" }),
    row("SONE-005", { href: "/v/Unvisited" }),
    row("SONE-006", { href: "/v/NotSelected" })
  ] }),
  async loadDetail(url, code) {
    actorVisits.push([url.pathname, code]);
    if (code === "SONE-001") return { code: "sone 001", actors: [" A ", "B", "A", "未知", "bad�"] };
    if (code === "SONE-003") return { code: "SNOS-003", actors: ["Wrong performer"] };
    throw Object.assign(new Error("verification"), { publicMessage: "JavDB 要求验证。" });
  },
  onProgress: (sample) => actorProgress.push([sample.phase, sample.current, sample.total])
});
assert.deepEqual(actorVisits, [["/v/Example1", "SONE-001"], ["/v/WrongCode", "SONE-003"], ["/v/Blocked", "SONE-004"]]);
assert.deepEqual(actorProgress, [["search", 1, null], ["actors", 0, 4], ["actors", 1, 4], ["actors", 2, 4]]);
assert.equal(enriched.complete, true, "an actor challenge does not erase successful list coverage");
assert.deepEqual(enriched.warnings, []);
assert.deepEqual(enriched.actorDetails, { checked: 2, total: 4, remaining: 2, warnings: ["JavDB 要求验证。"], filled: 1 });
assert.deepEqual(enriched.items.map((item) => item.actors), [["A", "B"], ["Listing actor"], undefined, undefined, undefined, undefined]);
assert.equal(enriched.items[0].coverUrl, "https://c0.jdbstatic.com/covers/a.jpg");

const directVisits = [];
const direct = await fetchJavdbWorkActors([
  { code: "SONE-001", detailUrl: "https://www.javdb.com/v/Example1/?r=unused#extra" },
  { code: "SONE-002", detailUrl: "https://not-javdb.example/v/Untrusted" },
  { code: "SONE-003", detailUrl: "https://javdb.com/v/ConflictA" },
  { code: "SONE-003", detailUrl: "https://javdb.com/v/ConflictB" },
  { code: "SONE-004", detailUrl: "https://javdb.com/v/NoCast" }
], { loadDetail(url, code) {
  directVisits.push(url.href);
  return { code, actors: code === "SONE-001" ? ["Verified actor"] : [] };
} });
assert.deepEqual(directVisits, ["https://javdb.com/v/Example1", "https://javdb.com/v/NoCast"]);
assert.deepEqual(direct, { actors: new Map([["sone001", ["Verified actor"]]]), checked: 2, total: 2, remaining: 0, warnings: [] });

const bounded = await fetchJavdbWorkActors(Array.from({ length: 32 }, (_unused, index) => ({
  code: `SONE-${index + 100}`, detailUrl: `/v/Example${index}`
})), { loadDetail: () => null });
assert.equal(bounded.checked, 30);
assert.equal(bounded.remaining, 2);

const actorStopper = new AbortController();
await assert.rejects(() => fetchJavdbWorkActors([{ code: "SONE-001", detailUrl: "/v/Example1" }], {
  signal: actorStopper.signal, loadDetail() { actorStopper.abort(); return { code: "SONE-001", actors: ["A"] }; }
}), { name: "AbortError" });

const interruptedListing = await fetchJavdbPrefix("SONE", {
  actorDetailKeys: new Set(["sone001"]),
  loadPage: () => ({ rows: [row("SONE-001")], nextHref: "https://untrusted.example/video_codes/SONE?page=2" }),
  loadDetail: () => assert.fail("a stopped listing should not continue navigating detail pages")
});
assert.equal(interruptedListing.complete, false);
assert.equal(interruptedListing.actorDetails, undefined);

console.log("JavDB prefix pagination, cover metadata, exact work cast, bounded detail progress and cancellation passed.");
