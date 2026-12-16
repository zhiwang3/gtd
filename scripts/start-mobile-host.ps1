param(
	[switch]$Rebuild,
	[int]$PreviewPort = 4173,
	[switch]$StrictPort
)

$ErrorActionPreference = "Stop"

$RepoRoot = Resolve-Path (Join-Path $PSScriptRoot "..")
$NodeCandidates = @(
	(Join-Path $env:LOCALAPPDATA "Programs\nodejs"),
	"C:\Program Files\nodejs"
)
if ((Get-Command node -ErrorAction SilentlyContinue) -eq $null) {
	foreach ($dir in $NodeCandidates) {
		if ($dir -and (Test-Path (Join-Path $dir "node.exe"))) {
			$env:Path = "$dir;$env:Path"
			break
		}
	}
}

if ((Get-Command node -ErrorAction SilentlyContinue) -eq $null) {
	Write-Error "Node.js not found on PATH. Install Node.js >= 22 and retry."
	exit 1
}

$DataDir = if ($env:GTD_DATA_DIR -and $env:GTD_DATA_DIR.Trim().Length -gt 0) {
	$env:GTD_DATA_DIR.Trim()
} elseif ($env:LOCALAPPDATA) {
	Join-Path $env:LOCALAPPDATA "gtd"
} else {
	Join-Path $HOME ".gtd"
}

$DaemonMain = Join-Path $RepoRoot "apps\daemon\dist\main.js"
$WebDistIndex = Join-Path $RepoRoot "apps\web\dist\index.html"

if ($Rebuild -or -not (Test-Path $DaemonMain) -or -not (Test-Path $WebDistIndex)) {
	Write-Host "[gtd-mobile] Building workspace and Web production bundle..."
	Push-Location $RepoRoot
	try {
		npm run typecheck
		if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
		npm run build --workspace=@gtd/web
		if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
	} finally {
		Pop-Location
	}
}

function Test-DaemonAlive {
	param([string]$Dir)
	$portFile = Join-Path $Dir "daemon.port"
	if (-not (Test-Path $portFile)) { return $null }
	try {
		$info = Get-Content $portFile -Raw | ConvertFrom-Json
		if (-not $info.pid -or -not $info.port -or -not $info.authToken) { return $null }
		$proc = Get-Process -Id ([int]$info.pid) -ErrorAction SilentlyContinue
		if ($null -eq $proc) { return $null }
		$headers = @{ Authorization = "Bearer $($info.authToken)" }
		$resp = Invoke-RestMethod -Uri "http://127.0.0.1:$($info.port)/health" -Headers $headers -TimeoutSec 2
		if ($resp.ok -eq $true) { return $info }
	} catch {
		return $null
	}
	return $null
}

$DaemonInfo = Test-DaemonAlive -Dir $DataDir
if ($null -eq $DaemonInfo) {
	Write-Host "[gtd-mobile] Starting GTD daemon on 127.0.0.1 (dataDir: $DataDir)..."
	New-Item -ItemType Directory -Path $DataDir -Force | Out-Null
	$DaemonLog = Join-Path $DataDir "daemon-mobile.log"
	$DaemonErr = Join-Path $DataDir "daemon-mobile.err.log"
	$NodeExe = (Get-Command node).Source
	Start-Process -FilePath $NodeExe -ArgumentList @($DaemonMain) -WorkingDirectory $RepoRoot -WindowStyle Hidden -RedirectStandardOutput $DaemonLog -RedirectStandardError $DaemonErr | Out-Null

	$deadline = (Get-Date).AddSeconds(12)
	while ((Get-Date) -lt $deadline) {
		$DaemonInfo = Test-DaemonAlive -Dir $DataDir
		if ($null -ne $DaemonInfo) { break }
		Start-Sleep -Milliseconds 150
	}
	if ($null -eq $DaemonInfo) {
		Write-Error "Failed to start GTD daemon. Check $DaemonLog and $DaemonErr."
		exit 1
	}
}
Write-Host "[gtd-mobile] Daemon ready on 127.0.0.1:$($DaemonInfo.port) (pid $($DaemonInfo.pid))."

function Test-PreviewReady {
	param([string]$Url, [int]$ExpectedPid)
	try {
		$resp = Invoke-RestMethod -Uri "$Url/api/health" -TimeoutSec 2
		return ($resp.pid -eq $ExpectedPid)
	} catch {
		return $false
	}
}

function Test-TcpPortInUse {
	param([int]$Port)
	$client = $null
	try {
		$client = New-Object System.Net.Sockets.TcpClient
		$iar = $client.BeginConnect("127.0.0.1", $Port, $null, $null)
		$connected = $iar.AsyncWaitHandle.WaitOne(150)
		if ($connected -and $client.Connected) {
			$client.EndConnect($iar)
			return $true
		}
		return $false
	} catch {
		return $false
	} finally {
		if ($null -ne $client) { $client.Dispose() }
	}
}

$SelectedPort = $PreviewPort
$PreviewUrl = "http://127.0.0.1:$SelectedPort"
$PreviewAlreadyReady = Test-PreviewReady -Url $PreviewUrl -ExpectedPid ([int]$DaemonInfo.pid)

