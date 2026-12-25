# -*- coding: utf-8 -*-
"""
桌面监控仪 — 本机多平台只读并发采集器
覆盖：ChatGPT / Codex、智谱 ZCode、WorkBuddy、豆包、DeepSeek Harness、Grok Bot。
严格只读：绝不向磁盘、日志或标准输出写入任何凭证、Token、API Key、Cookie、Email 或 Account ID。
"""
from __future__ import annotations

import argparse
import base64
import ctypes
import hashlib
import json
import math
import os
import re
import shutil
import sqlite3
import ssl
import subprocess
import sys
import tempfile
import urllib.error
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from ctypes import wintypes
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

try:
    from cryptography.hazmat.primitives.ciphers.aead import AESGCM
except ImportError:
    AESGCM = None

LOCAL_TZ = datetime.now().astimezone().tzinfo or timezone(timedelta(hours=8))
UA_BROWSER = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
    "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
)


def now_iso() -> str:
    return datetime.now(LOCAL_TZ).isoformat(timespec="seconds")


_SECRET_VALUE_RE = re.compile(
    r"eyJ[A-Za-z0-9_\-]{8,}\.[A-Za-z0-9_\-]{8,}(?:\.[A-Za-z0-9_\-]{8,})?"
    r"|sk-[A-Za-z0-9]{16,}"
    r"|AKIA[0-9A-Z]{16}"
    r"|ghp_[A-Za-z0-9]{20,}"
    r"|xox[baprs]-[A-Za-z0-9\-]{10,}"
    r"|(?i:bearer\s+[A-Za-z0-9\-._~+/]{8,})"
    r"|(?i:(?:api[_-]?key|access[_-]?token|refresh[_-]?token|token|secret|password|key)=[^&#\s]{8,})"
)
_SECRET_FIELD_NAMES = {
    "token", "apikey", "api_key", "secret", "password", "cookie",
    "authorization", "auth", "access_token", "refresh_token", "id_token",
}


def _redact_text(text: str) -> str:
    return _SECRET_VALUE_RE.sub("***", text)


def _scrub_payload(value: Any) -> Any:
    if isinstance(value, dict):
        cleaned: dict[str, Any] = {}
        for key, item in value.items():
            norm = str(key).strip().lower().replace("-", "_")
            if norm in _SECRET_FIELD_NAMES:
                continue
            cleaned[str(key)] = _scrub_payload(item)
        return cleaned
    if isinstance(value, list):
        return [_scrub_payload(item) for item in value]
    if isinstance(value, str):
        return _redact_text(value)
    return value


def _is_timeout(exc: BaseException) -> bool:
    if isinstance(exc, TimeoutError):
        return True
    if "timeout" in type(exc).__name__.lower():
        return True
    reason = getattr(exc, "reason", None)
    return isinstance(reason, TimeoutError)


def to_iso(value: Any) -> str | None:
    if value is None or value == "" or value == 0:
        return None
    if isinstance(value, (int, float)) and not isinstance(value, bool):
        try:
            ts = float(value)
        except (TypeError, ValueError, OverflowError):
            return None
        if not math.isfinite(ts):
            return None
        if ts > 1e12:
            ts /= 1000.0
        if ts < 946684800:  # < 2000-01-01
            return None
        try:
            return datetime.fromtimestamp(ts, tz=LOCAL_TZ).isoformat(timespec="seconds")
        except (ValueError, OSError, OverflowError):
            return None
    s = str(value).strip()
    if not s:
        return None
    if re.fullmatch(r"\d+(?:\.\d+)?", s):
        return to_iso(float(s))
    try:
        iso_s = s.replace("Z", "+00:00")
        dt = datetime.fromisoformat(iso_s)
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=LOCAL_TZ)
        dt = dt.astimezone(LOCAL_TZ)
        if dt.year < 2000:
            return None
        return dt.isoformat(timespec="seconds")
    except Exception:
        pass
    for fmt in ("%Y-%m-%d %H:%M:%S", "%Y/%m/%d %H:%M:%S"):
        try:
            dt = datetime.strptime(s[:19], fmt).replace(tzinfo=LOCAL_TZ)
            if dt.year >= 2000:
                return dt.isoformat(timespec="seconds")
        except Exception:
            continue
    return None


def fmt_md_hm(iso_str: str | None) -> str:
    if not iso_str:
        return ""
    try:
        dt = datetime.fromisoformat(iso_str)
        return dt.strftime("%m/%d %H:%M")
    except Exception:
        return ""


def fmt_num(value: float | int | None, digits: int = 1) -> str:
    if value is None:
        return ""
    v = round(float(value), digits)
    if abs(v - round(v)) < 1e-6:
        return str(int(round(v)))
    s = f"{v:.{digits}f}".rstrip("0").rstrip(".")
    return s


def fmt_money(value: float | int | None) -> str:
    if value is None:
        return "0"
    v = round(float(value), 2)
    if abs(v) < 0.005:
        return "0"
    return f"{v:.2f}"


def to_num(v: Any) -> float | None:
    if v is None or v == "" or isinstance(v, bool):
        return None
    if isinstance(v, (int, float)):
        f = float(v)
        return f if math.isfinite(f) else None
    s = str(v).replace(",", "").replace("，", "").strip()
    if s.endswith("%"):
        s = s[:-1].strip()
    try:
        f = float(s)
        return f if math.isfinite(f) else None
    except Exception:
        return None


def b64url_decode(s: str) -> bytes:
    s = s.strip()
    pad = (-len(s)) % 4
    if pad:
        s += "=" * pad
    return base64.urlsafe_b64decode(s)


def http_request_json(
    url: str,
    method: str = "GET",
    headers: dict[str, str] | None = None,
    body: bytes | None = None,
    timeout: int = 15,
) -> tuple[int, Any]:
    req = urllib.request.Request(url, data=body, headers=headers or {}, method=method)
    ctx = ssl.create_default_context()
    try:
        with urllib.request.urlopen(req, context=ctx, timeout=timeout) as resp:
            raw = resp.read()
            return resp.status, json.loads(raw.decode("utf-8"))
    except urllib.error.HTTPError as e:
        raw = e.read() if e.fp else b""
        parsed = None
        try:
            parsed = json.loads(raw.decode("utf-8"))
        except Exception:
            parsed = None
        return e.code, parsed


# =====================================================================
# 1. ChatGPT / Codex
# =====================================================================
def _chatgpt_window_label(secs: float | None, fallback: str) -> str:
    if secs and secs > 0:
        if secs <= 21600:
            return "5 小时"
        if 432000 <= secs <= 777600:
            return "周额度"
        if secs >= 2160000:
            return "30 天"
        hours = secs / 3600.0
        if hours < 48:
            return f"{fmt_num(hours, 0)} 小时"
        return f"{fmt_num(hours / 24.0, 0)} 天"
    return fallback


def _chatgpt_parse_window(win: Any, fallback_label: str) -> dict[str, Any] | None:
    if not isinstance(win, dict):
        return None
    used_raw = to_num(win.get("used_percent"))
    if used_raw is None:
        used_raw = to_num(win.get("usedPercent"))
    if used_raw is None:
        return None
    used = round(max(0.0, min(100.0, used_raw)), 1)
    rem = round(max(0.0, min(100.0, 100.0 - used)), 1)
    secs = to_num(win.get("limit_window_seconds") or win.get("window_seconds") or win.get("limitWindowSeconds"))
    label = _chatgpt_window_label(secs, fallback_label)
    reset_iso = to_iso(win.get("reset_at") or win.get("resets_at") or win.get("reset_time") or win.get("resetAt"))
    extra = f"已用 {fmt_num(used)}%"
    out: dict[str, Any] = {
        "label": label,
        "remaining": rem,
        "remainingText": f"剩余 {fmt_num(rem)}%",
        "untilVerb": "重置",
        "extra": extra,
    }
    if reset_iso:
        out["resetAt"] = reset_iso
        try:
            dt = datetime.fromisoformat(reset_iso)
            out["notePrefix"] = "重置 " + dt.strftime("%m/%d %H:%M:%S")
        except Exception:
            pass
    return out


def collect_chatgpt() -> dict[str, Any]:
    try:
        return _collect_chatgpt()
    except Exception as e:
        return {"ok": False, "reason": f"ChatGPT 采集失败（{type(e).__name__}）"}


