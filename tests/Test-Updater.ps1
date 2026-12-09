# Test-Updater.ps1 - tests for Updater.ps1 (checking for and installing new releases).
# Offline by default: uses fake release lists and temp folders, and never contacts GitHub.
# -Online also lists the real releases and installs the latest one into a temp copy of the app
# (never into this folder).
# Run: powershell -NoProfile -ExecutionPolicy Bypass -File tests\Test-Updater.ps1 [-Online]
param([switch]$Online)

$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent
. (Join-Path $root 'app\lib\Common.ps1')
. (Join-Path $root 'app\lib\Updater.ps1')

$script:fail = 0
$script:pass = 0
function Check([string]$Label, [bool]$Cond, [string]$Detail = '') {
    if ($Cond) { $script:pass++; Write-Host "  PASS  $Label" -ForegroundColor Green }
    else { $script:fail++; Write-Host "  FAIL  $Label  $Detail" -ForegroundColor Red }
}
function Rel([string]$Sha, [string]$Msg) { return [ordered]@{ sha = $Sha; date = '2026-01-01T00:00:00Z'; msg = $Msg } }
function Sha([string]$C) { return ($C * 40) }

$Tmp = Join-Path ([IO.Path]::GetTempPath()) ('WcUpdTest-' + [Guid]::NewGuid().ToString('N').Substring(0, 8))
New-Item -ItemType Directory -Path $Tmp | Out-Null

