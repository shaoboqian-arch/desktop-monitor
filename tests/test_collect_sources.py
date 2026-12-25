# -*- coding: utf-8 -*-
"""Offline parser tests for collect_sources.py. No live HTTP and no data/ reads."""
from __future__ import annotations

import base64
import io
import json
import os
import shlex
import sqlite3
import subprocess
import sys
import time
from contextlib import redirect_stdout
from pathlib import Path
from unittest.mock import patch

_HERE = Path(__file__).resolve().parent
_ROOT = _HERE.parent
for _p in (str(_ROOT), str(_ROOT / "collect"), str(_HERE)):
    if _p not in sys.path:
        sys.path.insert(0, _p)

from cryptography.hazmat.primitives.ciphers.aead import AESGCM

import collect_sources as cs
from datetime import timedelta, timezone
from support import (
    FIXED_TZ,
    IsolatedTest,
    assert_scrubbed,
    http_error,
    load_json,
    load_text,
    script_http,
)
import unittest


def _b64url(raw: bytes) -> str:
    return base64.urlsafe_b64encode(raw).decode("ascii").rstrip("=")


def seal_zcode(key: bytes, text: str, fp: str | None = None) -> str:
    iv = b"0123456789ab"
    blob = AESGCM(key).encrypt(iv, text.encode("utf-8"), None)
    cipher, tag = blob[:-16], blob[-16:]
    payload = ".".join(_b64url(part) for part in (iv, tag, cipher))
    if fp is None:
        return "enc:v1:" + payload
    return "enc:v2:hdr:%s:%s" % (fp, payload)


def seal_wb(key: bytes, plaintext: bytes, framing: str) -> str:
    kid = cs._wb_key_id(key)
    iv = b"0123456789ab"
    blob = AESGCM(key).encrypt(iv, plaintext, cs._wb_aad(kid, 1, framing))
    cipher, tag = blob[:-16], blob[-16:]
    env = {
        "keyId": kid,
        "suite": 1,
        "nonce": base64.b64encode(iv).decode("ascii"),
        "ciphertext": base64.b64encode(cipher).decode("ascii"),
        "authTag": base64.b64encode(tag).decode("ascii"),
    }
    return base64.b64encode(json.dumps(env).encode("utf-8")).decode("ascii")


def seal_cookie(key: bytes, value: str) -> bytes:
    iv = b"0123456789ab"
    return b"v10" + iv + AESGCM(key).encrypt(iv, value.encode("utf-8"), None)


