(() => {
  const TZ = "Asia/Shanghai";
  let POLL_MS = 5 * 60 * 1000;
  const params = new URLSearchParams(location.search);
  const inHost = !!(window.chrome && window.chrome.webview);
  const isPreview = params.has("preview") || params.get("state") === "collapsed" || params.get("state") === "expanded";

  if (inHost) {
    document.documentElement.classList.add("in-host");
    document.body.classList.add("in-host");
  }
  if (isPreview) document.body.classList.add("preview");
  if (params.has("full")) document.getElementById("shell").classList.add("is-full");

  // Neutral placeholders until local cache or live fetch populates readings.
  const SNAPSHOT = {
    headlineShort: "",
    headlineFull: "",
    latestAttempt: "",
    sources: [
      {
        id: "ag",
        short: "Antigravity",
        title: "Antigravity",
        icon: "icons/antigravity.png",
        tone: "gemini",
        miniKind: "missing",
        miniText: "待刷新",
        miniAlert: false
      },
      {
        id: "chatgpt",
        short: "ChatGPT / Codex",
        title: "ChatGPT / Codex",
        icon: "icons/chatgpt.png",
        tone: "gpt",
        miniKind: "missing",
        miniText: "待刷新",
        miniAlert: false
      },
      {
        id: "workbuddy",
        short: "WorkBuddy",
        title: "WorkBuddy",
        icon: "icons/workbuddy.png",
        tone: "wb",
        miniKind: "balance",
        miniText: "待刷新",
        miniLabel: "余额待刷新",
        miniAlert: false
      },
      {
        id: "doubao",
        short: "豆包",
        title: "豆包",
        icon: "icons/doubao.png",
        tone: "doubao",
        miniKind: "missing",
        miniText: "待刷新",
        miniAlert: false
      },
      {
        id: "zcode",
        short: "智谱 ZCode",
        title: "智谱 ZCode",
        icon: "icons/zcode.png",
        tone: "zcode",
        miniKind: "missing",
        miniText: "待刷新",
        miniAlert: false
      },
      {
        id: "deepseek",
        short: "DeepSeek Harness",
        title: "DeepSeek Harness",
        icon: "icons/deepseek.png",
        tone: "ds",
        miniKind: "balance",
        miniAlert: false,
        miniText: "待刷新",
        miniLabel: "余额待刷新"
      },
      {
        id: "grok",
        short: "Grok Bot",
        title: "Grok Bot",
        icon: "icons/grok.png",
        tone: "grok",
        miniKind: "missing",
        miniText: "待刷新",
        miniAlert: false
      }
    ]
  };

  let ITEMS = [
    {
      id: "ag-claude",
      section: "rest",
      who: "Antigravity · Claude / GPT",
      status: "待刷新",
      fetched: "",
      kind: "missing",
      windows: [],
      detail: "等待本机 agy CLI 取数。"
    },
    {
      id: "ag-gemini",
      section: "rest",
      who: "Antigravity · Gemini",
      status: "待刷新",
      fetched: "",
      kind: "missing",
      windows: [],
      detail: "等待本机 agy CLI 取数。"
    },
    {
      id: "chatgpt",
      section: "rest",
      who: "ChatGPT / Codex",
      status: "待刷新",
      fetched: "",
      kind: "missing",
      windows: [],
      detail: "等待本机 Codex 接口取数。"
    },
    {
      id: "workbuddy",
      section: "rest",
      who: "WorkBuddy",
      status: "待刷新",
      fetched: "",
      kind: "balance",
      balanceHtml: "余额 <b>待刷新</b>",
      note: "等待本机 WorkBuddy 积分接口取数",
      windows: [],
      detail: "等待本机 WorkBuddy 计费接口取数。"
    },
    {
      id: "grok",
      section: "rest",
      who: "Grok Bot",
      status: "待刷新",
      fetched: "",
      kind: "missing",
      windows: [],
      detail: "等待本机 Grok Bot 缓存取数。"
    },
    {
      id: "doubao",
      section: "rest",
      who: "豆包",
      status: "待刷新",
      fetched: "",
      kind: "missing",
      windows: [],
      detail: "等待本机豆包订阅接口取数。"
    },
    {
      id: "zcode",
      section: "rest",
      who: "智谱 ZCode",
      status: "待刷新",
      fetched: "",
      kind: "missing",
      windows: [],
      detail: "等待本机 ZCode 官方接口取数。"
    },
    {
      id: "deepseek",
      section: "rest",
      who: "DeepSeek Harness",
      status: "待刷新",
      fetched: "",
      kind: "balance",
      balanceHtml: "余额 <b>待刷新</b>",
      note: "等待本机 DeepSeek 接口取数",
      detail: "等待本机 DeepSeek 官方余额接口取数。"
    }
  ];

  let DISKS = [
    { id: "C", used: 0, remaining: 100, left: "待刷新", total: "-", alert: false, color: "var(--disk)" }
  ];

  const BUILTIN_MINI_MAP = {};
  SNAPSHOT.sources.forEach((s) => { BUILTIN_MINI_MAP[s.id] = Object.assign({}, s); });
  const BUILTIN_ITEMS_MAP = {};
  ITEMS.forEach((it) => { BUILTIN_ITEMS_MAP[it.id] = Object.assign({}, it); });
  const BUILTIN_DISKS_MAP = {};
  DISKS.forEach((d) => { BUILTIN_DISKS_MAP[d.id] = Object.assign({}, d); });

  let monitorConfig = {
    version: 1,
    pollSeconds: 300,
    showDisks: true,
    edgeHide: true,
    disks: [],
    sources: [
      { id: "ag", kind: "builtin", enabled: true, short: "Antigravity", title: "Antigravity", color: "#a78bfa", note: "本机 agy CLI（Gemini + Claude）" },
      { id: "chatgpt", kind: "builtin", enabled: true, short: "ChatGPT / Codex", title: "ChatGPT / Codex", color: "#22c55e", note: "~/.codex/auth.json 官方接口" },
      { id: "workbuddy", kind: "builtin", enabled: true, short: "WorkBuddy", title: "WorkBuddy", color: "#60a5fa", note: "运行中进程内存恢复登录态" },
      { id: "doubao", kind: "builtin", enabled: true, short: "豆包", title: "豆包", color: "#38bdf8", note: "本机桌面端 Cookie 订阅额度" },
      { id: "zcode", kind: "builtin", enabled: true, short: "智谱 ZCode", title: "智谱 ZCode", color: "#818cf8", note: "Windows 凭据管理器解密取数" },
      { id: "deepseek", kind: "builtin", enabled: true, short: "DeepSeek Harness", title: "DeepSeek Harness", color: "#2dd4bf", note: "~/.dsh/.credentials.yaml 余额接口" },
      { id: "grok", kind: "builtin", enabled: true, short: "Grok Bot", title: "Grok Bot", color: "#e5e7eb", note: "本机周额度缓存" }
    ]
  };
  let mcpMeta = {
    python: "python",
    script: "<path-to-quota-monitor>\\mcp_server.py",
    configPath: "<path-to-quota-monitor>\\config\\monitors.json"
  };
  let settingsOpen = false;
  let activeSettingsTab = "sources";
  let addFormOpen = false;
  let mcpTestState = { status: "idle", text: "未检测" };

  let sourceOrder = [];
  let diskOrder = [];
  let skipClick = false;
  let reordering = false;
  let pendingPaint = false;
  let refreshTimer = null;
  let currentWidth = 164;

  const SOURCE_COLORS = {
    "ag-gemini": "var(--gemini)",
    "ag-claude": "var(--claude)",
    chatgpt: "var(--gpt)",
    workbuddy: "var(--wb)",
    doubao: "var(--doubao)",
    zcode: "var(--zcode)",
    grok: "var(--grok)",
    deepseek: "var(--ds)"
  };

  function escHtml(s) {
    return String(s == null ? "" : s)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function syncItemsOrder() {
    if (!sourceOrder || !sourceOrder.length) return;
    const expandedIds = [];
    sourceOrder.forEach((id) => {
      if (id === "ag") {
        expandedIds.push("ag-claude", "ag-gemini");
      } else {
        expandedIds.push(id);
      }
    });
    ITEMS = sortByOrder(ITEMS, expandedIds, (i) => i.id);
  }

  function parseOrder(value) {
    if (!value) return [];
    if (Array.isArray(value)) return value.filter(Boolean);
    return String(value).split(",").map((s) => s.trim()).filter(Boolean);
  }

  function readLocalOrder(key) {
    try {
      return parseOrder(JSON.parse(localStorage.getItem("quota-order-" + key) || "[]"));
    } catch (err) {
      return [];
    }
  }

  function writeLocalOrder(key, ids) {
    try { localStorage.setItem("quota-order-" + key, JSON.stringify(ids)); } catch (err) {}
  }

  function sortByOrder(list, order, getId) {
    if (!order || !order.length) return list;
    const idxMap = {};
    order.forEach((id, i) => { idxMap[id] = i; });
    return list.slice().sort((a, b) => {
      const ia = Object.prototype.hasOwnProperty.call(idxMap, getId(a)) ? idxMap[getId(a)] : 1000;
      const ib = Object.prototype.hasOwnProperty.call(idxMap, getId(b)) ? idxMap[getId(b)] : 1000;
      return ia - ib;
    });
  }

  function persistOrders() {
    writeLocalOrder("sources", sourceOrder);
    writeLocalOrder("disks", diskOrder);
    post({ type: "order", action: "set", sources: sourceOrder.join(","), disks: diskOrder.join(",") });
  }

  function applySourceOrder(order) {
    const next = parseOrder(order);
    if (!next.length) return;
    sourceOrder = next;
    SNAPSHOT.sources = sortByOrder(SNAPSHOT.sources, sourceOrder, (s) => s.id);
    syncItemsOrder();
  }

  function applyDiskOrder(order) {
    const next = parseOrder(order);
    if (!next.length) return;
    diskOrder = next;
    DISKS = sortByOrder(DISKS, diskOrder, (d) => d.id);
  }

  sourceOrder = readLocalOrder("sources");
  diskOrder = readLocalOrder("disks");
  if (sourceOrder.length) {
    SNAPSHOT.sources = sortByOrder(SNAPSHOT.sources, sourceOrder, (s) => s.id);
    syncItemsOrder();
  }
  if (diskOrder.length) DISKS = sortByOrder(DISKS, diskOrder, (d) => d.id);

  let DISK_FETCHED = "";


  const ICONS = {
    ag: "icons/antigravity.png",
    "ag-claude": "icons/antigravity.png",
    "ag-gemini": "icons/antigravity.png",
    chatgpt: "icons/chatgpt.png",
    workbuddy: "icons/workbuddy.png",
    doubao: "icons/doubao.png",
    zcode: "icons/zcode.png",
    deepseek: "icons/deepseek.png",
    grok: "icons/grok.png"
  };

  const shell = document.getElementById("shell");
  const minisEl = document.getElementById("minis");
  const diskModEl = document.getElementById("disk-mod");
  const listEl = document.getElementById("list");
  const headlineEl = document.getElementById("headline");
  const overallEl = document.getElementById("overall");
  const lastAllEl = document.getElementById("last-all");
  const countdownEl = document.getElementById("countdown");
  const autoBtn = document.getElementById("auto");
  const refreshBtn = document.getElementById("refresh");
  const settingsBtn = document.getElementById("settings-btn");
  const settingsBackBtn = document.getElementById("settings-back");
  const viewMainEl = document.getElementById("view-main");
  const viewSettingsEl = document.getElementById("view-settings");
  const setBodyEl = document.getElementById("set-body");
  const toggleBtn = document.getElementById("toggle");
  const closeBtn = document.getElementById("close");
  const dragEl = document.getElementById("drag");
  const edgeStripEl = document.getElementById("edge-strip");
  const toastEl = document.getElementById("toast");

  let expanded = params.get("state") === "expanded";
  let autoOn = true;
  let lastAll = SNAPSHOT.latestAttempt ? new Date(SNAPSHOT.latestAttempt).getTime() : 0;
  if (!isFinite(lastAll)) lastAll = 0;
  let nextPoll = Date.now() + POLL_MS;
  let toastTimer;

  function post(msg) {
    const api = window.chrome && window.chrome.webview;
    const payload = typeof msg === "string" ? msg : JSON.stringify(msg);
    const embedded = window.parent && window.parent !== window;
    const isResize = msg && typeof msg === "object" && msg.type === "resize";
    if (api && !(embedded && isResize)) api.postMessage(payload);
    if (embedded) {
      try { window.parent.postMessage(typeof msg === "string" ? JSON.parse(msg) : msg, "*"); } catch (e) {}
    }
  }

  let refreshing = false;

  function notePrefixFromReset(iso, verb) {
    if (!iso) return "";
    verb = verb || "重置";
    const d = new Date(iso);
    if (!isFinite(d.getTime())) return "";
    const now = new Date();
    const sameDay = new Intl.DateTimeFormat("en-CA", { timeZone: TZ }).format(d) ===
      new Intl.DateTimeFormat("en-CA", { timeZone: TZ }).format(now);
    const time = new Intl.DateTimeFormat("zh-CN", {
      timeZone: TZ,
      hour: "2-digit",
      minute: "2-digit",
      hour12: false
    }).format(d);
    if (sameDay) return "约今天 " + time + " " + verb;
    const md = new Intl.DateTimeFormat("zh-CN", {
      timeZone: TZ,
      month: "2-digit",
      day: "2-digit"
    }).format(d);
    return "约 " + md + " " + time + " " + verb;
  }

  function windowColor(remaining) {
    return remainingColor(remaining);
  }

  function lowestRemaining(windows) {
    const nums = (windows || [])
      .filter((w) => !w.noBar && !w.stale && typeof w.remaining === "number")
      .map((w) => w.remaining);
    if (!nums.length) return null;
    return Math.min.apply(null, nums);
  }

  function syncAgMini() {
    const ag = SNAPSHOT.sources.find((s) => s.id === "ag");
    if (!ag) return;
    const claude = ITEMS.find((i) => i.id === "ag-claude");
    const gemini = ITEMS.find((i) => i.id === "ag-gemini");
    const claudeWins = ((claude && claude.windows) || []).filter((w) => !w.noBar && !w.stale && typeof w.remaining === "number");
    const geminiWins = ((gemini && gemini.windows) || []).filter((w) => !w.noBar && !w.stale && typeof w.remaining === "number");
    const claudeLow = lowestRemaining(claudeWins);
    const geminiLow = lowestRemaining(geminiWins);
    const validLows = [claudeLow, geminiLow].filter((n) => typeof n === "number");
    if (!validLows.length) {
      ag.miniKind = "missing";
      ag.miniText = "未取到";
      ag.miniWindows = [];
      ag.miniAlert = false;
      return;
    }
    const low = Math.min.apply(null, validLows);
    ag.miniKind = "dual";
    ag.miniWindows = [
      { label: "Claude / GPT", remaining: claudeLow, color: remainingColor(claudeLow) },
      { label: "Gemini", remaining: geminiLow, color: remainingColor(geminiLow) }
    ];
    ag.miniRemaining = low;
    ag.miniAlert = low <= 20;
    ag.tone = "gemini";
  }

  function postUiPinned() {
    if (!inHost) return;
    const pinned = !!(expanded || settingsOpen || reordering);
    post({ type: "ui-state", pinned: pinned ? "true" : "false" });
  }

  function syncEdgeAlert() {
    if (!edgeStripEl) return;
    const alert = edgeAlertLevel(
      SNAPSHOT.sources,
      DISKS,
      !monitorConfig || monitorConfig.showDisks !== false,
      refreshing
    );
    edgeStripEl.setAttribute("data-alert", alert.level);
    edgeStripEl.setAttribute("title", alert.title);
  }

  function paintAll() {
    if (reordering) {
      pendingPaint = true;
      return;
    }
    pendingPaint = false;
    if (sourceOrder.length) {
      SNAPSHOT.sources = sortByOrder(SNAPSHOT.sources, sourceOrder, (s) => s.id);
      syncItemsOrder();
    }
    if (diskOrder.length) DISKS = sortByOrder(DISKS, diskOrder, (d) => d.id);
    renderMinis();
    renderDisks();
    renderList();
    updateFreshness();
    syncEdgeAlert();
    requestAnimationFrame(() => requestAnimationFrame(() => {
      paintFills();
      reportSize();
    }));
  }

  function mergeWindows(item, incoming, fallbackColor) {
    if (!item.windows) item.windows = [];
    const now = Date.now();
    incoming.forEach((w) => {
      const idx = item.windows.findIndex((x) => x.label === w.label);
      const prevWin = idx >= 0 ? item.windows[idx] : null;
      const remaining = typeof w.remaining === "number" ? w.remaining : null;
      let resetAt = w.resetAt || w.noteReset || "";
      let notePrefix = w.notePrefix || "";
      if (!resetAt && prevWin && prevWin.noteReset && !prevWin.stale) {
        const pt = new Date(prevWin.noteReset).getTime();
        if (isFinite(pt) && pt > now) {
          resetAt = prevWin.noteReset;
          if (!notePrefix) notePrefix = prevWin.notePrefix || "";
        }
      }
      const untilVerb = w.untilVerb || (prevWin && prevWin.untilVerb) || "重置";
      const next = {
        label: w.label,
        remainingText: w.remainingText || (remaining == null ? "" : ("剩余 " + remaining + "%")),
        remaining: remaining,
        color: windowColor(remaining, fallbackColor),
        noBar: !!w.noBar || remaining == null,
        stale: !!w.stale,
        noteReset: resetAt,
        notePrefix: notePrefix || notePrefixFromReset(resetAt, untilVerb),
        untilVerb: untilVerb,
        extra: w.extra || "本机取数"
      };
      if (idx >= 0) item.windows[idx] = next;
      else item.windows.push(next);
    });
    const order = { "5 小时": 1, "周额度": 2, "30 天": 3, "账户": 4, "套餐": 5, "活动赠送": 6 };
    item.windows.sort((a, b) => (order[a.label] || 9) - (order[b.label] || 9));
    expireWindows(item.windows);
    item.section = "rest";
    item.status = "已接入";
    item.kind = null;
    item.older = false;
    item.olderNote = "";
  }

  function expireWindows(windows) {
    const now = Date.now();
    let changed = false;
    (windows || []).forEach((w) => {
      if (!w.noteReset || w.stale) return;
      const t = new Date(w.noteReset).getTime();
      if (!isFinite(t) || t > now) return;
      if (!w.remainingText || w.remainingText.indexOf("上次") !== 0) {
        w.remainingText = "上次 " + (w.remainingText || "成功值");
      }
      w.stale = true;
      w.noBar = true;
      w.remaining = null;
      w.notePrefix = (w.untilVerb || "重置") + "时间已到，待重新取数";
      changed = true;
    });
    return changed;
  }

  function toBase64Utf8(str) {
    const bytes = new TextEncoder().encode(str);
    let bin = "";
    for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    return btoa(bin);
  }

  function saveMonitorConfig(nextCfg, needRefresh) {
    monitorConfig = nextCfg;
    applyMonitorConfig(monitorConfig);
    if (inHost) {
      post({ type: "config", action: "set", configB64: toBase64Utf8(JSON.stringify(monitorConfig, null, 2) + "\n") });
      if (needRefresh) setTimeout(() => requestRefresh(), 120);
    }
    if (settingsOpen) renderSettings();
  }

  function applyMonitorConfig(cfg) {
    if (!cfg || typeof cfg !== "object") return;
    const sched = resolvePollSchedule(cfg.pollSeconds, POLL_MS, autoOn, Date.now(), nextPoll);
    POLL_MS = sched.pollMs;
    nextPoll = sched.nextPoll;

    const cfgSources = Array.isArray(cfg.sources) ? cfg.sources : [];
    const activeSources = cfgSources.filter((s) => s && s.id && s.enabled !== false);
    const nextMinis = [];
    const nextItems = [];

    activeSources.forEach((sc) => {
      const sid = sc.id;
      const customColor = sc.color || "#5dce8a";
      if (sid !== "ag") SOURCE_COLORS[sid] = customColor;

      const existingMini = SNAPSHOT.sources.find((x) => x.id === sid) || BUILTIN_MINI_MAP[sid];
      if (existingMini) {
        const m = Object.assign({}, existingMini);
        if (sc.short) m.short = sc.short;
        if (sc.title) m.title = sc.title;
        if (sc.color && sc.kind !== "builtin") m.customColor = sc.color;
        nextMinis.push(m);
      } else {
        const isBal = (sc.displayMode || "balance") === "balance";
        nextMinis.push({
          id: sid,
          short: sc.title || sc.short || sid,
          title: sc.title || sid,
          tone: "ok",
          customColor: customColor,
          miniKind: isBal ? "balance" : "bar",
          miniText: isBal ? "待刷新" : "",
          miniRemaining: isBal ? undefined : 0,
          miniAlert: false
        });
      }

      if (sid === "ag") {
        ["ag-claude", "ag-gemini"].forEach((agId) => {
          const it = ITEMS.find((x) => x.id === agId) || BUILTIN_ITEMS_MAP[agId];
          if (it) nextItems.push(it);
        });
      } else {
        const existingIt = ITEMS.find((x) => x.id === sid) || BUILTIN_ITEMS_MAP[sid];
        if (existingIt) {
          if (sc.title) existingIt.who = sc.title;
          nextItems.push(existingIt);
        } else {
          const isBal = (sc.displayMode || "balance") === "balance";
          nextItems.push({
            id: sid,
            section: "rest",
            who: sc.title || sid,
            status: "已配置",
            fetched: "",
            kind: isBal ? "balance" : "missing",
            balanceHtml: isBal ? "余额 <b>待刷新</b>" : "",
            note: sc.note || "已添加自定义监控源，点刷新取数",
            windows: [],
            detail: sc.note || "自定义监控源。"
          });
        }
      }
    });

    SNAPSHOT.sources = nextMinis;
    ITEMS = nextItems;

    const rawDisks = Array.isArray(cfg.disks) ? cfg.disks : null;
    if (rawDisks && rawDisks.length > 0) {
      const cfgDisks = rawDisks.filter((d) => d && d.id && d.enabled !== false);
      DISKS = cfgDisks.map((dc) => {
        const id = String(dc.id).toUpperCase();
        const prev = DISKS.find((x) => x.id === id) || BUILTIN_DISKS_MAP[id];
        if (prev) return prev;
        return { id: id, used: 0, remaining: 100, left: "待刷新", total: "-", alert: false, color: "var(--disk)" };
      });
    }
    syncAgMini();
    paintAll();
  }

  function applySource(id, src, attemptedAt) {
    const item = ITEMS.find((i) => i.id === id);
    if (!item) return { name: id, ok: false };
    const name = item.who;
    if (!src || !src.ok) {
      item.older = true;
      item.olderNote = "获取失败，保留上次";
      if (src && src.reason && item.status !== "未取到") {
        item.status = item.status || "已接入";
      }
      item.detail = (src && src.reason ? src.reason + "。" : "本次未取到完整实数。") + "已保留上次成功值，不编造。";
      return { name: name, ok: false };
    }
    const nextPlan = (typeof src.plan === "string") ? src.plan.trim() : "";
    if (id === "deepseek" && (src.balanceText || src.balanceHtml)) {
      item.kind = "balance";
      item.status = "已接入";
      item.fetched = src.fetched || attemptedAt;
      item.plan = nextPlan;
      item.older = false;
      item.olderNote = "";
      item.balanceHtml = src.balanceHtml || ("余额 <b>" + escHtml(src.balanceText) + "</b>");
      item.note = src.note || "";
      item.detail = src.detail || ("本机取数 " + fmtDateTime(item.fetched) + "。");
      const ds = SNAPSHOT.sources.find((s) => s.id === "deepseek");
      if (ds) {
        ds.miniKind = "balance";
        ds.miniText = src.balanceText || ds.miniText;
        ds.miniLabel = src.miniLabel || ("余额 " + (src.balanceText || ""));
        ds.miniAlert = false;
      }
      return { name: name, ok: true };
    }
    if (src.balanceText || src.balanceHtml) {
      item.kind = "balance";
      item.windows = [];
      item.status = "已接入";
      item.fetched = src.fetched || attemptedAt;
      item.plan = nextPlan;
      item.older = false;
      item.olderNote = "";
      item.balanceHtml = src.balanceHtml || ("余额 <b>" + escHtml(src.balanceText) + "</b>");
      item.note = src.note || "";
      item.detail = src.detail || ("本机取数 " + fmtDateTime(item.fetched) + "。");
      const mini = SNAPSHOT.sources.find((s) => s.id === id);
      if (mini) {
        mini.miniKind = "balance";
        mini.miniText = src.balanceText || mini.miniText;
        mini.miniLabel = src.miniLabel || ("余额 " + (src.balanceText || ""));
        mini.miniAlert = false;
      }
      return { name: name, ok: true };
    }
    const windows = src.windows ? (Array.isArray(src.windows) ? src.windows : [src.windows]) : [];
    if (windows.length) {
      const tone = SOURCE_COLORS[id] || "var(--ok)";
      mergeWindows(item, windows, tone);
      item.plan = nextPlan;
      if (item.plan && !windows.some((w) => w.label === "套餐")) {
        item.windows = (item.windows || []).filter((w) => w.label !== "套餐");
      }
      item.fetched = src.fetched || attemptedAt;
      item.detail = src.detail || ("本机取数 " + fmtDateTime(item.fetched) + "。已更新 " + windows.map((w) => w.label).join("、") + "；未出现在本次回执里的窗口保留上次成功值。");
      const miniMap = { "ag-claude": "ag", "ag-gemini": "ag", chatgpt: "chatgpt", workbuddy: "workbuddy", doubao: "doubao", grok: "grok", zcode: "zcode" };
      const mid = miniMap[id];
      const mini = SNAPSHOT.sources.find((s) => s.id === mid);
      if (mini && mid !== "ag") {
        const low = lowestRemaining(item.windows);
        if (low != null) {
          mini.miniKind = "bar";
          mini.miniRemaining = low;
          mini.miniAlert = low <= 20;
        }
      }
      if (id === "zcode") {
        const z = SNAPSHOT.sources.find((s) => s.id === "zcode");
        if (z) {
          const low = lowestRemaining(item.windows);
          z.miniKind = "bar";
          z.miniText = "";
          z.miniRemaining = low;
          z.miniAlert = low != null && low <= 20;
        }
      }
      if (id === "ag-claude" || id === "ag-gemini") syncAgMini();
      return { name: name, ok: true };
    }
    item.older = true;
    item.olderNote = "获取失败，保留上次";
    item.detail = "回执不完整，已保留上次成功值，不编造。";
    return { name: name, ok: false };
  }

  function applyLive(payload, opts) {
    const silent = !!(opts && opts.silent);
    if (!silent) {
      clearTimeout(refreshTimer);
      refreshTimer = null;
      setRefreshing(false);
      if (autoOn) nextPoll = Date.now() + POLL_MS;
    }
    lastAll = payload && payload.attemptedAt ? new Date(payload.attemptedAt).getTime() : Date.now();
    if (!isFinite(lastAll)) lastAll = Date.now();

    if (payload && payload.busy) {
      if (!silent) say("正在取数…");
      setRefreshing(true);
      return;
    }

    const attemptedAt = (payload && payload.attemptedAt) || new Date().toISOString();
    const updated = [];
    const updatedIds = [];
    const failed = [];

    function asList(value) {
      if (!value) return [];
      return Array.isArray(value) ? value : [value];
    }
    if (payload && payload.disks && payload.disks.ok && asList(payload.disks.items).length) {
      DISKS = asList(payload.disks.items).map((d) => ({
        id: d.id,
        used: d.used,
        remaining: d.remaining,
        left: d.left,
        total: d.total,
        alert: !!d.alert,
        color: d.alert ? "var(--danger)" : (d.id === "R" ? "var(--ok)" : "var(--disk)")
      }));
      DISK_FETCHED = payload.disks.fetched || attemptedAt;
      if (diskOrder.length) DISKS = sortByOrder(DISKS, diskOrder, (d) => d.id);
      updated.push("磁盘");
      updatedIds.push("disks");
    } else if (payload && payload.disks && payload.disks.ok === false) {
      failed.push("磁盘");
    }

    const sources = (payload && payload.sources) || {};
    Object.keys(sources).forEach((id) => {
      const result = applySource(id, sources[id], attemptedAt);
      if (result.ok) {
        updated.push(result.name);
        updatedIds.push(id);
      } else failed.push(result.name);
    });

    paintAll();
    if (silent) return;
    requestAnimationFrame(() => flashUpdated(updatedIds));

    if (!payload || payload.ok === false && !updated.length) {
      say(payload && payload.error ? (payload.error + "，数字未改") : "获取失败，已保留上次数字");
      return;
    }
    if (updated.length && failed.length) {
      say("已更新" + updated.join("、") + "；" + failed.join("、") + "保留上次");
    } else if (updated.length) {
      say("已更新" + updated.join("、"));
    } else if (failed.length) {
      say(failed.join("、") + "未取到完整实数，已保留上次");
    } else {
      say("没有新的完整实数，数字未改");
    }
  }

  function requestRefresh() {
    if (!inHost) {
      say("请在本机桌面悬浮栏里刷新，才会向本机取数");
      return;
    }
    if (refreshing) {
      say("正在取数…");
      return;
    }
    setRefreshing(true);
    say("正在取数…");
    post({ type: "refresh" });
    clearTimeout(refreshTimer);
    // Safety valve if the host never replies.
    refreshTimer = setTimeout(() => {
      refreshTimer = null;
      if (!refreshing) return;
      setRefreshing(false);
      say("取数没有返回，数字未改");
    }, 145000);
  }

  if (inHost && window.chrome.webview.addEventListener) {
    window.chrome.webview.addEventListener("message", (e) => {
      let data = e.data;
      if (typeof data === "string") {
        try { data = JSON.parse(data); } catch (err) { return; }
      }
      if (data && data.type === "refresh-result") applyLive(data);
      if (data && data.type === "cache-result" && data.payload) applyLive(data.payload, { silent: true });
      if (data && data.type === "config-state") {
        if (data.mcp) mcpMeta = data.mcp;
        if (data.config && typeof data.config === "object") {
          monitorConfig = data.config;
          applyMonitorConfig(monitorConfig);
          if (settingsOpen) renderSettings();
        }
      }
      if (data && data.type === "copy-result") {
        say(data.ok ? "已复制 MCP 配置到剪贴板" : "复制失败");
      }
      if (data && data.type === "mcp-test-result") {
        if (data.ok && data.payload) {
          mcpTestState = {
            status: "ok",
            text: "可用 · " + (data.payload.toolsCount || 8) + " 个工具（" + (data.payload.protocol || "stdio") + "）"
          };
          say("MCP 自检通过");
        } else {
          mcpTestState = { status: "err", text: data.error || "自检失败" };
          say("MCP 自检失败");
        }
        if (settingsOpen && activeSettingsTab === "mcp") renderSettings();
      }
      if (data && data.type === "autostart-state") {
        setAutostartUi(!!data.on);
        if (settingsOpen && activeSettingsTab === "general") renderSettings();
      }
      if (data && data.type === "dock-state") {
        const tucked = !!data.tucked;
        shell.classList.toggle("is-tucked", tucked);
        shell.classList.toggle("is-tucked-left", tucked && data.side === "left");
        shell.classList.toggle("is-tucked-right", tucked && data.side === "right");
      }
      if (data && data.type === "width-state") {
        const w = Number(data.width);
        if (w >= 164 && w <= 720) {
          currentWidth = w;
          requestAnimationFrame(() => requestAnimationFrame(() => {
            paintFills();
            reportSize(true);
          }));
        }
      }
      if (data && data.type === "order-state") {
        const had = sourceOrder.join(",") + "|" + diskOrder.join(",");
        if (data.sources) applySourceOrder(data.sources);
        if (data.disks) applyDiskOrder(data.disks);
        if (had !== sourceOrder.join(",") + "|" + diskOrder.join(",")) paintAll();
      }
      if (data && data.type === "screen-state") {
        const mh = Number(data.maxHeight);
        if (mh && mh > 200) {
          maxHostHeight = mh;
          if (expanded) reportSize(true);
        }
      }
    });
  }

  function fmtTime(iso) {
    if (!iso) return "";
    const d = new Date(iso);
    if (!isFinite(d.getTime())) return "";
    return new Intl.DateTimeFormat("zh-CN", {
      timeZone: TZ,
      hour: "2-digit",
      minute: "2-digit",
      hour12: false
    }).format(d);
  }

  function fmtDateTime(iso) {
    if (!iso) return "";
    const d = new Date(iso);
    if (!isFinite(d.getTime())) return "";
    return new Intl.DateTimeFormat("zh-CN", {
      timeZone: TZ,
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false
    }).format(d);
  }

  function shortWinLabel(label) {
    if (label === "5 小时") return "5h";
    if (label === "周额度") return "周";
    if (label === "活动赠送") return "赠送";
    return label || "";
  }

  function shortRemText(text) {
    if (!text) return "";
    return String(text)
      .replace(/^剩余\s*/, "")
      .replace(/\s*积分$/, "")
      .replace(/\s*\/\s*/g, "/");
  }

  function shortNoteText(text) {
    if (!text) return "";
    return String(text)
      .replace(/赠送\s*/g, "赠")
      .replace(/累计消耗\s*/g, "累耗")
      .replace(/\s*·\s*接口无重置时间/g, "")
      .replace(/免费套餐\s*·\s*/g, "")
      .replace(/\s*·\s*与同套餐其他应用共享/g, "")
      .replace(/额外用量积分\s*/g, "超额")
      .replace(/接口未给重置时间/g, "无重置时间")
      .replace(/\s*·\s*/g, "·");
  }

  function shortRelFresh(iso, now) {
    if (!iso) return "待刷";
    const t = new Date(iso).getTime();
    if (!isFinite(t)) return "待刷";
    const sec = Math.max(0, Math.round((now - t) / 1000));
    if (sec < 90) return fmtTime(iso);
    if (sec < 3600) return Math.round(sec / 60) + "分前";
    if (sec < 86400) return Math.floor(sec / 3600) + "时前";
    return fmtDateTime(iso).slice(0, 5);
  }

  function shortRemainText(iso, now, verb) {
    verb = verb || "重置";
    if (!iso) return "";
    const t = new Date(iso).getTime();
    if (!isFinite(t)) return "";
    const sec = Math.round((t - now) / 1000);
    if (sec <= 0) return verb + "已到";
    if (sec < 60) return sec + "s后" + verb;
    if (sec < 3600) return Math.round(sec / 60) + "分后" + verb;
    if (sec < 86400) {
      const h = Math.floor(sec / 3600);
      const m = Math.round((sec % 3600) / 60);
      return h + "h" + (m ? m + "m" : "") + "后" + verb;
    }
    const d = Math.floor(sec / 86400);
    const h = Math.floor((sec % 86400) / 3600);
    return d + "天" + (h ? h + "h" : "") + "后" + verb;
  }

  function compactSizeText(text) {
    return String(text || "").replace(/\s*GB$/i, "G").replace(/\.0G$/, "G");
  }

  function relFresh(iso, now) {
    if (!iso) return "尚未取数";
    const t = new Date(iso).getTime();
    if (!isFinite(t)) return "尚未取数";
    const sec = Math.max(0, Math.round((now - t) / 1000));
    const clock = fmtTime(iso);
    if (sec < 90) return clock;
    if (sec < 3600) return clock + " · " + Math.round(sec / 60) + " 分钟前";
    if (sec < 86400) {
      const h = Math.floor(sec / 3600);
      const m = Math.round((sec % 3600) / 60);
      return clock + " · " + h + " 小时" + (m ? m + " 分" : "") + "前";
    }
    return fmtDateTime(iso);
  }

  function remainText(iso, now, verb) {
    verb = verb || "重置";
    if (!iso) return "";
    const t = new Date(iso).getTime();
    if (!isFinite(t)) return "";
    const sec = Math.round((t - now) / 1000);
    if (sec <= 0) return verb + "时间已到，待重新取数";
    if (sec < 60) return "约 " + sec + " 秒后" + verb;
    if (sec < 3600) return "约 " + Math.round(sec / 60) + " 分钟后" + verb;
    if (sec < 86400) {
      const h = Math.floor(sec / 3600);
      const m = Math.round((sec % 3600) / 60);
      return "约 " + h + " 小时" + (m ? " " + m + " 分" : "") + "后" + verb;
    }
    const d = Math.floor(sec / 86400);
    const h = Math.floor((sec % 86400) / 3600);
    return "约 " + d + " 天" + (h ? " " + h + " 小时" : "") + "后" + verb;
  }

  function fillColor(tone, customColor) {
    return customColor || ("var(--" + tone + ")");
  }

  function remainingColor(value) {
    if (typeof value !== "number" || !isFinite(value)) return "var(--quota-none)";
    if (value < 20) return "var(--quota-crit)";
    if (value < 50) return "var(--quota-warn)";
    return "var(--quota-ok)";
  }

  function renderSplitBar(pct, color, trackClass) {
    const valid = typeof pct === "number" && isFinite(pct);
    if (!valid) {
      return '<div class="quota-bar ' + trackClass + '" aria-hidden="true"><i class="quota-rest is-empty"></i></div>';
    }
    const v = Math.max(0, Math.min(100, pct));
    const fillW = v >= 99.5 ? 100 : v;
    const fill = v > 0.5
      ? '<i class="quota-fill" data-fill="' + fillW + '" style="--fill:' + color + '"></i>'
      : "";
    const rest = v < 99.5 ? '<i class="quota-rest"></i>' : "";
    return '<div class="quota-bar ' + trackClass + '" aria-hidden="true">' + fill + rest + "</div>";
  }

  function fmtHeroPct(val) {
    if (typeof val !== "number" || !isFinite(val)) return "";
    const rounded = Math.round(val * 10) / 10;
    const str = Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1).replace(/\.0$/, "");
    return str + "%";
  }

  function syncScrollFade(el) {
    if (!el) return;
    const overflow = el.scrollHeight - el.clientHeight > 2;
    el.classList.toggle("fade-top", overflow && el.scrollTop > 2);
    el.classList.toggle("fade-bottom", overflow && (el.scrollTop + el.clientHeight < el.scrollHeight - 2));
  }

  function paintFills() {
    document.querySelectorAll("[data-fill]").forEach((el) => {
      const w = el.getAttribute("data-fill");
      el.style.width = w + "%";
    });
  }

  function setRefreshing(on) {
    refreshing = !!on;
    if (!refreshBtn) return;
    refreshBtn.classList.toggle("is-refreshing", refreshing);
    refreshBtn.setAttribute("aria-busy", refreshing ? "true" : "false");
    refreshBtn.setAttribute("title", refreshing ? "正在取数…" : "刷新余量");
    refreshBtn.setAttribute("aria-label", refreshing ? "正在取数" : "刷新余量");
    syncEdgeAlert();
  }

  function flashUpdated(ids) {
    if (!ids || !ids.length) return;
    const set = {};
    ids.forEach((id) => {
      set[id] = true;
      if (id === "ag-claude" || id === "ag-gemini") set.ag = true;
    });
    document.querySelectorAll(".mini[data-jump], .item[data-source], .disk-mod").forEach((el) => {
      let id = el.getAttribute("data-jump") || el.getAttribute("data-source") || "";
      if (el.classList.contains("disk-mod")) id = "disks";
      if (!set[id]) return;
      el.classList.remove("just-updated");
      void el.offsetWidth;
      el.classList.add("just-updated");
    });
    setTimeout(() => {
      document.querySelectorAll(".just-updated").forEach((el) => el.classList.remove("just-updated"));
    }, 280);
  }


  function renderDisks() {
    const show = !monitorConfig || monitorConfig.showDisks !== false;
    diskModEl.hidden = !show;
    if (!show) {
      diskModEl.innerHTML = "";
      return;
    }
    diskModEl.innerHTML =
      '<div class="disk-mod-h"><span>磁盘</span></div>' +
      '<div class="disk-grid">' +
      DISKS.map((d) => {
        const color = d.alert ? "var(--quota-crit)" : remainingColor(d.remaining);
        const tip = escHtml(d.id + " 盘 · 剩 " + d.remaining + "%（" + d.left + " / " + d.total + "，已用 " + d.used + "%）\n拖动换位");
        return (
          '<div class="disk-cell' + (d.alert ? " is-alert" : "") + '" data-disk="' + d.id + '" title="' + tip + '">' +
            '<div class="disk-letter"><span>' + d.id + '</span><span class="disk-pct">' + d.remaining + "%</span></div>" +
            renderSplitBar(d.remaining, color, "disk-track") +
            '<span class="hold-bar" aria-hidden="true"></span>' +
          "</div>"
        );
      }).join("") +
      "</div>";
  }

  function miniTip(s) {
    const name = s.title || s.short;
    const lines = [name];
    if (s.id === "ag" || s.miniKind === "dual") {
      [["ag-claude", "Claude / GPT"], ["ag-gemini", "Gemini"]].forEach((pair) => {
        const item = ITEMS.find((i) => i.id === pair[0]);
        const wins = (item && item.windows) || [];
        if (wins.length) {
          wins.forEach((w) => {
            let line = pair[1] + " " + w.label + " " + (w.remainingText || "");
            if (w.notePrefix) line += " · " + w.notePrefix;
            lines.push(line);
          });
        } else {
          lines.push(pair[1] + " 未取到");
        }
      });
    } else {
      const item = ITEMS.find((i) => i.id === s.id);
      if (item && item.plan) lines[0] = name + " · " + item.plan;
      if (item && item.kind === "balance") lines.push((item.balanceHtml || "").replace(/<[^>]+>/g, ""));
      else if (item && item.kind === "missing") lines.push("未取到");
      else if (item && item.windows) {
        item.windows.forEach((w) => {
          let line = w.label + " " + (w.remainingText || "");
          if (w.notePrefix) line += " · " + w.notePrefix;
          lines.push(line);
        });
      } else if (s.miniKind === "missing") lines.push("未取到");
      else if (s.miniText) lines.push(s.miniText);
      else if (typeof s.miniRemaining === "number") lines.push("剩余 " + s.miniRemaining + "%");
    }
    return lines.join("\n");
  }

  function miniLabel(s) {
    const fullName = s.title || s.short || s.id;
    const name = escHtml(fullName);
    const labelTag = '<span class="mini-label">' + name + "</span>";
    if (s.icon) {
      return '<img class="mini-icon" src="' + escHtml(s.icon) + '" alt="' + name + '">' + labelTag;
    }
    return '<div class="mini-name">' + name + "</div>";
  }

  function renderMinis() {
    minisEl.innerHTML = SNAPSHOT.sources.map((s) => {
      const alertCls = s.miniAlert ? " is-alert" : "";
      const label = miniLabel(s);
      const tip = escHtml(miniTip(s) + "\n拖动换位");
      if (s.miniKind === "dual") {
        const wins = (s.miniWindows || []).map((w) => {
          return renderSplitBar(w.remaining, remainingColor(w.remaining), "mini-track");
        }).join("");
        const pct = (typeof s.miniRemaining === "number") ? (s.miniRemaining + "%") : "";
        return (
          '<div class="mini is-dual' + alertCls + '" data-jump="' + escHtml(s.id) + '" title="' + tip + '">' +
            label +
            '<div class="mini-bars">' + wins + "</div>" +
            (pct ? '<div class="mini-pct">' + escHtml(pct) + "</div>" : "") +
            '<span class="hold-bar" aria-hidden="true"></span>' +
          "</div>"
        );
      }
      if (s.miniKind === "balance" || s.miniKind === "dot" || s.miniKind === "missing") {
        const text = escHtml(s.miniText || s.miniLabel || "");
        const cls = s.miniKind === "missing" ? "mini-miss" : "mini-balance";
        return (
          '<div class="mini' + alertCls + '" data-jump="' + escHtml(s.id) + '" title="' + tip + '">' +
            label +
            '<div class="' + cls + '">' + text + "</div>" +
            '<span class="hold-bar" aria-hidden="true"></span>' +
          "</div>"
        );
      }
      const color = remainingColor(s.miniRemaining);
      const pct = (typeof s.miniRemaining === "number") ? (s.miniRemaining + "%") : "";
      return (
        '<div class="mini' + alertCls + '" data-jump="' + escHtml(s.id) + '" title="' + tip + '">' +
          label +
          renderSplitBar(s.miniRemaining, color, "mini-track") +
          (pct ? '<div class="mini-pct">' + escHtml(pct) + "</div>" : "") +
          '<span class="hold-bar" aria-hidden="true"></span>' +
        "</div>"
      );
    }).join("");
  }

  function renderWindow(win, now) {
    const cd = win.noteReset ? shortRemainText(win.noteReset, now, win.untilVerb) : "";
    const extraShort = shortNoteText(win.extra || "");
    let note = "";
    if (extraShort && cd) note = extraShort + " · " + cd;
    else note = extraShort || cd || shortNoteText(win.notePrefix || "");

    const labelHtml = escHtml(shortWinLabel(win.label));
    const remShort = shortRemText(win.remainingText);
    const hasHeroNum = !win.noBar && !win.stale && typeof win.remaining === "number" && isFinite(win.remaining);
    const heroText = hasHeroNum ? fmtHeroPct(win.remaining) : (remShort || "--");
    const subText = (hasHeroNum && remShort && remShort.indexOf("/") >= 0) ? remShort : "";
    const headRight = subText ? ('<span class="win-sub">' + escHtml(subText) + "</span>") : "";
    const bar = (win.noBar || win.remaining == null)
      ? ""
      : renderSplitBar(win.remaining, remainingColor(win.remaining), "bar-track");
    return (
      '<div class="win">' +
        '<div class="win-l"><span>' + labelHtml + "</span>" + headRight + "</div>" +
        '<div class="win-hero num-hero' + (hasHeroNum ? "" : " is-text") + '">' + escHtml(heroText) + "</div>" +
        bar +
        (note ? '<div class="note" title="' + escHtml((win.extra ? win.extra + " · " : "") + (win.notePrefix || "")) + '"' + (win.noteReset ? ' data-remain="' + escHtml(win.noteReset) + '" data-note-extra="' + escHtml(extraShort) + '" data-until-verb="' + escHtml(win.untilVerb || "重置") + '"' : "") + ">" + escHtml(note) + "</div>" : "") +
      "</div>"
    );
  }

  function renderItem(item, now) {
    const older = item.older ? " is-older" : "";
    const alert = item.section === "alert" ? " is-alert" : "";
    const missing = item.kind === "missing" ? " is-missing" : "";
    const fresh = shortRelFresh(item.fetched, now);
    const displayName = item.who;
    let badge = "";
    if (item.older) badge = "旧";
    else if (item.status === "待刷新") badge = "待";
    const timeHtml = item.fetched
      ? '<time data-fresh="' + escHtml(item.fetched) + '">' + escHtml(fresh) + "</time>"
      : "<time>待刷</time>";
    let body;
    if (item.kind === "balance") {
      const balPlain = (item.balanceHtml || "").replace(/<[^>]+>/g, "").replace(/^余额\s*/, "").trim();
      const mBal = balPlain.match(/^([0-9]+(?:\.[0-9]+)?)\s*(.*)$/);
      const balBody = mBal
        ? '<div class="balance"><span class="balance-hero num-hero">' + escHtml(mBal[1]) + "</span>" + (mBal[2] ? '<span class="balance-unit">' + escHtml(mBal[2]) + "</span>" : "") + "</div>"
        : '<div class="balance"><span class="balance-hero num-hero is-text">' + escHtml(balPlain || "待刷新") + "</span></div>";
      body = balBody +
        '<div class="note" title="' + escHtml(item.note) + '">' + escHtml(shortNoteText(item.note)) + "</div>";
    } else if (item.kind === "missing") {
      body = '<div class="note">待取数</div>';
    } else {
      const isDualWin = item.windows && item.windows.length > 1;
      body = '<div class="win-grid' + (isDualWin ? " is-dual" : "") + '">' +
        item.windows.map((w) => renderWindow(w, now)).join("") +
        "</div>";
    }
    const itemId = escHtml(item.id);
    const isPaidPlan = /^(super|pro|max|plus|team|enterprise|lite|go|ultra|付费)/i.test(item.plan || "");
    const planTag = item.plan ? '<span class="plan-tag"' + (isPaidPlan ? ' data-tier="paid"' : "") + ">" + escHtml(item.plan) + "</span>" : "";
    const whoTitle = item.who + (item.plan ? (" · " + item.plan) : "");
    return (
      '<article class="item' + alert + older + missing + '" data-source="' + itemId + '" tabindex="0" aria-expanded="false" aria-controls="detail-' + itemId + '">' +
        '<div class="head">' +
          '<div class="who" title="' + escHtml(whoTitle) + '">' + (ICONS[item.id] ? '<img class="item-icon" src="' + escHtml(ICONS[item.id]) + '" alt="">' : '') + '<span class="who-name">' + escHtml(displayName) + "</span>" + planTag + "</div>" +
          '<div class="meta">' + timeHtml +
          (badge ? '<span class="state">' + escHtml(badge) + "</span>" : "") +
          "</div>" +
        "</div>" +
        body +
        '<div class="detail" id="detail-' + itemId + '">' + escHtml(item.detail) + "</div>" +
      "</article>"
    );
  }

  function renderList() {
    const now = Date.now();
    const prevScroll = listEl ? listEl.scrollTop : 0;
    const openIds = new Set();
    if (listEl) {
      listEl.querySelectorAll('.item[aria-expanded="true"]').forEach((el) => {
        const id = el.getAttribute("data-source");
        if (id) openIds.add(id);
      });
    }
    listEl.innerHTML = ITEMS.map((i) => renderItem(i, now)).join("");
    if (openIds.size) {
      listEl.querySelectorAll(".item").forEach((el) => {
        if (openIds.has(el.getAttribute("data-source"))) {
          el.setAttribute("aria-expanded", "true");
        }
      });
    }
    if (prevScroll) listEl.scrollTop = prevScroll;
    requestAnimationFrame(() => requestAnimationFrame(() => {
      paintFills();
      syncScrollFade(listEl);
    }));
  }

  // 刷新档位与倒计时、着色、贴边告警的纯计算。界面事件只消费这些结果。
  const POLL_INTERVALS = [300, 900, 3600, 21600, 43200];

  function pollPillLabel(sec) {
    return sec >= 3600 ? (Math.round(sec / 3600) + "H") : (Math.round(sec / 60) + "M");
  }

  function pollSpokenLabel(sec) {
    return sec >= 3600 ? (Math.round(sec / 3600) + " 小时") : (Math.round(sec / 60) + " 分钟");
  }

  function resolvePollSchedule(pollSeconds, prevPollMs, autoOnFlag, now, prevNextPoll) {
    if (typeof pollSeconds !== "number" || !(pollSeconds >= 60)) {
      return { pollMs: prevPollMs, nextPoll: prevNextPoll };
    }
    const nextPollMs = Math.round(pollSeconds) * 1000;
    const changed = nextPollMs !== prevPollMs;
    let next = prevNextPoll;
    if (autoOnFlag && (changed || prevNextPoll - now > nextPollMs)) next = now + nextPollMs;
    return { pollMs: nextPollMs, nextPoll: next };
  }

  function edgeAlertLevel(sources, disks, showDisks, isRefreshing) {
    let level = "ok";
    const notes = [];
    (sources || []).forEach((s) => {
      if (typeof s.miniRemaining === "number") {
        if (s.miniRemaining <= 10) {
          level = "danger";
          notes.push((s.title || s.short) + " " + s.miniRemaining + "%");
        } else if (s.miniRemaining <= 20) {
          if (level !== "danger") level = "warn";
          notes.push((s.title || s.short) + " " + s.miniRemaining + "%");
        }
      }
    });
    if (showDisks) {
      (disks || []).forEach((d) => {
        if (d.alert) {
          level = "danger";
          notes.push(d.id + "盘剩 " + d.remaining + "%");
        }
      });
    }
    if (level === "ok" && isRefreshing) level = "sync";
    return {
      level: level,
      title: notes.length ? ("余量告警：" + notes.join(" · ")) : "余量正常，移入展开"
    };
  }

  function fmtCountdown(sec) {
    sec = Math.max(0, Math.round(sec || 0));
    if (sec < 60) return sec + "s";
    if (sec < 3600) {
      const m = Math.floor(sec / 60);
      const s = sec % 60;
      return m + "m" + (s ? (s < 10 ? "0" : "") + s + "s" : "");
    }
    const h = Math.floor(sec / 3600);
    const m = Math.floor((sec % 3600) / 60);
    return h + "h" + (m ? m + "m" : "");
  }

  function updateFreshness() {
    const now = Date.now();
    document.querySelectorAll("time[data-fresh]").forEach((el) => {
      el.textContent = shortRelFresh(el.getAttribute("data-fresh"), now);
    });
    document.querySelectorAll("[data-remain]").forEach((el) => {
      const iso = el.getAttribute("data-remain");
      const extra = el.getAttribute("data-note-extra") || "";
      const verb = el.getAttribute("data-until-verb") || "重置";
      const cd = shortRemainText(iso, now, verb);
      el.textContent = (extra && cd) ? (extra + "·" + cd) : (extra || cd);
    });
    lastAllEl.textContent = (lastAll && isFinite(lastAll))
      ? ("刷新 " + shortRelFresh(new Date(lastAll).toISOString(), now))
      : "尚未取数";
    if (autoOn) {
      const left = Math.max(0, Math.ceil((nextPoll - now) / 1000));
      countdownEl.textContent = fmtCountdown(left);
    }
  }

  let collapseTimer;
  let sizeAnimReady = false;
  let sizeLockUntil = 0;
  let maxHostHeight = 0;

  function prefersReducedMotion() {
    return window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  }

  function barHeight() {
    const bar = document.getElementById("drag");
    const cs = getComputedStyle(shell);
    const border = (parseFloat(cs.borderTopWidth) || 0) + (parseFloat(cs.borderBottomWidth) || 0);
    let h = bar.getBoundingClientRect().height;
    // 嵌入外壳时，顶栏会被当前 iframe 高度裁短。scrollHeight 仍是内容高度，切回额度时按它报，避免磁盘被截断。
    if (document.documentElement.classList.contains("embed")) {
      h = Math.max(h, bar.scrollHeight);
    }
    return Math.ceil(h + border);
  }

  function measureExpandedHeight() {
    const slot = shell.querySelector(".panel-slot");
    const panel = document.getElementById("panel");
    const list = document.getElementById("list");
    if (!slot || !panel) return barHeight();
    const prev = {
      shellH: shell.style.height,
      shellMaxH: shell.style.maxHeight,
      slotT: slot.style.transition,
      slotG: slot.style.gridTemplateRows,
      slotOv: slot.style.overflow,
      pMin: panel.style.minHeight,
      pH: panel.style.height,
      pOv: panel.style.overflow,
      lMin: list ? list.style.minHeight : "",
      lOv: list ? list.style.overflow : "",
      lFlex: list ? list.style.flex : "",
      cap: shell.classList.contains("is-capped")
    };
    shell.classList.remove("is-capped");
    shell.style.height = "auto";
    shell.style.maxHeight = "none";
    slot.style.transition = "none";
    slot.style.gridTemplateRows = "max-content";
    slot.style.overflow = "visible";
    panel.style.minHeight = "auto";
    panel.style.height = "auto";
    panel.style.overflow = "visible";
    if (list) {
      list.style.minHeight = "auto";
      list.style.overflow = "visible";
      list.style.flex = "0 0 auto";
    }
    void shell.offsetHeight;
    const bodyEl = settingsOpen && viewSettingsEl ? viewSettingsEl : viewMainEl;
    let height = Math.ceil(shell.scrollHeight);
    const combined = barHeight() + Math.ceil((bodyEl ? bodyEl.scrollHeight : panel.scrollHeight));
    if (combined > height) height = combined;
    shell.style.height = prev.shellH;
    shell.style.maxHeight = prev.shellMaxH;
    slot.style.transition = prev.slotT;
    slot.style.gridTemplateRows = prev.slotG;
    slot.style.overflow = prev.slotOv;
    panel.style.minHeight = prev.pMin;
    panel.style.height = prev.pH;
    panel.style.overflow = prev.pOv;
    if (list) {
      list.style.minHeight = prev.lMin;
      list.style.overflow = prev.lOv;
      list.style.flex = prev.lFlex;
    }
    if (prev.cap) shell.classList.add("is-capped");
    return height;
  }

  function reportSize(instant) {
    const embedded = document.documentElement.classList.contains("embed");
    if (!inHost && !embedded) return;
    const width = Math.max(164, Math.min(720, Math.round(currentWidth || 164)));
    let height;
    if (expanded) {
      height = measureExpandedHeight();
      let hostMax = 0;
      if (maxHostHeight && maxHostHeight > 200) hostMax = maxHostHeight;
      else if (window.screen && screen.availHeight) {
        const avail = Math.floor(screen.availHeight);
        if (avail > 200) hostMax = avail;
      }
      const capAt = hostMax ? Math.min(Math.floor(hostMax * 0.9), 920) : 820;
      if (capAt && height > capAt) {
        height = capAt;
        shell.classList.add("is-capped");
      } else {
        shell.classList.remove("is-capped");
      }
    } else {
      shell.classList.remove("is-capped");
      height = barHeight();
    }
    if (height < 72) height = 72;
    const skip = instant || !sizeAnimReady || prefersReducedMotion();
    sizeLockUntil = Date.now() + (skip ? 0 : 360);
    post({ type: "resize", width: width, height: height, instant: skip ? 1 : 0 });
    sizeAnimReady = true;
    requestAnimationFrame(() => {
      syncScrollFade(listEl);
      syncScrollFade(setBodyEl);
    });
  }

  function setSettingsOpen(open) {
    settingsOpen = !!open;
    if (settingsBtn) settingsBtn.setAttribute("aria-pressed", settingsOpen ? "true" : "false");
    if (viewMainEl) viewMainEl.hidden = settingsOpen;
    if (viewSettingsEl) viewSettingsEl.hidden = !settingsOpen;
    if (settingsOpen) {
      if (!expanded) setExpanded(true);
      renderSettings();
    } else {
      requestAnimationFrame(() => requestAnimationFrame(() => reportSize(prefersReducedMotion())));
    }
    postUiPinned();
  }

  function buildMcpSnippet() {
    const obj = {
      mcpServers: {
        "quota-monitor": {
          command: mcpMeta.python || "python",
          args: [mcpMeta.script || "<path-to-quota-monitor>\\mcp_server.py"]
        }
      }
    };
    return JSON.stringify(obj, null, 2);
  }

  function copyText(text) {
    if (inHost) {
      post({ type: "copy", textB64: toBase64Utf8(text) });
      return;
    }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(() => say("已复制到剪贴板"), () => say("复制失败"));
    }
  }

  function renderSettings() {
    if (!setBodyEl) return;
    document.querySelectorAll(".seg-tab").forEach((btn) => {
      const act = btn.getAttribute("data-set-tab") === activeSettingsTab;
      btn.classList.toggle("is-active", act);
      btn.setAttribute("aria-selected", act ? "true" : "false");
    });

    const cfg = monitorConfig || { pollSeconds: 300, disks: [], sources: [] };
    if (activeSettingsTab === "sources") {
      const rows = (cfg.sources || []).map((s) => {
        const isBuiltin = s.kind === "builtin";
        const fullTitle = s.title || s.id;
        const iconHtml = ICONS[s.id]
          ? '<img class="item-icon" src="' + escHtml(ICONS[s.id]) + '" alt="">'
          : '<span class="set-badge" style="background:' + escHtml(s.color || "#5dce8a") + '">' + escHtml(fullTitle.slice(0, 1)) + "</span>";
        const kindLabel = isBuiltin ? "内置" : (s.kind === "command" ? "命令" : "HTTP");
        const subText = isBuiltin
          ? (s.note || "内置通道")
          : (s.kind === "command" ? (s.command || "") : ((s.method || "GET") + " " + (s.url || "")));
        const checked = s.enabled !== false ? "true" : "false";
        return (
          '<div class="set-row" title="' + escHtml(fullTitle + " · " + subText) + '">' +
            '<div class="set-row-l">' +
              iconHtml +
              '<div class="set-row-info">' +
                '<div class="set-row-title">' + escHtml(fullTitle) + (isBuiltin ? "" : '<span class="set-tag">' + kindLabel + "</span>") + "</div>" +
              "</div>" +
            "</div>" +
            '<div class="set-row-r">' +
              (isBuiltin ? "" : '<button type="button" class="btn-mini-del" data-del-src="' + escHtml(s.id) + '">删</button>') +
              '<button type="button" class="switch" role="switch" aria-checked="' + checked + '" data-toggle-src="' + escHtml(s.id) + '" aria-label="启用 ' + escHtml(fullTitle) + '"><span class="knob"></span></button>' +
            "</div>" +
          "</div>"
        );
      }).join("");

      const formHtml = addFormOpen
        ? (
          '<form class="set-form" id="add-src-form">' +
            '<div class="set-field"><label>ID（英文）</label><input class="set-input" name="id" placeholder="openrouter" required></div>' +
            '<div class="set-field"><label>名称</label><input class="set-input" name="title" placeholder="OpenRouter" required></div>' +
            '<div class="set-field"><label>方式</label><select class="set-select" name="kind" id="add-kind"><option value="http_json">HTTP JSON</option><option value="command">本地命令</option></select></div>' +
            '<div class="set-field"><label>形态</label><select class="set-select" name="displayMode"><option value="balance">钱包余额</option><option value="percent">百分比条</option></select></div>' +
            '<div class="set-field"><label>单位</label><input class="set-input" name="unit" value="元" placeholder="元 / USD"></div>' +
            '<div class="set-field" data-kind-row="http"><label>URL</label><input class="set-input" name="url" placeholder="https://..."></div>' +
            '<div class="set-field" data-kind-row="http"><label>密钥环境变量</label><input class="set-input" name="authEnv" placeholder="API_KEY"></div>' +
            '<div class="set-field" data-kind-row="http"><label>数值路径</label><input class="set-input" name="valuePath" placeholder="data.balance"></div>' +
            '<div class="set-field" data-kind-row="cmd" style="display:none"><label>执行命令</label><input class="set-input" name="command" placeholder=\'python check.py\'></div>' +
            '<div class="set-form-actions">' +
              '<button type="button" class="btn" id="add-cancel">取消</button>' +
              '<button type="submit" class="btn btn-solid">保存</button>' +
            "</div>" +
          "</form>"
        )
        : "";

      const disksChecked = cfg.showDisks !== false ? "true" : "false";
      const diskToggleRow =
        '<div class="set-row" title="磁盘空间监控组件">' +
          '<div class="set-row-l">' +
            '<span class="set-badge" style="background:var(--disk)">盘</span>' +
            '<div class="set-row-info"><div class="set-row-title">磁盘组件</div></div>' +
          "</div>" +
          '<div class="set-row-r">' +
            '<button type="button" class="switch" role="switch" aria-checked="' + disksChecked + '" data-toggle-disks-mod="1" aria-label="启用 磁盘组件"><span class="knob"></span></button>' +
          "</div>" +
        "</div>";

      setBodyEl.innerHTML =
        '<div class="set-sec-title">监控源开关</div>' +
        '<div class="set-card">' + rows + diskToggleRow + "</div>" +
        '<div class="set-add-box">' +
          '<button type="button" class="set-add-toggle" id="toggle-add-form"><span>+ 新增源</span><span>' + (addFormOpen ? "收起" : "展开") + "</span></button>" +
          formHtml +
        "</div>";

      const addKindEl = document.getElementById("add-kind");
      if (addKindEl) {
        addKindEl.addEventListener("change", () => {
          const isCmd = addKindEl.value === "command";
          setBodyEl.querySelectorAll('[data-kind-row="http"]').forEach((el) => { el.style.display = isCmd ? "none" : ""; });
          setBodyEl.querySelectorAll('[data-kind-row="cmd"]').forEach((el) => { el.style.display = isCmd ? "" : "none"; });
          requestAnimationFrame(() => reportSize(true));
        });
      }
      const addFormEl = document.getElementById("add-src-form");
      if (addFormEl) {
        addFormEl.addEventListener("submit", (ev) => {
          ev.preventDefault();
          const fd = new FormData(addFormEl);
          const id = String(fd.get("id") || "").trim();
          const title = String(fd.get("title") || "").trim();
          const kind = String(fd.get("kind") || "http_json");
          if (!/^[a-zA-Z0-9_-]{1,32}$/.test(id)) {
            say("ID 仅允许字母、数字、下划线或短横线");
            return;
          }
          if (!title) {
            say("请填写名称");
            return;
          }
          if (kind === "http_json" && !String(fd.get("url") || "").trim()) {
            say("请填写接口 URL");
            return;
          }
          if (kind === "command" && !String(fd.get("command") || "").trim()) {
            say("请填写执行命令");
            return;
          }
          const entry = {
            id: id,
            kind: kind,
            enabled: true,
            short: title,
            title: title,
            color: "#34d399",
            displayMode: String(fd.get("displayMode") || "balance"),
            unit: String(fd.get("unit") || "元").trim() || "元"
          };
          if (kind === "http_json") {
            entry.url = String(fd.get("url") || "").trim();
            entry.method = "GET";
            const envName = String(fd.get("authEnv") || "").trim();
            const vPath = String(fd.get("valuePath") || "").trim();
            if (envName) entry.authEnv = envName;
            if (vPath) entry.valuePath = vPath;
          } else {
            entry.command = String(fd.get("command") || "").trim();
          }
          const next = JSON.parse(JSON.stringify(monitorConfig));
          const idx = next.sources.findIndex((x) => x.id === id);
          if (idx >= 0) next.sources[idx] = entry;
          else next.sources.push(entry);
          addFormOpen = false;
          saveMonitorConfig(next, true);
          say("已保存自定义监控源 " + title);
        });
      }
    } else if (activeSettingsTab === "general") {
      const pollSec = Number(cfg.pollSeconds || 300);
      const intervals = POLL_INTERVALS;
      const pills = intervals.map((sec) => {
        const label = pollPillLabel(sec);
        return '<button type="button" class="seg-pill' + (pollSec === sec ? " is-active" : "") + '" data-poll-sec="' + sec + '">' + label + "</button>";
      }).join("");
      const autoStartOn = autostartBtn && autostartBtn.getAttribute("aria-checked") === "true";

      const diskRows = (cfg.disks || []).map((d) => {
        const ch = d.enabled !== false ? "true" : "false";
        return (
          '<div class="set-row">' +
            '<div class="set-row-l"><strong>' + escHtml(d.id) + '</strong></div>' +
            '<div class="set-row-r">' +
              '<input type="number" min="10" max="99" class="set-input disk-num" data-disk-alert="' + escHtml(d.id) + '" value="' + escHtml(d.alertUsed || 90) + '"><span style="font-size:10px;color:var(--muted)">%</span>' +
              '<button type="button" class="switch" role="switch" aria-checked="' + ch + '" data-toggle-disk="' + escHtml(d.id) + '" aria-label="监控 ' + escHtml(d.id) + ' 盘"><span class="knob"></span></button>' +
            "</div>" +
          "</div>"
        );
      }).join("");

      const edgeHideOn = cfg.edgeHide !== false;
      setBodyEl.innerHTML =
        '<div class="set-sec-title">刷新与自启</div>' +
        '<div class="set-card">' +
          '<div class="set-row"><div class="set-row-l"><span>自动刷新</span></div><button type="button" class="switch" role="switch" aria-checked="' + (autoOn ? "true" : "false") + '" id="set-auto-sw"><span class="knob"></span></button></div>' +
          '<div class="set-row" style="flex-direction:column;align-items:stretch;gap:5px"><div class="set-row-l"><span>刷新间隔</span></div><div class="seg-pills">' + pills + "</div></div>" +
          '<div class="set-row"><div class="set-row-l"><span>开机自启</span></div><button type="button" class="switch" role="switch" aria-checked="' + (autoStartOn ? "true" : "false") + '" id="set-autostart-sw"><span class="knob"></span></button></div>' +
          '<div class="set-row" title="拖到屏幕最左或最右边缘后离开鼠标自动缩成细边条"><div class="set-row-l"><span>贴边自动隐身</span></div><button type="button" class="switch" role="switch" aria-checked="' + (edgeHideOn ? "true" : "false") + '" id="set-edgehide-sw"><span class="knob"></span></button></div>' +
        "</div>" +
        '<div class="set-sec-title">磁盘告警阈值</div>' +
        '<div class="set-card">' + diskRows + "</div>" +
        '<div class="set-add-box" style="display:flex;align-items:center;gap:5px">' +
          '<input class="set-input" id="add-disk-input" maxlength="2" style="width:52px" placeholder="D">' +
          '<button type="button" class="btn" id="add-disk-btn" style="flex:1">加盘符</button>' +
        "</div>";

      setBodyEl.querySelectorAll("[data-disk-alert]").forEach((inp) => {
        inp.addEventListener("change", () => {
          const did = inp.getAttribute("data-disk-alert");
          const val = Math.max(10, Math.min(99, parseInt(inp.value, 10) || 90));
          inp.value = String(val);
          const next = JSON.parse(JSON.stringify(monitorConfig));
          const target = (next.disks || []).find((x) => x.id === did);
          if (target) {
            target.alertUsed = val;
            saveMonitorConfig(next, true);
          }
        });
      });
    } else if (activeSettingsTab === "mcp") {
      const snippet = buildMcpSnippet();
      const statusCls = mcpTestState.status === "ok" ? " is-ok" : (mcpTestState.status === "err" ? " is-err" : "");
      const toolNames = [
        "quota_get_status",
        "quota_list_monitors",
        "quota_toggle_monitor",
        "quota_upsert_monitor",
        "quota_remove_monitor",
        "quota_set_disks",
        "quota_set_poll_interval",
        "quota_refresh_now"
      ];
      setBodyEl.innerHTML =
        '<div class="mcp-box">' +
          '<div class="set-row-title">MCP · stdio</div>' +
          '<pre class="mcp-pre">' + escHtml(snippet) + "</pre>" +
          '<div class="mcp-actions">' +
            '<button type="button" class="btn btn-solid" id="mcp-copy-btn">复制</button>' +
            '<button type="button" class="btn" id="mcp-test-btn">自检</button>' +
            '<span class="mcp-status' + statusCls + '">' + escHtml(mcpTestState.text) + "</span>" +
          "</div>" +
        "</div>" +
        '<div class="mcp-box">' +
          '<div class="set-row-title">Tools (' + toolNames.length + ")</div>" +
          '<div class="mcp-tools">' + toolNames.map((n) => '<span class="mcp-tool-chip">' + escHtml(n.replace(/^quota_/, "")) + "</span>").join("") + "</div>" +
        "</div>";
    }
    requestAnimationFrame(() => requestAnimationFrame(() => {
      reportSize(true);
      syncScrollFade(setBodyEl);
    }));
  }

  function setExpanded(next) {
    const reduce = prefersReducedMotion();
    clearTimeout(collapseTimer);
    expanded = next;
    if (!expanded && settingsOpen) {
      settingsOpen = false;
      if (settingsBtn) settingsBtn.setAttribute("aria-pressed", "false");
      if (viewMainEl) viewMainEl.hidden = false;
      if (viewSettingsEl) viewSettingsEl.hidden = true;
    }
    shell.classList.toggle("is-open", expanded);
    if (!expanded) shell.classList.remove("is-capped");
    toggleBtn.setAttribute("aria-expanded", expanded ? "true" : "false");
    toggleBtn.setAttribute("aria-label", expanded ? "收起详细面板" : "展开详细面板");
    if (headlineEl) headlineEl.textContent = "";
    requestAnimationFrame(() => requestAnimationFrame(() => {
      paintFills();
      reportSize(reduce);
    }));
    postUiPinned();
    if (window.parent && window.parent !== window) {
      try { window.parent.postMessage({ type: "module-expand-state", tab: "quota", expanded: !!expanded }, "*"); } catch (e) {}
    }
  }

  function say(msg) {
    toastEl.textContent = msg;
    toastEl.classList.add("on");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toastEl.classList.remove("on"), 2200);
  }

  function refreshStatus() {
    requestRefresh();
  }

  if (headlineEl) headlineEl.textContent = "";
  if (overallEl) overallEl.textContent = "";
  syncAgMini();
  renderMinis();
  renderDisks();
  renderList();
  updateFreshness();
  setExpanded(expanded);
  installReorder(minisEl, ".mini", (el) => el.getAttribute("data-jump"), (ids) => {
    sourceOrder = ids;
    SNAPSHOT.sources = sortByOrder(SNAPSHOT.sources, sourceOrder, (s) => s.id);
    syncItemsOrder();
    renderList();
    persistOrders();
  }, "grid");
  installReorder(diskModEl, ".disk-cell", (el) => el.getAttribute("data-disk"), (ids) => {
    diskOrder = ids;
    DISKS = sortByOrder(DISKS, diskOrder, (d) => d.id);
    persistOrders();
  }, "grid");
  if (inHost) {
    post({ type: "order", action: "get" });
    post({ type: "screen" });
    post({ type: "config", action: "get" });
    post({ type: "cache" });
  }
  requestAnimationFrame(() => requestAnimationFrame(() => {
    paintFills();
    reportSize(true);
    if (inHost) requestRefresh();
  }));
  if (inHost) {
    if (window.ResizeObserver && dragEl) {
      const ro = new ResizeObserver(() => {
        if (!expanded && Date.now() >= sizeLockUntil) reportSize(prefersReducedMotion());
      });
      ro.observe(dragEl);
    }
    window.addEventListener("load", () => reportSize(true));
    if (document.fonts && document.fonts.ready) {
      document.fonts.ready.then(() => reportSize(true));
    }
  }


  function layoutRect(el) {
    const prev = el.style.transform;
    el.style.transform = "none";
    const r = el.getBoundingClientRect();
    el.style.transform = prev;
    return r;
  }

  function installReorder(root, selector, getId, onMove, axis) {
    if (!root) return;
    axis = axis || "x";
    const HOLD_MS = 180;
    const DRAG_THRESHOLD_SQ = 64;
    let press = null;
    let winBound = false;

    function clearHold() {
      if (!press) return;
      if (press.timer) {
        clearTimeout(press.timer);
        press.timer = null;
      }
      if (press.item) press.item.classList.remove("is-holding");
    }

    function finishShift(el) {
      el.classList.remove("is-shifting");
      el.style.transition = "";
      el.style.transform = "";
    }

    function flipSiblings(skip, mutate) {
      const items = Array.prototype.slice.call(root.querySelectorAll(selector));
      const first = new Map();
      items.forEach((el) => {
        if (el === skip) return;
        first.set(el, el.getBoundingClientRect());
      });
      mutate();
      const reduce = prefersReducedMotion();
      items.forEach((el) => {
        if (el === skip) return;
        const a = first.get(el);
        if (!a) return;
        const b = el.getBoundingClientRect();
        const dx = a.left - b.left;
        const dy = a.top - b.top;
        if (!dx && !dy) return;
        el.style.transition = "none";
        el.style.transform = "translate(" + dx + "px, " + dy + "px)";
        void el.offsetWidth;
        if (reduce) {
          el.style.transform = "";
          return;
        }
        el.classList.add("is-shifting");
        el.style.transition = "transform 160ms var(--ease-out)";
        el.style.transform = "";
        const done = () => finishShift(el);
        el.addEventListener("transitionend", done, { once: true });
        setTimeout(done, 200);
      });
    }

    function currentIds() {
      return Array.prototype.slice.call(root.querySelectorAll(selector)).map(getId).filter(Boolean);
    }

    function moveToIndex(item, index) {
      const items = Array.prototype.slice.call(root.querySelectorAll(selector));
      const from = items.indexOf(item);
      if (from < 0 || index < 0 || index >= items.length || index === from) return false;
      const target = items[index];
      flipSiblings(item, () => {
        const grid = item.parentNode;
        if (from < index) {
          if (target && target.nextSibling) grid.insertBefore(item, target.nextSibling);
          else grid.appendChild(item);
        } else {
          grid.insertBefore(item, target);
        }
      });
      return true;
    }

    function indexForPoint(x, y) {
      if (!press || !press.slotCenters || !press.slotCenters.length) return 0;
      let best = 0;
      let bestDist = Infinity;
      for (let i = 0; i < press.slotCenters.length; i++) {
        const c = press.slotCenters[i];
        let d;
        if (axis === "y") d = Math.abs(y - c.y);
        else if (axis === "grid") d = (x - c.x) * (x - c.x) + (y - c.y) * (y - c.y);
        else d = Math.abs(x - c.x);
        if (d < bestDist) {
          bestDist = d;
          best = i;
        }
      }
      return best;
    }

    function follow(item, x, y) {
      if (!press) return;
      const slot = press.slotRects && press.slotRects[press.currentIdx];
      const baseLeft = slot ? slot.left : layoutRect(item).left;
      const baseTop = slot ? slot.top : layoutRect(item).top;
      const dx = x - baseLeft - press.offsetX;
      const dy = y - baseTop - press.offsetY;
      item.style.transition = "none";
      item.style.transform = "translate(" + dx + "px, " + dy + "px) scale(" + press.scale + ")";
    }

    function bindWindow() {
      if (winBound) return;
      winBound = true;
      window.addEventListener("pointermove", onWindowMove);
      window.addEventListener("pointerup", cancelOrEnd);
      window.addEventListener("pointercancel", cancelOrEnd);
      window.addEventListener("blur", cancelOrEnd);
    }

    function unbindWindow() {
      if (!winBound) return;
      winBound = false;
      window.removeEventListener("pointermove", onWindowMove);
      window.removeEventListener("pointerup", cancelOrEnd);
      window.removeEventListener("pointercancel", cancelOrEnd);
      window.removeEventListener("blur", cancelOrEnd);
    }

    function startGrab(item, x, y) {
      if (!press || press.grabbed) return;
      reordering = true;
      postUiPinned();
      skipClick = true;
      clearHold();
      item.classList.add("is-grabbed");
      const items = Array.prototype.slice.call(root.querySelectorAll(selector));
      const slotRects = items.map((el) => layoutRect(el));
      const slotCenters = slotRects.map((r) => ({ x: r.left + r.width / 2, y: r.top + r.height / 2 }));
      const startIdx = Math.max(0, items.indexOf(item));
      const r = slotRects[startIdx] || layoutRect(item);
      press.grabbed = true;
      press.slotRects = slotRects;
      press.slotCenters = slotCenters;
      press.currentIdx = startIdx;
      press.offsetX = Math.max(0, Math.min(r.width, press.startX - r.left));
      press.offsetY = Math.max(0, Math.min(r.height, press.startY - r.top));
      press.scale = prefersReducedMotion() ? 1 : 1.06;
      follow(item, x, y);
      try { item.setPointerCapture(press.pointerId); } catch (err) {}
    }

    function endGrab(item) {
      const reduce = prefersReducedMotion();
      item.classList.remove("is-grabbed", "is-holding");
      if (reduce) {
        item.style.transition = "none";
        item.style.transform = "";
      } else {
        item.style.transition = "transform 180ms var(--ease-out)";
        item.style.transform = "";
        setTimeout(() => { item.style.transition = ""; }, 210);
      }
      reordering = false;
      postUiPinned();
      onMove(currentIds());
      if (pendingPaint) paintAll();
    }

    function onWindowMove(e) {
      if (!press || press.item == null) return;
      if (press.pointerId != null && e.pointerId != null && e.pointerId !== press.pointerId) return;
      press.x = e.clientX;
      press.y = e.clientY;
      if (!press.grabbed) {
        const dx = e.clientX - press.startX;
        const dy = e.clientY - press.startY;
        const distSq = dx * dx + dy * dy;
        if (distSq >= DRAG_THRESHOLD_SQ) {
          const allow = axis === "y"
            ? (Math.abs(dy) >= Math.abs(dx) * 0.8)
            : (axis === "grid" ? true : (Math.abs(dx) >= Math.abs(dy) * 0.8));
          if (allow) {
            startGrab(press.item, e.clientX, e.clientY);
          } else {
            clearHold();
            unbindWindow();
            press = null;
          }
        }
        return;
      }
      const nextIdx = indexForPoint(e.clientX, e.clientY);
      if (nextIdx !== press.currentIdx && moveToIndex(press.item, nextIdx)) {
        press.currentIdx = nextIdx;
      }
      follow(press.item, e.clientX, e.clientY);
    }

    function cancelOrEnd(e) {
      if (!press) return;
      if (e && e.type !== "blur" && e.type !== "pointercancel" && press.pointerId != null && e.pointerId != null && e.pointerId !== press.pointerId) return;
      const item = press.item;
      const grabbed = press.grabbed;
      clearHold();
      unbindWindow();
      if (grabbed) {
        try { if (press.pointerId != null) item.releasePointerCapture(press.pointerId); } catch (err) {}
        endGrab(item);
        setTimeout(() => { skipClick = false; }, 0);
      } else if (item) {
        item.classList.remove("is-holding");
      }
      press = null;
    }

    root.addEventListener("pointerdown", (e) => {
      if (e.button !== 0 && e.pointerType !== "touch") return;
      const item = e.target.closest(selector);
      if (!item || !root.contains(item)) return;
      if (press && press.grabbed) return;
      e.preventDefault();
      press = {
        item: item,
        x: e.clientX,
        y: e.clientY,
        startX: e.clientX,
        startY: e.clientY,
        grabbed: false,
        pointerId: e.pointerId,
        slotRects: null,
        slotCenters: null,
        currentIdx: 0,
        offsetX: 0,
        offsetY: 0,
        scale: 1,
        timer: setTimeout(() => {
          if (!press || press.item !== item) return;
          startGrab(item, press.x, press.y);
        }, HOLD_MS)
      };
      item.classList.add("is-holding");
      bindWindow();
    });
  }


  document.querySelectorAll("[data-resize-edge]").forEach((el) => {
    el.addEventListener("mousedown", (e) => {
      if (e.button !== 0 || !inHost) return;
      e.preventDefault();
      e.stopPropagation();
      post({ type: "resize-edge", edge: el.getAttribute("data-resize-edge") });
    });
  });

  dragEl.addEventListener("mousedown", (e) => {
    if (e.button !== 0) return;
    if (e.target.closest("button, a, .mini, .disk-mod, .no-drag, .resize-edge")) return;
    post({ type: "drag" });
  });

  toggleBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    setExpanded(!expanded);
  });

  // Clicking the compact bar (not action buttons) toggles the panel.
  diskModEl.addEventListener("click", (e) => {
    e.stopPropagation();
    if (skipClick) { skipClick = false; return; }
    setExpanded(true);
  });

  dragEl.addEventListener("click", (e) => {
    if (e.target.closest("button, a")) return;
    if (skipClick) { skipClick = false; return; }
    if (e.target.closest(".disk-mod")) {
      setExpanded(true);
      return;
    }
    if (e.target.closest(".mini")) {
      const wasOpen = expanded;
      setExpanded(true);
      const jump = e.target.closest(".mini").getAttribute("data-jump");
      const map = { ag: "ag-gemini" };
      const targetId = map[jump] || jump;
      const delay = (!wasOpen && !prefersReducedMotion()) ? 260 : 0;
      setTimeout(() => {
        const target = document.querySelector('[data-source="' + targetId + '"]');
        if (target) {
          target.scrollIntoView({ block: "nearest", behavior: prefersReducedMotion() ? "auto" : "smooth" });
          target.focus();
        }
      }, delay);
      return;
    }
    setExpanded(!expanded);
  });

  closeBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    if (inHost) post({ type: "close" });
    else say("桌面窗口中点这里会关闭悬浮栏");
  });

  refreshBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    refreshStatus();
  });

  autoBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    autoOn = !autoOn;
    autoBtn.setAttribute("aria-checked", autoOn ? "true" : "false");
    if (autoOn) {
      nextPoll = Date.now() + POLL_MS;
      updateFreshness();
    } else {
      countdownEl.textContent = "关";
    }
  });

  const autostartBtn = document.getElementById("autostart");
  function setAutostartUi(on) {
    if (!autostartBtn) return;
    autostartBtn.setAttribute("aria-checked", on ? "true" : "false");
  }
  if (autostartBtn) {
    autostartBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      const next = autostartBtn.getAttribute("aria-checked") !== "true";
      if (!inHost) {
        say("请在本机桌面悬浮栏里开关开机自启");
        return;
      }
      post({ type: "autostart", action: "set", on: next ? "true" : "false" });
    });
    if (inHost) post({ type: "autostart", action: "get" });
  }

  function toggleItemDetail(item) {
    const open = item.getAttribute("aria-expanded") === "true";
    item.setAttribute("aria-expanded", open ? "false" : "true");
    requestAnimationFrame(() => requestAnimationFrame(() => reportSize()));
  }

  listEl.addEventListener("click", (e) => {
    const item = e.target.closest(".item");
    if (!item) return;
    toggleItemDetail(item);
  });

  listEl.addEventListener("keydown", (e) => {
    const item = e.target.closest(".item");
    if (!item) return;
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      toggleItemDetail(item);
    }
  });

  if (settingsBtn) {
    settingsBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      setSettingsOpen(!settingsOpen);
    });
  }
  if (settingsBackBtn) {
    settingsBackBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      setSettingsOpen(false);
    });
  }
  document.querySelectorAll(".seg-tab").forEach((tab) => {
    tab.addEventListener("click", () => {
      activeSettingsTab = tab.getAttribute("data-set-tab") || "sources";
      renderSettings();
    });
  });
  if (setBodyEl) {
    setBodyEl.addEventListener("click", (e) => {
      const tglSrc = e.target.closest("[data-toggle-src]");
      if (tglSrc) {
        const sid = tglSrc.getAttribute("data-toggle-src");
        const next = JSON.parse(JSON.stringify(monitorConfig));
        const item = (next.sources || []).find((x) => x.id === sid);
        if (item) {
          item.enabled = !(item.enabled !== false);
          saveMonitorConfig(next, item.enabled);
        }
        return;
      }
      if (e.target.closest("[data-toggle-disks-mod]")) {
        const next = JSON.parse(JSON.stringify(monitorConfig));
        next.showDisks = !(next.showDisks !== false);
        saveMonitorConfig(next, next.showDisks);
        return;
      }
      const delSrc = e.target.closest("[data-del-src]");
      if (delSrc) {
        const sid = delSrc.getAttribute("data-del-src");
        const next = JSON.parse(JSON.stringify(monitorConfig));
        next.sources = (next.sources || []).filter((x) => x.id !== sid);
        saveMonitorConfig(next, false);
        say("已删除 " + sid);
        return;
      }
      if (e.target.closest("#toggle-add-form") || e.target.closest("#add-cancel")) {
        addFormOpen = !addFormOpen;
        renderSettings();
        return;
      }
      if (e.target.closest("#set-auto-sw")) {
        autoBtn.click();
        renderSettings();
        return;
      }
      if (e.target.closest("#set-autostart-sw")) {
        if (autostartBtn) autostartBtn.click();
        return;
      }
      if (e.target.closest("#set-edgehide-sw")) {
        const next = JSON.parse(JSON.stringify(monitorConfig));
        next.edgeHide = !(next.edgeHide !== false);
        saveMonitorConfig(next, false);
        return;
      }
      const pollBtn = e.target.closest("[data-poll-sec]");
      if (pollBtn) {
        const sec = parseInt(pollBtn.getAttribute("data-poll-sec"), 10) || 300;
        const next = JSON.parse(JSON.stringify(monitorConfig));
        next.pollSeconds = sec;
        saveMonitorConfig(next, false);
        if (autoOn) {
          nextPoll = Date.now() + POLL_MS;
          updateFreshness();
        }
        const labelText = pollSpokenLabel(sec);
        say("自动刷新已设为 " + labelText);
        return;
      }
      const tglDisk = e.target.closest("[data-toggle-disk]");
      if (tglDisk) {
        const did = tglDisk.getAttribute("data-toggle-disk");
        const next = JSON.parse(JSON.stringify(monitorConfig));
        const d = (next.disks || []).find((x) => x.id === did);
        if (d) {
          d.enabled = !(d.enabled !== false);
          saveMonitorConfig(next, d.enabled);
        }
        return;
      }
      if (e.target.closest("#add-disk-btn")) {
        const inp = document.getElementById("add-disk-input");
        const letter = (inp ? inp.value : "").trim().toUpperCase().replace(":", "");
        if (!/^[A-Z]$/.test(letter)) {
          say("请输入单个盘符字母（如 D）");
          return;
        }
        const next = JSON.parse(JSON.stringify(monitorConfig));
        next.disks = next.disks || [];
        if (next.disks.some((x) => x.id === letter)) {
          say(letter + " 盘已在监控列表");
          return;
        }
        next.disks.push({ id: letter, enabled: true, alertUsed: 90 });
        saveMonitorConfig(next, true);
        say("已添加 " + letter + " 盘");
        return;
      }
      if (e.target.closest("#mcp-copy-btn")) {
        copyText(buildMcpSnippet());
        return;
      }
      if (e.target.closest("#mcp-test-btn")) {
        if (!inHost) {
          say("请在桌面窗口内运行 MCP 自检");
          return;
        }
        mcpTestState = { status: "idle", text: "检测中…" };
        renderSettings();
        post({ type: "mcp-test" });
      }
    });
  }

  if (edgeStripEl) {
    edgeStripEl.addEventListener("click", (e) => {
      e.stopPropagation();
      post({ type: "peek" });
    });
  }

  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      if (settingsOpen) setSettingsOpen(false);
      else if (expanded) setExpanded(false);
    }
  });

  setInterval(() => {
    let anyExpired = false;
    ITEMS.forEach((item) => {
      if (item.windows && expireWindows(item.windows)) {
        anyExpired = true;
      }
    });
    if (anyExpired) {
      syncAgMini();
      paintAll();
    } else {
      updateFreshness();
    }
    if (autoOn && Date.now() >= nextPoll) {
      nextPoll = Date.now() + POLL_MS;
      requestRefresh();
    }
  }, 1000);

  if (listEl) listEl.addEventListener("scroll", () => syncScrollFade(listEl), { passive: true });
  if (setBodyEl) setBodyEl.addEventListener("scroll", () => syncScrollFade(setBodyEl), { passive: true });

  window.addEventListener("resize", () => {
    const embedded = document.documentElement.classList.contains("embed");
    if (!inHost && !embedded) return;
    const w = Math.ceil(document.documentElement.clientWidth || shell.getBoundingClientRect().width || 164);
    if (w >= 164 && w <= 720) currentWidth = w;
    syncScrollFade(listEl);
    syncScrollFade(setBodyEl);
    reportSize(prefersReducedMotion());
  });

  // 供 node --test 调用的纯函数出口。浏览器里没有 CommonJS module，这条分支不执行。
  if (typeof module !== "undefined" && module.exports) {
    module.exports = {
      fmtCountdown: fmtCountdown,
      remainingColor: remainingColor,
      windowColor: windowColor,
      lowestRemaining: lowestRemaining,
      shortRemainText: shortRemainText,
      remainText: remainText,
      shortRelFresh: shortRelFresh,
      relFresh: relFresh,
      notePrefixFromReset: notePrefixFromReset,
      expireWindows: expireWindows,
      escHtml: escHtml,
      shortWinLabel: shortWinLabel,
      shortRemText: shortRemText,
      shortNoteText: shortNoteText,
      compactSizeText: compactSizeText,
      fillColor: fillColor,
      renderSplitBar: renderSplitBar,
      fmtHeroPct: fmtHeroPct,
      parseOrder: parseOrder,
      sortByOrder: sortByOrder,
      POLL_INTERVALS: POLL_INTERVALS,
      pollPillLabel: pollPillLabel,
      pollSpokenLabel: pollSpokenLabel,
      resolvePollSchedule: resolvePollSchedule,
      edgeAlertLevel: edgeAlertLevel
    };
  }
  window.applyLive = applyLive;
  window.__quotaReportSize = reportSize;
})();


