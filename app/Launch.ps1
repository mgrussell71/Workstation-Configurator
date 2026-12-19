<#
.SYNOPSIS
    Workstation Configurator launcher (runs un-elevated).
.DESCRIPTION
    Picks a free localhost port and a random session token, starts Server.ps1 elevated
    (one UAC prompt, no window), waits for it, then opens the UI in an Edge app window from this
    un-elevated process so the browser never runs as administrator.
    Windows PowerShell 5.1 compatible. Keep this file ASCII-only.
.PARAMETER ConfigDir
    Use a different config folder (overrides config-path.txt and the default .\config).
.PARAMETER NoElevate
    Run the server without elevation (HKLM changes will fail).
.PARAMETER BrowserTab
    Open in the default browser as a normal tab instead of an Edge app window.
.PARAMETER NoBrowser
    Start the server and print the link instead of opening a browser.
.PARAMETER ShowWindow
    Start the server in a window that stays open, to see why it does not start.
.PARAMETER CheckUpdate
    Check GitHub for a newer release, list what is new, and exit (no server, no admin prompt).
.PARAMETER Update
    Install the newest release (backing up this copy first), then exit. Close the app first.
#>
param(
    [string]$ConfigDir,
    [switch]$NoElevate,
    [switch]$BrowserTab,
    [switch]$NoBrowser,
    [switch]$ShowWindow,
    [switch]$CheckUpdate,
    [switch]$Update,
    [int]$IdleMinutes = 30
)

$ErrorActionPreference = 'Stop'
$AppDir = $PSScriptRoot
. (Join-Path $AppDir 'lib\Common.ps1')

if ($ExecutionContext.SessionState.LanguageMode -ne 'FullLanguage') {
    Write-Host "PowerShell is in $($ExecutionContext.SessionState.LanguageMode) mode on this machine; the app needs FullLanguage." -ForegroundColor Yellow
    exit 2
}

# Free port + token.
$tl = New-Object System.Net.Sockets.TcpListener ([Net.IPAddress]::Loopback, 0)
$tl.Start(); $port = $tl.LocalEndpoint.Port; $tl.Stop()
$bytes = New-Object byte[] 24
$rng = [Security.Cryptography.RandomNumberGenerator]::Create(); $rng.GetBytes($bytes); $rng.Dispose()
$token = ([BitConverter]::ToString($bytes) -replace '-', '').ToLowerInvariant()

# Resolve the config folder here, as the signed-in user: config-path.txt may use %OneDrive% etc.,
# which would point somewhere else (or nowhere) inside a process elevated as another admin.
$ConfigDir = Get-WcConfigDir -AppRoot (Split-Path $AppDir -Parent) -Override $ConfigDir
if ($ConfigDir -match '%') {
    Write-Host "The config folder '$ConfigDir' uses an environment variable that is not set for this user." -ForegroundColor Red
    exit 1
}

if ($CheckUpdate -or $Update) { & (Join-Path $AppDir 'lib\UpdateCli.ps1') -ConfigDir $ConfigDir -Install:$Update; exit $LASTEXITCODE }

# Nothing shows that a server without a window is still running, so it always has an idle limit.
if ($IdleMinutes -lt 1) { $IdleMinutes = 30 }
$psExe = Join-Path $PSHOME 'powershell.exe'
$argList = @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', "`"$AppDir\Server.ps1`"",
    '-Port', $port, '-Token', $token, '-IdleMinutes', $IdleMinutes,
    '-ConfigDir', "`"$($ConfigDir.TrimEnd('\'))`"")
if ($ShowWindow) { $argList = @('-NoExit') + $argList }
# This launcher runs as the person at the keyboard; tell the (possibly differently-elevated) server who that is.
$me = [Security.Principal.WindowsIdentity]::GetCurrent()
$argList += @('-UserSid', $me.User.Value, '-UserName', "`"$($me.Name)`"")

$start = @{ FilePath = $psExe; ArgumentList = $argList; PassThru = $true; WindowStyle = $(if ($ShowWindow) { 'Normal' } else { 'Hidden' }) }
$elevating = -not (Test-WcIsAdmin) -and -not $NoElevate
if ($elevating) { $start['Verb'] = 'RunAs' }

Write-Host 'Starting Workstation Configurator...'
if ($elevating) { Write-Host 'Approve the administrator (UAC) prompt to continue.' }
try {
    $proc = Start-Process @start
} catch {
    Write-Host 'The server was not started (the UAC prompt was cancelled or failed).' -ForegroundColor Yellow
    Write-Host 'To run without admin rights (HKLM changes will fail):  Start.cmd -NoElevate'
    exit 1
}

# Wait for the server to accept connections.
$ready = $false
$deadline = (Get-Date).AddSeconds(60)
while ((Get-Date) -lt $deadline) {
    try { if ($proc.HasExited) { break } } catch { }
    try {
        $c = New-Object Net.Sockets.TcpClient
        $c.Connect('localhost', $port); $c.Close()
        $ready = $true; break
    } catch { Start-Sleep -Milliseconds 300 }
}
if (-not $ready) {
    Write-Host 'The server did not start. To see why, run:  Start.cmd -ShowWindow' -ForegroundColor Red
    exit 1
}

$url = "http://localhost:$port/#token=$token"
$edge = @(
    "${env:ProgramFiles(x86)}\Microsoft\Edge\Application\msedge.exe",
    "$env:ProgramFiles\Microsoft\Edge\Application\msedge.exe"
) | Where-Object { $_ -and (Test-Path -LiteralPath $_) } | Select-Object -First 1

if ($NoBrowser) {
    Write-Host "Server ready. Open this link to use it: $url"
    exit 0
}
if ($edge -and -not $BrowserTab) {
    Start-Process -FilePath $edge -ArgumentList "--app=$url", '--window-size=1400,900'
} else {
    Start-Process $url
}
Write-Host "Opened http://localhost:$port/ The app stops by itself when you close its window."