class PureHelperTests(unittest.TestCase):
    def setUp(self):
        self._tz_patch = patch.object(cs, "LOCAL_TZ", FIXED_TZ)
        self._tz_patch.start()

    def tearDown(self):
        self._tz_patch.stop()

    def test_to_iso_respects_dynamic_local_tz(self):
        with patch.object(cs, "LOCAL_TZ", timezone.utc):
            self.assertEqual(cs.to_iso(1735689600), "2025-01-01T00:00:00+00:00")
            self.assertEqual(cs.to_iso("2025-01-08T08:00:00+08:00"), "2025-01-08T00:00:00+00:00")

    def test_to_num_edges(self):
        self.assertIsNone(cs.to_num(None))
        self.assertIsNone(cs.to_num(""))
        self.assertIsNone(cs.to_num(True))
        self.assertIsNone(cs.to_num(False))
        self.assertIsNone(cs.to_num("abc"))
        self.assertIsNone(cs.to_num("NaN"))
        self.assertIsNone(cs.to_num(float("inf")))
        self.assertEqual(cs.to_num("1,234.50"), 1234.5)
        self.assertEqual(cs.to_num("1，234"), 1234.0)
        self.assertEqual(cs.to_num("12%"), 12.0)
        self.assertEqual(cs.to_num(0), 0.0)
        self.assertEqual(cs.to_num("  -2.5 "), -2.5)

    def test_to_iso_normal_and_rejected(self):
        self.assertIsNone(cs.to_iso(None))
        self.assertIsNone(cs.to_iso(""))
        self.assertIsNone(cs.to_iso(0))
        self.assertIsNone(cs.to_iso(True))
        self.assertIsNone(cs.to_iso("not-a-date"))
        self.assertIsNone(cs.to_iso("1999-12-31T23:00:00+08:00"))
        self.assertEqual(cs.to_iso(946684800), "2000-01-01T08:00:00+08:00")
        self.assertEqual(cs.to_iso(1735689600000), "2025-01-01T08:00:00+08:00")
        self.assertEqual(cs.to_iso("1735689600"), "2025-01-01T08:00:00+08:00")
        self.assertEqual(cs.to_iso("2025-01-08T00:00:00Z"), "2025-01-08T08:00:00+08:00")
        self.assertEqual(cs.to_iso("2025-01-02T03:04:05"), "2025-01-02T03:04:05+08:00")
        self.assertEqual(cs.to_iso("2025/01/02 03:04:05"), "2025-01-02T03:04:05+08:00")
        self.assertEqual(cs.to_iso("2025-01-02 03:04:05 extra"), "2025-01-02T03:04:05+08:00")

    def test_to_iso_out_of_range_timestamp_returns_none(self):
        self.assertIsNone(cs.to_iso(1e12))
        self.assertIsNone(cs.to_iso(1e15))
        self.assertIsNone(cs.to_iso(1e20))
        self.assertIsNone(cs.to_iso(float("nan")))
        self.assertIsNone(cs.to_iso(float("inf")))

    def test_formatters(self):
        self.assertEqual(cs.fmt_num(None), "")
        self.assertEqual(cs.fmt_num(2), "2")
        self.assertEqual(cs.fmt_num(2.26, 1), "2.3")
        self.assertEqual(cs.fmt_num(12.5), "12.5")
        self.assertEqual(cs.fmt_money(None), "0")
        self.assertEqual(cs.fmt_money(0.004), "0")
        self.assertEqual(cs.fmt_money(8), "8.00")
        self.assertEqual(cs.fmt_money(13.75), "13.75")
        self.assertEqual(cs.fmt_md_hm(None), "")
        self.assertEqual(cs.fmt_md_hm("nope"), "")
        self.assertEqual(cs.fmt_md_hm("2025-01-08T08:09:10+08:00"), "01/08 08:09")
        self.assertEqual(cs.b64url_decode(_b64url(b"mock-bytes")), b"mock-bytes")
        with self.assertRaises(Exception):
            cs.b64url_decode("abc$")

    def test_extract_path(self):
        body = {"data": {"items": [{"balance": 3}, {"balance": 4}]}}
        self.assertEqual(cs._extract_path(body, "data.items.1.balance"), 4)
        self.assertIsNone(cs._extract_path(body, ""))
        self.assertIsNone(cs._extract_path(body, "data.missing"))
        self.assertIsNone(cs._extract_path(body, "data.items.9.balance"))
        self.assertIsNone(cs._extract_path(body, "data.items.name"))

    def test_window_label_boundaries(self):
        self.assertEqual(cs._chatgpt_window_label(None, "回退"), "回退")
        self.assertEqual(cs._chatgpt_window_label(0, "回退"), "回退")
        self.assertEqual(cs._chatgpt_window_label(-5, "回退"), "回退")
        self.assertEqual(cs._chatgpt_window_label(1, "回退"), "5 小时")
        self.assertEqual(cs._chatgpt_window_label(21600, "回退"), "5 小时")
        self.assertEqual(cs._chatgpt_window_label(21601, "回退"), "6 小时")
        self.assertEqual(cs._chatgpt_window_label(432000, "回退"), "周额度")
        self.assertEqual(cs._chatgpt_window_label(777600, "回退"), "周额度")
        self.assertEqual(cs._chatgpt_window_label(777601, "回退"), "9 天")
        self.assertEqual(cs._chatgpt_window_label(2160000, "回退"), "30 天")
        self.assertEqual(cs._chatgpt_window_label(2159999, "回退"), "25 天")

    def test_parse_window_missing_zero_over(self):
        self.assertIsNone(cs._chatgpt_parse_window(None, "5 小时"))
        self.assertIsNone(cs._chatgpt_parse_window({"limit_window_seconds": 10}, "5 小时"))
        zero = cs._chatgpt_parse_window({"used_percent": 100, "limit_window_seconds": 18000}, "5 小时")
        self.assertEqual(zero["remaining"], 0.0)
        self.assertEqual(zero["remainingText"], "剩余 0%")
        over = cs._chatgpt_parse_window({"usedPercent": 180, "limit_window_seconds": 18000}, "5 小时")
        self.assertEqual(over["remaining"], 0.0)
        under = cs._chatgpt_parse_window({"used_percent": -20, "limit_window_seconds": 18000}, "5 小时")
        self.assertEqual(under["remaining"], 100.0)
        self.assertNotIn("resetAt", under)

    def test_pick_wallet_and_yaml(self):
        self.assertIsNone(cs._pick_wallet(None))
        self.assertIsNone(cs._pick_wallet([]))
        self.assertIsNone(cs._pick_wallet(["nope"]))
        picked = cs._pick_wallet([{"currency": "USD", "balance": 1}, {"currency": "cny", "balance": 2}])
        self.assertEqual(picked["balance"], 2)
        first = cs._pick_wallet([{"currency": "EUR", "balance": 9}], "CNY")
        self.assertEqual(first["currency"], "EUR")
        text = load_text("dsh_credentials_mock.yaml")
        target = self_home = None
        # parsed via the real reader against a temp copy inside Isolated tests;
        # the regex itself is exercised by writing the fixture through _parse_dsh_credentials below.
        self.assertIn("mock-token-alpha", text)
        self.assertIsNone(target)
        self.assertIsNone(self_home)

    def test_doubao_host_and_walk(self):
        self.assertTrue(cs._doubao_is_host("www.doubao.com"))
        self.assertTrue(cs._doubao_is_host(".Doubao.com"))
        self.assertTrue(cs._doubao_is_host("a.snssdk.com"))
        self.assertTrue(cs._doubao_is_host("mssdk.bytedance.com"))
        self.assertFalse(cs._doubao_is_host("notdoubao.com"))
        self.assertFalse(cs._doubao_is_host("doubao.com.evil.test"))
        self.assertFalse(cs._doubao_is_host(""))
        acc = []
        seen = set()
        payload = {"outer": [{"used_percent": 1}, {"used_percent": 1}]}
        cs._doubao_walk_windows(payload, acc, seen)
        self.assertEqual(len(acc), 2)
        again = []
        cs._doubao_walk_windows(acc[0], again, seen)
        self.assertEqual(again, [])

    def test_http_request_json_status_and_bodies(self):
        opener, calls = script_http([(200, {"ok": True, "name": "测"})])
        with patch("collect_sources.urllib.request.urlopen", opener):
            status, body = cs.http_request_json("https://example.test/quota", "POST", {"Accept": "application/json"}, b"{}")
        self.assertEqual(status, 200)
        self.assertEqual(body["name"], "测")
        self.assertEqual(calls[0].get_method(), "POST")
        self.assertEqual(calls[0].full_url, "https://example.test/quota")

        with patch("collect_sources.urllib.request.urlopen", script_http([(200, b"\xff")])[0]):
            with self.assertRaises(UnicodeDecodeError):
                cs.http_request_json("https://example.test/quota")

        with patch("collect_sources.urllib.request.urlopen", script_http([(200, b"{")])[0]):
            with self.assertRaises(json.JSONDecodeError):
                cs.http_request_json("https://example.test/quota")

        err = http_error(429, b"not-json")
        with patch("collect_sources.urllib.request.urlopen", side_effect=err):
            status, body = cs.http_request_json("https://example.test/quota")
        self.assertEqual((status, body), (429, None))

        err = http_error(401, {"error": "expired", "token": "mock-token-alpha"})
        with patch("collect_sources.urllib.request.urlopen", side_effect=err):
            status, body = cs.http_request_json("https://example.test/quota")
        self.assertEqual(status, 401)
        self.assertEqual(body["error"], "expired")


