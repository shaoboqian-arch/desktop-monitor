# 桌面监控仪 — 额度本机取数（刷新和自动轮询都会跑这份脚本）
# 只写取到的实数。agy 与各平台均独立降级；没跑完或缺窗口的结果不采用。
# 密钥不写入 JSON、不写日志。
param(
    [string]$OutFile
)

$ErrorActionPreference = "Continue"
$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$AppRoot = if ((Split-Path -Leaf $ScriptDir) -ieq "collect") { Split-Path -Parent $ScriptDir } else { $ScriptDir }
$DataDir = Join-Path $AppRoot "data"
if (-not (Test-Path $DataDir)) {
    New-Item -ItemType Directory -Path $DataDir | Out-Null
}
if (-not $OutFile) {
    $OutFile = Join-Path $DataDir "last-refresh.json"
}

function Get-NowIso {
    return [DateTimeOffset]::Now.ToString("yyyy-MM-ddTHH:mm:sszzz")
}

function Format-GB([Int64]$bytes) {
    $gb = [math]::Round($bytes / 1GB, 1)
    if ($gb -eq [math]::Floor($gb)) {
        return ([int]$gb).ToString() + " GB"
    }
    return $gb.ToString("0.0", [System.Globalization.CultureInfo]::InvariantCulture) + " GB"
}

function ConvertTo-IsoTime($value) {
    if ($null -eq $value -or $value -eq "") { return $null }
    if ($value -is [DateTime]) {
        $local = [TimeZoneInfo]::ConvertTime($value, [TimeZoneInfo]::Local)
        return ([DateTimeOffset]$local).ToString("yyyy-MM-ddTHH:mm:sszzz")
    }
    $text = [string]$value
    $dto = [DateTimeOffset]::MinValue
    if ([DateTimeOffset]::TryParse($text, [ref]$dto)) {
        return $dto.ToLocalTime().ToString("yyyy-MM-ddTHH:mm:sszzz")
    }
    return $null
}

function ConvertFrom-Countdown([string]$text, [DateTime]$from) {
    if ([string]::IsNullOrWhiteSpace($text)) { return $null }
    $days = 0; $hours = 0; $mins = 0; $secs = 0
    $m = [regex]::Match($text, "(?i)(?:(\d+)\s*d(?:ays?)?)|(?:(\d+)\s*天)")
    if ($m.Success) { $days = [int]($(if ($m.Groups[1].Success) { $m.Groups[1].Value } else { $m.Groups[2].Value })) }
    $m = [regex]::Match($text, "(?i)(?:(\d+)\s*h(?:ours?)?)|(?:(\d+)\s*小时)")
    if ($m.Success) { $hours = [int]($(if ($m.Groups[1].Success) { $m.Groups[1].Value } else { $m.Groups[2].Value })) }
    $m = [regex]::Match($text, "(?i)(?:(\d+)\s*m(?:ins?|inutes?)?)|(?:(\d+)\s*分)")
    if ($m.Success) { $mins = [int]($(if ($m.Groups[1].Success) { $m.Groups[1].Value } else { $m.Groups[2].Value })) }
    $m = [regex]::Match($text, "(?i)(?:(\d+)\s*s(?:ecs?|econds?)?)|(?:(\d+)\s*秒)")
    if ($m.Success) { $secs = [int]($(if ($m.Groups[1].Success) { $m.Groups[1].Value } else { $m.Groups[2].Value })) }
    if (($days + $hours + $mins + $secs) -le 0) { return $null }
    return ConvertTo-IsoTime ($from.AddDays($days).AddHours($hours).AddMinutes($mins).AddSeconds($secs))
}

function Stop-ProcessTree([int]$procId) {
    if ($procId -le 0) { return }
    try {
        $k = New-Object System.Diagnostics.ProcessStartInfo
        $k.FileName = "taskkill.exe"
        $k.Arguments = "/T /F /PID $procId"
        $k.UseShellExecute = $false
        $k.CreateNoWindow = $true
        $kp = [System.Diagnostics.Process]::Start($k)
        if ($kp) { $kp.WaitForExit(3000) | Out-Null }
    } catch {}
}

