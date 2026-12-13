/* shell.js — 桌面监控仪壳：顶部分段、设置分组、宿主消息转发。 */
(function () {
  const inHost = !!(window.chrome && window.chrome.webview);
  const shell = document.getElementById("shell");
  const toastEl = document.getElementById("toast");
  const viewSettings = document.getElementById("view-settings");
  const setBody = document.getElementById("set-body");
  const expandBtn = document.getElementById("expand");
  const frameQuota = document.getElementById("frame-quota");
  const frameProc = document.getElementById("frame-proc");
  const edgeStripEl = document.getElementById("edge-strip");

  let cfg = {
    version: 1,
    shell: { edgeHide: true, glass: "clear", defaultTab: "quota", rememberTab: true, autostart: false, defaultWidth: 312 },
    quota: {},
    proc: {}
  };
  let activeTab = "quota";
  let bootTabApplied = false;
  let settingsOpen = false;
  let settingsTab = "window";
  let toastTimer = null;
  let refreshSpinTimer = null;
  let addSourceOpen = false;
  let tabExpanded = { quota: false, proc: false };
  let mcpTestState = { status: "idle", text: "" };
  let mcpMeta = { python: "python", script: "" };


  function forwardToFrames(data) {
    try {
      if (frameQuota && frameQuota.contentWindow) frameQuota.contentWindow.postMessage(data, "*");
    } catch (e) {}
    try {
      if (frameProc && frameProc.contentWindow) frameProc.contentWindow.postMessage(data, "*");
    } catch (e) {}
  }

  function post(msg) {
    const api = window.chrome && window.chrome.webview;
    if (!api) return;
    api.postMessage(typeof msg === "string" ? msg : JSON.stringify(msg));
  }

  function toast(text) {
    if (!toastEl) return;
    toastEl.textContent = text;
    toastEl.classList.add("is-show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toastEl.classList.remove("is-show"), 1800);
  }

  function syncExpandBtn() {
    if (!expandBtn) return;
    const on = !!tabExpanded[activeTab];
    expandBtn.setAttribute("aria-expanded", on ? "true" : "false");
    expandBtn.title = on ? "收起" : "展开详情";
  }

  function setRefreshSpin(on, autoClearMs) {
    const btn = document.getElementById("refresh");
    if (!btn) return;
    clearTimeout(refreshSpinTimer);
    btn.classList.toggle("is-refreshing", !!on);
    if (on && autoClearMs) {
      refreshSpinTimer = setTimeout(() => btn.classList.remove("is-refreshing"), autoClearMs);
    }
  }

  function setTab(tab, opts) {
    const next = tab === "proc" ? "proc" : "quota";
    activeTab = next;
    shell.setAttribute("data-tab", next);
    document.querySelectorAll(".seg-btn").forEach((btn) => {
      const on = btn.getAttribute("data-tab") === next;
      btn.classList.toggle("is-active", on);
      btn.setAttribute("aria-selected", on ? "true" : "false");
    });
    document.querySelectorAll(".panel").forEach((p) => {
      p.classList.toggle("is-active", p.getAttribute("data-tab") === next);
    });
    if (expandBtn) {
      expandBtn.hidden = false;
      syncExpandBtn();
    }
    post({ type: "ui-state", pinned: settingsOpen ? "true" : "false", tab: next });
    if (!(opts && opts.persist === false)) fadeIn(document.querySelector('.panel.is-active'));
    if (next === "proc") post({ type: "refresh", target: "proc" });
    const shown = next === "quota" ? frameQuota : frameProc;
    try { shown && shown.contentWindow && shown.contentWindow.postMessage({ type: "shell-report-size" }, "*"); } catch (e) {}
    if (opts && opts.persist !== false && cfg.shell && cfg.shell.rememberTab) {
      cfg.shell.lastTab = next;
      post({ type: "settings", action: "set-shell", shell: cfg.shell });
    }
  }


  function settingsContentHeight() {
    if (!viewSettings) return 0;
    const head = viewSettings.querySelector(".set-head");
    const headH = head ? Math.ceil(head.getBoundingClientRect().height) : 0;
    let bodyH = 0;
    if (setBody) {
      const cs = getComputedStyle(setBody);
      bodyH = (parseFloat(cs.paddingTop) || 0) + (parseFloat(cs.paddingBottom) || 0);
      const gap = parseFloat(cs.rowGap || cs.gap) || 0;
      const kids = Array.from(setBody.children);
      kids.forEach((el, i) => {
        bodyH += el.getBoundingClientRect().height;
        if (i) bodyH += gap;
      });
      bodyH = Math.ceil(bodyH);
    }
    return headH + bodyH;
  }

  function fitSettingsHeight() {
    if (!settingsOpen) return;
    let h = settingsContentHeight();
    const avail = window.screen && screen.availHeight ? Math.floor(screen.availHeight) : 900;
    const maxH = Math.max(180, avail - 8);
    if (h < 180) h = 180;
    if (h > maxH) h = maxH;
    const reduce = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    post({ type: "resize", height: h, instant: reduce ? 1 : 0 });
  }

  function restoreModuleHeight() {
    const shown = activeTab === "proc" ? frameProc : frameQuota;
    try { shown && shown.contentWindow && shown.contentWindow.postMessage({ type: "shell-report-size" }, "*"); } catch (e) {}
  }

  function openSettings(open) {
    settingsOpen = !!open;
    if (!viewSettings) return;
    viewSettings.classList.toggle("is-open", settingsOpen);
    viewSettings.setAttribute("aria-hidden", settingsOpen ? "false" : "true");
    if (shell) shell.classList.toggle("settings-open", settingsOpen);
    const btn = document.getElementById("settings-btn");
    if (btn) btn.setAttribute("aria-pressed", settingsOpen ? "true" : "false");
    if (settingsOpen) {
      renderSettings();
      requestAnimationFrame(fitSettingsHeight);
    }
    post({ type: "ui-state", pinned: settingsOpen ? "true" : "false", tab: activeTab });
    if (settingsOpen) requestAnimationFrame(fitSettingsHeight);
    else restoreModuleHeight();
  }

  function switchSetTab(tab) {
    settingsTab = tab;
    document.querySelectorAll(".set-tab").forEach((btn) => {
      const on = btn.getAttribute("data-set-tab") === tab;
      btn.classList.toggle("is-active", on);
      btn.setAttribute("aria-selected", on ? "true" : "false");
    });
    renderSettings();
    fadeIn(setBody);
    if (settingsOpen) requestAnimationFrame(fitSettingsHeight);
  }

  function fadeIn(el) {
    if (!el) return;
    if (window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    el.classList.remove("is-switching");
    void el.offsetWidth;
    el.classList.add("is-switching");
  }

  function rowToggle(label, checked, onChange) {
    const row = document.createElement("div");
    row.className = "set-row";
    const strong = document.createElement("strong");
    strong.textContent = label;
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "toggle";
    btn.setAttribute("role", "switch");
    btn.setAttribute("aria-checked", checked ? "true" : "false");
    btn.addEventListener("click", () => {
      const next = btn.getAttribute("aria-checked") !== "true";
      btn.setAttribute("aria-checked", next ? "true" : "false");
      onChange(next);
    });
    row.appendChild(strong);
    row.appendChild(btn);
    return row;
  }

  function card(title) {
    const el = document.createElement("section");
    el.className = "set-card lg-card";
    const h = document.createElement("h3");
    h.textContent = title;
    el.appendChild(h);
    return el;
  }

  function toBase64Utf8(str) {
    const bytes = new TextEncoder().encode(str);
    let bin = "";
    for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    return btoa(bin);
  }

  function buildMcpSnippet() {
    return JSON.stringify({
      mcpServers: {
        "desktop-monitor": {
          command: mcpMeta.python || "python",
          args: [mcpMeta.script || "<path-to-desktop-monitor>\\collect\\mcp_server.py"]
        }
      }
    }, null, 2);
  }

  function field(label, name, opts) {
    const wrap = document.createElement("label");
    wrap.className = "quota-field";
    if (opts && opts.kindRow) wrap.setAttribute("data-kind-row", opts.kindRow);
    const span = document.createElement("span");
    span.textContent = label;
    wrap.appendChild(span);
    let input;
    if (opts && opts.select) {
      input = document.createElement("select");
      opts.select.forEach(([v, t]) => {
        const o = document.createElement("option");
        o.value = v;
        o.textContent = t;
        input.appendChild(o);
      });
    } else {
      input = document.createElement("input");
      input.type = "text";
      if (opts && opts.placeholder) input.placeholder = opts.placeholder;
      if (opts && opts.value) input.value = opts.value;
    }
    input.name = name;
    input.className = "quota-input";
    wrap.appendChild(input);
    return wrap;
  }

  function buildAddSource(quotaCfg) {
    const box = document.createElement("div");
    box.className = "quota-add";
    const toggle = document.createElement("button");
    toggle.type = "button";
    toggle.className = "quota-add-toggle";
    toggle.id = "toggle-add-form";
    toggle.textContent = addSourceOpen ? "+ 新增源 · 收起" : "+ 新增源 · 展开";
    toggle.addEventListener("click", () => {
      addSourceOpen = !addSourceOpen;
      renderSettings();
    });
    box.appendChild(toggle);
    if (!addSourceOpen) return box;

    const form = document.createElement("form");
    form.className = "quota-form";
    form.id = "add-src-form";
    form.appendChild(field("ID（英文）", "id", { placeholder: "openrouter" }));
    form.appendChild(field("名称", "title", { placeholder: "OpenRouter" }));
    form.appendChild(field("方式", "kind", { select: [["http_json", "HTTP JSON"], ["command", "本地命令"]] }));
    form.appendChild(field("形态", "displayMode", { select: [["balance", "钱包余额"], ["percent", "百分比条"]] }));
    form.appendChild(field("单位", "unit", { value: "元", placeholder: "元 / USD" }));
    form.appendChild(field("URL", "url", { placeholder: "https://...", kindRow: "http" }));
    form.appendChild(field("密钥环境变量", "authEnv", { placeholder: "API_KEY", kindRow: "http" }));
    form.appendChild(field("数值路径", "valuePath", { placeholder: "data.balance", kindRow: "http" }));
    form.appendChild(field("执行命令", "command", { placeholder: "python check.py", kindRow: "cmd" }));
    const actions = document.createElement("div");
    actions.className = "quota-actions";
    const cancel = document.createElement("button");
    cancel.type = "button";
    cancel.textContent = "取消";
    cancel.addEventListener("click", () => {
      addSourceOpen = false;
      renderSettings();
    });
    const save = document.createElement("button");
    save.type = "submit";
    save.textContent = "保存";
    actions.appendChild(cancel);
    actions.appendChild(save);
    form.appendChild(actions);

    const kindSel = form.querySelector('[name="kind"]');
    function syncKind() {
      const isCmd = kindSel.value === "command";
      form.querySelectorAll('[data-kind-row="http"]').forEach((el) => { el.hidden = isCmd; });
      form.querySelectorAll('[data-kind-row="cmd"]').forEach((el) => { el.hidden = !isCmd; });
    }
    kindSel.addEventListener("change", syncKind);
    syncKind();

    form.addEventListener("submit", (ev) => {
      ev.preventDefault();
      const fd = new FormData(form);
      const id = String(fd.get("id") || "").trim();
      const title = String(fd.get("title") || "").trim();
      const kind = String(fd.get("kind") || "http_json");
      if (!/^[a-zA-Z0-9_-]{1,32}$/.test(id)) {
        toast("ID 仅允许字母、数字、下划线或短横线");
        return;
      }
      if (!title) {
        toast("请填写名称");
        return;
      }
      if (kind === "http_json" && !String(fd.get("url") || "").trim()) {
        toast("请填写接口 URL");
        return;
      }
      if (kind === "command" && !String(fd.get("command") || "").trim()) {
        toast("请填写执行命令");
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
      if (!Array.isArray(quotaCfg.sources)) quotaCfg.sources = [];
      const idx = quotaCfg.sources.findIndex((x) => x.id === id);
      if (idx >= 0 && quotaCfg.sources[idx].kind === "builtin") {
        toast("不能覆盖内置监控源 " + id);
        return;
      }
      if (idx >= 0) quotaCfg.sources[idx] = entry;
      else quotaCfg.sources.push(entry);
      addSourceOpen = false;
      post({ type: "settings", action: "set-quota", quota: quotaCfg });
      toast("已保存自定义监控源 " + title);
      renderSettings();
    });
    box.appendChild(form);
    return box;
  }

  function buildDiskAlerts(quotaCfg) {
    const wrap = document.createElement("div");
    wrap.className = "quota-disks";
    const title = document.createElement("div");
    title.className = "quota-sec";
    title.textContent = "磁盘告警阈值";
    wrap.appendChild(title);
    const disks = Array.isArray(quotaCfg.disks) ? quotaCfg.disks : [];
    if (!disks.length) {
      const empty = document.createElement("p");
      empty.className = "set-hint";
      empty.textContent = "当前自动识别本机固定磁盘（C 盘 80% 告警，其余 90%），也可在下方手动添加覆盖。";
      wrap.appendChild(empty);
    }
    disks.forEach((d) => {
      const row = document.createElement("div");
      row.className = "set-row";
      const name = document.createElement("strong");
      name.textContent = String(d.id || "");
      const right = document.createElement("div");
      right.className = "disk-controls";
      const num = document.createElement("input");
      num.type = "number";
      num.min = "10";
      num.max = "99";
      num.className = "disk-num";
      num.value = String(d.alertUsed || 90);
      num.setAttribute("aria-label", (d.id || "") + " 盘告警阈值");
      num.addEventListener("change", () => {
        const val = Math.max(10, Math.min(99, parseInt(num.value, 10) || 90));
        num.value = String(val);
        d.alertUsed = val;
        post({ type: "settings", action: "set-quota", quota: quotaCfg });
        toast((d.id || "") + " 盘告警阈值已设为 " + val + "%");
      });
      const pct = document.createElement("span");
      pct.className = "disk-pct";
      pct.textContent = "%";
      const sw = document.createElement("button");
      sw.type = "button";
      sw.className = "toggle";
      sw.setAttribute("role", "switch");
      sw.setAttribute("aria-checked", d.enabled !== false ? "true" : "false");
      sw.setAttribute("aria-label", "监控 " + (d.id || "") + " 盘");
      sw.addEventListener("click", () => {
        d.enabled = !(d.enabled !== false);
        sw.setAttribute("aria-checked", d.enabled ? "true" : "false");
        post({ type: "settings", action: "set-quota", quota: quotaCfg });
      });
      right.appendChild(num);
      right.appendChild(pct);
      right.appendChild(sw);
      row.appendChild(name);
      row.appendChild(right);
      wrap.appendChild(row);
    });
    const add = document.createElement("div");
    add.className = "disk-add";
    const inp = document.createElement("input");
    inp.type = "text";
    inp.id = "add-disk-input";
    inp.maxLength = 2;
    inp.placeholder = "D";
    inp.className = "quota-input";
    inp.setAttribute("aria-label", "要添加的盘符");
    const btn = document.createElement("button");
    btn.type = "button";
    btn.id = "add-disk-btn";
    btn.textContent = "加盘符";
    btn.addEventListener("click", () => {
      const letter = String(inp.value || "").trim().toUpperCase().replace(":", "");
      if (!/^[A-Z]$/.test(letter)) {
        toast("请输入单个盘符字母（如 D）");
        return;
      }
      if (!Array.isArray(quotaCfg.disks)) quotaCfg.disks = [];
      if (quotaCfg.disks.some((x) => x.id === letter)) {
        toast(letter + " 盘已在监控列表");
        return;
      }
      quotaCfg.disks.push({ id: letter, enabled: true, alertUsed: 90 });
      post({ type: "settings", action: "set-quota", quota: quotaCfg });
      toast("已添加 " + letter + " 盘");
      renderSettings();
    });
    add.appendChild(inp);
    add.appendChild(btn);
    wrap.appendChild(add);
    return wrap;
  }

  function renderSettings() {
    renderSettingsBody();
    if (settingsOpen) requestAnimationFrame(fitSettingsHeight);
  }

  function renderSettingsBody() {
    if (!setBody) return;
    setBody.innerHTML = "";
    const shellCfg = cfg.shell || {};
    const quotaCfg = cfg.quota || {};
    const procCfg = cfg.proc || {};

    if (settingsTab === "window") {
      const c = card("贴边和自启");
      c.appendChild(rowToggle("贴边自动隐身", shellCfg.edgeHide !== false, (v) => {
        shellCfg.edgeHide = v;
        post({ type: "settings", action: "edgeHide", on: v });
      }));
      c.appendChild(rowToggle("开机自启", !!shellCfg.autostart, (v) => {
        shellCfg.autostart = v;
        post({ type: "autostart", action: "set", on: v });
      }));
      setBody.appendChild(c);
      const look = card("外观");
      const glassRow = document.createElement("div");
      glassRow.className = "set-row";
      glassRow.innerHTML = "<strong>玻璃通透度</strong>";
      const sel = document.createElement("select");
      sel.className = "glass-select";
      [["clear","更透"],["standard","标准"],["solid","不透"]].forEach(([v,t]) => {
        const o = document.createElement("option");
        o.value = v; o.textContent = t;
        if ((shellCfg.glass || "clear") === v) o.selected = true;
        sel.appendChild(o);
      });
      sel.addEventListener("change", () => {
        shellCfg.glass = sel.value;
        shell.setAttribute("data-glass", sel.value);
        post({ type: "settings", action: "glass", glass: sel.value });
      });
      glassRow.appendChild(sel);
      look.appendChild(glassRow);
      setBody.appendChild(look);

      const start = card("启动页");
      const tabRow = document.createElement("div");
      tabRow.className = "set-row";
      tabRow.innerHTML = "<strong>启动打开哪一页</strong>";
      const tabSel = document.createElement("select");
      tabSel.className = "tab-select";
      [["quota","额度"],["proc","后台"],["last","上次离开的页"]].forEach(([v,t]) => {
        const o = document.createElement("option");
        o.value = v; o.textContent = t;
        const cur = shellCfg.rememberTab ? "last" : (shellCfg.defaultTab || "quota");
        if (cur === v) o.selected = true;
        tabSel.appendChild(o);
      });
      tabSel.addEventListener("change", () => {
        if (tabSel.value === "last") {
          shellCfg.rememberTab = true;
        } else {
          shellCfg.rememberTab = false;
          shellCfg.defaultTab = tabSel.value;
        }
        post({ type: "settings", action: "set-shell", shell: shellCfg });
      });
      tabRow.appendChild(tabSel);
      start.appendChild(tabRow);

      const hint = document.createElement("p");
      hint.className = "set-hint";
      hint.textContent = "窗口宽高与位置自动记忆，默认宽 312px（可拖至 200–720px）。";
      start.appendChild(hint);
      setBody.appendChild(start);
      return;
    }

    if (settingsTab === "quota") {
      const c = card("监控源");
      const sources = Array.isArray(quotaCfg.sources) ? quotaCfg.sources : [];
      if (!sources.length) {
        const p = document.createElement("p");
        p.className = "set-hint";
        p.textContent = "尚未配置额度监控源，请检查 config/settings.json。";
        c.appendChild(p);
      } else {
        sources.forEach((s) => {
          const row = rowToggle((s.title || s.short || s.id) + " 源开关", s.enabled !== false, (v) => {
            s.enabled = v;
            post({ type: "settings", action: "set-quota", quota: quotaCfg });
            toast("已更新额度源开关");
          });
          if (s.kind !== "builtin") {
            const del = document.createElement("button");
            del.type = "button";
            del.className = "btn-mini-del";
            del.textContent = "删";
            del.setAttribute("aria-label", "删除自定义监控源 " + (s.title || s.id));
            del.addEventListener("click", () => {
              quotaCfg.sources = (quotaCfg.sources || []).filter((x) => x.id !== s.id);
              post({ type: "settings", action: "set-quota", quota: quotaCfg });
              toast("已删除 " + (s.title || s.id));
              renderSettings();
            });
            row.insertBefore(del, row.lastChild);
          }
          c.appendChild(row);
        });
      }
      setBody.appendChild(c);
      const addCard = card("新增源");
      addCard.appendChild(buildAddSource(quotaCfg));
      setBody.appendChild(addCard);
      const diskCard = card("磁盘");
      diskCard.appendChild(rowToggle("显示磁盘组件", quotaCfg.showDisks !== false, (v) => {
        quotaCfg.showDisks = v;
        post({ type: "settings", action: "set-quota", quota: quotaCfg });
      }));
      diskCard.appendChild(buildDiskAlerts(quotaCfg));
      setBody.appendChild(diskCard);
      const refreshCard = card("刷新和 MCP");
      const poll = document.createElement("div");
      poll.className = "set-row";
      const lab = document.createElement("strong");
      lab.textContent = "自动刷新间隔";
      const sel = document.createElement("select");
      sel.id = "pollSeconds-select";
      sel.className = "glass-select";
      [[300,"5 分钟"],[900,"15 分钟"],[3600,"1 小时"],[21600,"6 小时"],[43200,"12 小时"]].forEach(([v,t])=>{
        const o=document.createElement("option"); o.value=String(v); o.textContent=t; if(Number(quotaCfg.pollSeconds||3600)===v) o.selected=true; sel.appendChild(o);
      });
      sel.onchange = () => {
        quotaCfg.pollSeconds = Number(sel.value);
        post({ type: "settings", action: "set-quota", quota: quotaCfg });
      };
      poll.appendChild(lab); poll.appendChild(sel);
      const mcp = document.createElement("details");
      mcp.className = "mcp-fold";
      mcp.innerHTML = "<summary>MCP 接口 · 展开</summary><p class=\"set-hint\">密钥不进配置文件。</p>";
      mcp.addEventListener("toggle", () => {
        const sum = mcp.querySelector("summary");
        if (sum) sum.textContent = mcp.open ? "MCP 接口 · 收起" : "MCP 接口 · 展开";
      });
      const mcpActions = document.createElement("div");
      mcpActions.className = "mcp-actions";
      const mcpCopy = document.createElement("button");
      mcpCopy.type = "button";
      mcpCopy.id = "mcp-copy-btn";
      mcpCopy.textContent = "复制 MCP 配置";
      mcpCopy.onclick = () => {
        post({ type: "copy", textB64: toBase64Utf8(buildMcpSnippet()) });
      };
      const mcpBtn = document.createElement("button");
      mcpBtn.type="button"; mcpBtn.textContent="运行 MCP 自检";
      mcpBtn.onclick = () => {
        mcpTestState = { status: "idle", text: "检测中…" };
        renderSettings();
        post({ type: "mcp-test" });
      };
      mcpActions.appendChild(mcpCopy);
      mcpActions.appendChild(mcpBtn);
      mcp.appendChild(mcpActions);
      if (mcpTestState.text) {
        const stEl = document.createElement("div");
        stEl.className = "mcp-status" + (mcpTestState.status === "ok" ? " is-ok" : (mcpTestState.status === "err" ? " is-err" : ""));
        stEl.textContent = mcpTestState.text;
        mcp.appendChild(stEl);
      }
      refreshCard.appendChild(poll);
      refreshCard.appendChild(mcp);
      setBody.appendChild(refreshCard);
      return;
    }

    if (settingsTab === "proc") {
      const c = card("刷新与显示");
      const saveProc = () => {
        cfg.proc = procCfg;
        post({ type: "settings", action: "set-proc", proc: procCfg });
      };
      const segRow = (label, options, value, onPick, help) => {
        const row = document.createElement("div");
        row.className = "set-row";
        const left = document.createElement("div");
        const strong = document.createElement("strong");
        strong.textContent = label;
        left.appendChild(strong);
        if (help) {
          const h = document.createElement("span");
          h.className = "set-help";
          h.textContent = help;
          left.appendChild(h);
        }
        const seg = document.createElement("div");
        seg.className = "set-seg";
        options.forEach(([v, t]) => {
          const b = document.createElement("button");
          b.type = "button";
          b.textContent = t;
          if (v === value) b.classList.add("is-on");
          b.addEventListener("click", () => onPick(v));
          seg.appendChild(b);
        });
        row.append(left, seg);
        return row;
      };
      c.appendChild(segRow("刷新间隔", [[5, "5 秒"], [10, "10 秒"], [30, "30 秒"]], Number(procCfg.refreshSec || 5), (v) => {
        procCfg.refreshSec = v;
        saveProc();
        renderSettings();
      }));
      [
        ["启动时展开详情区", "expandOnStart"],
        ["显示建议处理", "showAdvice"],
        ["显示 CPU 榜", "showCpu"],
        ["显示内存榜", "showMem"],
        ["显示定时任务", "showTasks"],
        ["显示开机自启列表", "showStartup"],
        ["允许在这里关闭程序", "allowKill"]
      ].forEach(([label, key]) => {
        c.appendChild(rowToggle(label, !!procCfg[key], (v) => {
          procCfg[key] = v;
          saveProc();
        }));
      });
      setBody.appendChild(c);
      const countCard = card("榜单条数");
      countCard.appendChild(segRow("CPU 榜条数", [[4, "4"], [6, "6"], [8, "8"]], Number(procCfg.topCpu || 4), (v) => {
        procCfg.topCpu = v;
        saveProc();
        renderSettings();
      }));
      countCard.appendChild(segRow("内存榜条数", [[4, "4"], [6, "6"], [8, "8"]], Number(procCfg.topMem || 5), (v) => {
        procCfg.topMem = v;
        saveProc();
        renderSettings();
      }));
      setBody.appendChild(countCard);
      const judgeCard = card("判断门槛");
      judgeCard.appendChild(segRow("「一直在耗」门槛", [[0.1, "0.1 核"], [0.2, "0.2 核"], [0.5, "0.5 核"]], Number(procCfg.burnCores || 0.2), (v) => {
        procCfg.burnCores = v;
        saveProc();
        renderSettings();
      }, "启动以来平均占用达到这个数才算"));
      judgeCard.appendChild(segRow("最短运行时间", [[10, "10 分"], [30, "30 分"], [60, "60 分"]], Number(procCfg.minAgeMin || 30), (v) => {
        procCfg.minAgeMin = v;
        saveProc();
        renderSettings();
      }, "刚启动的先观察，不下结论"));

      setBody.appendChild(judgeCard);
      const mutedCard = card("不再提醒");
      const muted = Array.isArray(procCfg.muted) ? procCfg.muted : [];
      if (!muted.length) {
        const empty = document.createElement("p");
        empty.className = "set-hint";
        empty.textContent = "还没有「不再提醒」的程序。";
        mutedCard.appendChild(empty);
      } else {
        const box = document.createElement("div");
        box.className = "set-list";
        const rules = [];
        try {
          const w = frameProc && frameProc.contentWindow;
          if (w && Array.isArray(w.PM_RULES)) rules.push(...w.PM_RULES);
        } catch (e) {}
        muted.forEach((key) => {
          const item = document.createElement("div");
          item.className = "set-list-item";
          const span = document.createElement("span");
          const hit = rules.find((r) => r.key === key);
          span.textContent = (hit && hit.name) || key;
          const btn = document.createElement("button");
          btn.type = "button";
          btn.textContent = "移除";
          btn.addEventListener("click", () => {
            procCfg.muted = muted.filter((k) => k !== key);
            saveProc();
            renderSettings();
          });
          item.append(span, btn);
          box.appendChild(item);
        });
        mutedCard.appendChild(box);
      }

      setBody.appendChild(mutedCard);
      const glossCard = card("术语说明");
      const gloss = document.createElement("details");
      gloss.className = "glossary";
      gloss.innerHTML = "<summary>这些词是什么意思？</summary><dl>"
        + "<dt>核</dt><dd>处理器有多个逻辑核心。“0.5 核”就是用掉了一个核心一半的算力。</dd>"
        + "<dt>内存</dt><dd>程序运行时临时占用的空间。占得越多，留给其他程序的越少。</dd>"
        + "<dt>没有窗口</dt><dd>桌面上看不到它的窗口。可能缩在右下角托盘里，也可能是纯后台程序。</dd>"
        + "<dt>一直在耗</dt><dd>没有窗口，但从启动到现在平均占用不低于门槛（默认 0.2 核），说明它没闲着。</dd>"
        + "<dt>定时任务</dt><dd>让 Windows 按时间自动运行的程序，比如每小时检查一次更新。</dd>"
        + "<dt>开机自启</dt><dd>开机时自动启动的程序。在这里关掉它，下次开机它还会回来。</dd>"
        + "</dl>";
      glossCard.appendChild(gloss);
      setBody.appendChild(glossCard);
      return;
    }

    const about = card("关于");
    const p = document.createElement("p");
    p.className = "set-hint";
    p.innerHTML = "桌面监控仪 V1.0.0<br>集成多平台 AI 额度与本机后台进程只读监控。<br>所有采集严格在本地运行，不上传、不落盘任何账号密钥与隐私数据。";
    about.appendChild(p);
    setBody.appendChild(about);
  }

  function refreshCurrent() {
    if (activeTab === "quota") {
      setRefreshSpin(true, 140000);
      post({ type: "refresh", target: "quota" });
    } else {
      setRefreshSpin(true, 650);
      post({ type: "refresh", target: "proc" });
    }
    toast(activeTab === "quota" ? "正在刷新额度…" : "正在刷新后台…");
  }

  // wire UI
  if (setBody) {
    setBody.addEventListener("toggle", () => {
      if (settingsOpen) requestAnimationFrame(fitSettingsHeight);
    }, true);
  }
  document.querySelectorAll(".seg-btn").forEach((btn) => {
    btn.addEventListener("click", () => setTab(btn.getAttribute("data-tab")));
  });
  document.querySelectorAll(".set-tab").forEach((btn) => {
    btn.addEventListener("click", () => switchSetTab(btn.getAttribute("data-set-tab")));
  });
  document.getElementById("settings-btn").addEventListener("click", () => openSettings(!settingsOpen));
  document.getElementById("settings-back").addEventListener("click", () => openSettings(false));
  document.getElementById("refresh").addEventListener("click", refreshCurrent);
  document.getElementById("close").addEventListener("click", () => post({ type: "close" }));
  document.getElementById("expand").addEventListener("click", () => {
    const frame = activeTab === "quota" ? frameQuota : frameProc;
    try { frame && frame.contentWindow && frame.contentWindow.postMessage({ type: "shell-toggle-expand" }, "*"); } catch (e) {}
  });

  const drag = document.getElementById("drag");
  if (drag) {
    drag.addEventListener("mousedown", (e) => {
      if (e.button !== 0) return;
      if (e.target.closest("button, .seg, a, input, select")) return;
      post({ type: "drag" });
    });
  }
  document.querySelectorAll("[data-resize-edge]").forEach((el) => {
    el.addEventListener("mousedown", (e) => {
      if (e.button !== 0) return;
      post({ type: "resize-edge", edge: el.getAttribute("data-resize-edge") });
    });
  });

  if (edgeStripEl) {
    edgeStripEl.addEventListener("click", (e) => {
      e.stopPropagation();
      post({ type: "peek" });
    });
  }

  if (inHost && window.chrome.webview.addEventListener) {
    window.chrome.webview.addEventListener("message", (e) => {
      let data = e.data;
      if (typeof data === "string") {
        try { data = JSON.parse(data); } catch (_) { return; }
      }
      if (!data || !data.type) return;
      if (data.mcp) mcpMeta = data.mcp;
      if (data.type === "refresh-result") {
        setRefreshSpin(false);
      }
      if (data.type === "copy-result") {
        toast(data.ok ? "已复制到剪贴板" : "复制失败");
      }
      if (data.type === "mcp-test-result") {
        if (data.ok && data.payload) {
          mcpTestState = {
            status: "ok",
            text: "可用 · " + (data.payload.toolsCount || 8) + " 个工具（" + (data.payload.protocol || "stdio") + "）"
          };
          toast("MCP 自检通过");
        } else {
          mcpTestState = { status: "err", text: data.error || "自检失败" };
          toast(data.error || "MCP 自检失败");
        }
        if (settingsOpen && settingsTab === "quota") renderSettings();
      }
      if (data.type === "autostart-state") {
        if (!cfg.shell) cfg.shell = {};
        cfg.shell.autostart = !!data.on;
        if (settingsOpen && settingsTab === "window") renderSettings();
      }
      if (data.type === "dock-state") {
        const tucked = !!data.tucked;
        shell.classList.toggle("is-tucked", tucked);
        shell.classList.toggle("is-tucked-left", tucked && data.side === "left");
        shell.classList.toggle("is-tucked-right", tucked && data.side === "right");
      }
      if (data.type === "settings-state" || data.type === "config-state") {
        if (data.config) {
          // partitioned config may arrive as whole file
          if (data.config.shell || data.config.quota || data.config.proc) cfg = Object.assign(cfg, data.config);
          else if (!data.quota && !data.shell) { /* ignore flat legacy */ }
          else cfg = Object.assign(cfg, data.config);
        }
        if (data.shell) cfg.shell = data.shell;
        if (data.quota) cfg.quota = data.quota;
        if (data.proc) cfg.proc = data.proc;
        if (cfg.shell && cfg.shell.glass) shell.setAttribute("data-glass", cfg.shell.glass);
        if (!bootTabApplied && cfg.shell && (cfg.shell.defaultTab || cfg.shell.lastTab)) {
          bootTabApplied = true;
          const initTab = cfg.shell.rememberTab
            ? (cfg.shell.lastTab || cfg.shell.defaultTab || "quota")
            : (cfg.shell.defaultTab || "quota");
          if (initTab !== activeTab) setTab(initTab, { persist: false });
        }
        if (settingsOpen) renderSettings();
      }
      if (data.type === "proc-alert") {
        const btn = document.getElementById("tab-proc");
        if (btn) btn.setAttribute("data-alert", data.level || "warn");
      }
      // 宿主只推到顶层：转给当前相关 iframe
      if (data.type === "refresh-result" || data.type === "cache-result" || data.type === "config-state"
          || data.type === "copy-result" || data.type === "mcp-test-result"
          || data.type === "meta" || data.type === "stat" || data.type === "tasks" || data.type === "startup"
          || data.type === "view" || data.type === "dock-state" || data.type === "width-state"
          || data.type === "settings-state" || data.type === "autostart-state" || data.type === "close-result") {
        forwardToFrames(data);
      }
    });
  }

  // iframe 内模块没有 chrome.webview 时，把它们的请求转到宿主
  window.addEventListener("message", (ev) => {
    let data = ev.data;
    if (typeof data === "string") {
      try { data = JSON.parse(data); } catch (_) { return; }
    }
    if (!data || !data.type) return;
    if (data.type === "module-expand-state") {
      const t = data.tab === "proc" ? "proc" : "quota";
      tabExpanded[t] = !!data.expanded;
      if (t === activeTab) syncExpandBtn();
      return;
    }
    // 只转发模块业务消息，避免回环
    const allow = {
      refresh:1, cache:1, config:1, copy:1, "mcp-test":1, kill:1, state:1, settings:1, order:1, screen:1, resize:1
    };
    if (!allow[data.type]) return;
    // 来自子 frame
    if (ev.source === (frameQuota && frameQuota.contentWindow) || ev.source === (frameProc && frameProc.contentWindow)) {
      if (data.type === "resize") {
        if (settingsOpen) return;
        const fromQuota = ev.source === (frameQuota && frameQuota.contentWindow);
        if (fromQuota && activeTab !== "quota") return;
        if (!fromQuota && activeTab !== "proc") return;
        const bar = document.getElementById("drag");
        const extra = bar ? Math.ceil(bar.getBoundingClientRect().height) : 0;
        const h = Number(data.height);
        if (isFinite(h)) data = Object.assign({}, data, { height: Math.ceil(h + extra) });
      }
      post(data);
    }
  });

  // boot: default 额度
  const bootTab = (cfg.shell && cfg.shell.defaultTab) || "quota";
  setTab(bootTab, { persist: false });
  shell.setAttribute("data-glass", (cfg.shell && cfg.shell.glass) || "clear");
  post({ type: "settings", action: "get" });
  // 重新打开时主动取本地已采集结果，不依赖额度 iframe 自己的 chrome.webview。
  post({ type: "cache" });
  setTimeout(() => post({ type: "cache" }), 900);
  setTimeout(() => post({ type: "refresh", target: "quota" }), 1600);
})();