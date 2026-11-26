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
$nodeExe = (Get-Command node).Source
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
  $cmd = "`"$nodeExe`" --no-warnings `"$server`""
  $startup = New-CimInstance -ClassName Win32_ProcessStartup -Property @{ ShowWindow = [uint16]0 } -ClientOnly
  $res = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{
    CommandLine = $cmd
    CurrentDirectory = $root
    ProcessStartupInformation = $startup
  }
  if ($res.ReturnValue -ne 0) {
    throw "Win32_Process.Create failed with code $($res.ReturnValue)"
  }
  $deadline = (Get-Date).AddSeconds(8)
  while ((Get-Date) -lt $deadline) {
    if (Test-HubHealth) { break }
    Start-Sleep -Milliseconds 150
  }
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
