# -*- coding: utf-8 -*-
"""Offline tests for the stdio MCP server. Config and snapshots stay in temp dirs."""
from __future__ import annotations

import io
import json
import subprocess
import sys
from pathlib import Path
from unittest.mock import patch

_HERE = Path(__file__).resolve().parent
_ROOT = _HERE.parent
for _p in (str(_ROOT), str(_ROOT / "collect"), str(_HERE)):
    if _p not in sys.path:
        sys.path.insert(0, _p)

import mcp_server as mcp
import unittest


TOOL_NAMES = [
    "quota_get_status",
    "quota_list_monitors",
    "quota_toggle_monitor",
    "quota_upsert_monitor",
    "quota_remove_monitor",
    "quota_set_disks",
    "quota_set_poll_interval",
    "quota_refresh_now",
]


def tool_text(result):
    body = json.loads(result["content"][0]["text"])
    return body, result["isError"]


class McpTest(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(self.id().replace(".", "_"))
        # unique temp under the system temp via TemporaryDirectory
        import tempfile
        self._td = tempfile.TemporaryDirectory()
        root = Path(self._td.name)
        self.old = (mcp.SETTINGS_PATH, mcp.EXAMPLE_SETTINGS_PATH, mcp.CONFIG_PATH, mcp.LAST_REFRESH_PATH, mcp.COLLECT_SCRIPT)
        mcp.SETTINGS_PATH = root / "config" / "settings.json"
        mcp.EXAMPLE_SETTINGS_PATH = root / "config" / "settings.example.json"
        mcp.CONFIG_PATH = mcp.SETTINGS_PATH
        mcp.LAST_REFRESH_PATH = root / "scratch" / "last-refresh.json"
        mcp.COLLECT_SCRIPT = root / "Collect-Quota.ps1"
        repo_data = (_ROOT / "data").resolve()
        self.assertFalse(str(mcp.LAST_REFRESH_PATH.resolve()).startswith(str(repo_data) + "/") or mcp.LAST_REFRESH_PATH.resolve() == repo_data)

    def tearDown(self):
        mcp.SETTINGS_PATH, mcp.EXAMPLE_SETTINGS_PATH, mcp.CONFIG_PATH, mcp.LAST_REFRESH_PATH, mcp.COLLECT_SCRIPT = self.old
        self._td.cleanup()

    def test_tool_registry_and_schemas(self):
        self.assertEqual([t["name"] for t in mcp.TOOLS], TOOL_NAMES)
        required = {
            "quota_get_status": [],
            "quota_list_monitors": [],
            "quota_toggle_monitor": ["id", "enabled"],
            "quota_upsert_monitor": ["id", "title"],
            "quota_remove_monitor": ["id"],
            "quota_set_disks": ["disks"],
            "quota_set_poll_interval": ["pollSeconds"],
            "quota_refresh_now": [],
        }
        for tool in mcp.TOOLS:
            self.assertTrue(tool["description"])
            schema = tool["inputSchema"]
            self.assertEqual(schema["type"], "object")
            self.assertEqual(schema.get("required", []), required[tool["name"]])
            blob = json.dumps(tool, ensure_ascii=False)
            self.assertNotIn("mock-token-alpha", blob)
            self.assertNotRegex(blob, r"[A-Za-z]:\\Users\\")

    def test_status_list_are_read_only(self):
        def explode(*args, **kwargs):
            raise AssertionError("read-only tool wrote config")

        with patch.object(mcp, "save_config", explode), patch.object(mcp, "run_collect_now", explode):
            body, is_error = tool_text(mcp.handle_tool_call("quota_get_status", {}))
            self.assertFalse(body["ok"])
            self.assertIn("last-refresh", body["reason"])
            self.assertTrue(is_error)
            body, is_error = tool_text(mcp.handle_tool_call("quota_get_status", {"refresh": "false"}))
            self.assertTrue(is_error)
            self.assertFalse(body["ok"])

        with patch.object(mcp, "save_config", explode):
            body, is_error = tool_text(mcp.handle_tool_call("quota_list_monitors", None))
        self.assertFalse(is_error)
        self.assertEqual(body["pollSeconds"], 300)
        self.assertIn("chatgpt", {s["id"] for s in body["sources"]})

        mcp.LAST_REFRESH_PATH.parent.mkdir(parents=True)
        mcp.LAST_REFRESH_PATH.write_text("{", encoding="utf-8")
        body, is_error = tool_text(mcp.handle_tool_call("quota_get_status", {"refresh": False}))
        self.assertFalse(body["ok"])
        self.assertIn("JSONDecodeError", body["reason"])
        self.assertTrue(is_error)

        snapshot = {
            "ok": True,
            "type": "refresh-result",
            "sources": {"chatgpt": {"ok": True, "plan": "Plus"}},
            "disks": {"items": []},
        }
        mcp.LAST_REFRESH_PATH.write_text(json.dumps(snapshot), encoding="utf-8")
        body, is_error = tool_text(mcp.handle_tool_call("quota_get_status", {}))
        self.assertFalse(is_error)
        self.assertEqual(body["sources"]["chatgpt"]["plan"], "Plus")

    def test_refresh_paths_do_not_echo_stderr(self):
        def fake_run(args, **kwargs):
            tmp = mcp.LAST_REFRESH_PATH.with_name("last-refresh.mcp.tmp.json")
            tmp.parent.mkdir(parents=True, exist_ok=True)
            tmp.write_text(json.dumps({
                "type": "refresh-result",
                "ok": True,
                "attemptedAt": "2026-12-07T00:00:00+08:00",
                "disks": {"items": [{"id": "C"}]},
                "sources": {"chatgpt": {"ok": False, "reason": "未登录"}},
            }), encoding="utf-8")
            return subprocess.CompletedProcess(args, 0, stdout="", stderr="mock-token-alpha")

        mcp.COLLECT_SCRIPT.write_text("# fictional\n", encoding="utf-8")
        with patch("mcp_server.subprocess.run", fake_run):
            data = mcp.run_collect_now()
        self.assertTrue(data["ok"])
        self.assertTrue(mcp.LAST_REFRESH_PATH.exists())
        self.assertNotIn("mock-token-alpha", json.dumps(data))
        self.assertFalse(mcp.LAST_REFRESH_PATH.with_name("last-refresh.mcp.tmp.json").exists())

        with patch.object(mcp, "run_collect_now", return_value=data):
            body, is_error = tool_text(mcp.handle_tool_call("quota_refresh_now", {}))
        self.assertFalse(is_error)
        self.assertEqual(body["disksCount"], 1)
        self.assertEqual(body["sources"]["chatgpt"]["reason"], "未登录")

        with patch.object(mcp, "run_collect_now", return_value={"ok": False, "reason": "采集脚本超时（135s）"}):
            body, is_error = tool_text(mcp.handle_tool_call("quota_get_status", {"refresh": True}))
        self.assertTrue(is_error)
        self.assertIn("超时", body["reason"])

        with patch.object(mcp, "run_collect_now", return_value={"ok": True, "sources": {"chatgpt": "bad"}, "disks": {"items": []}}):
            with self.assertRaises(AttributeError):
                mcp.handle_tool_call("quota_refresh_now", {})

    def test_collect_now_failures(self):
        missing = mcp.run_collect_now()
        self.assertIn("Collect-Quota.ps1", missing["reason"])
        mcp.COLLECT_SCRIPT.write_text("# fictional\n", encoding="utf-8")

        with patch("mcp_server.subprocess.run", side_effect=subprocess.TimeoutExpired("powershell.exe", 135)):
            self.assertIn("135s", mcp.run_collect_now()["reason"])

        def fail(args, **kwargs):
            return subprocess.CompletedProcess(args, 7, stdout="", stderr="mock-token-alpha")

        with patch("mcp_server.subprocess.run", fail):
            reason = mcp.run_collect_now()["reason"]
        self.assertIn("退出码 7", reason)
        self.assertNotIn("mock-token-alpha", reason)

        def bad_json(args, **kwargs):
            tmp = mcp.LAST_REFRESH_PATH.with_name("last-refresh.mcp.tmp.json")
            tmp.parent.mkdir(parents=True, exist_ok=True)
            tmp.write_text("not-json mock-token-alpha", encoding="utf-8")
            return subprocess.CompletedProcess(args, 0, "", "")

        with patch("mcp_server.subprocess.run", bad_json):
            reason = mcp.run_collect_now()["reason"]
        self.assertIn("JSONDecodeError", reason)
        self.assertNotIn("mock-token-alpha", reason)

        def wrong_type(args, **kwargs):
            tmp = mcp.LAST_REFRESH_PATH.with_name("last-refresh.mcp.tmp.json")
            tmp.parent.mkdir(parents=True, exist_ok=True)
            tmp.write_text(json.dumps({"type": "other", "ok": True}), encoding="utf-8")
            return subprocess.CompletedProcess(args, 0, "", "")

        with patch("mcp_server.subprocess.run", wrong_type):
            self.assertIn("无法识别", mcp.run_collect_now()["reason"])

    def test_toggle_validation(self):
        body, is_error = tool_text(mcp.handle_tool_call("quota_toggle_monitor", {}))
        self.assertTrue(is_error)
        self.assertIn("缺少 id", body["error"])

        body, is_error = tool_text(mcp.handle_tool_call("quota_toggle_monitor", {"id": "missing", "enabled": False}))
        self.assertTrue(is_error)
        self.assertIn("未找到", body["error"])

        body, _ = tool_text(mcp.handle_tool_call("quota_toggle_monitor", {"id": "disks", "enabled": False}))
        self.assertFalse(body["showDisks"])
        body, _ = tool_text(mcp.handle_tool_call("quota_toggle_monitor", {"id": "edgeHide", "enabled": "false"}))
        self.assertFalse(body["edgeHide"])
        body, _ = tool_text(mcp.handle_tool_call("quota_toggle_monitor", {"id": "edgeHide", "enabled": "true"}))
        self.assertTrue(body["edgeHide"])
        body, is_error = tool_text(mcp.handle_tool_call("quota_toggle_monitor", {"id": "edgeHide", "enabled": "nope"}))
        self.assertTrue(is_error)
        self.assertIn("true 或 false", body["error"])
        saved_edge = json.loads(mcp.CONFIG_PATH.read_text(encoding="utf-8"))
        self.assertTrue(saved_edge["shell"]["edgeHide"])

        body, _ = tool_text(mcp.handle_tool_call("quota_toggle_monitor", {"id": "chatgpt", "enabled": False}))
        self.assertFalse(body["source"]["enabled"])
        saved = json.loads(mcp.CONFIG_PATH.read_text(encoding="utf-8"))
        chatgpt = next(s for s in saved["quota"]["sources"] if s["id"] == "chatgpt")
        self.assertFalse(chatgpt["enabled"])

    def test_corrupt_config_stays_disabled_and_unwritten(self):
        mcp.CONFIG_PATH.parent.mkdir(parents=True, exist_ok=True)
        original = "{ this is not json"
        mcp.CONFIG_PATH.write_text(original, encoding="utf-8")
        body, is_error = tool_text(mcp.handle_tool_call("quota_list_monitors", {}))
        self.assertFalse(is_error)
        self.assertIn("损坏", body.get("configError", ""))
        self.assertFalse(body["showDisks"])
        self.assertTrue(body["sources"])
        self.assertTrue(all(s.get("enabled") is False for s in body["sources"]))
        self.assertEqual(mcp.CONFIG_PATH.read_text(encoding="utf-8"), original)

    def test_upsert_rejects_secret_keys_and_validates(self):
        for key in ("token", "apiKey", "API_KEY", "secret", "password", "Cookie", "Authorization", "auth"):
            before = mcp.CONFIG_PATH.exists()
            body, is_error = tool_text(mcp.handle_tool_call("quota_upsert_monitor", {
                "id": "mock-http",
                "title": "Mock",
                "kind": "http_json",
                "url": "https://example.test/q",
                key: "mock-token-alpha",
            }))
            self.assertTrue(is_error, key)
            self.assertIn(key, body["error"])
            self.assertEqual(mcp.CONFIG_PATH.exists(), before)

        body, is_error = tool_text(mcp.handle_tool_call("quota_upsert_monitor", {
            "id": "bad id",
            "title": "Mock",
            "kind": "http_json",
            "url": "https://example.test/q",
        }))
        self.assertTrue(is_error)
        self.assertIn("id", body["error"])

        for bad in ("", "a" * 33, "中文", "../x"):
            body, is_error = tool_text(mcp.handle_tool_call("quota_upsert_monitor", {
                "id": bad, "title": "T", "kind": "http_json", "url": "https://example.test/q",
            }))
            self.assertTrue(is_error, bad)

        body, is_error = tool_text(mcp.handle_tool_call("quota_upsert_monitor", {
            "id": "mock-http", "title": "Mock HTTP", "kind": "nope",
        }))
        self.assertTrue(is_error)
        self.assertIn("kind", body["error"])

        body, is_error = tool_text(mcp.handle_tool_call("quota_upsert_monitor", {
            "id": "mock-http", "title": "Mock HTTP", "kind": "http_json",
        }))
        self.assertTrue(is_error)
        self.assertIn("url", body["error"])

        body, is_error = tool_text(mcp.handle_tool_call("quota_upsert_monitor", {
            "id": "mock-cmd", "title": "Mock Cmd", "kind": "command",
        }))
        self.assertTrue(is_error)
        self.assertIn("command", body["error"])

        ran = {"hit": False}

        def boom(*args, **kwargs):
            ran["hit"] = True
            raise AssertionError("upsert must not execute command")

        with patch("mcp_server.subprocess.run", boom):
            body, is_error = tool_text(mcp.handle_tool_call("quota_upsert_monitor", {
                "id": "mock-http",
                "title": "  Mock HTTP  ",
                "short": "123456789",
                "kind": "http_json",
                "url": "https://example.test/quota",
                "authEnv": "MOCK_QUOTA_TOKEN",
                "access_token": "mock-token-alpha",
                "enabled": True,
                "note": "",
                "command": "",
            }))
        self.assertFalse(is_error)
        self.assertFalse(ran["hit"])
        self.assertEqual(body["action"], "created")
        self.assertEqual(body["source"]["short"], "12345678")
        self.assertEqual(body["source"]["authEnv"], "MOCK_QUOTA_TOKEN")
        self.assertNotIn("access_token", body["source"])
        self.assertNotIn("note", body["source"])
        self.assertEqual(body["source"]["url"], "https://example.test/quota")
        saved = mcp.CONFIG_PATH.read_text(encoding="utf-8")
        self.assertNotIn("access_token", saved)

        body, is_error = tool_text(mcp.handle_tool_call("quota_upsert_monitor", {
            "id": "mock-http",
            "title": "Mock HTTP",
            "url": "https://example.test/quota?key=mock-token-alpha",
            "note": ("sk-" + "abcdefghijklmnopqrstuvwxyz"),
            "command": ("echo " + "sk-" + "abcdefghijklmnopqrstuvwxyz"),
        }))
        self.assertTrue(is_error)
        self.assertIn("疑似密钥", body["error"])
        saved = mcp.CONFIG_PATH.read_text(encoding="utf-8")
        self.assertNotIn("mock-token-alpha", saved)
        self.assertNotIn(("sk-" + "abcdefghijklmnopqrstuvwxyz"), saved)

        body, is_error = tool_text(mcp.handle_tool_call("quota_upsert_monitor", {
            "id": "mock-http",
            "title": "Mock HTTP",
            "enabled": "false",
        }))
        self.assertFalse(is_error)
        self.assertFalse(body["source"]["enabled"])

        body, _ = tool_text(mcp.handle_tool_call("quota_upsert_monitor", {
            "id": "chatgpt",
            "title": "ChatGPT / Codex",
            "kind": "command",
            "command": "echo hi",
        }))
        self.assertEqual(body["source"]["kind"], "builtin")
        self.assertEqual(body["action"], "updated")

        body, is_error = tool_text(mcp.handle_tool_call("quota_remove_monitor", {"id": "chatgpt"}))
        self.assertTrue(is_error)
        self.assertIn("内置源", body["error"])
        body, is_error = tool_text(mcp.handle_tool_call("quota_remove_monitor", {}))
        self.assertTrue(is_error)
        body, is_error = tool_text(mcp.handle_tool_call("quota_remove_monitor", {"id": "nope"}))
        self.assertTrue(is_error)
        body, is_error = tool_text(mcp.handle_tool_call("quota_remove_monitor", {"id": "mock-http"}))
        self.assertFalse(is_error)
        self.assertEqual(body["removed"], "mock-http")
        saved = json.loads(mcp.CONFIG_PATH.read_text(encoding="utf-8"))
        self.assertFalse(any(s.get("id") == "mock-http" for s in saved["quota"]["sources"]))

    def test_disks_and_poll(self):
        body, is_error = tool_text(mcp.handle_tool_call("quota_set_disks", {"disks": "C"}))
        self.assertTrue(is_error)
        body, is_error = tool_text(mcp.handle_tool_call("quota_set_disks", {"disks": []}))
        self.assertTrue(is_error)
        body, is_error = tool_text(mcp.handle_tool_call("quota_set_disks", {"disks": [
            {"id": "11"},
            "bad",
            {"id": "c:", "alertUsed": 5, "enabled": False},
            {"id": "c", "alertUsed": 1},
            {"id": "d", "alertUsed": "nope"},
            {"id": "e", "alertUsed": 150},
            {"id": "f", "enabled": "false"},
            {"id": "g", "enabled": "true"},
        ]}))
        self.assertFalse(is_error)
        by_id = {d["id"]: d for d in body["disks"]}
        self.assertEqual(set(by_id), {"C", "D", "E", "F", "G"})
        self.assertFalse(by_id["F"]["enabled"])
        self.assertTrue(by_id["G"]["enabled"])
        self.assertEqual(by_id["C"]["alertUsed"], 10)
        self.assertFalse(by_id["C"]["enabled"])
        self.assertEqual(by_id["D"]["alertUsed"], 90)
        self.assertEqual(by_id["E"]["alertUsed"], 99)

        body, _ = tool_text(mcp.handle_tool_call("quota_set_poll_interval", {}))
        self.assertEqual(body["pollSeconds"], 300)
        body, _ = tool_text(mcp.handle_tool_call("quota_set_poll_interval", {"pollSeconds": 10}))
        self.assertEqual(body["pollSeconds"], 60)
        body, _ = tool_text(mcp.handle_tool_call("quota_set_poll_interval", {"pollSeconds": 999999}))
        self.assertEqual(body["pollSeconds"], 43200)
        body, _ = tool_text(mcp.handle_tool_call("quota_set_poll_interval", {"pollSeconds": 900}))
        self.assertEqual(body["pollSeconds"], 900)
        body, is_error = tool_text(mcp.handle_tool_call("quota_set_poll_interval", {"pollSeconds": "60.5"}))
        self.assertTrue(is_error)
        body, is_error = tool_text(mcp.handle_tool_call("quota_set_poll_interval", {"pollSeconds": None}))
        self.assertTrue(is_error)
        body, _ = tool_text(mcp.handle_tool_call("quota_set_poll_interval", {"pollSeconds": True}))
        self.assertEqual(body["pollSeconds"], 60)

    def test_unknown_tool_shape(self):
        body, is_error = tool_text(mcp.handle_tool_call("quota_nope", {}))
        self.assertTrue(is_error)
        self.assertIn("未知工具", body["error"])
        body, is_error = tool_text(mcp.handle_tool_call("quota_list_monitors", {"ignored": 1}))
        self.assertFalse(is_error)

    def test_jsonrpc_dispatch_and_framing(self):
        init = mcp.dispatch_rpc({"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {"protocolVersion": "2025-03-26"}})
        self.assertEqual(init["result"]["protocolVersion"], "2025-03-26")
        self.assertEqual(init["result"]["serverInfo"]["name"], "desktop-monitor-mcp")
        fallback = mcp.dispatch_rpc({"jsonrpc": "2.0", "id": 2, "method": "initialize", "params": {"protocolVersion": "1999-01-01"}})
        self.assertEqual(fallback["result"]["protocolVersion"], "2024-11-05")
        self.assertIsNone(mcp.dispatch_rpc({"jsonrpc": "2.0", "method": "ping"}))
        ping = mcp.dispatch_rpc({"jsonrpc": "2.0", "id": 0, "method": "ping"})
        self.assertEqual(ping["id"], 0)
        self.assertEqual(ping["result"], {})
        listed = mcp.dispatch_rpc({"jsonrpc": "2.0", "id": 3, "method": "tools/list"})
        self.assertEqual([t["name"] for t in listed["result"]["tools"]], TOOL_NAMES)
        missing = mcp.dispatch_rpc({"jsonrpc": "2.0", "id": "x", "method": "nope"})
        self.assertEqual(missing["error"]["code"], -32601)
        resources = mcp.dispatch_rpc({"jsonrpc": "2.0", "id": 4, "method": "resources/list"})
        uris = [r["uri"] for r in resources["result"]["resources"]]
        self.assertEqual(uris, ["quota://config/monitors", "quota://status/latest"])
        unknown = mcp.dispatch_rpc({"jsonrpc": "2.0", "id": 5, "method": "resources/read", "params": {"uri": "quota://secret"}})
        self.assertEqual(unknown["error"]["code"], -32602)
        cfg = mcp.dispatch_rpc({"jsonrpc": "2.0", "id": 6, "method": "resources/read", "params": {"uri": "quota://config/monitors"}})
        self.assertIn("pollSeconds", cfg["result"]["contents"][0]["text"])
        status = mcp.dispatch_rpc({"jsonrpc": "2.0", "id": 7, "method": "resources/read", "params": {"uri": "quota://status/latest"}})
        self.assertIn("last-refresh", status["result"]["contents"][0]["text"])
        called = mcp.dispatch_rpc({"jsonrpc": "2.0", "id": 8, "method": "tools/call", "params": {"name": "quota_nope", "arguments": {}}})
        self.assertTrue(called["result"]["isError"])
        with self.assertRaises(AttributeError):
            mcp.dispatch_rpc({"jsonrpc": "2.0", "id": 9, "method": "tools/call", "params": {"name": "quota_get_status", "arguments": ["nope"]}})

        src = io.BytesIO(b"\n\n" + json.dumps({"id": 1}).encode() + b"\n")
        msg, mode = mcp._read_message(src)
        self.assertEqual(mode, "ndjson")
        self.assertEqual(msg["id"], 1)
        payload = json.dumps({"id": 2, "method": "ping"}).encode()
        framed = io.BytesIO(b"Content-Length: %d\r\n\r\n" % len(payload) + payload)
        msg, mode = mcp._read_message(framed)
        self.assertEqual(mode, "lsp")
        self.assertEqual(msg["method"], "ping")
        with self.assertRaises(json.JSONDecodeError):
            mcp._read_message(io.BytesIO(b"not-json\n"))
        out = io.BytesIO()
        mcp._write_message(out, {"id": 1}, "ndjson")
        mcp._write_message(out, {"id": 2}, "lsp")
        raw = out.getvalue()
        self.assertTrue(raw.startswith(b'{"id": 1}\nContent-Length:'))

    def test_main_loop_and_self_test(self):
        stdin = io.BytesIO(b"not-json\n" + json.dumps({"jsonrpc": "2.0", "id": 1, "method": "ping"}).encode() + b"\n")
        stdout = io.BytesIO()

        class FakeIn:
            def __init__(self, buf):
                self.buffer = buf

        class FakeOut:
            def __init__(self, buf):
                self.buffer = buf

        with patch.object(sys, "stdin", FakeIn(stdin)), patch.object(sys, "stdout", FakeOut(stdout)), \
             patch.object(sys, "argv", ["mcp_server.py"]):
            rc = mcp.main()
        self.assertEqual(rc, 0)
        text = stdout.getvalue().decode("utf-8")
        self.assertIn("-32700", text)
        self.assertIn('"result": {}', text)

        buf = io.StringIO()
        with patch.object(sys, "argv", ["mcp_server.py", "--self-test"]), patch("sys.stdout", buf):
            rc = mcp.self_test()
        self.assertEqual(rc, 0)
        info = json.loads(buf.getvalue())
        self.assertTrue(info["ok"])
        self.assertEqual(info["toolsCount"], 8)
        self.assertEqual(info["tools"], TOOL_NAMES)

    def test_settings_json_preserves_other_sections(self):
        mcp.SETTINGS_PATH.parent.mkdir(parents=True, exist_ok=True)
        mcp.SETTINGS_PATH.write_text(
            json.dumps({"shell": {"edgeHide": False, "activeTab": "proc"}, "proc": {"allowKill": False}}, ensure_ascii=False),
            encoding="utf-8",
        )
        body, is_error = tool_text(mcp.handle_tool_call("quota_set_poll_interval", {"pollSeconds": 600}))
        self.assertFalse(is_error)
        self.assertEqual(body["pollSeconds"], 600)
        saved = json.loads(mcp.SETTINGS_PATH.read_text(encoding="utf-8"))
        self.assertEqual(saved["proc"]["allowKill"], False)
        self.assertEqual(saved["shell"]["activeTab"], "proc")
        self.assertEqual(saved["quota"]["pollSeconds"], 600)

    def test_stdio_subprocess_lifecycle_zero_resource_warning(self):
        script = _ROOT / "collect" / "mcp_server.py"
        messages = [
            {"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {"protocolVersion": "2024-11-05"}},
            {"jsonrpc": "2.0", "method": "notifications/initialized"},
            {"jsonrpc": "2.0", "id": 2, "method": "tools/list"},
            {"jsonrpc": "2.0", "id": 3, "method": "tools/call", "params": {"name": "quota_set_disks", "arguments": {"disks": "bad"}}},
            {"jsonrpc": "2.0", "id": 4, "method": "tools/call", "params": {"name": "no_such_tool", "arguments": {}}},
        ]
        stdin_blob = "".join(json.dumps(m, ensure_ascii=False) + "\n" for m in messages)
        with subprocess.Popen(
            [sys.executable, str(script)],
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            encoding="utf-8",
        ) as proc:
            out, err = proc.communicate(stdin_blob, timeout=15)
            rc = proc.returncode
        self.assertEqual(rc, 0, err)
        self.assertEqual(err.strip(), "")
        responses = [json.loads(line) for line in out.splitlines() if line.strip()]
        by_id = {r["id"]: r for r in responses}
        self.assertEqual(by_id[1]["result"]["serverInfo"]["name"], "desktop-monitor-mcp")
        self.assertEqual(len(by_id[2]["result"]["tools"]), len(TOOL_NAMES))
        self.assertTrue(by_id[3]["result"]["isError"])
        self.assertTrue(by_id[4]["result"]["isError"])


if __name__ == "__main__":
    unittest.main()
