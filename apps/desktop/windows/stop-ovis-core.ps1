# Stops the herdr-core server on the app's own hc session, `ovis` (only the app uses it, src/children.ts HC_SESSION),
# with the terminals in it, as the app is removed; never a core on any other session (README.md "Removing the app").
# installer.nsh runs it with the app's copy of hc. The session's pipe is named here as hc names it for HC_SESSION=ovis
# (packages/hc/core-socket.ts) and handed to hc as HC_SOCKET, so neither an inherited HC_SOCKET nor a socket in hc's
# config can point the stop elsewhere. hc is asked only while that pipe is listed (listed, never opened: a pipe exists
# only while its server does), since hc may start a core for a command when none runs; a failure stops nothing more.
param([Parameter(Mandatory = $true)][string]$Hc)
$ErrorActionPreference = 'Stop'
$pipe = "\\.\pipe\herdr-core-$($env:USERNAME -replace '[^A-Za-z0-9]', '')-ovis.sock"
try {
    if ([IO.Directory]::GetFiles('\\.\pipe\') -notcontains $pipe) {
        Write-Output 'no herdr-core server runs on its session (ovis), so none is stopped; cores on other sessions keep running'
        exit 0
    }
    $env:HC_SESSION = 'ovis'
    $env:HC_SOCKET = $pipe
    & $Hc server stop *> $null
    if ($LASTEXITCODE -eq 0) { Write-Output 'the herdr-core server of its session (ovis) is stopped, with the terminals in it; cores on other sessions keep running' }
    else { Write-Output "could not stop the herdr-core server of its session (ovis): exit code $LASTEXITCODE" }
} catch {
    Write-Output "could not check the herdr-core server of its session (ovis): $($_.Exception.Message)"
}
exit 0