try {
    # ---- version stamp
    $appDir = Join-Path $Tmp 'app'
    New-Item -ItemType Directory -Path $appDir | Out-Null
    Check 'no version.json -> unknown version' ($null -eq (Get-WcAppVersion $appDir))
    [IO.File]::WriteAllText((Join-Path $appDir 'version.json'), (@{ commit = (Sha 'b'); date = 'd'; build = 7 } | ConvertTo-Json))
    $v = Get-WcAppVersion $appDir
    Check 'version.json is read' ($v.commit -eq (Sha 'b') -and $v.build -eq 7)

    # ---- what is offered
    $rels = @((Rel (Sha 'c') 'Newest'), (Rel (Sha 'b') 'Middle'), (Rel (Sha 'a') 'Oldest'))
    $st = Read-WcUpdateState (Join-Path $Tmp 'state-none')
    Check 'default state: automatic checks on' ($st.auto -eq $true)

    $view = Get-WcUpdateView $rels ([ordered]@{ commit = (Sha 'b') }) $st $false
    Check 'older version -> update available' ($view.available)
    Check 'changes are the releases since this version' (@($view.changes).Count -eq 1 -and $view.changes[0].msg -eq 'Newest')
    Check 'known base' (-not $view.unknownBase)

    $view = Get-WcUpdateView $rels ([ordered]@{ commit = (Sha 'c') }) $st $false
    Check 'latest version -> nothing available' (-not $view.available -and @($view.changes).Count -eq 0)

    $view = Get-WcUpdateView $rels $null $st $false
    Check 'unknown version -> offered latest, recent changes listed' ($view.available -and $view.unknownBase -and @($view.changes).Count -eq 3)

    $view = Get-WcUpdateView @((Rel (Sha 'c') 'Only')) $null $st $false
    Check 'a single release is handled as a list' ($view.latest.sha -eq (Sha 'c') -and @($view.changes).Count -eq 1)

    $json = ConvertTo-Json -InputObject (Get-WcUpdateView @((Rel (Sha 'c') 'Only')) $null $st $false) -Depth 10 -Compress
    Check 'changes stay a JSON array with one release' ($json -match '"changes":\[\{')

    # ---- settings and the daily cache (no network)
    $sd = Join-Path $Tmp 'state'
    $r = Set-WcUpdateSettings $sd ([pscustomobject]@{ skip = (Sha 'c') })
    Check 'skip is saved' ((Read-WcUpdateState $sd).skip -eq (Sha 'c'))
    $view = Get-WcUpdateView $rels ([ordered]@{ commit = (Sha 'b') }) (Read-WcUpdateState $sd) $false
    Check 'skipped release is marked' ($view.skipped)

    $null = Set-WcUpdateSettings $sd ([pscustomobject]@{ auto = $false })
    $view = Get-WcUpdateStatus $Tmp $sd 'auto'
    Check 'automatic check turned off -> no network, nothing offered' (-not $view.available -and $null -eq $view.latest -and -not $view.auto)

    $null = Set-WcUpdateSettings $sd ([pscustomobject]@{ auto = $true })
    $s = Read-WcUpdateState $sd
    $s.lastCheck = (Get-Date).ToString('o'); $s.releases = $rels
    Save-WcUpdateState $sd $s
    $view = Get-WcUpdateStatus $Tmp $sd 'auto'
    Check 'recent check -> saved result reused (no network)' ($view.available -and $view.latest.sha -eq (Sha 'c') -and @($view.changes).Count -eq 1)

    # ---- install guards
    $err = $null; try { Install-WcUpdate $Tmp 'not-a-sha' } catch { $err = $_.Exception.Message }
    Check 'install refuses an invalid release id' ($err -match 'Invalid')
    New-Item -ItemType Directory -Path (Join-Path $Tmp '.git') | Out-Null
    Check 'git checkout detected' (Test-WcDevCheckout $Tmp)
    $err = $null; try { Install-WcUpdate $Tmp (Sha 'c') } catch { $err = $_.Exception.Message }
    Check 'install refuses a git checkout' ($err -match 'git')

    # ---- online: real release list + install into a temp copy
    if ($Online) {
        $copy = Join-Path $Tmp 'copy'
        New-Item -ItemType Directory -Path $copy | Out-Null
        $null = & robocopy.exe (Join-Path $root 'app') (Join-Path $copy 'app') /E /NJH /NJS /NP /NFL /NDL
        Copy-Item (Join-Path $root 'Start.cmd') $copy
        New-Item -ItemType Directory -Path (Join-Path $copy 'config\machines\PC (x)') -Force | Out-Null
        [IO.File]::WriteAllText((Join-Path $copy 'config\config.json'), '{"mine":true}')
        [IO.File]::WriteAllText((Join-Path $copy 'config\machines\PC (x)\undo.json'), '[1]')
        [IO.File]::WriteAllText((Join-Path $copy 'app\stale-file.txt'), 'old')
        Remove-Item (Join-Path $copy 'app\version.json') -ErrorAction SilentlyContinue

        $view = Get-WcUpdateStatus $copy (Join-Path $Tmp 'state2') 'manual'
        Check 'GitHub lists releases' ($view.latest.sha -match '^[0-9a-f]{40}$') "$($view.latest.sha)"
        Check 'unstamped copy is offered the latest' ($view.available -and $view.unknownBase)

        $res = Install-WcUpdate $copy $view.latest.sha
        $nv = Get-WcAppVersion (Join-Path $copy 'app')
        Check 'installed version is stamped' ($nv.commit -eq $view.latest.sha -and $nv.build -ge 1) "$($nv | ConvertTo-Json -Compress)"
        Check 'backup zip written' (Test-Path -LiteralPath $res.backup)
        Check 'app files present after install' ((Test-Path (Join-Path $copy 'app\Server.ps1')) -and (Test-Path (Join-Path $copy 'app\ui\index.html')))
        Check 'files no longer in the release are removed' (-not (Test-Path (Join-Path $copy 'app\stale-file.txt')))
        Check 'starter library installed' (Test-Path (Join-Path $copy 'config\starter.json'))
        Check 'your library is untouched' ([IO.File]::ReadAllText((Join-Path $copy 'config\config.json')) -eq '{"mine":true}')
        Check 'per-PC data is untouched' ([IO.File]::ReadAllText((Join-Path $copy 'config\machines\PC (x)\undo.json')) -eq '[1]')
        $view = Get-WcUpdateStatus $copy (Join-Path $Tmp 'state2') 'manual'
        Check 'after install: up to date' (-not $view.available)
    } else {
        Write-Host '  SKIP  online install test (run with -Online)' -ForegroundColor Yellow
    }
} finally {
    if (Test-Path $Tmp) { Remove-Item $Tmp -Recurse -Force }
}

Write-Host ''
Write-Host "Passed: $script:pass  Failed: $script:fail"
if ($script:fail) { exit 1 }