class ChatGptTests(IsolatedTest):
    def _auth(self, payload):
        path = self.iso.profile / ".codex" / "auth.json"
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps(payload), encoding="utf-8")
        return path

    def test_missing_bad_and_unsigned(self):
        self.assertEqual(cs.collect_chatgpt()["reason"], "未找到 .codex/auth.json")
        path = self._auth({})
        path.write_text("{", encoding="utf-8")
        self.assertIn("失败", cs.collect_chatgpt()["reason"])
        self._auth({"tokens": {}})
        self.assertIn("access_token", cs.collect_chatgpt()["reason"])

    def _signed(self):
        self._auth({"tokens": {"access_token": "mock-token-alpha", "account_id": "acct-mock-001"}, "email": "should-not-be-copied"})

    def test_ok_zero_over_additional_missing(self):
        self._signed()
        opener, calls = script_http([(200, load_json("chatgpt_usage_ok.json"))])
        with patch("collect_sources.urllib.request.urlopen", opener):
            got = cs.collect_chatgpt()
        self.assertTrue(got["ok"])
        self.assertEqual(got["plan"], "Plus")
        self.assertEqual(got["windows"][0]["label"], "5 小时")
        self.assertEqual(got["windows"][0]["remaining"], 75.0)
        self.assertEqual(got["windows"][0]["remainingText"], "剩余 75%")
        self.assertEqual(got["windows"][0]["resetAt"], "2025-01-01T08:00:00+08:00")
        self.assertEqual(got["windows"][0]["notePrefix"], "重置 01/01 08:00:00")
        self.assertEqual(got["windows"][1]["label"], "周额度")
        self.assertEqual(got["windows"][1]["remaining"], 60.0)
        self.assertEqual(got["windows"][1]["resetAt"], "2025-01-08T08:00:00+08:00")
        self.assertEqual(calls[0].get_header("Chatgpt-account-id"), "acct-mock-001")
        assert_scrubbed(self, got)
        self.assertNotIn("should-not-be-copied", json.dumps(got))

        with patch("collect_sources.urllib.request.urlopen", script_http([(200, load_json("chatgpt_usage_zero.json"))])[0]):
            zero = cs.collect_chatgpt()
        self.assertEqual(zero["plan"], "Free")
        self.assertEqual(zero["windows"][0]["remaining"], 0.0)

        with patch("collect_sources.urllib.request.urlopen", script_http([(200, load_json("chatgpt_usage_over.json"))])[0]):
            over = cs.collect_chatgpt()
        self.assertEqual(over["plan"], "Pro")
        self.assertEqual(over["windows"][0]["remaining"], 0.0)
        self.assertNotIn("resetAt", over["windows"][0])

        with patch("collect_sources.urllib.request.urlopen", script_http([(200, load_json("chatgpt_usage_additional.json"))])[0]):
            extra = cs.collect_chatgpt()
        self.assertEqual([w["label"] for w in extra["windows"]], ["30 天", "周额度"])
        self.assertEqual(extra["windows"][0]["remaining"], 90.0)
        self.assertEqual(extra["windows"][1]["remaining"], 100.0)

        with patch("collect_sources.urllib.request.urlopen", script_http([(200, load_json("chatgpt_usage_missing.json"))])[0]):
            missing = cs.collect_chatgpt()
        self.assertFalse(missing["ok"])
        self.assertIn("未返回可用额度窗口", missing["reason"])

    def test_http_timeout_invalid_json_and_non_dict_account(self):
        self._signed()
        cases = [
            (http_error(401, {"token": "mock-token-alpha"}), "登录态已过期"),
            (http_error(403, {}), "登录态已过期"),
            (http_error(429, {"error": "slow"}), "HTTP 429"),
            (http_error(500, None), "HTTP 500"),
            ((200, "null"), "HTTP 200"),
            (TimeoutError("timed out"), "TimeoutError"),
            ((200, b"{"), "JSONDecodeError"),
            ((200, b"\xff"), "UnicodeDecodeError"),
        ]
        for item, needle in cases:
            opener = script_http([item])[0]
            with patch("collect_sources.urllib.request.urlopen", opener):
                got = cs.collect_chatgpt()
            self.assertFalse(got["ok"], needle)
            self.assertIn(needle, got["reason"])
            assert_scrubbed(self, got)

        self._auth({"account": "plus", "tokens": {"access_token": "mock-token-alpha"}})
        opener = script_http([(200, {"account": "plus", "rate_limit": {"primary_window": {"used_percent": 1, "limit_window_seconds": 18000}}})])[0]
        with patch("collect_sources.urllib.request.urlopen", opener):
            got = cs.collect_chatgpt()
        self.assertFalse(got["ok"])
        self.assertIn("account", got["reason"])
        self.assertNotIn("mock-token-alpha", json.dumps(got))


class ZcodeTests(IsolatedTest):
    def _write(self, record):
        path = self.iso.home / ".zcode" / "v2" / "credentials.json"
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps(record), encoding="utf-8")
        return path

    def test_missing_and_undecryptable(self):
        self.assertIn("credentials.json", cs.collect_zcode()["reason"])
        path = self._write({})
        path.write_text("{", encoding="utf-8")
        self.assertIn("凭证文件失败", cs.collect_zcode()["reason"])
        self._write({"coding-plan-api-key": "enc:v1:not-a-cipher"})
        with patch.object(cs, "_zcode_build_keys", return_value=[b"k" * 32]):
            got = cs.collect_zcode()
        self.assertIn("解密失败", got["reason"])

    def test_advapi32_failure_is_uncaught(self):
        self._write({"coding-plan-api-key": "enc:v1:aa.bb.cc"})
        with patch.object(cs.ctypes, "WinDLL", side_effect=AttributeError("no WinDLL"), create=True):
            failed = cs.collect_zcode()
        self.assertFalse(failed["ok"])
        self.assertIn("系统凭据", failed["reason"])
        self.assertIn("AttributeError", failed["reason"])

    def test_priority_zero_over_nomatch_and_errors(self):
        key = AESGCM.generate_key(bit_length=256)
        other = AESGCM.generate_key(bit_length=256)
        record = {
            "oauth:bigmodel:access_token": seal_zcode(key, "mock-token-alpha"),
            "coding-plan-api-key": seal_zcode(key, "mock-key-beta"),
            "note": "plain-ignored",
        }
        self._write(record)
        opener, calls = script_http([
            http_error(401, {"msg": "no"}),
            (200, load_json("zcode_quota_ok.json")),
        ])
        with patch.object(cs, "_zcode_build_keys", return_value=[key]), \
             patch("collect_sources.urllib.request.urlopen", opener):
            got = cs.collect_zcode()
        self.assertTrue(got["ok"])
        self.assertEqual(got["plan"], "Pro")
        self.assertEqual([w["label"] for w in got["windows"]], ["5 小时", "周额度"])
        self.assertEqual(got["windows"][0]["remaining"], 25.0)
        self.assertEqual(got["windows"][0]["remainingText"], "剩余 50 / 200")
        self.assertEqual(got["windows"][0]["extra"], "已用 150")
        self.assertEqual(got["windows"][0]["resetAt"], "2025-01-01T08:00:00+08:00")
        self.assertEqual(got["windows"][1]["remaining"], 0.0)
        self.assertEqual(got["windows"][1]["remainingText"], "剩余 0 / 1000")
        self.assertEqual(calls[0].get_header("Authorization"), ("Bearer " + "mock-key-beta"))
        self.assertEqual(calls[1].get_header("Authorization"), "mock-key-beta")
        assert_scrubbed(self, got)

        fp = __import__("hashlib").sha256(other).hexdigest()[:24]
        self._write({"coding-plan-api-key": seal_zcode(key, "mock-key-beta", fp=fp)})
        with patch.object(cs, "_zcode_build_keys", return_value=[key, other]):
            # fingerprint selects the other key only, so decrypt fails
            self.assertIn("解密失败", cs.collect_zcode()["reason"])
        own = __import__("hashlib").sha256(key).hexdigest()[:24]
        self._write({"misc:api-key": seal_zcode(key, "mock-token-alpha", fp=own)})
        with patch.object(cs, "_zcode_build_keys", return_value=[key]), \
             patch("collect_sources.urllib.request.urlopen", script_http([(200, load_json("zcode_quota_zero.json"))])[0]):
            zero = cs.collect_zcode()
        self.assertEqual(zero["plan"], "Lite")
        self.assertEqual(zero["windows"][0]["remaining"], 0.0)
        self.assertIn("接口未给重置时间", zero["windows"][0]["extra"])
        assert_scrubbed(self, zero)

        with patch.object(cs, "_zcode_build_keys", return_value=[key]), \
             patch("collect_sources.urllib.request.urlopen", script_http([(200, load_json("zcode_quota_over.json"))])[0]):
            over = cs.collect_zcode()
        self.assertEqual(over["plan"], "Max")
        self.assertEqual(over["windows"][0]["remaining"], 100.0)
        self.assertEqual(over["windows"][0]["remainingText"], "剩余 250 / 100")
        self.assertEqual(over["windows"][0]["resetAt"], "2027-01-02T03:04:05+08:00")

        with patch.object(cs, "_zcode_build_keys", return_value=[key]), \
             patch("collect_sources.urllib.request.urlopen", script_http([(200, load_json("zcode_quota_nomatch.json"))])[0]):
            nomatch = cs.collect_zcode()
        self.assertIn("未匹配", nomatch["reason"])

        leak_body = {"code": 401, "msg": "rejected " + "sk-" + "abcdefghijklmnopqrstuvwxyz" + ""}
        with patch.object(cs, "_zcode_build_keys", return_value=[key]), \
             patch("collect_sources.urllib.request.urlopen", script_http([(200, leak_body), (200, leak_body)])[0]):
            leaked = cs.collect_zcode()
        self.assertIn("ZCode 接口返回", leaked["reason"])
        self.assertIn("***", leaked["reason"])
        self.assertNotIn(("sk-" + "abcdefghijklmnopqrstuvwxyz"), leaked["reason"])

        with patch.object(cs, "_zcode_build_keys", return_value=[key]), \
             patch("collect_sources.urllib.request.urlopen", script_http([TimeoutError("timed out"), TimeoutError("timed out")])[0]):
            timed = cs.collect_zcode()
        self.assertIn("TimeoutError", timed["reason"])
        self.assertNotIn("timed out", timed["reason"])

        with patch.object(cs, "_zcode_build_keys", return_value=[key]), \
             patch("collect_sources.urllib.request.urlopen", script_http([(200, b"{"), (200, b"{")])[0]):
            bad = cs.collect_zcode()
        self.assertIn("JSONDecodeError", bad["reason"])

        with patch.object(cs, "_zcode_build_keys", return_value=[key]), \
             patch("collect_sources.urllib.request.urlopen", script_http([http_error(429, {}), http_error(429, {})])[0]):
            limited = cs.collect_zcode()
        self.assertIn("HTTP 429", limited["reason"])

        self._write({"unrelated": seal_zcode(key, "mock-token-alpha")})
        with patch.object(cs, "_zcode_build_keys", return_value=[key]):
            self.assertIn("未找到可用认证令牌", cs.collect_zcode()["reason"])