function Load-MonitorConfig {
    $settingsPath = Join-Path $AppRoot "config\settings.json"
    $examplePath = Join-Path $AppRoot "config\settings.example.json"
    if (-not (Test-Path $settingsPath) -and (Test-Path $examplePath)) {
        try {
            $cfgDir = Split-Path -Parent $settingsPath
            if (-not (Test-Path $cfgDir)) { New-Item -ItemType Directory -Path $cfgDir | Out-Null }
            Copy-Item -LiteralPath $examplePath -Destination $settingsPath -Force
        } catch {}
    }
    $readPath = if (Test-Path $settingsPath) { $settingsPath } elseif (Test-Path $examplePath) { $examplePath } else { $null }
    if ($readPath) {
        try {
            $obj = (Get-Content -LiteralPath $readPath -Raw -Encoding UTF8) | ConvertFrom-Json
            if ($obj -and $obj.quota) { return $obj.quota }
            return $obj
        } catch {
            return $null
        }
    }
    $cfgPath = Join-Path $AppRoot "config\monitors.json"
    if (-not (Test-Path $cfgPath)) { return $null }
    try {
        return ((Get-Content -LiteralPath $cfgPath -Raw -Encoding UTF8) | ConvertFrom-Json)
    } catch {
        return $null
    }
}

function Get-Disks($cfg) {
    $diskConfigs = @()
    $configured = if ($cfg -and $cfg.disks) { @($cfg.disks) } else { @() }
    if ($configured.Count -gt 0) {
        foreach ($d in $configured) {
            if (-not $d -or -not $d.id) { continue }
            if ($null -ne $d.enabled -and -not [bool]$d.enabled) { continue }
            $th = 90
            if ($null -ne $d.alertUsed) { $th = [double]$d.alertUsed }
            elseif (([string]$d.id).ToUpper() -eq "C") { $th = 80 }
            $diskConfigs += @{ id = ([string]$d.id).ToUpper(); alertUsed = $th }
        }
    } else {
        $fixed = Get-CimInstance -ClassName Win32_LogicalDisk -Filter "DriveType=3" -ErrorAction SilentlyContinue | Sort-Object DeviceID
        foreach ($vol in @($fixed)) {
            if (-not $vol -or -not $vol.DeviceID) { continue }
            $id = ([string]$vol.DeviceID).TrimEnd(':').ToUpper()
            $diskConfigs += @{ id = $id; alertUsed = $(if ($id -eq "C") { 80 } else { 90 }) }
        }
    }

    $items = @()
    foreach ($dc in $diskConfigs) {
        $id = $dc.id
        $disk = Get-CimInstance -ClassName Win32_LogicalDisk -Filter "DeviceID='$id`:'" -ErrorAction SilentlyContinue
        if (-not $disk -or -not $disk.Size -or $disk.Size -le 0) { continue }
        $used = [math]::Round((($disk.Size - $disk.FreeSpace) / $disk.Size) * 100, 1)
        $remain = [math]::Round(($disk.FreeSpace / $disk.Size) * 100, 1)
        $items += @{
            id        = $id
            used      = $used
            remaining = $remain
            left      = (Format-GB ([Int64]$disk.FreeSpace))
            total     = (Format-GB ([Int64]$disk.Size))
            alert     = ($used -ge $dc.alertUsed)
        }
    }
    return $items
}

function Find-Agy {
    $candidates = @(
        (Join-Path $env:LOCALAPPDATA "agy\bin\agy.exe"),
        (Join-Path $env:LOCALAPPDATA "Programs\agy\agy.exe")
    )
    foreach ($p in $candidates) {
        if ($p -and (Test-Path $p)) { return $p }
    }
    $cmd = Get-Command agy -ErrorAction SilentlyContinue
    if ($cmd -and $cmd.Source) { return $cmd.Source }
    return $null
}

