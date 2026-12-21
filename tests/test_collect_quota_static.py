# -*- coding: utf-8 -*-
"""Static contract for collect/Collect-Quota.ps1 and Start-DesktopMonitor.ps1.

Executing either script would touch local machine state or credentials.
These tests lock the offline-visible safety, encoding, and parser guards in source.
"""
from __future__ import annotations

import re
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
COLLECT_SCRIPT = ROOT / "collect" / "Collect-Quota.ps1"
START_SCRIPT = ROOT / "Start-DesktopMonitor.ps1"


class CollectQuotaStaticTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.raw = COLLECT_SCRIPT.read_bytes()
        cls.text = cls.raw.decode("utf-8-sig")

    def test_utf8_encoding_and_structure(self):
        self.assertGreater(len(self.text), 5000)
        self.assertIn("$ErrorActionPreference", self.text)
        self.assertIn("refresh-result", self.text)

    def test_required_parser_functions_exist(self):
        for name in (
            "function Get-NowIso",
            "function Load-MonitorConfig",
            "function Get-Disks",
            "function Format-GB",
            "function Read-Percent",
            "function Find-Remaining",
            "function Find-Reset",
            "function Test-ValidReset",
            "function Test-SlidingFull",
            "function Get-WindowLabel",
            "function Read-Bucket",
            "function Parse-AgyResult",
            "function Parse-PythonSources",
            "function Walk-AgyGroups",
        ):
            self.assertIn(name, self.text, name)

    def test_disk_math_and_alert_thresholds_are_guarded(self):
        self.assertRegex(self.text, r"\$disk\.Size\s*-le\s*0")
        self.assertRegex(self.text, r"FreeSpace\s*/\s*\$disk\.Size")
        self.assertIn("未读到配置盘符", self.text)
        self.assertRegex(self.text, r'if \(\$id -eq "C"\) \{ 80 \} else \{ 90 \}')
        self.assertIn("DriveType=3", self.text)

    def test_agy_degrades_without_adopting_partial_results(self):
        for phrase in (
            "未找到 agy",
            "agy 启动失败",
            "agy 取数超时，未采用未完成结果",
            "agy 未成功结束",
            "agy 标准输出为空",
            "agy 输出 JSON 解析失败，已保留上次",
            "sliding-full",
            "invalid-reset",
            "missing-remaining",
            "多平台采集超时，已保留上次",
            "多平台采集结果 JSON 解析失败",
            "多平台采集结果缺少该项",
        ):
            self.assertIn(phrase, self.text, phrase)

    def test_reset_and_sliding_full_rules(self):
        self.assertIn("if ($utc.Year -le 1970)", self.text)
        self.assertIn("2020-01-01T00:00:00Z", self.text)
        self.assertIn("AddDays(45)", self.text)
        self.assertIn('if ($label -eq "5 小时")', self.text)
        self.assertIn('if ($label -eq "周额度")', self.text)
        self.assertRegex(self.text, r"Abs\(\$delta\.TotalHours - 5\)")
        self.assertRegex(self.text, r"Abs\(\$delta\.TotalDays - 7\)")

    def test_uses_local_timezone_offset(self):
        self.assertIn("[DateTimeOffset]::Now", self.text)
        self.assertNotIn("China Standard Time", self.text)

    def test_script_does_not_name_credential_headers(self):
        for word in ("Authorization", "Cookie", "access_token", "api_key", "DEEPSEEK_API_KEY"):
            self.assertNotIn(word, self.text, word)

    def test_config_and_payload_contract(self):
        self.assertIn("settings.json", self.text)
        self.assertIn("settings.example.json", self.text)
        self.assertIn('"refresh-result"', self.text)
        self.assertRegex(self.text, r"ConvertTo-Json -Depth 10 -Compress")


class StartDesktopMonitorStaticTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.text = START_SCRIPT.read_text(encoding="utf-8-sig")

    def test_encoding_and_structure(self):
        self.assertEqual(self.text.count("{"), self.text.count("}"))
        self.assertIn("$ErrorActionPreference = 'Stop'", self.text)
        self.assertIn("function Find-Csc", self.text)

    def test_utf8_csc_compile_flag_and_safe_config_bootstrap(self):
        self.assertIn("/codepage:65001", self.text)
        self.assertIn("settings.example.json", self.text)
        self.assertIn("DesktopMonitorHost.cs", self.text)
        self.assertIn("DesktopMonitor.exe", self.text)

    def test_no_hardcoded_user_path_or_secrets(self):
        user_path_re = re.compile(r"[A-Za-z]:\\Us" + r"ers\\", re.I)
        self.assertIsNone(user_path_re.search(self.text))
        for word in ("Authorization", "Cookie", "access_token", "DEEPSEEK_API_KEY"):
            self.assertNotIn(word, self.text, word)


if __name__ == "__main__":
    unittest.main()