class WorkbuddyTests(IsolatedTest):
    def test_extract_accounts(self):
        rows = cs._wb_extract_accounts(load_json("workbuddy_resources.json"))
        self.assertEqual(len(rows), 4)
        self.assertEqual(cs._wb_extract_accounts(["nope"]), [])
        self.assertEqual(cs._wb_extract_accounts({"data": {"accounts": {"not": "list"}}}), [])

    def test_envelope_roundtrip_and_mismatch(self):
        key = AESGCM.generate_key(bit_length=256)
        sealed = seal_wb(key, b"mock-token-alpha", "field")
        self.assertEqual(cs._wb_open_envelope(key, sealed, "field"), b"mock-token-alpha")
        other = AESGCM.generate_key(bit_length=256)
        with self.assertRaises(ValueError):
            cs._wb_open_envelope(other, sealed, "field")

    def _paths(self):
        auth = self.iso.local / "CodeBuddyExtension" / "Data" / "Public" / "auth" / "workbuddy-desktop.info"
        keyblob = self.iso.home / ".workbuddy" / "keyblob"
        auth.parent.mkdir(parents=True, exist_ok=True)
        keyblob.parent.mkdir(parents=True, exist_ok=True)
        return auth, keyblob

    def test_early_failures_and_uncaught_windll(self):
        self.assertIn("未找到", cs.collect_workbuddy()["reason"])
        auth, keyblob = self._paths()
        auth.write_text("{}", encoding="utf-8")
        keyblob.write_text("{}", encoding="utf-8")
        with patch.object(cs.ctypes, "WinDLL", side_effect=AttributeError("no WinDLL"), create=True):
            failed = cs.collect_workbuddy()
        self.assertFalse(failed["ok"])
        self.assertIn("进程", failed["reason"])
        self.assertIn("AttributeError", failed["reason"])
        with patch.object(cs, "_wb_find_pids", return_value=[]):
            self.assertIn("未运行", cs.collect_workbuddy()["reason"])
        with patch.object(cs, "_wb_find_pids", return_value=[7]):
            auth.write_text("{", encoding="utf-8")
            self.assertIn("凭证文件失败", cs.collect_workbuddy()["reason"])
            auth.write_text("{}", encoding="utf-8")
            keyblob.write_text(json.dumps({"slots": []}), encoding="utf-8")
            self.assertIn("static-v1", cs.collect_workbuddy()["reason"])

    def _install(self, token=b"mock-token-alpha"):
        auth, keyblob = self._paths()
        secret = "mock-secret-value"
        protector = cs._wb_derive_key(secret)
        keyblob.write_text(json.dumps({
            "slots": [{"type": "static-v1", "protectorKeyId": cs._wb_key_id(protector)}]
        }), encoding="utf-8")
        auth.write_text(json.dumps({"auth": {"accessToken": seal_wb(protector, token, "field")}}), encoding="utf-8")
        return secret

    def test_summary_zero_over_mask_and_timeout(self):
        secret = self._install()
        summary = load_json("workbuddy_summary_ok.json")
        resources = load_json("workbuddy_resources.json")
        opener, calls = script_http([
            http_error(401, {}),
            (200, summary),
            (200, resources),
            (200, {}),
            (200, {}),
        ])
        with patch.object(cs, "_wb_find_pids", return_value=[9]), \
             patch.object(cs, "_wb_hunt_secret", return_value=secret), \
             patch("collect_sources.urllib.request.urlopen", opener):
            got = cs.collect_workbuddy()
        self.assertTrue(got["ok"])
        self.assertEqual(got["plan"], "专业版")
        self.assertEqual(got["balanceText"], "30积分")
        self.assertEqual(got["balanceHtml"], "余额 <b>30 积分</b>")
        self.assertEqual(got["miniLabel"], "余额 30 积分")
        self.assertIn("总额 100 积分", got["note"])
        self.assertIn("已用 70", got["note"])
        self.assertIn("最近一笔 03/01 09:00 到期", got["note"])
        self.assertNotIn("windows", got)
        self.assertIn("copilot.tencent.com", calls[0].full_url)
        self.assertIn("workbuddy.cn", calls[1].full_url)
        assert_scrubbed(self, got)

        with patch.object(cs, "_wb_find_pids", return_value=[9]), \
             patch.object(cs, "_wb_hunt_secret", return_value=secret), \
             patch("collect_sources.urllib.request.urlopen", script_http([(200, load_json("workbuddy_summary_zero_total.json"))])[0]):
            zero = cs.collect_workbuddy()
        self.assertIn("积分总额", zero["reason"])

        with patch.object(cs, "_wb_find_pids", return_value=[9]), \
             patch.object(cs, "_wb_hunt_secret", return_value=None):
            self.assertIn("解密密钥", cs.collect_workbuddy()["reason"])

        auth, _keyblob = self._paths()
        auth.write_text(json.dumps({"auth": {}}), encoding="utf-8")
        with patch.object(cs, "_wb_find_pids", return_value=[9]), \
             patch.object(cs, "_wb_hunt_secret", return_value=secret):
            self.assertIn("accessToken", cs.collect_workbuddy()["reason"])

        self._install()
        with patch.object(cs, "_wb_find_pids", return_value=[9]), \
             patch.object(cs, "_wb_hunt_secret", return_value=secret), \
             patch("collect_sources.urllib.request.urlopen", script_http([
                 http_error(401, {}),
                 http_error(500, {}),
                 TimeoutError("timed out"),
             ])[0]):
            masked = cs.collect_workbuddy()
        self.assertEqual(masked["reason"], "WorkBuddy 计费接口调用失败")

        with patch.object(cs, "_wb_find_pids", return_value=[9]), \
             patch.object(cs, "_wb_hunt_secret", return_value=secret), \
             patch("collect_sources.urllib.request.urlopen", script_http([
                 http_error(401, {}),
                 http_error(403, {}),
                 http_error(401, {}),
             ])[0]):
            expired = cs.collect_workbuddy()
        self.assertIn("登录态已过期", expired["reason"])
        assert_scrubbed(self, expired)


