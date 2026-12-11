# Stops the herdr-core server on the app's hc session (ovis) as the app is removed, only when it is the app's own:
# the one it started from its copy of hc ($Hc, README.md "Removing the app"). That is the program the core runs
# from, which no other process of the user can make the copy without running the copy itself; a core whose program
# cannot be read is left alone as well. installer.nsh runs it. hc starts a core for any command but --version when
# none runs, so hc is asked nothing while the session's pipe is not there (packages/hc/core-socket.ts finds it the
# same way). The session alone names the core, as the app starts it (src/children.ts coreEnv drops HC_SOCKET).
param([Parameter(Mandatory = $true)][string]$Hc)
$ErrorActionPreference = 'Stop'
$env:HC_SESSION = 'ovis'
Remove-Item Env:HC_SOCKET -ErrorAction SilentlyContinue

try {
    # a top-level `socket = "<path>"` in hc's config, as hc reads it, else the session's pipe
    $configHome = if ($env:XDG_CONFIG_HOME) { $env:XDG_CONFIG_HOME } else { Join-Path $env:USERPROFILE '.config' }
    $config = Join-Path $configHome 'herdr-core\config.toml'
    $socket = $null
    if (Test-Path -LiteralPath $config -PathType Leaf) {
        foreach ($line in Get-Content -LiteralPath $config) {
            if ($line -match '^\s*\[') { break }
            if ($line -match '^\s*socket\s*=\s*"([^"]*)"\s*$' -and $Matches[1]) { $socket = $Matches[1]; break }
        }
    }
    if (-not $socket) { $socket = "\\.\pipe\herdr-core-$($env:USERNAME -replace '[^A-Za-z0-9]', '')-ovis.sock" }
    # a pipe is listed, never opened: opening one would take an instance of it
    $present = if ($socket.StartsWith('\\.\pipe\')) { [IO.Directory]::GetFiles('\\.\pipe\') -contains $socket } else { Test-Path -LiteralPath $socket }
    if (-not $present) {
        Write-Output 'no herdr-core server runs on the session Ovis started'
        exit 0
    }
    $status = (& $Hc server status --json 2>$null | Out-String) | ConvertFrom-Json
    $exe = if ($status.pid -is [ValueType]) { (Get-Process -Id $status.pid -ErrorAction SilentlyContinue).Path }
    if (-not $exe) {
        Write-Output 'the herdr-core server on the session Ovis started is left running: which program runs it could not be read'
    } elseif ([IO.Path]::GetFullPath($exe) -ine [IO.Path]::GetFullPath($Hc)) {
        Write-Output "the herdr-core server on the session Ovis started runs from $exe, not from this app's copy, so it is left running"
    } else {
        & $Hc server stop *> $null
        if ($LASTEXITCODE -eq 0) { Write-Output 'the herdr-core server Ovis started is stopped' }
        else { Write-Output "could not stop the herdr-core server Ovis started: exit code $LASTEXITCODE" }
    }
} catch {
    Write-Output "could not check the herdr-core server Ovis started: $($_.Exception.Message)"
}
exit 0
