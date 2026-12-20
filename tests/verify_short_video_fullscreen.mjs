import assert from "node:assert/strict";
import { createShortVideoFullscreenController } from "../public/modules/short-videos/fullscreen-controller.js";

// Independently control native requests and fullscreenchange events. No real
// browser, user activation, media, service or database is used by this fixture.
function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
async function settle() { for (let turn = 0; turn < 32; turn++) await Promise.resolve(); }
function fixture() {
  const entries = [], exits = [], errors = [], changes = [];
  let target;
  const document = {
    fullscreenElement: null,
    exitFullscreen() {
      const request = { ...deferred(), target: document.fullscreenElement };
      exits.push(request);
      return request.promise;
    }
  };
  const grid = {
    isConnected: true,
    requestFullscreen() {
      const request = { ...deferred(), target: grid };
      entries.push(request);
      return request.promise;
    }
  };
  target = grid;
  const controller = createShortVideoFullscreenController({
    document, getTarget: () => target,
    onChange: () => changes.push({ pending: controller.isPending(), active: controller.isActive() }),
    onError: (error, phase) => errors.push({ error, phase })
  });
  return {
    controller, grid, document, entries, exits, errors, changes,
    leave() { target = null; },
    returnToViewer() { target = grid; },
    change(element) { document.fullscreenElement = element; return controller.changed(); },
    enter(index = entries.length - 1, { native = true } = {}) {
      if (native) document.fullscreenElement = entries[index].target;
      entries[index].resolve();
    },
    exit(index = exits.length - 1) {
      if (document.fullscreenElement === exits[index].target) document.fullscreenElement = null;
      exits[index].resolve();
    }
  };
}

{
  const f = fixture();
  const request = f.controller.toggle();
  assert.equal(f.entries.length, 1, "the native enter API must run synchronously on the initial click stack");
  assert.equal(f.controller.isPending(), true);
  f.enter();
  await request;
  assert.equal(f.controller.isActive(), true);
  assert.equal(f.controller.isPending(), false);
  assert.equal(f.errors.length, 0);
  const exit = f.controller.toggle();
  assert.equal(f.exits.length, 1);
  f.exit();
  await exit;
  assert.equal(f.controller.isActive(), false);
}

for (const toggles of [2, 3, 8, 9]) {
  const f = fixture(), requests = [];
  for (let count = 0; count < toggles; count++) requests.push(f.controller.toggle());
  assert.equal(f.entries.length, 1, "rapid toggles share the native enter already in flight");
  f.enter();
  await settle();
  if (toggles % 2 === 0) {
    assert.equal(f.exits.length, 1, "the latest even toggle compensates a late native enter once");
    f.exit();
  } else assert.equal(f.exits.length, 0, "the latest odd toggle retains the first native enter");
  await Promise.all(requests);
  assert.equal(f.controller.isActive(), toggles % 2 === 1);
  assert.equal(f.controller.isPending(), false);
}

{
  const f = fixture(), request = f.controller.toggle();
  f.leave();
  const cancelled = f.controller.cancel();
  f.enter();
  await settle();
  assert.equal(f.exits.length, 1, "leaving the viewer compensates its late successful native entry");
  assert.equal(f.exits[0].target, f.grid);
  f.exit();
  await Promise.all([request, cancelled]);
  assert.equal(f.document.fullscreenElement, null);
  assert.equal(f.errors.length, 0);
}

{
  const f = fixture(), first = f.controller.toggle();
  f.controller.toggle(); // The user has cancelled entering with another F.
  f.entries[0].reject(new Error("superseded native entry denied"));
  await first;
  assert.equal(f.errors.length, 0, "an obsolete enter failure cannot toast over the newer off intent");
  assert.equal(f.controller.isPending(), false);
}

{
  const f = fixture(), request = f.controller.toggle();
  f.leave();
  f.controller.cancel();
  f.entries[0].reject(new Error("left viewer"));
  await request;
  assert.equal(f.errors.length, 0, "old failures after leaving the viewer are silent");
}