def _collect_chatgpt() -> dict[str, Any]:
    auth_path = Path(os.environ.get("USERPROFILE", "")) / ".codex" / "auth.json"
    if not auth_path.exists():
        return {"ok": False, "reason": "未找到 .codex/auth.json"}
    try:
        data = json.loads(auth_path.read_text(encoding="utf-8"))
    except Exception:
        return {"ok": False, "reason": "读取 .codex/auth.json 失败"}

    tokens = data.get("tokens") if isinstance(data.get("tokens"), dict) else {}
    token = tokens.get("access_token") or data.get("access_token")
    acct = (
        tokens.get("account_id")
        or data.get("account_id")
        or tokens.get("chatgpt_account_id")
        or data.get("chatgpt_account_id")
    )
    if not token:
        return {"ok": False, "reason": "Codex 未登录（缺少 access_token）"}

    headers = {
        "Authorization": f"Bearer {token}",
        "User-Agent": "Mozilla/5.0",
        "Accept": "application/json",
    }
    if acct:
        headers["ChatGPT-Account-Id"] = str(acct)
        headers["chatgpt-account-id"] = str(acct)

    try:
        status, body = http_request_json("https://chatgpt.com/backend-api/wham/usage", "GET", headers, timeout=18)
    except Exception as e:
        return {"ok": False, "reason": f"ChatGPT 接口请求失败（{type(e).__name__}）"}

    if status in (401, 403):
        return {"ok": False, "reason": "Codex 登录态已过期，请重新登录"}
    if status != 200 or not isinstance(body, dict):
        return {"ok": False, "reason": f"ChatGPT 接口返回异常（HTTP {status}）"}

    account_obj = body.get("account")
    if account_obj not in (None, "") and not isinstance(account_obj, dict):
        return {"ok": False, "reason": "ChatGPT 接口 account 字段不是对象"}
    account_plan = account_obj.get("plan") if isinstance(account_obj, dict) else ""
    plan_raw = str(body.get("plan") or body.get("plan_type") or account_plan or "").strip()
    plan_map = {
        "free": "Free",
        "plus": "Plus",
        "pro": "Pro",
        "team": "Team",
        "enterprise": "Enterprise",
        "go": "Go",
    }
    plan_tag = plan_map.get(plan_raw.lower())
    if not plan_tag and plan_raw:
        plan_tag = plan_raw.capitalize() if (plan_raw.isascii() and plan_raw.islower()) else plan_raw

    windows: list[dict[str, Any]] = []
    rl = body.get("rate_limit") or body.get("rateLimit")
    if isinstance(rl, dict):
        w1 = _chatgpt_parse_window(rl.get("primary_window") or rl.get("primaryWindow"), "5 小时")
        if w1:
            windows.append(w1)
        w2 = _chatgpt_parse_window(rl.get("secondary_window") or rl.get("secondaryWindow"), "周额度")
        if w2:
            windows.append(w2)

    if not windows:
        extras = (rl.get("additional_rate_limits") if isinstance(rl, dict) else None) or body.get("additional_rate_limits")
        if isinstance(extras, list):
            for ex in extras:
                if not isinstance(ex, dict):
                    continue
                ex_rl = ex.get("rate_limit") if isinstance(ex.get("rate_limit"), dict) else ex
                w1 = _chatgpt_parse_window(ex_rl.get("primary_window") or ex_rl.get("primaryWindow"), "30 天")
                if w1:
                    windows.append(w1)
                w2 = _chatgpt_parse_window(ex_rl.get("secondary_window") or ex_rl.get("secondaryWindow"), "周额度")
                if w2:
                    windows.append(w2)

    if not windows:
        return {"ok": False, "reason": "ChatGPT 接口未返回可用额度窗口"}

    out: dict[str, Any] = {
        "ok": True,
        "fetched": now_iso(),
        "windows": windows,
    }
    if plan_tag:
        out["plan"] = plan_tag
    return out


# =====================================================================
# 2. 智谱 ZCode
# =====================================================================
class _CREDENTIALW(ctypes.Structure):
    _fields_ = [
        ("Flags", wintypes.DWORD),
        ("Type", wintypes.DWORD),
        ("TargetName", wintypes.LPWSTR),
        ("Comment", wintypes.LPWSTR),
        ("LastWritten", wintypes.FILETIME),
        ("CredentialBlobSize", wintypes.DWORD),
        ("CredentialBlob", ctypes.POINTER(ctypes.c_ubyte)),
        ("Persist", wintypes.DWORD),
        ("AttributeCount", wintypes.DWORD),
        ("Attributes", ctypes.c_void_p),
        ("TargetAlias", wintypes.LPWSTR),
        ("UserName", wintypes.LPWSTR),
    ]


def _win_cred_read_zcode(cred_path: Path) -> list[bytes]:
    advapi32 = ctypes.WinDLL("advapi32", use_last_error=True)
    CredReadW = advapi32.CredReadW
    CredReadW.argtypes = [wintypes.LPCWSTR, wintypes.DWORD, wintypes.DWORD, ctypes.POINTER(ctypes.POINTER(_CREDENTIALW))]
    CredReadW.restype = wintypes.BOOL

    CredEnumerateW = advapi32.CredEnumerateW
    CredEnumerateW.argtypes = [wintypes.LPCWSTR, wintypes.DWORD, ctypes.POINTER(wintypes.DWORD), ctypes.POINTER(ctypes.POINTER(ctypes.POINTER(_CREDENTIALW)))]
    CredEnumerateW.restype = wintypes.BOOL

    CredFree = advapi32.CredFree
    CredFree.argtypes = [ctypes.c_void_p]

    account = hashlib.sha256(os.path.abspath(str(cred_path)).encode("utf-8")).hexdigest()
    service = "ZCode Credential Encryption"
    targets = [
        f"LegacyGeneric:target={account}.{service}",
        f"{account}.{service}",
        service,
        f"{service}/{account}",
    ]

    # 补充枚举匹配 ZCode 的通用凭据
    count = wintypes.DWORD(0)
    creds_ptr = ctypes.POINTER(ctypes.POINTER(_CREDENTIALW))()
    if CredEnumerateW(None, 0, ctypes.byref(count), ctypes.byref(creds_ptr)):
        try:
            for i in range(count.value):
                c = creds_ptr[i].contents
                tname = c.TargetName or ""
                if re.search(r"zcode|zhipu|bigmodel|Credential Encryption", tname, re.I):
                    if tname not in targets:
                        targets.append(tname)
        finally:
            CredFree(creds_ptr)

    blobs: list[bytes] = []
    for t in targets:
        pcred = ctypes.POINTER(_CREDENTIALW)()
        if CredReadW(t, 1, 0, ctypes.byref(pcred)):
            try:
                c = pcred.contents
                if c.CredentialBlobSize > 0 and c.CredentialBlob:
                    blobs.append(ctypes.string_at(c.CredentialBlob, c.CredentialBlobSize))
            finally:
                CredFree(pcred)
    return blobs


def _zcode_keys_from_str(s: str) -> list[bytes]:
    out: list[bytes] = []
    out.append(hashlib.sha256(s.encode("utf-8")).digest())
    st = s.strip()
    if st != s:
        out.append(hashlib.sha256(st.encode("utf-8")).digest())
    for fn in (b64url_decode, base64.b64decode):
        try:
            b = fn(st)
            if len(b) == 32:
                out.append(b)
        except Exception:
            pass
    return out


def _zcode_build_keys(cred_path: Path) -> list[bytes]:
    keys: list[bytes] = []
    home = str(Path.home())
    user = os.environ.get("USERNAME", "")
    fallback = f"zcode-credential-fallback:win32:{home}:{user}"
    keys.append(hashlib.sha256(fallback.encode("utf-8")).digest())

    secret_file = cred_path.parent / "credential-secret"
    if secret_file.exists():
        try:
            u = secret_file.read_text(encoding="utf-8")
            if 32 <= len(u.encode("utf-8")) <= 4096:
                keys.extend(_zcode_keys_from_str(u))
        except Exception:
            pass

    for blob in _win_cred_read_zcode(cred_path):
        if len(blob) == 32:
            keys.append(blob)
        if len(blob) % 2 == 0:
            try:
                s16 = blob.decode("utf-16le")
                if "\x00" not in s16 and len(s16) >= 8:
                    keys.extend(_zcode_keys_from_str(s16))
            except Exception:
                pass
        try:
            s8 = blob.decode("utf-8", errors="ignore").replace("\x00", "")
            if len(s8) >= 8:
                keys.extend(_zcode_keys_from_str(s8))
        except Exception:
            pass

    uniq: list[bytes] = []
    seen: set[bytes] = set()
    for k in keys:
        if len(k) == 32 and k not in seen:
            seen.add(k)
            uniq.append(k)
    return uniq


