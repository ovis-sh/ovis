# Stops the core of the hc session the app recorded as its own ($Data\hc-session, written at each launch;
# packages/hc/app-session.ts), with the terminals in it, as the app is removed; nothing else (README.md "Removing the
# app"). installer.nsh runs it with the app's copy of hc and its data folder. No record, an unusable one, or the shared
# `default` session: nothing. A socket named in hc's config: nothing, as the pipe's name then no longer tells the
# session. A listed pipe that differs from the session's only in case: nothing, as Windows would take one for the
# other. Otherwise hc is asked only while that session's pipe is listed (listed, never opened: a pipe exists only
# while its server does), it gets that pipe as HC_SOCKET, and only a reply that says it stopped counts. The pipe is
# named as core-socket.ts sessionSocket does (app-session.test.ts holds it to that). Windows offers no way here to read
# which session the server behind a pipe serves, so the name is all this checks.
param([Parameter(Mandatory = $true)][string]$Hc, [Parameter(Mandatory = $true)][string]$Data)
$ErrorActionPreference = 'Stop'
$hand = 'To stop it yourself: check which core listens on that session''s pipe, then run hc server stop with HC_SOCKET set to it.'
# hc's config names no socket for certain only when it is not there, or when every line before its first table is
# blank, a comment, or a bare key other than socket: a quoted or dotted key, or a value that goes on over lines, could
# spell one, so a file holding one counts as naming a socket, as does one that is not a regular file
$blank = '^\s*(#.*)?$'
$table = '^\s*\['
$plain = '^\s*([A-Za-z0-9_-]+)\s*='
function ConfigMayNameSocket([string]$Path) {
    if (-not (Test-Path -LiteralPath $Path)) { return $false }
    if (-not (Test-Path -LiteralPath $Path -PathType Leaf)) { return $true }
    foreach ($line in [IO.File]::ReadAllLines($Path)) {
        if ($line -match $table) { return $false }
        if ($line -match $blank) { continue }
        if ($line.Contains('"""') -or $line.Contains("'''")) { return $true }
        if ($line -notmatch $plain -or $Matches[1] -ceq 'socket') { return $true }
    }
    return $false
}
try {
    $file = Join-Path $Data 'hc-session'
    $session = if (Test-Path -LiteralPath $file -PathType Leaf) { [IO.File]::ReadAllText($file).TrimEnd("`n") } else { '' }
    if ($session -cnotmatch '^[A-Za-z0-9_.-]{1,64}$' -or $session -ceq '.' -or $session -ceq '..') {
        Write-Output "this install records no hc session of its own ($file), so no herdr-core server is stopped"
        exit 0
    }
    if ($session -ceq 'default') {
        Write-Output 'this install runs on the shared default hc session, which is not the app''s to stop, so no herdr-core server is stopped'
        exit 0
    }
    $configHome = if ($env:XDG_CONFIG_HOME) { $env:XDG_CONFIG_HOME } else { Join-Path $env:USERPROFILE '.config' }
    $config = Join-Path $configHome 'herdr-core\config.toml'
    if (ConfigMayNameSocket $config) {
        Write-Output "hc's config names a socket of its own, so the pipe no longer tells the session: the herdr-core server of session $session is not stopped. $hand"
        exit 0
    }
    $pipe = "\\.\pipe\herdr-core-$($env:USERNAME -replace '[^A-Za-z0-9]', '')-$session.sock"
    $pipes = [IO.Directory]::GetFiles('\\.\pipe\')
    if (@($pipes | Where-Object { $_ -ieq $pipe -and $_ -cne $pipe }).Count -gt 0) {
        Write-Output "a pipe named like session $session's but for its case is listed, so nothing is stopped. $hand"
        exit 0
    }
    if ($pipes -cnotcontains $pipe) {
        Write-Output "no herdr-core server listens on session $session, so none is stopped; cores on other sessions keep running"
        exit 0
    }
    $env:HC_SESSION = $session
    $env:HC_SOCKET = $pipe
    $reply = (& $Hc server stop 2>$null | Out-String)
    if ($LASTEXITCODE -eq 0 -and $reply.Contains('"stopped":true')) { Write-Output "the herdr-core server of session $session is stopped, with the terminals in it; cores on other sessions keep running" }
    elseif ($LASTEXITCODE -eq 0 -and $reply.Contains('"stopped":false')) { Write-Output "the herdr-core server of session $session had already ended; nothing was stopped" }
    else { Write-Output "could not stop the herdr-core server of session $session (exit code $LASTEXITCODE); it may still run. $hand" }
} catch {
    Write-Output "could not check the herdr-core server of this install: $($_.Exception.Message). $hand"
}
exit 0