function Find-Python {
    $cmds = Get-Command python -All -ErrorAction SilentlyContinue
    foreach ($cmd in @($cmds)) {
        if ($cmd -and $cmd.Source -and ($cmd.Source -notmatch '\\Microsoft\\WindowsApps\\') -and (Test-Path $cmd.Source)) {
            return $cmd.Source
        }
    }
    $candidates = @()
    foreach ($ver in @("Python314", "Python313", "Python312", "Python311", "Python310")) {
        $candidates += (Join-Path ${env:ProgramFiles} "$ver\python.exe")
        $candidates += (Join-Path ${env:LOCALAPPDATA} "Programs\Python\$ver\python.exe")
    }
    foreach ($p in $candidates) {
        if ($p -and (Test-Path $p)) { return $p }
    }
    $pyLauncher = Get-Command py -ErrorAction SilentlyContinue
    if ($pyLauncher -and $pyLauncher.Source -and ($pyLauncher.Source -notmatch '\\Microsoft\\WindowsApps\\') -and (Test-Path $pyLauncher.Source)) {
        return $pyLauncher.Source
    }
    return $null
}

function Read-Percent($value, [bool]$isFraction = $false) {
    if ($null -eq $value) { return $null }
    if ($value -is [int] -or $value -is [double] -or $value -is [decimal]) {
        $n = [double]$value
        if ($isFraction -and $n -ge 0 -and $n -le 1.0000001) { $n = $n * 100 }
        return [math]::Round($n, 1)
    }
    $text = [string]$value
    $m = [regex]::Match($text, "(\d+(?:\.\d+)?)\s*%")
    if ($m.Success) { return [math]::Round([double]$m.Groups[1].Value, 1) }
    $m = [regex]::Match($text, "^\d+(?:\.\d+)?$")
    if ($m.Success) {
        $n = [double]$m.Value
        if ($isFraction -and $n -ge 0 -and $n -le 1.0000001) { $n = $n * 100 }
        return [math]::Round($n, 1)
    }
    return $null
}

function Get-Prop($obj, [string[]]$names) {
    if ($null -eq $obj) { return $null }
    foreach ($name in $names) {
        if ($obj -is [hashtable] -and $obj.ContainsKey($name)) { return $obj[$name] }
        $prop = $obj.PSObject.Properties[$name]
        if ($prop) { return $prop.Value }
    }
    return $null
}

function New-Window($label, $remaining, $resetAt) {
    if ($null -eq $remaining) { return $null }
    if ($remaining -lt 0 -or $remaining -gt 100) { return $null }
    $win = @{
        label     = $label
        remaining = $remaining
    }
    if ($resetAt) { $win.resetAt = $resetAt }
    elseif ([double]$remaining -ge 99.9) { $win.extra = "满额未触发计时" }
    else { $win.extra = "接口未给重置时间" }
    return $win
}

function Find-Reset($obj, $now) {
    $direct = Get-Prop $obj @("resetAt", "reset_at", "resetTime", "reset_time", "resetsAt", "nextReset", "next_reset")
    $iso = ConvertTo-IsoTime $direct
    if ($iso) { return $iso }
    $cd = Get-Prop $obj @("resetsIn", "resets_in", "resetIn", "countdown", "timeRemaining", "remainingTime")
    if ($cd) { return ConvertFrom-Countdown ([string]$cd) $now }
    return $null
}

function Find-Remaining($obj) {
    $fracRemain = Get-Prop $obj @("remaining_fraction", "remainingFraction")
    $pf = Read-Percent $fracRemain $true
    if ($null -ne $pf) { return $pf }

    $remain = Get-Prop $obj @("remaining", "remainingPercent", "remaining_percent", "percentRemaining", "percent_remaining", "left", "quotaRemaining")
    $p = Read-Percent $remain $false
    if ($null -ne $p) { return $p }

    $fracUsed = Get-Prop $obj @("used_fraction", "usedFraction")
    $uf = Read-Percent $fracUsed $true
    if ($null -ne $uf) { return [math]::Round(100 - $uf, 1) }

    $used = Get-Prop $obj @("used", "usedPercent", "used_percent", "percentUsed", "utilization")
    $u = Read-Percent $used $false
    if ($null -ne $u) { return [math]::Round(100 - $u, 1) }
    return $null
}