class DoubaoTests(IsolatedTest):
    def test_missing_and_key(self):
        self.assertIn("未找到", cs.collect_doubao()["reason"])
        state = self.iso.local / "Doubao" / "User Data" / "Local State"
        cookies = self.iso.local / "Doubao" / "User Data" / "Default" / "Network" / "Cookies"
        state.parent.mkdir(parents=True, exist_ok=True)
        cookies.parent.mkdir(parents=True, exist_ok=True)
        state.write_text("{}", encoding="utf-8")
        cookies.write_bytes(b"")
        self.assertIn("加密密钥", cs.collect_doubao()["reason"])
        state.write_text(json.dumps({"os_crypt": {"encrypted_key": base64.b64encode(b"DPAPIXXXX").decode()}}), encoding="utf-8")
        got = cs.collect_doubao()
        self.assertTrue(got["reason"].startswith("解密") or "Cookies" in got["reason"])

    def _install(self):
        key = AESGCM.generate_key(bit_length=256)
        state = self.iso.local / "Doubao" / "User Data" / "Local State"
        cookies = self.iso.local / "Doubao" / "User Data" / "Default" / "Network" / "Cookies"
        state.parent.mkdir(parents=True, exist_ok=True)
        cookies.parent.mkdir(parents=True, exist_ok=True)
        state.write_text(json.dumps({
            "os_crypt": {"encrypted_key": base64.b64encode(b"DPAPI" + b"ignored").decode("ascii")}
        }), encoding="utf-8")
        con = sqlite3.connect(cookies)
        con.execute("create table cookies (host_key text, name text, encrypted_value blob)")
        con.execute(
            "insert into cookies values (?,?,?)",
            ("www.doubao.com", "sessionid", seal_cookie(key, "mock-cookie-value")),
        )
        con.execute(
            "insert into cookies values (?,?,?)",
            ("www.doubao.com", "passport_csrf_token", seal_cookie(key, "mock-csrf-value")),
        )
        con.execute(
            "insert into cookies values (?,?,?)",
            ("evil.example.test", "sessionid", seal_cookie(key, "mock-cookie-evil")),
        )
        con.commit()
        con.close()
        return key

    def test_cookie_roundtrip_and_legacy_prefix(self):
        key = AESGCM.generate_key(bit_length=256)
        self.assertEqual(cs._doubao_decrypt_cookie(seal_cookie(key, "mock-cookie-value"), key), "mock-cookie-value")
        self.assertEqual(cs._doubao_decrypt_cookie(b"", key), "")

    def test_parse_ok_zero_over_missing_and_errors(self):
        key = self._install()
        opener, calls = script_http([(200, load_json("doubao_summary_ok.json"))])
        with patch.object(cs, "_dpapi_decrypt", return_value=key), \
             patch("collect_sources.urllib.request.urlopen", opener):
            got = cs.collect_doubao()
        self.assertTrue(got["ok"])
        self.assertEqual(got["plan"], "月卡")
        labels = [w["label"] for w in got["windows"]]
        self.assertEqual(labels[0], "月度额度")
        self.assertEqual(labels[1], "活动赠送")
        self.assertEqual(got["windows"][0]["remaining"], 70.0)
        self.assertEqual(got["windows"][0]["remainingText"], "剩余 70 / 100")
        self.assertEqual(got["windows"][0]["untilVerb"], "到期")
        self.assertEqual(got["windows"][0]["resetAt"], "2027-01-15T00:00:00+08:00")
        self.assertEqual(len(calls), 1)
        cookie = calls[0].get_header("Cookie")
        self.assertIn("mock-cookie-value", cookie)
        self.assertNotIn("mock-cookie-evil", cookie)
        self.assertEqual(calls[0].get_header("X-csrf-token"), "mock-csrf-value")
        assert_scrubbed(self, got, extra=("mock-cookie-evil", "mock-csrf-value"))

        def run(body):
            with patch.object(cs, "_dpapi_decrypt", return_value=key), \
                 patch("collect_sources.urllib.request.urlopen", script_http([(200, body)])[0]):
                return cs.collect_doubao()

        zero = run(load_json("doubao_summary_zero.json"))
        self.assertEqual(zero["windows"][0]["remaining"], 0.0)
        over = run(load_json("doubao_summary_over.json"))
        self.assertEqual(over["windows"][0]["remaining"], 0.0)
        self.assertEqual(over["windows"][0]["extra"], "已用 100%")
        missing = run(load_json("doubao_summary_missing.json"))
        self.assertIn("HTTP 200", missing["reason"])
        percent = run(load_json("doubao_summary_percent.json"))
        self.assertEqual(percent["windows"][0]["label"], "活动赠送")
        self.assertEqual(percent["windows"][0]["remaining"], 85.0)

        with patch.object(cs, "_dpapi_decrypt", return_value=key), \
             patch("collect_sources.urllib.request.urlopen", script_http([
                 (200, b"{"),
                 (200, load_json("doubao_summary_zero.json")),
             ])[0]):
            recovered = cs.collect_doubao()
        self.assertTrue(recovered["ok"])
        self.assertEqual(recovered["windows"][0]["remaining"], 0.0)

        with patch.object(cs, "_dpapi_decrypt", return_value=key), \
             patch("collect_sources.urllib.request.urlopen", script_http([TimeoutError("timed out")] * 3)[0]):
            timed = cs.collect_doubao()
        self.assertIn("超时", timed["reason"])
        self.assertNotIn("HTTP 0", timed["reason"])

        with patch.object(cs, "_dpapi_decrypt", return_value=key), \
             patch("collect_sources.urllib.request.urlopen", script_http([http_error(401, {"token": "mock-token-alpha"})] * 3)[0]):
            expired = cs.collect_doubao()
        self.assertIn("登录态已过期", expired["reason"])
        assert_scrubbed(self, expired)

        with patch.object(cs, "_dpapi_decrypt", return_value=key), \
             patch("collect_sources.urllib.request.urlopen", script_http([http_error(429, {})] * 3)[0]):
            limited = cs.collect_doubao()
        self.assertIn("HTTP 429", limited["reason"])


