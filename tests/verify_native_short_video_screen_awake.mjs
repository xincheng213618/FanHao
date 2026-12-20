import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

// Execute the actual policy with an observable foreground stage and controlled
// monotonic clock/UI queue. No Android setting, device, service or media opens.
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),"..");
const source=fs.readFileSync(path.join(root,"android-client/android/app/src/main/java/local/fanhao/library/NativeShortVideoScreenAwake.java"),"utf8").replace(/\r\n/g,"\n");
const harness=`package local.fanhao.library;
import java.util.*;
public final class NativeScreenAwakeHarness {
 static int checks;static final List<String> errors=new ArrayList<>();
 static void require(boolean value,String why){if(!value)throw new AssertionError(why);}
 static void check(String name,Runnable test){checks++;try{test.run();}catch(Throwable error){errors.add(name+": "+error.getMessage());}}
 static final class Fixture implements NativeShortVideoScreenAwake.Host,NativeShortVideoScreenAwake.Scheduler {
  long now;int reads;boolean readThrows,screenOn;NativeShortVideoScreenAwake.State state;
  final List<Boolean> writes=new ArrayList<>();final LinkedHashMap<Runnable,Long> queue=new LinkedHashMap<>();
  final NativeShortVideoScreenAwake policy=new NativeShortVideoScreenAwake(this,this,()->now);
  public NativeShortVideoScreenAwake.State readState(){reads++;if(readThrows)throw new IllegalStateException("retired stage");return state;}
  public void setKeepScreenOn(boolean keep){screenOn=keep;writes.add(keep);}
  public void postDelayed(Runnable task,long delay){queue.put(task,now+delay);}
  public void removeCallbacks(Runnable task){queue.remove(task);}
  void state(String owner,boolean visible,boolean playing,boolean buffering,boolean image){state=new NativeShortVideoScreenAwake.State(owner,visible,playing,buffering,image);}
  void update(String owner,boolean visible,boolean playing,boolean buffering,boolean image){state(owner,visible,playing,buffering,image);policy.refresh();}
  void tick(long delta){now+=delta;for(int n=0;n<20;n++){Runnable next=null;for(Map.Entry<Runnable,Long> e:queue.entrySet())if(e.getValue()<=now){next=e.getKey();break;}if(next==null)return;queue.remove(next);next.run();}throw new AssertionError("immediate deadline loop");}
  Runnable pending(){require(queue.size()==1,"expected one owned deadline, found "+queue.size());return queue.keySet().iterator().next();}
  long due(){pending();return queue.values().iterator().next();}
  void keeping(boolean value,String why){require(screenOn==value,why);}
 }
 public static void main(String[]args){
  check("visible playing stage owns the view flag",()->{Fixture f=new Fixture();f.update("video:A",true,true,false,false);f.keeping(true,"active video failed to keep the screen on");require(f.writes.equals(List.of(true))&&f.queue.isEmpty(),"playing stage created polling or duplicate flags");});
  check("muted visual video is still active playback",()->{Fixture f=new Fixture();f.update("muted-video:A",true,true,false,false);f.keeping(true,"muted video lost visual playback ownership");});
  check("pause releases without waiting for a deadline",()->{Fixture f=new Fixture();f.update("video:A",true,true,false,false);f.update("video:A",true,false,false,false);f.keeping(false,"paused stage held the screen on");require(f.writes.equals(List.of(true,false)),"pause did not clear the owned view flag");});
  check("current gallery soundtrack can own the visible stage",()->{Fixture f=new Fixture();f.update("gallery:A:source",true,true,false,false);f.keeping(true,"audible gallery stage lost active ownership");f.update("gallery:A:source",true,false,false,false);f.keeping(false,"stopped soundtrack kept a static stage awake");});
  check("owned silent image timing keeps the visible stage awake",()->{Fixture f=new Fixture();f.update("image:A:1",true,false,false,true);f.keeping(true,"silent gallery timer lost visual ownership");f.update("image:A:1",true,false,false,false);f.keeping(false,"cancelled image clock held the screen on");});
  for(String hidden:List.of("background","search","comments","author","toolbar","departed"))check("visibility fence "+hidden,()->{Fixture f=new Fixture();f.update("A",true,true,false,true);f.update("A",false,true,true,true);f.keeping(false,"hidden stage retained screen ownership");require(f.queue.isEmpty(),"hidden stage retained a buffering deadline");});
  check("cached or prefetched playback has no current owner",()->{Fixture f=new Fixture();f.update(null,true,true,true,true);f.keeping(false,"unowned cached player kept the screen on");require(f.writes.isEmpty()&&f.queue.isEmpty(),"unowned player created resources");});
  check("fatal error or suppression is no longer playback",()->{Fixture f=new Fixture();f.update("A",true,false,true,false);f.update("A",true,false,false,false);f.keeping(false,"error/suppressed stage retained buffer ownership");require(f.queue.isEmpty(),"error retained a deadline");});
  check("continuous buffering has one fixed 12 second budget",()->{Fixture f=new Fixture();f.update("A",true,false,true,false);Runnable timer=f.pending();long due=f.due();f.tick(11999);f.update(new String("A"),true,false,true,false);require(f.pending()==timer&&f.due()==due,"repeat buffering refresh extended the fixed deadline");f.keeping(true,"legal buffering budget ended too early");f.tick(1);f.keeping(false,"buffering held the screen beyond 12 seconds");for(int i=0;i<100;i++)f.policy.refresh();f.keeping(false,"repeated refresh renewed an expired buffer budget");require(f.queue.isEmpty(),"expired buffer spun pending callbacks");});
  check("real playback grants a later buffering interval",()->{Fixture f=new Fixture();f.update("A",true,false,true,false);f.tick(12000);f.keeping(false,"buffering failed to expire");f.update("A",true,true,false,false);f.tick(500);f.update("A",true,false,true,false);f.keeping(true,"genuine playback did not permit a later stall budget");require(f.due()==24500,"next real playback stall has wrong bound");});
  check("non-playing ready and error transitions cannot renew a stall",()->{Fixture f=new Fixture();f.update("A",true,false,true,false);f.tick(12000);for(int i=0;i<20;i++){f.update("A",true,false,false,false);f.update("A",true,false,true,false);}f.keeping(false,"non-playing state bounce renewed an expired buffer budget");require(f.queue.isEmpty(),"non-playing state bounce created new stall timers");});
  check("hidden reentry cannot renew the same stalled source",()->{Fixture f=new Fixture();f.update("A",true,false,true,false);f.tick(12000);f.update(null,false,false,false,false);f.update("A",true,false,true,false);f.keeping(false,"visibility bounce renewed the same expired buffering owner");require(f.queue.isEmpty(),"hidden reentry created another same-source buffering deadline");});
  check("new explicit retry or new source gets its own budget",()->{Fixture f=new Fixture();f.update("A/retry1",true,false,true,false);f.tick(12000);f.keeping(false,"old retry failed to expire");f.update("A/retry2",true,false,true,false);f.keeping(true,"new explicit retry inherited the expired old deadline");require(f.due()==24000,"new source/retry budget was not owned separately");});
  check("late old timer cannot replace the current deadline",()->{Fixture f=new Fixture();f.update("A",true,false,true,false);Runnable old=f.pending();f.tick(1000);f.update("B",true,false,true,false);Runnable current=f.pending();int reads=f.reads;old.run();require(f.pending()==current&&f.reads==reads,"late old timer consumed the new source deadline");require(f.due()==13000,"old callback changed current source buffering budget");});
  check("deadline reads current state instead of captured playing intent",()->{Fixture f=new Fixture();f.update("A",true,false,true,false);f.state("B",false,true,true,true);f.tick(12000);f.keeping(false,"captured buffering callback kept a hidden/new stage awake");require(f.queue.isEmpty(),"hidden state kept a deadline");});
  check("retired state read releases the flag",()->{Fixture f=new Fixture();f.update("A",true,true,false,false);f.readThrows=true;f.policy.refresh();f.keeping(false,"retired owner exception retained the screen flag");});
  check("close releases and invalidates late queued work",()->{Fixture f=new Fixture();f.update("A",true,false,true,false);Runnable old=f.pending();f.policy.close();int reads=f.reads,writes=f.writes.size();f.policy.close();old.run();f.policy.refresh();f.keeping(false,"disposed policy kept the screen on");require(f.queue.isEmpty()&&f.reads==reads&&f.writes.size()==writes,"late callback read or rewrote a disposed owner");});
  check("repeated healthy refreshes only write actual flag changes",()->{Fixture f=new Fixture();for(int i=0;i<100;i++)f.update("A",true,true,false,false);require(f.writes.equals(List.of(true))&&f.queue.isEmpty(),"healthy callbacks created redundant flags or polling");f.policy.close();require(f.writes.equals(List.of(true,false)),"close did not release its exact view flag");});
  require(checks==23,"missing screen-awake cases: "+checks);if(!errors.isEmpty())throw new AssertionError(String.join("\\n",errors));System.out.println("native-short-video-screen-awake: "+checks+" actual policy/deadline/ownership cases passed");
 }
}`;
const temporary=fs.mkdtempSync(path.join(os.tmpdir(),"fanhao-native-screen-awake-"));
const javaHome=process.env.JAVA_HOME||"C:/Program Files/Android/openjdk/jdk-21.0.8",exe=name=>path.join(javaHome,"bin",name+".exe");
function run(label){const folder=path.join(temporary,label);fs.mkdirSync(folder,{recursive:true});const policy=path.join(folder,"NativeShortVideoScreenAwake.java"),test=path.join(folder,"NativeScreenAwakeHarness.java");fs.writeFileSync(policy,source);fs.writeFileSync(test,harness);const compiled=spawnSync(exe("javac"),["-encoding","UTF-8","-d",folder,policy,test],{encoding:"utf8",timeout:20000});assert.equal(compiled.status,0,compiled.stderr);return spawnSync(exe("java"),["-cp",folder,"local.fanhao.library.NativeScreenAwakeHarness"],{encoding:"utf8",timeout:12000});}
try{const result=run("current");assert.equal(result.status,0,result.stderr);process.stdout.write(result.stdout);
}finally{const target=fs.realpathSync(temporary),parent=fs.realpathSync(os.tmpdir());assert.equal(path.dirname(target),parent);assert(path.basename(target).startsWith("fanhao-native-screen-awake-"));fs.rmSync(target,{recursive:true,force:true});}
