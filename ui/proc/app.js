/* 后台监控仪 V0.0.1 — 界面逻辑。
 * 宿主推送：meta / stat / tasks / startup / view / dock-state / width-state /
 *           settings-state / autostart-state / close-result
 * 界面回传：drag / resize / resize-edge / refresh / state / close /
 *           settings / autostart / pin / kill
 */
(() => {
  "use strict";

  const inHost = !!(window.chrome && window.chrome.webview);
  const $ = (id) => document.getElementById(id);
  if (inHost) {
    document.documentElement.classList.add("in-host");
    document.body.classList.add("in-host");
  }

  const RULES = window.PM_RULES || [];
  const JUDGE = window.PM_JUDGE || null;
  const CATS = { sys: "系统", drv: "驱动硬件", sec: "安全软件", own: "你的工具", work: "常用软件", game: "游戏", bg: "后台程序", net: "网络远程", upd: "更新检查", misc: "其他" };
  const CAT_TIPS = {
    sys: "Windows 自己的进程，不用管。",
    drv: "硬件驱动或厂商工具，一般不用管。",
    sec: "安全软件。结束它的进程可能让电脑失去保护。",
    own: "你自己写的工具。",
    work: "你自己装的常用软件，不用时直接关掉窗口即可。",
    game: "游戏或游戏平台。",
    bg: "安装其他软件时附带进来的后台程序。",
    net: "网络或远程控制类软件。",
    upd: "检查更新的后台程序。",
    misc: "暂时没有收录说明的程序。"
  };
  const HOW_DEFAULT = {
    sys: "不要结束。",
    drv: "不要结束。",
    sec: "不要结束。",
    own: "在它自己的界面里关掉，或结束对应脚本。",
    work: "关掉它的窗口即可；不想开机自启可在「开机自动启动的程序」里关掉。",
    game: "关掉游戏窗口；平台后台可在设置里关开机自启。",
    bg: "若确认不用，可在设置打开「允许关闭」后点关闭；或去它的设置关掉开机自启。",
    net: "先确认没有正在传输的文件，再关窗口或退出托盘图标。",
    upd: "可在对应软件设置里关掉自动更新检查。",
    misc: "先查清楚是什么，再决定要不要关。"
  };

  const SELF_KEYS = new Set(["desktopmon", "procmon"]);
  const isSelfKey = (k) => SELF_KEYS.has(k);
  const INTERP = new Set(["python", "pythonw", "node", "cmd", "powershell", "pwsh", "wscript", "cscript"]);
  const INHERIT = new Set(["python", "pythonw", "node", "cmd", "powershell", "pwsh", "conhost", "crashpad_handler", "crashpad_handler_", "browser"]);

  const DEFAULT_CFG = {
    refreshSec: 5,
    edgeHide: true,
    glass: "standard",
    expandOnStart: false,
    showAdvice: true,
    showCpu: true,
    showMem: true,
    showTasks: true,
    showStartup: true,
    topCpu: 4,
    topMem: 5,
    burnCores: 0.2,
    minAgeMin: 30,
    allowKill: false,
    muted: []
  };

  const S = {
    meta: new Map(), stat: new Map(), keys: new Map(), defs: new Map(), apps: new Map(), ema: new Map(),
    sys: null, tasks: null, startup: null, now: Date.now() / 1000, otherEma: null, error: "",
    open: { cpu: null, mem: null, task: null, startup: null, advice: null, lookup: null },
    expanded: false, lastH: 0, width: 312,
    settingsOpen: false, setTab: "general",
    cfg: Object.assign({}, DEFAULT_CFG),
    autostart: false,
    dockSide: "none", tucked: false,
    pendingClose: null
  };

  const BY_NAME = new Map();
  const BY_PREFIX = [];
  const BY_PATH = [];
  const BY_SCRIPT = [];
  const BY_UDD = [];
  for (const r of RULES) {
    (r.names || []).forEach((n) => { if (!BY_NAME.has(n)) BY_NAME.set(n, r); });
    if (r.prefix) BY_PREFIX.push(r);
    if (r.paths) BY_PATH.push(r);
    if (r.scripts) BY_SCRIPT.push(r);
    if (r.udd) BY_UDD.push(r);
  }
  const SYS_DEF = { key: "winsys", name: "Windows 系统组件", cat: "sys", tip: CAT_TIPS.sys, what: "Windows 自己的系统进程。", effect: "结束后系统可能不稳定，不要动。" };
  const WEBVIEW_DEF = { key: "webview", name: "内嵌网页界面（WebView2）", cat: "misc", tip: "某个程序内嵌的网页界面，没认出属于谁。", what: "某个程序内嵌的网页界面。", effect: "对应窗口可能异常。" };

  function ruleFor(m) {
    const n = m.n;
    const dir = m.dir;
    if (n === "msedgewebview2") {
      const u = (m.x || "").toLowerCase();
      for (const r of BY_UDD) {
        if (r.udd.some((k) => u.includes(k))) return r;
      }
      if (u.includes("microsoftwindows.client.cbs")) return SYS_DEF;
      return WEBVIEW_DEF;
    }
    if (m.x && INTERP.has(n)) {
      const x = m.x.toLowerCase();
      for (const r of BY_SCRIPT) {
        if (r.scripts.some((k) => x.includes(k))) return r;
      }
    }
    const hit = BY_NAME.get(n);
    if (hit) return hit;
    for (const r of BY_PREFIX) {
      const ps = Array.isArray(r.prefix) ? r.prefix : [r.prefix];
      if (ps.some((p) => n.startsWith(p))) return r;
    }
    for (const r of BY_PATH) {
      if (r.paths.some((k) => dir.includes(k))) return r;
    }
    return null;
  }

  function fallbackDef(m) {
    if (INTERP.has(m.n)) {
      const kind = m.n === "python" || m.n === "pythonw" ? "Python" : m.n === "node" ? "Node.js"
        : m.n === "powershell" || m.n === "pwsh" ? "PowerShell" : "命令行脚本";
      if (m.x) return { key: "x:" + m.n + ":" + m.x.toLowerCase(), name: kind + " · " + m.x, cat: "own", tip: "脚本程序：" + m.x, what: "脚本程序：" + m.x, effect: "这次运行会停掉。", known: false };
      return { key: "x:" + m.n, name: kind, cat: "misc", tip: "脚本程序，没带脚本名。", what: "脚本程序，没带脚本名。", effect: "这次运行会停掉。", known: false };
    }
    if (m.n === "conhost") return SYS_DEF;
    if (m.n === "crashpad_handler" || m.n === "crashpad_handler_") {
      return { key: "crashpad", name: "崩溃上报进程（没找到主程序）", cat: "misc", tip: "主程序已经退出了，它被留下来。", what: "主程序退出后留下的崩溃上报进程。", effect: "关掉即可，一般不影响别的。", known: true };
    }
    if (!m.dir || m.dir.indexOf("c:\\windows\\") === 0) return SYS_DEF;
    const desc = (m.d || "").trim();
    const company = (m.co || "").trim();
    const product = (m.prod || "").trim();
    const svc = (m.svc || "").trim();
    let what = "";
    if (product && company) what = "这是「" + product + "」的后台程序，由 " + company + " 发行。";
    else if (product) what = "这是「" + product + "」的后台程序。";
    else if (company) what = "由 " + company + " 发行的程序。";
    else if (desc) what = "文件说明写的是「" + desc + "」。";
    else what = "暂时没在对照表里找到说明。";
    if (svc) what += " " + svc;
    return {
      key: "x:" + m.n + ":" + (m.dir || "").slice(-40),
      name: product || desc || m.n,
      cat: "misc",
      tip: CAT_TIPS.misc,
      what,
      effect: "不确定关掉会怎样，建议先查一查。",
      how: "先点「查一查」或上网搜进程名，确认后再决定。",
      known: false
    };
  }

  function resolve(pid, depth) {
    if (S.keys.has(pid)) return S.keys.get(pid);
    const m = S.meta.get(pid);
    if (!m) return null;
    let def = ruleFor(m);
    if (!def && depth < 5 && m.pp && m.pp !== pid && INHERIT.has(m.n)) {
      const parentKey = resolve(m.pp, depth + 1);
      const parentDef = parentKey ? S.defs.get(parentKey) : null;
      if (parentDef && parentDef.cat !== "sys") def = parentDef;
    }
    if (!def) def = fallbackDef(m);
    if (!S.defs.has(def.key)) S.defs.set(def.key, def);
    S.keys.set(pid, def.key);
    return def.key;
  }

  function buildApps() {
    S.keys.clear();
    const apps = new Map();
    for (const [pid, st] of S.stat) {
      const key = resolve(pid, 0);
      if (!key) continue;
      const m = S.meta.get(pid);
      let a = apps.get(key);
      if (!a) {
        a = { key, def: S.defs.get(key), procs: [], names: new Set(), cores: 0, mem: 0, win: false, oldest: Infinity, maxAvg: 0, pids: [] };
        apps.set(key, a);
      }
      a.procs.push({ n: m.n, mem: st[1], pid });
      a.names.add(m.n);
      a.pids.push(pid);
      if (st[0] != null) a.cores += st[0];
      a.mem += st[1];
      if (st[2]) a.win = true;
      if (m.s > 0 && m.s < a.oldest) a.oldest = m.s;
      if (st[3] > 0 && m.s > 0) {
        const age = S.now - m.s;
        if (age > 60) {
          const avg = st[3] / age;
          if (avg > a.maxAvg) a.maxAvg = avg;
        }
      }
    }
    const live = new Set();
    for (const a of apps.values()) {
      live.add(a.key);
      const prev = S.ema.get(a.key);
      a.sm = prev == null ? a.cores : prev * 0.5 + a.cores * 0.5;
      S.ema.set(a.key, a.sm);
      a.age = a.oldest < Infinity ? Math.max(0, S.now - a.oldest) : NaN;
      a.orphan = false;
      const mains = a.def && a.def.main;
      if (mains && mains.length) {
        const liveNames = a.names;
        a.orphan = !mains.some((n) => liveNames.has(String(n).toLowerCase()));
      }
    }
    for (const k of Array.from(S.ema.keys())) if (!live.has(k)) S.ema.delete(k);
    S.apps = apps;
  }

  function setText(el, text) {
    if (el && el.textContent !== text) el.textContent = text;
  }
  function setWidth(el, pct) {
    if (!el) return;
    const w = Math.max(0, Math.min(100, pct)).toFixed(0) + "%";
    if (el.style.width !== w) el.style.width = w;
  }
  function fmtInt(n) { return Math.round(n).toLocaleString("en-US"); }
  function fmtMem(mb) { return mb >= 1024 ? (mb / 1024).toFixed(1) + " GB" : Math.round(mb) + " MB"; }
  function fmtCores(c) {
    if (c < 0.05) return "≈ 0";
    if (c < 0.1) return "< 0.1 核";
    return c.toFixed(1) + " 核";
  }
  function fmtDur(sec) {
    if (!(typeof sec === "number" && isFinite(sec))) return "未知";
    const d = Math.floor(sec / 86400);
    if (d >= 1) return d + " 天";
    const h = Math.floor(sec / 3600);
    if (h >= 1) return h + " 小时";
    return Math.max(1, Math.floor(sec / 60)) + " 分钟";
  }

  function toast(msg) {
    const el = $("toast");
    if (!el) return;
    setText(el, msg);
    el.classList.add("is-on");
    clearTimeout(el._t);
    el._t = setTimeout(() => el.classList.remove("is-on"), 2600);
  }

  function post(o) {
    const embedded = window.parent && window.parent !== window;
    const isResize = o && o.type === "resize";
    if (inHost && !(embedded && isResize)) window.chrome.webview.postMessage(JSON.stringify(o));
    if (embedded) {
      try { window.parent.postMessage(o, "*"); } catch (e) {}
    }
  }

  function applyGlass() {
    const shell = $("shell");
    const g = S.cfg.glass || "standard";
    shell.setAttribute("data-glass", g === "clear" ? "clear" : g === "solid" ? "solid" : "standard");
  }

  function applyColumns() {
    const shell = $("shell");
    shell.classList.toggle("is-cols-2", S.width >= 440 && S.width < 640);
    shell.classList.toggle("is-cols-3", S.width >= 640);
    shell.style.setProperty("--shell-w", S.width + "px");
  }

  function setPinned() {
    post({ type: "pin", on: S.settingsOpen || S.expanded });
  }

  function detailBlocks(a) {
    if (a.sys) {
      return [
        { k: "它是什么", t: "Windows 自己的进程、系统内核，以及当前权限读不到占用的进程。" },
        { k: "现在的情况", t: a.count ? ("共 " + a.count + " 个进程，内存 " + fmtMem(a.mem)) : "系统汇总。" },
        { k: "关掉会怎样", t: "不要结束。系统可能不稳定。" },
        { k: "怎么处理", t: "不用管。" }
      ];
    }
    const def = a.def || {};
    const byName = new Map();
    for (const p of a.procs) {
      let e = byName.get(p.n);
      if (!e) { e = { n: p.n, c: 0, mem: 0 }; byName.set(p.n, e); }
      e.c++; e.mem += p.mem;
    }
    const top = Array.from(byName.values()).sort((x, y) => y.mem - x.mem);
    const shown = top.slice(0, 4).map((e) => e.n + (e.c > 1 ? " ×" + e.c : "")).join("、");
    const facts = [];
    facts.push("包含 " + shown + (top.length > 4 ? " 等" : "") + "（共 " + a.procs.length + " 个进程）");
    if (a.oldest < Infinity) facts.push("已运行 " + fmtDur(S.now - a.oldest));
    facts.push("内存 " + fmtMem(a.mem));
    if (a.maxAvg >= 0.05) facts.push("启动以来平均 " + fmtCores(a.maxAvg));
    if (a.win) facts.push("有打开的窗口");
    else facts.push("没有可见窗口");
    if (a.orphan) facts.push("主程序已经退出，这是残留后台");

    const what = def.what || def.tip || CAT_TIPS[def.cat] || "暂时没有更详细的说明。";
    const effect = def.closeEffect || def.effect || "不确定关掉会怎样。";
    let how = def.how || HOW_DEFAULT[def.cat] || HOW_DEFAULT.misc;
    if (def.kill === "deny") how = "系统不允许直接结束。请到它自己的设置或服务里关掉。";
    if (def.kill === "respawn") how = "直接结束后会被重新拉起来。请到它的设置里关掉开机自启或守护。";

    return [
      { k: "它是什么", t: what },
      { k: "现在的情况", t: facts.join(" · ") },
      { k: "关掉会怎样", t: effect },
      { k: "怎么处理", t: how }
    ];
  }

  function fillDetail(el, blocks, actions) {
    const sig = JSON.stringify(blocks) + "|" + (actions ? actions.map((a) => a.id).join(",") : "");
    if (el._sig === sig) return;
    el._sig = sig;
    let host = el.querySelector(":scope > .row-detail-inner");
    if (!host) {
      host = document.createElement("div");
      host.className = "row-detail-inner";
      el.appendChild(host);
    }
    host.textContent = "";
    el = host;
    for (const b of blocks) {
      const d = document.createElement("div");
      d.className = "block";
      const k = document.createElement("span");
      k.className = "k";
      k.textContent = b.k;
      const t = document.createElement("div");
      if (b.code) {
        const c = document.createElement("code");
        c.textContent = b.t;
        t.appendChild(c);
      } else {
        t.textContent = b.t;
      }
      d.append(k, t);
      el.appendChild(d);
    }
    if (actions && actions.length) {
      const row = document.createElement("div");
      row.className = "row-actions";
      for (const act of actions) {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "btn-chip" + (act.cls ? " " + act.cls : "");
        btn.textContent = act.label;
        btn.addEventListener("click", (e) => {
          e.stopPropagation();
          act.onClick();
        });
        row.appendChild(btn);
      }
      el.appendChild(row);
    }
  }

  function makeRow(kind) {
    const el = document.createElement("div");
    el.className = "row";
    el.setAttribute("role", "button");
    el.tabIndex = 0;
    el.setAttribute("aria-expanded", "false");
    const main = document.createElement("div"); main.className = "row-main";
    const name = document.createElement("div"); name.className = "row-name";
    const nm = document.createElement("span"); nm.className = "nm";
    const tag = document.createElement("span"); tag.className = "tag";
    const burn = document.createElement("span"); burn.className = "burn";
    const val = document.createElement("span"); val.className = "row-val num";
    name.append(nm, tag, burn);
    main.append(name, val);
    el.appendChild(main);
    let fill = null;
    if (kind === "cpu" || kind === "mem") {
      const track = document.createElement("div"); track.className = "row-track";
      fill = document.createElement("i");
      track.appendChild(fill);
      el.appendChild(track);
    }
    const det = document.createElement("div"); det.className = "row-detail";
    el.appendChild(det);
    el.addEventListener("click", () => {
      S.open[kind] = S.open[kind] === el.dataset.key ? null : el.dataset.key;
      el.dispatchEvent(new CustomEvent("pm:rerender", { bubbles: true }));
    });
    el.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") { e.preventDefault(); el.click(); }
    });
    return { el, nm, tag, burn, val, fill, det, open: false };
  }

  function updateRow(node, it, kind) {
    node.el.classList.toggle("is-sys", !!(it.def && it.def.cat === "sys"));
    node.el.classList.toggle("is-dim", !!it.dim);
    node.el.classList.toggle("is-burn", !!it.burn);
    setText(node.nm, it.def.name);
    if (node.nm.title !== it.def.name) node.nm.title = it.def.name;
    node.tag.className = "tag" + (it.tagTone ? " tone-" + it.tagTone : "");
    setText(node.tag, it.burn ? "" : (it.tagText || (CATS[it.def.cat] || "")));
    setText(node.burn, it.burnText || "一直在耗");
    setText(node.val, it.val || "");
    if (node.fill) setWidth(node.fill, it.pct || 0);
    const open = S.open[kind] === it.key;
    if (open) fillDetail(node.det, it.detail || [], it.actions || null);
    if (node.open !== open) {
      node.open = open;
      node.el.setAttribute("aria-expanded", open ? "true" : "false");
      if (!open) {
        node.closing = true;
        clearTimeout(node.closeTimer);
        const reduce = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
        node.closeTimer = setTimeout(() => {
          node.closing = false;
          if (!node.open) clearDetail(node.det);
          reportHeightSoon();
        }, reduce ? 0 : 400);
      } else {
        node.closing = false;
        clearTimeout(node.closeTimer);
      }
      followDetailHeight();
    } else if (!open && !node.closing && node.det._sig) {
      clearDetail(node.det);
    }
  }

  function syncList(el, items, kind) {
    if (!el) return;
    const pool = el._pool || (el._pool = new Map());
    const used = new Set();
    let prev = null;
    for (const it of items) {
      used.add(it.key);
      let node = pool.get(it.key);
      if (!node) {
        node = makeRow(kind);
        node.el.dataset.key = it.key;
        pool.set(it.key, node);
      }
      updateRow(node, it, kind);
      const ref = prev ? prev.nextSibling : el.firstChild;
      if (node.el !== ref) el.insertBefore(node.el, ref);
      prev = node.el;
    }
    for (const [k, node] of Array.from(pool)) {
      if (!used.has(k)) { node.el.remove(); pool.delete(k); }
    }
  }

  function judgeApp(a) {
    if (!JUDGE) return { level: "none", reasons: [], why: "" };
    const muted = new Set(S.cfg.muted || []);
    return JUDGE.judge({
      cat: a.def.cat,
      names: Array.from(a.names || []),
      known: a.def.known !== false,
      win: a.win,
      foreground: false,
      age: a.age,
      avg: a.maxAvg,
      mem: a.mem,
      orphan: a.orphan,
      kill: a.def.kill || "ok",
      kept: muted.has(a.key),
      isSelf: isSelfKey(a.key)
    }, {
      burnCores: S.cfg.burnCores,
      minAge: (S.cfg.minAgeMin || 30) * 60
    });
  }

  function muteKey(key) {
    const muted = new Set(S.cfg.muted || []);
    muted.add(key);
    S.cfg.muted = Array.from(muted);
    saveSettings();
    render();
    toast("已不再提醒这个程序");
  }

  function requestClose(a, force) {
    if (!S.cfg.allowKill) {
      toast("请先在设置里打开「允许关闭程序」");
      return;
    }
    const name = a.def.name;
    const ok = window.confirm(force
      ? ("系统刚才拒绝了正常关闭。要强制结束「" + name + "」吗？\n这可能丢失未保存的内容。")
      : ("确定关闭「" + name + "」吗？\n会先尝试正常退出，然后核实是否真的关掉。"));
    if (!ok) return;
    S.pendingClose = a.key;
    const result = $("advice-result");
    if (result) {
      result.hidden = false;
      result.dataset.tone = "none";
      setText(result, "正在关闭「" + name + "」，稍后核实…");
    }
    post({ type: "kill", key: a.key, pids: a.pids, force: !!force, name: name });
  }

  function renderMeters(m) {
    setText($("cpu-val"), Math.round(m.cpu) + "%");
    const cpuBar = $("cpu-bar");
    setWidth(cpuBar, m.cpu);
    cpuBar.className = m.cpu >= 85 ? "crit" : m.cpu >= 60 ? "warn" : "";
    setText($("cpu-sub"), m.uptimeH >= 48 ? "已开机 " + Math.floor(m.uptimeH / 24) + " 天" : m.cpu >= 60 ? "占用偏高" : "占用正常");

    const used = Math.max(0, m.memTotal - m.memFree);
    const pct = m.memTotal > 0 ? used / m.memTotal * 100 : 0;
    setText($("mem-val"), fmtMem(used));
    const memBar = $("mem-bar");
    setWidth(memBar, pct);
    memBar.className = pct >= 90 ? "crit" : pct >= 75 ? "warn" : "";
    setText($("mem-sub"), "共 " + fmtMem(m.memTotal) + " · " + Math.round(pct) + "%");
    setText($("mem-note"), "已用 " + fmtMem(used));
  }

  function renderHeadline(m, advice) {
    const el = $("headline");
    let tone = "none";
    let text;
    const used = m.memTotal > 0 ? 1 - m.memFree / m.memTotal : 0;
    if (S.error) {
      tone = "crit";
      text = "监控出错：" + S.error;
    } else if (used >= 0.93) {
      tone = "crit";
      text = "内存快用完了：已用 " + Math.round(used * 100) + "%，只剩 " + fmtMem(m.memFree) + "。关掉一些程序会好一些。";
    } else if (m.cpu >= 92) {
      tone = "crit";
      text = "处理器快满了（" + Math.round(m.cpu) + "%），电脑可能会卡。";
    } else if (advice && advice.length) {
      tone = "warn";
      const names = advice.slice(0, 2).map((x) => x.app.def.name).join("、");
      text = "有 " + advice.length + " 条处理建议：" + names + (advice.length > 2 ? " 等" : "") + "。";
    } else {
      text = "没有发现需要你马上处理的后台程序，可以放心用。";
    }
    el.dataset.tone = tone;
    setText(el, text);
  }

  function renderAdvice(list) {
    const sec = $("sec-advice");
    if (!sec) return;
    if (!S.cfg.showAdvice) { sec.hidden = true; return; }
    const items = [];
    for (const a of list) {
      if (a.def.cat === "sys" || isSelfKey(a.key)) continue;
      const j = judgeApp(a);
      if (!j || !j.level || j.level === "none" || j.level === "keep" || j.level === "young") continue;
      const level = JUDGE.LEVELS[j.level] || { label: j.level, tone: "none" };
      const reasons = (j.reasons || []).slice();
      const detail = detailBlocks(a);
      if (reasons.length) detail.splice(1, 0, { k: "建议依据", t: reasons.join("；") });
      const actions = [{ id: "mute", label: "不再提醒", onClick: () => muteKey(a.key) }];
      if (S.cfg.allowKill && j.level === "close") {
        actions.unshift({ id: "kill", label: "关闭它", cls: "warn", onClick: () => requestClose(a, false) });
      }
      items.push({
        key: a.key,
        def: a.def,
        val: level.label,
        tagText: level.label,
        tagTone: level.tone === "warn" ? "warn" : "",
        detail,
        actions,
        rank: level.rank,
        app: a,
        level: j.level
      });
    }
    items.sort((x, y) => (x.rank - y.rank) || (y.app.maxAvg - x.app.maxAvg));
    sec.hidden = items.length === 0;
    setText($("advice-note"), items.length ? (items.length + " 条") : "");
    syncList($("advice-list"), items, "advice");
    return items;
  }

  function renderCpu(list, sysAgg) {
    const sec = $("sec-cpu");
    if (sec) sec.hidden = !S.cfg.showCpu;
    if (!S.cfg.showCpu) return;
    const ranked = list.filter((a) => a.def.cat !== "sys" && !isSelfKey(a.key))
      .sort((x, y) => (Number(y.burn) - Number(x.burn)) || (y.sm - x.sm));
    const items = [];
    const top = S.cfg.topCpu || 4;
    for (const a of ranked) {
      if (!a.burn && a.sm < 0.03) continue;
      const cores = a.burn ? a.maxAvg : a.sm;
      items.push({
        key: a.key, def: a.def, val: (a.burn ? "平均 " : "") + fmtCores(cores),
        pct: Math.min(100, cores * 100), burn: a.burn, detail: detailBlocks(a)
      });
      if (items.length >= top) break;
    }
    items.push({ key: sysAgg.key, def: sysAgg.def, val: fmtCores(sysAgg.sm), pct: Math.min(100, sysAgg.sm * 100), detail: detailBlocks(sysAgg) });
    syncList($("cpu-list"), items, "cpu");
  }

  function renderMem(list, sysAgg) {
    const sec = $("sec-mem");
    if (sec) sec.hidden = !S.cfg.showMem;
    if (!S.cfg.showMem) return;
    const top = S.cfg.topMem || 5;
    const cands = list.filter((a) => a.def.cat !== "sys" && !isSelfKey(a.key) && a.mem >= 40)
      .sort((x, y) => y.mem - x.mem)
      .slice(0, top);
    const items = cands.map((a) => ({ key: a.key, def: a.def, mem: a.mem, detail: detailBlocks(a) }));
    if (sysAgg.mem >= 40) items.push({ key: sysAgg.key, def: sysAgg.sysMemDef, mem: sysAgg.mem, detail: detailBlocks(sysAgg) });
    const max = items.reduce((r, it) => Math.max(r, it.mem), 0);
    for (const it of items) {
      it.val = fmtMem(it.mem);
      it.pct = max > 0 ? it.mem / max * 100 : 0;
    }
    syncList($("mem-list"), items, "mem");
  }

  function taskDef(name) {
    const low = name.toLowerCase();
    for (const r of window.PM_TASK_RULES || []) {
      if (low.includes(r.k)) return { key: "t:" + r.k, name: r.name, cat: r.cat, tip: r.tip || "", what: r.tip || r.name, effect: "定时任务本身不会一直占资源；频繁启动才值得留意。" };
    }
    if (low.indexOf("\\microsoft\\") === 0) return { key: "t:sys", name: "Windows 系统任务", cat: "sys", tip: "Windows 自己的维护任务，不用管。", what: "Windows 自己的维护任务。", effect: "不要禁用。" };
    const leaf = name.split("\\").filter(Boolean).pop() || name;
    return { key: "t:" + name, name: leaf, cat: "bg", tip: "第三方软件注册的定时任务。", what: "第三方软件注册的定时任务。", effect: "停用后不会再按时间自动启动。" };
  }

  function renderTasks() {
    const wrap = document.querySelector(".sec-tasks");
    if (wrap) wrap.hidden = !S.cfg.showTasks;
    if (!S.tasks || !S.cfg.showTasks) return;
    const el = $("task-list");
    const note = $("task-note");
    if (!S.tasks.ok) {
      setText(note, "");
      syncList(el, [{
        key: "na", def: { name: "读不到任务计划日志", cat: "misc" }, val: "",
        detail: [{ k: "说明", t: "可能是系统关闭了任务计划程序的历史记录。" }]
      }], "task");
      return;
    }
    const agg = new Map();
    let total = 0;
    for (const r of S.tasks.rows) {
      const def = taskDef(r[0]);
      total += r[2];
      let a = agg.get(def.key);
      if (!a) { a = { key: def.key, def, c1: 0, c24: 0, n: 0, names: [], last: 0 }; agg.set(def.key, a); }
      a.c1 += r[1];
      a.c24 += r[2];
      a.n++;
      a.names.push(r[0]);
      a.last = Math.max(a.last, r[3] || 0);
    }
    const items = Array.from(agg.values()).sort((x, y) => y.c24 - x.c24).map((a) => {
      const blocks = [
        { k: "它是什么", t: a.def.what || a.def.tip || a.def.name },
        { k: "现在的情况", t: "近 1 小时 " + a.c1 + " 次，近 24 小时 " + a.c24 + " 次" + (a.last > 0 ? "；最近一次 " + (S.now - a.last < 90 ? "刚刚" : fmtDur(S.now - a.last) + "前") : "") },
        { k: "关掉会怎样", t: a.def.effect || "停用后不会再按时间自动启动。" },
        { k: "怎么处理", t: a.def.cat === "sys" ? "不用管。" : "可在「任务计划程序」里禁用对应任务。" }
      ];
      if (a.def.cat !== "sys") blocks.splice(1, 0, { k: "任务名", t: a.names[0], code: true });
      const frequent = a.def.cat !== "sys" && a.c24 >= 96 && a.last > 0 && (S.now - a.last) < 600;
      return { key: a.key, def: a.def, val: a.c1 + " / " + fmtInt(a.c24), detail: blocks, burn: frequent, burnText: "很频繁" };
    });
    setText(note, "1 小时 / 24 小时 · 共 " + fmtInt(total) + " 次");
    syncList(el, items, "task");
  }

  function baseName(c) {
    let s = c.trim();
    if (s.startsWith("\"")) {
      const q = s.indexOf("\"", 1);
      const exe = q > 0 ? s.slice(1, q) : s;
      return { n: exe.slice(exe.lastIndexOf("\\") + 1).replace(/\.exe$/i, "").toLowerCase(), dir: exe.slice(0, Math.max(0, exe.lastIndexOf("\\"))).toLowerCase() };
    }
    const m = s.match(/^(.+?\.exe)(?:\s|$)/i);
    const exe = m ? m[1] : s.split(/\s+/)[0] || "";
    return { n: exe.slice(exe.lastIndexOf("\\") + 1).replace(/\.exe$/i, "").toLowerCase(), dir: exe.slice(0, Math.max(0, exe.lastIndexOf("\\"))).toLowerCase() };
  }

  function startupDef(name, cmd) {
    const c = cmd.toLowerCase();
    const nm = name.toLowerCase();
    for (const pair of window.PM_STARTUP_NAMES || []) {
      if (nm.includes(pair[0]) || c.includes(pair[0])) return pair[1];
    }
    const base = baseName(c);
    const hit = ruleFor({ n: base.n, dir: base.dir, x: "" });
    if (hit) return hit;
    if (!base.dir || base.dir.indexOf("c:\\windows\\") === 0) return { name: name, cat: "sys", tip: "Windows 自带的启动项。", what: "Windows 自带的启动项。", effect: "不要关。" };
    return { name: name, cat: "bg", tip: "安装其他软件时加的开机启动项。", what: "安装其他软件时加的开机启动项。", effect: "关掉后下次开机不会自动启动，软件本身还在。", how: "在任务管理器的「启动应用」里关掉。" };
  }

  function renderStartup() {
    const wrap = document.querySelector(".sec-startup");
    if (wrap) wrap.hidden = !S.cfg.showStartup;
    if (!S.startup || !S.cfg.showStartup) return;
    const items = [];
    let sys = 0;
    let other = 0;
    for (const r of S.startup.rows) {
      const def = startupDef(r[0], r[1]);
      const disabled = r[3] === 0;
      if (def.cat === "sys" || def.cat === "drv") sys++;
      else other++;
      const blocks = [
        { k: "它是什么", t: def.what || def.tip || def.name },
        { k: "命令", t: r[1], code: true },
        { k: "关掉会怎样", t: def.effect || "下次开机不会自动启动。" },
        { k: "怎么处理", t: def.how || "在任务管理器的「启动应用」里关掉。" }
      ];
      items.push({
        key: "s:" + r[0] + ":" + r[2], def, val: r[2] === "folder" ? "启动文件夹" : r[2] === "machine" ? "所有用户" : "当前用户",
        tagText: disabled ? "已禁用" : "", dim: disabled, detail: blocks
      });
    }
    items.sort((x, y) => (x.dim === y.dim ? 0 : x.dim ? 1 : -1));
    syncList($("startup-list"), items, "startup");
    setText($("startup-note"), "共 " + items.length + " 项 · 系统 " + sys + " · 其他 " + other);
  }

  function renderLookup() {
    const input = $("lookup-input");
    const list = $("lookup-list");
    if (!input || !list) return;
    const q = (input.value || "").trim().toLowerCase();
    if (!q) { syncList(list, [], "lookup"); return; }
    const items = [];
    const seen = new Set();
    for (const a of S.apps.values()) {
      const hay = (a.def.name + " " + Array.from(a.names).join(" ") + " " + (a.def.key || "")).toLowerCase();
      if (!hay.includes(q) && !Array.from(a.names).some((n) => n.includes(q))) continue;
      if (seen.has(a.key)) continue;
      seen.add(a.key);
      items.push({
        key: a.key,
        def: a.def,
        val: fmtMem(a.mem),
        tagText: CATS[a.def.cat] || "",
        detail: detailBlocks(a)
      });
      if (items.length >= 12) break;
    }
    if (!items.length) {
      for (const r of RULES) {
        const hay = (r.name + " " + (r.names || []).join(" ") + " " + (r.key || "")).toLowerCase();
        if (!hay.includes(q)) continue;
        items.push({
          key: "rule:" + r.key,
          def: r,
          val: "对照表",
          tagText: CATS[r.cat] || "",
          detail: [
            { k: "它是什么", t: r.what || r.tip || r.name },
            { k: "现在的情况", t: "当前没有正在运行的进程。" },
            { k: "关掉会怎样", t: r.closeEffect || r.effect || "" },
            { k: "怎么处理", t: r.how || HOW_DEFAULT[r.cat] || "" }
          ]
        });
        if (items.length >= 12) break;
      }
    }
    syncList(list, items, "lookup");
  }

  function saveSettings() {
    const proc = {};
    for (const k of Object.keys(DEFAULT_CFG)) proc[k] = S.cfg[k];
    post({ type: "settings", action: "set-proc", proc: proc });
  }

  function switchSetTab(tab) {
    S.setTab = tab;
    document.querySelectorAll(".seg-tab").forEach((btn) => {
      const on = btn.getAttribute("data-set-tab") === tab;
      btn.classList.toggle("is-active", on);
      btn.setAttribute("aria-selected", on ? "true" : "false");
    });
    renderSettingsBody();
  }

  function seg(options, value, onPick) {
    const wrap = document.createElement("div");
    wrap.className = "set-seg";
    for (const opt of options) {
      const b = document.createElement("button");
      b.type = "button";
      b.textContent = opt.label;
      if (opt.value === value) b.classList.add("is-on");
      b.addEventListener("click", () => onPick(opt.value));
      wrap.appendChild(b);
    }
    return wrap;
  }

  function toggle(on, onPick) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "set-switch" + (on ? " is-on" : "");
    b.setAttribute("aria-pressed", on ? "true" : "false");
    b.addEventListener("click", () => onPick(!on));
    return b;
  }

  function row(label, control, help) {
    const el = document.createElement("div");
    el.className = "set-row";
    const left = document.createElement("div");
    const lab = document.createElement("div");
    lab.className = "set-label";
    lab.textContent = label;
    left.appendChild(lab);
    if (help) {
      const h = document.createElement("span");
      h.className = "set-help";
      h.textContent = help;
      left.appendChild(h);
    }
    el.append(left, control);
    return el;
  }

  function card(title, rows) {
    const el = document.createElement("section");
    el.className = "set-card";
    const h = document.createElement("h3");
    h.textContent = title;
    el.appendChild(h);
    for (const r of rows) el.appendChild(r);
    return el;
  }

  function patchCfg(patch) {
    Object.assign(S.cfg, patch);
    applyGlass();
    saveSettings();
    if (patch.refreshSec) post({ type: "settings", action: "cycle", sec: S.cfg.refreshSec });
    if ("edgeHide" in patch) post({ type: "settings", action: "edgeHide", on: !!S.cfg.edgeHide });
    renderSettingsBody();
    render();
  }

  function renderSettingsBody() {
    const body = $("set-body");
    if (!body) return;
    body.textContent = "";
    const c = S.cfg;
    if (S.setTab === "general") {
      body.appendChild(card("通用", [
        row("刷新间隔", seg([
          { label: "5 秒", value: 5 }, { label: "10 秒", value: 10 }, { label: "30 秒", value: 30 }
        ], c.refreshSec, (v) => patchCfg({ refreshSec: v }))),
        row("贴边自动隐身", toggle(!!c.edgeHide, (v) => patchCfg({ edgeHide: v })), "拖到屏幕最左或最右边后，鼠标离开会缩成细边条"),
        row("开机自启", toggle(!!S.autostart, (v) => {
          post({ type: "autostart", action: "set", on: v });
          S.autostart = v;
          renderSettingsBody();
        })),
        row("玻璃通透度", seg([
          { label: "清透", value: "clear" }, { label: "标准", value: "standard" }, { label: "实色", value: "solid" }
        ], c.glass, (v) => patchCfg({ glass: v }))),
        row("启动时展开", toggle(!!c.expandOnStart, (v) => patchCfg({ expandOnStart: v })))
      ]));
      body.appendChild(card("关闭权限", [
        row("允许在这里关闭程序", toggle(!!c.allowKill, (v) => patchCfg({ allowKill: v })), "默认关闭。打开后，「建议关闭」条目会出现关闭按钮，每次都要确认")
      ]));
    } else if (S.setTab === "display") {
      body.appendChild(card("显示哪些区", [
        row("建议处理", toggle(c.showAdvice !== false, (v) => patchCfg({ showAdvice: v }))),
        row("CPU 榜", toggle(c.showCpu !== false, (v) => patchCfg({ showCpu: v }))),
        row("内存榜", toggle(c.showMem !== false, (v) => patchCfg({ showMem: v }))),
        row("定时任务", toggle(c.showTasks !== false, (v) => patchCfg({ showTasks: v }))),
        row("开机自启", toggle(c.showStartup !== false, (v) => patchCfg({ showStartup: v })))
      ]));
      body.appendChild(card("每榜条数", [
        row("CPU 榜", seg([{ label: "4", value: 4 }, { label: "6", value: 6 }, { label: "8", value: 8 }], c.topCpu || 4, (v) => patchCfg({ topCpu: v }))),
        row("内存榜", seg([{ label: "4", value: 4 }, { label: "6", value: 6 }, { label: "8", value: 8 }], c.topMem || 5, (v) => patchCfg({ topMem: v })))
      ]));
    } else if (S.setTab === "judge") {
      body.appendChild(card("判断标准", [
        row("「一直在耗」门槛", seg([
          { label: "0.1 核", value: 0.1 }, { label: "0.2 核", value: 0.2 }, { label: "0.5 核", value: 0.5 }
        ], c.burnCores, (v) => patchCfg({ burnCores: v })), "启动以来平均占用达到这个数才算"),
        row("最短运行时间", seg([
          { label: "10 分", value: 10 }, { label: "30 分", value: 30 }, { label: "60 分", value: 60 }
        ], c.minAgeMin, (v) => patchCfg({ minAgeMin: v })), "刚启动的先观察，不下结论")
      ]));
    } else if (S.setTab === "list") {
      const muted = c.muted || [];
      const rows = [];
      if (!muted.length) {
        const empty = document.createElement("div");
        empty.className = "set-help";
        empty.textContent = "还没有「不再提醒」的程序。";
        rows.push(empty);
      } else {
        const box = document.createElement("div");
        box.className = "set-list";
        for (const key of muted) {
          const item = document.createElement("div");
          item.className = "set-list-item";
          const def = S.defs.get(key) || RULES.find((r) => r.key === key);
          const span = document.createElement("span");
          span.textContent = (def && def.name) || key;
          const btn = document.createElement("button");
          btn.type = "button";
          btn.textContent = "移除";
          btn.addEventListener("click", () => {
            S.cfg.muted = muted.filter((k) => k !== key);
            saveSettings();
            renderSettingsBody();
            render();
          });
          item.append(span, btn);
          box.appendChild(item);
        }
        rows.push(box);
      }
      body.appendChild(card("不再提醒", rows));
    } else {
      body.appendChild(card("关于", [
        row("版本", (() => { const s = document.createElement("span"); s.className = "set-label"; s.textContent = "V0.0.1"; return s; })()),
        (() => {
          const p = document.createElement("p");
          p.className = "set-help";
          p.style.margin = "0";
          p.textContent = "默认只读监控，不会擅自结束进程。关闭按钮需在设置里打开，且只对「建议关闭」生效。";
          return p;
        })()
      ]));
    }
    requestAnimationFrame(reportHeight);
  }

  function openSettings(on) {
    S.settingsOpen = on;
    $("view-main").hidden = on;
    $("view-settings").hidden = !on;
    $("settings-btn").setAttribute("aria-pressed", on ? "true" : "false");
    if (on) {
      post({ type: "autostart", action: "get" });
      renderSettingsBody();
    }
    setPinned();
    requestAnimationFrame(reportHeight);
  }

  window.__procReportHeight = reportHeight;
  function clearDetail(det) {
    det._sig = "";
    const inner = det.querySelector(":scope > .row-detail-inner");
    if (inner) inner.textContent = "";
    else det.textContent = "";
  }

  function reportHeightSoon() {
    requestAnimationFrame(reportHeight);
  }

  function followDetailHeight() {
    const start = performance.now();
    const tick = () => {
      S.lastH = 0;
      reportHeight();
      if (performance.now() - start < 420) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }

  function syncCompactMin() {
    const shell = $("shell");
    if (!shell) return;
    const embedded = document.documentElement.classList.contains("embed");
    const w = Math.round(window.innerWidth || 0);
    const compact = embedded && !S.expanded && w > 0 && w < 440;
    shell.classList.toggle("is-compact-min", compact);
  }

  function reportHeight() {
    syncCompactMin();
    const bar = $("bar");
    const body = $("body");
    const gloss = $("glossary");
    if (!bar || !body) return;
    let h = Math.ceil(bar.offsetHeight + body.scrollHeight + (gloss && !gloss.hidden ? gloss.offsetHeight : 0) + 8);
    const shell = $("shell");
    if (shell && shell.classList.contains("is-compact-min")) {
      const meters = $("meters");
      if (meters) {
        const sr = shell.getBoundingClientRect();
        const mr = meters.getBoundingClientRect();
        h = Math.ceil(mr.bottom - sr.top + 8);
      }
    }
    if (h !== S.lastH) {
      S.lastH = h;
      post({ type: "resize", height: h, width: S.width });
    }
  }

  function render() {
    const m = S.sys;
    if (!m || !S.meta.size) return;
    buildApps();
    const list = Array.from(S.apps.values()).sort((x, y) => y.sm - x.sm);
    let sysCores = 0;
    let sysMem = 0;
    let sysN = 0;
    for (const a of list) {
      if (a.def.cat === "sys") {
        sysCores += a.sm;
        sysMem += a.mem;
        sysN += a.procs.length;
        continue;
      }
      a.burn = !isSelfKey(a.key) && !a.win && a.maxAvg >= (S.cfg.burnCores || 0.2) && a.age >= (S.cfg.minAgeMin || 30) * 60;
    }
    S.otherEma = S.otherEma == null ? m.cpuOther : S.otherEma * 0.5 + m.cpuOther * 0.5;
    const sysAgg = {
      key: "__sys", sys: true, count: sysN, mem: sysMem, procs: [], oldest: Infinity, maxAvg: 0, names: new Set(),
      sm: sysCores + S.otherEma,
      def: { key: "__sys", name: "Windows 系统与其他", cat: "sys", what: "Windows 自己的进程和其他读不到的部分。", effect: "不要结束。" },
      sysMemDef: { key: "__sys", name: "Windows 系统", cat: "sys", what: "Windows 自己的进程。", effect: "不要结束。" }
    };
    const advice = renderAdvice(list) || [];
    renderMeters(m);
    renderHeadline(m, advice);
    renderCpu(list, sysAgg);
    renderMem(list, sysAgg);
    if (S.expanded) {
      renderTasks();
      renderStartup();
      renderLookup();
    }
    requestAnimationFrame(reportHeight);
  }

  function applyExpanded(on, notify) {
    S.expanded = on;
    $("more").hidden = !on;
    $("shell").classList.toggle("is-open", on);
    $("toggle").setAttribute("aria-expanded", on ? "true" : "false");
    $("toggle").title = on ? "收起" : "展开更多：定时任务、开机启动、查一查";
    if (on) {
      renderTasks();
      renderStartup();
      renderLookup();
    }
    setPinned();
    requestAnimationFrame(reportHeight);
    if (notify) post({ type: "state", expanded: on });
    if (window.parent && window.parent !== window) {
      try { window.parent.postMessage({ type: "module-expand-state", tab: "proc", expanded: !!on }, "*"); } catch (err) {}
    }
  }

  function handle(m) {
    if (!m || typeof m !== "object") return;
    if (m.type === "stat") {
      S.now = m.now || S.now;
      S.sys = m;
      const st = new Map();
      for (const r of m.rows) st.set(r[0], [r[1], r[2], r[3], r[4]]);
      S.stat = st;
      for (const k of Array.from(S.meta.keys())) if (!st.has(k)) S.meta.delete(k);
      if (S.meta.size) render();
    } else if (m.type === "meta") {
      for (const r of m.rows) {
        S.meta.set(r[0], {
          n: String(r[1] || "").toLowerCase(),
          pp: r[2] || 0,
          s: r[3] || 0,
          dir: String(r[4] || "").toLowerCase(),
          d: r[5] || "",
          x: r[6] || "",
          co: r[7] || "",
          prod: r[8] || "",
          svc: r[9] || ""
        });
      }
      if (S.sys) render();
    } else if (m.type === "tasks") {
      S.tasks = m;
      if (S.expanded) renderTasks();
    } else if (m.type === "startup") {
      S.startup = m;
      if (S.expanded) renderStartup();
    } else if (m.type === "view") {
      if (typeof m.width === "number" && m.width > 0) {
        S.width = m.width;
        applyColumns();
      }
      if (typeof m.expanded === "boolean" && m.expanded !== S.expanded) applyExpanded(m.expanded, false);
    } else if (m.type === "width-state") {
      if (typeof m.width === "number") {
        S.width = m.width;
        applyColumns();
        requestAnimationFrame(reportHeight);
      }
    } else if (m.type === "dock-state") {
      S.dockSide = m.side || "none";
      S.tucked = !!m.tucked;
      $("shell").classList.toggle("is-docked-left", S.dockSide === "left");
      $("shell").classList.toggle("is-docked-right", S.dockSide === "right");
      $("shell").classList.toggle("is-tucked", S.tucked);
    } else if (m.type === "settings-state") {
      const nested = (m.proc && typeof m.proc === "object") ? m.proc
        : (m.config && m.config.proc && typeof m.config.proc === "object") ? m.config.proc
        : null;
      const flat = (!nested && m.config && typeof m.config === "object" && !m.config.shell && !m.config.quota) ? m.config : null;
      const src = nested || flat;
      if (src) {
        S.cfg = Object.assign({}, DEFAULT_CFG, src);
        applyGlass();
        if (S.settingsOpen) renderSettingsBody();
        if (S.sys) render();
      }
    } else if (m.type === "autostart-state") {
      S.autostart = !!m.on;
      if (S.settingsOpen) renderSettingsBody();
    } else if (m.type === "close-result") {
      const result = $("advice-result");
      if (result) {
        result.hidden = false;
        const tone = m.status === "closed" ? "ok" : (m.status === "respawned" || m.status === "denied" ? "warn" : "crit");
        result.dataset.tone = tone;
        setText(result, m.message || m.status || "");
      }
      toast(m.message || m.status || "关闭结果已返回");
      post({ type: "refresh" });
    } else if (m.type === "error") {
      S.error = m.message || "未知错误";
      if (S.sys) renderHeadline(S.sys, []);
    }
  }

  $("bar").addEventListener("mousedown", (e) => {
    if (e.target.closest("button")) return;
    post({ type: "drag" });
  });
  document.querySelectorAll(".resize-edge").forEach((edge) => {
    edge.addEventListener("mousedown", (e) => {
      e.preventDefault();
      e.stopPropagation();
      post({ type: "resize-edge", edge: edge.getAttribute("data-resize-edge") });
    });
  });
  $("close").addEventListener("click", () => post({ type: "close" }));
  $("toggle").addEventListener("click", () => applyExpanded(!S.expanded, true));
  $("refresh").addEventListener("click", () => {
    post({ type: "refresh" });
    const b = $("refresh");
    b.classList.add("is-refreshing");
    setTimeout(() => b.classList.remove("is-refreshing"), 700);
  });
  $("settings-btn").addEventListener("click", () => openSettings(!S.settingsOpen));
  $("settings-back").addEventListener("click", () => openSettings(false));
  document.querySelectorAll(".seg-tab").forEach((btn) => {
    btn.addEventListener("click", () => switchSetTab(btn.getAttribute("data-set-tab")));
  });
  const lookup = $("lookup-input");
  if (lookup) {
    lookup.addEventListener("input", () => { if (S.expanded) renderLookup(); });
    lookup.addEventListener("keydown", (e) => e.stopPropagation());
    lookup.addEventListener("mousedown", (e) => e.stopPropagation());
  }
  $("body").addEventListener("pm:rerender", render);
  window.addEventListener("resize", () => {
    const w = Math.round(window.innerWidth || S.width);
    if (w >= 280 && Math.abs(w - S.width) >= 2) {
      S.width = w;
      applyColumns();
    }
    reportHeight();
  });

  applyGlass();
  applyColumns();

  if (inHost) {
    window.chrome.webview.addEventListener("message", (e) => {
      let msg;
      try { msg = JSON.parse(typeof e.data === "string" ? e.data : ""); }
      catch (err) { return; }
      handle(msg);
    });
    // embed: 壳转发宿主消息
    window.addEventListener("message", (e) => {
      let msg = e.data;
      if (typeof msg === "string") {
        try { msg = JSON.parse(msg); } catch (err) { return; }
      }
      if (!msg || typeof msg !== "object") return;
      if (msg.type === "shell-refresh") { try { post({ type: "refresh" }); } catch (err) {} return; }
      // 展开只由下面的嵌入监听处理一次，避免点一次又收回。
      handle(msg);
    });
    try { window.__procHandle = handle; } catch (err) {}
    post({ type: "settings", action: "get" });
    post({ type: "autostart", action: "get" });
  } else {
    document.body.classList.add("preview");
    setTimeout(() => { (window.PM_PREVIEW || []).forEach(handle); }, 60);
  }
})();


(function(){
  if (!/(?:\?|&)embed=1(?:&|$)/.test(location.search)) return;
  document.documentElement.classList.add("embed");
  window.addEventListener("message", function(ev){
    var data = ev.data;
    if (typeof data === "string") { try { data = JSON.parse(data); } catch (e) { return; } }
    if (!data || !data.type) return;
    if (data.type === "shell-refresh") {
      return;
    }
    if (data.type === "shell-toggle-expand") {
      try { var t = document.getElementById("toggle"); if (t) t.click(); } catch (e) {}
      return;
    }
    if (data.type === "shell-report-size") {
      try { if (typeof window.__procReportHeight === "function") window.__procReportHeight(); } catch (e) {}
      return;
    }
    try { if (typeof handle === "function") handle(data); } catch (e) {}
  });
})();
