/* 后台监控仪 — 判定逻辑。
 * 输入一个程序的现状，输出「要不要建议处理」、依据是什么。纯函数，不碰界面，
 * 所以能在 Node 里用用例表验证（tests/judge.test.js）。
 *
 * 原则是宁可不建议，也不建议错：
 *   1. 系统、驱动、安全软件、有窗口的、你正在用的、刚启动的，一律不建议。
 *   2. 只有「后台程序 / 游戏」类里证据充分的，才敢说「建议关闭」。
 *   3. 认不出的程序只陈述事实，永远不给建议。 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.PM_JUDGE = factory();
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  const LEVELS = {
    close: { label: "建议关闭", rank: 0, tone: "warn" },
    manual: { label: "直接关不掉", rank: 1, tone: "warn" },
    check: { label: "需要你判断", rank: 2, tone: "none" },
    unknown: { label: "不确定", rank: 3, tone: "none" },
    maybe: { label: "可以关闭", rank: 4, tone: "none" },
    young: { label: "先观察", rank: 9, tone: "none" },
    keep: { label: "保留", rank: 9, tone: "none" },
    none: { label: "", rank: 10, tone: "none" }
  };

  // 进程名（小写）。即使对照表把它们归错了类，这里也会再挡一次。
  const HARD_VETO = new Set([
    "explorer", "svchost", "dwm", "csrss", "smss", "wininit", "winlogon", "services", "lsass", "lsaiso",
    "registry", "secure system", "memory compression", "fontdrvhost", "sihost", "taskhostw", "taskhost",
    "dllhost", "runtimebroker", "startmenuexperiencehost", "shellexperiencehost", "shellhost", "searchhost",
    "searchindexer", "searchfilterhost", "searchprotocolhost", "textinputhost", "tabtip", "chsime", "ctfmon",
    "applicationframehost", "audiodg", "spoolsv", "wmiprvse", "wmiapsrv", "unsecapp", "aggregatorhost",
    "securityhealthsystray", "securityhealthservice", "securityhealthhost", "smartscreen", "systemsettings",
    "userooobebroker", "backgroundtaskhost", "procmonitor", "quotamonitor", "desktopmonitor"
  ]);

  const KEEP_WHY = {
    sys: "Windows 自己的组件，不用管。",
    drv: "驱动组件，不建议结束。",
    sec: "安全软件，结束它会让电脑失去保护。"
  };

  // 敢说「建议关闭」的分类：关了最多是某个附加功能停一下。
  const CLOSE_CATS = new Set(["game", "bg"]);
  // 证据充分但关掉可能打断你正在做的事，交给你判断。
  const CHECK_CATS = new Set(["own", "work", "net", "upd"]);
  // 又老又占资源的，可以提一句「不用的话可以关」。
  const SOFT_CATS = new Set(["game", "bg", "net", "upd"]);

  const SOFT_AGE = 86400;   // 运行满 24 小时
  const SOFT_MEM = 500;     // MB
  const SOFT_AVG = 0.1;     // 核

  function fmtCores(c) {
    if (c < 0.1) return "< 0.1 核";
    return c.toFixed(1) + " 核";
  }
  function fmtMem(mb) {
    return mb >= 1024 ? (mb / 1024).toFixed(1) + " GB" : Math.round(mb) + " MB";
  }
  function fmtDur(sec) {
    const d = Math.floor(sec / 86400);
    if (d >= 1) return d + " 天";
    const h = Math.floor(sec / 3600);
    if (h >= 1) return h + " 小时";
    return Math.max(1, Math.floor(sec / 60)) + " 分钟";
  }
  function num(v) { return typeof v === "number" && isFinite(v) ? v : 0; }

  // a: { cat, names, known, win, foreground, age(秒，读不到给 Infinity/NaN), avg(核), mem(MB), orphan, kill, kept, isSelf }
  // opt: { burnCores, minAge }
  function judge(a, opt) {
    a = a || {};
    opt = opt || {};
    const burn = num(opt.burnCores) > 0 ? num(opt.burnCores) : 0.2;
    const minAge = num(opt.minAge) > 0 ? num(opt.minAge) : 1800;
    const age = num(a.age);
    const avg = num(a.avg);
    const mem = num(a.mem);
    const cat = a.cat || "misc";
    const out = (level, reasons, why) => ({ level, reasons: reasons || [], why: why || "" });

    // —— 一票否决 ——
    if (a.isSelf) return out("keep", [], "就是本工具。");
    if (KEEP_WHY[cat]) return out("keep", [], KEEP_WHY[cat]);
    if ((a.names || []).some((n) => HARD_VETO.has(String(n).toLowerCase()))) return out("keep", [], "系统关键进程，不要结束。");
    if (a.kept) return out("none", [], "你说过不用再提醒。");
    if (a.win) return out("keep", [], "有打开的窗口，说明你正在用它；不用时直接关掉窗口。");
    if (a.foreground) return out("keep", [], "你正在用它。");
    if (!(typeof a.age === "number" && isFinite(a.age))) return out("none", [], "读不到它的启动时间，没法下判断。");
    if (age < minAge) return out("young", [], "刚启动 " + fmtDur(Math.max(60, age)) + "，再观察一会儿才下结论。");

    // —— 证据 ——
    const reasons = [];
    if (a.orphan) reasons.push("主程序已经退出，这是它留下来的后台进程");
    if (avg >= burn) reasons.push("没有窗口，启动以来平均一直在用 " + fmtCores(avg));

    if (reasons.length) {
      if (!a.known) return out("unknown", reasons);
      if (CLOSE_CATS.has(cat)) {
        if (a.kill === "deny") return out("manual", reasons, "deny");
        if (a.kill === "respawn") return out("manual", reasons, "respawn");
        return out("close", reasons);
      }
      if (CHECK_CATS.has(cat)) return out("check", reasons);
      if (cat === "misc") return out("maybe", reasons);
      return out("none", []);
    }

    if (a.known && SOFT_CATS.has(cat) && age >= SOFT_AGE && (mem >= SOFT_MEM || avg >= SOFT_AVG)) {
      return out("maybe", ["在后台待了 " + fmtDur(age) + "，占着 " + (mem >= SOFT_MEM ? fmtMem(mem) + " 内存" : fmtCores(avg)) + "，却看不到窗口"]);
    }
    return out("none", []);
  }

  return { judge, LEVELS, HARD_VETO, CLOSE_CATS, CHECK_CATS, SOFT_CATS, fmtCores, fmtMem, fmtDur };
});