def _zcode_decrypt_value(val: str, keys: list[bytes], key_by_fp: dict[str, list[bytes]]) -> str | None:
    if val.startswith("enc:v1:"):
        fp = None
        payload = val[len("enc:v1:"):]
    elif val.startswith("enc:v2:"):
        rest = val[len("enc:v2:"):]
        parts_head = rest.split(":", 2)
        if len(parts_head) != 3:
            return None
        _, fp, payload = parts_head
    else:
        return None

    parts = payload.split(".")
    if len(parts) != 3:
        return None
    try:
        iv = b64url_decode(parts[0])
        tag = b64url_decode(parts[1])
        cipher = b64url_decode(parts[2])
    except Exception:
        return None
    if len(iv) != 12 or len(tag) != 16:
        return None

    pool = key_by_fp.get(fp, []) if fp else []
    if not pool:
        pool = keys
    for k in pool:
        try:
            pt = AESGCM(k).decrypt(iv, cipher + tag, None)
            return pt.decode("utf-8")
        except Exception:
            continue
    return None


def collect_zcode() -> dict[str, Any]:
    try:
        return _collect_zcode()
    except Exception as e:
        return {"ok": False, "reason": f"ZCode 采集失败（{type(e).__name__}）"}


def _collect_zcode() -> dict[str, Any]:
    if AESGCM is None:
        return {"ok": False, "reason": "缺少 Python cryptography 依赖（pip install cryptography），无法解密本机凭据"}
    cred_path = Path.home() / ".zcode" / "v2" / "credentials.json"
    if not cred_path.exists():
        return {"ok": False, "reason": "未找到 .zcode/v2/credentials.json"}
    try:
        record = json.loads(cred_path.read_text(encoding="utf-8"))
    except Exception:
        return {"ok": False, "reason": "读取 ZCode 凭证文件失败"}

    try:
        keys = _zcode_build_keys(cred_path)
    except Exception as e:
        return {"ok": False, "reason": f"无法读取 ZCode 系统凭据（{type(e).__name__}）"}
    key_by_fp: dict[str, list[bytes]] = {}
    for k in keys:
        fp = hashlib.sha256(k).hexdigest()[:24]
        key_by_fp.setdefault(fp, []).append(k)

    plain: dict[str, str] = {}
    for k, v in record.items():
        if isinstance(v, str) and v.startswith("enc:"):
            dec = _zcode_decrypt_value(v, keys, key_by_fp)
            if dec is not None:
                plain[k] = dec

    if not plain:
        return {"ok": False, "reason": "ZCode 本机凭证解密失败"}

    tokens: list[tuple[int, str]] = []
    for k, v in plain.items():
        lk = k.lower()
        if "coding-plan" in lk and "api-key" in lk and v:
            tokens.append((1, v))
        elif "oauth:bigmodel:access_token" in lk and v:
            tokens.append((2, v))
        elif ("access_token" in lk or "api-key" in lk or "apikey" in lk) and v:
            tokens.append((3, v))

    tokens.sort(key=lambda x: x[0])
    seen_tok: set[str] = set()
    ordered_tokens: list[str] = []
    for _, tok in tokens:
        if tok not in seen_tok:
            seen_tok.add(tok)
            ordered_tokens.append(tok)

    if not ordered_tokens:
        return {"ok": False, "reason": "ZCode 中未找到可用认证令牌"}

    limits = None
    level_raw = ""
    last_err = ""
    for tok in ordered_tokens:
        for auth_val in (f"Bearer {tok}", tok):
            try:
                status, body = http_request_json(
                    "https://open.bigmodel.cn/api/monitor/usage/quota/limit",
                    "GET",
                    headers={
                        "Accept": "application/json",
                        "User-Agent": "quota-monitor-readonly",
                        "Authorization": auth_val,
                    },
                    timeout=15,
                )
            except Exception as e:
                last_err = f"ZCode 接口请求失败（{type(e).__name__}）"
                continue
            if status == 200 and isinstance(body, dict) and body.get("code") == 200:
                data = body.get("data") or {}
                if isinstance(data.get("limits"), list) and data["limits"]:
                    limits = data["limits"]
                    level_raw = str(data.get("level") or "").strip()
                    break
            elif isinstance(body, dict) and body.get("msg"):
                last_err = f"ZCode 接口返回：{_redact_text(str(body.get('msg')))[:40]}"
            else:
                last_err = f"ZCode 接口返回 HTTP {status}"
        if limits:
            break

    if not limits:
        return {"ok": False, "reason": last_err or "ZCode 额度接口未返回可用窗口"}

    zcode_plan_map = {
        "lite": "Lite",
        "pro": "Pro",
        "max": "Max",
        "team": "Team",
        "free": "Free",
        "enterprise": "Enterprise",
    }
    plan_label = zcode_plan_map.get(level_raw.lower())
    if not plan_label and level_raw:
        plan_label = level_raw.capitalize() if (level_raw.isascii() and level_raw.islower()) else level_raw

    windows: list[dict[str, Any]] = []
    # 若同一窗口同时存在多种限额类型，优先取 CREDIT_LIMIT
    prioritized = sorted(
        [x for x in limits if isinstance(x, dict)],
        key=lambda x: 0 if str(x.get("type") or "").upper() == "CREDIT_LIMIT" else 1,
    )
    seen_labels: set[str] = set()
    for item in prioritized:
        unit = item.get("unit")
        num = item.get("number")
        if unit == 3 and num == 5:
            label = "5 小时"
        elif unit == 6 and num == 1:
            label = "周额度"
        else:
            continue
        if label in seen_labels:
            continue
        seen_labels.add(label)

        usage_val = to_num(item.get("usage"))
        rem_val = to_num(item.get("remaining"))
        used_val = to_num(item.get("currentValue"))
        pct_used = to_num(item.get("percentage"))

        if usage_val and usage_val > 0 and rem_val is not None:
            rem_pct = round(max(0.0, min(100.0, rem_val / usage_val * 100.0)), 1)
            rem_text = f"剩余 {fmt_num(rem_val, 0)} / {fmt_num(usage_val, 0)}"
        elif pct_used is not None:
            rem_pct = round(max(0.0, min(100.0, 100.0 - pct_used)), 1)
            rem_text = f"剩余 {fmt_num(rem_pct)}%"
        else:
            continue

        reset_iso = to_iso(item.get("nextResetTime"))
        extra_parts: list[str] = []
        if used_val is not None:
            extra_parts.append(f"已用 {fmt_num(used_val, 0)}")
        if not reset_iso:
            extra_parts.append("接口未给重置时间")

        win: dict[str, Any] = {
            "label": label,
            "remaining": rem_pct,
            "remainingText": rem_text,
            "untilVerb": "重置",
            "extra": " · ".join(extra_parts) if extra_parts else "本机取数",
        }
        if reset_iso:
            win["resetAt"] = reset_iso
            win["notePrefix"] = f"约 {fmt_md_hm(reset_iso)} 重置"
        windows.append(win)

    if not windows:
        return {"ok": False, "reason": "ZCode 未匹配到 5 小时或周额度窗口"}

    out: dict[str, Any] = {
        "ok": True,
        "fetched": now_iso(),
        "windows": windows,
    }
    if plan_label:
        out["plan"] = plan_label
    return out


# =====================================================================
# 3. WorkBuddy
# =====================================================================
class _MBI(ctypes.Structure):
    _fields_ = [
        ("BaseAddress", ctypes.c_void_p),
        ("AllocationBase", ctypes.c_void_p),
        ("AllocationProtect", wintypes.DWORD),
        ("RegionSize", ctypes.c_size_t),
        ("State", wintypes.DWORD),
        ("Protect", wintypes.DWORD),
        ("Type", wintypes.DWORD),
    ]


