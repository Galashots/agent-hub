$ErrorActionPreference = 'Stop'
$room = (Get-Item -LiteralPath $env:AH_DESKTOP_ROOM).FullName
$port = [int]$env:AH_DESKTOP_PORT
$server = Join-Path $room 'src\server.mjs'
$data = Join-Path $room 'data'
foreach ($file in @($server, (Join-Path $data 'hub.sqlite'), (Join-Path $data 'secret.token'))) {
    if (-not [IO.File]::Exists($file)) { exit 2 }
}

function Test-RoomPort {
    $client = New-Object Net.Sockets.TcpClient
    try { $client.Connect('127.0.0.1', $port); return $true }
    catch [Net.Sockets.SocketException] { return $false }
    finally { $client.Dispose() }
}

# Two windows can point at the same room. Hold its startup lock until a listener exists.
$hash = [Security.Cryptography.SHA256]::Create()
$digest = $hash.ComputeHash([Text.Encoding]::UTF8.GetBytes($room.ToLowerInvariant()))
$hash.Dispose()
$mutex = New-Object Threading.Mutex($false, ('Local\AgentHubStart-' + [BitConverter]::ToString($digest)))
$locked = $false
try {
    try { $locked = $mutex.WaitOne(12000) } catch [Threading.AbandonedMutexException] { $locked = $true }
    if (-not $locked) { exit 3 }
    if (Test-RoomPort) { exit 0 }
    $pidFile = Join-Path $data 'hub.pid'
    $existing = $null
    if ([IO.File]::Exists($pidFile)) {
        $recorded = 0
        if ([int]::TryParse([IO.File]::ReadAllText($pidFile).Trim(), [ref]$recorded) -and $recorded -gt 0) {
            $owner = Get-CimInstance Win32_Process -Filter ('ProcessId=' + $recorded)
            $pattern = '(?:^|[\s"])' + [regex]::Escape($server) + '(?=$|[\s"])'
            if ($owner -and $owner.Name -eq 'node.exe' -and $owner.CommandLine.Replace('/', '\') -match $pattern) {
                $existing = $owner
            }
        }
    }
    if (-not $existing) {
        $node = Get-Command node.exe -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
        if (-not $node) { exit 4 }
        $env:AGENT_HUB_DATA_DIR = $data
        $env:AGENT_HUB_HOST = '127.0.0.1'
        $env:AGENT_HUB_PORT = [string]$port
        # Use the room's own settings and persisted sign-in, including after a reboot.
        foreach ($key in 'AGENT_HUB_TOKEN','AGENT_HUB_CONFIG','AGENT_HUB_URL','NODE_OPTIONS') {
            [Environment]::SetEnvironmentVariable($key, $null, 'Process')
        }
        $child = Start-Process -FilePath $node.Source -ArgumentList ('--no-warnings "' + $server + '"') -WorkingDirectory $room -WindowStyle Hidden -PassThru
    }
    $deadline = [DateTime]::UtcNow.AddSeconds(9)
    do {
        if (Test-RoomPort) { exit 0 }
        if ($child -and $child.HasExited) { break }
        Start-Sleep -Milliseconds 150
    } while ([DateTime]::UtcNow -lt $deadline)
    if ($existing) { exit 5 }
    exit 3
} finally {
    if ($locked) { $mutex.ReleaseMutex() }
    $mutex.Dispose()
}
