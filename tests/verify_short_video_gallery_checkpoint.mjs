import assert from "node:assert/strict";
import { createShortVideoGalleryCheckpointStore } from "../public/modules/short-videos/gallery-checkpoint-store.js";

const gallery = [
  { type: "image", url: "/fixture/initial" },
  { type: "video", url: "/fixture/motion", posterUrl: "/fixture/poster" },
  { type: "image", url: "/fixture/final" }
];
const account = { owner: "fixture-owner", revision: "session-a" };

function fixtureStorage() {
  const values = new Map();
  return {
    values,
    getItem(key) { return values.get(key) ?? null; },
    setItem(key, value) { values.set(key, value); }
  };
}

{
  const storage = fixtureStorage();
  const options = { getStorage: () => storage };
  const earlier = createShortVideoGalleryCheckpointStore(options);
  earlier.save("motion", gallery, account, { index: 0, paused: false });

  const later = createShortVideoGalleryCheckpointStore(options);
  const pausedMotion = { index: 1, paused: true, motionTime: 2.5 };
  later.save("motion", gallery, account, pausedMotion);
  later.save("another", gallery, account, { index: 2, paused: true });
  earlier.save("third", gallery, account, { index: 0, paused: false });

  const restored = createShortVideoGalleryCheckpointStore(options);
  assert.deepEqual(restored.read("motion", gallery, account), pausedMotion,
    "saving a different album from an earlier document must retain the newer album position");
  assert.deepEqual(restored.read("another", gallery, account), { index: 2, paused: true });
  assert.deepEqual(later.read("third", gallery, account), { index: 0, paused: false },
    "an existing document must read album positions saved after it first loaded");
}

{
  const storage = fixtureStorage();
  const store = createShortVideoGalleryCheckpointStore({ getStorage: () => storage });
  assert.equal(store.read("gallery", gallery, account), null);
  assert.equal(store.save("gallery", gallery, account, { index: 1, paused: true }), true);
  const restored = createShortVideoGalleryCheckpointStore({ getStorage: () => storage });
  assert.deepEqual(restored.read("gallery", structuredClone(gallery), account), { index: 1, paused: true });
  assert.equal(restored.read("different-gallery", gallery, account), null);
  assert.equal(restored.read("gallery", gallery, { ...account, owner: "other" }), null);
  assert.equal(restored.read("gallery", gallery, { ...account, revision: "session-b" }), null);
  assert.equal(restored.read("gallery", gallery.toReversed(), account), null, "a reorder with the same current item must invalidate the checkpoint");
  assert.equal(restored.read("gallery", gallery.slice(0, -1), account), null);
  assert.equal(restored.read("gallery", [gallery[0], { ...gallery[1], posterUrl: "/fixture/replacement" }, gallery[2]], account), null);
  assert.equal(restored.read("gallery", [gallery[0], { ...gallery[1], url: "/fixture/replacement" }, gallery[2]], account), null);
  assert.equal(restored.read("gallery", [gallery[0], { ...gallery[1], type: "image" }, gallery[2]], account), null);
  assert.equal([...storage.values.values()].some((value) => value.includes("/fixture/")), false, "media URLs are not written to storage");
  assert.equal(restored.save("gallery", gallery, account, { index: 2, paused: false }), true);
  const reopened = createShortVideoGalleryCheckpointStore({ getStorage: () => storage });
  assert.deepEqual(reopened.read("gallery", gallery, account), { index: 2, paused: false });
}

{
  const storage = fixtureStorage();
  const store = createShortVideoGalleryCheckpointStore({ getStorage: () => storage });
  const pausedMotion = { index: 1, paused: true, motionTime: 1.234567 };
  assert.equal(store.save("motion", gallery, account, pausedMotion), true);
  const restored = createShortVideoGalleryCheckpointStore({ getStorage: () => storage });
  assert.deepEqual(restored.read("motion", structuredClone(gallery), account), pausedMotion);
  assert.equal(restored.read("motion", gallery.toReversed(), account), null);
  assert.equal(restored.read("motion", gallery, { ...account, revision: "other" }), null);
  assert.equal(restored.save("motion", gallery, account, { ...pausedMotion, paused: false }), true);
  const reopened = createShortVideoGalleryCheckpointStore({ getStorage: () => storage });
  assert.deepEqual(reopened.read("motion", gallery, account), { index: 1, paused: false });
  assert.equal([...storage.values.values()][0].includes("motionTime"), false, "resuming removes the paused motion position");
}