(function(){
  if (!/(?:\?|&)embed=1(?:&|$)/.test(location.search)) return;
  document.documentElement.classList.add("embed");
  // 默认保持收起，详情由外壳的展开按钮切换。
  function applyHost(data){
    try {
      if (!data || !data.type) return;
      if (data.type === "refresh-result" && typeof applyLive === "function") applyLive(data);
      else if (data.type === "cache-result" && data.payload && typeof applyLive === "function") applyLive(data.payload, { silent: true });
      else if (typeof window.__deskmonOnHost === "function") window.__deskmonOnHost(data);
    } catch (e) {
    }
  }
  window.addEventListener("message", function(ev){
    var data = ev.data;
    if (typeof data === "string") { try { data = JSON.parse(data); } catch (e) { return; } }
    if (data && data.type === "shell-toggle-expand") {
      var t = document.getElementById("toggle");
      if (t) t.click();
      return;
    }
    if (data && data.type === "shell-report-size") {
      try { if (typeof window.__quotaReportSize === "function") window.__quotaReportSize(true); } catch (e) {}
      return;
    }
    applyHost(data);
  });
  setTimeout(function(){
    try {
      // iframe 里的 chrome.webview 不一定把消息送到宿主，同时交给外壳转发。
      if (window.parent && window.parent !== window) {
        window.parent.postMessage({ type: "cache" }, "*");
      }
      if (window.chrome && window.chrome.webview) {
        window.chrome.webview.postMessage(JSON.stringify({ type: "cache" }));
      }
    } catch (e) {}
  }, 800);
})();
