# -*- coding: utf-8 -*-
"""Offline test helpers for Desktop Monitor. Fixtures are fictional. Never reads data/."""
from __future__ import annotations

import io
import json
import os
import sys
import tempfile
import unittest
from datetime import timedelta, timezone
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
COLLECT_DIR = ROOT / "collect"
TESTS = Path(__file__).resolve().parent
FIXTURES = TESTS / "fixtures"
for _p in (str(ROOT), str(COLLECT_DIR)):
    if _p not in sys.path:
        sys.path.insert(0, _p)

import collect_sources as cs  # noqa: E402

FIXED_TZ = timezone(timedelta(hours=8))
FICTIONAL_MARKERS = ("mock-token-alpha", "mock-key-beta", "mock-cookie-value", "mock-secret-value")


def load_json(name: str):
    return json.loads((FIXTURES / name).read_text(encoding="utf-8"))


def load_text(name: str) -> str:
    return (FIXTURES / name).read_text(encoding="utf-8")


class _Resp:
    def __init__(self, status: int, payload: bytes):
        self.status = status
        self._payload = payload

    def read(self) -> bytes:
        return self._payload

    def __enter__(self):
        return self

    def __exit__(self, *args):
        return False


def http_error(status: int, payload) -> "cs.urllib.error.HTTPError":
    raw = _as_bytes(payload)
    return cs.urllib.error.HTTPError(
        "https://example.test/mock",
        status,
        "mock-status",
        hdrs=None,
        fp=io.BytesIO(raw),
    )


def _as_bytes(payload) -> bytes:
    if payload is None:
        return b""
    if isinstance(payload, bytes):
        return payload
    if isinstance(payload, str):
        return payload.encode("utf-8")
    return json.dumps(payload, ensure_ascii=False).encode("utf-8")


def script_http(items):
    """items: (status, body) tuples or exception instances."""
    calls = []
    seq = list(items)

    def opener(req, context=None, timeout=None):
        calls.append(req)
        if not seq:
            raise AssertionError("unexpected extra HTTP call to %s" % getattr(req, "full_url", req))
        item = seq.pop(0)
        if isinstance(item, BaseException):
            raise item
        status, payload = item
        return _Resp(status, _as_bytes(payload))

    return opener, calls


def assert_scrubbed(test: unittest.TestCase, payload, extra=()):
    blob = payload if isinstance(payload, str) else json.dumps(payload, ensure_ascii=False)
    for mark in tuple(FICTIONAL_MARKERS) + tuple(extra):
        test.assertNotIn(mark, blob, "desensitized output leaked %s" % mark)


class Isolation:
    """Point collectors at an empty temp home, pin LOCAL_TZ, and refuse live HTTP."""

    def __init__(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)
        self.home = self.root / "home"
        self.profile = self.root / "profile"
        self.local = self.root / "local"
        self.roaming = self.root / "roaming"
        for folder in (self.home, self.profile, self.local, self.roaming):
            folder.mkdir()
        self._patches = [
            patch.dict(
                os.environ,
                {
                    "HOME": str(self.home),
                    "USERPROFILE": str(self.profile),
                    "LOCALAPPDATA": str(self.local),
                    "APPDATA": str(self.roaming),
                    "USERNAME": "mock-user",
                },
                clear=False,
            ),
            patch.object(cs.Path, "home", lambda cls=None: self.home),
            patch.object(cs, "LOCAL_TZ", FIXED_TZ),
            patch("collect_sources.urllib.request.urlopen", self._deny_network),
        ]

    @staticmethod
    def _deny_network(*args, **kwargs):
        raise AssertionError("unit test blocked a network call")

    def start(self):
        for item in self._patches:
            item.start()
        return self

    def stop(self):
        for item in reversed(self._patches):
            item.stop()
        self.tmp.cleanup()


class IsolatedTest(unittest.TestCase):
    def setUp(self):
        self.iso = Isolation().start()

    def tearDown(self):
        self.iso.stop()