function Test-ValidReset([string]$iso) {
    if ([string]::IsNullOrWhiteSpace($iso)) { return $false }
    $dt = [DateTime]::MinValue
    if (-not [DateTime]::TryParse($iso, [ref]$dt)) { return $false }
    $utc = $dt.ToUniversalTime()
    if ($utc.Year -le 1970) { return $false }
    if ($utc -lt ([DateTime]"2020-01-01T00:00:00Z").ToUniversalTime()) { return $false }
    if ($utc -gt [DateTime]::UtcNow.AddDays(45)) { return $false }
    return $true
}

function Test-SlidingFull($remaining, [string]$iso, [string]$label, [DateTime]$fetchedUtc) {
    if ($null -eq $remaining) { return $false }
    if ([math]::Abs([double]$remaining - 100) -gt 0.15) { return $false }
    $dt = [DateTime]::MinValue
    if (-not [DateTime]::TryParse($iso, [ref]$dt)) { return $false }
    $delta = $dt.ToUniversalTime() - $fetchedUtc
    if ($label -eq "5 小时") {
        return [math]::Abs($delta.TotalHours - 5) -le 0.05
    }
    if ($label -eq "周额度") {
        return [math]::Abs($delta.TotalDays - 7) -le (3.0 / 1440.0)
    }
    return $false
}

function Get-ModelId($group) {
    $text = @(
        (Get-Prop $group @("name", "id", "model", "title", "display_name", "displayName", "provider", "label", "family", "product")),
        $group
    ) -join " "
    if ($text -match "(?i)gemini") { return "ag-gemini" }
    if ($text -match "(?i)claude|gpt|codex") { return "ag-claude" }
    return $null
}

function Get-WindowLabel($bucket, [string]$resetAt, [DateTime]$fetchedUtc) {
    $text = @(
        (Get-Prop $bucket @("name", "id", "type", "window", "period", "label", "display_name", "displayName", "kind", "bucket", "interval")),
        $bucket
    ) -join " "
    if ($text -match "(?i)5\s*h|5\s*小时|five[_\s-]*hour|session") { return "5 小时" }
    if ($text -match "(?i)week|weekly|周|7\s*d|7\s*day") { return "周额度" }
    if ($resetAt) {
        $dt = [DateTime]::MinValue
        if ([DateTime]::TryParse($resetAt, [ref]$dt)) {
            $hours = ($dt.ToUniversalTime() - $fetchedUtc).TotalHours
            if ($hours -gt 0 -and $hours -le 6) { return "5 小时" }
            if ($hours -gt 24 -and $hours -le 192) { return "周额度" }
        }
    }
    return $null
}

function Read-Bucket($bucket, [DateTime]$fetchedUtc, [string]$id, $diag) {
    if ($null -eq $bucket) { return $null }
    $disabled = Get-Prop $bucket @("disabled")
    if ($disabled -eq $true) { return $null }
    $remain = Find-Remaining $bucket
    $rawReset = Get-Prop $bucket @("resetAt", "reset_at", "resetTime", "reset_time", "resetsAt", "nextReset", "next_reset", "resetsIn", "resets_in", "resetIn", "countdown", "timeRemaining", "remainingTime")
    $hasRawReset = ($null -ne $rawReset) -and (-not [string]::IsNullOrWhiteSpace([string]$rawReset))
    $reset = Find-Reset $bucket ([TimeZoneInfo]::ConvertTimeFromUtc($fetchedUtc, [TimeZoneInfo]::Local))
    $label = Get-WindowLabel $bucket $reset $fetchedUtc
    if (-not $label) {
        if ($id -and $diag) { $diag[$id] = "missing-label" }
        return $null
    }
    if ($null -eq $remain) {
        if ($id -and $diag -and -not $diag.ContainsKey($id)) { $diag[$id] = "missing-remaining" }
        return $null
    }
    if (-not $hasRawReset) {
        return (New-Window $label $remain $null)
    }
    if (-not (Test-ValidReset $reset)) {
        if ($id -and $diag -and -not $diag.ContainsKey($id)) { $diag[$id] = "invalid-reset" }
        return $null
    }
    if (Test-SlidingFull $remain $reset $label $fetchedUtc) {
        if ($id -and $diag -and -not $diag.ContainsKey($id)) { $diag[$id] = "sliding-full" }
        return $null
    }
    return (New-Window $label $remain $reset)
}

