import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { buildGalleryOwnershipDoubles, extractPlaybackRequestMethods } from './fixtures/native-gallery-ownership-harness.mjs';

// Execute real Activity gallery binding/play/timer/frame methods and complete
// FeedPlayback, not a real RecyclerView, SurfaceFlinger or codec. No device/network.
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const native=path.join(root,'android-client/android/app/src/main/java/local/fanhao/library');
const activity=fs.readFileSync(path.join(native,'NativeShortVideoActivity.java'),'utf8').replace(/\r\n/g,'\n');
const temp=fs.mkdtempSync(path.join(os.tmpdir(),'fanhao-gallery-ownership-'));
const javaHome=process.env.JAVA_HOME||'C:/Program Files/Android/openjdk/jdk-21.0.8';
const exe=name=>fs.existsSync(path.join(javaHome,'bin',`${name}.exe`))?path.join(javaHome,'bin',`${name}.exe`):name;
const extract=source=>({...Object.fromEntries(['playAt','playGallerySegment','stopGallerySegmentPlayback','startActivePlaybackIfVisible','bindGallery','scheduleGalleryAutoAdvance','cancelGalleryAutoAdvance','showGalleryBitmap','isBoundGallery','isGalleryImageReady','scheduleGalleryAutoAdvanceAfter'].map(name=>{
  const value=source.match(new RegExp(`  private (?:void|boolean) ${name}\\([^)]*\\) \\{[\\s\\S]*?\\n  \\}`))?.[0];assert(value,`missing production method: ${name}`);return [name,value];
})),...extractPlaybackRequestMethods(source)});
const firstFrame=activity.match(/      public void onRenderedFirstFrame\(\) \{\n        int liveIndex = playerIndex\(preparedPlayer\);[\s\S]*?\n      \}/)?.[0];
assert(firstFrame,'actual first-frame callback missing');
const verifier=fs.readFileSync(path.join(root,'tests/verify_native_short_video_playback.mjs'),'utf8');
const shared=()=>vm.runInNewContext(verifier.slice(verifier.indexOf('const doubles = '),verifier.indexOf('\ntry {'))+'\ndoubles');
function compile(name,methods,frame){
  const folder=path.join(temp,name),doubles=buildGalleryOwnershipDoubles(shared(),methods,frame),sources=[];
  for(const [file,source] of Object.entries(doubles)){const target=path.join(folder,file);fs.mkdirSync(path.dirname(target),{recursive:true});fs.writeFileSync(target,source);sources.push(target);}
  sources.push(path.join(native,'NativeShortVideoFeedPlayback.java'));
  const result=spawnSync(exe('javac'),['-encoding','UTF-8','-d',folder,...sources],{encoding:'utf8',timeout:30000});assert.equal(result.status,0,`compile ${name}:\n${result.stderr}`);return folder;
}
function run(folder,name='all'){return spawnSync(exe('java'),['-cp',folder,'local.fanhao.library.SurfaceCoverProbe',name],{encoding:'utf8',timeout:10000});}
try{
  const methods=extract(activity),current=compile('current',methods,firstFrame),passed=run(current);assert.equal(passed.status,0,passed.stderr);process.stdout.write(passed.stdout);
}finally{
  const resolved=fs.realpathSync(temp);assert.equal(path.dirname(resolved),fs.realpathSync(os.tmpdir()));assert(path.basename(resolved).startsWith('fanhao-gallery-ownership-'));
  const clean=spawnSync('powershell.exe',['-NoProfile','-Command',`Remove-Item -LiteralPath '${resolved.replace(/'/g,"''")}' -Recurse -Force`],{encoding:'utf8',timeout:10000});assert.equal(clean.status,0,clean.stderr);
}
