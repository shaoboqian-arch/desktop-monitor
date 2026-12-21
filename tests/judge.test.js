// 判定逻辑的用例表。运行：node tests/judge.test.js
// 重点是否决名单：系统、安全软件、有窗口、刚启动、标记过保留的，任何情况下都不能被建议关闭。
// 自带一个极简运行器，不依赖 Node 版本（Node 18 自带的 --test 解析不了中文用例名）。
const assert = require("node:assert");
const { judge, LEVELS, HARD_VETO } = require("../ui/proc/judge.js");

const cases = [];
const test = (name, fn) => cases.push({ name, fn });

// 一个“证据很充分”的后台程序：没窗口、跑了 3 天、平均 0.9 核。
const BASE = {
  key: "x", name: "示例后台程序", cat: "bg", names: ["xhelper"], known: true,
  win: false, foreground: false, age: 3 * 86400, avg: 0.9, mem: 200, orphan: false, kill: "ok",
  kept: false, isSelf: false, autostart: false
};
const j = (patch, opt) => judge(Object.assign({}, BASE, patch), opt);
const ADVICE = ["close", "manual", "check", "unknown", "maybe"];

test("没窗口又一直占 CPU 的后台程序 → 建议关闭，并写明依据", () => {
  const r = j({});
  assert.equal(r.level, "close");
  assert.match(r.reasons.join(""), /0\.9 核/);
});

test("主程序已经退出 → 建议关闭，即使它不占 CPU", () => {
  const r = j({ avg: 0, orphan: true });
  assert.equal(r.level, "close");
  assert.match(r.reasons.join(""), /主程序已经退出/);
});

test("系统 / 驱动 / 安全软件 → 永远保留", () => {
  for (const cat of ["sys", "drv", "sec"]) {
    const r = j({ cat, avg: 5 });
    assert.equal(r.level, "keep", cat);
    assert.ok(!ADVICE.includes(r.level));
  }
});

test("有窗口 → 保留，哪怕它一直在耗 CPU", () => {
  assert.equal(j({ win: true }).level, "keep");
});

test("你正在用的（前台）→ 保留", () => {
  assert.equal(j({ foreground: true }).level, "keep");
});

test("本工具自己 → 保留", () => {
  assert.equal(j({ isSelf: true }).level, "keep");
});

test("硬否决名单里的进程名 → 保留，哪怕分类写错了", () => {
  for (const n of ["explorer", "svchost", "lsass", "csrss", "dwm", "winlogon", "audiodg", "ctfmon", "procmonitor", "quotamonitor"]) {
    assert.equal(j({ names: [n], cat: "bg" }).level, "keep", n);
  }
  // 分组里混进一个关键进程也不建议
  assert.equal(j({ names: ["xhelper", "explorer"] }).level, "keep");
});

test("刚启动、还没到最短运行时间 → 先观察，不建议", () => {
  assert.equal(j({ age: 120 }).level, "young");
  assert.equal(j({ age: 1799 }).level, "young");
  assert.equal(j({ age: 1801 }).level, "close");
  // 门槛调到 60 分钟后，30 分钟的也不下结论
  assert.equal(j({ age: 1801 }, { minAge: 3600 }).level, "young");
});

test("启动时间读不到 → 不建议", () => {
  assert.equal(j({ age: Infinity }).level, "none");
  assert.equal(j({ age: NaN }).level, "none");
});

test("你标记过不再提醒 → 不再出现", () => {
  assert.equal(j({ kept: true }).level, "none");
});

test("认不出的程序 → 只说“不确定”，绝不建议关闭", () => {
  assert.equal(j({ known: false }).level, "unknown");
  assert.equal(j({ known: false, avg: 0, orphan: true }).level, "unknown");
  assert.equal(j({ known: false, avg: 0.02, mem: 900 }).level, "none");
});

test("自己的工具在空耗 → 需要你判断，不是建议关闭", () => {
  assert.equal(j({ cat: "own" }).level, "check");
  assert.equal(j({ cat: "own", avg: 0, orphan: true }).level, "check");
});

test("常用软件 / 网络 / 更新类在后台空耗 → 需要你判断（可能在通话、下载、装更新）", () => {
  for (const cat of ["work", "net", "upd"]) {
    assert.equal(j({ cat }).level, "check", cat);
  }
});

test("系统拒绝结束的 → 直接关不掉，不给出关闭建议", () => {
  const r = j({ kill: "deny" });
  assert.equal(r.level, "manual");
  assert.equal(r.why, "deny");
});

