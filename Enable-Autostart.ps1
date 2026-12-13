# 桌面监控仪 — 开机自启（仅合并仪）
param([switch]$On, [switch]$Off)
$ErrorActionPreference = 'Stop'
$Root = Split-Path -Parent $MyInvocation.MyCommand.Path
$Startup = [Environment]::GetFolderPath('Startup')
$lnkPath = Join-Path $Startup '桌面监控仪.lnk'
$starter = Join-Path $Root 'Start-DesktopMonitor.ps1'
if ($Off) {
  if (Test-Path $lnkPath) { Remove-Item $lnkPath -Force }
  Write-Output 'off'
  exit 0
}
if ($On) {
  if (-not (Test-Path $starter)) { Write-Output 'missing-starter'; exit 1 }
  $w = New-Object -ComObject WScript.Shell
  $s = $w.CreateShortcut($lnkPath)
  $s.TargetPath = 'powershell.exe'
  $s.Arguments = "-NoProfile -ExecutionPolicy Bypass -File `"$starter`""
  $s.WorkingDirectory = $Root
  $s.WindowStyle = 7
  $s.Save()
  Write-Output 'on'
  exit 0
}
Write-Output ($(if (Test-Path $lnkPath) {'on'} else {'off'}))
