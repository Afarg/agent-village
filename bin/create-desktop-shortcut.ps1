# Puts an "Agent Village" icon on the desktop (docs/design/20-windows-packaging.md).
# Double-clicking it opens the dashboard without a console window; if the
# dashboard is already running, it only opens the page.
#
#   powershell -NoProfile -ExecutionPolicy Bypass -File bin\create-desktop-shortcut.ps1 [-Target <project folder>]
#
# -Target: the project to show at start (default: this folder). Other projects
# can be added from the dashboard's project tabs.
param([string]$Target)

$root = Split-Path -Parent $PSScriptRoot
if (-not $Target) { $Target = $root }
$Target = (Resolve-Path $Target).Path

$desktop = [Environment]::GetFolderPath('Desktop')
$link = Join-Path $desktop 'Agent Village.lnk'
$shell = New-Object -ComObject WScript.Shell
$s = $shell.CreateShortcut($link)
$s.TargetPath = Join-Path $env:WINDIR 'System32\wscript.exe'
$s.Arguments = '"' + (Join-Path $root 'bin\agent-village-desktop.vbs') + '" --target "' + $Target + '"'
$s.WorkingDirectory = $root
$s.IconLocation = (Join-Path $root 'assets\icon\agent-village.ico') + ',0'
$s.Description = 'Agent Village dashboard'
$s.Save()
Write-Output "Created: $link"
Write-Output "Project shown at start: $Target"
