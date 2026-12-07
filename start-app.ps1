<#
.SYNOPSIS
  Try an Agent Hub build safely on a test port (18791) against a COPY of your local hub's data.

.DESCRIPTION
  Your primary hub (127.0.0.1:18790, data in $env:AGENT_HUB_DATA_DIR or ./data) is never
  stopped, restarted, or written to. This script:
    1. copies the source database with SQLite's online backup API (opened read-only), on the
       first run or with -FreshCopy, plus hub.config.json with bridge and webhook stripped;
    2. starts this build on the test port with that isolated copy (bridge off, no webhook, its own token);
    3. registers optional managed test agents for supported CLIs found on PATH;
    4. prints the sign-in link and opens it.

.EXAMPLE
  .\start-app.ps1                 # start (or reuse) the test copy and open it
  .\start-app.ps1 -FreshCopy      # stop it first, then re-copy the source data
  .\start-app.ps1 -Stop           # stop the test copy and its managed agents
  .\start-app.ps1 -Port 18795     # another test port
#>
param(
  [int]$Port = 18791,
  [switch]$FreshCopy,
  [switch]$Stop,
  [switch]$NoBrowser,
  [switch]$NoAgents,
  [string]$LiveDataDir = '',
  [string]$DataDir = '',
  [string]$WorkDir = ''
)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
if (-not $LiveDataDir) {
  $LiveDataDir = if ($env:AGENT_HUB_DATA_DIR) { $env:AGENT_HUB_DATA_DIR } else { Join-Path $root 'data' }
}
$tempRoot = [System.IO.Path]::GetTempPath()
if (-not $DataDir) { $DataDir = Join-Path $tempRoot 'agent-hub-test-copy' }
if (-not $WorkDir) { $WorkDir = Join-Path $tempRoot 'agent-hub-try-work' }
$DataDir = [System.IO.Path]::GetFullPath($DataDir)
$LiveDataDir = [System.IO.Path]::GetFullPath($LiveDataDir)
$baseUrl = "http://127.0.0.1:$Port"
$server = Join-Path $root 'src\server.mjs'

