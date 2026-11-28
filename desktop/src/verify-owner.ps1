$ErrorActionPreference = 'Stop'
try {
    $expected = [int]([IO.File]::ReadAllText((Join-Path $env:AH_DESKTOP_ROOM 'data\hub.pid')).Trim())
    $local = '127.0.0.1:' + [int]$env:AH_DESKTOP_PORT
    $remote = '127.0.0.1:' + [int]$env:AH_DESKTOP_CLIENT
    $row = '^\s*TCP\s+' + [regex]::Escape($local) + '\s+' + [regex]::Escape($remote) + '\s+\S+\s+' + $expected + '\s*$'
    $connections = & (Join-Path $env:SystemRoot 'System32\netstat.exe') -ano -p TCP
    if ($LASTEXITCODE -ne 0 -or !($connections -match $row)) { exit 1 }
    $owner = Get-CimInstance Win32_Process -Filter ('ProcessId=' + $expected)
    $server = [IO.Path]::GetFullPath((Join-Path $env:AH_DESKTOP_ROOM 'src\server.mjs'))
    $pattern = '(?:^|[\s"])' + [regex]::Escape($server) + '(?=$|[\s"])'
    if ($owner.Name -ne 'node.exe' -or $owner.CommandLine.Replace('/', '\') -notmatch $pattern) { exit 1 }
    exit 0
} catch { exit 1 }