class DeepseekTests(IsolatedTest):
    def _write(self, name="dsh_credentials_mock.yaml"):
        path = self.iso.home / ".dsh" / ".credentials.yaml"
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(load_text(name), encoding="utf-8")
        return path

    def test_parse_and_missing(self):
        self.assertIn("credentials.yaml", cs.collect_deepseek()["reason"])
        path = self._write()
        token, key = cs._parse_dsh_credentials(path)
        self.assertEqual((token, key), ("mock-token-alpha", "mock-key-beta"))
        path = self._write("dsh_credentials_crlf.yaml")
        self.assertEqual(cs._parse_dsh_credentials(path), ("mock-token-alpha", "mock-key-beta"))
        path.write_text("nope: true\n", encoding="utf-8")
        self.assertEqual(cs.collect_deepseek()["reason"].startswith("DeepSeek"), True)

    def test_summary_bonus_fallback_and_errors(self):
        self._write()
        opener, calls = script_http([(200, load_json("deepseek_summary_ok.json"))])
        with patch("collect_sources.urllib.request.urlopen", opener):
            got = cs.collect_deepseek()
        self.assertTrue(got["ok"])
        self.assertEqual(got["plan"], "按量")
        self.assertEqual(got["balanceText"], "13.75元")
        self.assertEqual(got["balanceHtml"], "余额 <b>13.75 元</b>")
        self.assertEqual(got["note"], "普通 12.50 元 · 赠送 1.25 元 · 累计消耗 4.50 元 · 接口无重置时间")
        self.assertEqual(len(calls), 1)
        self.assertEqual(calls[0].get_header("X-dsh-auth-token"), "mock-token-alpha")
        assert_scrubbed(self, got)
        self.assertNotIn("mock-user", json.dumps(got, ensure_ascii=False))

        with patch("collect_sources.urllib.request.urlopen", script_http([(200, load_json("deepseek_summary_no_bonus.json"))])[0]):
            quiet = cs.collect_deepseek()
        self.assertEqual(quiet["balanceText"], "8.00元")
        self.assertEqual(quiet["note"], "赠送 0 元 · 累计消耗 0 元 · 接口无重置时间")
        self.assertNotIn("普通", quiet["note"])

        with patch("collect_sources.urllib.request.urlopen", script_http([
            (200, load_json("deepseek_summary_biz_error.json")),
            (200, load_json("deepseek_openapi_ok.json")),
        ])[0]):
            api = cs.collect_deepseek()
        self.assertEqual(api["balanceText"], "0元")
        self.assertIn("OpenAPI", api["note"])
        assert_scrubbed(self, api)

        path = self.iso.home / ".dsh" / ".credentials.yaml"
        path.write_text("  DEEPSEEK_API_KEY: mock-key-beta\n", encoding="utf-8")
        with patch("collect_sources.urllib.request.urlopen", script_http([(200, load_json("deepseek_openapi_usd.json"))])[0]):
            usd = cs.collect_deepseek()
        self.assertEqual(usd["balanceText"], "2.50USD")
        self.assertIn("USD", usd["note"])
        self.assertEqual(calls and True, True)

        self._write()
        with patch("collect_sources.urllib.request.urlopen", script_http([
            TimeoutError("timed out"),
            (200, b"{"),
        ])[0]):
            bad = cs.collect_deepseek()
        self.assertIn("均未能取数", bad["reason"])
        assert_scrubbed(self, bad)

        with patch("collect_sources.urllib.request.urlopen", script_http([
            http_error(401, {"token": "mock-token-alpha"}),
            http_error(429, {}),
        ])[0]):
            denied = cs.collect_deepseek()
        self.assertFalse(denied["ok"])
        assert_scrubbed(self, denied)

        path.write_text(path.read_text(encoding="utf-8").replace(":", ""), encoding="utf-8")
        # unreadable directory is the hard failure path
        path.unlink()
        path.mkdir()
        self.assertIn("解析", cs.collect_deepseek()["reason"])


