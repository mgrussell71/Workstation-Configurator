# Test-Updater.ps1 - tests for Updater.ps1 (checking for and installing new releases).
# Offline by default: GitHub is replaced by a hook that serves a fake release list and a release zip
# built from this working tree, installed into temp folders (never into this folder).
# -Online also lists the real releases and installs the latest one into a temp copy.
# Run: powershell -NoProfile -ExecutionPolicy Bypass -File tests\Test-Updater.ps1 [-Online]
param([switch]$Online)

$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent
. (Join-Path $root 'app\lib\Common.ps1')
. (Join-Path $root 'app\lib\Updater.ps1')
Add-Type -AssemblyName System.IO.Compression.FileSystem

$script:fail = 0
$script:pass = 0
function Check([string]$Label, [bool]$Cond, [string]$Detail = '') {
    if ($Cond) { $script:pass++; Write-Host "  PASS  $Label" -ForegroundColor Green }
    else { $script:fail++; Write-Host "  FAIL  $Label  $Detail" -ForegroundColor Red }
}
function Rel([string]$Sha, [string]$Msg) { return [ordered]@{ sha = $Sha; date = '2026-01-01T00:00:00Z'; msg = $Msg } }
function Sha([string]$C) { return ($C * 40) }
function Try-It([scriptblock]$Block) { try { & $Block; return $null } catch { return $_.Exception.Message } }

# A copy of the app as installed: release files + a library, per-PC data and an old version stamp.
function New-Copy([string]$Dir) {
    $null = & robocopy.exe (Join-Path $root 'app') (Join-Path $Dir 'app') /E /XF version.json /NJH /NJS /NP /NFL /NDL
    foreach ($f in 'Start.cmd', 'README.md', 'LICENSE') { Copy-Item (Join-Path $root $f) $Dir }
    New-Item -ItemType Directory -Path (Join-Path $Dir 'config\machines\PC (x)') -Force | Out-Null
    Copy-Item (Join-Path $root 'config\starter.json') (Join-Path $Dir 'config')
    [IO.File]::WriteAllText((Join-Path $Dir 'config\config.json'), '{"mine":true}')
    [IO.File]::WriteAllText((Join-Path $Dir 'config\machines\PC (x)\undo.json'), '[1]')
    [IO.File]::WriteAllText((Join-Path $Dir 'app\stale-file.txt'), 'old')
    # the shape release 3 wrote: no notes/source
    [IO.File]::WriteAllText((Join-Path $Dir 'app\version.json'), (@{ commit = (Sha 'a'); date = '2026-01-01T00:00:00Z'; build = 1; installed = 'x' } | ConvertTo-Json))
}

# A release zip the way GitHub serves it: everything under one top folder. $Mutate can break it.
function New-ReleaseZip([string]$Zip, [scriptblock]$Mutate) {
    $stage = $Zip + '.stage'
    $top = Join-Path $stage 'owner-Workstation-Configurator-1234567'
    $null = & robocopy.exe (Join-Path $root 'app') (Join-Path $top 'app') /E /XF version.json /NJH /NJS /NP /NFL /NDL
    foreach ($f in 'Start.cmd', 'README.md', 'LICENSE') { Copy-Item (Join-Path $root $f) $top }
    New-Item -ItemType Directory -Path (Join-Path $top 'config') | Out-Null
    Copy-Item (Join-Path $root 'config\starter.json') (Join-Path $top 'config')
    [IO.File]::WriteAllText((Join-Path $top 'app\ui\new-in-release.txt'), 'new')
    if ($Mutate) { & $Mutate $top }
    New-WcZip $stage $Zip
    Remove-Item $stage -Recurse -Force
}

# Fake GitHub: the commits list, a release count, and one zip for every zipball.
function Use-FakeGitHub($Releases, [string]$Zip) {
    $script:FakeReleases = @($Releases); $script:FakeZip = $Zip; $script:Downloads = 0
    $script:WcWebHook = {
        param($Url, $OutFile)
        if ($OutFile) { $script:Downloads++; Copy-Item $script:FakeZip $OutFile; return @{ Content = $null; Headers = @{} } }
        if ($Url -match 'per_page=1$') { return @{ Content = '[{}]'; Headers = @{ Link = '<https://x/commits?page=2>; rel="next", <https://x/commits?page=3>; rel="last"' } } }
        $json = ConvertTo-Json -InputObject @($script:FakeReleases | ForEach-Object { @{ sha = $_.sha; commit = @{ message = $_.msg; committer = @{ date = $_.date } } } }) -Depth 5
        return @{ Content = $json; Headers = @{} }
    }
}

$Tmp = Join-Path ([IO.Path]::GetTempPath()) ('WcUpdTest-' + [Guid]::NewGuid().ToString('N').Substring(0, 8))
New-Item -ItemType Directory -Path $Tmp | Out-Null