test("关掉又会被拉起来的 → 直接关不掉", () => {
  const r = j({ kill: "respawn" });
  assert.equal(r.level, "manual");
  assert.equal(r.why, "respawn");
});

test("占用没到“建议关闭”的门槛 → 最多是“可以关闭”", () => {
  assert.equal(j({ avg: 0.05 }).level, "none");
  // 0.19 核过不了 0.2 核的门槛，但超过了“占着资源”的参考线（0.1 核）
  assert.equal(j({ avg: 0.19 }).level, "maybe");
  // 门槛调低到 0.1 核后，0.15 核的才够“建议关闭”
  assert.equal(j({ avg: 0.15 }, { burnCores: 0.1 }).level, "close");
  assert.equal(j({ avg: 0.15 }, { burnCores: 0.5 }).level, "maybe");
});

test("又老又占资源的后台程序 → 可以关闭（仅供参考）", () => {
  const r = j({ avg: 0.01, mem: 600 });
  assert.equal(r.level, "maybe");
  assert.match(r.reasons.join(""), /600 MB/);
  assert.equal(j({ avg: 0.01, mem: 200 }).level, "none", "不占资源就不提");
  assert.equal(j({ avg: 0.01, mem: 600, age: 3600 }).level, "none", "还没待满一天就不提");
  assert.equal(j({ avg: 0.01, mem: 600, cat: "work" }).level, "none", "常用软件不靠这条建议");
});

test("“建议关闭”只给后台和游戏两类，其他分类最多是“需要你判断”", () => {
  for (const cat of ["sys", "drv", "sec", "own", "work", "net", "upd", "misc"]) {
    assert.notEqual(j({ cat }).level, "close", cat);
  }
});

test("等级标签齐全", () => {
  for (const k of Object.keys(LEVELS)) assert.ok(typeof LEVELS[k].label === "string", k);
});

test("合并后的自身进程 desktopmonitor 也在硬保护名单中", () => {
  assert.ok(HARD_VETO.has("desktopmonitor"), "HARD_VETO 应包含 desktopmonitor");
  const r = j({ cat: "bg", names: ["desktopmonitor"], isSelf: false });
  assert.equal(r.level, "keep");
});

test("names.js 中文名映射与系统组件分类完整性", () => {
  const fs = require("fs");
  const path = require("path");
  const vm = require("vm");
  const namesCode = fs.readFileSync(path.join(__dirname, "..", "ui", "proc", "names.js"), "utf8");
  const sandbox = { window: {} };
  vm.runInNewContext(namesCode, sandbox);
  const rules = sandbox.window.PM_RULES;
  assert.ok(Array.isArray(rules) && rules.length >= 20, "PM_RULES 应包含完整规则表");

  const validCats = new Set(["sys", "drv", "sec", "own", "work", "game", "bg", "net", "upd", "misc"]);
  const byKey = new Map();
  for (const r of rules) {
    assert.ok(r.key && typeof r.key === "string", "规则必须有 key");
    assert.ok(r.name && typeof r.name === "string", "规则必须有中文名: " + r.key);
    assert.ok(validCats.has(r.cat), "非法分类 " + r.cat + " @ " + r.key);
    byKey.set(r.key, r);
  }

  assert.equal(byKey.get("desktopmon").name, "桌面监控仪");
  assert.equal(byKey.get("desktopmon").cat, "own");
  assert.ok((byKey.get("desktopmon").names || []).includes("desktopmonitor"));
  assert.equal(byKey.get("explorer").cat, "sys");
  assert.equal(byKey.get("defender").cat, "sec");

  // 确保 HARD_VETO 里的关键系统进程不会被 names.js 错归类为 bg/game
  for (const r of rules) {
    if (r.cat === "bg" || r.cat === "game") {
      for (const n of r.names || []) {
        assert.ok(!HARD_VETO.has(String(n).toLowerCase()), "系统保护进程不应归为 bg/game: " + n);
      }
    }
  }
});

// —— 运行 ——
let failed = 0;
for (const c of cases) {
  try {
    c.fn();
    console.log("  ok   " + c.name);
  } catch (err) {
    failed++;
    console.log("  FAIL " + c.name + "\n       " + String(err.message || err).split("\n").join("\n       "));
  }
}
console.log("\n" + (cases.length - failed) + "/" + cases.length + " passed");
process.exit(failed ? 1 : 0);
