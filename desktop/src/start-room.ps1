$ErrorActionPreference = 'Stop'
$room = (Get-Item -LiteralPath $env:AH_DESKTOP_ROOM).FullName
$port = [int]$env:AH_DESKTOP_PORT
$server = Join-Path $room 'src\server.mjs'
$data = Join-Path $room 'data'
foreach ($file in @($server, (Join-Path $data 'hub.sqlite'), (Join-Path $data 'secret.token'))) {
    if (-not [IO.File]::Exists($file)) { exit 2 }
}

function Test-RoomHealth {
    $client = New-Object Net.Sockets.TcpClient
    try {
        $iar = $client.BeginConnect('127.0.0.1', $port, $null, $null)
        if (-not $iar.AsyncWaitHandle.WaitOne(1000)) { return $false }
        $client.EndConnect($iar)
        $client.ReceiveTimeout = 1200
        $client.SendTimeout = 1200
        $stream = $client.GetStream()
        $req = "GET /health HTTP/1.0`r`nHost: 127.0.0.1:$port`r`nConnection: close`r`n`r`n"
        $bytes = [Text.Encoding]::ASCII.GetBytes($req)
        $stream.Write($bytes, 0, $bytes.Length)
        $stream.Flush()
        $reader = New-Object IO.StreamReader($stream, [Text.Encoding]::UTF8)
        $raw = $reader.ReadToEnd()
        if ($raw -match '^HTTP/1\.[01]\s+200\b' -and $raw -match '"service"\s*:\s*"agent-hub"' -and $raw -match '"ok"\s*:\s*true') {
            return $true
        }
        return $false
    } catch {
        return $false
    } finally {
        $client.Dispose()
    }
}

# Two windows can point at the same room. Hold its startup lock until `/health` responds HTTP 200.
$hash = [Security.Cryptography.SHA256]::Create()
$digest = $hash.ComputeHash([Text.Encoding]::UTF8.GetBytes($room.ToLowerInvariant()))
$hash.Dispose()
$mutex = New-Object Threading.Mutex($false, ('Local\AgentHubStart-' + [BitConverter]::ToString($digest)))
$locked = $false
try {
    try { $locked = $mutex.WaitOne(12000) } catch [Threading.AbandonedMutexException] { $locked = $true }
    if (-not $locked) { exit 3 }
    if (Test-RoomHealth) { exit 0 }

    $pidFile = Join-Path $data 'hub.pid'
    $existing = $null
    if ([IO.File]::Exists($pidFile)) {
        $recorded = 0
        if ([int]::TryParse([IO.File]::ReadAllText($pidFile).Trim(), [ref]$recorded) -and $recorded -gt 0) {
            $owner = Get-CimInstance Win32_Process -Filter ('ProcessId=' + $recorded)
            if ($owner -and $owner.Name -ieq 'node.exe' -and -not [string]::IsNullOrWhiteSpace($owner.CommandLine)) {
                $cmd = $owner.CommandLine.Replace('/', '\')
                $absPattern = '(?:^|[\s"])' + [regex]::Escape($server) + '(?=$|[\s"])'
                if ($cmd -imatch $absPattern -or $cmd -imatch '(?:^|[\s"])(?:\.\\)?src\\server\.mjs(?=$|[\s"])') {
                    $existing = $owner
                }
            }
        }
    }

    $child = $null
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
        # Spawn detached from the desktop app so the local hub survives window closes/restarts.
        $child = Start-Process -FilePath $node.Source -ArgumentList ('--no-warnings "' + $server + '"') -WorkingDirectory $room -WindowStyle Hidden -PassThru
    }

    $deadline = [DateTime]::UtcNow.AddSeconds(10)
    do {
        if (Test-RoomHealth) { exit 0 }
        if ($child -and $child.HasExited) { break }
        Start-Sleep -Milliseconds 150
    } while ([DateTime]::UtcNow -lt $deadline)

    if ($existing) { exit 5 }
    exit 3
} finally {
    if ($locked) { $mutex.ReleaseMutex() }
    $mutex.Dispose()
}