try {
    # ---- version stamp
    $appDir = Join-Path $Tmp 'app'
    New-Item -ItemType Directory -Path $appDir | Out-Null
    Check 'no version.json -> unknown version' ($null -eq (Get-WcAppVersion $appDir))
    [IO.File]::WriteAllText((Join-Path $appDir 'version.json'), (@{ commit = (Sha 'b'); date = 'd'; build = 7; installed = 'x' } | ConvertTo-Json))
    $v = Get-WcAppVersion $appDir
    Check 'older version.json shape is read' ($v.commit -eq (Sha 'b') -and $v.build -eq 7 -and $v.notes -eq '')

    # ---- what is offered
    $rels = @((Rel (Sha 'c') "Newest`n`nDetails"), (Rel (Sha 'b') 'Middle'), (Rel (Sha 'a') 'Oldest'))
    $st = Read-WcUpdateState (Join-Path $Tmp 'state-none')
    Check 'default state: automatic checks on' ($st.auto -eq $true)

    $view = Get-WcUpdateView $rels ([ordered]@{ commit = (Sha 'b') }) $st $false
    Check 'older version -> update available' ($view.available -and $view.newer)
    Check 'changes are the releases since this version' (@($view.changes).Count -eq 1 -and $view.changes[0].msg -like 'Newest*')
    Check 'summary is the first line of the newest release' ($view.summary -eq 'Newest')
    $view = Get-WcUpdateView $rels ([ordered]@{ commit = (Sha 'c') }) $st $false
    Check 'latest version -> up to date' (-not $view.available -and @($view.changes).Count -eq 0 -and $view.message -eq 'Up to date.')
    $view = Get-WcUpdateView $rels $null $st $false
    Check 'unknown version -> offered latest, recent changes listed' ($view.available -and $view.unknownBase -and @($view.changes).Count -eq 3)
    $view = Get-WcUpdateView $rels ([ordered]@{ commit = (Sha 'b') }) $st $true
    Check 'git checkout -> newer shown but not installable, says git pull' ($view.newer -and -not $view.available -and $view.message -match 'git pull')
    $json = ConvertTo-Json -InputObject (Get-WcUpdateView @((Rel (Sha 'c') 'Only')) $null $st $false) -Depth 10 -Compress
    Check 'changes stay a JSON array with one release' ($json -match '"changes":\[\{')

    # ---- settings and the daily cache (no network: the hook throws if called)
    $script:WcWebHook = { param($Url, $OutFile) throw "unexpected network call: $Url" }
    $sd = Join-Path $Tmp 'state'
    $null = Set-WcUpdateSettings $sd ([pscustomobject]@{ skip = (Sha 'c') })
    $view = Get-WcUpdateView $rels ([ordered]@{ commit = (Sha 'b') }) (Read-WcUpdateState $sd) $false
    Check 'skipped release is marked' ($view.skipped)
    $null = Set-WcUpdateSettings $sd ([pscustomobject]@{ auto = $false })
    $view = Get-WcUpdateStatus $Tmp $sd 'auto'
    Check 'automatic checks off -> no network, nothing offered' (-not $view.available -and $null -eq $view.latest -and $view.message -match 'off')
    $null = Set-WcUpdateSettings $sd ([pscustomobject]@{ auto = $true })
    $s = Read-WcUpdateState $sd
    $s.lastCheck = (Get-Date).ToString('o'); $s.releases = $rels; $s.key = (Get-WcUpdateKey)
    $s['about'] = (Get-WcAppVersion $appDir).commit
    Save-WcUpdateState $sd $s
    $view = Get-WcUpdateStatus $Tmp $sd 'auto'
    Check 'recent check -> saved result reused (no network)' ($view.available -and $view.latest.sha -eq (Sha 'c'))
    # Another PC updated the shared copy: this PC's saved list is older than the installed version.
    $vf = Join-Path $appDir 'version.json'; $was = [IO.File]::ReadAllText($vf)
    [IO.File]::WriteAllText($vf, (@{ commit = (Sha 'e') } | ConvertTo-Json))
    $err = Try-It { $script:staleView = Get-WcUpdateStatus $Tmp $sd 'auto' }
    Check 'saved result about another version is not reused' ($err -match 'unexpected network call') "offered: $($script:staleView.latest.sha)"
    [IO.File]::WriteAllText($vf, $was)
    $s.key = 'github|someone/else|main'; Save-WcUpdateState $sd $s
    $err = Try-It { Get-WcUpdateStatus $Tmp $sd 'auto' }
    Check 'saved result for another source is not reused' ($err -match 'unexpected network call')

    # ---- install (offline, through the fake GitHub)
    $zip = Join-Path $Tmp 'release.zip'
    New-ReleaseZip $zip $null
    $relSha = '0123456789abcdef0123456789abcdef01234567'
    Use-FakeGitHub @((Rel $relSha "Release four`n`nBody"), (Rel (Sha 'a') 'Release three')) $zip
    $copy = Join-Path $Tmp 'copy'; New-Copy $copy
    $cstate = Join-Path $copy 'config\machines\PC (x)'

    $err = Try-It { Install-WcUpdate $copy $cstate (Sha 'f') }
    Check 'a release id GitHub does not list is refused' ($err -match 'not one of the releases' -and $script:Downloads -eq 0) "$err"
    Check '...and nothing was changed' ((Test-Path (Join-Path $copy 'app\stale-file.txt')) -and (Get-WcAppVersion (Join-Path $copy 'app')).commit -eq (Sha 'a'))

    $view = Get-WcUpdateStatus $copy $cstate 'manual'
    Check 'stamped copy sees exactly one new release' ($view.available -and @($view.changes).Count -eq 1 -and $view.summary -eq 'Release four')

    $r = Install-WcUpdate $copy $cstate $relSha
    $nv = Get-WcAppVersion (Join-Path $copy 'app')
    Check 'installed version is stamped with notes and source' ($nv.commit -eq $relSha -and $nv.notes -eq 'Release four' -and $nv.source -eq 'github' -and $nv.build -eq 3) ($nv | ConvertTo-Json -Compress)
    Check 'install message names the release' ($r.message -match 'release 3' -and $r.message -match 'Release four') $r.message
    Check 'new files arrive' (Test-Path (Join-Path $copy 'app\ui\new-in-release.txt'))
    Check 'files no longer in the release are removed' (-not (Test-Path (Join-Path $copy 'app\stale-file.txt')))
    Check 'your library is untouched' ([IO.File]::ReadAllText((Join-Path $copy 'config\config.json')) -eq '{"mine":true}')
    Check 'per-PC data is untouched' ([IO.File]::ReadAllText((Join-Path $copy 'config\machines\PC (x)\undo.json')) -eq '[1]')
    Check 'last check is forgotten after installing' ($null -eq (Read-WcUpdateState $cstate).lastCheck)

    $z = [IO.Compression.ZipFile]::OpenRead($r.backup)
    try { $names = @($z.Entries | ForEach-Object { $_.FullName }) } finally { $z.Dispose() }
    Check 'backup zip uses / in entry names' (-not ($names -match '\\') -and ($names -contains 'app/Server.ps1'))
    Check 'backup holds the old version, stamp and starter' (($names -contains 'app/version.json') -and ($names -contains 'app/stale-file.txt') -and ($names -contains 'config/starter.json'))

    $view = Get-WcUpdateStatus $copy $cstate 'manual'
    Check 'after install: up to date' (-not $view.newer)

    # A broken release is refused before anything changes.
    $copy2 = Join-Path $Tmp 'copy2'; New-Copy $copy2
    $bad = Join-Path $Tmp 'bad.zip'
    New-ReleaseZip $bad { param($t) Remove-Item (Join-Path $t 'app\Server.ps1') }
    Use-FakeGitHub @((Rel $relSha 'Broken')) $bad
    $err = Try-It { Install-WcUpdate $copy2 $null $relSha }
    Check 'release missing a file is refused' ($err -match 'missing app\\Server.ps1') "$err"
    $bad2 = Join-Path $Tmp 'bad2.zip'
    New-ReleaseZip $bad2 { param($t) [IO.File]::WriteAllText((Join-Path $t 'app\lib\Common.ps1'), 'function {') }
    Use-FakeGitHub @((Rel $relSha 'Broken')) $bad2
    $err = Try-It { Install-WcUpdate $copy2 $null $relSha }
    Check 'release with a script error is refused' ($err -match 'error in Common.ps1') "$err"
    Check '...and the copy was not changed' ((Test-Path (Join-Path $copy2 'app\stale-file.txt')) -and -not (Test-Path (Join-Path $copy2 'backups')))

    New-Item -ItemType Directory -Path (Join-Path $copy2 '.git') | Out-Null
    $err = Try-It { Install-WcUpdate $copy2 $null $relSha }
    Check 'install refuses a git checkout' ($err -match 'git pull')
    $script:WcWebHook = $null

    # ---- online: real release list + install into a temp copy
    if ($Online) {
        $copy3 = Join-Path $Tmp 'copy3'; New-Copy $copy3
        Remove-Item (Join-Path $copy3 'app\version.json')
        $st3 = Join-Path $copy3 'config\machines\PC (x)'
        $view = Get-WcUpdateStatus $copy3 $st3 'manual'
        Check 'GitHub lists releases' ($view.latest.sha -match '^[0-9a-f]{40}$') "$($view.latest.sha)"
        $r = Install-WcUpdate $copy3 $st3 $null
        $nv = Get-WcAppVersion (Join-Path $copy3 'app')
        Check 'latest release installed and stamped' ($nv.commit -eq $view.latest.sha -and $nv.build -ge 1) ($nv | ConvertTo-Json -Compress)
        Check 'your library is untouched (online)' ([IO.File]::ReadAllText((Join-Path $copy3 'config\config.json')) -eq '{"mine":true}')
    } else {
        Write-Host '  SKIP  online install test (run with -Online)' -ForegroundColor Yellow
    }
} finally {
    $script:WcWebHook = $null
    if (Test-Path $Tmp) { Remove-Item $Tmp -Recurse -Force }
}

Write-Host ''
Write-Host "Passed: $script:pass  Failed: $script:fail"
if ($script:fail) { exit 1 }
