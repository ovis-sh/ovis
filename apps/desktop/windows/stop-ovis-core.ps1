# Stops the core of the hc session the app recorded as its own ($Data\hc-session, written at each launch;
# packages/hc/app-session.ts), with the terminals in it, as the app is removed; nothing else (README.md "Removing the
# app"). installer.nsh runs it with the app's copy of hc and its data folder. No record, an unusable one, or the shared
# `default` session: nothing. A socket named in hc's config: nothing, as the pipe's name then no longer tells the
# session. A listed pipe that differs from the session's only in case: nothing, as Windows would take one for the
# other. Otherwise hc is asked only while that session's pipe is listed (listed, never opened: a pipe exists only
# while its server does), it gets that pipe as HC_SOCKET, and only a reply that says it stopped counts. The pipe is
# named as core-socket.ts sessionSocket does (app-session.test.ts holds it to that). The process serving the pipe must
# serve the session there by its own environment, read from its process parameters (HC_SESSION, and HC_SOCKET or the
# pipe hc names after its USERNAME), as before-remove.sh's peer_serves asks on Linux; one that cannot be read is not.
param([Parameter(Mandatory = $true)][string]$Hc, [Parameter(Mandatory = $true)][string]$Data)
$ErrorActionPreference = 'Stop'
$hand = 'To stop it yourself: check which core listens on that session''s pipe, then run hc server stop with HC_SOCKET set to it.'
# The process serving a pipe, and that process's own environment, read from its process parameters (PEB, x64): a
# client that opens the pipe for a moment and says nothing, then a read of the same account's process memory.
Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;
public static class OvisPipePeer {
    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    static extern IntPtr CreateFileW(string name, uint access, uint share, IntPtr security, uint disposition, uint flags, IntPtr template);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool GetNamedPipeServerProcessId(IntPtr pipe, out uint pid);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool CloseHandle(IntPtr handle);
    [DllImport("kernel32.dll", SetLastError = true)] static extern IntPtr OpenProcess(uint access, bool inherit, uint pid);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool ReadProcessMemory(IntPtr process, IntPtr address, byte[] buffer, IntPtr size, out IntPtr read);
    [DllImport("ntdll.dll")] static extern int NtQueryInformationProcess(IntPtr process, int infoClass, byte[] info, int length, out int returned);
    // 0 when the pipe cannot be opened (every instance busy, or gone) or names no server
    public static uint ServerOf(string pipe) {
        IntPtr handle = CreateFileW(pipe, 0x80000000, 0, IntPtr.Zero, 3, 0, IntPtr.Zero);
        if (handle == new IntPtr(-1)) return 0;
        try { uint pid; return GetNamedPipeServerProcessId(handle, out pid) ? pid : 0; } finally { CloseHandle(handle); }
    }
    static byte[] Read(IntPtr process, IntPtr address, int size) {
        byte[] buffer = new byte[size];
        IntPtr read;
        if (!ReadProcessMemory(process, address, buffer, new IntPtr(size), out read) || read.ToInt64() != size) throw new InvalidOperationException("its memory cannot be read");
        return buffer;
    }
    // the process's own environment, or null when it cannot be read
    public static Dictionary<string, string> EnvironmentOf(uint pid) {
        if (IntPtr.Size != 8) return null;
        // PROCESS_QUERY_INFORMATION | PROCESS_VM_READ
        IntPtr process = OpenProcess(0x0400 | 0x0010, false, pid);
        if (process == IntPtr.Zero) return null;
        try {
            byte[] basic = new byte[48];
            int returned;
            if (NtQueryInformationProcess(process, 0, basic, basic.Length, out returned) != 0) return null;
            IntPtr peb = new IntPtr(BitConverter.ToInt64(basic, 8));
            IntPtr parameters = new IntPtr(BitConverter.ToInt64(Read(process, peb + 0x20, 8), 0));
            IntPtr block = new IntPtr(BitConverter.ToInt64(Read(process, parameters + 0x80, 8), 0));
            long size = BitConverter.ToInt64(Read(process, parameters + 0x3F0, 8), 0);
            if (size <= 0 || size > 1048576) return null;
            string text = Encoding.Unicode.GetString(Read(process, block, (int)size));
            Dictionary<string, string> environment = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
            foreach (string entry in text.Split('\0')) {
                // a name may start with '=' (the per-drive folders): the '=' that ends it comes after its first character
                if (entry.Length < 2) continue;
                int equals = entry.IndexOf('=', 1);
                if (equals < 0) continue;
                environment[entry.Substring(0, equals)] = entry.Substring(equals + 1);
            }
            return environment;
        } catch (InvalidOperationException) { return null; } finally { CloseHandle(process); }
    }
}
'@
# hc's config names no socket for certain only when it is not there, or when it passes line by line until its first
# table: each line blank, a comment, or `<bare key other than socket> = <scalar>`, the scalar whole on that line (a
# basic string with no unescaped quote, a literal string, a number, true or false) and maybe a comment after it. Any
# other line (an array, an inline table, a multiline string, a quoted or dotted key, a value going on to the next
# line, anything else) counts as naming a socket, as does a file that is not a regular one; a table counts only once
# every line before it passed. before-remove.sh's config_names_socket uses the same pattern.
$blank = '^\s*(#.*)?$'
$table = '^\s*\['
$plain = '^\s*([A-Za-z0-9_-]+)\s*=\s*("(?:[^"\\]|\\.)*"|''[^'']*''|[+-]?[0-9][0-9_]*(?:\.[0-9][0-9_]*)?(?:[eE][+-]?[0-9][0-9_]*)?|true|false)\s*(?:#.*)?$'
function ConfigMayNameSocket([string]$Path) {
    if (-not (Test-Path -LiteralPath $Path)) { return $false }
    if (-not (Test-Path -LiteralPath $Path -PathType Leaf)) { return $true }
    foreach ($line in [IO.File]::ReadAllLines($Path)) {
        if ($line -cmatch $blank) { continue }
        if ($line -cmatch $table) { return $false }
        if ($line -cnotmatch $plain -or $Matches[1] -ceq 'socket') { return $true }
    }
    return $false
}
try {
    $file = Join-Path $Data 'hc-session'
    # the record (packages/hc/app-session.ts readAppRecord): the session on its first line, then the pipe the app's core
    # listened at where it names one; a file that is no record names neither
    $session = ''
    $endpoint = ''
    if ((Test-Path -LiteralPath $file -PathType Leaf) -and (Get-Item -LiteralPath $file -Force).Length -le 8192) {
        $text = [IO.File]::ReadAllText($file)
        $lines = @($text.TrimEnd("`n").Split("`n"))
        if (-not $text.Contains([char]0) -and $lines.Count -le 2) {
            $session = $lines[0]
            if ($lines.Count -eq 2) {
                $endpoint = $lines[1]
                if ($endpoint.Length -gt 4096 -or -not ($endpoint.StartsWith('/') -or $endpoint.StartsWith('\\.\pipe\'))) { $session = '' }
            }
        }
    }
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
    # the app recorded where its core listened: another core of that session's name on another pipe is not the app's,
    # and a record from before endpoints names none
    if ($endpoint -cne $pipe) {
        Write-Output "this install recorded $(if ($endpoint) { $endpoint } else { 'no pipe' }) for session $session, not $pipe, so no herdr-core server is stopped. $hand"
        exit 0
    }
    # the process serving the pipe serves the app's session there by its own environment: HC_SESSION names it, and
    # HC_SOCKET names this pipe, or, with none, its own hc config names no socket and the pipe hc names after its own
    # USERNAME is this one (as hc and core-socket.ts sessionSocket name it)
    $server = [OvisPipePeer]::ServerOf($pipe)
    $peer = if ($server -ne 0) { [OvisPipePeer]::EnvironmentOf($server) } else { $null }
    if ($null -eq $peer) {
        Write-Output "could not read which session the server on $pipe serves, so the herdr-core server of session $session is not stopped. $hand"
        exit 0
    }
    $peerSession = if ($peer.ContainsKey('HC_SESSION') -and $peer['HC_SESSION'].Trim()) { $peer['HC_SESSION'].Trim() } else { 'default' }
    $serves = $peerSession -ceq $session
    if ($serves -and $peer.ContainsKey('HC_SOCKET') -and $peer['HC_SOCKET']) { $serves = $peer['HC_SOCKET'] -ieq $pipe }
    elseif ($serves) {
        $peerHome = if ($peer.ContainsKey('XDG_CONFIG_HOME') -and $peer['XDG_CONFIG_HOME']) { $peer['XDG_CONFIG_HOME'] } elseif ($peer.ContainsKey('USERPROFILE')) { Join-Path $peer['USERPROFILE'] '.config' } else { '' }
        $peerUser = if ($peer.ContainsKey('USERNAME')) { $peer['USERNAME'] -replace '[^A-Za-z0-9]', '' } else { '' }
        $serves = $peerHome -and -not (ConfigMayNameSocket (Join-Path $peerHome 'herdr-core\config.toml')) -and ("\\.\pipe\herdr-core-$peerUser-$session.sock" -ceq $pipe)
    }
    if (-not $serves) {
        Write-Output "the server on $pipe (process $server) does not serve session $session by its own settings, so nothing is stopped"
        exit 0
    }
    # the hc the app's next start of its core runs (packages/hc/app-hc.ts selectedHc): the set bin\hc-current names,
    # else the copy -Hc names, from before sets
    $pointer = Join-Path $Data 'bin\hc-current'
    $plain = { param($path) -not ((Get-Item -LiteralPath $path -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) }
    if ((Test-Path -LiteralPath $pointer -PathType Leaf) -and (& $plain $pointer) -and (Get-Item -LiteralPath $pointer -Force).Length -le 128) {
        $name = [IO.File]::ReadAllText($pointer).TrimEnd("`n")
        # only a name the app gives a set, and only a set and hc that are no links (ReparsePoint)
        if ($name -cmatch '^hc-([0-9]+\.[0-9]+\.[0-9]+|unknown)-[0-9a-f]{8}$') {
            $folder = Join-Path $Data "bin\$name"
            $set = Join-Path $folder 'herdr-core.exe'
            if ((Test-Path -LiteralPath $folder -PathType Container) -and (& $plain $folder) -and (Test-Path -LiteralPath $set -PathType Leaf) -and (& $plain $set)) { $Hc = $set }
        }
    }
    if (-not (Test-Path -LiteralPath $Hc -PathType Leaf)) {
        Write-Output "this install has no copy of hc, so the herdr-core server of session $session is not stopped. $hand"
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