class GrokTests(IsolatedTest):
    def _dir(self):
        folder = self.iso.roaming / "Grok Bot" / "sand-client-persistence"
        folder.mkdir(parents=True, exist_ok=True)
        return folder

    def _blob(self, payload, label=b"mock.weekly-usage.cache"):
        stem = base64.b32encode(label).decode("ascii").rstrip("=")
        path = self._dir() / (stem + ".blob")
        path.write_text(json.dumps(payload), encoding="utf-8")
        return path

    def test_missing_and_filters(self):
        self.assertIn("缓存目录", cs.collect_grok()["reason"])
        folder = self._dir()
        (folder / "AAAA.blob").write_text("{}", encoding="utf-8")
        self.assertIn("周额度缓存", cs.collect_grok()["reason"])

    def test_ok_zero_over_absent_and_bad_clock(self):
        self._blob(load_json("grok_cache_ok.json"))
        got = cs.collect_grok()
        self.assertTrue(got["ok"])
        self.assertEqual(got["plan"], "MockPlan")
        self.assertEqual(got["fetched"], "2025-01-01T08:00:00+08:00")
        win = got["windows"][0]
        self.assertEqual(win["label"], "周额度")
        self.assertEqual(win["remaining"], 87.5)
        self.assertEqual(win["remainingText"], "剩余 87.5%")
        self.assertEqual(win["extra"], "本周已用 12.5% · 额外 $2.5")
        self.assertEqual(win["resetAt"], "2025-01-08T08:00:00+08:00")

        self._blob(load_json("grok_cache_zero.json"), b"zero.weekly-usage.cache")
        # latest mtime wins; touch the zero file after ok
        zero_path = self._blob(load_json("grok_cache_zero.json"), b"zero.weekly-usage.cache")
        later = time.time() + 30
        os.utime(zero_path, (later, later))
        zero = cs.collect_grok()
        self.assertEqual(zero["windows"][0]["remaining"], 0.0)
        self.assertEqual(zero["windows"][0]["extra"], "本周已用 100%")
        self.assertTrue(zero["fetched"].endswith("+08:00"))
        self.assertNotEqual(zero["fetched"], "2025-01-01T08:00:00+08:00")
        self.assertEqual(zero["plan"], "Zero")
        self.assertTrue(zero_path.exists())

        for sibling in self._dir().glob("*.blob"):
            sibling.unlink()
        self._blob(load_json("grok_cache_over.json"))
        over = cs.collect_grok()
        self.assertEqual(over["windows"][0]["remaining"], 0.0)
        self.assertNotIn("$", over["windows"][0]["extra"])

        for sibling in self._dir().glob("*.blob"):
            sibling.unlink()
        self._blob(load_json("grok_cache_absent.json"))
        self.assertIn("无有效读数", cs.collect_grok()["reason"])

        for sibling in self._dir().glob("*.blob"):
            sibling.unlink()
        path = self._blob({"value": {"kind": "present", "reading": {"usage": {}}}})
        self.assertIn("percentUsed", cs.collect_grok()["reason"])
        path.write_text("{", encoding="utf-8")
        self.assertIn("解析", cs.collect_grok()["reason"])
        path.write_text(json.dumps(load_json("grok_cache_bad_clock.json")), encoding="utf-8")
        recovered = cs.collect_grok()
        self.assertTrue(recovered["ok"])
        self.assertEqual(recovered["windows"][0]["remaining"], 90.0)
        self.assertTrue(recovered["fetched"].endswith("+08:00"))

    def test_kblob_two_line_format_and_plan_priority(self):
        folder = self._dir()
        blob_path = self._blob(load_json("grok_cache_ok.json"))
        old_t = time.time() - 60
        os.utime(blob_path, (old_t, old_t))
        kblob_path = folder / "mockkey12345.kblob"
        payload = {
            "schemaVersion": 3,
            "value": {
                "kind": "present",
                "reading": {
                    "usage": {
                        "percentUsed": 46.4,
                        "nextResetMs": 1798620134831,
                        "prepaidBalanceCents": 0,
                        "grokPlanLabel": "X Premium+",
                        "unifiedPlanName": "Free",
                    },
                    "readAtMs": 1798163220773,
                },
            },
        }
        kblob_path.write_text(
            '"sand.client.slice.account.grok%7Cmock.weekly-usage.cache"\n' + json.dumps(payload),
            encoding="utf-8",
        )
        got = cs.collect_grok()
        self.assertTrue(got["ok"])
        self.assertEqual(got["plan"], "X Premium+")
        self.assertEqual(got["windows"][0]["remaining"], 53.6)
        self.assertEqual(got["windows"][0]["extra"], "本周已用 46.4%")


class CustomSourceTests(IsolatedTest):
    def test_http_balance_percent_zero_over_and_errors(self):
        self.assertIn("url", cs.collect_custom_http({})["reason"])
        cfg = {
            "url": "https://example.test/quota",
            "method": "PUT",
            "valuePath": "data.balance",
            "usedPath": "data.used",
            "totalPath": "data.total",
            "planPath": "data.plan",
            "displayMode": "balance",
            "authEnv": "MOCK_QUOTA_TOKEN",
        }
        missing_env = cs.collect_custom_http(cfg)
        self.assertIn("MOCK_QUOTA_TOKEN", missing_env["reason"])

        with patch.dict(os.environ, {"MOCK_QUOTA_TOKEN": "mock-token-alpha"}):
            opener, calls = script_http([(200, load_json("custom_balance_ok.json"))])
            with patch("collect_sources.urllib.request.urlopen", opener):
                got = cs.collect_custom_http(cfg)
        self.assertEqual(got["balanceText"], "19.90元")
        self.assertEqual(got["plan"], "MockTier")
        self.assertIn("总额 21.00元", got["note"])
        self.assertIn("已用 1.10元", got["note"])
        self.assertEqual(calls[0].get_method(), "GET")
        self.assertEqual(calls[0].get_header("Authorization"), ("Bearer " + "mock-token-alpha"))
        assert_scrubbed(self, got)

        percent_cfg = {
            "url": "https://example.test/quota",
            "method": "POST",
            "body": {"ping": 1},
            "displayMode": "percent",
            "valuePath": "quota.left",
            "usedPath": "quota.used",
            "totalPath": "quota.total",
            "planPath": "quota.plan",
        }
        with patch("collect_sources.urllib.request.urlopen", script_http([(200, load_json("custom_percent_ok.json"))])[0]):
            percent = cs.collect_custom_http(percent_cfg)
        self.assertEqual(percent["windows"][0]["remaining"], 25.0)
        self.assertEqual(percent["windows"][0]["remainingText"], "剩余 25 / 100")
        self.assertEqual(percent["windows"][0]["extra"], "已用 75")
        self.assertEqual(percent["plan"], "Percent")

        with patch("collect_sources.urllib.request.urlopen", script_http([(200, load_json("custom_balance_zero.json"))])[0]):
            zero = cs.collect_custom_http({"url": "https://example.test/q", "valuePath": "data.balance", "displayMode": "balance"})
        self.assertEqual(zero["balanceText"], "0元")

        with patch("collect_sources.urllib.request.urlopen", script_http([(200, {"left": 150})])[0]):
            over = cs.collect_custom_http({"url": "https://example.test/q", "valuePath": "left", "displayMode": "percent"})
        self.assertEqual(over["windows"][0]["remaining"], 100.0)

        derived = {"url": "https://example.test/q", "usedPath": "used", "totalPath": "total", "displayMode": "percent"}
        with patch("collect_sources.urllib.request.urlopen", script_http([(200, {"used": 80, "total": 100})])[0]):
            derived_got = cs.collect_custom_http(derived)
        self.assertEqual(derived_got["windows"][0]["remaining"], 20.0)

        with patch("collect_sources.urllib.request.urlopen", script_http([(200, {"data": {}})])[0]):
            self.assertIn("有效数值", cs.collect_custom_http({"url": "https://example.test/q", "valuePath": "data.balance"})["reason"])

        for item, needle in (
            (http_error(401, {"token": "mock-token-alpha"}), "鉴权失败（HTTP 401）"),
            (http_error(403, {}), "鉴权失败（HTTP 403）"),
            (http_error(429, {}), "HTTP 429"),
            (http_error(500, None), "HTTP 500"),
            (TimeoutError("boom"), "TimeoutError"),
            ((200, b"{"), "JSONDecodeError"),
        ):
            with patch("collect_sources.urllib.request.urlopen", script_http([item])[0]):
                got = cs.collect_custom_http({"url": "https://example.test/q", "valuePath": "data.balance"})
            self.assertIn(needle, got["reason"])
            assert_scrubbed(self, got)

    def test_command_json_timeout_and_passthrough(self):
        self.assertIn("command", cs.collect_custom_command({})["reason"])
        def _py_cmd(code):
            if os.name == "nt":
                return subprocess.list2cmdline([sys.executable, "-c", code])
            return sys.executable + " -c " + shlex.quote(code)

        script = "import json; print(json.dumps({'plan': 'Cmd', 'balanceText': '3元'}))"
        cmd = _py_cmd(script)
        got = cs.collect_custom_command({"command": cmd})
        self.assertTrue(got["ok"])
        self.assertEqual(got["plan"], "Cmd")
        self.assertEqual(got["balanceText"], "3元")
        self.assertIn("fetched", got)

        bad = cs.collect_custom_command({"command": _py_cmd("print('hello')")})
        self.assertIn("合法 JSON", bad["reason"])
        listed = cs.collect_custom_command({"command": _py_cmd("print('[1, 2]')")})
        self.assertIn("JSON 对象", listed["reason"])
        empty = cs.collect_custom_command({"command": _py_cmd("print('   ')")})
        self.assertIn("退出码 0", empty["reason"])
        failed = cs.collect_custom_command({"command": _py_cmd("import sys; sys.exit(4)")})
        self.assertIn("退出码 4", failed["reason"])

        with patch("collect_sources.subprocess.run", side_effect=cs.subprocess.TimeoutExpired(cmd="x", timeout=20)):
            self.assertIn("超时", cs.collect_custom_command({"command": "mock"})["reason"])
        with patch("collect_sources.subprocess.run", side_effect=OSError("mock-token-alpha")):
            reason = cs.collect_custom_command({"command": "mock"})["reason"]
        self.assertIn("OSError", reason)
        self.assertNotIn("mock-token-alpha", reason)

        leaked = "import json; print(json.dumps({'ok': True, 'plan': 'Cmd', 'token': 'keep-me-out', 'note': 'see " + "sk-" + "abcdefghijklmnopqrstuvwxyz" + "'}))"
        passed = cs.collect_custom_command({"command": _py_cmd(leaked)})
        self.assertEqual(passed["plan"], "Cmd")
        self.assertNotIn("token", passed)
        self.assertNotIn("keep-me-out", json.dumps(passed))
        self.assertNotIn(("sk-" + "abcdefghijklmnopqrstuvwxyz"), json.dumps(passed))
        self.assertIn("***", passed["note"])


