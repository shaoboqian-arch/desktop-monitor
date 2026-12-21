# -*- coding: utf-8 -*-
"""Offline unit tests for tests/verify_public_safe.py and fixture hygiene."""
from __future__ import annotations

import io
import re
import subprocess
import sys
import tempfile
import unittest
from contextlib import redirect_stdout
from pathlib import Path
from unittest.mock import patch

_HERE = Path(__file__).resolve().parent
_ROOT = _HERE.parent
for _p in (str(_ROOT), str(_HERE)):
    if _p not in sys.path:
        sys.path.insert(0, _p)

import verify_public_safe as vps
from support import FIXTURES

EMAIL_RE = re.compile(r"[A-Za-z0-9._%+\-]+@([A-Za-z0-9.\-]+\.[A-Za-z]{2,})")
ALLOWED_EMAIL_DOMAINS = {"example.com", "example.org", "example.test", "example.invalid"}


def _git(repo: Path, *args: str) -> None:
    subprocess.run(
        ["git", "-C", str(repo), *args],
        check=True,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        encoding="utf-8",
    )


def _init_clean_repo(repo: Path) -> None:
    _git(repo, "init")
    _git(repo, "config", "user.email", "tester@example.test")
    _git(repo, "config", "user.name", "Offline Tester")
    for rel in sorted(vps.REQUIRED_TRACKED):
        p = repo / rel
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_text("# clean placeholder\n", encoding="utf-8")
    _git(repo, "add", ".")


def _run_gate(repo: Path) -> tuple[int, str]:
    buf = io.StringIO()
    with patch.object(vps, "ROOT", repo), redirect_stdout(buf):
        rc = vps.main()
    return rc, buf.getvalue()


class VerifyPublicSafeTests(unittest.TestCase):
    def test_clean_repo_passes_even_without_local_keyword_file(self):
        with tempfile.TemporaryDirectory() as td:
            repo = Path(td)
            _init_clean_repo(repo)
            self.assertFalse((repo / "tests" / "public_safe.local.txt").exists())
            rc, out = _run_gate(repo)
        self.assertEqual(rc, 0, out)
        self.assertIn("PUBLIC_SAFE_OK", out)

    def test_rejects_hardcoded_user_path(self):
        with tempfile.TemporaryDirectory() as td:
            repo = Path(td)
            _init_clean_repo(repo)
            sample = repo / "notes.txt"
            bad_path = "C:\\Us" + "ers\\demo_user\\project"
            sample.write_text(f"path = {bad_path}\n", encoding="utf-8")
            _git(repo, "add", "notes.txt")
            rc, out = _run_gate(repo)
        self.assertEqual(rc, 1, out)
        self.assertIn("PUBLIC_SAFE_FAILED", out)
        self.assertIn("本机用户目录硬编码", out)

    def test_rejects_api_key_pattern(self):
        with tempfile.TemporaryDirectory() as td:
            repo = Path(td)
            _init_clean_repo(repo)
            sample = repo / "leak.txt"
            fake_key = "sk-" + "mockSecretToken123456"
            sample.write_text(f"api_key={fake_key}\n", encoding="utf-8")
            _git(repo, "add", "leak.txt")
            rc, out = _run_gate(repo)
        self.assertEqual(rc, 1, out)
        self.assertIn("PUBLIC_SAFE_FAILED", out)
        self.assertIn("OpenAI/API Key", out)

    def test_rejects_tracked_data_directory_file(self):
        with tempfile.TemporaryDirectory() as td:
            repo = Path(td)
            _init_clean_repo(repo)
            leaked_data = repo / "data" / "mock-snapshot.json"
            leaked_data.parent.mkdir(parents=True, exist_ok=True)
            leaked_data.write_text('{"ok": true}\n', encoding="utf-8")
            _git(repo, "add", "-f", "data/mock-snapshot.json")
            rc, out = _run_gate(repo)
        self.assertEqual(rc, 1, out)
        self.assertIn("PUBLIC_SAFE_FAILED", out)
        self.assertIn("data/mock-snapshot.json", out)

    def test_local_keyword_file_blocks_when_present(self):
        with tempfile.TemporaryDirectory() as td:
            repo = Path(td)
            _init_clean_repo(repo)
            (repo / "tests" / "public_safe.local.txt").write_text("# comment\nsecret_codename_99\n", encoding="utf-8")
            (repo / "doc.md").write_text("mention secret_codename_99 here\n", encoding="utf-8")
            _git(repo, "add", "doc.md")
            rc, out = _run_gate(repo)
        self.assertEqual(rc, 1, out)
        self.assertIn("命中本地词表", out)

    def test_fixtures_are_fictional_and_tests_do_not_open_repo_data(self):
        files = sorted(p for p in FIXTURES.iterdir() if p.is_file())
        self.assertGreaterEqual(len(files), 10)
        for path in files:
            text = path.read_text(encoding="utf-8")
            for match in EMAIL_RE.finditer(text):
                self.assertIn(match.group(1).lower(), ALLOWED_EMAIL_DOMAINS, path.name)
            for label, pat in vps.PATTERNS:
                self.assertIsNone(pat.search(text), f"{path.name} matched {label}")
            self.assertNotIn("last-refresh", text)
            self.assertNotIn("agy-usage", text)

        for path in _HERE.glob("*.py"):
            if path.name == "verify_public_safe.py":
                continue
            text = path.read_text(encoding="utf-8")
            self.assertNotRegex(text, r"""open\(\s*["'][^"']*data/""")


if __name__ == "__main__":
    unittest.main()
