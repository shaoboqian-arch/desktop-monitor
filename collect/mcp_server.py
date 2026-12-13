# -*- coding: utf-8 -*-
"""
桌面监控仪 — 标准 stdio MCP Server（JSON-RPC 2.0，零外部依赖）
方便外部 Agent 通过 MCP 协议查询余额状态、增删改查监控源、磁盘和刷新周期。
严格约定：stdout 仅用于 MCP 协议消息输出；不接受、不落盘任何明文密钥。
"""
from __future__ import annotations

import argparse
import json
import os
import re
import subprocess
import sys
from pathlib import Path
from typing import Any

SCRIPT_DIR = Path(__file__).resolve().parent
APP_ROOT = SCRIPT_DIR.parent if SCRIPT_DIR.name.lower() == "collect" else SCRIPT_DIR
SETTINGS_PATH = APP_ROOT / "config" / "settings.json"
EXAMPLE_SETTINGS_PATH = APP_ROOT / "config" / "settings.example.json"
CONFIG_PATH = SETTINGS_PATH if (SETTINGS_PATH.exists() or SCRIPT_DIR.name.lower() == "collect") else (APP_ROOT / "config" / "monitors.json")
LAST_REFRESH_PATH = APP_ROOT / "data" / "last-refresh.json"
COLLECT_SCRIPT = SCRIPT_DIR / "Collect-Quota.ps1"

PROTOCOL_VERSION = "2024-11-05"
SUPPORTED_PROTOCOLS = ("2025-03-26", "2024-11-05")
SERVER_INFO = {
    "name": "desktop-monitor-mcp",
    "version": "1.1.0",
}

DEFAULT_CONFIG: dict[str, Any] = {
    "version": 1,
    "pollSeconds": 300,
    "showDisks": True,
    "edgeHide": True,
    "disks": [],
    "sources": [
        {"id": "ag", "kind": "builtin", "enabled": True, "short": "Antigravity", "title": "Antigravity", "color": "#a78bfa", "note": "本机 agy CLI（Gemini + Claude）"},
        {"id": "chatgpt", "kind": "builtin", "enabled": True, "short": "ChatGPT / Codex", "title": "ChatGPT / Codex", "color": "#22c55e", "note": "~/.codex/auth.json 官方接口"},
        {"id": "workbuddy", "kind": "builtin", "enabled": True, "short": "WorkBuddy", "title": "WorkBuddy", "color": "#60a5fa", "note": "运行中进程内存恢复登录态"},
        {"id": "doubao", "kind": "builtin", "enabled": True, "short": "豆包", "title": "豆包", "color": "#38bdf8", "note": "本机桌面端 Cookie 订阅额度"},
        {"id": "zcode", "kind": "builtin", "enabled": True, "short": "智谱 ZCode", "title": "智谱 ZCode", "color": "#818cf8", "note": "Windows 凭据管理器解密取数"},
        {"id": "deepseek", "kind": "builtin", "enabled": True, "short": "DeepSeek Harness", "title": "DeepSeek Harness", "color": "#2dd4bf", "note": "~/.dsh/.credentials.yaml 余额接口"},
        {"id": "grok", "kind": "builtin", "enabled": True, "short": "Grok Bot", "title": "Grok Bot", "color": "#e5e7eb", "note": "本机周额度缓存"},
    ],
}

BUILTIN_IDS = {s["id"] for s in DEFAULT_CONFIG["sources"]}
FORBIDDEN_SECRET_KEYS = {"token", "apikey", "api_key", "secret", "password", "cookie", "authorization", "auth"}
_SECRET_VALUE_RE = re.compile(
    r"eyJ[A-Za-z0-9_\-]{8,}\.[A-Za-z0-9_\-]{8,}(?:\.[A-Za-z0-9_\-]{8,})?"
    r"|sk-[A-Za-z0-9]{16,}"
    r"|AKIA[0-9A-Z]{16}"
    r"|ghp_[A-Za-z0-9]{20,}"
    r"|xox[baprs]-[A-Za-z0-9\-]{10,}"
    r"|(?i:bearer\s+[A-Za-z0-9\-._~+/]{8,})"
    r"|(?i:(?:api[_-]?key|access[_-]?token|refresh[_-]?token|token|secret|password|key)=[^&#\s]{8,})"
)


