# UpdateCli.ps1 - "Start.cmd -CheckUpdate" and "Start.cmd -Update": check for and install releases
# from the command line, without starting the app. Windows PowerShell 5.1 compatible; ASCII only.
param(
    [Parameter(Mandatory = $true)][string]$ConfigDir,
    [switch]$Install
)
$ErrorActionPreference = 'Stop'
$AppDir = Split-Path $PSScriptRoot -Parent
$AppRoot = Split-Path $AppDir -Parent
. (Join-Path $PSScriptRoot 'Common.ps1')
. (Join-Path $PSScriptRoot 'Updater.ps1')

function Get-WcReleaseLine($R) {
    $d = ''
    try { $d = ([datetime]::Parse([string]$R.date)).ToString('yyyy-MM-dd') } catch { }
    return ('  {0}  {1}  {2}' -f ([string]$R.sha).Substring(0, 7), $d, ([string]$R.msg -split "`n")[0])
}

try {
    $stateDir = Get-WcMachineDir -MachinesDir (Join-Path $ConfigDir 'machines')
    $u = Get-WcUpdateStatus $AppRoot $stateDir 'manual'
    $cur = if ($u.current) { $c = $u.current; $(if ($c.build) { "release $($c.build)" } else { ([string]$c.commit).Substring(0, 7) }) } else { 'unknown' }
    Write-Host "Workstation Configurator: this copy is $cur. Updates come from github.com/$($u.repo)."
    if ($u.newer) {
        Write-Host ($(if ($u.unknownBase) { 'Recent releases:' } else { "What's new:" }))
        foreach ($r in $u.changes) { Write-Host (Get-WcReleaseLine $r) }
    }
    if ($u.message) { Write-Host $u.message }
    if (-not $Install) {
        if ($u.available) { Write-Host 'To install it: Start.cmd -Update' -ForegroundColor Cyan }
        exit 0
    }
    if (-not $u.available) { Write-Host 'Nothing to install.'; exit 0 }
    Write-Host 'Installing (a copy of this version is saved in backups\ first)...'
    $r = Install-WcUpdate $AppRoot $stateDir $u.latest.sha
    Write-Host $r.message -ForegroundColor Green
    Write-Host "Backup: $($r.backup)"
    Write-Host 'If the app is open, click Restart app (or close it and run Start.cmd) to use the new version.'
    exit 0
} catch {
    Write-Host "Update failed: $($_.Exception.Message)" -ForegroundColor Red
    exit 1
}
