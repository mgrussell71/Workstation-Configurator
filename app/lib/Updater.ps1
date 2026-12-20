# Updater.ps1 - finds a newer build of Workstation Configurator on GitHub and installs it in place.
# Windows PowerShell 5.1 compatible. Keep this file ASCII-only.
#
# Same model as LaunchPad and Lab Configurator: every commit on main that changes app\ is a release,
# and its commit message is shown to users as "What's new". app\version.json records the release this
# copy came from. Only a release found in GitHub's list is ever installed.
#
# Installing replaces app\, Start.cmd, README.md, LICENSE and config\starter.json. It never touches
# config\config.json, config\machines\ or anything else. The previous copy is zipped into backups\
# first and put back if installing fails. A git checkout is never updated: use git pull there.
#
# Also used from the command line: Start.cmd -CheckUpdate / Start.cmd -Update (see Launch.ps1).

$script:WcUpdateRepo = 'mgrussell71/Workstation-Configurator'
$script:WcUpdateBranch = 'main'
$script:WcUpdateApi = 'https://api.github.com'
$script:WcUpdateDays = 1        # automatic checks at most this often
$script:WcWebHook = $null       # tests: scriptblock param($Url, $OutFile) -> @{ Content; Headers }

# Files a release must contain before anything is changed.
$script:WcReleaseFiles = @('Start.cmd', 'app\Launch.ps1', 'app\Server.ps1', 'app\lib\Common.ps1', 'app\lib\Updater.ps1',
    'app\ui\index.html', 'app\ui\app.js', 'config\starter.json')
# Files a release brings besides app\ (everything else in the copy stays).
$script:WcReleaseTop = @('Start.cmd', 'README.md', 'LICENSE')