if ($Port -eq 18790) { throw 'Port 18790 is reserved for the primary hub. Use a test port such as 18791.' }
if ($DataDir.TrimEnd('\') -ieq $LiveDataDir.TrimEnd('\') -or $DataDir.StartsWith($LiveDataDir.TrimEnd('\') + '\', 'OrdinalIgnoreCase')) {
  throw "The test data dir must be outside the source data dir ($LiveDataDir)."
}
$node = (Get-Command node -ErrorAction SilentlyContinue).Source
if (-not $node) { throw 'Node.js 22.13 or newer is needed (node not found on PATH).' }
$v = (& $node -p "process.versions.node").Trim().Split('.') | ForEach-Object { [int]$_ }
if ($v[0] -lt 22 -or ($v[0] -eq 22 -and $v[1] -lt 13)) { throw "Node.js 22.13 or newer is needed (found $($v -join '.'))." }

function Test-Health {
  try { return [bool](Invoke-RestMethod -Uri "$baseUrl/health" -TimeoutSec 2).ok } catch { return $false }
}

# The test hub this script started: its PID file is in the test data dir, and its command line runs
# THIS checkout's server.mjs. Anything else (the primary hub included) is never touched.
function Get-TestHubProcess {
  $pidFile = Join-Path $DataDir 'hub.pid'
  if (-not (Test-Path $pidFile)) { return $null }
  $rawPid = (Get-Content $pidFile -Raw -ErrorAction SilentlyContinue)
  $hubPid = 0
  if (-not $rawPid -or -not [int]::TryParse($rawPid.Trim(), [ref]$hubPid) -or $hubPid -le 0) { return $null }
  $p = Get-CimInstance Win32_Process -Filter "ProcessId = $hubPid" -ErrorAction SilentlyContinue
  if ($p -and $p.CommandLine -and $p.CommandLine.ToLower().Contains($server.ToLower())) { return $p }
  return $null
}

function Stop-TestHub {
  $p = Get-TestHubProcess
  if (-not $p) { Write-Output "No test hub from $DataDir is running."; return }
  # /T also ends the managed agents it started (Node's kill() would leave them running on Windows).
  & taskkill.exe /PID $p.ProcessId /T /F | Out-Null
  Remove-Item (Join-Path $DataDir 'hub.pid') -ErrorAction SilentlyContinue
  Write-Output "Stopped the test hub (pid $($p.ProcessId)) and its managed agents. The primary hub was not touched."
}

if ($Stop) { Stop-TestHub; Remove-Item (Join-Path $DataDir 'app.port') -ErrorAction SilentlyContinue; return }

# One server per data folder: if this copy already runs (on any port), reuse that port. The launcher
# (Agent Hub.exe) may have moved it off 18791 when another program held that port.
$portFile = Join-Path $DataDir 'app.port'
if ((Get-TestHubProcess) -and (Test-Path $portFile)) {
  $rawPort = (Get-Content $portFile -Raw -ErrorAction SilentlyContinue)
  $runningPort = 0
  if ($rawPort -and [int]::TryParse($rawPort.Trim(), [ref]$runningPort) -and $runningPort -gt 0 -and $runningPort -ne $Port) {
    if ($PSBoundParameters.ContainsKey('Port')) { throw "This test copy already runs on port $runningPort. Stop it first (-Stop) to use port $Port." }
    $Port = $runningPort
    $baseUrl = "http://127.0.0.1:$Port"
  }
}

$running = Test-Health
if ($running -and -not (Get-TestHubProcess)) {
  throw "Something else answers on $baseUrl. Pick another port with -Port."
}
if ($FreshCopy -and $running) { Stop-TestHub; $running = $false; Start-Sleep -Milliseconds 500 }

if (-not $running) {
  if ($FreshCopy -or -not (Test-Path (Join-Path $DataDir 'hub.sqlite'))) {
    if (Test-Path (Join-Path $LiveDataDir 'hub.sqlite')) {
      & $node --no-warnings (Join-Path $root 'scripts\try-app.mjs') snapshot --from $LiveDataDir --to $DataDir --port $Port
      if ($LASTEXITCODE -ne 0) { throw 'Copying the source data failed (the primary hub was not changed).' }
    } else {
      New-Item -ItemType Directory -Path $DataDir -Force | Out-Null
      Write-Output "No existing hub.sqlite in $LiveDataDir; starting fresh test database in $DataDir."
    }
  } else {
    Write-Output "Using the existing test copy in $DataDir (add -FreshCopy for a new one)."
  }
  # Settings for the child only: this test port, the copy, its sanitized config, no bridge, no webhook.
  # Restored afterwards so later commands in this terminal keep their original environment.
  $names = 'AGENT_HUB_HOST', 'AGENT_HUB_PORT', 'AGENT_HUB_DATA_DIR', 'AGENT_HUB_CONFIG', 'AGENT_HUB_BRIDGE', 'AGENT_HUB_WEBHOOK_URL', 'AGENT_HUB_WEBHOOK_SECRET', 'AGENT_HUB_TOKEN'
  $saved = @{}
  foreach ($n in $names) { $saved[$n] = [Environment]::GetEnvironmentVariable($n, 'Process') }
  try {
    $env:AGENT_HUB_HOST = '127.0.0.1'
    $env:AGENT_HUB_PORT = "$Port"
    $env:AGENT_HUB_DATA_DIR = $DataDir
    $cfgCopy = Join-Path $DataDir 'hub.config.json'
    if (Test-Path $cfgCopy) { $env:AGENT_HUB_CONFIG = $cfgCopy } else { [Environment]::SetEnvironmentVariable('AGENT_HUB_CONFIG', $null, 'Process') }
    $env:AGENT_HUB_BRIDGE = '0'
    foreach ($n in 'AGENT_HUB_WEBHOOK_URL', 'AGENT_HUB_WEBHOOK_SECRET', 'AGENT_HUB_TOKEN') { [Environment]::SetEnvironmentVariable($n, $null, 'Process') }
    $log = Join-Path $DataDir 'hub.log'
    $errLog = Join-Path $DataDir 'hub.err.log'
    # cmd.exe handles log redirection and ShellExecute passes no inherited stdout handles,
    # preventing callers that capture output from blocking until the background server exits.
    $inner = "`"$node`" --no-warnings `"$server`" > `"$log`" 2> `"$errLog`""
    Start-Process -FilePath $env:ComSpec -ArgumentList "/d /s /c `"$inner`"" -WorkingDirectory $root -WindowStyle Hidden | Out-Null
  } finally {
    foreach ($n in $names) { [Environment]::SetEnvironmentVariable($n, $saved[$n], 'Process') }
  }
  $deadline = (Get-Date).AddSeconds(20)
  while ((Get-Date) -lt $deadline -and -not (Test-Health)) { Start-Sleep -Milliseconds 200 }
  if (-not (Test-Health)) { throw "The test hub did not start on $baseUrl. See $log and $errLog." }
  Set-Content -Path $portFile -Value $Port -NoNewline
}

if (-not $NoAgents) {
  & $node --no-warnings (Join-Path $root 'scripts\try-app.mjs') agents --url $baseUrl --data-dir $DataDir --work $WorkDir
}
$token = (Get-Content (Join-Path $DataDir 'secret.token') -Raw).Trim()
$url = "$baseUrl/?token=$token"
Write-Output ''
Write-Output "TEST COPY running on $baseUrl (data: $DataDir)."
Write-Output 'The primary hub on 127.0.0.1:18790 and your native agent apps are unchanged.'
Write-Output "Open: $url"
Write-Output "Stop: .\start-app.ps1 -Stop    Re-copy source data: .\start-app.ps1 -FreshCopy"
Write-Output "MCP check: node scripts\harness-report.mjs --hub $baseUrl --data-dir `"$DataDir`""
if (-not $NoBrowser) { Start-Process $url }
