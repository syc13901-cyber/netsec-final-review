/* 网络安全技术期末复习站：纯原生 JS，无外部依赖 */
(function () {
  "use strict";

  const C = window.COURSE;
  if (!C) { document.getElementById("main").textContent = "数据未加载：请确认 data.js 与 index.html 在同一目录。"; return; }
  const PLAN = C.plan;
  const META = PLAN.meta;
  const CHAPTERS = C.chapters;
  const DOCS = C.docs;
  const KPS = C.knowledge;
  const CARDS = C.cards;
  const QUESTIONS = C.questions;
  const DAYS = PLAN.days;

  const chapterMap = Object.fromEntries(CHAPTERS.map(x => [x.id, x]));
  const kpMap = Object.fromEntries(KPS.map(x => [x.id, x]));
  const cardMap = Object.fromEntries(CARDS.map(x => [x.id, x]));
  const qMap = Object.fromEntries(QUESTIONS.map(x => [x.id, x]));
  const dayMap = Object.fromEntries(DAYS.map(x => [x.date, x]));
  const docMap = Object.fromEntries(DOCS.map(x => [x.id, x]));
  const cardPlanDay = {};
  DAYS.forEach(d => (d.newCards || []).forEach(c => { cardPlanDay[c] = d.date; }));
  const phaseMap = Object.fromEntries(META.phases.map(x => [x.id, x]));
  const QID = "q";
  let state = loadState();
  let quizSession = null;
  let cardSession = null;
  let lastRouteName = null;
  let toastTimer = null;
  let storageWarned = false;
  let pendingHighlight = null;

  /* ---------- 基础工具 ---------- */
  function esc(value) {
    return String(value == null ? "" : value).replace(/[&<>"']/g, m => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[m]));
  }
  function pad(n) { return String(n).padStart(2, "0"); }
  function localDateStr(d) { return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate()); }
  function parseDate(s) { const p = s.split("-").map(Number); return new Date(p[0], p[1] - 1, p[2]); }
  function addDays(s, n) { const d = parseDate(s); d.setDate(d.getDate() + n); return localDateStr(d); }
  function dayDiff(a, b) { return Math.round((parseDate(b) - parseDate(a)) / 86400000); }
  function cnDate(s) { const [, m, d] = s.split("-").map(Number); return m + "月" + d + "日"; }
  function shortDate(s) { const [, m, d] = s.split("-"); return Number(m) + "." + Number(d); }
  function weekdayOf(s) { return "周" + "日一二三四五六"[parseDate(s).getDay()]; }
  function pageLabel(pages) {
    if (!pages || !pages.length) return "";
    if (pages.length === 1) return String(pages[0]);
    if (pages.length === 2) return pages[0] + "–" + pages[1];
    return pages.join("、");
  }
  function queryDate() {
    try { return new URLSearchParams(location.search).get("date"); } catch (_) { return null; }
  }
  function anchorDate() {
    const qd = queryDate();
    if (qd && dayMap[qd]) return qd;
    const today = localDateStr(new Date());
    if (today < META.start) return META.start;
    if (today > META.exam) return META.exam;
    return dayMap[today] ? today : META.start;
  }
  function priorityBadge(p) {
    const label = C.meta.priorityLabels[String(p)] || ("优先级 " + p);
    return '<span class="badge p' + p + '">' + (p === 3 ? "★★★ " : p === 2 ? "★★ " : "★ ") + esc(label) + "</span>";
  }
  function toast(msg) {
    const el = document.getElementById("toast");
    if (!el) return;
    el.textContent = msg;
    el.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { el.hidden = true; }, 2300);
  }
  function scrollToEl(id) {
    const el = document.getElementById(id);
    if (el) el.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  /* ---------- 持久化 ---------- */
  function defaultState() {
    return { version: 1, tasks: {}, dumps: {}, cards: {}, stats: {}, wrong: {}, highlights: {} };
  }
  function normalizeState(raw) {
    const base = defaultState();
    if (!raw || typeof raw !== "object") return base;
    for (const key of ["tasks", "dumps", "cards", "stats", "wrong", "highlights"]) {
      if (raw[key] && typeof raw[key] === "object" && !Array.isArray(raw[key])) base[key] = raw[key];
    }
    return base;
  }
  function loadState() {
    try {
      const raw = localStorage.getItem(C.meta.storageKey);
      return raw ? normalizeState(JSON.parse(raw)) : defaultState();
    } catch (_) { return defaultState(); }
  }
  function saveState() {
    try {
      localStorage.setItem(C.meta.storageKey, JSON.stringify(state));
    } catch (_) {
      if (!storageWarned) { storageWarned = true; toast("浏览器禁止本地存储：本次进度可能无法保存，请检查隐私/文件权限设置。"); }
    }
  }
  function ensureDump(date) {
    if (!state.dumps[date] || typeof state.dumps[date] !== "object") state.dumps[date] = {};
    return state.dumps[date];
  }
  function isTaskDone(date, id) { return !!(state.tasks[date] && state.tasks[date][id]); }
  function setTask(date, id, val) {
    if (!state.tasks[date]) state.tasks[date] = {};
    state.tasks[date][id] = !!val;
  }

  /* ---------- 记忆曲线调度 ---------- */
  function getCardQueues(date) {
    const due = [], fresh = [];
    for (const c of CARDS) {
      const s = state.cards[c.id];
      if (s) {
        if (s.due && s.due <= date) due.push(c.id);
      } else if (cardPlanDay[c.id] && cardPlanDay[c.id] <= date) {
        fresh.push(c.id);
      }
    }
    due.sort((a, b) => (state.cards[a].due || "").localeCompare(state.cards[b].due || ""));
    return { due, fresh };
  }
  const LADDER = [1, 3, 7, 15, 30];
  function scheduleCard(cardId, rating, date) {
    const old = state.cards[cardId];
    const c = { reps: 0, interval: 0, ease: 2.5, lapses: 0, due: null, first: date, last: date };
    if (old) Object.assign(c, old);
    if (rating === "again") {
      c.ease = Math.max(1.3, (c.ease || 2.5) - 0.2);
      c.reps = 0; c.interval = 1; c.lapses = (c.lapses || 0) + 1; c.due = date;
    } else if (rating === "hard") {
      c.ease = Math.max(1.3, (c.ease || 2.5) - 0.15);
      c.interval = c.reps > 0 ? Math.max(1, Math.round((c.interval || 1) * 1.2)) : 1;
      c.reps = (c.reps || 0) + 1; c.due = addDays(date, c.interval);
    } else if (rating === "good") {
      c.interval = LADDER[Math.min(c.reps || 0, LADDER.length - 1)];
      c.reps = (c.reps || 0) + 1; c.due = addDays(date, c.interval);
    } else if (rating === "easy") {
      c.ease = Math.min(3.0, (c.ease || 2.5) + 0.15);
      c.interval = LADDER[Math.min((c.reps || 0) + 1, LADDER.length - 1)];
      c.reps = (c.reps || 0) + 2; c.due = addDays(date, c.interval);
    }
    c.last = date;
    return c;
  }

  /* ---------- 侧栏 ---------- */
  const NAV = [
    { key: "today", href: "#today", label: "今日学习" },
    { key: "schedule", href: "#schedule", label: "全部日程" },
    { key: "map", href: "#map", label: "思维导图" },
    { key: "library", href: "#library", label: "知识卡库" },
    { key: "cards", href: "#cards", label: "记忆卡片" },
    { key: "quiz", href: "#quiz", label: "互动题库" },
    { key: "wrong", href: "#wrong", label: "错题本" },
    { key: "records", href: "#records", label: "学习记录" }
  ];
  function renderSidebar(active, activeDate, activeDoc) {
    document.getElementById("mainNav").innerHTML = NAV.map(n =>
      '<a href="' + n.href + '" class="' + (n.key === active ? "active" : "") + '"' + (n.key === active ? ' aria-current="page"' : "") + '>' + esc(n.label) + "</a>"
    ).join("");
    let s = "";
    for (const ph of META.phases) {
      const daily = DAYS.filter(d => d.phase === ph.id);
      s += '<details class="side-phase" open><summary>' + esc(ph.name) + "<span>" + shortDate(ph.start) + (ph.start !== ph.end ? "–" + shortDate(ph.end) : "") + "</span></summary>";
      for (const d of daily) {
        s += '<a class="side-day ' + d.intensity + (d.date === activeDate ? " active" : "") + '" href="#today/' + d.date + '"' + (d.date === activeDate ? ' aria-current="date"' : "") + '><span class="d">' + shortDate(d.date) + " " + d.weekday + '</span><small>' + esc(d.title) + "</small></a>";
      }
      s += "</details>";
    }
    document.getElementById("sideSchedule").innerHTML = s;
    document.getElementById("sideDocs").innerHTML = DOCS.map(d =>
      '<a class="side-doc ' + (d.id === "final" ? "key " : "") + (d.id === activeDoc ? "active" : "") + '" href="#ppt/' + d.id + '"><span class="doc-code">' + esc(d.code) + "</span>" + esc(d.title) + "</a>"
    ).join("");
  }
  function closeSidebar() {
    document.body.classList.remove("sidebar-open");
    document.getElementById("menuBtn").setAttribute("aria-expanded", "false");
  }
  function openSidebar() {
    document.body.classList.add("sidebar-open");
    document.getElementById("menuBtn").setAttribute("aria-expanded", "true");
  }

  /* ---------- 高亮 ---------- */
  function validHighlights(blockId) {
    return (state.highlights[blockId] || []).filter(h => h && Number.isFinite(h.start) && Number.isFinite(h.end) && h.end > h.start).sort((a, b) => a.start - b.start);
  }
  function highlightedHTML(blockId, text) {
    const hs = validHighlights(blockId);
    let out = "", pos = 0;
    for (const h of hs) {
      const a = Math.max(0, Math.min(text.length, h.start)), b = Math.max(a, Math.min(text.length, h.end));
      if (a > pos) out += esc(text.slice(pos, a));
      if (b > a) out += '<mark class="hl ' + esc(h.color || "yellow") + '">' + esc(text.slice(a, b)) + "</mark>";
      pos = Math.max(pos, b);
    }
    out += esc(text.slice(pos));
    return out;
  }
  function refreshBlock(blockId) {
    const kpId = blockId.split(":")[0];
    const idx = Number(blockId.split(":")[1]);
    const kp = kpMap[kpId];
    if (!kp || !kp.body[idx]) return;
    const raw = kp.body[idx];
    const parts = raw.split("｜");
    const text = parts.length > 1 ? parts.slice(1).join("｜") : raw;
    document.querySelectorAll("[data-block]").forEach(el => {
      if (el.getAttribute("data-block") === blockId) el.innerHTML = highlightedHTML(blockId, text);
    });
  }
  function hideHighlightBar() {
    const bar = document.getElementById("hlbar");
    if (bar) bar.hidden = true;
    pendingHighlight = null;
  }
  function inspectSelection() {
    const sel = window.getSelection();
    if (!sel || !sel.rangeCount || sel.isCollapsed) { hideHighlightBar(); return; }
    const range = sel.getRangeAt(0);
    if (range.toString().trim().length === 0) { hideHighlightBar(); return; }
    const startEl = range.startContainer.nodeType === 3 ? range.startContainer.parentElement : range.startContainer;
    const endEl = range.endContainer.nodeType === 3 ? range.endContainer.parentElement : range.endContainer;
    const startBlock = startEl && startEl.closest ? startEl.closest(".hl-text") : null;
    const endBlock = endEl && endEl.closest ? endEl.closest(".hl-text") : null;
    if (!startBlock || startBlock !== endBlock) {
      pendingHighlight = null;
      hideHighlightBar();
      return;
    }
    const blockId = startBlock.getAttribute("data-block");
    const pre = document.createRange();
    pre.selectNodeContents(startBlock);
    pre.setEnd(range.startContainer, range.startOffset);
    const start = pre.toString().length;
    const length = range.toString().length;
    if (length <= 0) { hideHighlightBar(); return; }
    pendingHighlight = { blockId, start, end: start + length };
    const bar = document.getElementById("hlbar");
    const rect = range.getBoundingClientRect();
    bar.hidden = false;
    const top = rect.top - 48 >= 8 ? rect.top - 48 : Math.min(window.innerHeight - 50, rect.bottom + 8);
    const left = Math.max(8, Math.min(window.innerWidth - 270, rect.left + rect.width / 2 - 126));
    bar.style.left = left + "px";
    bar.style.top = top + "px";
  }
  function applyHighlight(color) {
    if (!pendingHighlight) return;
    const { blockId, start, end } = pendingHighlight;
    const current = validHighlights(blockId);
    if (color === "clear") {
      state.highlights[blockId] = current.filter(h => h.end <= start || h.start >= end);
    } else {
      if (!["yellow", "green", "blue", "pink"].includes(color)) return;
      state.highlights[blockId] = current.filter(h => h.end <= start || h.start >= end);
      state.highlights[blockId].push({ start, end, color });
      state.highlights[blockId].sort((a, b) => a.start - b.start);
    }
    if (!state.highlights[blockId].length) delete state.highlights[blockId];
    saveState();
    refreshBlock(blockId);
    const sel = window.getSelection();
    if (sel) sel.removeAllRanges();
    hideHighlightBar();
    toast(color === "clear" ? "已清除这段高亮" : "已高亮；会随学习记录保存在本机");
  }

  /* ---------- 知识卡渲染 ---------- */
  function refLinks(kp) {
    if (!kp.refs || !kp.refs.length) return "";
    return '<span class="ref-list">' + kp.refs.map(r => {
      const doc = docMap[r.doc];
      if (!doc || !r.pages || !r.pages.length) return "";
      const label = (r.doc === "final" ? "期末勾画" : (chapterMap[r.doc] ? chapterMap[r.doc].code : doc.code)) + " P" + pageLabel(r.pages);
      return '<a href="#ppt/' + r.doc + "/" + r.pages[0] + '" title="打开原始资料对应页">' + esc(label) + "</a>";
    }).join("") + "</span>";
  }
  function kpArticle(kp, detail) {
    const chapter = chapterMap[kp.ch];
    const body = kp.body.map((raw, i) => {
      const parts = raw.split("｜");
      const hasLabel = parts.length > 1;
      const label = hasLabel ? parts[0] : "";
      const text = hasLabel ? parts.slice(1).join("｜") : raw;
      const bid = kp.id + ":" + i;
      return '<p class="kp-point">' + (hasLabel ? '<span class="kp-label">' + esc(label) + "</span>" : "") + '<span class="hl-text" data-block="' + bid + '">' + highlightedHTML(bid, text) + "</span></p>";
    }).join("");
    const memory = kp.memory ? '<div class="kp-note"><strong>记忆钩子</strong>' + esc(kp.memory) + "</div>" : "";
    const pitfall = kp.pitfall ? '<div class="kp-note pitfall"><strong>易错提醒</strong>' + esc(kp.pitfall) + "</div>" : "";
    const extra = detail ? '<div class="kp-foot"><span>关联练习：</span><a href="#quiz/kp/' + kp.id + '">做这个知识点的题 →</a><span>·</span><a href="#map/' + kp.ch + '">回到本章导图</a></div>' : "";
    return '<article class="kp-card" id="kp-' + kp.id + '"><div class="kp-meta">' + priorityBadge(kp.priority) + '<span class="badge">' + esc(chapter ? chapter.code : kp.ch) + "</span>" + (kp.finalPages && kp.finalPages.length ? '<span class="badge warn">期末勾画 P' + pageLabel(kp.finalPages) + "</span>" : kp.priority > 1 ? '<span class="badge">课件主线</span>' : '<span class="badge">课件拓展</span>') + "</div><h3>" + esc(kp.title) + "</h3>" + body + memory + pitfall + '<div class="kp-foot"><span>溯源：</span>' + refLinks(kp) + "</div>" + extra + "</article>";
  }

  /* ---------- 今日页 ---------- */
  function buildTasks(day) {
    const light = day.intensity === "light";
    const tasks = [];
    tasks.push({ id: "warmup", title: "闭卷热身：先回忆，再翻书", minutes: light ? 3 : 5, desc: day.recall });
    if (day.map) tasks.push({ id: "map", title: "先搭框架：打开思维导图", minutes: 12, desc: "先看全景和章节位置，不急着抠细节；合上书能说出主线。", link: "#map/" + day.map, action: "打开导图" });
    if (day.learn && day.learn.length) tasks.push({ id: "learn", title: "读懂今日 " + day.learn.length + " 张知识卡，先抓主干再记细节", minutes: light ? 8 : 30, desc: "知识卡就在下方。拖选正文可高亮；读过不等于会，读完要合上书复述。", local: "todayLearn", action: "定位到知识卡" });
    if (day.intensity !== "exam") {
      const tdate = day.date;
      const q = getCardQueues(tdate);
      tasks.push({ id: "cards", title: "间隔重复：清到期卡 + 学今日新卡", minutes: light ? 6 : 15, desc: "排期新卡 " + (day.newCards ? day.newCards.length : 0) + " 张；按当前进度待复习约 " + q.due.length + " 张。忘记的卡当天会再次出现，" + (light ? "轻量日只要求完成短时回忆。" : "按时完成比重背很多更有效。"), link: "#cards/study/" + tdate, action: "开始翻卡" });
    }
    if (day.mock) {
      tasks.push({ id: "practice", title: day.mock === "m1" ? "全真模拟一：限时独立完成" : "全真模拟二：限时独立完成", minutes: 55, desc: "先不翻资料，像正式考试一样作答；完成后统一判分，逐题看解析，把错题放回错题本。", link: "#quiz/mock/" + day.mock, action: "打开模拟卷" });
    } else if (day.practice && day.practice.length) {
      tasks.push({ id: "practice", title: "主动做题：" + day.practice.length + " 题，先想再点", minutes: light ? 8 : 25, desc: i18nExplain(day.intensity), link: "#quiz/today/" + day.date, action: "开始做题" });
    }
    if (day.wrongbook) tasks.push({ id: "wrongbook", title: "错题回炉：重做未掌握的错题", minutes: 20, desc: "只重做错题本里仍标记为“未掌握”的题。能独立讲清正确答案和原因，再移出错题本。", link: "#quiz/wrong", action: "开始重做" });
    tasks.push({ id: "exit", title: "费曼出口卡：合上书讲出来", minutes: 3, desc: "用下方文本框写下今天的答题式小结；不追求长，追求能不看资料说出来。", local: "exitPanel", action: "去写出口卡" });
    return tasks;
  }
  function i18nExplain(intensity) {
    return intensity === "light" ? "轻量日只做少量提取题；错了就回看对应知识卡/记忆卡，不延长学习。" : "即时判定、自动记录错题；每道题都看解析，尤其注意“为什么其他选项不对”。";
  }
  function taskMinutes(day) { return buildTasks(day).reduce((n, t) => n + t.minutes, 0); }
  function countDoneTasks(day) { return buildTasks(day).filter(t => isTaskDone(day.date, t.id)).length; }
  function taskRow(day, t) {
    const checked = isTaskDone(day.date, t.id) ? " checked" : "";
    let action = "";
    if (t.link) action = '<a class="btn btn-secondary btn-small task-action" href="' + t.link + '">' + esc(t.action) + "</a>";
    else if (t.local) action = '<button type="button" class="btn btn-secondary btn-small task-action" data-scroll="' + t.local + '">' + esc(t.action) + "</button>";
    return '<li class="task' + (checked ? " done" : "") + '" data-task-row="' + t.id + '"><input class="task-check" type="checkbox" id="task-' + t.id + '" data-task="' + t.id + '" data-date="' + day.date + '"' + checked + '><label for="task-' + t.id + '" class="task-body"><span class="task-title">' + esc(t.title) + '<span class="minutes">' + t.minutes + " 分钟</span></span><br><span class=\"task-desc\">" + esc(t.desc) + "</span></label>" + action + "</li>";
  }
  function renderToday(date) {
    const day = dayMap[date];
    if (!day) return { html: '<div class="empty">没有这一天的安排。请从侧栏选择 12.18–1.8 的日程。</div>', title: "日程不存在", active: "today", activeDate: anchorDate() };
    const tasks = buildTasks(day);
    const done = countDoneTasks(day);
    const total = tasks.length;
    const phase = phaseMap[day.phase];
    const dnum = DAYS.findIndex(d => d.date === date) + 1;
    const cd = dayDiff(date, META.exam);
    const countdown = cd > 0 ? "距 1.8 考试还有 " + cd + " 天" : cd === 0 ? "今天考试" : "考试已结束";
    const dump = ensureDump(date);
    const hero = '<section class="hero"><div class="eyebrow">DAY ' + dnum + " / " + DAYS.length + " · " + esc(phase.name) + " · " + (day.intensity === "light" ? "轻量日" : day.intensity === "sprint" ? "冲刺" : day.intensity === "exam" ? "考试日" : "标准学习") + '</div><h1>' + cnDate(date) + " " + day.weekday + " · " + esc(day.title) + '</h1><p class="aim">' + esc(day.aim) + '</p><div class="hero-meta"><span>建议 ' + taskMinutes(day) + ' 分钟</span><span>' + countdown + '</span><span>' + (day.intensity === "light" ? "只做短时提取，保持感觉即可" : "专注完成本页路线") + '</span></div><div class="progress-wrap"><div class="progress-track"><div class="progress-fill" id="todayProgressFill" style="width:' + Math.round(done / total * 100) + '%"></div></div><span class="progress-text" id="progressText">今日路线 ' + done + " / " + total + " 完成</span></div></section>";

    const recallPanel = '<section class="panel"><div class="panel-title-row"><h2>① 先回忆：合上资料</h2><span class="hint">主动提取</span></div><p class="recall-prompt">' + esc(day.recall) + '</p><label class="textarea-label" for="recallText">写下关键词/草图（自动保存到本机）</label><textarea class="input" id="recallText" data-dump="recall" data-date="' + date + '" placeholder="先凭记忆写，卡住的地方就是今天要重点看的地方……">' + esc(dump.recall || "") + '</textarea><span class="autosave-note">先写再翻下面的知识卡；写错也没关系，暴露盲区就是进步。</span></section>';
    const routePanel = '<section class="panel"><div class="panel-title-row"><h2>今日路线</h2><span class="hint">勾选即记录</span></div><ul class="task-list">' + tasks.map(t => taskRow(day, t)).join("") + '</ul></section>';

    let practiceBanner = "";
    if (day.mock) {
      const n = (META.mocks[day.mock] || []).length;
      practiceBanner = '<section class="panel"><div class="panel-title-row"><div><h2>今日模拟卷</h2><span class="hint">' + n + ' 题 · 建议 50 分钟内独立完成 · 交卷后统一判分</span></div><a class="btn btn-small" href="#quiz/mock/' + day.mock + '">打开模拟卷</a></div><p>模拟的意义是暴露问题。先按考试状态完成全卷；交卷后再逐题看解析，把错题加入错题本。</p></section>';
    } else if (day.practice && day.practice.length) {
      practiceBanner = '<section class="panel"><div class="panel-title-row"><div><h2>今日练习 · ' + day.practice.length + ' 题</h2><span class="hint">即时判定 + 逐题解析 + 自动错题本</span></div><a class="btn btn-small" href="#quiz/today/' + date + '">开始做题</a></div><p>建议顺序：先完成闭卷回忆 → 读知识卡 → 翻卡 → 再做题。做完别只对答案，要能说出每个干扰项错在哪里。</p></section>';
    }
    let learnSection = "";
    if (day.learn && day.learn.length) {
      learnSection = '<section id="todayLearn"><div class="section-heading"><h2>② 今日知识卡</h2><span class="muted">先框架，后细节 · 拖选正文可高亮</span></div><p class="highlight-hint">在任意正文上拖选文字，弹出高亮工具栏；可换色或清除。所有高亮会随进度保存并显示在知识卡详情里。</p>' + day.learn.map(id => kpMap[id] ? kpArticle(kpMap[id], false) : "").join("") + '</section>';
    } else {
      learnSection = '<section class="panel"><h2>今天不安排新知识</h2><p>冲刺/考试日只做三件事：限时模拟、错题回炉、把已经会的讲清楚。不要被陌生资料带偏节奏。</p></section>';
    }
    const exitPanel = '<section class="panel" id="exitPanel"><div class="panel-title-row"><h2>③ 费曼出口卡</h2><span class="hint">3 分钟 · 自动保存</span></div><p>' + esc(day.exitPrompt) + '</p><textarea class="input" id="exitText" data-dump="exit" data-date="' + date + '" placeholder="不看书，把它写成自己的话……">' + esc(dump.exit || "") + '</textarea><span class="autosave-note">输出是最好的复习。写完后，明天热身时先回来看这张出口卡。</span></section>';
    return { html: hero + '<div class="today-grid">' + recallPanel + routePanel + '</div>' + practiceBanner + learnSection + exitPanel, title: "今日学习 · " + cnDate(date), active: "today", activeDate: date };
  }
  function updateTodayProgress(date) {
    const day = dayMap[date];
    if (!day) return;
    const tasks = buildTasks(day);
    const done = countDoneTasks(day);
    const fill = document.getElementById("todayProgressFill");
    const text = document.getElementById("progressText");
    if (fill) fill.style.width = Math.round(done / tasks.length * 100) + "%";
    if (text) text.textContent = "今日路线 " + done + " / " + tasks.length + " 完成";
  }

  /* ---------- 课程库与知识详情 ---------- */
  function renderLibrary(ch) {
    let html = '<div class="page-head"><div><div class="eyebrow">知识卡库 · ' + KPS.length + ' 个考点</div><h1>先框架，后细节</h1><p class="lede">按章节浏览所有知识卡；★★★ 为老师期末勾画，★★ 为课件主线，★ 为拓展。每张卡都能回到原始 PDF 页码，也能直接做关联题。</p></div></div>';
    html += '<div class="pill-row"><a class="pill' + (!ch ? " active" : "") + '" href="#library">全部章节</a>' + CHAPTERS.map(c => '<a class="pill' + (ch === c.id ? " active" : "") + '" href="#library/' + c.id + '">' + esc(c.code) + " " + esc(c.short) + "</a>").join("") + '</div>';
    const list = ch ? CHAPTERS.filter(c => c.id === ch) : CHAPTERS;
    if (!list.length) return { html: '<div class="empty">没有这个章节。</div>', title: "知识卡库", active: "library", activeDate: anchorDate() };
    for (const c of list) {
      const kps = KPS.filter(k => k.ch === c.id);
      html += '<section class="lib-group"><div class="lib-group-head"><h2>' + esc(c.code) + " " + esc(c.title) + '</h2><span class="summary">' + esc(c.summary) + '</span></div><div class="lib-grid">' + kps.map(k => '<a class="lib-item" href="#learn/' + k.id + '"><div class="lib-meta">' + priorityBadge(k.priority) + (k.finalPages && k.finalPages.length ? '<span class="badge warn">期末勾画</span>' : "") + (state.highlights && Object.keys(state.highlights).some(b => b.startsWith(k.id + ":")) ? '<span class="badge ok">已高亮</span>' : "") + '</div><h3>' + esc(k.title) + '</h3><p>' + esc(k.memory || k.pitfall || "") + '</p></a>').join("") + '</div></section>';
    }
    return { html, title: "知识卡库", active: "library", activeDate: anchorDate() };
  }
  function renderLearn(id) {
    const kp = kpMap[id];
    if (!kp) return { html: '<div class="empty">未找到这个知识卡。<a href="#library">返回知识卡库</a></div>', title: "知识卡", active: "library", activeDate: anchorDate() };
    const same = KPS.filter(k => k.ch === kp.ch);
    const i = same.findIndex(k => k.id === id);
    const prev = i > 0 ? same[i - 1] : null, next = i < same.length - 1 ? same[i + 1] : null;
    const c = chapterMap[kp.ch];
    let html = '<div class="page-head"><div><div class="eyebrow"><a href="#library">知识卡库</a> / <a href="#library/' + kp.ch + '">' + esc(c.code) + " " + esc(c.short) + '</a></div><h1>' + esc(kp.title) + '</h1></div></div>';
    html += '<div class="pill-row"><a class="pill" href="#map/' + kp.ch + '">看本章导图</a><a class="pill" href="#quiz/kp/' + kp.id + '">做关联题（' + QUESTIONS.filter(q => q.kp === kp.id).length + '）</a><a class="pill" href="#cards/study">去翻记忆卡</a></div>';
    html += '<div class="highlight-hint">拖选正文可高亮；再次选中已有高亮可选“清除”或换色。进度自动保存。</div>';
    html += kpArticle(kp, true);
    const prevNext = [];
    if (prev) prevNext.push('<a class="btn btn-secondary btn-small" href="#learn/' + prev.id + '">← ' + esc(prev.title) + "</a>");
    if (next) prevNext.push('<a class="btn btn-secondary btn-small" href="#learn/' + next.id + '">' + esc(next.title) + " →</a>");
    if (prevNext.length) html += '<div class="btn-row" style="margin-top:16px">' + prevNext.join("") + "</div>";
    return { html, title: kp.title, active: "library", activeDate: anchorDate() };
  }

  /* ---------- 思维导图 ---------- */
  function renderMap(ch) {
    if (ch === "overview") ch = null;
    let html = '<div class="page-head"><div><div class="eyebrow">思维导图 · 先记主干，再挂细节</div><h1>' + (ch ? esc((chapterMap[ch] || {}).code + " " + (chapterMap[ch] || {}).title) : "一张图看懂整门课") + '</h1><p class="lede">' + (ch ? esc((chapterMap[ch] || {}).summary || "") : "点击“模块”看这一支的要点，点击“章节”看概要并可进入本章导图；进入章节后点任一知识点可看提示并打开知识卡。") + '</p></div></div>';
    html += '<div class="pill-row mm-toolbar"><a class="pill' + (!ch ? " active" : "") + '" href="#map">全景图</a>' + CHAPTERS.map(c => '<a class="pill' + (ch === c.id ? " active" : "") + '" href="#map/' + c.id + '">' + esc(c.code) + "</a>").join("") + '</div>';
    if (!ch) {
      const mm = C.mindmap;
      html += '<div class="panel"><div class="mm-overview"><div class="mm-root-card"><strong>' + esc(mm.root.title) + '</strong><span>' + esc(mm.root.summary) + '</span></div><div class="mm-downline"></div><div class="mm-modules">';
      for (const m of mm.modules) {
        html += '<div class="mm-col"><button type="button" class="mm-node module" data-mm-module="' + m.id + '">' + esc(m.title) + '</button><div class="mm-children mm-chapters">' + m.chapters.map(cid => { const c = chapterMap[cid]; return '<button type="button" class="mm-node chapter" data-mm-chapter="' + cid + '"><span class="code">' + esc(c.code) + '</span>' + esc(c.short) + "</button>"; }).join("") + '</div></div>';
      }
      html += '</div></div><div class="mm-detail panel" id="mmDetail"><h3>怎么用这张图</h3><p>先看五个模块：<strong>认知与治理 → 技术总纲 → 身份授权 → 边界检测 → 通信与数据</strong>。每次先回忆主标题，再向下展开；不要把零碎定义当作第一遍学习。</p></div></div>';
    } else {
      const c = chapterMap[ch];
      if (!c) return { html: '<div class="empty">未找到这个章节。<a href="#map">回全景图</a></div>', title: "思维导图", active: "map", activeDate: anchorDate() };
      const kps = KPS.filter(k => k.ch === ch);
      const groups = [];
      for (const k of kps) {
        let g = groups.find(x => x.name === k.branch);
        if (!g) { g = { name: k.branch, items: [] }; groups.push(g); }
        g.items.push(k);
      }
      html += '<div class="panel"><div class="mm-chapter-head"><h2>' + esc(c.code) + " " + esc(c.title) + '</h2><p>' + esc(c.summary) + '</p></div><div class="mm-chapter-map"><div class="mm-chapter-root">' + esc(c.short) + '</div>';
      groups.forEach((g, gi) => {
        html += '<div class="mm-branch"><div class="mm-branch-title">' + esc(g.name) + '</div><div class="mm-leaves">' + g.items.map(k => '<button type="button" class="mm-leaf" data-kp="' + k.id + '">' + esc(k.title) + (k.priority === 3 ? '<span class="p">★★★</span>' : "") + "</button>").join("") + "</div></div>";
      });
      html += '</div><div class="mm-detail panel" id="mmDetail"><h3>' + esc(c.short) + '</h3><p>' + esc(c.summary) + '</p><p class="hint">点上面的任一知识点，先在心里回答，再看提示；然后打开它的知识卡。</p></div></div>';
    }
    return { html, title: ch ? ("思维导图 · " + chapterMap[ch].short) : "思维导图 · 全景", active: "map", activeDate: anchorDate() };
  }
  function showMindDetail(html) {
    const d = document.getElementById("mmDetail");
    if (d) { d.innerHTML = html; d.scrollIntoView({ behavior: "smooth", block: "nearest" }); }
  }

  /* ---------- 记忆卡片 ---------- */
  function ensureCardSession(date) {
    if (!cardSession || cardSession.date !== date) {
      const q = getCardQueues(date);
      cardSession = { date, queue: q.due.concat(q.fresh), idx: 0, revealed: false };
    }
    if (cardSession.idx >= cardSession.queue.length) cardSession.idx = cardSession.queue.length;
  }
  function renderCardsHub() {
    const date = anchorDate();
    const q = getCardQueues(date);
    const learned = Object.keys(state.cards).length;
    const solid = Object.values(state.cards).filter(s => (s.reps || 0) >= 3).length;
    let html = '<div class="page-head"><div><div class="eyebrow">记忆卡片 · 间隔重复</div><h1>不是多背，而是在快要忘记时再见到</h1><p class="lede">按 1 → 3 → 7 → 15 → 30 天的阶梯安排复习。先清到期卡，再学今天解锁的新卡；“忘记”会当天再出现并降低后续间隔，“秒答”会拉长间隔。</p></div></div>';
    html += '<div class="stat-grid"><div class="stat-box"><strong>' + q.due.length + '</strong><span>今日到期需复习</span></div><div class="stat-box"><strong>' + q.fresh.length + '</strong><span>可解锁的新卡</span></div><div class="stat-box"><strong>' + learned + " / " + CARDS.length + '</strong><span>已学卡片</span></div><div class="stat-box"><strong>' + solid + '</strong><span>稳固（连续记得 ≥ 3 次）</span></div></div>';
    html += '<div class="btn-row" style="margin-bottom:16px"><a class="btn" href="#cards/study/' + date + '">开始今日卡片（' + (q.due.length + q.fresh.length) + ' 张）</a><a class="btn btn-ghost" href="#schedule">查看学习安排</a></div>';
    html += '<section class="panel"><h2>怎么评分</h2><ul class="method-list"><li><strong>忘记</strong>：完全想不起来。今天会再出现；基础间隔重置，之后更早复习。</li><li><strong>模糊</strong>：想起来了但不熟、答不全。缩短间隔（约 ×1.2）。</li><li><strong>记得</strong>：不看提示能答对。按 1、3、7、15、30 天阶梯前进。</li><li><strong>秒答</strong>：脱口而出。一次跨两级，之后更久再见。</li></ul></section>';
    html += '<section class="panel card-browser"><h2>全部卡片目录</h2><p class="hint">共 ' + CARDS.length + ' 张。现在只看问题、回忆答案，再展开核对；也可用来考前速览。</p>' + CHAPTERS.map(c => {
      const list = CARDS.filter(x => kpMap[x.kp] && kpMap[x.kp].ch === c.id);
      if (!list.length) return "";
      return '<details><summary>' + esc(c.code) + " " + esc(c.short) + "（" + list.length + " 张）</summary><div class=\"card-browser-list\">" + list.map(x => '<div class="card-browser-item"><b>' + esc(x.front) + "</b><span>" + esc(x.back) + "</span></div>").join("") + "</div></details>";
    }).join("") + '</section>';
    return { html, title: "记忆卡片", active: "cards", activeDate: date };
  }
  function renderCardsStudy(date) {
    if (!dayMap[date]) date = anchorDate();
    ensureCardSession(date);
    let html = '<div class="card-study"><div class="page-head"><div><div class="eyebrow"><a href="#cards">记忆卡片</a> / ' + cnDate(date) + '</div><h1>翻卡：先自己想，再看背面</h1></div></div>';
    if (!cardSession.queue.length) {
      html += '<div class="panel card-complete"><div class="big">今天的卡片队列已清空 ✓</div><p>没有到期卡，也没有按计划解锁的新卡。按间隔安排，下一次到期时系统会自动把卡片放回队列。</p><div class="btn-row" style="justify-content:center"><a class="btn" href="#cards">返回卡片概览</a><a class="btn btn-ghost" href="#today">回今日学习</a></div></div></div>';
      return { html, title: "翻卡 · " + cnDate(date), active: "cards", activeDate: date };
    }
    if (cardSession.idx >= cardSession.queue.length) {
      const all = Object.keys(state.cards).length;
      html += '<div class="panel card-complete"><div class="big">这一轮卡片完成 ✓</div><p>已学 ' + all + " / " + CARDS.length + " 张。记忆不是一次完成，明天按到期队列回来即可。</p><div class=\"btn-row\" style=\"justify-content:center\"><button type=\"button\" class=\"btn\" data-action=\"restart-cards\" data-date=\"" + date + "\">重新整理今日队列</button><a class=\"btn btn-ghost\" href=\"#today\" data-home=\"1\">回今日学习</a></div></div></div>";
      return { html, title: "翻卡 · " + cnDate(date), active: "cards", activeDate: date };
    }
    const id = cardSession.queue[cardSession.idx];
    const card = cardMap[id];
    const kp = kpMap[card.kp] || { title: "关联知识卡", ch: card.kp };
    const cur = state.cards[id];
    const next = {};
    for (const r of ["again", "hard", "good", "easy"]) next[r] = scheduleCard(id, r, date);
    const ratingLabels = { again: "忘记", hard: "模糊", good: "记得", easy: "秒答" };
    const totalNow = cardSession.queue.length;
    html += '<div class="card-progress-line"><span>卡片 ' + (cardSession.idx + 1) + " / " + totalNow + '</span><span>' + (cur ? "已学 · 上次 " + (cur.last ? cnDate(cur.last) : "—") : "新卡") + '</span></div><div class="progress-track" style="margin-bottom:12px"><div style="height:100%;background:#3a7d5b;width:' + Math.round(cardSession.idx / totalNow * 100) + '%"></div></div>';
    html += '<div class="flashcard' + (cardSession.revealed ? " revealed" : "") + '"><div class="card-side">' + esc(chapterMap[kp.ch] ? chapterMap[kp.ch].code : "") + " · " + esc(kp.title || "") + '</div><div class="card-front">' + esc(card.front) + "</div>" + (cardSession.revealed ? '<div class="card-answer">' + esc(card.back) + '</div><div style="margin-top:14px"><a href="#learn/' + card.kp + '">打开关联知识卡 →</a></div>' : "") + "</div>";
    if (!cardSession.revealed) {
      html += '<div class="btn-row" style="justify-content:center"><button type="button" class="btn" data-action="flip-card">显示答案（自己想过了吗？）</button><a class="btn btn-ghost" href="#cards">返回概览</a></div>';
    } else {
      html += '<p class="hint" style="text-align:center;margin-bottom:6px">诚实评分：选哪一个，决定下一次什么时候再见。</p><div class="rate-row">' + ["again", "hard", "good", "easy"].map(r => '<button type="button" class="rate-btn ' + r + '" data-rate="' + r + '" data-card="' + id + '" data-date="' + date + '"><strong>' + ratingLabels[r] + '</strong><span>下次：' + (r === "again" ? "今天稍后" : cnDate(next[r].due)) + "</span></button>").join("") + '</div><div class="btn-row" style="justify-content:center;margin-top:12px"><a class="btn btn-ghost btn-small" href="#cards">退出本组</a></div>';
    }
    html += '</div>';
    return { html, title: "翻卡 · " + cnDate(date), active: "cards", activeDate: date };
  }

  /* ---------- 题库 ---------- */
  function normalizeText(s) {
    return String(s == null ? "" : s).toLowerCase().replace(/\s+/g, "").replace(/[，。；：、！？,.!?;:'"“”‘’（）()【】\[\]《》<>—\-_/]/g, "");
  }
  function evaluateQuestion(q, raw) {
    let correct = false, hits = null;
    if (raw === undefined || raw === null || raw === "" || (Array.isArray(raw) && raw.length === 0)) return { correct: false, unanswered: true };
    if (q.type === "single" || q.type === "tf") {
      correct = Number(raw) === q.answer;
    } else if (q.type === "multi") {
      const arr = Array.isArray(raw) ? raw.map(Number) : [];
      const a = Array.from(new Set(arr)).sort((x, y) => x - y).join(",");
      const b = q.answer.slice().sort((x, y) => x - y).join(",");
      correct = a === b;
    } else if (q.type === "fill") {
      const v = normalizeText(raw);
      correct = (q.answer || []).some(a => normalizeText(a) === v);
    } else if (q.type === "short") {
      const v = normalizeText(raw);
      hits = (q.keys || []).map(group => group.some(k => v.includes(normalizeText(k))));
      const need = Math.max(1, Math.ceil((q.keys || []).length * 0.6));
      correct = hits.filter(Boolean).length >= need;
    }
    return { correct, hits };
  }
  function rawDisplay(q, raw) {
    if (raw === undefined || raw === null || raw === "" || (Array.isArray(raw) && raw.length === 0)) return "未作答";
    if (q.type === "single" || q.type === "tf") return q.options[Number(raw)] || "未作答";
    if (q.type === "multi") return Array.isArray(raw) ? raw.slice().sort((a, b) => a - b).map(i => q.options[i]).join("；") : "未作答";
    return String(raw);
  }
  function answerDisplay(q) {
    if (q.type === "single" || q.type === "tf") return q.options[q.answer];
    if (q.type === "multi") return q.answer.slice().sort((a, b) => a - b).map(i => q.options[i]).join("；");
    return q.model || "";
  }
  function recordAttempt(q, raw, res) {
    const date = anchorDate();
    const old = state.stats[q.id] || { attempts: 0, correctCount: 0, lastCorrect: null };
    old.attempts = (old.attempts || 0) + 1;
    old.correctCount = (old.correctCount || 0) + (res.correct ? 1 : 0);
    old.lastCorrect = !!res.correct; old.lastDate = date;
    state.stats[q.id] = old;
    const w = state.wrong[q.id];
    if (!res.correct) {
      state.wrong[q.id] = { count: ((w && w.count) || 0) + 1, status: "open", streak: 0, lastWrong: date, lastRaw: raw };
    } else if (w && w.status === "open") {
      w.streak = (w.streak || 0) + 1;
      if (w.streak >= 2) w.status = "mastered";
      w.lastCorrect = date;
    }
    saveState();
  }
  function resolveQuiz(kind, arg, extra) {
    let ids = [], title = "练习", desc = "", deferred = false, minutes = "";
    if (kind === "today") {
      const date = extra || arg || anchorDate();
      const day = dayMap[date];
      ids = day ? (day.practice || []) : [];
      title = cnDate(date) + " 今日练习";
      desc = "即时反馈 · 做完一题看解析再进入下一题";
      minutes = "建议 " + ((day && day.intensity === "light") ? "8" : "25") + " 分钟";
    } else if (kind === "mock") {
      ids = META.mocks[arg] || [];
      title = arg === "m1" ? "全真模拟一" : "全真模拟二";
      desc = "先独立完成，交卷后统一判分；错题自动进入错题本";
      deferred = true; minutes = "建议 50 分钟 · 闭卷";
    } else if (kind === "chapter") {
      ids = QUESTIONS.filter(q => q.ch === arg).map(q => q.id);
      const c = chapterMap[arg];
      title = (c ? c.code + " " + c.short : arg) + " · 章节练习";
      desc = "即时反馈；可反复重做";
    } else if (kind === "kp") {
      ids = QUESTIONS.filter(q => q.kp === arg).map(q => q.id);
      title = (kpMap[arg] ? kpMap[arg].title : "知识点") + " · 关联题";
      desc = "即时反馈";
    } else if (kind === "wrong") {
      ids = Object.keys(state.wrong).filter(id => state.wrong[id].status === "open" && qMap[id]);
      title = "错题重做"; desc = "只做仍标记为未掌握的错题；连续答对两次会自动标记为已掌握";
    } else if (kind === "all") {
      ids = QUESTIONS.map(q => q.id); title = "全题库 · " + QUESTIONS.length + " 题"; desc = "即时反馈；覆盖全部章节";
    }
    return { key: kind + "/" + (arg || "") + "/" + (extra || ""), kind, arg, ids, title, desc, deferred, minutes };
  }
  function ensureQuizSession(quiz) {
    if (!quizSession || quizSession.key !== quiz.key) {
      quizSession = { key: quiz.key, ids: quiz.ids.slice(), idx: 0, drafts: {}, submitted: {}, finished: false, deferred: quiz.deferred, summaryShown: false };
    }
  }
  function quizHubHTML() {
    const date = anchorDate(), day = dayMap[date];
    const dailyCount = day ? (day.practice || []).length : 0;
    const openWrong = Object.keys(state.wrong).filter(id => state.wrong[id].status === "open").length;
    let html = '<div class="page-head"><div><div class="eyebrow">互动题库 · ' + QUESTIONS.length + ' 题</div><h1>用题检验，而不是用题安慰自己</h1><p class="lede">覆盖选择、判断、填空、简答/计算。先自己作答，再看解析；做错的题自动进入错题本，连续答对两次自动标记为已掌握。</p></div></div>';
    html += '<div class="quiz-hub-grid"><a class="quiz-hub-card" href="' + (dailyCount ? "#quiz/today/" + date : "#schedule") + '"><h3>今日练习 · ' + dailyCount + ' 题</h3><p>' + (dailyCount ? cnDate(date) + " 的配套练习，即时判分" : "今天没有新练习题，可前往全部日程") + '</p></a><a class="quiz-hub-card" href="#quiz/mock/m1"><h3>全真模拟一</h3><p>' + (META.mocks.m1.length) + ' 题 · 闭卷限时 50 分钟 · 交卷后统一判分</p></a><a class="quiz-hub-card" href="#quiz/mock/m2"><h3>全真模拟二</h3><p>' + (META.mocks.m2.length) + ' 题 · 覆盖后半重点 · 交卷后统一判分</p></a><a class="quiz-hub-card" href="#quiz/wrong"><h3>错题重做 · ' + openWrong + ' 题</h3><p>只做仍“未掌握”的题；答对两次自动过关</p></a><a class="quiz-hub-card" href="#quiz/all"><h3>全题库顺序刷</h3><p>共 ' + QUESTIONS.length + ' 题，按章节顺序排列</p></a><a class="quiz-hub-card" href="#wrong"><h3>查看错题本</h3><p>看题干、答案与解析，也可手动移出</p></a></div>';
    html += '<section class="panel"><h2>按章练习</h2><table class="chapter-table"><thead><tr><th>章节</th><th>知识点</th><th>题量</th><th>已做/正确率</th><th></th></tr></thead><tbody>' + CHAPTERS.map(c => {
      const qs = QUESTIONS.filter(q => q.ch === c.id);
      const answered = qs.filter(q => state.stats[q.id] && state.stats[q.id].attempts);
      const lastOk = answered.filter(q => state.stats[q.id].lastCorrect).length;
      return '<tr><td><strong>' + esc(c.code) + "</strong> " + esc(c.short) + '</td><td>' + KPS.filter(k => k.ch === c.id).length + '</td><td>' + qs.length + '</td><td>' + answered.length + "/" + qs.length + (answered.length ? " · 最近正确 " + lastOk + "/" + answered.length : "") + '</td><td><a class="btn btn-secondary btn-small" href="#quiz/chapter/' + c.id + '">开始</a></td></tr>';
    }).join("") + '</tbody></table></section>';
    return { html, title: "互动题库", active: "quiz", activeDate: date };
  }
  function paletteHTML(ids, session) {
    return '<div class="quiz-palette" aria-label="题号导航">' + ids.map((id, i) => {
      let cls = "";
      if (i === session.idx) cls += " current";
      if (session.submitted[id]) cls += session.submitted[id].correct ? " ok" : " bad";
      else if (session.deferred && session.drafts[id] !== undefined && session.drafts[id] !== "" && !(Array.isArray(session.drafts[id]) && !session.drafts[id].length)) cls += " answered";
      return '<button type="button" class="' + cls + '" data-quiz-jump="' + i + '" aria-label="跳到第 ' + (i + 1) + ' 题">' + (i + 1) + "</button>";
    }).join("") + "</div>";
  }
  function optionStateClass(q, i, raw, result) {
    let cls = "quiz-option";
    const selected = q.type === "multi" ? (Array.isArray(raw) && raw.map(Number).includes(i)) : Number(raw) === i;
    if (selected) cls += " selected";
    if (result) {
      cls += " locked";
      if (q.type === "multi") {
        const ans = q.answer.includes(i);
        if (ans) cls += " correct";
        else if (selected) cls += " wrong";
      } else if (q.type === "single" || q.type === "tf") {
        if (q.answer === i) cls += " correct";
        else if (selected) cls += " wrong";
      }
    }
    return cls;
  }
  function renderQuiz(kind, arg, extra) {
    const quiz = resolveQuiz(kind, arg, extra);
    // 错题重做时，最后一道题连续答对两次会立即被标为“已掌握”。
    // 仍然把当前这组题保留到本轮结束，确保用户能看到最后的判定与总结。
    if (kind === "wrong" && !quiz.ids.length && quizSession && quizSession.key === quiz.key && quizSession.ids.length) {
      quiz.ids = quizSession.ids.slice();
    }
    if (!quiz.ids.length) {
      const msg = kind === "wrong" ? "错题本里没有未掌握的题。保持住！" : "这一组没有题目。";
      return { html: '<div class="page-head"><div><div class="eyebrow"><a href="#quiz">互动题库</a> / 练习</div><h1>' + esc(quiz.title) + '</h1></div></div><div class="empty">' + msg + '<br><a href="#quiz">返回题库</a></div>', title: quiz.title, active: kind === "wrong" ? "wrong" : "quiz", activeDate: anchorDate() };
    }
    ensureQuizSession(quiz);
    const s = quizSession;
    let html = '<div class="quiz-shell"><div class="quiz-top"><div><div class="eyebrow"><a href="#' + (kind === "wrong" ? "wrong" : "quiz") + '">' + (kind === "wrong" ? "错题本" : "互动题库") + '</a> / ' + esc(quiz.minutes || quiz.desc) + '</div><h1>' + esc(quiz.title) + '</h1><div class="hint">' + esc(quiz.desc) + '</div></div><div class="quiz-progress">' + (s.finished ? "已交卷" : "第 " + (s.idx + 1) + " / " + s.ids.length + " 题") + '</div></div>';
    if (s.finished || s.summaryShown) {
      html += quizSummaryHTML(quiz, s);
      html += '<div class="btn-row" style="margin-top:14px"><button type="button" class="btn btn-secondary btn-small" data-quiz-redo="1">' + (s.deferred ? "重新做本套" : "从头再做本组") + '</button><a class="btn btn-ghost btn-small" href="' + (kind === "wrong" ? "#wrong" : "#quiz") + '">返回' + (kind === "wrong" ? "错题本" : "题库") + '</a></div></div>';
      return { html, title: quiz.title, active: kind === "wrong" ? "wrong" : "quiz", activeDate: anchorDate() };
    }
    const q = qMap[s.ids[s.idx]];
    const raw = s.drafts[q.id];
    const result = s.submitted[q.id];
    html += paletteHTML(s.ids, s);
    html += '<div class="quiz-card"><div class="kp-meta"><span class="badge">' + (q.type === "single" ? "单选" : q.type === "multi" ? "多选" : q.type === "tf" ? "判断" : q.type === "fill" ? "填空" : "简答/计算") + '</span><span class="badge ' + (q.difficulty === "提高" ? "warn" : "") + '">' + esc(q.difficulty) + '</span><span class="hint">' + esc(q.id.toUpperCase()) + ' · ' + esc(chapterMap[q.ch] ? chapterMap[q.ch].code : q.ch) + '</span></div><div class="quiz-stem">' + esc(q.stem) + '</div>';
    if (q.type === "single" || q.type === "multi" || q.type === "tf") {
      html += '<ul class="quiz-options">' + q.options.map((opt, i) => '<li><label class="' + optionStateClass(q, i, raw, result) + '"><input type="' + (q.type === "multi" ? "checkbox" : "radio") + '" name="opt-' + q.id + '" data-quiz-opt="' + i + '"' + ((q.type === "multi" ? Array.isArray(raw) && raw.map(Number).includes(i) : Number(raw) === i) ? " checked" : "") + (result ? " disabled" : "") + '><span class="letter">' + "ABCDEF"[i] + '.</span><span>' + esc(opt) + "</span></label></li>").join("") + "</ul>";
    } else if (q.type === "fill") {
      html += '<label class="hint" for="quizInput">填写答案：</label><br><input id="quizInput" class="quiz-input" type="text" data-quiz-input autocomplete="off" value="' + esc(raw || "") + '"' + (result ? " disabled" : "") + ' placeholder="输入后点提交">';
    } else {
      html += '<textarea id="quizInput" class="quiz-input quiz-short" data-quiz-input placeholder="先自己写要点/步骤，再提交；系统按关键词命中检查，并给出参考答案。"' + (result ? " disabled" : "") + '>' + esc(raw || "") + "</textarea>";
      if (!result) html += '<p class="hint" style="margin-top:5px">简答题不要求逐字一致：写出关键术语、方向和因果即可。命中 ≥60% 关键词即判定通过，仍请对照参考答案自查。</p>';
    }
    html += '<div class="quiz-actions">';
    if (!result) {
      html += '<button type="button" class="btn" data-quiz-submit="1">' + (s.deferred ? (s.idx === s.ids.length - 1 ? "交卷并查看结果" : "保存答案，下一题") : "提交答案") + "</button>";
    } else {
      if (s.idx > 0) html += '<button type="button" class="btn btn-ghost btn-small" data-quiz-prev="1">← 上一题</button>';
      if (s.idx < s.ids.length - 1) html += '<button type="button" class="btn btn-small" data-quiz-next="1">下一题 →</button>';
      else html += '<button type="button" class="btn btn-small" data-quiz-summary="1">查看本组总结 →</button>';
      html += '<span class="spacer"></span><span class="hint">错题已自动记入错题本</span>';
    }
    if (s.deferred && !result) {
      html += '<span class="spacer"></span>';
      if (s.idx > 0) html += '<button type="button" class="btn btn-ghost btn-small" data-quiz-prev="1">← 上一题</button>';
    }
    html += "</div>";
    if (result) html += quizFeedbackHTML(q, raw, result);
    html += '</div><div class="btn-row" style="margin-top:12px"><a class="btn btn-ghost btn-small" href="' + (kind === "wrong" ? "#wrong" : "#quiz") + '">退出练习（不保存未提交的作答）</a></div></div>';
    return { html, title: quiz.title, active: kind === "wrong" ? "wrong" : "quiz", activeDate: anchorDate() };
  }
  function quizFeedbackHTML(q, raw, result) {
    if (q.type === "short") {
      const hits = result.hits || [];
      return '<div class="feedback ' + (result.correct ? "correct" : "wrong") + '"><div class="verdict">' + (result.correct ? "关键词命中达标 ✓" : "关键词命中不足 ✗") + ' · 命中 ' + hits.filter(Boolean).length + "/" + hits.length + '</div><div class="keyword-list">' + hits.map((ok, i) => '<span class="' + (ok ? "hit" : "miss") + '">' + esc(q.keys[i][0]) + (ok ? " ✓" : " 未提到") + "</span>").join("") + '</div><p class="explain"><strong>参考答案：</strong></p><p class="model-answer">' + esc(q.model) + '</p><p class="explain"><strong>解析：</strong>' + esc(q.explain) + '</p><p class="hint" style="margin-top:6px">若你觉得自己的表述命中不足但意思正确，请按参考答案自查并在笔记中补充关键词。</p></div>';
    }
    return '<div class="feedback ' + (result.correct ? "correct" : "wrong") + '"><div class="verdict">' + (result.correct ? "回答正确 ✓" : "回答错误 ✗") + '</div><div>你的答案：' + esc(rawDisplay(q, raw)) + '</div>' + (result.correct ? "" : '<div><strong>正确答案：</strong>' + esc(answerDisplay(q)) + "</div>") + '<p class="explain"><strong>解析：</strong>' + esc(q.explain) + '</p><p class="explain"><a href="#learn/' + q.kp + '">回到知识点：' + esc(kpMap[q.kp] ? kpMap[q.kp].title : q.kp) + " →</a></p></div>";
  }
  function quizSummaryHTML(quiz, s) {
    const answeredIds = s.ids.filter(id => s.submitted[id]);
    const correct = answeredIds.filter(id => s.submitted[id].correct).length;
    const pct = answeredIds.length ? Math.round(correct / answeredIds.length * 100) : 0;
    let html = '<div class="quiz-summary"><div class="score-big">' + correct + " / " + s.ids.length + ' 题答对</div><div class="score-sub">' + (answeredIds.length < s.ids.length ? "作答 " + answeredIds.length + " 题 · " : "") + "正确率 " + pct + "%" + (s.deferred ? " · 模拟卷已交卷" : "") + '</div><div class="btn-row" style="margin-top:12px"><a class="btn btn-secondary btn-small" href="#wrong">看错题本</a><a class="btn btn-ghost btn-small" href="#quiz">返回题库</a></div>';
    html += '<div class="review-list"><h3 style="margin-top:18px">逐题回看（先自己说思路，再展开）</h3>';
    for (const id of s.ids) {
      const q = qMap[id], res = s.submitted[id], raw = s.drafts[id];
      html += '<details><summary><span class="mark ' + (!res ? "skip" : res.correct ? "ok" : "bad") + '">' + (!res ? "—" : res.correct ? "✓" : "✗") + "</span>" + esc(id.toUpperCase()) + " · " + esc(q.stem) + '</summary><div class="review-body"><p><strong>你的答案：</strong>' + esc(rawDisplay(q, raw)) + '</p><p><strong>参考答案：</strong>' + esc(answerDisplay(q)) + '</p><p><strong>解析：</strong>' + esc(q.explain) + '</p>' + (q.type === "short" ? '<p><strong>关键词：</strong>' + esc((res && res.hits ? res.hits.map((ok, i) => q.keys[i][0] + (ok ? "✓" : "未提")).join("；") : q.keys.map(g => g[0]).join("；"))) + "</p>" : "") + '<p><a href="#learn/' + q.kp + '">关联知识卡：' + esc(kpMap[q.kp] ? kpMap[q.kp].title : q.kp) + " →</a></p></div></details>";
    }
    html += "</div></div>";
    return html;
  }

  /* ---------- 错题本 ---------- */
  function renderWrong() {
    const entries = QUESTIONS.filter(q => state.wrong[q.id]);
    const open = entries.filter(q => state.wrong[q.id].status === "open");
    const mastered = entries.filter(q => state.wrong[q.id].status === "mastered");
    let html = '<div class="page-head"><div><div class="eyebrow">错题本 · 自动收录</div><h1>错题不是收藏品，要重做到能讲清</h1><p class="lede">答错的题会自动进入“未掌握”。重做时连续答对两次会自动标记为已掌握，也可以手动移出。建议先重做，再看解析。</p></div></div>';
    html += '<div class="btn-row" style="margin-bottom:14px"><a class="btn" href="#quiz/wrong">重做未掌握错题（' + open.length + '）</a><a class="btn btn-ghost" href="#quiz">返回题库</a></div>';
    if (!entries.length) return { html: html + '<div class="empty">还没有错题。开始做一组题，错题会自动出现在这里。</div>', title: "错题本", active: "wrong", activeDate: anchorDate() };
    const renderWrongItem = (q, isOpen) => {
      const w = state.wrong[q.id];
      return '<article class="wrong-item"><div class="kp-meta"><span class="badge ' + (isOpen ? "danger" : "ok") + '">' + (isOpen ? "未掌握" : "已掌握") + '</span><span class="badge">' + esc(q.id.toUpperCase()) + '</span><span class="badge">' + esc(chapterMap[q.ch] ? chapterMap[q.ch].code : q.ch) + '</span><span class="hint">累计错 ' + (w.count || 0) + " 次" + (w.lastWrong ? " · 最近 " + w.lastWrong : "") + '</span></div><div class="meta">' + esc(kpMap[q.kp] ? kpMap[q.kp].title : q.kp) + '</div><details><summary class="stem">' + esc(q.stem) + '</summary><div style="padding-top:8px"><p><strong>正确答案：</strong><span class="answer">' + esc(answerDisplay(q)) + '</span></p><p><strong>解析：</strong>' + esc(q.explain) + '</p><p><a href="#learn/' + q.kp + '">打开关联知识卡 →</a></p></div></details><div class="controls">' + (isOpen ? "" : "") + '<button type="button" class="btn btn-danger btn-small" data-wrong-remove="' + q.id + '">' + (isOpen ? "已掌握，移出错题本" : "删除这条记录") + '</button></div></article>';
    };
    html += '<h2>未掌握（' + open.length + '）</h2>' + (open.length ? open.map(q => renderWrongItem(q, true)).join("") : '<div class="empty">未掌握列表为空。</div>');
    if (mastered.length) html += '<h2 style="margin-top:22px">已掌握（' + mastered.length + '）</h2>' + mastered.map(q => renderWrongItem(q, false)).join("");
    return { html, title: "错题本", active: "wrong", activeDate: anchorDate() };
  }

  /* ---------- 学习记录 ---------- */
  function renderRecords() {
    const date = anchorDate();
    const q = getCardQueues(date);
    let totalTasks = 0, doneTasks = 0;
    for (const d of DAYS) { totalTasks += buildTasks(d).length; doneTasks += countDoneTasks(d); }
    const learned = Object.keys(state.cards).length;
    const answered = Object.keys(state.stats).length;
    const correctLast = Object.keys(state.stats).filter(id => state.stats[id].lastCorrect).length;
    const wrongOpen = Object.keys(state.wrong).filter(id => state.wrong[id].status === "open").length;
    const hlCount = Object.values(state.highlights).reduce((n, arr) => n + (Array.isArray(arr) ? arr.length : 0), 0);
    let html = '<div class="page-head"><div><div class="eyebrow">学习记录 · 本机自动保存</div><h1>看见积累，也看见漏洞</h1><p class="lede">所有记录仅保存在当前浏览器的 localStorage，不上传服务器。换设备/浏览器前请先导出进度 JSON；回到原浏览器再导入即可继续。</p></div></div>';
    html += '<div class="record-grid"><div class="stat-box"><strong>' + doneTasks + " / " + totalTasks + '</strong><span>全程任务完成</span></div><div class="stat-box"><strong>' + learned + " / " + CARDS.length + '</strong><span>已学记忆卡</span></div><div class="stat-box"><strong>' + q.due.length + '</strong><span>当前到期卡</span></div><div class="stat-box"><strong>' + answered + " / " + QUESTIONS.length + '</strong><span>已做过的题</span></div><div class="stat-box"><strong>' + wrongOpen + '</strong><span>未掌握错题</span></div><div class="stat-box"><strong>' + hlCount + '</strong><span>高亮片段</span></div></div>';
    html += '<section class="panel"><h2>按天进度</h2><table class="record-table"><thead><tr><th>日期</th><th>阶段</th><th>主题</th><th>任务</th></tr></thead><tbody>' + DAYS.map(d => '<tr><td>' + shortDate(d.date) + " " + d.weekday + '</td><td>' + esc(phaseMap[d.phase].name) + '</td><td>' + esc(d.title) + '</td><td>' + countDoneTasks(d) + "/" + buildTasks(d).length + '</td></tr>').join("") + '</tbody></table></section>';
    html += '<section class="panel"><h2>数据管理</h2><p>修改任务勾选、高亮、卡片、答题后会自动写入本机。可以把进度备份为 JSON 文件，在另一个浏览器导入继续。</p><div class="btn-row"><button type="button" class="btn" data-action="export-progress">导出进度 JSON</button><label class="btn btn-secondary" for="importFile">导入进度 JSON</label><input id="importFile" type="file" accept="application/json,.json" hidden><button type="button" class="btn btn-danger" data-action="reset-progress">清空本机进度</button></div><p class="hint" style="margin-top:10px">当前已记录：' + answered + ' 道题的最近结果（最近一次正确 ' + correctLast + ' 道）；高亮 ' + hlCount + ' 段；任务 ' + doneTasks + ' 项。</p></section>';
    return { html, title: "学习记录", active: "records", activeDate: date };
  }
  function exportProgress() {
    const blob = new Blob([JSON.stringify(state, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url; a.download = "网络安全技术_复习进度_" + anchorDate() + ".json";
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    toast("已导出进度文件，请妥善保存");
  }
  function importProgressFile(file) {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed = JSON.parse(String(reader.result));
        if (!parsed || typeof parsed !== "object" || !parsed.cards || !parsed.tasks) throw new Error("格式不符");
        state = normalizeState(parsed);
        saveState();
        toast("进度导入成功");
        renderRoute();
      } catch (_) { toast("导入失败：请选择本网站导出的进度 JSON 文件"); }
    };
    reader.readAsText(file, "utf-8");
  }

  /* ---------- 全部日程与 PPT ---------- */
  function renderSchedule() {
    let html = '<div class="page-head"><div><div class="eyebrow">12.18 → 1.8 · 22 天</div><h1>先搭框架，再精学，按记忆曲线回来</h1><p class="lede">' + esc(META.examNote) + ' 12.21–12.27 是轻量维持期：每天约 25–30 分钟，只做短时回忆、少量卡片和小测；12.28 起再进入精学。</p></div></div>';
    html += '<section class="panel"><h2>这套安排为什么这样排</h2><ul class="method-list">' + META.method.map(x => "<li>" + esc(x) + "</li>").join("") + '</ul></section>';
    for (const ph of META.phases) {
      const ds = DAYS.filter(d => d.phase === ph.id);
      html += '<section class="schedule-phase ' + ph.id + '"><h2>' + esc(ph.name) + '</h2><div class="range">' + shortDate(ph.start) + (ph.start !== ph.end ? " – " + shortDate(ph.end) : "") + " · 约 " + ds.reduce((n, d) => n + taskMinutes(d), 0) + ' 分钟总量</div><p>' + esc(ph.desc) + '</p><div class="schedule-days">' + ds.map(d => '<a class="schedule-day ' + d.intensity + '" href="#today/' + d.date + '"><b>' + shortDate(d.date) + " " + d.weekday + "</b>" + esc(d.title) + '<span class="st">' + taskMinutes(d) + " 分钟" + (d.intensity === "light" ? " · 轻量" : d.date === META.exam ? " · 考试日" : "") + "</span></a>").join("") + '</div></section>';
    }
    return { html, title: "全部日程", active: "schedule", activeDate: anchorDate() };
  }
  function renderPpt(docId, page) {
    const doc = docMap[docId];
    if (!doc) return { html: '<div class="empty">未找到课件。<a href="#schedule">回到日程</a></div>', title: "课件", active: "", activeDate: anchorDate() };
    const file = "assets/slides/" + doc.file;
    const pageNum = page && /^\d+$/.test(page) ? Number(page) : null;
    const hash = pageNum ? "#page=" + pageNum + "&view=FitH" : "";
    const title = doc.code + " · " + doc.title;
    const html = '<div class="ppt-head"><div><div class="eyebrow"><a href="#schedule">全部日程</a> / 完整 PPT</div><h1>' + esc(title) + '</h1><p>原始文件：' + esc(doc.original) + (pageNum ? " · 已请求跳到第 " + pageNum + " 页" : "") + '</p></div><div class="btn-row"><a class="btn btn-small" href="' + file + hash + '" target="_blank" rel="noopener">新标签打开原件' + (pageNum ? "（P" + pageNum + "）" : "") + '</a><a class="btn btn-secondary btn-small" href="' + file + '" download>下载 PDF</a></div></div>';
    return { html: html + '<iframe class="pdf-frame" src="' + file + hash + '" title="' + esc(title) + ' 原始课件"></iframe><p class="file-note">内嵌显示的是浏览器自带 PDF 阅读器。完整课件为原始 PDF 文件；若浏览器未显示内嵌内容，请点击“新标签打开原件”。可通过地址栏修改末尾页码，例如 <code>#ppt/ch4/45</code>。</p>', title, active: "", activeDate: anchorDate(), docId };
  }

  /* ---------- 路由与渲染 ---------- */
  function parseHash() {
    let raw = location.hash.replace(/^#/, "");
    if (!raw) return { name: "today", args: [] };
    raw = raw.split("?")[0];
    let parts;
    try { parts = raw.split("/").map(p => decodeURIComponent(p)); } catch (_) { parts = raw.split("/"); }
    return { name: parts[0] || "today", args: parts.slice(1) };
  }
  function routeView(route) {
    const a = route.args;
    switch (route.name) {
      case "today": {
        const date = a[0] && dayMap[a[0]] ? a[0] : anchorDate();
        return renderToday(date);
      }
      case "schedule": return renderSchedule();
      case "map": return renderMap(a[0] || null);
      case "library": return renderLibrary(a[0] || null);
      case "learn": return renderLearn(a[0] || "");
      case "cards": return a[0] === "study" ? renderCardsStudy(a[1] || anchorDate()) : renderCardsHub();
      case "quiz":
        if (!a.length) return quizHubHTML();
        if (a[0] === "today") return renderQuiz("today", a[1] || anchorDate());
        if (a[0] === "mock") return renderQuiz("mock", a[1] || "m1");
        if (a[0] === "chapter") return renderQuiz("chapter", a[1] || "ch1");
        if (a[0] === "kp") return renderQuiz("kp", a[1] || "");
        if (a[0] === "wrong") return renderQuiz("wrong", "");
        if (a[0] === "all") return renderQuiz("all", "");
        return { html: '<div class="empty">未知练习入口。<a href="#quiz">返回题库</a></div>', title: "互动题库", active: "quiz", activeDate: anchorDate() };
      case "wrong": return renderWrong();
      case "records": return renderRecords();
      case "ppt": return renderPpt(a[0] || "final", a[1]);
      default: return { html: '<div class="empty">页面不存在。<a href="#today">回到今日学习</a></div>', title: "未找到", active: "today", activeDate: anchorDate() };
    }
  }
  function renderRoute(opts) {
    opts = opts || {};
    const route = parseHash();
    if (lastRouteName && lastRouteName !== route.name) {
      if (lastRouteName === "quiz" && route.name !== "quiz") quizSession = null;
      if (lastRouteName === "cards" && route.name !== "cards") cardSession = null;
    }
    lastRouteName = route.name;
    const view = routeView(route);
    document.getElementById("main").innerHTML = view.html;
    document.getElementById("crumb").textContent = view.title;
    document.title = view.title + " · 网络安全技术期末复习";
    renderSidebar(view.active, view.activeDate, view.docId || "");
    closeSidebar();
    if (!opts.keepScroll) window.scrollTo(0, 0);
  }
  function rerenderQuizKeepScroll() {
    const y = window.scrollY;
    renderRoute({ keepScroll: true });
    window.scrollTo(0, y);
  }

  /* ---------- 事件处理 ---------- */
  function handleCardRate(r, id, date) {
    const valid = ["again", "hard", "good", "easy"];
    if (!valid.includes(r) || !cardMap[id] || !cardSession) return;
    state.cards[id] = scheduleCard(id, r, date);
    saveState();
    cardSession.revealed = false;
    cardSession.idx += 1;
    if (r === "again") cardSession.queue.push(id);
    renderRoute({ keepScroll: true });
    if (r === "again") toast("已放回本组队尾，今天稍后再见一次。");
  }
  function handleQuizOption(input) {
    if (!quizSession || quizSession.finished) return;
    const q = qMap[quizSession.ids[quizSession.idx]];
    const i = Number(input.dataset.quizOpt);
    if (q.type === "multi") {
      let arr = Array.isArray(quizSession.drafts[q.id]) ? quizSession.drafts[q.id].map(Number) : [];
      if (arr.includes(i)) arr = arr.filter(x => x !== i); else arr.push(i);
      quizSession.drafts[q.id] = arr.sort((a, b) => a - b);
    } else {
      quizSession.drafts[q.id] = i;
    }
    input.closest(".quiz-options").querySelectorAll(".quiz-option").forEach((label, idx) => {
      const cb = label.querySelector("input");
      label.classList.toggle("selected", cb && cb.checked);
      void idx;
    });
  }
  function submitQuizCurrent() {
    if (!quizSession) return;
    const q = qMap[quizSession.ids[quizSession.idx]];
    const raw = quizSession.drafts[q.id];
    const missing = raw === undefined || raw === "" || (Array.isArray(raw) && raw.length === 0);
    if (missing) { toast("请先作答，再提交或进入下一题。"); return; }
    if (quizSession.deferred) {
      if (quizSession.idx < quizSession.ids.length - 1) {
        quizSession.idx += 1; rerenderQuizKeepScroll(); window.scrollTo(0, 0);
      } else {
        const miss = quizSession.ids.findIndex(id => { const x = quizSession.drafts[id]; return x === undefined || x === "" || (Array.isArray(x) && !x.length); });
        if (miss !== -1) { quizSession.idx = miss; toast("还有题目未作答，已跳到第 " + (miss + 1) + " 题。"); rerenderQuizKeepScroll(); window.scrollTo(0, 0); return; }
        for (const id of quizSession.ids) {
          const qq = qMap[id], rr = evaluateQuestion(qq, quizSession.drafts[id]);
          quizSession.submitted[id] = rr;
          recordAttempt(qq, quizSession.drafts[id], rr);
        }
        quizSession.finished = true; rerenderQuizKeepScroll(); window.scrollTo(0, 0);
      }
      return;
    }
    const res = evaluateQuestion(q, raw);
    quizSession.submitted[q.id] = res;
    recordAttempt(q, raw, res);
    rerenderQuizKeepScroll();
  }
  function nextQuizQuestion() {
    if (!quizSession) return;
    if (quizSession.idx < quizSession.ids.length - 1) { quizSession.idx += 1; rerenderQuizKeepScroll(); window.scrollTo(0, 0); }
  }
  function prevQuizQuestion() {
    if (!quizSession) return;
    if (quizSession.idx > 0) { quizSession.idx -= 1; rerenderQuizKeepScroll(); window.scrollTo(0, 0); }
  }
  function resetQuizSession() {
    if (!quizSession) return;
    quizSession.drafts = {}; quizSession.submitted = {}; quizSession.finished = false; quizSession.summaryShown = false; quizSession.idx = 0;
    renderRoute({ keepScroll: true }); window.scrollTo(0, 0);
  }

  function onClick(e) {
    const colorBtn = e.target.closest("[data-hlcolor]");
    if (colorBtn) { applyHighlight(colorBtn.getAttribute("data-hlcolor")); return; }
    if (e.target.closest("#hlbar")) return;

    const scrollBtn = e.target.closest("[data-scroll]");
    if (scrollBtn) { scrollToEl(scrollBtn.getAttribute("data-scroll")); return; }

    const quizJump = e.target.closest("[data-quiz-jump]");
    if (quizJump && quizSession) { quizSession.idx = Number(quizJump.getAttribute("data-quiz-jump")); quizSession.summaryShown = false; rerenderQuizKeepScroll(); window.scrollTo(0, 0); return; }

    if (e.target.closest("[data-quiz-submit]")) { submitQuizCurrent(); return; }
    if (e.target.closest("[data-quiz-next]")) { nextQuizQuestion(); return; }
    if (e.target.closest("[data-quiz-prev]")) { prevQuizQuestion(); return; }
    if (e.target.closest("[data-quiz-summary]")) { if (quizSession) { quizSession.summaryShown = true; rerenderQuizKeepScroll(); window.scrollTo(0, 0); } return; }
    if (e.target.closest("[data-quiz-redo]")) { resetQuizSession(); return; }

    const flip = e.target.closest('[data-action="flip-card"]');
    if (flip && cardSession) { cardSession.revealed = true; renderRoute({ keepScroll: true }); return; }
    const restartCards = e.target.closest('[data-action="restart-cards"]');
    if (restartCards) { cardSession = null; renderRoute({ keepScroll: true }); return; }
    const rate = e.target.closest("[data-rate]");
    if (rate) { handleCardRate(rate.getAttribute("data-rate"), rate.getAttribute("data-card"), rate.getAttribute("data-date")); return; }

    const wrongRemove = e.target.closest("[data-wrong-remove]");
    if (wrongRemove) {
      const id = wrongRemove.getAttribute("data-wrong-remove");
      delete state.wrong[id]; saveState(); toast("已移出错题本"); renderRoute({ keepScroll: true }); return;
    }
    const mmModule = e.target.closest("[data-mm-module]");
    if (mmModule) {
      document.querySelectorAll(".mm-node.selected").forEach(el => el.classList.remove("selected"));
      mmModule.classList.add("selected");
      const m = C.mindmap.modules.find(x => x.id === mmModule.getAttribute("data-mm-module"));
      if (m) showMindDetail("<h3>" + esc(m.title) + "</h3><p>" + esc(m.summary) + '</p><p class="hint">继续点击下面的章节看概要；或直接进入章节导图。</p><div class="btn-row">' + m.chapters.map(cid => '<a class="pill" href="#map/' + cid + '">' + esc(chapterMap[cid].code) + " " + esc(chapterMap[cid].short) + " →</a>").join("") + "</div>");
      return;
    }
    const mmChapter = e.target.closest("[data-mm-chapter]");
    if (mmChapter) {
      document.querySelectorAll(".mm-node.selected").forEach(el => el.classList.remove("selected"));
      mmChapter.classList.add("selected");
      const cid = mmChapter.getAttribute("data-mm-chapter"), c = chapterMap[cid];
      const kps = KPS.filter(k => k.ch === cid);
      showMindDetail("<h3>" + esc(c.code + " " + c.title) + "</h3><p>" + esc(c.summary) + '</p><p class="hint">本章有 ' + kps.length + " 张知识卡，其中必须拿下的期末勾画重点：" + kps.filter(k => k.priority === 3).map(k => "《" + esc(k.title) + "》").join("、") + '。</p><div class="btn-row"><a class="btn btn-small" href="#map/' + cid + '">进入本章导图 →</a><a class="btn btn-secondary btn-small" href="#library/' + cid + '">看全部知识卡</a></div>');
      return;
    }
    const mmLeaf = e.target.closest("[data-kp]");
    if (mmLeaf) {
      document.querySelectorAll(".mm-leaf.selected").forEach(el => el.classList.remove("selected"));
      mmLeaf.classList.add("selected");
      const kp = kpMap[mmLeaf.getAttribute("data-kp")];
      if (kp) showMindDetail("<h3>" + esc(kp.title) + "</h3><div class=\"kp-meta\">" + priorityBadge(kp.priority) + (kp.finalPages && kp.finalPages.length ? '<span class="badge warn">期末勾画 P' + pageLabel(kp.finalPages) + "</span>" : "") + '</div><p>' + esc(kp.memory || "") + '</p><p class="hint">提示：' + esc(kp.pitfall || "先合上书回忆要点，再打开知识卡核对。") + '</p><div class="btn-row"><a class="btn btn-small" href="#learn/' + kp.id + '">打开知识卡 →</a></div>');
      return;
    }
    const action = e.target.closest("[data-action]");
    if (action) {
      if (action.getAttribute("data-action") === "export-progress") { exportProgress(); return; }
      if (action.getAttribute("data-action") === "reset-progress") {
        if (window.confirm("确定清空本机全部学习进度吗？任务、卡片、错题、高亮和笔记都会删除，且无法恢复。建议先导出备份。")) {
          state = defaultState(); saveState(); quizSession = null; cardSession = null; toast("本机进度已清空"); renderRoute();
        }
        return;
      }
    }
    if (e.target === document.getElementById("overlay")) { closeSidebar(); return; }
    // 点击侧栏链接后自动收起移动端侧栏
    const sideLink = e.target.closest("#sidebar a[href]");
    if (sideLink && window.matchMedia("(max-width: 900px)").matches) closeSidebar();
  }

  function onChange(e) {
    const t = e.target;
    if (t.classList.contains("task-check")) {
      const date = t.getAttribute("data-date"), id = t.getAttribute("data-task");
      setTask(date, id, t.checked); saveState();
      const row = t.closest(".task"); if (row) row.classList.toggle("done", t.checked);
      updateTodayProgress(date);
      return;
    }
    if (t.matches("[data-quiz-opt]")) { handleQuizOption(t); return; }
    if (t.id === "importFile") { importProgressFile(t.files && t.files[0]); return; }
  }
  function onInput(e) {
    const t = e.target;
    if (t.matches && t.matches("[data-dump]")) {
      const date = t.getAttribute("data-date"), kind = t.getAttribute("data-dump");
      const d = ensureDump(date); d[kind] = t.value;
      if (kind === "recall" && t.value.trim().length >= 8 && !isTaskDone(date, "warmup")) {
        setTask(date, "warmup", true); const cb = document.querySelector('.task-check[data-date="' + date + '"][data-task="warmup"]'); if (cb) { cb.checked = true; const row = cb.closest(".task"); if (row) row.classList.add("done"); } updateTodayProgress(date);
      }
      if (kind === "exit" && t.value.trim().length >= 12 && !isTaskDone(date, "exit")) {
        setTask(date, "exit", true); const cb = document.querySelector('.task-check[data-date="' + date + '"][data-task="exit"]'); if (cb) { cb.checked = true; const row = cb.closest(".task"); if (row) row.classList.add("done"); } updateTodayProgress(date);
      }
      saveState(); return;
    }
    if (quizSession && t.matches && t.matches("[data-quiz-input]")) {
      const q = qMap[quizSession.ids[quizSession.idx]];
      if (q) quizSession.drafts[q.id] = t.value;
    }
  }
  function init() {
    renderSidebar("today", anchorDate(), "");
    renderRoute();
    document.getElementById("menuBtn").addEventListener("click", openSidebar);
    document.getElementById("closeSide").addEventListener("click", closeSidebar);
    document.getElementById("overlay").addEventListener("click", closeSidebar);
    const bar = document.getElementById("hlbar");
    bar.addEventListener("mousedown", e => e.preventDefault());
    document.addEventListener("click", onClick);
    document.addEventListener("change", onChange);
    document.addEventListener("input", onInput);
    document.addEventListener("mouseup", e => {
      if (e.target.closest && e.target.closest("#hlbar")) return;
      if (e.target.closest && e.target.closest("input,textarea,select")) { hideHighlightBar(); return; }
      setTimeout(inspectSelection, 0);
    });
    document.addEventListener("keyup", e => { if (e.shiftKey || e.key === "Shift") setTimeout(inspectSelection, 0); });
    document.addEventListener("mousedown", e => {
      if (!e.target.closest || !e.target.closest("#hlbar")) {
        if (!e.target.closest || !e.target.closest(".hl-text")) hideHighlightBar();
      }
    });
    window.addEventListener("scroll", () => { if (!document.getElementById("hlbar").hidden) hideHighlightBar(); }, { passive: true });
    window.addEventListener("hashchange", () => { hideHighlightBar(); renderRoute(); });
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init); else init();
})();