class _PROCESSENTRY32W(ctypes.Structure):
    _fields_ = [
        ("dwSize", wintypes.DWORD),
        ("cntUsage", wintypes.DWORD),
        ("th32ProcessID", wintypes.DWORD),
        ("th32DefaultHeapID", ctypes.POINTER(ctypes.c_ulong)),
        ("th32ModuleID", wintypes.DWORD),
        ("cntThreads", wintypes.DWORD),
        ("th32ParentProcessID", wintypes.DWORD),
        ("pcPriClassBase", ctypes.c_long),
        ("dwFlags", wintypes.DWORD),
        ("szExeFile", wintypes.WCHAR * 260),
    ]


_WB_B64_RE = re.compile(rb"(?<![A-Za-z0-9+/])[A-Za-z0-9+/]{43}=(?![A-Za-z0-9+/])")


def _wb_lp(s: str) -> bytes:
    b = s.encode("utf-8")
    return len(b).to_bytes(4, "big") + b


def _wb_aad(key_id: str, suite: int, framing: str) -> bytes:
    magic = "WBEF1" if framing == "file" else "WBEV1"
    code = 1 if framing == "file" else 2
    return b"".join((
        b"WB-AAD\0",
        b"\x01",
        _wb_lp(magic),
        _wb_lp("sym-v1"),
        int(suite).to_bytes(4, "big"),
        _wb_lp(key_id),
        bytes([code]),
        b"\x00\x00",
    ))


def _wb_derive_key(secret: str) -> bytes:
    return hashlib.sha256(secret.encode("utf-8")).digest()


def _wb_key_id(key: bytes) -> str:
    return hashlib.sha256(key).hexdigest()[:16]


def _wb_open_envelope(key: bytes, value: Any, framing: str) -> bytes:
    if isinstance(value, dict):
        value = value.get("envelope") or ""
    env = json.loads(base64.b64decode(value).decode("utf-8"))
    kid = str(env.get("keyId") or "")
    expect = _wb_key_id(key)
    if kid and kid != expect:
        raise ValueError("keyId mismatch")
    return AESGCM(key).decrypt(
        base64.b64decode(env["nonce"]),
        base64.b64decode(env["ciphertext"]) + base64.b64decode(env["authTag"]),
        _wb_aad(kid or expect, int(env.get("suite") or 1), framing),
    )


def _wb_find_pids() -> list[int]:
    k32 = ctypes.WinDLL("kernel32", use_last_error=True)
    snap = k32.CreateToolhelp32Snapshot(0x00000002, 0)
    if snap == wintypes.HANDLE(-1).value:
        return []
    pe = _PROCESSENTRY32W()
    pe.dwSize = ctypes.sizeof(_PROCESSENTRY32W)
    pids: list[int] = []
    try:
        ok = k32.Process32FirstW(snap, ctypes.byref(pe))
        while ok:
            if pe.szExeFile.lower() in ("workbuddy.exe", "workbuddy-app.exe", "workbuddyai.exe", "workbuddyai-app.exe"):
                pids.append(int(pe.th32ProcessID))
            ok = k32.Process32NextW(snap, ctypes.byref(pe))
    finally:
        k32.CloseHandle(snap)
    return pids


def _wb_hunt_secret(pids: list[int], protector_id: str) -> str | None:
    k32 = ctypes.WinDLL("kernel32", use_last_error=True)
    OpenProcess = k32.OpenProcess
    OpenProcess.restype = wintypes.HANDLE
    VirtualQueryEx = k32.VirtualQueryEx
    VirtualQueryEx.restype = ctypes.c_size_t
    ReadProcessMemory = k32.ReadProcessMemory

    mbi = _MBI()
    for pid in pids:
        h = OpenProcess(0x0400 | 0x0010, False, pid)
        if not h:
            continue
        try:
            addr = 0
            while True:
                if not VirtualQueryEx(h, ctypes.c_void_p(addr), ctypes.byref(mbi), ctypes.sizeof(mbi)):
                    break
                base = mbi.BaseAddress or 0
                size = mbi.RegionSize or 0
                nxt = base + size
                if nxt <= addr:
                    break
                protect = mbi.Protect
                readable = (not (protect & 0x100)) and ((protect & 0xFF) != 0x01) and bool(protect & 0xEE)
                if mbi.State == 0x1000 and readable and 0 < size <= 64 * 1024 * 1024:
                    buf = (ctypes.c_char * size)()
                    readn = ctypes.c_size_t(0)
                    if ReadProcessMemory(h, ctypes.c_void_p(base), buf, size, ctypes.byref(readn)) and readn.value:
                        data = bytes(buf[: readn.value])
                        for m in _WB_B64_RE.finditer(data):
                            try:
                                sec = m.group(0).decode("ascii")
                            except Exception:
                                continue
                            if _wb_key_id(_wb_derive_key(sec)) == protector_id:
                                return sec
                addr = nxt
                if addr >= 0x7FFFFFFFFFFF:
                    break
        finally:
            k32.CloseHandle(h)
    return None


def _wb_extract_accounts(payload: Any) -> list[dict[str, Any]]:
    if not isinstance(payload, dict):
        return []
    data = payload.get("data") if "data" in payload else payload
    if isinstance(data, dict) and "Response" in data:
        data = data.get("Response") or {}
        if isinstance(data, dict) and "Data" in data:
            data = data["Data"]
    if isinstance(data, dict):
        accs = data.get("Accounts") or data.get("accounts") or []
        return accs if isinstance(accs, list) else []
    return []


def collect_workbuddy() -> dict[str, Any]:
    try:
        return _collect_workbuddy()
    except Exception as e:
        return {"ok": False, "reason": f"WorkBuddy 采集失败（{type(e).__name__}）"}