def parse_bool(value: Any) -> bool | None:
    """Accept a real bool or the strings true/false. Anything else is not a bool."""
    if isinstance(value, bool):
        return value
    if isinstance(value, str):
        text = value.strip().lower()
        if text == "true":
            return True
        if text == "false":
            return False
    return None


def contains_secret_value(value: Any) -> bool:
    if isinstance(value, str):
        return _SECRET_VALUE_RE.search(value) is not None
    if isinstance(value, dict):
        return any(contains_secret_value(key) or contains_secret_value(item) for key, item in value.items())
    if isinstance(value, (list, tuple)):
        return any(contains_secret_value(item) for item in value)
    return False


def _disabled_config(reason: str) -> dict[str, Any]:
    data = json.loads(json.dumps(DEFAULT_CONFIG, ensure_ascii=False))
    for src in data.get("sources") or []:
        if isinstance(src, dict):
            src["enabled"] = False
    data["showDisks"] = False
    data["configError"] = reason
    return data


def load_config() -> dict[str, Any]:
    read_path = CONFIG_PATH if CONFIG_PATH.exists() else (EXAMPLE_SETTINGS_PATH if CONFIG_PATH == SETTINGS_PATH and EXAMPLE_SETTINGS_PATH.exists() else None)
    if read_path is None:
        return json.loads(json.dumps(DEFAULT_CONFIG, ensure_ascii=False))
    try:
        raw_obj = json.loads(read_path.read_text(encoding="utf-8"))
    except Exception:
        return _disabled_config("配置文件损坏，已停止启用监控源")
    if not isinstance(raw_obj, dict):
        return _disabled_config("配置文件损坏，已停止启用监控源")
    if CONFIG_PATH == SETTINGS_PATH:
        shell_obj = raw_obj.get("shell") if isinstance(raw_obj.get("shell"), dict) else {}
        quota_obj = raw_obj.get("quota")
        if quota_obj is None:
            data = json.loads(json.dumps(DEFAULT_CONFIG, ensure_ascii=False))
        elif not isinstance(quota_obj, dict):
            return _disabled_config("配置文件损坏，已停止启用监控源")
        else:
            data = dict(quota_obj)
        data.setdefault("edgeHide", shell_obj.get("edgeHide", True))
    else:
        data = dict(raw_obj)
    data.setdefault("version", 1)
    data.setdefault("pollSeconds", 300)
    data.setdefault("showDisks", True)
    data.setdefault("edgeHide", True)
    if not isinstance(data.get("disks"), list):
        data["disks"] = json.loads(json.dumps(DEFAULT_CONFIG["disks"]))
    if not isinstance(data.get("sources"), list):
        disabled = _disabled_config("配置文件损坏，已停止启用监控源")
        data["sources"] = disabled["sources"]
        data["showDisks"] = False
        data["configError"] = disabled["configError"]
    return data


def save_config(cfg: dict[str, Any]) -> dict[str, Any]:
    CONFIG_PATH.parent.mkdir(parents=True, exist_ok=True)
    if CONFIG_PATH == SETTINGS_PATH:
        root_obj: dict[str, Any] = {}
        if SETTINGS_PATH.exists():
            try:
                loaded = json.loads(SETTINGS_PATH.read_text(encoding="utf-8"))
                if isinstance(loaded, dict):
                    root_obj = loaded
            except Exception:
                root_obj = {}
        root_obj.setdefault("version", 1)
        shell_obj = root_obj.get("shell") if isinstance(root_obj.get("shell"), dict) else {}
        if "edgeHide" in cfg:
            shell_obj["edgeHide"] = bool(cfg["edgeHide"])
            root_obj["shell"] = shell_obj
        quota_out = dict(cfg)
        quota_out.pop("edgeHide", None)
        root_obj["quota"] = quota_out
        payload = root_obj
    else:
        payload = cfg
    tmp = CONFIG_PATH.with_suffix(".json.tmp")
    text = json.dumps(payload, ensure_ascii=False, indent=2) + "\n"
    tmp.write_text(text, encoding="utf-8")
    os.replace(tmp, CONFIG_PATH)
    return cfg


