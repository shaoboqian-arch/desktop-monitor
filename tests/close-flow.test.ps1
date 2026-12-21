# 桌面监控仪 — 后台安全关闭策略与脚本语法离线单测（100% 离线、不碰真实进程）
$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)

$passed = 0
$failed = 0

function Test-Case([string]$Name, [scriptblock]$Block) {
    try {
        & $Block
        Write-Host "  ok   $Name"
        $script:passed++
    } catch {
        Write-Host "  FAIL $Name"
        Write-Host "       $($_.Exception.Message)"
        $script:failed++
    }
}

function Assert-True([bool]$Cond, [string]$Msg) {
    if (-not $Cond) { throw $Msg }
}

$appJs = Get-Content -LiteralPath (Join-Path $Root "ui\proc\app.js") -Raw -Encoding UTF8
$judgeJs = Get-Content -LiteralPath (Join-Path $Root "ui\proc\judge.js") -Raw -Encoding UTF8
$hostCs = Get-Content -LiteralPath (Join-Path $Root "host\DesktopMonitorHost.cs") -Raw -Encoding UTF8

Test-Case "后台关闭默认开关 allowKill 为 false（默认只读）" {
    Assert-True ($appJs -match "allowKill\s*:\s*false") "DEFAULT_CFG 中未找到 allowKill: false"
}

Test-Case "关闭按钮或动作受 allowKill 开关门控" {
    Assert-True ($appJs -match "cfg\.allowKill") "ui/proc/app.js 未发现 cfg.allowKill 门控引用"
}

Test-Case "judge.js 硬保护白名单覆盖核心系统进程与自身进程" {
    foreach ($proc in @("explorer", "svchost", "dwm", "csrss", "lsass", "procmonitor", "quotamonitor", "desktopmonitor")) {
        Assert-True ($judgeJs -match ('"' + [regex]::Escape($proc) + '"')) "HARD_VETO 缺少保护进程: $proc"
    }
}

Test-Case "judge.js 对 sys/drv/sec 三类强制保留" {
    Assert-True ($judgeJs -match "KEEP_WHY\[cat\]") "缺少 KEEP_WHY[cat] 一票否决"
    foreach ($cat in @("sys:", "drv:", "sec:")) {
        Assert-True ($judgeJs.Contains($cat)) "KEEP_WHY 缺少分类: $cat"
    }
}

Test-Case "宿主 CloseFlow 对空目标列表返回 denied 且包含 --close-selftest" {
    Assert-True ($hostCs -match "static class CloseFlow") "未找到 CloseFlow"
    Assert-True ($hostCs -match 'o\.Status\s*=\s*"denied"') "CloseFlow 缺少 denied 防护分支"
    Assert-True ($hostCs -match "--close-selftest") "宿主缺少 --close-selftest 入口"
}

Test-Case "PowerShell 关键脚本语法解析零错误（Collect-Quota.ps1 / Start-DesktopMonitor.ps1）" {
    foreach ($rel in @("collect\Collect-Quota.ps1", "Start-DesktopMonitor.ps1")) {
        $full = Join-Path $Root $rel
        $tokens = $null
        $errors = $null
        [System.Management.Automation.Language.Parser]::ParseFile($full, [ref]$tokens, [ref]$errors) | Out-Null
        Assert-True ($errors.Count -eq 0) ("$rel 存在 PowerShell 语法错误: " + ($errors | ForEach-Object { $_.Message } | Out-String))
    }
}

Write-Host ""
Write-Host "$passed/$($passed + $failed) passed"
if ($failed -gt 0) { exit 1 }
exit 0