function Add-ValidWindow($bag, [string]$id, $window) {
    if (-not $id -or -not $window) { return }
    if (-not $bag.ContainsKey($id)) {
        $bag[$id] = @{
            ok      = $true
            windows = @()
        }
    }
    $list = @($bag[$id].windows)
    $list = @($list | Where-Object { $_.label -ne $window.label })
    $list += $window
    $bag[$id].windows = $list
    $bag[$id].ok = $true
}

function Walk-AgyGroups($obj, [DateTime]$fetchedUtc, $bag, $diag) {
    if ($null -eq $obj) { return }
    if ($obj -is [string]) { return }

    if ($obj -is [System.Collections.IEnumerable] -and -not ($obj -is [hashtable])) {
        $isObject = $false
        try { if ($obj.PSObject.Properties["buckets"] -or $obj.PSObject.Properties["groups"] -or $obj.PSObject.Properties["command"]) { $isObject = $true } } catch {}
        if (-not $isObject) {
            foreach ($item in $obj) { Walk-AgyGroups $item $fetchedUtc $bag $diag }
            return
        }
    }

    $cmd = Get-Prop $obj @("command")
    if ($cmd) { Walk-AgyGroups $cmd $fetchedUtc $bag $diag }
    $data = Get-Prop $obj @("data")
    if ($data) { Walk-AgyGroups $data $fetchedUtc $bag $diag }

    $groups = Get-Prop $obj @("groups")
    if ($groups) {
        foreach ($group in @($groups)) {
            $modelId = Get-ModelId $group
            $buckets = Get-Prop $group @("buckets", "windows", "quotas", "limits")
            if ($buckets) {
                foreach ($bucket in @($buckets)) {
                    $id = $modelId
                    if (-not $id) { $id = Get-ModelId $bucket }
                    $win = Read-Bucket $bucket $fetchedUtc $id $diag
                    if ($win) {
                        Add-ValidWindow $bag $id $win
                    }
                }
            }
            Walk-AgyGroups $group $fetchedUtc $bag $diag
        }
    }

    foreach ($key in @("models", "usage", "quotas", "providers", "result", "windows", "buckets")) {
        $child = Get-Prop $obj @($key)
        if ($child -and $key -ne "buckets") { Walk-AgyGroups $child $fetchedUtc $bag $diag }
    }
}

function Start-AsyncProcess([string]$exe, [string]$arguments, [string]$workDir) {
    $psi = New-Object System.Diagnostics.ProcessStartInfo
    $psi.FileName = $exe
    $psi.Arguments = $arguments
    $psi.WorkingDirectory = $workDir
    $psi.UseShellExecute = $false
    $psi.CreateNoWindow = $true
    $psi.RedirectStandardOutput = $true
    $psi.RedirectStandardError = $true
    $psi.StandardOutputEncoding = [System.Text.Encoding]::UTF8
    $psi.StandardErrorEncoding = [System.Text.Encoding]::UTF8
    $psi.EnvironmentVariables["PYTHONUTF8"] = "1"
    $psi.EnvironmentVariables["PYTHONIOENCODING"] = "utf-8"
    $proc = New-Object System.Diagnostics.Process
    $proc.StartInfo = $psi
    [void]$proc.Start()
    return @{
        proc   = $proc
        stdout = $proc.StandardOutput.ReadToEndAsync()
        stderr = $proc.StandardError.ReadToEndAsync()
    }
}