def _collect_workbuddy() -> dict[str, Any]:
    if AESGCM is None:
        return {"ok": False, "reason": "缺少 Python cryptography 依赖（pip install cryptography），无法解密本机凭据"}
    auth_path = Path(os.environ.get("LOCALAPPDATA", "")) / "CodeBuddyExtension" / "Data" / "Public" / "auth" / "workbuddy-desktop.info"
    keyblob_path = Path.home() / ".workbuddy" / "keyblob"
    if not auth_path.exists() or not keyblob_path.exists():
        return {"ok": False, "reason": "未找到 WorkBuddy 本机凭证文件"}

    try:
        pids = _wb_find_pids()
    except Exception as e:
        return {"ok": False, "reason": f"无法枚举 WorkBuddy 进程（{type(e).__name__}）"}
    if not pids:
        return {"ok": False, "reason": "WorkBuddy 未运行，暂无法读取本机登录态"}

    try:
        kb = json.loads(keyblob_path.read_text(encoding="utf-8"))
        info = json.loads(auth_path.read_text(encoding="utf-8"))
    except Exception:
        return {"ok": False, "reason": "读取 WorkBuddy 凭证文件失败"}

    slots = kb.get("slots") or []
    static = next((s for s in slots if isinstance(s, dict) and s.get("type") == "static-v1"), None)
    if not static or not static.get("protectorKeyId"):
        return {"ok": False, "reason": "WorkBuddy keyblob 缺少 static-v1 密钥槽"}

    try:
        secret = _wb_hunt_secret(pids, str(static["protectorKeyId"]))
    except Exception as e:
        return {"ok": False, "reason": f"无法从 WorkBuddy 进程恢复密钥（{type(e).__name__}）"}
    if not secret:
        return {"ok": False, "reason": "未从运行中的 WorkBuddy 进程恢复解密密钥"}

    protector_key = _wb_derive_key(secret)
    secret = ""
    data_key = None
    try:
        data_key = _wb_open_envelope(protector_key, static.get("wrapped"), "file")
    except Exception:
        data_key = None

    env = (info.get("auth") or {}).get("accessToken")
    if not env:
        return {"ok": False, "reason": "WorkBuddy auth.accessToken 为空"}

    token = None
    for k in (protector_key, data_key):
        if not k:
            continue
        try:
            token = _wb_open_envelope(k, env, "field").decode("utf-8")
            break
        except Exception:
            continue
    if not token:
        return {"ok": False, "reason": "WorkBuddy accessToken 解密失败"}

    bases = (
        "https://copilot.tencent.com",
        "https://www.workbuddy.cn",
        "https://www.codebuddy.cn",
    )
    headers = {
        "Authorization": f"Bearer {token}",
        "Content-Type": "application/json",
        "Accept": "application/json",
        "User-Agent": "Mozilla/5.0",
    }

    summary_data = None
    active_base = None
    last_http = 0
    for base in bases:
        try:
            st, body = http_request_json(f"{base}/billing/meter/get-user-resource-summary", "POST", headers, b"{}", timeout=15)
        except Exception:
            continue
        last_http = st
        if st == 200 and isinstance(body, dict) and (body.get("code") in (0, "0", None) or "data" in body or "Packages" in body):
            summary_data = body.get("data") if isinstance(body.get("data"), dict) else body
            active_base = base
            break

    if not summary_data or not active_base:
        if last_http in (401, 403):
            return {"ok": False, "reason": "WorkBuddy 登录态已过期"}
        return {"ok": False, "reason": "WorkBuddy 计费接口调用失败"}

    pkgs = summary_data.get("Packages") or []
    remain_sum = 0.0
    total_sum = 0.0
    used_sum = 0.0
    pkg_names: list[str] = []
    for p in pkgs:
        if not isinstance(p, dict):
            continue
        r = to_num(p.get("CycleRemainCapacity"))
        t = to_num(p.get("CycleTotalCapacity"))
        u = to_num(p.get("CycleUsedCapacity"))
        if r is not None:
            remain_sum += r
        if t is not None:
            total_sum += t
        if u is not None:
            used_sum += u
        pname = p.get("SubscriptionPackageName") or p.get("PackageName")
        if pname and pname not in pkg_names:
            pkg_names.append(str(pname))

    if total_sum <= 0:
        return {"ok": False, "reason": "WorkBuddy 未返回有效积分总额"}

    # 查询包到期时间，取剩余额度 > 0 的最早未来到期时间
    now_dt = datetime.now(LOCAL_TZ)
    end_dt = now_dt + timedelta(days=365 * 101)
    earliest_dt: datetime | None = None
    earliest_iso: str | None = None

    queries: list[tuple[str, dict[str, Any]]] = [
        (
            "/billing/meter/get-user-resource",
            {
                "PageNumber": 1,
                "PageSize": 100,
                "ProductCode": "p_tcaca",
                "Status": [0, 3],
                "PackageEndTimeRangeBegin": now_dt.strftime("%Y-%m-%d %H:%M:%S"),
                "PackageEndTimeRangeEnd": end_dt.strftime("%Y-%m-%d %H:%M:%S"),
            },
        ),
        ("/billing/meter/get-user-resource-free-packages", {"PageNumber": 1, "PageSize": 100, "Status": [0, 3]}),
    ]
    if summary_data.get("IsPaidUser"):
        queries.append(("/billing/meter/get-user-resource-paid-packages", {"PageNumber": 1, "PageSize": 100, "Status": [0, 3]}))

    for path, qbody in queries:
        try:
            st2, body2 = http_request_json(active_base + path, "POST", headers, json.dumps(qbody).encode("utf-8"), timeout=15)
        except Exception:
            continue
        if st2 != 200 or not body2:
            continue
        for acc in _wb_extract_accounts(body2):
            acc_rem = to_num(acc.get("CycleCapacityRemainPrecise", acc.get("CycleCapacityRemain", acc.get("CycleRemainCapacity"))))
            if acc_rem is not None and acc_rem <= 0:
                continue
            cand_iso = to_iso(acc.get("DeductionEndTime")) or to_iso(acc.get("CycleEndTime"))
            if not cand_iso:
                continue
            try:
                cdt = datetime.fromisoformat(cand_iso)
                if cdt > now_dt and (earliest_dt is None or cdt < earliest_dt):
                    earliest_dt = cdt
                    earliest_iso = cand_iso
            except Exception:
                continue

    rem_pct = round(max(0.0, min(100.0, remain_sum / total_sum * 100.0)), 1)
    sub_name = str(summary_data.get("SubscriptionPackageName") or (pkg_names[0] if pkg_names else "")).strip()
    if not sub_name:
        sub_name = "付费版" if summary_data.get("IsPaidUser") else "体验版"
    extra = f"已用 {fmt_num(used_sum, 2)}"

    remain_str = str(int(round(remain_sum)))
    total_str = str(int(round(total_sum)))
    note = f"总额 {total_str} 积分 · 已用 {fmt_num(used_sum, 2)} · 剩 {fmt_num(rem_pct)}%"
    if earliest_iso:
        note += f" · 最近一笔 {fmt_md_hm(earliest_iso)} 到期"

    out: dict[str, Any] = {
        "ok": True,
        "fetched": now_iso(),
        "balanceText": f"{remain_str}积分",
        "balanceHtml": f"余额 <b>{remain_str} 积分</b>",
        "miniLabel": f"余额 {remain_str} 积分",
        "note": note,
    }
    if sub_name:
        out["plan"] = sub_name
    return out


# =====================================================================
# 4. 豆包（Doubao）
# =====================================================================
class _DATA_BLOB(ctypes.Structure):
    _fields_ = [("cbData", wintypes.DWORD), ("pbData", ctypes.POINTER(ctypes.c_char))]


def _dpapi_decrypt(encrypted: bytes) -> bytes:
    crypt32 = ctypes.windll.crypt32
    kernel32 = ctypes.windll.kernel32
    buf = ctypes.create_string_buffer(encrypted, len(encrypted))
    blob_in = _DATA_BLOB(len(encrypted), buf)
    blob_out = _DATA_BLOB()
    ok = crypt32.CryptUnprotectData(ctypes.byref(blob_in), None, None, None, None, 0, ctypes.byref(blob_out))
    if not ok:
        raise OSError(f"CryptUnprotectData failed: {ctypes.GetLastError()}")
    try:
        return ctypes.string_at(blob_out.pbData, blob_out.cbData)
    finally:
        kernel32.LocalFree(blob_out.pbData)


def _doubao_decrypt_cookie(enc: bytes, key: bytes) -> str:
    if not enc:
        return ""
    if enc[:3] in (b"v10", b"v11", b"v20"):
        payload = enc[3:]
        nonce, rest = payload[:12], payload[12:]
        val = AESGCM(key).decrypt(nonce, rest, None)
    else:
        try:
            val = _dpapi_decrypt(enc)
        except Exception:
            val = enc
    try:
        return val.decode("utf-8", errors="strict")
    except UnicodeDecodeError:
        if len(val) > 32:
            return val[32:].decode("utf-8")
        return val.decode("latin-1")


def _doubao_is_host(host: str) -> bool:
    h = (host or "").lstrip(".").lower()
    return (
        h == "doubao.com"
        or h.endswith(".doubao.com")
        or h in {"snssdk.com", "bytedance.com", "mssdk.bytedance.com"}
        or h.endswith(".snssdk.com")
        or h.endswith(".bytedance.com")
    )


def _doubao_walk_windows(obj: Any, acc: list[dict[str, Any]], seen: set[int]) -> None:
    if isinstance(obj, dict):
        keys = set(obj.keys())
        if {"total_amount", "used_amount"} <= keys or {"total", "used"} <= keys or "used_percent" in keys or "used_pct" in keys or "window_type" in keys:
            if id(obj) not in seen:
                seen.add(id(obj))
                acc.append(obj)
        for v in obj.values():
            _doubao_walk_windows(v, acc, seen)
    elif isinstance(obj, list):
        for it in obj:
            _doubao_walk_windows(it, acc, seen)


