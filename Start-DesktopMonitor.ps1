# 桌面监控仪 — 启动脚本（兼容 Windows 10 / 11）
# 在本文件夹执行。首次会用系统自带的 csc 编译宿主，不需要安装 Visual Studio 或 .NET SDK。
$ErrorActionPreference = 'Stop'
$Root = Split-Path -Parent $MyInvocation.MyCommand.Path
$HostDir = Join-Path $Root 'host'
$LibDir = Join-Path $HostDir 'lib'
$BinDir = Join-Path $Root 'bin'
$UiDir = Join-Path $Root 'ui'
$Src = Join-Path $HostDir 'DesktopMonitorHost.cs'
$IconPath = Join-Path $Root 'assets\app.ico'
$Exe = Join-Path $BinDir 'DesktopMonitor.exe'

function Find-Csc {
    $candidates = @(
        (Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'),
        (Join-Path $env:WINDIR 'Microsoft.NET\Framework\v4.0.30319\csc.exe')
    )
    foreach ($p in $candidates) {
        if (Test-Path $p) { return $p }
    }
    $vswhere = Join-Path ${env:ProgramFiles(x86)} 'Microsoft Visual Studio\Installer\vswhere.exe'
    if (Test-Path $vswhere) {
        $found = & $vswhere -latest -products * -requires Microsoft.Net.Component.4.TargetingPack -find 'MSBuild\**\Roslyn\csc.exe' 2>$null
        if ($found) { return ($found | Select-Object -First 1) }
    }
    return $null
}

if (-not (Test-Path (Join-Path $UiDir 'shell\index.html'))) {
    Write-Host "找不到界面文件：$UiDir\shell\index.html"
    Write-Host "请从完整的文件夹启动，不要只复制脚本。"
    exit 1
}
if (-not (Test-Path $Src)) {
    Write-Host "找不到宿主源码：$Src"
    exit 1
}

$SettingsPath = Join-Path $Root 'config\settings.json'
$ExampleSettingsPath = Join-Path $Root 'config\settings.example.json'
if (-not (Test-Path $SettingsPath) -and (Test-Path $ExampleSettingsPath)) {
    New-Item -ItemType Directory -Path (Join-Path $Root 'config') -Force | Out-Null
    Copy-Item -LiteralPath $ExampleSettingsPath -Destination $SettingsPath -Force
    Write-Host "已从 settings.example.json 初始化默认配置：config\settings.json"
}

$wv2Keys = @(
    'HKLM:\SOFTWARE\WOW6432Node\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}',
    'HKLM:\SOFTWARE\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}',
    'HKCU:\Software\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}'
)
$hasWv2 = $false
foreach ($k in $wv2Keys) {
    if (Test-Path $k) {
        $pv = (Get-ItemProperty -Path $k -ErrorAction SilentlyContinue).pv
        if ($pv) { $hasWv2 = $true; break }
    }
}
if (-not $hasWv2) {
    Write-Host "提示：未在注册表检测到 WebView2 Runtime。Windows 10 用户若启动弹窗提示缺失，请先安装："
    Write-Host "  https://developer.microsoft.com/microsoft-edge/webview2/"
}

Get-Process -Name DesktopMonitor -ErrorAction SilentlyContinue | ForEach-Object {
    Write-Host "正在退出已运行的桌面监控仪，以便更新后重新打开…"
    $_ | Stop-Process
}
Start-Sleep -Milliseconds 600

$needCompile = $true
if (Test-Path $Exe) {
    $exeTime = (Get-Item $Exe).LastWriteTimeUtc
    $srcTime = (Get-Item $Src).LastWriteTimeUtc
    $icoTime = if (Test-Path $IconPath) { (Get-Item $IconPath).LastWriteTimeUtc } else { [DateTime]::MinValue }
    if ($srcTime -le $exeTime -and $icoTime -le $exeTime) { $needCompile = $false }
}

if ($needCompile) {
    $csc = Find-Csc
    if (-not $csc) {
        Write-Host "找不到 C# 编译器 csc.exe。Windows 11 通常自带 .NET Framework 4.x："
        Write-Host "  %WINDIR%\Microsoft.NET\Framework64\v4.0.30319\csc.exe"
        exit 1
    }
    if (-not (Test-Path $BinDir)) { New-Item -ItemType Directory -Path $BinDir | Out-Null }
    $core = Join-Path $LibDir 'Microsoft.Web.WebView2.Core.dll'
    $forms = Join-Path $LibDir 'Microsoft.Web.WebView2.WinForms.dll'
    $loader = Join-Path $LibDir 'WebView2Loader.dll'
    foreach ($dep in @($core, $forms, $loader)) {
        if (-not (Test-Path $dep)) {
            Write-Host "缺少依赖：$dep"
            exit 1
        }
    }
    Copy-Item $core, $forms, $loader -Destination $BinDir -Force
    Write-Host "正在编译桌面监控仪宿主…"
    # 源码是无 BOM 的 UTF-8，所以显式指定 /codepage:65001；/codepage:65001 之外不要改编码。
    $cscArgs = @('/nologo', '/target:winexe', '/platform:x64', '/optimize+', '/codepage:65001', "/out:$Exe",
        "/reference:$core", "/reference:$forms",
        '/reference:System.dll', '/reference:System.Core.dll', '/reference:System.Drawing.dll',
        '/reference:System.Windows.Forms.dll', '/reference:System.Management.dll')
    if (Test-Path $IconPath) {
        $cscArgs += "/win32icon:$IconPath"
    }
    $cscArgs += $Src
    & $csc @cscArgs
    if ($LASTEXITCODE -ne 0 -or -not (Test-Path $Exe)) {
        Write-Host "编译失败。"
        exit 1
    }
}

Write-Host "启动桌面监控仪（窗口标题：桌面监控仪，始终置顶）…"
Start-Process -FilePath $Exe -ArgumentList @("`"$UiDir`"") -WorkingDirectory $BinDir
