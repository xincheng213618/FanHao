import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { createVerifiedTempDir } from "./verified-temp-cleanup.mjs";
import { editCatalog } from "../src/modules/novels/server/catalog-editor.js";
import { chapterCandidates } from "../src/modules/novels/server/catalog-outline.js";
import { catalogRows, chapterLabel, formatChapterNumber, sourcePosition, editionPosition, readEditionChapter } from "../public/modules/novels/catalog-layout.js";
import { applyProofs } from "../public/modules/novels/proof-layout.js";
import { catalogCountText } from "../public/modules/novels/catalog-browser.js";
import { planBatch, report, runBatch, verifyCatalog } from "../tools/novel_catalog_batch.mjs";

const temp = createVerifiedTempDir("novel-catalog-check-");
try {
  const source = [
    ["正文", "前言。\n\n作者的话。"],
    ["正文 第一章 开篇", "甲".repeat(1200)],
    ["正文 第二章 春天", "本章已经删除！"],
    ["第2集 第一章 夏天", "柏".repeat(1200)],
    ["第2集 第一章 夏天", "柏".repeat(1200)],
    ["第2集 第二章 小街", "两行。\n\n秋天。"],
    ["第2集 第三话 归途", "第2集 第三话 归途"],
    ["第三话", "回到家。"],
    ["第3集 第一章 灯火", Array.from({ length: 16 }, (_, i) => String(i%8).repeat(260)).join("\n\n")],
    ["第3集 第二章 雪夜", "大雪。"],
    ["第3集 第三章 日出", "初晴。"]
  ].map(([title,content],i) => ({id:"c"+i,index:i+1,title,content,charCount:content.length}));
  let reads=0, edits=0;
  const book = { id:"test", sourceRealm:"test", catalogRevision:"rev", title:"海岸" };
  const options = {
    book, chapters:source, model:"test", read:c=>c.content, progress:()=>{}, fail:m=>{throw Error(m);},
    cacheDir:path.join(temp.tempDir,"cache"),
    async request(_, body) {
      const input=JSON.parse(body.messages.at(-1).content);
      let value;
      if (input.chapters) {
        value={chapters:input.chapters.map(({id})=>({id,names:["海边的"+["松林","旧船","渔网","晨光","晚霞","海鸥","小路","灯塔"][id-1]]}))};
      } else if (input.volumes) {
        edits++;
        value={volumes:input.volumes.map(({id})=>({id,names:["远航"+["甲","乙","丙"][id-1]]}))};
      } else if(input.paragraphs){
        reads++;
        if(input.structured && input.required.length > 1) value={sections:[]};
        else if(body.messages[0].content.includes("这一个片段")) value={event:"本段事件"};
        else value={ sections:[{start:input.paragraphs[0][0],event:"片头"}] };
      }else if(input.events){
        edits++;
        value={volume:"海滨"+input.sourceStart,titles:input.events.map((_,j)=>"船票"+input.sourceStart+"-"+j)};
      }else{
        edits++;
        value={volumes:[{title:"海滨"+input.sections[0].start,chapters:input.sections.map(({start})=>({start,title:"船票"+start}))}]};
      }
      return {choices:[{message:{content:JSON.stringify(value)}}]};
    }
  };
  const catalog=await editCatalog(options);
  assert.equal(reads,0);
  assert.equal(edits,1);
  assert.equal(catalog.origin,"source");
  assert.deepEqual(catalog.chapters.filter(c=>c.number).map(c=>c.title),["开篇","春天","夏天","小街","归途","灯火","雪夜","日出"]);
  assert.equal(catalog.chapters.find(c=>c.volumeIndex===2).volumeOrigin, "ai");
  assert.equal(catalog.chapters.find(c=>c.volumeIndex===2).displayNumber,"第一章");
  assert.equal(catalog.chapters.filter(c=>c.missing).length,1);
  assert.equal(catalog.chapters.filter(c=>c.volumeIndex).length,3);
  assert.equal(catalog.repeats.length,2);
  const checked=await verifyCatalog(book,catalog,async p=>p.includes("/catalog?")?{chapters:source}:{chapter:source[Number(/chapters\/(\d+)/.exec(p)[1])-1]});
  assert.equal(checked.repeatedParagraphs,9);
  for(const row of catalog.chapters){
    const ch=await readEditionChapter(catalog,row,b=>source[b.index-1]);
    for(const ratio of [0,.32,.8,1]){
      const point=sourcePosition(ch,ratio);
      const mapped=editionPosition(catalog,point.id,point.ratio);
      assert.equal(mapped.row.index,row.index);
      assert(Math.abs(mapped.ratio-ratio)<.0001);
    }
  }
  const rows=catalogRows(source);
  assert.equal(rows[3].volume.label,"第2集");
  assert.equal(rows[3].number,"第一章");
  assert.equal(rows[3].name,"夏天");
  assert.equal(catalogRows(source,catalog)[0].volume.title,"作品相关");

  const imported = pairs => pairs.map(([title,content],i) => ({id:"s"+i,index:i+1,title,content,charCount:content.length}));
  const doubled = imported([["第一章","第一章"],["第一章","蓝天。"],["第二章","第二章"],["第三章 归家","门开了。"]]);
  const collapsed = await editCatalog({...options, chapters:doubled,cacheDir:undefined});
  assert.deepEqual(collapsed.chapters.map(c=>c.title),["海边的松林","","归家"]);
  assert.equal(collapsed.chapters[1].missing,true);
  const nested=imported([["第三十章 归舟","第三十章 归舟"],["第一节 码头","船来了。"],["第二节 返航","浪花。"],["第三十一章 晴空","天亮。"]]);
  const sectionsPlan=await editCatalog({...options,chapters:nested,cacheDir:undefined});
  assert.deepEqual(sectionsPlan.chapters.map(c=>c.displayNumber),["第一节","第二节","第三十一章"]);
  assert.equal(sectionsPlan.chapters[0].volumeLabel,"第三十章");
  assert.equal(sectionsPlan.chapters[0].volume,"归舟");
  assert.equal(sectionsPlan.chapters[2].volume,"正文卷");
  await verifyCatalog(book,sectionsPlan,async p=>p.includes("/catalog?")?{chapters:nested}:{chapter:nested[Number(/chapters\/(\d+)/.exec(p)[1])-1]});
  assert.deepEqual(collapsed.omit,[1]);
  await verifyCatalog(book,collapsed,async p=>p.includes("/catalog?")?{chapters:doubled}:{chapter:doubled[Number(/chapters\/(\d+)/.exec(p)[1])-1]});
  let titleTries=0;
  const singleRetry=await editCatalog({...options,chapters:imported([["第49章","雨敲在老车站的窗上。"]]),cacheDir:undefined,async request(_,body){
    titleTries++;
    const input=JSON.parse(body.messages.at(-1).content);
    const result=input.chapters?{chapters:[{id:49,names:["错误的位置"]}]}:{names:["正文","老车站的雨"]};
    return {choices:[{message:{content:JSON.stringify(result)}}]};
  }});
  assert.equal(titleTries,4);
  assert.equal(singleRetry.chapters[0].displayNumber,"第四十九章");
  assert.equal(singleRetry.chapters[0].title,"老车站的雨");
  const bound = imported([["正文",["第一章 雨天","第二章 晴空","第三章 渡口"].map(s=>"【第一卷：归途】 "+s+"\n\n"+"海浪。".repeat(130)).join("\n\n")]]);
  const kept = await editCatalog({...options, chapters:bound, cacheDir:undefined, request:async()=>{throw Error("原书标题不应重写")}});
  assert.deepEqual(kept.chapters.map(c=>c.title),["雨天","晴空","渡口"]);
  assert.equal(kept.chapters[0].volume,"归途");
  const stars = imported([["正文 第1部分",["一","二","四十四","四","五","六","七","八"].map((s,i)=>
    (i===4?"——":"\n\n")+"☆、第"+s+"章 雨天\n\n"+"海浪。".repeat(130)).join("")]]);
  const misprint = await editCatalog({...options,chapters:stars,cacheDir:undefined});
  assert.deepEqual(misprint.chapters.map(c=>c.displayNumber),["第一章","第二章","第四十四章","第四章","第五章","第六章","第七章","第八章"]);
  assert.equal(misprint.sources[0].cuts.length,1);
  await verifyCatalog(book,misprint,async p=>p.includes("/catalog?")?{chapters:stars}:{chapter:stars[0]});
  const late = imported([["正文 1","一阵海风。".repeat(1600)],["正文 2","汽车到站。".repeat(1500)],["尾声","数年后。"]]);
  const combinedBook = await editCatalog({...options,chapters:late,cacheDir:undefined});
  assert(combinedBook.chapters[0].title.startsWith("船票"));
  assert.equal(combinedBook.chapters.at(-1).title,"尾声");
  await verifyCatalog(book,combinedBook,async p=>p.includes("/catalog?")?{chapters:late}:{chapter:late[Number(/chapters\/(\d+)/.exec(p)[1])-1]});
  const proseTail = imported([["正文 人物设定","三位船员。"],["正文 天黑了。","海边。".repeat(620)],["正文 天亮了。","靠岸。".repeat(700)]]);
  const tailPlan = await editCatalog({...options,chapters:proseTail,cacheDir:undefined});
  assert.equal(tailPlan.chapters[0].extra,true);
  assert.equal(tailPlan.chapters[0].title,"正文 人物设定");
  assert(tailPlan.chapters[1].title.startsWith("船票"));
  await verifyCatalog(book,tailPlan,async p=>p.includes("/catalog?")?{chapters:proseTail}:{chapter:proseTail[Number(/chapters\/(\d+)/.exec(p)[1])-1]});
  const inText = imported([["正文",["一 到站","二 上船","三 归来"].map(s=>s+"\n\n"+"帆".repeat(500)).join("\n\n")]]);
  const inTextPlan = await editCatalog({...options,chapters:inText,cacheDir:undefined});
  assert.deepEqual(inTextPlan.chapters.map(c=>c.displayNumber),["第一章","第二章","第三章"]);
  assert.deepEqual(inTextPlan.chapters.map(c=>c.title),["到站","上船","归来"]);
  const packets = imported([["正文",["01-03","04-05","06"].map(s=>"海岸（第二部）（"+s+"）\n\n"+"舟".repeat(700)).join("\n\n")]]);
  const grouped = await editCatalog({...options,chapters:packets,cacheDir:undefined});
  assert.deepEqual(grouped.chapters.map(c=>c.displayNumber),["第一至三章","第四至五章","第六章"]);
  assert.equal(grouped.chapters[0].volumeLabel,"第二部");
  assert.equal(formatChapterNumber(chapterLabel({title:"（中）"})[0]),"中篇");
  await verifyCatalog(book,grouped,async p=>p.includes("/catalog?")?{chapters:packets}:{chapter:packets[0]});
  const mixedVolumes = imported([
    ["第一卷 远航","第一卷 远航"], ["第一章 故人","海风。"], ["第二章 旧梦","码头。"],
    ["第二卷","第二卷"], ["第一章 故人","重逢。"], ["第二章","回家。"]
  ]);
  const named = await editCatalog({...options, chapters:mixedVolumes, cacheDir:undefined, async request(_,body) {
    const {volumes,chapters} = JSON.parse(body.messages.at(-1).content);
    if (chapters) {
      assert.deepEqual(chapters,[{id:4,text:"回家。"}]);
      return {choices:[{message:{content:JSON.stringify({chapters:[
        {id:1,names:["不能改原题"]},{id:4,names:["故人","归途的车票"]}
      ]})}}]};
    }
    assert.deepEqual(volumes.map(v=>v.id), [2]);
    return {choices:[{message:{content:JSON.stringify({volumes:[
      {id:1,names:["不应采用"]},{id:2,names:["远航","归来之日"]}
    ]})}}]};
  }});
  assert.deepEqual(named.chapters.map(x=>x.title), ["故人","旧梦","故人","归途的车票"]);
  assert.equal(named.chapters[3].titleOrigin,"ai");
  assert.equal(named.chapters[3].sourceTitle,"第二章");
  assert.deepEqual(named.chapters.map(x=>x.displayNumber),["第一章","第二章","第一章","第二章"]);
  assert.deepEqual(named.chapters.filter(x=>x.volumeIndex).map(x=>x.volume), ["远航","归来之日"]);
  const volumes = await editCatalog({...options, chapters:imported([
    ["第一部 远航 【内容简介】","起航。"], ["第一部 远航 第一幕","海面。"], ["第一部 远航 第二幕","星光。"],
    ["第二部 归来 第一章 港湾","浪花。"], ["第二部 归来 第二章 故人","重逢。"]
  ])});
  assert.deepEqual(volumes.chapters.filter(x=>x.volumeIndex).map(x=>x.volume), ["远航","归来"]);
  assert.deepEqual(volumes.chapters.map(x=>x.title), ["【内容简介】","海边的旧船","海边的渔网","港湾","故人"]);
  assert.equal(volumes.chapters[0].extra,true);
  assert.equal(volumes.chapters[1].displayNumber,"第一幕");
  const index = await editCatalog({...options, chapters:imported([
    ["第一章 春 第二章 夏 第三章 秋","第一章 春 第二章 夏 第三章 秋"],
    ["第一章 春","花开。"], ["正文 第2部分","柳绿。"], ["第二章 夏","虫鸣。"],
    ["第一节放学以后，孩子们回家了。","雨还没停。"], ["第三章 秋","叶落。"]
  ])});
  assert.deepEqual(index.chapters.map(x=>x.title), ["卷前资料","春","夏","秋"]);
  assert.equal(index.sources[4].restoreTitle,true);
  const offline = await editCatalog({...options, chapters:mixedVolumes, cacheDir:undefined,model:null,
    loadModel:()=>{throw Object.assign(new Error("offline"),{display:true});}});
  assert.equal(offline.origin,"source");
  assert.equal(offline.chapters[0].volume,"远航");
  const embedded = imported([["正文 1","第一章 雨夜他推开门。\n\n街上很冷。"],["正文 2","第二章 重逢车开了。\n\n他们挥手。"]]);
  let attempts = 0;
  const found = await editCatalog({...options, chapters:embedded, cacheDir:undefined, async request(_,body) {
    const {candidates} = JSON.parse(body.messages.at(-1).content);
    assert.deepEqual(candidates.map(c=>c.line),[1,3]);
    const headings = [{line:1,quote:attempts++ ? "第一章 雨夜" : "第一章 编的名字"}, {line:3,quote:"第二章 重逢"}];
    return {choices:[{message:{content:JSON.stringify({headings})}}]};
  }});
  assert.equal(attempts,2);
  assert.equal(found.origin,"source");
  assert.deepEqual(found.chapters.map(x=>x.title),["雨夜","重逢"]);
  const rawNumbers = imported([["正文","（一）\n\n天晴了。\n\n（二）\n\n雨停了。"],["第八章","船回来了。"]]);
  const numberedOnly = await editCatalog({...options,chapters:rawNumbers,cacheDir:undefined});
  assert.deepEqual(numberedOnly.chapters.map(x=>x.displayNumber),["第一章","第二章","第八章"]);
  assert.deepEqual(numberedOnly.chapters.map(x=>x.sourceTitle),["（一）","（二）","第八章"]);
  assert.deepEqual(numberedOnly.chapters.map(x=>x.title),["海边的松林","海边的旧船","海边的渔网"]);
  assert.equal((await readEditionChapter(numberedOnly,numberedOnly.chapters[2],s=>rawNumbers[s.index-1])).title,"第八章 海边的渔网");
  await verifyCatalog(book,numberedOnly,async p=>p.includes("/catalog?")?{chapters:rawNumbers}:{chapter:rawNumbers[Number(/chapters\/(\d+)/.exec(p)[1])-1]});
  assert.deepEqual(["（０１）","（一）","第001章","一、","1.","一"].map(formatChapterNumber),Array(6).fill("第一章"));
  assert.deepEqual(chapterLabel({title:"正文 十二、旧雨"}),["十二、","旧雨"]);
  assert.deepEqual(chapterLabel({title:"正文 【海岸】03"}),["03",""]);
  assert.deepEqual(chapterLabel({title:"第３章、重逢"}),["第３章","重逢"]);
  assert.equal(formatChapterNumber("第1010章"),"第一千零一十章");
  const joined = imported([["正文", Array.from({length: 9}, (_, i) =>
    (i === 8 ? "９" : "（" + (i+1) + "）") + "雨".repeat(400)).join("")]]);
  const inline = await editCatalog({...options, chapters:joined});
  assert.equal(inline.chapters.length,8);
  assert.equal(inline.sources[0].cuts.length,7);
  const inlineText = await Promise.all(inline.chapters.map(row=>readEditionChapter(inline,row,()=>joined[0])));
  assert.equal(inlineText.map(x=>x.content).join(""),joined[0].content);
  await verifyCatalog(book,inline,async p=>p.includes("/catalog?")?{chapters:joined}:{chapter:joined[0]});
  const anthology = imported([["正文",Array.from({length:8},(_,i)=>
    "风".repeat(1600)+"("+(i+1)+")海边\n\n晴。").join("")],["第一章 渡轮","船".repeat(26000)]]);
  const opening = await editCatalog({...options,chapters:anthology,cacheDir:undefined});
  assert.equal(opening.sources[0].cuts.length,8);
  assert.equal(opening.chapters.at(-1).title,"渡轮");
  await verifyCatalog(book,opening,async p=>p.includes("/catalog?")?{chapters:anthology}:{chapter:anthology[Number(/chapters\/(\d+)/.exec(p)[1])-1]});
  const pasted = imported([["正文","海岸——第一章 远行\n\n港口。海岸——第二章 初见\n\n渡船。海岸——第三章 灯塔\n\n归航。"]]);
  const anchored = await editCatalog({...options, chapters:pasted});
  assert.deepEqual(anchored.chapters.map(c=>c.title),["远行","初见","灯塔"]);
  const second = await readEditionChapter(anchored,anchored.chapters[1],()=>pasted[0]);
  assert.equal(second.content,"渡船。");
  await verifyCatalog(book, anchored, async p => p.includes("/catalog?") ? { chapters:pasted } : { chapter:pasted[0] });
  const mark = sourcePosition(second, .5);
  assert.equal(editionPosition(anchored,mark.id,mark.ratio).row.index,2);

  const sourcePath = path.join(temp.tempDir, "海岸.txt");
  const printedBook = { ...book, sourceRoot:temp.tempDir, sourcePath };
  const first = "海岸——第一章 远行";
  const middle = "海岸——第二章港口的灯";
  const last = "海岸——第三章潮声";
  const sentence = "即使码头已经关闭，仍有一名船员站在桥边。";
  const openingText = "清晨。".repeat(40);
  const raw = [first,openingText,middle,sentence,last + "“回家吧。”她说。海面上吹过一阵风。"].join("\r\n\t\r\n\t");
  await fs.writeFile(sourcePath, raw);
  const joinedBook = imported([["正文",first + "\n\n" + openingText + middle + sentence + "\n\n" + raw.slice(raw.indexOf(last))]]);
  let queries = 0;
  const resolve = { ...options, book:printedBook, chapters:joinedBook, cacheDir:undefined,
    async request(_, body) {
      const {candidates} = JSON.parse(body.messages.at(-1).content);
      assert.equal(candidates.length,1);
      assert(candidates[0].text.startsWith("第三章潮声"));
      queries++;
      return {choices:[{message:{content:JSON.stringify({headings:[{id:1,quote:"第三章潮声"}]})}}]};
    } };
  const exact = await editCatalog(resolve);
  assert.equal(queries,1);
  assert.deepEqual(exact.chapters.map(r=>r.title),["远行","港口的灯","潮声"]);
  assert.equal(exact.chapters[1].headingPrefix,middle);
  assert.equal((await readEditionChapter(exact,exact.chapters[1],()=>joinedBook[0])).content,sentence);
  assert((await readEditionChapter(exact,exact.chapters[2],()=>joinedBook[0])).content.startsWith("“回家吧。”"));
  await verifyCatalog(printedBook,exact,async p=>p.includes("/catalog?")?{chapters:joinedBook}:{chapter:joinedBook[0]});
  const again = await editCatalog({...resolve, previous:exact});
  assert.equal(queries,1);
  assert.deepEqual(again.chapters,exact.chapters);
  await fs.writeFile(sourcePath, raw + "另一个版本。");
  const uncertain = await editCatalog({...resolve, model:null,loadModel(){throw Object.assign(Error(),{ display:true });}});
  assert.equal(uncertain.chapters[1].titlePending,true);
  assert.equal(uncertain.chapters[1].title,"");
  assert.equal((await readEditionChapter(uncertain,uncertain.chapters[1],()=>joinedBook[0])).content,middle+sentence);

  const footer = "所有跟帖：（主帖帖主有权删除不文明回复，拉黑不受欢迎的用户）";
  const stamp = "2021年6月14日发表于第一会所";
  const forumSource = imported([
    ["第一章 归乡",["清晨。","【待续】",footer,"【海岸】第二章 风起",stamp,"**************关于这一章的说明。","**************"].join("\n\n")],
    ["第二章 风起",["天黑了。","【未完待续】",footer,stamp,"这一晚我没睡好。","灯塔上的光。".repeat(60),"(全文完)"+footer].join("\n\n")]
  ]);
  const serial = forumSource.map(c=>c.title+"\n"+c.content).join("\n");
  const forumOpts = {...options,book:printedBook,chapters:forumSource,cacheDir:undefined};
  await fs.writeFile(sourcePath,"【海岸】（1-3完结）\n作者：甲\n"+serial);
  const serialPlan = await editCatalog(forumOpts);
  assert.equal(catalogCountText(forumSource,serialPlan),"3 章 · 1 篇附文");
  assert.deepEqual(serialPlan.chapters.map(r=>r.title),["归乡","第二章前言","风起","海边的晨光"]);
  assert.equal(serialPlan.chapters.at(-1).inferredNumber,true);
  assert.equal(serialPlan.chapters.at(-1).titleOrigin,"ai");
  assert.equal(serialPlan.chapters.at(-1).displayNumber,"第三章");
  const readForum = r=>readEditionChapter(serialPlan,r,s=>forumSource[s.index-1]);
  const [start, note, middlePost, finalPost] = await Promise.all(serialPlan.chapters.map(readForum));
  assert.equal(start.content,"清晨。");
  assert.equal(note.content,"关于这一章的说明。");
  assert.equal(middlePost.content,"天黑了。");
  assert(finalPost.content.startsWith("这一晚我没睡好。"));
  assert(finalPost.content.endsWith("(全文完)"));
  assert(!finalPost.content.includes(footer));
  const oldProof = {chapterId:forumSource[1].id,size:7,joins:[],changes:[[4,"这一晚我没睡着。"]]};
  assert.deepEqual(applyProofs(middlePost,[oldProof]),["天黑了。"]);
  assert.deepEqual(applyProofs(finalPost,[oldProof]),["这一晚我没睡着。","灯塔上的光。".repeat(60),"(全文完)"]);
  await verifyCatalog(printedBook,serialPlan,async p=>p.includes("/catalog?")?{chapters:forumSource}
    :{chapter:forumSource[Number(/chapters\/(\d+)/.exec(p)[1])-1]});
  const finalPosition = sourcePosition(finalPost,0);
  assert.equal(editionPosition(serialPlan,finalPosition.id,finalPosition.ratio).row.index,4);
  for (const mismatch of ["【海岸】（1-4完结）\n"+serial,"【海岸】（1-3完结）\n"+serial+"另一版"]) {
    await fs.writeFile(sourcePath,mismatch);
    const kept = await editCatalog(forumOpts);
    assert.equal(kept.chapters.length,2);
    assert.deepEqual(kept.omit,[]);
  }

  const scenes = Array.from({length: 40}, (_, i) => ({ start: i+1, event: "场景" + i }));
  const paragraphs = scenes.map(() => "路".repeat(250));
  const combined = chapterCandidates(scenes, paragraphs, new Map([[1, "第一章"], [20, "第二章"]]), {});
  assert.deepEqual(combined.map(x => x.start), [1, 20]);
  const unstructured = chapterCandidates(scenes, paragraphs, new Map([[1, "开篇"]]), {});
  assert(unstructured.length > 1 && unstructured.length < 7);
  assert(unstructured.every(x => scenes.some(s => s.start === x.start)));
  const prose = [
    ["第一章 教室", "刚开学。"], ["第一节课，同学们在等老师。", "窗外蝉声阵阵。"],
    ["二、先读书。", "二、先读书。"], ["后记：这一年过得很快。", "（全文完）"]
  ].map(([title,content], i) => ({id: "p"+i, index:i+1, title, content, charCount:content.length}));
  const restored = await editCatalog({...options, chapters:prose, cacheDir:undefined});
  assert.deepEqual(restored.sources.filter(s => s.restoreTitle).map(s => s.index), [2, 4]);
  const text = await readEditionChapter(restored, restored.chapters[0], s => prose[s.index-1]);
  assert.equal(text.content, ["刚开学。", "第一节课，同学们在等老师。", "窗外蝉声阵阵。", "二、先读书。"].join("\n\n"));
  await verifyCatalog(book, restored, async p=>p.includes("/catalog?") ? {chapters:prose}
    : {chapter:prose[Number(/chapters\/(\d+)/.exec(p)[1])-1]});
  const posted = [
    ["第一章", "教室的门打开了。\n\n铃声响起。"], ["2022.7.2发表于论坛", "2022.7.2发表于论坛"],
    ["第二章", "下课了。"], ["全文完", "全文完"]
  ].map(([title, content], i) => ({id:"p"+i, index:i+1, title, content, charCount:content.length}));
  const published = await editCatalog({...options, chapters:posted, cacheDir:undefined});
  assert.deepEqual(published.chapters.map(ch => [ch.number, ch.displayNumber, ch.title]), [[1,"第一章","海边的松林"], [2,"第二章","海边的旧船"]]);
  assert.deepEqual(published.omit, [3]);
  assert.equal((await readEditionChapter(published, published.chapters[1], s => posted[s.index-1])).content, "下课了。\n\n全文完");

  const books = ["A","B","C"].map(id=>({...book,id,category:"[A]",title:id,chapterCount:source.length,charCount:5000}));
  const planned = await planBatch("[A]",async p=>{
    const start=Number(new URL(p,"http://test").searchParams.get("offset"));
    return {books:books.slice(start,start+2),total:books.length};
  });
  const launched=[];
  let active, busy=false, pause=true;
  const mock = async (p,body)=>{
    const id=p.split("/")[3].split("?")[0];
    if(p.includes("?catalog=0")) return {book:books.find(b=>b.id===id)};
    if(p.includes("/catalog?")) return {chapters:source};
    if(p.includes("/chapters/")) return {chapter:source[Number(/chapters\/(\d+)/.exec(p)[1])-1]};
    if(body){
      assert.equal(busy,false,"concurrent model calls");
      assert.equal(body.scope,"catalog");
      busy=true;active=id;launched.push(id);
      return {job:{running:true,id,scope:"catalog"}};
    }
    if(active!==id) return {guide:null};
    busy=false;
    if(id==="B"&&pause) {active=undefined;return {job:{id,running:false,error:"bad",message:"paused"}};}
    return {job:{id,running:false},guide:{catalog}};
  };
  const save = async p=>{p.updated=new Date().toISOString();};
  await assert.rejects(runBatch(planned,save,mock,async()=>{}),/paused/);
  assert.deepEqual(planned.items.map(i=>i.state),["done","paused","pending"]);
  pause=false;
  await runBatch(planned,save,mock,async()=>{});
  assert.deepEqual(launched,["A","B","B","C"]);
  assert(report(planned).includes("3 / 3"));
  const single = () => ({category:"[A]", items:[{...books[0],state:"pending"}]});
  const recovered = single(), waits=[];
  let submitted=0, polls=0, readsFailed=0;
  const temporary = () => Object.assign(new Error("temporary"), {status:503});
  await runBatch(recovered,save,async (p,body)=>{
    if(body) {
      submitted++;
      await mock(p,body);
      throw temporary();
    }
    if(submitted && p.includes("/guide?")) {
      if(++polls===1) throw temporary();
      if(polls===2) return {job:{id:"A",scope:"catalog",running:true}};
    }
    if(p.includes("/chapters/") && readsFailed++===0) throw temporary();
    return mock(p,body);
  },async ms=>{waits.push(ms);});
  assert.equal(submitted,1);
  assert.equal(recovered.items[0].state,"done");
  assert.deepEqual(waits,[1000,10000,1000]);
  let readAttempts=0;
  await assert.rejects(runBatch(single(),save,async()=>{readAttempts++;throw temporary();},async()=>{}),/temporary/);
  assert.equal(readAttempts,3);
  await assert.rejects(runBatch(single(),save,async()=>{throw Object.assign(new Error("stale"),{status:409});},
    async()=>assert.fail("must not retry changed books")),/stale/);
  for (const mode of ["recover","cancel","changed","exhausted"]) {
    const plan=single();
    let starts=0, interrupted=false;
    const launch=()=>runBatch(plan,save,async(p,body)=>{
      if (p.endsWith("?catalog=0") && interrupted && mode==="changed") return {book:{...books[0],catalogRevision:"changed"}};
      if (body) return {job:{scope:"catalog",id:String(++starts),running:true}};
      if (!p.includes("/guide?")) return mock(p,body);
      if (!starts) return {job:null};
      const job={id:String(starts),scope:"catalog",running:false};
      if (starts===2 && mode==="recover") return {job,guide:{catalog}};
      interrupted=true;
      return {job:{...job,cancelled:mode==="cancel",error:"导读进程意外退出，请重试。"}};
    },async()=>{});
    if (mode==="recover") {
      await launch();
      assert.equal(plan.items[0].state,"done");
    } else {
      await assert.rejects(launch(),/任务已停止|书目已变化|进程意外退出/);
      assert.equal(plan.items[0].state,"paused");
    }
    assert.equal(starts,{recover:2,cancel:1,changed:1,exhausted:3}[mode]);
  }
  for(const problem of ["source","title"]) {
    const broken=structuredClone(catalog);
    const row=broken.chapters.find(row=>!row.extra && row.source>0);
    if(problem==="source") row.source--;
    else row.title="改写";
    await assert.rejects(verifyCatalog(book,broken,mock),/跳转位置|原书章名/);
  }
  console.log("PASS series, missing and duplicate material, reading fallback, round trips, paged plan, serial queue and resume");
} finally {
  temp.cleanup();
}