function Parse-AgyResult($agyRun, [string]$rawFile) {
    $result = @{}
    if (-not $agyRun) {
        $result["ag-claude"] = @{ ok = $false; reason = "未找到 agy" }
        $result["ag-gemini"] = @{ ok = $false; reason = "未找到 agy" }
        return $result
    }
    if ($agyRun.startError) {
        $result["ag-claude"] = @{ ok = $false; reason = "agy 启动失败" }
        $result["ag-gemini"] = @{ ok = $false; reason = "agy 启动失败" }
        return $result
    }

    $proc = $agyRun.proc
    if (-not $proc.WaitForExit(120000)) {
        Stop-ProcessTree $proc.Id
        try { $proc.Kill() } catch {}
        $result["ag-claude"] = @{ ok = $false; reason = "agy 取数超时，未采用未完成结果" }
        $result["ag-gemini"] = @{ ok = $false; reason = "agy 取数超时，未采用未完成结果" }
        return $result
    }
    $proc.WaitForExit()
    $exitCode = $proc.ExitCode
    $stdoutText = [string]$agyRun.stdout.Result
    $stderrText = [string]$agyRun.stderr.Result
    $fetchedUtc = [DateTime]::UtcNow

    $rawDump = $stdoutText
    if (-not [string]::IsNullOrWhiteSpace($stderrText)) {
        $rawDump = $stdoutText + "`n--- STDERR ---`n" + $stderrText
    }
    [System.IO.File]::WriteAllText($rawFile, $rawDump, (New-Object System.Text.UTF8Encoding $false))

    if ($exitCode -ne 0) {
        $result["ag-claude"] = @{ ok = $false; reason = "agy 未成功结束（退出码 $exitCode），未采用结果" }
        $result["ag-gemini"] = @{ ok = $false; reason = "agy 未成功结束（退出码 $exitCode），未采用结果" }
        return $result
    }
    if ([string]::IsNullOrWhiteSpace($stdoutText)) {
        $result["ag-claude"] = @{ ok = $false; reason = "agy 标准输出为空" }
        $result["ag-gemini"] = @{ ok = $false; reason = "agy 标准输出为空" }
        return $result
    }

    $trimmed = $stdoutText.Trim()
    if ($trimmed -notmatch "^\s*[\[\{]") {
        $i = $trimmed.IndexOf("{")
        $j = $trimmed.LastIndexOf("}")
        if ($i -ge 0 -and $j -gt $i) {
            $trimmed = $trimmed.Substring($i, $j - $i + 1)
        }
    }

    $bag = @{}
    $diag = @{}
    $jsonFailed = $false
    if ($trimmed.StartsWith("{") -or $trimmed.StartsWith("[")) {
        try {
            $obj = $trimmed | ConvertFrom-Json
            Walk-AgyGroups $obj $fetchedUtc $bag $diag
        } catch {
            $jsonFailed = $true
        }
    } else {
        $jsonFailed = $true
    }

    foreach ($id in @("ag-claude", "ag-gemini")) {
        if ($bag.ContainsKey($id) -and $bag[$id].windows -and @($bag[$id].windows).Count -gt 0) {
            $result[$id] = @{
                ok      = $true
                windows = @($bag[$id].windows)
            }
        } elseif ($jsonFailed) {
            $result[$id] = @{ ok = $false; reason = "agy 输出 JSON 解析失败，已保留上次" }
        } else {
            $code = $diag[$id]
            $msg = switch ($code) {
                "sliding-full" { "agy 返回 100% 且重置时间随当前时间滑动，不当实数；已保留上次" }
                "invalid-reset" { "agy 已跑完，但重置时间无效（如 1970），已保留上次" }
                "missing-remaining" { "agy 已跑完，但缺少剩余比例字段，已保留上次" }
                default { "agy 已跑完，但没有可用的实数窗口，已保留上次" }
            }
            $result[$id] = @{ ok = $false; reason = $msg }
        }
    }
    return $result
}

