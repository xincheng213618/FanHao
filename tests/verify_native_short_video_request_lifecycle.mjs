import { indexedDB, IDBObjectStore } from "fake-indexeddb";
import assert from "node:assert/strict";
import { createShortVideoApi } from "../android-client/www/modules/short-videos/api.js";
import { createShortVideoListController } from "../android-client/www/modules/short-videos/list/controller.js";
import { createShortVideoNativeFeed } from "../android-client/www/modules/short-videos/player/native-feed.js";
import { createShortVideoSearch } from "../android-client/www/modules/short-videos/search.js";

const originalWindow=globalThis.window;
let cases=0;
function fixture(factory=createShortVideoListController, apiFactory) {
  let base="http://old.fixture:29998";
  const requests=[],suggestionRequests=[],launches=[],toasts=[],external=[];
  const listState={query:"",author:"all",source:"authors",sort:"published",data:{videos:[]},searchPage:false};
  globalThis.window={open:(...args)=>external.push(args),Capacitor:{Plugins:{FanHaoPlayer:{async playShortFeed(payload){launches.push(payload);return {serverBase:payload.baseUrl,snapshots:[]};}}}}};
  const context={getActiveUrl:()=>base,listState,showView(){},renderListShell(){},shortVideoToast:value=>toasts.push(value),
    api:{fetchCached(url,route,options){return new Promise((resolve,reject)=>requests.push({url,route,options,reject,
      resolve:(data,source="network")=>resolve(options?.withSource?{data,source}:data)}));},
      fetch(url,route,options){return new Promise((resolve,reject)=>suggestionRequests.push({url,route,options,resolve,reject}));}}
  };
  if (apiFactory) context.api = apiFactory(context.getActiveUrl);
  Object.assign(context,factory(context));Object.assign(context,createShortVideoNativeFeed(context));
  const search=createShortVideoSearch(context);
  Object.assign(context,search);
  return {context,listState,requests,suggestionRequests,launches,toasts,external,setBase:value=>{base=value;}};
}
const item=id=>({id,streamUrl:`/fixture/${id}.mp4`});
const flush=async()=>{for(let turn=0;turn<25;turn++)await Promise.resolve();};
async function obsoleteAuthorCannotLaunch() {
  const f=fixture(),opening=f.context.openShortVideoAuthor({secUid:"A"});
  f.context.applyListParams({source:"liked",query:"new"});
  assert.equal(f.requests[0].options.signal.aborted,true);
  f.requests[0].resolve({videos:[item("old")]});await opening;
  assert.equal(f.launches.length,0,"obsolete author lookup cannot launch a native player after a new scope");
}

async function sameAuthorReplacementOwnsItsRequest() {
  const cacheWrites = [], network = [], openings = [];
  const f = fixture(createShortVideoListController, getActiveUrl => createShortVideoApi({ getActiveUrl }));
  const originalIndexedDB = globalThis.indexedDB;
  const put = IDBObjectStore.prototype.put;
  globalThis.indexedDB = indexedDB;
  IDBObjectStore.prototype.put = function (entry, ...args) {
    if (entry.baseUrl === f.context.getActiveUrl() && entry.payload?.videos?.length) {
      cacheWrites.push({ route: entry.path, id: entry.payload.videos[0].id });
    }
    return put.call(this, entry, ...args);
  };
  f.setBase("http://author-reopen.fixture:29998");
  Object.assign(globalThis.window, { indexedDB, setTimeout, clearTimeout });
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (url, { signal }) => new Promise(resolve => network.push({ url, signal, resolve }));
  const waitForRequest = async (count) => {
    for (let turn = 0; network.length < count && turn < 100; turn++) {
      await new Promise(resolve => setImmediate(resolve));
    }
  };
  const respond = (read, id) => read.resolve(new Response(JSON.stringify({ videos: [item(id)], hasMore: true })));
  try {
    const author = { secUid: "same-author" };
    openings.push(f.context.openShortVideoAuthor(author));
    await waitForRequest(1);
    assert.equal(network.length, 1, "the first author open starts a physical request");

    openings.push(f.context.openShortVideoAuthor(author));
    await waitForRequest(2);
    assert.equal(network[0].signal.aborted, true, "replacement aborts the retired author request");
    assert.equal(network.length, 2, "same-author replacement must start its own request while the retired fetch is held");
    assert.equal(network[1].signal.aborted, false);
    assert.equal(network[1].url, network[0].url, "this must exercise same-URL request ownership");
    assert.equal(new URL(network[1].url).searchParams.get("refresh"), "1");

    respond(network[1], "current-author-item");
    assert.equal(await openings[1], true);
    assert.deepEqual(f.launches.map(value => value.startId), ["current-author-item"]);
    assert.equal(f.launches[0].openAuthorPanel, true);
    assert.equal(cacheWrites.length, 1);
    const canonical = new URL(cacheWrites[0].route, f.context.getActiveUrl());
    assert.equal(canonical.searchParams.get("author"), author.secUid);
    assert.equal(canonical.searchParams.has("refresh"), false);

    // Even a valid reply arriving after abort cannot publish or relaunch.
    respond(network[0], "retired-author-item");
    assert.equal(await openings[0], false);
    assert.deepEqual(f.launches.map(value => value.startId), ["current-author-item"]);
    assert.deepEqual(cacheWrites.map(write => write.id), ["current-author-item"]);
    assert.equal(f.toasts.length, 0);
  } finally {
    f.context.cancelShortVideoNativeOpen();
    for (const read of network) respond(read, "cleanup");
    await Promise.allSettled(openings);
    globalThis.fetch = originalFetch;
    IDBObjectStore.prototype.put = put;
    if (originalIndexedDB === undefined) delete globalThis.indexedDB;
    else globalThis.indexedDB = originalIndexedDB;
  }
}