def read_latest_status() -> dict[str, Any]:
    if not LAST_REFRESH_PATH.exists():
        return {"ok": False, "reason": "尚未生成 last-refresh.json"}
    try:
        return json.loads(LAST_REFRESH_PATH.read_text(encoding="utf-8"))
    except Exception as e:
        return {"ok": False, "reason": f"读取状态文件失败: {type(e).__name__}"}


def run_collect_now() -> dict[str, Any]:
    if not COLLECT_SCRIPT.exists():
        return {"ok": False, "reason": "找不到 Collect-Quota.ps1"}
    tmp_out = LAST_REFRESH_PATH.with_name("last-refresh.mcp.tmp.json")
    if tmp_out.exists():
        try:
            tmp_out.unlink()
        except Exception:
            pass
    try:
        proc = subprocess.run(
            [
                "powershell.exe",
                "-NoProfile",
                "-ExecutionPolicy",
                "Bypass",
                "-File",
                str(COLLECT_SCRIPT),
                "-OutFile",
                str(tmp_out),
            ],
            cwd=str(APP_ROOT),
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=135,
        )
        if proc.returncode != 0 or not tmp_out.exists():
            return {"ok": False, "reason": f"采集脚本执行失败（退出码 {proc.returncode}）"}
        raw = tmp_out.read_text(encoding="utf-8")
        data = json.loads(raw)
        if not isinstance(data, dict) or data.get("type") != "refresh-result":
            return {"ok": False, "reason": "采集脚本输出格式无法识别"}
        LAST_REFRESH_PATH.parent.mkdir(parents=True, exist_ok=True)
        os.replace(tmp_out, LAST_REFRESH_PATH)
        return data
    except subprocess.TimeoutExpired:
        return {"ok": False, "reason": "采集脚本超时（135s）"}
    except Exception as e:
        return {"ok": False, "reason": f"执行采集失败（{type(e).__name__}）"}
    finally:
        if tmp_out.exists():
            try:
                tmp_out.unlink()
            except Exception:
                pass