def collect_doubao() -> dict[str, Any]:
    if AESGCM is None:
        return {"ok": False, "reason": "缺少 Python cryptography 依赖（pip install cryptography），无法解密本机凭据"}
    local_state = Path(os.environ.get("LOCALAPPDATA", "")) / "Doubao" / "User Data" / "Local State"
    cookies_src = Path(os.environ.get("LOCALAPPDATA", "")) / "Doubao" / "User Data" / "Default" / "Network" / "Cookies"
    if not local_state.exists() or not cookies_src.exists():
        return {"ok": False, "reason": "未找到豆包桌面端本地 Cookie/密钥文件"}

    try:
        state = json.loads(local_state.read_text(encoding="utf-8"))
        b64 = (state.get("os_crypt") or {}).get("encrypted_key")
        if not b64:
            return {"ok": False, "reason": "豆包 Local State 缺少加密密钥"}
        raw = base64.b64decode(b64)
        if raw.startswith(b"DPAPI") or raw.startswith(b"APPB"):
            master_key = _dpapi_decrypt(raw[5:])
        else:
            master_key = _dpapi_decrypt(raw)
    except Exception:
        return {"ok": False, "reason": "解密豆包 Cookie 主密钥失败"}

    fd, tmp_cookie = tempfile.mkstemp(prefix="qm_doubao_", suffix=".db")
    os.close(fd)
    cookie_map: dict[str, str] = {}
    try:
        shutil.copy2(cookies_src, tmp_cookie)
        con = sqlite3.connect(f"file:{tmp_cookie}?mode=ro", uri=True)
        try:
            con.row_factory = sqlite3.Row
            rows = con.execute("select host_key, name, encrypted_value from cookies").fetchall()
        finally:
            con.close()

        for r in rows:
            if not _doubao_is_host(r["host_key"]):
                continue
            enc = r["encrypted_value"]
            if isinstance(enc, memoryview):
                enc = enc.tobytes()
            try:
                cookie_map[r["name"]] = _doubao_decrypt_cookie(enc, master_key)
            except Exception:
                continue
    except Exception:
        return {"ok": False, "reason": "读取豆包本地 Cookies 失败"}
    finally:
        try:
            if os.path.exists(tmp_cookie):
                os.remove(tmp_cookie)
        except Exception:
            pass

    if not cookie_map:
        return {"ok": False, "reason": "豆包未登录（无可用 Cookie）"}

    csrf = cookie_map.get("passport_csrf_token") or cookie_map.get("passport_csrf_token_default") or ""
    cookie_header = "; ".join(f"{k}={v}" for k, v in cookie_map.items())
    headers = {
        "User-Agent": UA_BROWSER,
        "Accept": "application/json, text/plain, */*",
        "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8",
        "Content-Type": "application/json",
        "Origin": "https://www.doubao.com",
        "Referer": "https://www.doubao.com/",
        "Cookie": cookie_header,
    }
    if csrf:
        headers["x-csrf-token"] = csrf
        headers["X-Csrf-Token"] = csrf

    url = "https://www.doubao.com/alice/commerce/sale/subscription/quota/summary/"
    raw_windows: list[dict[str, Any]] = []
    resp_data: dict[str, Any] | None = None
    last_status = 0
    timed_out = False
    for body_bytes in (b"{}", b'{"need_expiry":true}', b'{"with_expiry":true}'):
        try:
            st, data = http_request_json(url, "POST", headers, body_bytes, timeout=15)
        except Exception as e:
            if _is_timeout(e):
                timed_out = True
            continue
        last_status = st
        if st == 200 and isinstance(data, dict):
            _doubao_walk_windows(data, raw_windows, set())
            if raw_windows:
                resp_data = data
                break

    if not raw_windows:
        if last_status in (401, 403):
            return {"ok": False, "reason": "豆包登录态已过期，请重新登录桌面端"}
        if timed_out and last_status == 0:
            return {"ok": False, "reason": "豆包接口请求超时"}
        return {"ok": False, "reason": f"豆包接口未返回额度窗口（HTTP {last_status}）"}

    windows: list[dict[str, Any]] = []
    for w in raw_windows:
        total = to_num(w.get("total_amount", w.get("total")))
        used = to_num(w.get("used_amount", w.get("used")))
        rem_amt = to_num(w.get("remain_amount", w.get("remaining", w.get("left_amount"))))
        if rem_amt is None and total is not None and used is not None:
            rem_amt = total - used
        pct_used = to_num(w.get("used_percent", w.get("used_pct")))

        if total and total > 0 and rem_amt is not None:
            rem_pct = round(max(0.0, min(100.0, rem_amt / total * 100.0)), 1)
            used_pct = round(max(0.0, min(100.0, 100.0 - rem_pct)), 1)
            rem_text = f"剩余 {fmt_num(rem_amt)} / {fmt_num(total)}"
        elif pct_used is not None:
            used_pct = round(max(0.0, min(100.0, pct_used)), 1)
            rem_pct = round(max(0.0, min(100.0, 100.0 - used_pct)), 1)
            rem_text = f"剩余 {fmt_num(rem_pct)}%"
        else:
            continue

        raw_name = str(
            w.get("window_name")
            or w.get("display_name")
            or w.get("quota_name")
            or w.get("title")
            or w.get("name")
            or w.get("window_type")
            or ""
        ).strip()
        if not raw_name or re.search(r"gift|activity|free|bonus|promo", raw_name, re.I) or re.fullmatch(r"[A-Za-z0-9_-]+", raw_name):
            label = "活动赠送"
        else:
            label = raw_name

        expire_iso = to_iso(w.get("expire_at") or w.get("expire_time") or w.get("expired_at") or w.get("expiry"))
        reset_iso = to_iso(w.get("reset_at") or w.get("reset_time") or w.get("next_reset_time"))
        win: dict[str, Any] = {
            "label": label,
            "remaining": rem_pct,
            "remainingText": rem_text,
            "untilVerb": "到期" if expire_iso or not reset_iso else "重置",
            "extra": f"已用 {fmt_num(used_pct)}%",
        }
        if expire_iso:
            win["resetAt"] = expire_iso
            win["notePrefix"] = f"到期 {fmt_md_hm(expire_iso)}"
        elif reset_iso:
            win["resetAt"] = reset_iso
            win["notePrefix"] = f"重置 {fmt_md_hm(reset_iso)}"
        windows.append(win)

    if not windows:
        return {"ok": False, "reason": "豆包返回数据缺少可用比例"}

    plan = ""
    if isinstance(resp_data, dict):
        payload_data = resp_data.get("data") if isinstance(resp_data.get("data"), dict) else resp_data
        cur_sub = payload_data.get("current_subscription") if isinstance(payload_data, dict) else None
        disp = cur_sub.get("display") if isinstance(cur_sub, dict) else None
        plan = str((disp or {}).get("short_name") or (disp or {}).get("product_name") or "").strip()

    out: dict[str, Any] = {
        "ok": True,
        "fetched": now_iso(),
        "windows": windows,
    }
    if plan:
        out["plan"] = plan
    return out


# =====================================================================
# 5. DeepSeek Harness
# =====================================================================
def _parse_dsh_credentials(yaml_path: Path) -> tuple[str | None, str | None]:
    text = yaml_path.read_text(encoding="utf-8")
    platform_token = None
    api_key = None

    # 定位 records -> deepseek-account-platform/default -> payload -> token
    m_block = re.search(r"deepseek-account-platform/default:\s*\r?\n((?:[ \t]+.*\r?\n?)*)", text)
    if m_block:
        m_tok = re.search(r"^\s+token:\s*['\"]?([^'\"\r\n#]+)['\"]?", m_block.group(1), re.M)
        if m_tok:
            platform_token = m_tok.group(1).strip()

    m_key = re.search(r"^\s+DEEPSEEK_API_KEY:\s*['\"]?([^'\"\r\n#]+)['\"]?", text, re.M)
    if m_key:
        api_key = m_key.group(1).strip()

    return platform_token, api_key


def _pick_wallet(items: Any, prefer_currency: str = "CNY") -> dict[str, Any] | None:
    if not isinstance(items, list) or not items:
        return None
    for it in items:
        if isinstance(it, dict) and str(it.get("currency", "")).upper() == prefer_currency:
            return it
    return items[0] if isinstance(items[0], dict) else None