function Initialize-WcWeb {
    try { [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12 } catch { }
}

function Invoke-WcWeb([string]$Url, [string]$OutFile) {
    if ($script:WcWebHook) { return (& $script:WcWebHook $Url $OutFile) }
    Initialize-WcWeb
    $p = @{ Uri = $Url; UseBasicParsing = $true; TimeoutSec = $(if ($OutFile) { 300 } else { 30 })
        Headers = @{ 'User-Agent' = 'Workstation-Configurator'; Accept = 'application/vnd.github+json' } }
    if ($OutFile) { $p.OutFile = $OutFile }
    try {
        $r = Invoke-WebRequest @p
        if ($OutFile) { return @{ Content = $null; Headers = @{} } }
        return @{ Content = $r.Content; Headers = $r.Headers }
    } catch {
        $code = $null
        try { $code = [int]$_.Exception.Response.StatusCode } catch { }
        if ($code -eq 403 -or $code -eq 429) { throw 'GitHub is busy right now (403/429). Try again in a few minutes.' }
        if ($code -eq 404) { throw 'GitHub could not find the release (404).' }
        if ($code) { throw "GitHub returned $code." }
        throw "Could not reach GitHub: $($_.Exception.Message)"
    }
}

# The copy's own version stamp, or $null for a copy that was never installed by the updater.
# Accepts every version.json shape written so far (older ones have no notes/source).
function Get-WcAppVersion([string]$AppDir) {
    $f = Join-Path $AppDir 'version.json'
    if (-not (Test-Path -LiteralPath $f)) { return $null }
    try { $v = [IO.File]::ReadAllText($f) | ConvertFrom-Json } catch { return $null }
    if (-not $v.commit) { return $null }
    return [ordered]@{ commit = [string]$v.commit; date = [string]$v.date; build = $v.build; notes = [string]$v.notes; source = [string]$v.source }
}

# A git checkout (development copy) is updated with git, never by the updater.
function Test-WcDevCheckout([string]$AppRoot) { return (Test-Path -LiteralPath (Join-Path $AppRoot '.git')) }

# Releases, newest first: [{ sha, date, msg }]
function Get-WcReleases {
    $url = "$($script:WcUpdateApi)/repos/$($script:WcUpdateRepo)/commits?path=app&sha=$($script:WcUpdateBranch)&per_page=30"
    $parsed = ConvertFrom-Json -InputObject (Invoke-WcWeb $url).Content
    $list = @($parsed)
    return @($list | ForEach-Object {
        [ordered]@{ sha = [string]$_.sha; date = [string]$_.commit.committer.date; msg = ([string]$_.commit.message).Trim() }
    })
}

# Release number = how many commits changed app\ up to and including this one.
function Get-WcBuildNumber([string]$Sha) {
    $r = Invoke-WcWeb "$($script:WcUpdateApi)/repos/$($script:WcUpdateRepo)/commits?path=app&sha=$Sha&per_page=1"
    $link = [string]$r.Headers['Link']
    if ($link -match '[?&]page=(\d+)>; rel="last"') { return [int]$Matches[1] }
    $parsed = ConvertFrom-Json -InputObject $r.Content
    return @($parsed).Count
}

function Get-WcUpdateKey { return "github|$($script:WcUpdateRepo)|$($script:WcUpdateBranch)" }

# Per-PC: the automatic-check switch, a skipped release, and the last check (reused for a day).
function Read-WcUpdateState([string]$StateDir) {
    $f = Join-Path $StateDir 'update.json'
    $s = $null
    if (Test-Path -LiteralPath $f) { try { $s = [IO.File]::ReadAllText($f) | ConvertFrom-Json } catch { } }
    $out = [ordered]@{ auto = $true; skip = $null; lastCheck = $null; key = $null; about = $null; releases = @() }
    if ($s) {
        if ($null -ne $s.auto) { $out.auto = [bool]$s.auto }
        $out.skip = $s.skip; $out.lastCheck = $s.lastCheck; $out.key = $s.key; $out.about = $s.about
        if ($s.releases) { $out.releases = @($s.releases) }
    }
    return $out
}

function Save-WcUpdateState([string]$StateDir, $State) {
    if (-not (Test-Path -LiteralPath $StateDir)) { New-Item -ItemType Directory -Path $StateDir -Force | Out-Null }
    [IO.File]::WriteAllText((Join-Path $StateDir 'update.json'), ($State | ConvertTo-Json -Depth 5))
}

# What the app and the command line show: current version, newest release, the changes in between.
function Get-WcUpdateView($Releases, $Current, $State, [bool]$Dev) {
    $Releases = @($Releases)
    $latest = if ($Releases.Count) { $Releases[0] } else { $null }
    $cur = if ($Current) { [string]$Current.commit } else { '' }
    $idx = -1
    for ($i = 0; $i -lt $Releases.Count; $i++) { if ($Releases[$i].sha -eq $cur) { $idx = $i; break } }
    if ($idx -lt 0) { $changes = @($Releases | Select-Object -First 10) } else { $changes = @($Releases | Select-Object -First $idx) }
    $newer = [bool]($latest -and $latest.sha -ne $cur)
    $message = ''
    if (-not $State.auto -and -not $Releases.Count) { $message = 'Automatic update checks are off on this PC.' }
    elseif (-not $Releases.Count) { $message = 'No releases were found on GitHub.' }
    elseif ($Dev -and $newer) { $message = 'This copy is a git checkout: update it with git pull.' }
    elseif (-not $newer) { $message = 'Up to date.' }
    return [ordered]@{
        current     = $Current
        latest      = $latest
        changes     = @($changes)
        newer       = $newer
        available   = [bool]($newer -and -not $Dev)
        summary     = $(if ($newer) { ([string]$latest.msg -split "`n")[0] } else { '' })
        message     = $message
        unknownBase = ($idx -lt 0)
        skipped     = [bool]($newer -and $State.skip -eq $latest.sha)
        devCheckout = $Dev
        auto        = $State.auto
        lastCheck   = $State.lastCheck
        repo        = $script:WcUpdateRepo
    }
}

# Mode 'auto': reuses the last check if it is less than a day old (and does nothing if checks are off).
# Mode 'manual': always asks GitHub.
function Get-WcUpdateStatus([string]$AppRoot, [string]$StateDir, [string]$Mode) {
    $current = Get-WcAppVersion (Join-Path $AppRoot 'app')
    $dev = Test-WcDevCheckout $AppRoot
    $state = Read-WcUpdateState $StateDir
    $key = Get-WcUpdateKey
    # An answer counts only for the version it was about: another PC may have updated a shared copy since,
    # and then this PC's saved list can be older than what is installed.
    $about = if ($current) { [string]$current.commit } else { '' }
    $fresh = $false
    if ($state.lastCheck -and $state.key -eq $key -and [string]$state.about -eq $about) {
        try { $fresh = ((Get-Date) - [datetime]::Parse([string]$state.lastCheck)).TotalDays -lt $script:WcUpdateDays } catch { }
    }
    if ($Mode -ne 'manual') {
        if (-not $state.auto) { return (Get-WcUpdateView @() $current $state $dev) }
        if ($fresh -and $state.releases.Count) { return (Get-WcUpdateView @($state.releases) $current $state $dev) }
    }
    $releases = @(Get-WcReleases)
    $state.releases = $releases
    $state.lastCheck = (Get-Date).ToString('o')
    $state.key = $key
    $state.about = $about
    Save-WcUpdateState $StateDir $state
    return (Get-WcUpdateView $releases $current $state $dev)
}

function Set-WcUpdateSettings([string]$StateDir, $Body) {
    $state = Read-WcUpdateState $StateDir
    if ($null -ne $Body.auto) { $state.auto = [bool]$Body.auto }
    if ($null -ne $Body.skip) { $state.skip = [string]$Body.skip }
    Save-WcUpdateState $StateDir $state
    return [ordered]@{ auto = $state.auto; skip = $state.skip }
}

function Invoke-WcMirror([string]$From, [string]$To) {
    $null = & robocopy.exe $From $To /MIR /R:2 /W:1 /NJH /NJS /NP /NFL /NDL
    if ($LASTEXITCODE -ge 8) { throw "Copying files failed (robocopy exit code $LASTEXITCODE)." }
    $global:LASTEXITCODE = 0
}

# Copies this copy's release files (app\, the top files, config\starter.json) to $To, or back.
function Copy-WcReleaseFiles([string]$From, [string]$To) {
    Invoke-WcMirror (Join-Path $From 'app') (Join-Path $To 'app')
    foreach ($f in $script:WcReleaseTop) {
        $p = Join-Path $From $f
        if (Test-Path -LiteralPath $p) { Copy-Item -LiteralPath $p -Destination (Join-Path $To $f) -Force }
    }
    $st = Join-Path $From 'config\starter.json'
    if (Test-Path -LiteralPath $st) {
        $cfg = Join-Path $To 'config'
        if (-not (Test-Path -LiteralPath $cfg)) { New-Item -ItemType Directory -Path $cfg -Force | Out-Null }
        Copy-Item -LiteralPath $st -Destination (Join-Path $cfg 'starter.json') -Force
    }
}

# Installs the newest release, or release $Sha if given. $Sha must be one of the releases GitHub lists.
function Install-WcUpdate([string]$AppRoot, [string]$StateDir, [string]$Sha) {
    if (Test-WcDevCheckout $AppRoot) { throw 'This copy is a git checkout. Update it with git pull instead.' }
    $releases = @(Get-WcReleases)
    if (-not $releases.Count) { throw 'No releases were found on GitHub.' }
    $rel = if ($Sha) { $releases | Where-Object { $_.sha -eq $Sha } | Select-Object -First 1 } else { $releases[0] }
    if (-not $rel) { throw "That release is not one of the releases GitHub lists for $($script:WcUpdateRepo); nothing was changed." }
    $old = Get-WcAppVersion (Join-Path $AppRoot 'app')
    $tmp = Join-Path ([IO.Path]::GetTempPath()) ('wc-update-' + [guid]::NewGuid().ToString('N').Substring(0, 8))
    New-Item -ItemType Directory -Path $tmp -Force | Out-Null
    try {
        # 1. Download that exact commit and unpack it
        $zip = Join-Path $tmp 'release.zip'
        $null = Invoke-WcWeb "$($script:WcUpdateApi)/repos/$($script:WcUpdateRepo)/zipball/$($rel.sha)" $zip
        $src = Join-Path $tmp 'src'
        Expand-WcReleaseZip $zip $src

        # 2. Check it is a complete, readable build before touching anything
        foreach ($f in $script:WcReleaseFiles) {
            if (-not (Test-Path -LiteralPath (Join-Path $src $f))) { throw "The release is missing $f; nothing was changed." }
        }
        foreach ($ps in Get-ChildItem -LiteralPath (Join-Path $src 'app') -Filter '*.ps1' -Recurse) {
            $errs = $null
            $null = [Management.Automation.Language.Parser]::ParseFile($ps.FullName, [ref]$null, [ref]$errs)
            if ($errs -and $errs.Count) { throw "The release has an error in $($ps.Name); nothing was changed." }
        }

        # 3. Back up this copy's release files (keep the newest 5)
        $bdir = Join-Path $AppRoot 'backups'
        if (-not (Test-Path -LiteralPath $bdir)) { New-Item -ItemType Directory -Path $bdir -Force | Out-Null }
        $tag = if ($old) { ([string]$old.commit).Substring(0, [math]::Min(7, ([string]$old.commit).Length)) } else { 'unknown' }
        $backup = Join-Path $bdir ('app-{0}-{1}.zip' -f (Get-Date -Format 'yyyyMMdd-HHmmss'), $tag)
        $stage = Join-Path $tmp 'backup'
        Copy-WcReleaseFiles $AppRoot $stage
        New-WcZip $stage $backup
        Get-ChildItem -LiteralPath $bdir -Filter 'app-*.zip' | Sort-Object Name -Descending | Select-Object -Skip 5 | Remove-Item -Force

        # 4. Install; on failure put the previous copy back
        try { Copy-WcReleaseFiles $src $AppRoot }
        catch {
            $msg = $_.Exception.Message
            try { Copy-WcReleaseFiles $stage $AppRoot } catch { }
            throw "Installing the update failed and the previous version was put back: $msg"
        }

        # 5. Stamp the version, and forget the last check so the next one sees the new version
        $build = $null
        try { $build = Get-WcBuildNumber $rel.sha } catch { }
        $ver = [ordered]@{ commit = [string]$rel.sha; date = [string]$rel.date; build = $build
            notes = ([string]$rel.msg -split "`n")[0]; source = 'github'; installed = (Get-Date).ToString('o') }
        [IO.File]::WriteAllText((Join-Path $AppRoot 'app\version.json'), (ConvertTo-Json -InputObject $ver))
        if ($StateDir) {
            $state = Read-WcUpdateState $StateDir
            $state.lastCheck = $null; $state.releases = @()
            Save-WcUpdateState $StateDir $state
        }
        $label = if ($build) { "release $build" } else { ([string]$rel.sha).Substring(0, 7) }
        return [ordered]@{ ok = $true; commit = [string]$rel.sha; version = $ver; backup = $backup
            message = "Updated to $label ($($ver.notes))." }
    } finally {
        Remove-Item -LiteralPath $tmp -Recurse -Force -ErrorAction SilentlyContinue
    }
}

# Unpacks a release zip; GitHub's zips wrap everything in one top folder.
function Expand-WcReleaseZip([string]$Zip, [string]$To) {
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $x = $To + '.x'
    [IO.Compression.ZipFile]::ExtractToDirectory($Zip, $x)
    $top = @(Get-ChildItem -LiteralPath $x)
    if ($top.Count -eq 1 -and $top[0].PSIsContainer -and -not (Test-Path -LiteralPath (Join-Path $x 'Start.cmd'))) { Move-Item -LiteralPath $top[0].FullName -Destination $To }
    else { Move-Item -LiteralPath $x -Destination $To }
    Remove-Item -LiteralPath $x -Recurse -Force -ErrorAction SilentlyContinue
}

# Zips a folder with "/" in entry names. (.NET Framework's CreateFromDirectory writes "\", which
# other zip tools read as part of the file name.)
function New-WcZip([string]$Folder, [string]$Zip) {
    Add-Type -AssemblyName System.IO.Compression
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $Folder = [IO.Path]::GetFullPath($Folder).TrimEnd('\')
    $fs = [IO.File]::Open($Zip, 'CreateNew')
    $archive = New-Object IO.Compression.ZipArchive($fs, [IO.Compression.ZipArchiveMode]::Create)
    try {
        foreach ($f in (Get-ChildItem -LiteralPath $Folder -Recurse -File -Force)) {
            $name = $f.FullName.Substring($Folder.Length + 1).Replace('\', '/')
            [void][IO.Compression.ZipFileExtensions]::CreateEntryFromFile($archive, $f.FullName, $name)
        }
    }
    finally { $archive.Dispose(); $fs.Dispose() }
}