for (const checkpoint of [
  ...[0, -1, NaN, Infinity, "2", null].map(motionTime => ({ index: 1, paused: true, motionTime })),
  { index: 0, paused: true, motionTime: 2 },
  { index: 1, paused: false, motionTime: 2 }
]) {
  const storage = fixtureStorage();
  const store = createShortVideoGalleryCheckpointStore({ getStorage: () => storage });
  const { index, paused, motionTime } = checkpoint;
  assert.equal(store.save("optional-time", gallery, account, checkpoint), true);
  assert.deepEqual(store.read("optional-time", gallery, account), { index, paused });
  const [key, persisted] = [...storage.values][0];
  const rows = JSON.parse(persisted);
  assert.equal(Object.hasOwn(rows[0][1], "motionTime"), false);
  rows[0][1].motionTime = motionTime;
  storage.setItem(key, JSON.stringify(rows));
  const restored = createShortVideoGalleryCheckpointStore({ getStorage: () => storage });
  assert.deepEqual(restored.read("optional-time", gallery, account), { index, paused }, "invalid optional storage data retains the item and pause");
}

{
  const storage = fixtureStorage();
  const store = createShortVideoGalleryCheckpointStore({ getStorage: () => storage });
  assert.equal(store.save("same-id", gallery, account, { index: 1, paused: true }), true);
  assert.equal(store.save("same-id", gallery, { ...account, revision: "session-b" }, { index: 2, paused: false }), true);
  assert.deepEqual(store.read("same-id", gallery, account), { index: 1, paused: true });
  assert.deepEqual(store.read("same-id", gallery, { ...account, revision: "session-b" }), { index: 2, paused: false });
  assert.equal(store.save("bad", gallery, account, { index: -1, paused: false }), false);
  assert.equal(store.save("bad", gallery, account, { index: 3, paused: false }), false);
  assert.equal(store.save("bad", gallery, account, { index: 0, paused: "false" }), false);
  assert.equal(store.save("bad", gallery, {}, { index: 0, paused: false }), false);
  assert.equal(store.save("bad", [{ type: "image" }], account, { index: 0, paused: false }), false);
  assert.equal(store.save("", gallery, account, { index: 0, paused: false }), false);

  for (let index = 0; index < 32; index += 1) store.save(`gallery-${index}`, gallery, account, { index: 1, paused: false });
  assert.equal(store.read("same-id", gallery, account), null);
  store.save("gallery-0", gallery, account, { index: 2, paused: true });
  store.save("gallery-next", gallery, account, { index: 0, paused: false });
  const restored = createShortVideoGalleryCheckpointStore({ getStorage: () => storage });
  assert.equal(restored.read("gallery-1", gallery, account), null);
  assert.deepEqual(restored.read("gallery-0", gallery, account), { index: 2, paused: true });
  assert.equal(JSON.parse([...storage.values.values()][0]).length, 32);
}

for (const getStorage of [() => null, () => { throw new Error("access denied"); }]) {
  const store = createShortVideoGalleryCheckpointStore({ getStorage });
  assert.equal(store.save("gallery", gallery, account, { index: 1, paused: false }), true);
  assert.deepEqual(store.read("gallery", gallery, account), { index: 1, paused: false });
}

for (const badValue of ["not JSON", "{}", JSON.stringify([null, ["bad", { index: 1 }]])]) {
  const store = createShortVideoGalleryCheckpointStore({ getStorage: () => ({
    getItem: () => badValue,
    setItem() { throw new Error("quota exceeded"); }
  }) });
  assert.equal(store.read("gallery", gallery, account), null);
  assert.equal(store.save("gallery", gallery, account, { index: 1, paused: false }), true);
  assert.deepEqual(store.read("gallery", gallery, account), { index: 1, paused: false });
}

console.log("Short-video gallery checkpoint preserves item, pause and paused motion time across mounts, verifies scoped album identity, bounds storage, and tolerates storage errors.");
