import { catalogCountText } from "./catalog-browser.js";

import { element, button, renderBookGuide } from "./guide-view.js";

export function createBookGuide({ api, book, editSummary, canManage, onCatalog, getCatalog, onProofReview, onProofSaved, onSummarySaved, standalone = false, cover }) {
  const canGenerate = canManage && book.sourceRealm && book.catalogRevision && book.chapterCount > 0;
  let original = String(book.summary || "").trim();
  const intro = element("div", "novel-detail-intro");
  intro.setAttribute("role", "group");
  intro.setAttribute("aria-label", "作品简介");
  const text = element("p", "novel-intro-text", original || "暂无简介");
  const actions = element("div", "novel-intro-actions");
  const expand = button("展开", () => {
    const expanded = text.classList.toggle("is-expanded");
    expand.setAttribute("aria-expanded", String(expanded));
    expand.textContent = expanded ? "收起" : "展开";
  });
  expand.setAttribute("aria-expanded", "false");
  expand.hidden = true;
  actions.append(expand);
  intro.append(text, actions);

  function measureIntro() {
    if (!text.classList.contains("is-expanded")) expand.hidden = text.scrollHeight <= text.clientHeight + 1;
    actions.hidden = expand.hidden && !canGenerate;
  }
  if (typeof ResizeObserver === "function") {
    const observer = new ResizeObserver(() => {
      if (intro.isConnected) measureIntro();
      else observer.disconnect();
    });
    observer.observe(text);
  } else queueMicrotask(measureIntro);
  if (!canGenerate) return { intro, panel: null };

  // Older guides may still contain an unadopted draft. Never save it on page load.
  let draft = "", showingDraft = false, previousVersion = false;
  const switchIntro = button("", () => showIntro(!showingDraft));
  const adopt = button("编辑并采用", () => editSummary(draft));
  const generateIntro = button("生成简介", () => {
    const repeat = Boolean(saved?.summary);
    confirmTask(generateIntro, "summary", repeat ? "更新简介？" : "生成简介？", repeat ? "更新并采用" : "生成并采用",
      "本机模型将根据《" + book.title + "》的开篇生成简介，完成后自动保存到书库。",
      "可在作品主页查看上一版简介。正文、目录和剧情回顾保持不变。");
  });
  generateIntro.title = "用本机模型根据开篇生成一段简介";
  adopt.hidden = switchIntro.hidden = true;
  actions.append(switchIntro, adopt, generateIntro);
  function showIntro(useDraft) {
    showingDraft = useDraft;
    text.textContent = showingDraft ? draft : original || "暂无简介";
    text.classList.remove("is-expanded");
    expand.setAttribute("aria-expanded", "false");
    expand.textContent = "展开";
    switchIntro.hidden = !draft || (!original && showingDraft);
    switchIntro.textContent = previousVersion ? (showingDraft ? "返回当前简介" : "查看上一版")
      : showingDraft ? "查看原简介" : "查看生成稿";
    adopt.textContent = previousVersion ? "编辑并恢复" : "编辑并采用";
    adopt.hidden = !showingDraft;
    measureIntro();
  }

  const bookPath = `/api/novels/${encodeURIComponent(book.id)}`;
  const path = bookPath + "/guide";
  const snapshot = { sourceRealm: book.sourceRealm, catalogRevision: book.catalogRevision };
  const bookUrl = "/novels/" + encodeURIComponent(book.id);
  const panel = element("section", standalone ? "novel-guide" : "novel-guide-entry");
  const spoiler = element("span", "guide-spoiler", "含剧透");

  const generate = button(standalone ? "生成" : "生成剧情回顾", () => {
    const repeat = Boolean(saved?.updatedAt);
    confirmTask(generate, "full", repeat ? "更新剧情回顾？" : "生成剧情回顾？", repeat ? "确认更新" : "确认生成",
      "本机模型将通读《" + book.title + "》全书，整理故事线、逐章回顾、世界观与人物关系，并标注原文出处。",
      (repeat ? "完成后会替换原有导读。" : "") + "简介和目录保持不变。");
  }, "guide-generate");
  generate.title = "根据全书整理世界观、剧情回顾和人物";
  const cancel = button("停止", () => request("cancel"));
  const retry = button("刷新状态", () => request("status"));
  const status = element("div", "guide-status");
  status.setAttribute("role", "status");
  const result = element("div", "guide-result");
  const world = element("section", "guide-world");
  world.hidden = true;
  const chapterTotal = element("small", "", `全书 ${book.chapterCount.toLocaleString()} 章`);
  const feedback = element("div", "guide-feedback");
  const catalogTools = element("div", "novel-catalog-editor");
  const organize = button("整理目录", confirmCatalog);
  organize.title = "提取原书目录，统一章号，AI 补齐缺少的卷名和章名。找不到目录时才重新分章。";
  const replaceSource = Boolean(book.sourceRoot && /\.txt$/i.test(book.sourcePath) && !/^(upload|collector):/i.test(book.sourcePath));
  let proofCount = 0, proofComplete = false;
  function readingCount(edition) {
    const current = getCatalog?.() || { edition };
    if (current.edition?.chapters?.length || current.chapters?.length) {
      return catalogCountText(current.chapters || [], current.edition);
    }
    return book.chapterCount.toLocaleString() + " 章";
  }
  const proofButton = button("AI 精校", () => {
    if (proofComplete) {
      onProofReview?.(proofButton);
      return;
    }
    confirmTask(proofButton, "proofreadBook", "精校全书？", "开始精校",
      "本机 AI 将校对《" + book.title + "》的断行、错字和网页杂项。全书共 " + readingCount(saved?.catalog) + "。"
        + (proofCount ? "将从未完成处继续精校。" : ""),
      replaceSource ? "全书精校成功后，会另存一份原稿，再用精校版替换本地 TXT。中途停止或失败时，原文件保持不变。"
        : "精校前会备份原文，校完后可直接阅读精校稿。可随时停止、继续或对照原文。");
  }, "novel-secondary-button novel-detail-proof");
  proofButton.title = "备份原文并精校全书";
  for (const trigger of [generateIntro, generate, organize, proofButton]) trigger.setAttribute("aria-haspopup", "dialog");
  function confirmCatalog() {
    const repeat = Boolean(saved?.catalog);
    confirmTask(organize, "catalog", repeat ? "重新提取目录？" : "整理目录？", repeat ? "确认重新提取" : "确认整理",
      "《" + book.title + "》将保留原书卷章和已有标题，统一章号格式，由 AI 补齐缺少的卷名和章名。找不到原目录时，AI 才会重新分章、拟题。",
      (repeat ? "完成后会替换当前目录，" : "") + "正文和阅读进度保持不变。");
  }
  function confirmTask(trigger, scope, heading, label, description, preserved) {
    const container = panel.parentElement;
    if (!container || trigger.disabled || !trigger.isConnected || container.querySelector("dialog[open]")) return;
    const dialog = element("dialog", "novel-correction-dialog novel-reimport-dialog");
    dialog.setAttribute("aria-label", heading);
    const form = element("form");
    form.method = "dialog";
    const head = element("div", "novel-correction-head");
    head.append(element("h2", "", heading));
    const copy = element("div", "novel-reimport-copy");
    copy.append(element("p", "", description), element("p", "novel-reimport-preserved", preserved));
    const actions = element("div", "novel-correction-actions single");
    const dismiss = button("取消", () => dialog.close(), "novel-secondary-button");
    dismiss.autofocus = true;
    const accept = button(label, () => {
      if (!dialog.open) return;
      dialog.close();
      if (panel.isConnected && trigger.isConnected && !trigger.disabled) void request(scope);
    }, "novel-primary-button");
    actions.append(dismiss, accept);
    form.append(head, copy, actions);
    dialog.append(form);
    dialog.addEventListener("close", () => dialog.remove(), { once: true });
    container.append(dialog);
    dialog.showModal();
  }
  catalogTools.append(organize);
  feedback.append(status, cancel, retry);
  feedback.hidden = true;
  if (standalone) {
    const header = element("header", "guide-header");
    const back = element("a", "", "← 作品详情");
    back.href = bookUrl;
    const toolbar = element("div", "guide-toolbar");
    const heading = element("div", "guide-header-text");
    const path = element("div", "guide-path");
    path.append(back, "作品导读");
    const meta = element("div", "guide-header-meta");
    if (book.author) meta.append(element("span", "", book.author));
    meta.append(chapterTotal, spoiler);
    heading.append(path, element("h1", "", book.title), meta);
    toolbar.append(generate, cancel);
    if (cover) header.append(cover);
    header.append(heading, toolbar);
    status.textContent = "正在读取导读…";
    feedback.hidden = false;
    panel.append(header, feedback, world, result);
  } else {
    const row = element("div", "novel-guide-row");
    const title = element("div", "novel-guide-title");
    spoiler.setAttribute("aria-live", "polite");
    title.append(element("strong", "", "世界观、剧情与人物"), spoiler);
    const tools = element("div", "novel-guide-actions");
    const link = element("a", "novel-guide-link", "新页打开 ↗");
    link.setAttribute("aria-label", "世界观、剧情与人物，新页打开");
    link.href = bookUrl + "?guide=1";
    link.target = "_blank";
    link.rel = "noopener";
    tools.append(generate, link);
    row.append(title, tools);
    panel.append(row, feedback);
  }
  let job, timer, saved, displayed, pendingIntro, sequence = 0;
  function showStatus(message, scope) {
    const destination = standalone ? panel : scope?.startsWith("proofread") && proofButton.isConnected ? proofButton.parentElement
      : scope === "catalog" && catalogTools.isConnected ? catalogTools : scope === "summary" ? intro : panel;
    if (feedback.parentNode !== destination) destination.append(feedback);
    status.textContent = message;
    feedback.hidden = !message;
  }
  function busy(value) {
    proofButton.disabled = organize.disabled = generate.disabled = generateIntro.disabled = value;
  }
  busy(true);
  cancel.hidden = retry.hidden = true;
  // Only build the plot and cards on the dedicated page.
  queueMicrotask(() => request("status"));

  // Static pages can update while the previous server is finishing a batch.
  // Only adopt the exact job submitted here, never a draft found on page load.
  async function finishLegacyIntro(response) {
    const { job, guide } = response;
    if (!pendingIntro || job?.running) return;
    const submitted = pendingIntro;
    pendingIntro = null;
    if (response.summaryRecord || submitted !== job?.id || job.scope !== "summary" || job.cancelled || job.error
        || !guide?.summary || guide.summaryPrevious !== undefined || guide.summaryUpdatedAt === saved?.summaryUpdatedAt) return;
    showStatus("正在保存简介…", "summary");
    const { book: current } = await api(bookPath + "?catalog=0");
    if (current.sourceRealm !== snapshot.sourceRealm || current.catalogRevision !== snapshot.catalogRevision
        || current.summary.trim() !== original) throw new Error("书籍或简介已变化，已保留你的修改。请刷新查看。");
    const { book: updated } = await api(bookPath + "?" + new URLSearchParams({ sourceRealm: snapshot.sourceRealm }), {
      method: "PATCH", body: { summary: guide.summary }
    });
    guide.summaryPrevious = original;
    response.summaryRecord = { summary: updated.summary, updatedAt: updated.updatedAt };
  }

  async function request(action) {
    if (!panel.isConnected) return;
    const version = ++sequence;
    clearTimeout(timer);
    retry.hidden = true;
    const scope = action === "status" || action === "cancel" ? job?.scope : action;
    if (action !== "status") {
      busy(true);
      cancel.disabled = true;
      showStatus(action === "cancel" ? "正在停止…" : "正在提交…", scope);
    }
    try {
      const response = action === "status"
        ? await api(`${path}?${new URLSearchParams(standalone ? snapshot : { ...snapshot, overviewOnly: "1" })}`)
        : await api(path + (action === "cancel" ? "/cancel" : ""), {
          method: "POST", body: action === "cancel" ? { jobId: job.id }
            : { ...snapshot, scope: action, ...(action === "summary" && { adoptSummary: true }),
              ...(action === "proofreadBook" && replaceSource && { replaceSource: true }) }
        });
      if (!panel.isConnected || version !== sequence) return;
      const wasRunning = job?.running;
      job = response.job;
      if (action === "summary") pendingIntro = job?.id;
      if (pendingIntro && !job?.running) {
        await finishLegacyIntro(response);
        if (!panel.isConnected || version !== sequence) return;
      }
      if (Number.isInteger(response.proofCount) && response.proofCount !== proofCount) {
        proofCount = response.proofCount;
        onProofSaved?.();
      }
      const proofBusy = job?.running && job.scope?.startsWith("proofread");
      const retryWrite = job?.replaceSource && (job.error || job.cancelled);
      const complete = proofComplete = proofCount >= book.chapterCount && !retryWrite;
      proofButton.textContent = proofBusy ? "精校中…" : complete ? "AI 精校 · 已完成" : proofCount ? "继续精校" : "AI 精校";
      proofButton.classList.toggle("complete", complete);
      proofButton.title = complete ? "全书已精校，点击对照原文" : "备份原文并精校全书";
      const generatingPlot = job?.running && ["read", "preview", "full"].includes(job.scope);
      chapterTotal.hidden = Boolean(job?.running && !saved && !response.guide);
      busy(Boolean(job?.running));
      generate.hidden = Boolean(standalone ? job?.running : generatingPlot);
      cancel.hidden = !job?.running;
      cancel.disabled = action === "cancel" || Boolean(job?.cancelled);
      // The service retains the last job. Don't replay a past cancellation on every visit.
      showStatus(job?.running || job?.error || (wasRunning && (job?.cancelled || job?.replaceSource)) ? job.message : "", job?.scope);
      if (job?.running) timer = setTimeout(() => request("status"), 1800);
      if (standalone && !response.guide?.updatedAt && !job?.running && !displayed) {
        result.replaceChildren(element("p", "guide-empty", "点击「生成」，一次整理世界观、剧情回顾和人物。"));
      } else if (standalone && job?.running && !displayed) {
        result.replaceChildren();
      }
      if (response.guide) {
        const guide = response.guide;
        if (guide.catalog && guide.catalog.updatedAt !== saved?.catalog?.updatedAt) {
          organize.textContent = "重新提取";
          onCatalog?.(guide.catalog);
        }
        if (standalone) chapterTotal.textContent = "全书 " + readingCount(guide.catalog);
        const record = response.summaryRecord;
        const changed = record && (record.updatedAt !== book.updatedAt || record.summary !== book.summary);
        if (!standalone && guide.summary && (changed || saved?.summary !== guide.summary || saved?.summaryUpdatedAt !== guide.summaryUpdatedAt)) {
          generateIntro.textContent = "更新简介";
          if (changed) {
            original = record.summary.trim();
            onSummarySaved?.(record);
          }
          const generated = guide.summary.trim();
          previousVersion = Boolean(guide.summaryPrevious) && generated === original;
          draft = previousVersion ? guide.summaryPrevious.trim() : generated;
          if (draft === original) draft = "";
          // Corrections update book.updatedAt, while reading progress has its own timestamp.
          const keepDraft = book.originalSite?.keptDraftAt && book.originalSite.keptDraftAt === guide.summaryUpdatedAt;
          const newerOriginal = !keepDraft && original && Date.parse(book.updatedAt) > Date.parse(guide.summaryUpdatedAt);
          showIntro(guide.summaryPrevious === undefined && Boolean(draft) && !newerOriginal);
        }
        saved = guide;
        if (standalone) renderGuide(guide);
      }
      if (!standalone) {
        const hasPlot = Boolean(saved?.updatedAt);
        generate.textContent = hasPlot ? "更新剧情回顾" : "生成剧情回顾";
        const range = saved?.scope === "full" ? "全书已生成" : "已生成至第 " + saved?.lastChapter + " 章";
        const state = generatingPlot ? "生成中" : hasPlot ? range : "";
        const label = state ? state + " · 含剧透" : "含剧透";
        if (spoiler.textContent !== label) spoiler.textContent = label;
      }
    } catch (error) {
      if (!panel.isConnected || version !== sequence) return;
      showStatus(error.message || "读取导读失败。", scope);
      retry.hidden = false;
      cancel.disabled = false;
      busy(Boolean(job?.running));
    }
  }

  function renderGuide(guide) {
    if (!guide.updatedAt || displayed === guide.updatedAt) return;
    generate.textContent = "更新";
    renderBookGuide({ result, world, guide, api, book, bookUrl });
    displayed = guide.updatedAt;
  }
  return { intro, panel, catalogTools, proofButton };
}