def collect_deepseek() -> dict[str, Any]:
    cred_path = Path.home() / ".dsh" / ".credentials.yaml"
    if not cred_path.exists():
        return {"ok": False, "reason": "未找到 .dsh/.credentials.yaml"}

    try:
        platform_token, api_key = _parse_dsh_credentials(cred_path)
    except Exception:
        return {"ok": False, "reason": "解析 DeepSeek Harness 凭证失败"}

    if platform_token:
        try:
            st, body = http_request_json(
                "https://platform.deepseek.com/api/v0/users/get_user_summary",
                "GET",
                headers={
                    "x-dsh-auth-token": platform_token,
                    "Accept": "application/json",
                    "User-Agent": "quota-monitor-readonly",
                },
                timeout=15,
            )
            if st == 200 and isinstance(body, dict) and body.get("code") == 0:
                data_obj = body.get("data") or {}
                if data_obj.get("biz_code") == 0 and isinstance(data_obj.get("biz_data"), dict):
                    biz = data_obj["biz_data"]
                    nw = _pick_wallet(biz.get("normal_wallets"))
                    bw = _pick_wallet(biz.get("bonus_wallets"), str((nw or {}).get("currency") or "CNY"))
                    tc = _pick_wallet(biz.get("total_costs"), str((nw or {}).get("currency") or "CNY"))
                    currency = str((nw or bw or tc or {}).get("currency") or "CNY").upper()
                    unit = " 元" if currency == "CNY" else f" {currency}"
                    normal_val = to_num((nw or {}).get("balance")) or 0.0
                    bonus_val = to_num((bw or {}).get("balance")) or 0.0
                    total_val = normal_val + bonus_val
                    cost_val = to_num((tc or {}).get("amount"))
                    bal_str = fmt_money(total_val)
                    normal_str = fmt_money(normal_val)
                    bonus_str = fmt_money(bonus_val)
                    cost_part = f" · 累计消耗 {fmt_money(cost_val)}{unit}" if cost_val is not None else ""
                    if bonus_val >= 0.005:
                        note_head = f"普通 {normal_str}{unit} · 赠送 {bonus_str}{unit}"
                    else:
                        note_head = f"赠送 {bonus_str}{unit}"
                    return {
                        "ok": True,
                        "fetched": now_iso(),
                        "plan": "按量",
                        "balanceText": f"{bal_str}{unit}".replace(" ", ""),
                        "balanceHtml": f"余额 <b>{bal_str}{unit}</b>",
                        "note": f"{note_head}{cost_part} · 接口无重置时间",
                        "miniLabel": f"余额 {bal_str}{unit}",
                    }
        except Exception:
            pass

    if api_key:
        try:
            st, body = http_request_json(
                "https://api.deepseek.com/user/balance",
                "GET",
                headers={
                    "Authorization": f"Bearer {api_key}",
                    "Accept": "application/json",
                    "User-Agent": "quota-monitor-readonly",
                },
                timeout=15,
            )
            if st == 200 and isinstance(body, dict) and isinstance(body.get("balance_infos"), list):
                info = _pick_wallet(body["balance_infos"])
                if info:
                    currency = str(info.get("currency") or "CNY").upper()
                    unit = " 元" if currency == "CNY" else f" {currency}"
                    total_val = to_num(info.get("total_balance")) or 0.0
                    granted_val = to_num(info.get("granted_balance")) or 0.0
                    bal_str = fmt_money(total_val)
                    bonus_str = fmt_money(granted_val)
                    return {
                        "ok": True,
                        "fetched": now_iso(),
                        "plan": "按量",
                        "balanceText": f"{bal_str}{unit}".replace(" ", ""),
                        "balanceHtml": f"余额 <b>{bal_str}{unit}</b>",
                        "note": f"赠送 {bonus_str}{unit} · OpenAPI 余额接口（不含累计消耗）",
                        "miniLabel": f"余额 {bal_str}{unit}",
                    }
        except Exception:
            pass

    return {"ok": False, "reason": "DeepSeek 平台与 OpenAPI 余额接口均未能取数（令牌可能已过期）"}


def _win_long_path(path: Path | str) -> str:
    s = str(path)
    if os.name == "nt":
        abs_s = os.path.abspath(s)
        if not abs_s.startswith("\\\\?\\") and len(abs_s) >= 240:
            return "\\\\?\\" + abs_s
        return abs_s
    return s


# =====================================================================
# 6. Grok Bot（明文缓存）
# =====================================================================
def collect_grok() -> dict[str, Any]:
    cache_dir = Path(os.environ.get("APPDATA", "")) / "Grok Bot" / "sand-client-persistence"
    if not cache_dir.exists():
        return {"ok": False, "reason": "未找到 Grok Bot 缓存目录"}

    dir_long = _win_long_path(cache_dir)
    try:
        names = os.listdir(dir_long)
    except OSError:
        return {"ok": False, "reason": "读取 Grok Bot 缓存目录失败"}

    candidates: list[tuple[float, str, str]] = []
    for name in names:
        low = name.lower()
        full = os.path.join(dir_long, name)
        if low.endswith(".kblob"):
            try:
                st = os.stat(full)
                with open(full, "r", encoding="utf-8", errors="ignore") as f:
                    first_line = f.readline()
                    rest = f.read()
                try:
                    key = json.loads(first_line)
                except Exception:
                    key = first_line.strip().strip('"')
                if isinstance(key, str) and key.endswith(".weekly-usage.cache"):
                    candidates.append((st.st_mtime, "kblob", rest))
            except Exception:
                continue
        elif low.endswith(".blob"):
            stem = os.path.splitext(name)[0].upper()
            pad = (-len(stem)) % 8
            if pad:
                stem += "=" * pad
            try:
                decoded = base64.b32decode(stem, casefold=True).decode("utf-8", errors="ignore")
                if decoded.endswith(".weekly-usage.cache"):
                    st = os.stat(full)
                    candidates.append((st.st_mtime, "blob", full))
            except Exception:
                continue

    if not candidates:
        return {"ok": False, "reason": "未找到 Grok Bot 周额度缓存文件"}

    latest_mtime, kind, payload_or_path = max(candidates, key=lambda x: x[0])
    try:
        if kind == "kblob":
            raw_json = payload_or_path
        else:
            with open(payload_or_path, "r", encoding="utf-8") as f:
                raw_json = f.read()
        data = json.loads(raw_json)
        val = data.get("value") or {}
        if val.get("kind") != "present":
            return {"ok": False, "reason": "Grok Bot 缓存当前无有效读数"}
        reading = val.get("reading") or {}
        usage = reading.get("usage") or {}
    except Exception:
        return {"ok": False, "reason": "解析 Grok Bot 缓存失败"}

    used_raw = to_num(usage.get("percentUsed"))
    if used_raw is None:
        return {"ok": False, "reason": "Grok Bot 缓存缺少 percentUsed"}

    used = round(max(0.0, min(100.0, used_raw)), 1)
    rem = round(max(0.0, min(100.0, 100.0 - used)), 1)
    reset_iso = to_iso(usage.get("nextResetMs"))
    read_iso = to_iso(reading.get("readAtMs")) or datetime.fromtimestamp(latest_mtime, tz=LOCAL_TZ).isoformat(timespec="seconds")
    unified = str(usage.get("unifiedPlanName") or "").strip()
    label = str(usage.get("grokPlanLabel") or "").strip()
    if (not unified or unified.lower() == "free") and label and label.lower() != "free":
        plan = label
    else:
        plan = unified or label
    prepaid = (to_num(usage.get("prepaidBalanceCents")) or 0.0) / 100.0

    extra = f"本周已用 {fmt_num(used)}%"
    if prepaid > 0:
        extra += f" · 额外 ${fmt_num(prepaid, 2)}"
    week_win: dict[str, Any] = {
        "label": "周额度",
        "remaining": rem,
        "remainingText": f"剩余 {fmt_num(rem)}%",
        "untilVerb": "重置",
        "extra": extra,
    }
    if reset_iso:
        week_win["resetAt"] = reset_iso
        week_win["notePrefix"] = f"{fmt_md_hm(reset_iso)} 重置"

    out: dict[str, Any] = {
        "ok": True,
        "fetched": read_iso,
        "windows": [week_win],
    }
    if plan:
        out["plan"] = plan
    return out


def _extract_path(obj: Any, path_expr: str) -> Any:
    if not path_expr:
        return None
    cur = obj
    for part in str(path_expr).split("."):
        part = part.strip()
        if not part:
            continue
        if isinstance(cur, dict):
            if part in cur:
                cur = cur[part]
            else:
                return None
        elif isinstance(cur, list) and part.isdigit():
            idx = int(part)
            if 0 <= idx < len(cur):
                cur = cur[idx]
            else:
                return None
        else:
            return None
    return cur


