param(
  [switch]$OpenBrowser,
  [string]$Preset = $env:AGENT_HUB_PRESET,
  [int]$Port = $(if ($env:AGENT_HUB_PORT) { [int]$env:AGENT_HUB_PORT } else { 18790 }),
  [string]$HostAddr = $(if ($env:AGENT_HUB_HOST) { $env:AGENT_HUB_HOST } else { '127.0.0.1' }),
  [string]$DataDir = $env:AGENT_HUB_DATA_DIR
)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$server = Join-Path $root 'src\server.mjs'
$nodeCmd = Get-Command node -ErrorAction SilentlyContinue
if (-not $nodeCmd) { throw 'Node.js 22.13 or newer is required (node not found on PATH).' }
$nodeExe = $nodeCmd.Source
$nodeVer = (& $nodeExe -p "process.versions.node").Trim().Split('.') | ForEach-Object { [int]$_ }
if ($nodeVer[0] -lt 22 -or ($nodeVer[0] -eq 22 -and $nodeVer[1] -lt 13)) {
  throw "Node.js 22.13 or newer is required (found $($nodeVer -join '.'))."
}
$baseUrl = "http://${HostAddr}:${Port}"

if (-not $DataDir) { $DataDir = Join-Path $root 'data' }
New-Item -ItemType Directory -Force -Path $DataDir | Out-Null

$env:AGENT_HUB_HOST = $HostAddr
$env:AGENT_HUB_PORT = "$Port"
$env:AGENT_HUB_DATA_DIR = $DataDir
if ($Preset) { $env:AGENT_HUB_PRESET = $Preset }

function Test-HubHealth {
  try {
    $r = Invoke-RestMethod -Uri "$baseUrl/health" -TimeoutSec 2
    return [bool]$r.ok
  } catch {
    return $false
  }
}

if (-not (Test-HubHealth)) {
  # Use cli.mjs start so startup shares the cross-process lockfile and redirects stdout/stderr to hub.log.
  & $nodeExe --no-warnings (Join-Path $root 'cli.mjs') start --port $Port --host $HostAddr --data-dir $DataDir
}

if (-not (Test-HubHealth)) {
  throw "Agent Hub failed to start on $baseUrl"
}

& $nodeExe --no-warnings (Join-Path $root 'cli.mjs') status --port $Port --host $HostAddr --data-dir $DataDir
$url = (& $nodeExe --no-warnings (Join-Path $root 'cli.mjs') url --port $Port --host $HostAddr --data-dir $DataDir).Trim()
Write-Output "Open UI: $url"

if ($OpenBrowser -and $url) {
  Start-Process $url
}