{
  const f = fixture(), request = f.controller.toggle();
  const foreign = { isConnected: true };
  f.leave();
  f.controller.cancel();
  f.document.fullscreenElement = foreign;
  f.enter(0, { native: false });
  await request;
  assert.equal(f.exits.length, 0, "late cleanup cannot exit somebody else's fullscreen element");
  assert.equal(f.document.fullscreenElement, foreign);
}

{
  const f = fixture(), foreign = { isConnected: true };
  f.document.fullscreenElement = foreign;
  assert.equal(f.controller.isActive(), false);
  const request = f.controller.toggle();
  assert.equal(f.exits.length, 0, "an explicit click to enter our viewer must not call exitFullscreen on a foreign element");
  assert.equal(f.entries.length, 1);
  f.enter();
  await request;
  assert.equal(f.controller.isActive(), true);
}

{
  const f = fixture(), request = f.controller.toggle();
  f.enter();
  await request;
  await f.change(null); // Browser Escape.
  assert.equal(f.controller.isActive(), false);
  assert.equal(f.entries.length, 1, "native Escape cannot trigger automatic re-entry");
  assert.equal(f.exits.length, 0);
}

{
  const f = fixture(), request = f.controller.toggle();
  f.change(f.grid);
  f.change(null); // Native entry and Escape happened before its promise settled.
  f.enter(0, { native: false });
  await request;
  assert.equal(f.entries.length, 1);
  assert.equal(f.exits.length, 0);
  assert.equal(f.controller.isActive(), false, "a late fulfilled promise cannot undo native Escape");
}

{
  const f = fixture(), first = f.controller.toggle();
  f.enter();
  await first;
  const leaving = f.controller.toggle();
  const returning = f.controller.toggle();
  assert.equal(f.entries.length, 1, "an exit in flight serializes a newer enter choice");
  f.exit();
  await settle();
  assert.equal(f.entries.length, 2);
  f.enter();
  await Promise.all([leaving, returning]);
  assert.equal(f.controller.isActive(), true);
}

{
  const f = fixture(), oldRequest = f.controller.toggle();
  f.leave();
  f.controller.cancel();
  f.returnToViewer();
  const latestRequest = f.controller.toggle();
  f.enter(0);
  await settle();
  assert.equal(f.exits.length, 1, "returning to the same reused grid cannot adopt the previous viewer session's request");
  f.exit();
  await settle();
  assert.equal(f.entries.length, 2, "the new explicit intent enters only after the old session has been cleaned up");
  f.enter(1);
  await Promise.all([oldRequest, latestRequest]);
  assert.equal(f.controller.isActive(), true);
  assert.equal(f.errors.length, 0);
}

{
  const f = fixture(), request = f.controller.toggle();
  f.enter();
  await request;
  f.leave();
  const cancelled = f.controller.cancel();
  f.exits[0].reject(new Error("cleanup exit rejected"));
  await cancelled;
  assert.equal(f.exits.length, 1, "failed cleanup must not spin through repeated native exits");
  assert.equal(f.errors.length, 0, "cleanup failure does not toast over another page");
  assert.equal(f.controller.isPending(), false);
}

for (const kind of ["enter", "exit"]) {
  const f = fixture();
  if (kind === "exit") {
    const enter = f.controller.toggle(); f.enter(); await enter;
    f.document.exitFullscreen = undefined;
  } else f.grid.requestFullscreen = undefined;
  await f.controller.toggle();
  assert.equal(f.errors.length, 1, `the current missing ${kind} API still reports its problem`);
  assert.equal(f.errors[0].phase, kind);
  assert.equal(f.errors[0].error.name, "NotSupportedError");
  assert.equal(f.controller.isPending(), false);
}

{
  const f = fixture();
  const request = f.controller.toggle();
  f.entries[0].reject(Object.assign(new Error("permission denied"), { name: "NotAllowedError" }));
  await request;
  assert.equal(f.errors.length, 1);
  assert.equal(f.errors[0].phase, "enter");
  const retry = f.controller.toggle();
  assert.equal(f.entries.length, 2, "a denied current request still allows an explicit retry");
  f.enter();
  await retry;
  assert.equal(f.controller.isActive(), true);
}

console.log("Short-video fullscreen native ownership checks passed.");