def collect_custom_http(cfg: dict[str, Any]) -> dict[str, Any]:
    url = str(cfg.get("url") or "").strip()
    if not url:
        return {"ok": False, "reason": "自定义 HTTP 源缺少 url"}
    method = str(cfg.get("method") or "GET").strip().upper()
    if method not in ("GET", "POST"):
        method = "GET"

    headers: dict[str, str] = {
        "Accept": "application/json",
        "User-Agent": "quota-monitor-readonly",
    }
    auth_env = str(cfg.get("authEnv") or "").strip()
    if auth_env:
        secret = os.environ.get(auth_env, "")
        if not secret:
            return {"ok": False, "reason": f"未设置环境变量 {auth_env}"}
        auth_header = str(cfg.get("authHeader") or "Authorization").strip() or "Authorization"
        auth_prefix = cfg.get("authPrefix")
        if auth_prefix is None:
            auth_prefix = "Bearer "
        headers[auth_header] = f"{auth_prefix}{secret}"

    body_bytes: bytes | None = None
    if method == "POST":
        headers["Content-Type"] = "application/json"
        raw_body = cfg.get("body")
        if isinstance(raw_body, (dict, list)):
            body_bytes = json.dumps(raw_body, ensure_ascii=False).encode("utf-8")
        elif isinstance(raw_body, str) and raw_body.strip():
            body_bytes = raw_body.encode("utf-8")
        else:
            body_bytes = b"{}"

    try:
        st, body = http_request_json(url, method, headers, body_bytes, timeout=15)
    except Exception as e:
        return {"ok": False, "reason": f"接口请求失败（{type(e).__name__}）"}

    if st in (401, 403):
        return {"ok": False, "reason": f"鉴权失败（HTTP {st}）"}
    if st < 200 or st >= 300 or body is None:
        return {"ok": False, "reason": f"接口返回异常（HTTP {st}）"}

    val = to_num(_extract_path(body, str(cfg.get("valuePath") or "")))
    used_val = to_num(_extract_path(body, str(cfg.get("usedPath") or "")))
    total_val = to_num(_extract_path(body, str(cfg.get("totalPath") or "")))

    if val is None and total_val is not None and used_val is not None:
        val = max(0.0, total_val - used_val)
    if val is None:
        return {"ok": False, "reason": "未从接口返回提取到有效数值"}

    plan_val = ""
    if cfg.get("planPath"):
        raw_p = _extract_path(body, str(cfg.get("planPath") or ""))
        if raw_p is not None:
            plan_val = str(raw_p).strip()
    if not plan_val and cfg.get("plan"):
        plan_val = str(cfg.get("plan") or "").strip()

    mode = str(cfg.get("displayMode") or "balance").strip().lower()
    unit = str(cfg.get("unit") or ("元" if mode == "balance" else "%")).strip()
    if mode == "balance":
        bal_str = fmt_money(val)
        unit_disp = (" " + unit) if unit and unit != "元" else unit
        extra_parts: list[str] = []
        if total_val is not None:
            extra_parts.append(f"总额 {fmt_money(total_val)}{unit_disp}")
        if used_val is not None:
            extra_parts.append(f"已用 {fmt_money(used_val)}{unit_disp}")
        note_cfg = str(cfg.get("note") or "").strip()
        if note_cfg:
            extra_parts.append(note_cfg)
        out: dict[str, Any] = {
            "ok": True,
            "fetched": now_iso(),
            "balanceText": f"{bal_str}{unit}".replace(" ", ""),
            "balanceHtml": f"余额 <b>{bal_str}{unit_disp}</b>",
            "note": " · ".join(extra_parts) if extra_parts else "自定义 HTTP 接口取数",
            "miniLabel": f"余额 {bal_str}{unit_disp}",
        }
        if plan_val:
            out["plan"] = plan_val
        return out

    if total_val and total_val > 0:
        rem_pct = round(max(0.0, min(100.0, val / total_val * 100.0)), 1)
        rem_text = f"剩余 {fmt_num(val)} / {fmt_num(total_val)}"
    else:
        rem_pct = round(max(0.0, min(100.0, val)), 1)
        rem_text = f"剩余 {fmt_num(rem_pct)}%"
    extra = f"已用 {fmt_num(used_val)}" if used_val is not None else (str(cfg.get("note") or "").strip() or "自定义 HTTP 取数")
    out = {
        "ok": True,
        "fetched": now_iso(),
        "windows": [{
            "label": "账户",
            "remaining": rem_pct,
            "remainingText": rem_text,
            "extra": extra,
        }],
    }
    if plan_val:
        out["plan"] = plan_val
    return out


def collect_custom_command(cfg: dict[str, Any]) -> dict[str, Any]:
    cmd = str(cfg.get("command") or "").strip()
    if not cmd:
        return {"ok": False, "reason": "自定义命令源缺少 command"}
    try:
        proc = subprocess.run(
            cmd,
            shell=True,
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=20,
            cwd=str(Path(__file__).resolve().parent),
        )
    except subprocess.TimeoutExpired:
        return {"ok": False, "reason": "自定义命令执行超时"}
    except Exception as e:
        return {"ok": False, "reason": f"自定义命令启动失败（{type(e).__name__}）"}

    if proc.returncode != 0 or not (proc.stdout or "").strip():
        return {"ok": False, "reason": f"自定义命令返回异常（退出码 {proc.returncode}）"}

    try:
        parsed = json.loads(proc.stdout.strip())
    except Exception:
        return {"ok": False, "reason": "自定义命令输出不是合法 JSON"}
    if not isinstance(parsed, dict):
        return {"ok": False, "reason": "自定义命令返回格式须为 JSON 对象"}
    parsed = _scrub_payload(parsed)
    if not isinstance(parsed, dict):
        return {"ok": False, "reason": "自定义命令返回格式须为 JSON 对象"}
    if "ok" not in parsed:
        parsed["ok"] = True
    if parsed.get("ok") and not parsed.get("fetched"):
        parsed["fetched"] = now_iso()
    return parsed


def load_monitor_config() -> list[dict[str, Any]]:
    script_dir = Path(__file__).resolve().parent
    app_root = script_dir.parent if script_dir.name.lower() == "collect" else script_dir
    settings_path = app_root / "config" / "settings.json"
    example_path = app_root / "config" / "settings.example.json"
    cfg_path = app_root / "config" / "monitors.json"
    default_ids = ["chatgpt", "zcode", "workbuddy", "doubao", "deepseek", "grok"]
    target_path = settings_path if settings_path.exists() else (example_path if example_path.exists() else cfg_path)
    if not target_path.exists():
        return [{"id": sid, "kind": "builtin", "enabled": True} for sid in default_ids]
    try:
        data = json.loads(target_path.read_text(encoding="utf-8"))
    except Exception:
        return []
    if not isinstance(data, dict):
        return []
    if target_path in (settings_path, example_path) and isinstance(data.get("quota"), dict):
        data = data["quota"]
    items = data.get("sources")
    if not isinstance(items, list):
        return []
    return [x for x in items if isinstance(x, dict) and x.get("id")]


def main() -> int:
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")

    parser = argparse.ArgumentParser(add_help=False)
    parser.add_argument("--only", default="")
    args, _ = parser.parse_known_args()
    only_set = {x.strip() for x in args.only.split(",") if x.strip()}

    builtins = {
        "chatgpt": collect_chatgpt,
        "zcode": collect_zcode,
        "workbuddy": collect_workbuddy,
        "doubao": collect_doubao,
        "deepseek": collect_deepseek,
        "grok": collect_grok,
    }

    tasks: dict[str, Any] = {}
    for entry in load_monitor_config():
        sid = str(entry.get("id") or "").strip()
        if not sid or sid == "ag":
            continue
        if only_set and sid not in only_set:
            continue
        if entry.get("enabled", True) is False:
            continue
        kind = str(entry.get("kind") or "builtin").strip().lower()
        if kind == "builtin" and sid in builtins:
            tasks[sid] = builtins[sid]
        elif kind == "http_json":
            tasks[sid] = (lambda c=entry: collect_custom_http(c))
        elif kind == "command":
            tasks[sid] = (lambda c=entry: collect_custom_command(c))

    results: dict[str, Any] = {}
    if tasks:
        with ThreadPoolExecutor(max_workers=min(8, len(tasks))) as pool:
            futs = {name: pool.submit(fn) for name, fn in tasks.items()}
            for name, fut in futs.items():
                try:
                    results[name] = fut.result(timeout=28)
                except Exception as e:
                    results[name] = {"ok": False, "reason": f"采集异常（{type(e).__name__}）"}

    print(json.dumps({"sources": results}, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
