# -*- coding: utf-8 -*-
"""
开源隐私与安全门禁静态检查：
1. 确保本机敏感文件（config/settings.json、ui/proc/names.local.js 等）未被 Git 跟踪；
2. 确保开源模板与声明文件（settings.example.json、names.local.example.js、LICENSE、requirements.txt）均在跟踪清单内；
3. 扫描全部 git ls-files 跟踪文本文件，拦截真实 SID、个人用户路径、密钥、邮箱、私有项目名与内部代号。
"""
from __future__ import annotations

import getpass
import re
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent

FORBIDDEN_TRACKED_PREFIXES = ("data/", "collect/data/")

FORBIDDEN_TRACKED = {
    "config/settings.json",
    "config/proc.settings.json",
    "config/quota.monitors.json",
    "ui/proc/names.local.js",
    "tests/public_safe.local.txt",
}

REQUIRED_TRACKED = {
    "LICENSE",
    "README.md",
    "VERSION",
    "requirements.txt",
    "config/settings.example.json",
    "ui/proc/names.local.example.js",
    "tests/public_safe.local.example.txt",
    "tests/verify_public_safe.py",
}

BINARY_EXTS = {".dll", ".exe", ".png", ".ico", ".pyc", ".jpg", ".jpeg", ".webp"}

SELF_SKIP = {"tests/verify_public_safe.py", "tests/public_safe.local.example.txt"}

PATTERNS: list[tuple[str, re.Pattern[str]]] = [
    ("真实 Windows SID", re.compile(r"S-1-5-21-(?!0{8,10}\b)\d+")),
    ("OpenAI/API Key", re.compile(r"\bsk-[A-Za-z0-9_-]{12,}")),
    ("GitHub Token", re.compile(r"\b(?:ghp|gho|ghu|ghs)_[A-Za-z0-9]{10,}")),
    ("Bearer Token", re.compile(r"Bearer\s+[A-Za-z0-9._\-]{12,}", re.I)),
    ("AWS AccessKey", re.compile(r"\bAKIA[0-9A-Z]{16}\b")),
    ("本机用户目录硬编码", re.compile(r"(?:Users\\admin|C:\\Users\\(?!demo\b|你的用户名\b|<user>\b)[A-Za-z0-9._-]+)", re.I)),
    ("个人常用邮箱", re.compile(r"[A-Za-z0-9._%+-]+@(?:gmail|qq|163|126|outlook)\.[A-Za-z.]+", re.I)),
    ("内部历史/调试痕迹", re.compile(r"(?:SWE\d|来源备份|/workspace/monitor-merge)", re.I)),
    (
        "未脱敏个人项目或代理",
        re.compile(
            r"(?:copycreator|copy-creator|剪贴中枢|shared_knowledge|共享知识服务|CokeCloud|update_wiring_moc|run_workbench|文本重组工作台|codex-quota-continuation)",
            re.I,
        ),
    ),
]


def load_local_keywords() -> list[str]:
    kw_path = ROOT / "tests" / "public_safe.local.txt"
    if not kw_path.exists():
        return []
    words: list[str] = []
    for line in kw_path.read_text(encoding="utf-8", errors="ignore").splitlines():
        s = line.strip()
        if not s or s.startswith("#"):
            continue
        words.append(s)
    return words


def git_tracked_files() -> list[str]:
    proc = subprocess.run(
        ["git", "-C", str(ROOT), "-c", "core.quotepath=false", "ls-files"],
        capture_output=True,
        text=True,
        encoding="utf-8",
        check=True,
    )
    return [line.strip() for line in proc.stdout.splitlines() if line.strip()]


def main() -> int:
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")

    tracked = git_tracked_files()
    tracked_set = set(tracked)
    errors: list[str] = []

    leaked = sorted(
        (tracked_set & FORBIDDEN_TRACKED)
        | {rel for rel in tracked if any(rel.startswith(pfx) for pfx in FORBIDDEN_TRACKED_PREFIXES)}
    )
    if leaked:
        errors.append(f"禁止入库的本地文件仍在 Git 跟踪中: {', '.join(leaked)}")

    missing = sorted(REQUIRED_TRACKED - tracked_set)
    if missing:
        errors.append(f"缺少必要的开源文件或尚未 git add: {', '.join(missing)}")

    local_kws = load_local_keywords()
    user_name = getpass.getuser().strip()
    user_re = (
        re.compile(rf"Users\\{re.escape(user_name)}\b", re.I)
        if user_name and user_name.lower() not in {"demo", "runner", "runneradmin"}
        else None
    )

    for rel in tracked:
        if rel in SELF_SKIP:
            continue
        p = ROOT / rel
        if not p.is_file() or p.suffix.lower() in BINARY_EXTS:
            continue
        try:
            text = p.read_text(encoding="utf-8")
        except UnicodeDecodeError:
            continue
        for lineno, line in enumerate(text.splitlines(), 1):
            for label, pat in PATTERNS:
                if pat.search(line):
                    errors.append(f"{rel}:{lineno} 命中[{label}]: {line.strip()[:120]}")
            if user_re and user_re.search(line):
                errors.append(f"{rel}:{lineno} 命中当前登录用户名路径: {line.strip()[:120]}")
            low = line.lower()
            for kw in local_kws:
                if kw.lower() in low:
                    errors.append(f"{rel}:{lineno} 命中本地词表({kw}): {line.strip()[:120]}")

    if errors:
        print("PUBLIC_SAFE_FAILED")
        for err in errors:
            print(" -", err)
        return 1

    print(f"PUBLIC_SAFE_OK (checked {len(tracked)} tracked files)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