# =====================================================================
# MCP Tool 定义与实现
# =====================================================================
TOOLS: list[dict[str, Any]] = [
    {
        "name": "quota_get_status",
        "description": "读取当前所有已接入模型余额与磁盘空间状态；可传 refresh=true 触发一次即时采集后再返回。",
        "inputSchema": {
            "type": "object",
            "properties": {
                "refresh": {"type": "boolean", "description": "是否先执行一次本机采集，默认 false。"}
            },
        },
    },
    {
        "name": "quota_list_monitors",
        "description": "查看余量监控仪当前配置（监控源列表、磁盘告警配置、自动刷新间隔）。",
        "inputSchema": {"type": "object", "properties": {}},
    },
    {
        "name": "quota_toggle_monitor",
        "description": "启用或停用指定监控源（支持内置源与自定义源）。",
        "inputSchema": {
            "type": "object",
            "required": ["id", "enabled"],
            "properties": {
                "id": {"type": "string", "description": "监控源 ID，如 ag/chatgpt/workbuddy/doubao/zcode/deepseek/grok/disks 或自定义 ID。"},
                "enabled": {"type": "boolean", "description": "true 启用并采集展示，false 停用隐藏。"},
            },
        },
    },
    {
        "name": "quota_upsert_monitor",
        "description": "新增自定义监控源（http_json 或 command），或修改现有监控源显示信息。禁止传明文密钥，HTTP 鉴权请通过 authEnv 指定环境变量名。",
        "inputSchema": {
            "type": "object",
            "required": ["id", "title"],
            "properties": {
                "id": {"type": "string", "description": "唯一英文 ID（字母/数字/短横线，如 openrouter）。"},
                "kind": {"type": "string", "enum": ["builtin", "http_json", "command"], "description": "采集类型：builtin/http_json/command。"},
                "title": {"type": "string", "description": "展示名称。"},
                "short": {"type": "string", "description": "顶部格简称（2~6 字符）。"},
                "enabled": {"type": "boolean"},
                "color": {"type": "string", "description": "HEX 颜色，如 #34d399。"},
                "displayMode": {"type": "string", "enum": ["balance", "percent"], "description": "展示模式：balance 余额或 percent 百分比条。"},
                "url": {"type": "string", "description": "http_json 接口地址。"},
                "method": {"type": "string", "enum": ["GET", "POST"]},
                "authEnv": {"type": "string", "description": "存放 Bearer Token/Key 的环境变量名（不存明文密钥）。"},
                "authHeader": {"type": "string", "description": "请求头名称，默认 Authorization。"},
                "authPrefix": {"type": "string", "description": "请求头前缀，默认 'Bearer '。"},
                "valuePath": {"type": "string", "description": "点分 JSON 路径提取余额或剩余值，如 data.balance。"},
                "usedPath": {"type": "string", "description": "可选：已用值点分路径。"},
                "totalPath": {"type": "string", "description": "可选：总额度点分路径。"},
                "unit": {"type": "string", "description": "单位，如 元 / USD / %。"},
                "command": {"type": "string", "description": "command 类型执行的命令行，需输出标准 source JSON。"},
                "note": {"type": "string", "description": "说明备注。"},
            },
        },
    },
    {
        "name": "quota_remove_monitor",
        "description": "删除自定义监控源（内置源不可删除，需停用请使用 quota_toggle_monitor）。",
        "inputSchema": {
            "type": "object",
            "required": ["id"],
            "properties": {
                "id": {"type": "string", "description": "要删除的自定义监控源 ID。"}
            },
        },
    },
    {
        "name": "quota_set_disks",
        "description": "设置要监控的本地磁盘盘符列表及告警阈值（已用百分比）。",
        "inputSchema": {
            "type": "object",
            "required": ["disks"],
            "properties": {
                "disks": {
                    "type": "array",
                    "items": {
                        "type": "object",
                        "required": ["id"],
                        "properties": {
                            "id": {"type": "string", "description": "盘符字母，如 C / D / G。"},
                            "enabled": {"type": "boolean"},
                            "alertUsed": {"type": "number", "description": "已用百分比告警线，默认 90（C 盘默认 80）。"},
                        },
                    },
                }
            },
        },
    },
    {
        "name": "quota_set_poll_interval",
        "description": "设置桌面端自动刷新周期（秒，范围 60~43200）。",
        "inputSchema": {
            "type": "object",
            "required": ["pollSeconds"],
            "properties": {
                "pollSeconds": {"type": "integer", "minimum": 60, "maximum": 43200}
            },
        },
    },
    {
        "name": "quota_refresh_now",
        "description": "立即执行一轮本机全量采集，更新 last-refresh.json 并返回各源状态摘要。",
        "inputSchema": {"type": "object", "properties": {}},
    },
]


def _tool_result(obj: Any, is_error: bool = False) -> dict[str, Any]:
    return {
        "content": [{"type": "text", "text": json.dumps(obj, ensure_ascii=False, indent=2)}],
        "isError": is_error,
    }