if (-not $PreviewAlreadyReady -and (Test-TcpPortInUse -Port $SelectedPort)) {
	if ($StrictPort) {
		Write-Error "Port $SelectedPort is already in use by another process. Free the port or pass a different -PreviewPort."
		exit 1
	}
	$foundPort = $null
	for ($candidate = $PreviewPort + 1; $candidate -le ($PreviewPort + 20); $candidate++) {
		$candidateUrl = "http://127.0.0.1:$candidate"
		if (Test-PreviewReady -Url $candidateUrl -ExpectedPid ([int]$DaemonInfo.pid)) {
			$foundPort = $candidate
			$PreviewAlreadyReady = $true
			break
		}
		if (-not (Test-TcpPortInUse -Port $candidate)) {
			$foundPort = $candidate
			break
		}
	}
	if ($null -eq $foundPort) {
		Write-Error "Ports $PreviewPort through $($PreviewPort + 20) are all in use. Pass an explicit -PreviewPort."
		exit 1
	}
	Write-Host "[gtd-mobile] Port $PreviewPort is in use by another process; using port $foundPort."
	$SelectedPort = $foundPort
	$PreviewUrl = "http://127.0.0.1:$SelectedPort"
}

if (-not $PreviewAlreadyReady) {
	Write-Host "[gtd-mobile] Starting Vite preview server on $PreviewUrl..."
	$WebDir = Join-Path $RepoRoot "apps\web"
	$ViteBin = Join-Path $RepoRoot "node_modules\vite\bin\vite.js"
	if (-not (Test-Path $ViteBin)) {
		$ViteBin = Join-Path $WebDir "node_modules\vite\bin\vite.js"
	}
	$PreviewLog = Join-Path $DataDir "preview-mobile.log"
	$PreviewErr = Join-Path $DataDir "preview-mobile.err.log"
	$NodeExe = (Get-Command node).Source
	Start-Process -FilePath $NodeExe -ArgumentList @($ViteBin, "preview", "--host", "127.0.0.1", "--port", "$SelectedPort", "--strictPort", "--bypass-lock") -WorkingDirectory $WebDir -WindowStyle Hidden -RedirectStandardOutput $PreviewLog -RedirectStandardError $PreviewErr | Out-Null

	$deadline = (Get-Date).AddSeconds(15)
	$ready = $false
	while ((Get-Date) -lt $deadline) {
		if (Test-PreviewReady -Url $PreviewUrl -ExpectedPid ([int]$DaemonInfo.pid)) {
			$ready = $true
			break
		}
		Start-Sleep -Milliseconds 200
	}
	if (-not $ready) {
		Write-Error "Vite preview failed to become healthy on $PreviewUrl. Check $PreviewLog and $PreviewErr."
		exit 1
	}
}
Write-Host "[gtd-mobile] Preview + /api proxy ready at $PreviewUrl."

function Find-TailscaleExe {
	$cmd = Get-Command tailscale -ErrorAction SilentlyContinue
	if ($null -ne $cmd) { return $cmd.Source }
	$candidates = @(
		"C:\Program Files\Tailscale\tailscale.exe",
		"C:\Program Files (x86)\Tailscale\tailscale.exe"
	)
	foreach ($c in $candidates) {
		if (Test-Path $c) { return $c }
	}
	return $null
}

$TailscaleExe = Find-TailscaleExe
if ($null -eq $TailscaleExe) {
	Write-Host ""
	Write-Host "[gtd-mobile] Tailscale CLI was not found on this machine." -ForegroundColor Yellow
	Write-Host "Local daemon + preview are running at $PreviewUrl, but remote iPhone HTTPS sync requires Tailscale Serve."
	Write-Host ""
	Write-Host "Setup steps:"
	Write-Host "  1. Install Tailscale:  winget install Tailscale.Tailscale"
	Write-Host "  2. Sign in on Windows & iPhone:  tailscale up"
	Write-Host "  3. Enable MagicDNS and HTTPS Certificates in Tailscale Admin Console (DNS tab)."
	Write-Host "  4. Re-run:  powershell -ExecutionPolicy Bypass -File scripts/start-mobile-host.ps1"
	exit 2
}

Write-Host "[gtd-mobile] Configuring Tailscale Serve -> $PreviewUrl..."
$serveOk = $false
for ($attempt = 1; $attempt -le 3; $attempt++) {
	& $TailscaleExe serve --bg --https=443 $PreviewUrl
	if ($LASTEXITCODE -eq 0) {
		$serveOk = $true
		break
	}
	if ($attempt -lt 3) {
		Start-Sleep -Seconds 3
	}
}
if (-not $serveOk) {
	Write-Error "tailscale serve failed with exit code $LASTEXITCODE. Ensure tailscale is logged in and HTTPS is enabled in your tailnet."
	exit $LASTEXITCODE
}

Write-Host ""
Write-Host "[gtd-mobile] Active Tailscale Serve status:"
& $TailscaleExe serve status
Write-Host ""
Write-Host "Open the https://*.ts.net URL above in iPhone Safari -> Share -> Add to Home Screen."
