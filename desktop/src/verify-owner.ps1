$ErrorActionPreference = 'Stop'
try {
    $expected = [int]([IO.File]::ReadAllText((Join-Path $env:AH_DESKTOP_ROOM 'data\hub.pid')).Trim())
    if ($expected -le 0) { exit 1 }
    $local = '127.0.0.1:' + [int]$env:AH_DESKTOP_PORT
    $remote = '127.0.0.1:' + [int]$env:AH_DESKTOP_CLIENT
    $row = '^\s*TCP\s+' + [regex]::Escape($local) + '\s+' + [regex]::Escape($remote) + '\s+\S+\s+' + $expected + '\s*$'
    $connections = & (Join-Path $env:SystemRoot 'System32\netstat.exe') -ano -p TCP
    if ($LASTEXITCODE -ne 0 -or !($connections -match $row)) { exit 1 }

    $owner = Get-CimInstance Win32_Process -Filter ('ProcessId=' + $expected)
    if (-not $owner -or $owner.Name -ine 'node.exe' -or [string]::IsNullOrWhiteSpace($owner.CommandLine)) { exit 1 }

    $cmd = $owner.CommandLine.Replace('/', '\')
    $roomItem = Get-Item -LiteralPath $env:AH_DESKTOP_ROOM
    $candidates = New-Object Collections.Generic.List[string]
    $candidates.Add([IO.Path]::GetFullPath((Join-Path $env:AH_DESKTOP_ROOM 'src\server.mjs')))
    $candidates.Add([IO.Path]::GetFullPath((Join-Path $roomItem.FullName 'src\server.mjs')))
    if ($roomItem.Target) {
        foreach ($target in @($roomItem.Target)) {
            $candidates.Add([IO.Path]::GetFullPath((Join-Path $target 'src\server.mjs')))
        }
    }

    $matched = $false
    foreach ($server in ($candidates | Select-Object -Unique)) {
        $absPattern = '(?:^|[\s"])' + [regex]::Escape($server) + '(?=$|[\s"])'
        if ($cmd -imatch $absPattern) {
            $matched = $true
            break
        }
    }
    # Also accept relative `src/server.mjs` / `.\src\server.mjs` (e.g. `npm start` or `node src/server.mjs`)
    # since PID $expected came from this room's `data\hub.pid` and owns the active loopback socket.
    if (-not $matched -and ($cmd -imatch '(?:^|[\s"])(?:\.\\)?src\\server\.mjs(?=$|[\s"])')) {
        $matched = $true
    }
    if (-not $matched) { exit 1 }
    exit 0
} catch { exit 1 }