def handle_tool_call(name: str, args: dict[str, Any] | None) -> dict[str, Any]:
    args = args or {}
    if name == "quota_get_status":
        if parse_bool(args.get("refresh")) is True:
            data = run_collect_now()
            return _tool_result(data, is_error=not bool(data.get("ok", True)))
        data = read_latest_status()
        return _tool_result(data, is_error=not bool(data.get("ok", True)))

    if name == "quota_list_monitors":
        return _tool_result(load_config())

    if name == "quota_toggle_monitor":
        sid = str(args.get("id") or "").strip()
        if not sid:
            return _tool_result({"ok": False, "error": "缺少 id"}, True)
        if "enabled" not in args:
            return _tool_result({"ok": False, "error": "缺少 enabled"}, True)
        enabled = parse_bool(args.get("enabled"))
        if enabled is None:
            return _tool_result({"ok": False, "error": "enabled 必须为 true 或 false"}, True)
        cfg = load_config()
        if sid == "disks":
            cfg["showDisks"] = enabled
            save_config(cfg)
            return _tool_result({"ok": True, "showDisks": enabled})
        if sid == "edgeHide":
            cfg["edgeHide"] = enabled
            save_config(cfg)
            return _tool_result({"ok": True, "edgeHide": enabled})
        found = None
        for s in cfg["sources"]:
            if s.get("id") == sid:
                s["enabled"] = enabled
                found = s
                break
        if not found:
            return _tool_result({"ok": False, "error": f"未找到监控源 {sid}"}, True)
        save_config(cfg)
        return _tool_result({"ok": True, "source": found})

    if name == "quota_upsert_monitor":
        for bad_k, bad_v in args.items():
            if str(bad_k).lower() in FORBIDDEN_SECRET_KEYS:
                return _tool_result({"ok": False, "error": f"禁止在配置中写入明文密钥字段 {bad_k}，请改用 authEnv"}, True)
            if contains_secret_value(bad_v):
                return _tool_result({"ok": False, "error": f"禁止在 {bad_k} 中写入疑似密钥，请改用 authEnv"}, True)
        sid = str(args.get("id") or "").strip()
        if not re.fullmatch(r"[a-zA-Z0-9_-]{1,32}", sid):
            return _tool_result({"ok": False, "error": "id 仅允许 1~32 位字母/数字/下划线/短横线"}, True)
        cfg = load_config()
        existing = next((s for s in cfg["sources"] if s.get("id") == sid), None)
        is_builtin = sid in BUILTIN_IDS or (existing and existing.get("kind") == "builtin")
        kind = "builtin" if is_builtin else str(args.get("kind") or (existing or {}).get("kind") or "http_json").strip().lower()
        if kind not in ("builtin", "http_json", "command"):
            return _tool_result({"ok": False, "error": f"不支持的 kind: {kind}"}, True)
        if kind == "http_json" and not (args.get("url") or (existing or {}).get("url")):
            return _tool_result({"ok": False, "error": "http_json 类型必须提供 url"}, True)
        if kind == "command" and not (args.get("command") or (existing or {}).get("command")):
            return _tool_result({"ok": False, "error": "command 类型必须提供 command"}, True)

        entry = dict(existing or {})
        entry["id"] = sid
        entry["kind"] = kind
        if "enabled" in args:
            enabled_flag = parse_bool(args.get("enabled"))
            if enabled_flag is None:
                return _tool_result({"ok": False, "error": "enabled 必须为 true 或 false"}, True)
            entry["enabled"] = enabled_flag
        else:
            entry["enabled"] = entry.get("enabled", True)
        if args.get("title"):
            entry["title"] = str(args["title"]).strip()
        elif not entry.get("title"):
            entry["title"] = sid
        if args.get("short"):
            entry["short"] = str(args["short"]).strip()[:8]
        elif not entry.get("short"):
            entry["short"] = entry["title"][:4]
        for field in ("color", "displayMode", "url", "method", "authEnv", "authHeader", "authPrefix", "valuePath", "usedPath", "totalPath", "unit", "command", "note"):
            if field in args and args[field] is not None:
                val = str(args[field]).strip()
                if val:
                    entry[field] = val
                elif field in entry:
                    del entry[field]

        if existing:
            idx = cfg["sources"].index(existing)
            cfg["sources"][idx] = entry
        else:
            cfg["sources"].append(entry)
        save_config(cfg)
        return _tool_result({"ok": True, "action": "updated" if existing else "created", "source": entry})

    if name == "quota_remove_monitor":
        sid = str(args.get("id") or "").strip()
        if not sid:
            return _tool_result({"ok": False, "error": "缺少 id"}, True)
        if sid in BUILTIN_IDS:
            return _tool_result({"ok": False, "error": f"{sid} 为内置源不可删除，如需隐藏请调用 quota_toggle_monitor(enabled=false)"}, True)
        cfg = load_config()
        before = len(cfg["sources"])
        cfg["sources"] = [s for s in cfg["sources"] if s.get("id") != sid]
        if len(cfg["sources"]) == before:
            return _tool_result({"ok": False, "error": f"未找到自定义源 {sid}"}, True)
        save_config(cfg)
        return _tool_result({"ok": True, "removed": sid})

    if name == "quota_set_disks":
        raw_disks = args.get("disks")
        if not isinstance(raw_disks, list):
            return _tool_result({"ok": False, "error": "disks 必须是数组"}, True)
        cleaned: list[dict[str, Any]] = []
        seen: set[str] = set()
        for d in raw_disks:
            if not isinstance(d, dict):
                continue
            letter = str(d.get("id") or "").strip().upper().rstrip(":")
            if not re.fullmatch(r"[A-Z]", letter) or letter in seen:
                continue
            seen.add(letter)
            th = d.get("alertUsed", 80 if letter == "C" else 90)
            try:
                th_num = max(10, min(99, int(round(float(th)))))
            except Exception:
                th_num = 80 if letter == "C" else 90
            if "enabled" not in d:
                enabled_flag = True
            else:
                enabled_flag = parse_bool(d.get("enabled"))
                if enabled_flag is None:
                    enabled_flag = False
            cleaned.append({
                "id": letter,
                "enabled": enabled_flag,
                "alertUsed": th_num,
            })
        if not cleaned:
            return _tool_result({"ok": False, "error": "至少需要一个有效盘符"}, True)
        cfg = load_config()
        cfg["disks"] = cleaned
        save_config(cfg)
        return _tool_result({"ok": True, "disks": cleaned})

    if name == "quota_set_poll_interval":
        try:
            sec = int(args.get("pollSeconds", 300))
        except Exception:
            return _tool_result({"ok": False, "error": "pollSeconds 必须为整数"}, True)
        sec = max(60, min(43200, sec))
        cfg = load_config()
        cfg["pollSeconds"] = sec
        save_config(cfg)
        return _tool_result({"ok": True, "pollSeconds": sec})

    if name == "quota_refresh_now":
        data = run_collect_now()
        if not data.get("ok"):
            return _tool_result(data, is_error=True)
        summary = {}
        for k, v in (data.get("sources") or {}).items():
            summary[k] = {"ok": bool(v.get("ok")), "reason": v.get("reason")}
        return _tool_result({
            "ok": True,
            "attemptedAt": data.get("attemptedAt"),
            "disksCount": len((data.get("disks") or {}).get("items") or []),
            "sources": summary,
        })

    return _tool_result({"ok": False, "error": f"未知工具: {name}"}, True)