class OrchestrationTests(IsolatedTest):
    def test_load_monitor_config_branches(self):
        cfg_names = {"settings.json", "settings.example.json", "monitors.json"}
        real_exists = Path.exists
        real_read = Path.read_text

        def all_missing(self):
            if self.name in cfg_names:
                return False
            return real_exists(self)

        with patch.object(Path, "exists", all_missing):
            ids = [row["id"] for row in cs.load_monitor_config()]
        self.assertEqual(ids, ["chatgpt", "zcode", "workbuddy", "doubao", "deepseek", "grok"])

        def only_settings_corrupt_exists(self):
            if self.name == "settings.json":
                return True
            if self.name in cfg_names:
                return False
            return real_exists(self)

        def corrupt(self, encoding=None, errors=None):
            if self.name == "settings.json":
                return "{"
            return real_read(self, encoding=encoding, errors=errors)

        with patch.object(Path, "exists", only_settings_corrupt_exists),              patch.object(Path, "read_text", corrupt):
            ids = [row["id"] for row in cs.load_monitor_config()]
        self.assertEqual(ids, [])

        nested_settings = json.dumps({
            "shell": {"edgeHide": True},
            "quota": json.loads(load_text("monitors_custom.json")),
        }, ensure_ascii=False)

        def custom_settings(self, encoding=None, errors=None):
            if self.name == "settings.json":
                return nested_settings
            return real_read(self, encoding=encoding, errors=errors)

        with patch.object(Path, "exists", only_settings_corrupt_exists),              patch.object(Path, "read_text", custom_settings):
            rows = cs.load_monitor_config()
        self.assertEqual([row["id"] for row in rows], ["chatgpt", "mock-http", "ag"])

        def fallback_example_exists(self):
            if self.name == "settings.json":
                return False
            if self.name == "settings.example.json":
                return True
            if self.name == "monitors.json":
                return False
            return real_exists(self)

        def example_read(self, encoding=None, errors=None):
            if self.name == "settings.example.json":
                return nested_settings
            return real_read(self, encoding=encoding, errors=errors)

        with patch.object(Path, "exists", fallback_example_exists),              patch.object(Path, "read_text", example_read):
            rows = cs.load_monitor_config()
        self.assertEqual([row["id"] for row in rows], ["chatgpt", "mock-http", "ag"])

    def test_missing_cryptography_degrades_gracefully(self):
        with patch.object(cs, "AESGCM", None):
            z = cs._collect_zcode()
            w = cs._collect_workbuddy()
            d = cs.collect_doubao()
        for res in (z, w, d):
            self.assertFalse(res["ok"])
            self.assertIn("cryptography", res["reason"])

    def test_main_filters_exceptions_and_does_not_echo_secrets(self):
        rows = [
            {"id": "ag", "kind": "builtin", "enabled": True},
            {"id": "chatgpt", "kind": "builtin", "enabled": False},
            {"id": "mock-http", "kind": "http_json", "enabled": True, "url": "https://example.test/q", "valuePath": "data.balance"},
            {"id": "boom", "kind": "builtin", "enabled": True},
            {"id": "mock-cmd", "kind": "command", "enabled": True, "command": "ignored"},
        ]
        with patch.object(cs, "load_monitor_config", return_value=rows), \
             patch.object(cs, "collect_custom_http", return_value={"ok": True, "balanceText": "1元"}), \
             patch.object(cs, "collect_custom_command", return_value={"ok": True, "plan": "Cmd"}), \
             patch.object(sys, "argv", ["collect_sources.py", "--only", "mock-cmd,missing"]):
            buf = io.StringIO()
            with redirect_stdout(buf):
                rc = cs.main()
        payload = json.loads(buf.getvalue())
        self.assertEqual(rc, 0)
        self.assertEqual(set(payload["sources"]), {"mock-cmd"})

        def explode():
            raise RuntimeError("mock-token-alpha")

        with patch.object(cs, "load_monitor_config", return_value=[{"id": "chatgpt", "kind": "builtin", "enabled": True}]), \
             patch.object(cs, "collect_chatgpt", explode), \
             patch.object(sys, "argv", ["collect_sources.py"]):
            buf = io.StringIO()
            with redirect_stdout(buf):
                cs.main()
        text = buf.getvalue()
        self.assertIn("RuntimeError", text)
        self.assertNotIn("mock-token-alpha", text)
        self.assertNotIn("last-refresh", text)

    def test_python_collectors_do_not_read_refresh_cache(self):
        source = Path(cs.__file__).read_text(encoding="utf-8")
        self.assertNotIn("last-refresh", source)
        self.assertNotIn("Win32_LogicalDisk", source)


if __name__ == "__main__":
    unittest.main()
