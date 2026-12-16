param(
	[int]$PreviewPort = 4173,
	[int]$DelaySeconds = 10,
	[switch]$Uninstall
)

$ErrorActionPreference = "Stop"

$StartupDir = Join-Path $env:APPDATA "Microsoft\Windows\Start Menu\Programs\Startup"
$LauncherPath = Join-Path $StartupDir "gtd-mobile-host.vbs"

if ($Uninstall) {
	if (Test-Path $LauncherPath) {
		Remove-Item -Path $LauncherPath -Force
		Write-Host "[gtd-autostart] Removed $LauncherPath."
	} else {
		Write-Host "[gtd-autostart] No autostart launcher found at $LauncherPath."
	}
	exit 0
}

$StartScript = (Resolve-Path (Join-Path $PSScriptRoot "start-mobile-host.ps1")).Path
if (-not (Test-Path $StartupDir)) {
	New-Item -ItemType Directory -Path $StartupDir -Force | Out-Null
}

$DelayMs = [Math]::Max(0, $DelaySeconds) * 1000
$EscapedScript = $StartScript.Replace('"', '""')
$PsCommand = "powershell.exe -NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File ""$EscapedScript"" -PreviewPort $PreviewPort"
$VbsContent = @"
WScript.Sleep $DelayMs
Set WshShell = CreateObject("WScript.Shell")
WshShell.Run "$($PsCommand.Replace('"', '""'))", 0, False
"@

Set-Content -Path $LauncherPath -Value $VbsContent -Encoding ASCII
Write-Host "[gtd-autostart] Installed Windows login launcher: $LauncherPath"
Write-Host "[gtd-autostart] Target script: $StartScript (PreviewPort=$PreviewPort, DelaySeconds=$DelaySeconds)"