# =====================================================================
# JSON-RPC 2.0 stdio 传输（兼容 NDJSON 与 Content-Length 帧）
# =====================================================================
def _read_message(stream) -> tuple[dict[str, Any] | None, str]:
    while True:
        line = stream.readline()
        if not line:
            return None, "ndjson"
        if line in (b"\r\n", b"\n"):
            continue
        if line.lower().startswith(b"content-length:"):
            length = int(line.split(b":", 1)[1].strip())
            while True:
                hdr = stream.readline()
                if not hdr or hdr in (b"\r\n", b"\n"):
                    break
            body = stream.read(length)
            if not body:
                return None, "lsp"
            return json.loads(body.decode("utf-8")), "lsp"
        return json.loads(line.decode("utf-8")), "ndjson"


def _write_message(stream, payload: dict[str, Any], mode: str) -> None:
    raw = json.dumps(payload, ensure_ascii=False).encode("utf-8")
    if mode == "lsp":
        header = f"Content-Length: {len(raw)}\r\n\r\n".encode("ascii")
        stream.write(header + raw)
    else:
        stream.write(raw + b"\n")
    stream.flush()


def dispatch_rpc(msg: dict[str, Any]) -> dict[str, Any] | None:
    method = msg.get("method")
    msg_id = msg.get("id")
    params = msg.get("params") or {}

    # Notification（无 id）不回包
    if msg_id is None:
        return None

    if method == "initialize":
        req_ver = str(params.get("protocolVersion") or PROTOCOL_VERSION)
        ver = req_ver if req_ver in SUPPORTED_PROTOCOLS else PROTOCOL_VERSION
        return {
            "jsonrpc": "2.0",
            "id": msg_id,
            "result": {
                "protocolVersion": ver,
                "capabilities": {
                    "tools": {"listChanged": False},
                    "resources": {"subscribe": False, "listChanged": False},
                },
                "serverInfo": SERVER_INFO,
            },
        }

    if method == "ping":
        return {"jsonrpc": "2.0", "id": msg_id, "result": {}}

    if method == "tools/list":
        return {"jsonrpc": "2.0", "id": msg_id, "result": {"tools": TOOLS}}

    if method == "tools/call":
        tname = str(params.get("name") or "")
        targs = params.get("arguments") or {}
        res = handle_tool_call(tname, targs)
        return {"jsonrpc": "2.0", "id": msg_id, "result": res}

    if method == "resources/list":
        return {
            "jsonrpc": "2.0",
            "id": msg_id,
            "result": {
                "resources": [
                    {
                        "uri": "quota://config/monitors",
                        "name": "桌面监控仪额度配置",
                        "description": "当前监控源、磁盘和刷新周期 JSON 配置",
                        "mimeType": "application/json",
                    },
                    {
                        "uri": "quota://status/latest",
                        "name": "最新采集状态快照",
                        "description": "最近一次采集输出的模型余量与磁盘数据",
                        "mimeType": "application/json",
                    },
                ]
            },
        }

    if method == "resources/read":
        uri = str(params.get("uri") or "")
        if uri == "quota://config/monitors":
            content = json.dumps(load_config(), ensure_ascii=False, indent=2)
        elif uri == "quota://status/latest":
            content = json.dumps(read_latest_status(), ensure_ascii=False, indent=2)
        else:
            return {"jsonrpc": "2.0", "id": msg_id, "error": {"code": -32602, "message": f"未知资源: {uri}"}}
        return {
            "jsonrpc": "2.0",
            "id": msg_id,
            "result": {"contents": [{"uri": uri, "mimeType": "application/json", "text": content}]},
        }

    return {"jsonrpc": "2.0", "id": msg_id, "error": {"code": -32601, "message": f"不支持的方法: {method}"}}


def self_test() -> int:
    cfg = load_config()
    out = {
        "ok": True,
        "protocol": PROTOCOL_VERSION,
        "server": SERVER_INFO,
        "toolsCount": len(TOOLS),
        "tools": [t["name"] for t in TOOLS],
        "monitorsCount": len(cfg.get("sources") or []),
        "configPath": str(CONFIG_PATH),
    }
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")
    print(json.dumps(out, ensure_ascii=False))
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(add_help=False)
    parser.add_argument("--self-test", action="store_true")
    args, _ = parser.parse_known_args()
    if args.self_test:
        return self_test()

    stdin = sys.stdin.buffer
    stdout = sys.stdout.buffer
    while True:
        try:
            msg, mode = _read_message(stdin)
        except Exception as e:
            _write_message(stdout, {"jsonrpc": "2.0", "id": None, "error": {"code": -32700, "message": str(e)}}, "ndjson")
            continue
        if msg is None:
            break
        try:
            resp = dispatch_rpc(msg)
        except Exception as e:
            resp = {"jsonrpc": "2.0", "id": msg.get("id"), "error": {"code": -32603, "message": str(e)}}
        if resp is not None:
            _write_message(stdout, resp, mode)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