try {
  await obsoleteAuthorCannotLaunch();cases++;
  await sameAuthorReplacementOwnsItsRequest();cases++;
  for(const action of ["server","leave","direct-video","new-author","scope-aba"]) {
    const f=fixture(),opening=f.context.openShortVideoAuthor({secUid:"A"});
    if(action==="server")f.setBase("http://new.fixture:29998");
    if(action==="leave") {
      const suggestion=f.context.fetchSearchSuggestions("leaving fixture");
      assert.equal(f.suggestionRequests.length,1,"actual search controller starts its controlled read");
      assert.equal(f.suggestionRequests[0].options.signal.aborted,false);
      f.context.cancelSearchSuggestions();
      f.context.cancelShortVideoNativeOpen();
      assert.equal(f.suggestionRequests[0].options.signal.aborted,true,"leaving aborts the actual suggestion controller");
      f.suggestionRequests[0].resolve({suggestions:[{query:"retired fixture"}]});
      assert.equal(await suggestion,null,"a cancelled suggestion reply remains retired even if transport completes");
    }
    if(action==="direct-video") {f.listState.data.videos=[item("B")];await f.context.openShortVideoFromList(f.listState.data.videos[0]);}
    if(action==="new-author")f.context.openShortVideoAuthor({secUid:"B"});
    if(action==="scope-aba") {f.context.applyListParams({source:"liked"});f.context.applyListParams({source:"authors"});}
    f.requests[0].resolve({videos:[item("old")]});assert.equal(await opening,false);
    assert.equal(f.launches.some(launch=>launch.startId==="old"),false);assert.equal(f.toasts.length,0);
    if(action==="new-author"){f.requests[1].resolve({videos:[item("B")]});await flush();assert.equal(f.launches[0].startId,"B");}
    cases++;
  }
  {
    const f=fixture(),opening=f.context.openShortVideoAuthor({secUid:"A"});
    f.requests[0].resolve({videos:[item("A")],hasMore:true});assert.equal(await opening,true);
    assert.equal(f.launches[0].baseUrl,"http://old.fixture:29998");
    assert.equal(new URL(f.launches[0].feedUrl).searchParams.get("author"),"A");
    assert.equal(f.launches[0].openAuthorPanel,true);cases++;
  }
  {
    const f = fixture();
    const opening = f.context.openShortVideoAuthor({ secUid: "offline-author", profileUrl: "https://fixture.invalid/author" });
    assert.equal(f.requests[0].options.withSource, true);
    f.requests[0].resolve({ videos: [], offline: true, stale: true, cacheState: "offline" }, "fallback");
    assert.equal(await opening, false);
    assert.deepEqual(f.external, [], "an offline empty page cannot authorize opening an external profile");
    assert.deepEqual(f.launches, []);
    assert.equal(f.toasts.length, 1, "the user gets feedback when the author list is unavailable");
    cases++;
  }
  for(const error of [false,true]) {
    const f=fixture(),opening=f.context.openShortVideoAuthor({secUid:"A",profileUrl:"https://fixture.invalid/author"});
    f.context.cancelShortVideoNativeOpen();
    if(error)f.requests[0].reject(new Error("late failure"));else f.requests[0].resolve({videos:[]});
    assert.equal(await opening,false);assert.equal(f.external.length,0);assert.equal(f.toasts.length,0);cases++;
  }
  {
    const f=fixture(),opening=f.context.openShortVideoAuthor({secUid:"A"});
    await f.context.openNativeShortVideoFeed(item("B"),{videos:[item("B")]});
    f.requests[0].resolve({videos:[item("A")]});assert.equal(await opening,false);
    assert.deepEqual(f.launches.map(value=>value.startId),["B"]);
    f.setBase("http://new.fixture:29998");
    assert.equal(await f.context.openNativeShortVideoFeed(item("old"),{videos:[item("old")],baseUrl:"http://old.fixture:29998"}),false);
    assert.equal(f.launches.length,1);cases++;
  }
} finally {globalThis.window=originalWindow;}
console.log(`Short video request lifecycle: ${cases} scenarios passed`);