function Parse-PythonSources($pyRun, [string[]]$expectedIds) {
    $out = @{}

    function Fill-Fallback([string]$reason) {
        foreach ($id in $expectedIds) {
            if (-not $out.ContainsKey($id)) {
                $out[$id] = @{ ok = $false; reason = $reason }
            }
        }
    }

    if (-not $expectedIds -or $expectedIds.Count -eq 0) {
        return $out
    }
    if (-not $pyRun) {
        Fill-Fallback "未找到 Python 3 运行时，无法运行多平台采集"
        return $out
    }
    if ($pyRun.startError) {
        Fill-Fallback "启动 Python 采集脚本失败"
        return $out
    }

    $proc = $pyRun.proc
    if (-not $proc.WaitForExit(45000)) {
        Stop-ProcessTree $proc.Id
        try { $proc.Kill() } catch {}
        Fill-Fallback "多平台采集超时，已保留上次"
        return $out
    }
    $proc.WaitForExit()
    $stdoutText = [string]$pyRun.stdout.Result
    if ($proc.ExitCode -ne 0 -or [string]::IsNullOrWhiteSpace($stdoutText)) {
        Fill-Fallback "多平台采集脚本执行失败（退出码 $($proc.ExitCode)）"
        return $out
    }

    try {
        $parsed = $stdoutText.Trim() | ConvertFrom-Json
        $srcObj = $parsed.sources
        if ($srcObj) {
            foreach ($prop in $srcObj.PSObject.Properties) {
                $out[$prop.Name] = $prop.Value
            }
        }
    } catch {
        Fill-Fallback "多平台采集结果 JSON 解析失败"
        return $out
    }

    Fill-Fallback "多平台采集结果缺少该项"
    return $out
}

$attemptedAt = Get-NowIso
$cfg = Load-MonitorConfig

$agEnabled = $true
$disksEnabled = $true
$pyExpected = @()
if ($cfg -and $cfg.sources) {
    if ($null -ne $cfg.showDisks) {
        $disksEnabled = [bool]$cfg.showDisks
    }
    foreach ($s in @($cfg.sources)) {
        if (-not $s -or -not $s.id) { continue }
        $sid = [string]$s.id
        $en = ($null -eq $s.enabled) -or [bool]$s.enabled
        if ($sid -eq "ag") {
            $agEnabled = $en
        } elseif ($en) {
            $pyExpected += $sid
        }
    }
} else {
    $pyExpected = @("chatgpt", "zcode", "workbuddy", "doubao", "deepseek", "grok")
}

# 并发启动 agy 与 Python 多平台采集
$agyRun = $null
if ($agEnabled) {
    $agyExe = Find-Agy
    if ($agyExe) {
        try {
            $agyRun = Start-AsyncProcess $agyExe '-p "/usage" --output-format json' (Split-Path $agyExe)
        } catch {
            $agyRun = @{ startError = $true }
        }
    }
}

$pyExe = Find-Python
$pyScript = Join-Path $ScriptDir "collect_sources.py"
$pyRun = $null
if ($pyExpected.Count -gt 0 -and $pyExe -and (Test-Path $pyScript)) {
    try {
        $pyArgs = if ([System.IO.Path]::GetFileName($pyExe) -ieq "py.exe") { '-3 "' + $pyScript + '"' } else { '"' + $pyScript + '"' }
        $pyRun = Start-AsyncProcess $pyExe $pyArgs $AppRoot
    } catch {
        $pyRun = @{ startError = $true }
    }
}

# 同步采集本机磁盘
$diskItems = @()
if ($disksEnabled) {
    $diskItems = @(Get-Disks $cfg)
}

# 等待并汇总结果
$sources = [ordered]@{}
if ($agEnabled) {
    $agySources = Parse-AgyResult $agyRun (Join-Path $DataDir "agy-usage.raw.txt")
    foreach ($k in $agySources.Keys) {
        $sources[$k] = $agySources[$k]
    }
}
$pySources = Parse-PythonSources $pyRun $pyExpected
foreach ($k in $pySources.Keys) {
    $sources[$k] = $pySources[$k]
}

$payload = [ordered]@{
    type        = "refresh-result"
    ok          = $true
    attemptedAt = $attemptedAt
    disks       = @{
        ok      = $(if ($disksEnabled) { $diskItems.Count -gt 0 } else { $true })
        fetched = $attemptedAt
        items   = $diskItems
        reason  = $(if (-not $disksEnabled) { $null } elseif ($diskItems.Count -gt 0) { $null } else { "未读到配置盘符" })
    }
    sources     = $sources
}

$json = $payload | ConvertTo-Json -Depth 10 -Compress
$utf8 = New-Object System.Text.UTF8Encoding $false
$tmp = $OutFile + ".tmp"
[System.IO.File]::WriteAllText($tmp, $json, $utf8)
Move-Item -Force $tmp $OutFile
