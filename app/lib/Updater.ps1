# Updater.ps1 - check GitHub for a newer build of the app and install it in place.
#
# Model (same as LaunchPad): every commit on main that changes app\ is a release, and its commit
# message is shown to users as "What's new". app\version.json records the commit this copy was
# installed from. Installing replaces app\ (plus Start.cmd, README.md, LICENSE and
# config\starter.json) and never touches config\config.json, config\machines\ or anything else.
# A zip of the old app\ is kept in backups\ first.

$script:WcUpdateRepo = 'mgrussell71/Workstation-Configurator'
$script:WcUpdateBranch = 'main'
$script:WcUpdateDays = 1        # automatic checks at most this often

function Initialize-WcWeb {
    try { [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12 } catch { }
}

function Invoke-WcGitHub([string]$Url) {
    Initialize-WcWeb
    $h = @{ 'User-Agent' = 'Workstation-Configurator'; 'Accept' = 'application/vnd.github+json' }
    try { return Invoke-WebRequest -Uri $Url -Headers $h -UseBasicParsing -TimeoutSec 20 }
    catch {
        $code = $null
        try { $code = [int]$_.Exception.Response.StatusCode } catch { }
        if ($code -eq 403 -or $code -eq 429) { throw 'GitHub is busy right now. Try again in a few minutes.' }
        if ($code) { throw "GitHub returned $code." }
        throw "Could not reach GitHub: $($_.Exception.Message)"
    }
}

# The copy's own version stamp, or $null for a copy that was never installed by the updater.
function Get-WcAppVersion([string]$AppDir) {
    $f = Join-Path $AppDir 'version.json'
    if (-not (Test-Path -LiteralPath $f)) { return $null }
    try { $v = [IO.File]::ReadAllText($f) | ConvertFrom-Json } catch { return $null }
    if (-not $v.commit) { return $null }
    return [ordered]@{ commit = [string]$v.commit; date = [string]$v.date; build = $v.build }
}

# A git checkout (development copy) is updated with git, never by the updater.
function Test-WcDevCheckout([string]$AppRoot) { return (Test-Path -LiteralPath (Join-Path $AppRoot '.git')) }

# Releases, newest first: [{ sha, date, msg }]
function Get-WcReleases {
    $url = "https://api.github.com/repos/$($script:WcUpdateRepo)/commits?path=app&sha=$($script:WcUpdateBranch)&per_page=30"
    $r = Invoke-WcGitHub $url
    $parsed = ConvertFrom-Json -InputObject $r.Content
    $list = @($parsed)
    if (-not $list.Count) { throw 'No releases were found on GitHub.' }
    return @($list | ForEach-Object {
        [ordered]@{ sha = [string]$_.sha; date = [string]$_.commit.committer.date; msg = ([string]$_.commit.message).Trim() }
    })
}

# Release number = how many commits changed app\ up to and including this one.
function Get-WcBuildNumber([string]$Sha) {
    $r = Invoke-WcGitHub "https://api.github.com/repos/$($script:WcUpdateRepo)/commits?path=app&sha=$Sha&per_page=1"
    $link = [string]$r.Headers['Link']
    if ($link -match '[?&]page=(\d+)>; rel="last"') { return [int]$Matches[1] }
    $parsed = ConvertFrom-Json -InputObject $r.Content
    return @($parsed).Count
}

function Read-WcUpdateState([string]$StateDir) {
    $f = Join-Path $StateDir 'update.json'
    $s = $null
    if (Test-Path -LiteralPath $f) { try { $s = [IO.File]::ReadAllText($f) | ConvertFrom-Json } catch { } }
    $out = [ordered]@{ auto = $true; lastCheck = $null; skip = $null; releases = @() }
    if ($s) {
        if ($null -ne $s.auto) { $out.auto = [bool]$s.auto }
        $out.lastCheck = $s.lastCheck; $out.skip = $s.skip
        if ($s.releases) { $out.releases = @($s.releases) }
    }
    return $out
}

function Save-WcUpdateState([string]$StateDir, $State) {
    if (-not (Test-Path -LiteralPath $StateDir)) { New-Item -ItemType Directory -Path $StateDir -Force | Out-Null }
    [IO.File]::WriteAllText((Join-Path $StateDir 'update.json'), ($State | ConvertTo-Json -Depth 5))
}

# What the UI shows: current version, newest release, and the changes in between.
function Get-WcUpdateView($Releases, $Current, $State, [bool]$Dev) {
    $Releases = @($Releases)
    $latest = if ($Releases.Count) { $Releases[0] } else { $null }
    $cur = if ($Current) { $Current.commit } else { $null }
    $idx = -1
    for ($i = 0; $i -lt $Releases.Count; $i++) { if ($Releases[$i].sha -eq $cur) { $idx = $i; break } }
    if ($idx -lt 0) { $changes = @($Releases | Select-Object -First 10) } else { $changes = @($Releases | Select-Object -First $idx) }
    $available = [bool]($latest -and $latest.sha -ne $cur)
    return [ordered]@{
        current     = $Current
        latest      = $latest
        changes     = @($changes)
        available   = $available
        unknownBase = ($idx -lt 0)
        skipped     = [bool]($available -and $State.skip -eq $latest.sha)
        devCheckout = $Dev
        auto        = $State.auto
        lastCheck   = $State.lastCheck
        repo        = $script:WcUpdateRepo
    }
}

# Mode 'auto': uses the saved result unless it is older than WcUpdateDays (and does nothing if checks are off).
# Mode 'manual': always asks GitHub.
function Get-WcUpdateStatus([string]$AppRoot, [string]$StateDir, [string]$Mode) {
    $appDir = Join-Path $AppRoot 'app'
    $current = Get-WcAppVersion $appDir
    $dev = Test-WcDevCheckout $AppRoot
    $state = Read-WcUpdateState $StateDir
    $fresh = $false
    if ($state.lastCheck) {
        try { $fresh = ((Get-Date) - [datetime]::Parse($state.lastCheck)).TotalDays -lt $script:WcUpdateDays } catch { }
    }
    if ($Mode -ne 'manual') {
        if (-not $state.auto) { return (Get-WcUpdateView @() $current $state $dev) }
        if ($fresh -and $state.releases.Count) { return (Get-WcUpdateView @($state.releases) $current $state $dev) }
    }
    $releases = @(Get-WcReleases)
    $state.releases = $releases
    $state.lastCheck = (Get-Date).ToString('o')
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
}

# Download release $Sha, check it, back up the current app and install the new one.
function Install-WcUpdate([string]$AppRoot, [string]$Sha) {
    if ($Sha -notmatch '^[0-9a-f]{40}$') { throw 'Invalid release id.' }
    if (Test-WcDevCheckout $AppRoot) { throw 'This copy is a git checkout. Update it with git pull instead.' }
    $appDir = Join-Path $AppRoot 'app'
    $old = Get-WcAppVersion $appDir
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $tmp = Join-Path ([IO.Path]::GetTempPath()) ('wc-update-' + [guid]::NewGuid().ToString('N').Substring(0, 8))
    New-Item -ItemType Directory -Path $tmp -Force | Out-Null
    try {
        # 1. Download and unpack the release (GitHub's zip of that exact commit)
        Initialize-WcWeb
        $zip = Join-Path $tmp 'release.zip'
        try {
            Invoke-WebRequest -Uri "https://codeload.github.com/$($script:WcUpdateRepo)/zip/$Sha" -OutFile $zip -UseBasicParsing -TimeoutSec 120 -Headers @{ 'User-Agent' = 'Workstation-Configurator' }
        } catch { throw "Download failed: $($_.Exception.Message)" }
        $unz = Join-Path $tmp 'x'
        [IO.Compression.ZipFile]::ExtractToDirectory($zip, $unz)
        $src = @(Get-ChildItem -LiteralPath $unz -Directory)
        if ($src.Count -ne 1) { throw 'The download did not look like a Workstation Configurator release.' }
        $src = $src[0].FullName

        # 2. Check it is a complete, readable build before touching anything
        foreach ($rel in 'Start.cmd', 'app\Launch.ps1', 'app\Server.ps1', 'app\ui\index.html', 'app\ui\app.js', 'config\starter.json') {
            if (-not (Test-Path -LiteralPath (Join-Path $src $rel))) { throw "The download is missing $rel; nothing was changed." }
        }
        foreach ($ps in Get-ChildItem -LiteralPath (Join-Path $src 'app') -Filter '*.ps1' -Recurse) {
            $errs = $null
            $null = [Management.Automation.Language.Parser]::ParseFile($ps.FullName, [ref]$null, [ref]$errs)
            if ($errs -and $errs.Count) { throw "The download has an error in $($ps.Name); nothing was changed." }
        }

        # 3. Back up the current app (keep the newest 5)
        $bdir = Join-Path $AppRoot 'backups'
        if (-not (Test-Path -LiteralPath $bdir)) { New-Item -ItemType Directory -Path $bdir -Force | Out-Null }
        $tag = if ($old) { $old.commit.Substring(0, 7) } else { 'unknown' }
        $backup = Join-Path $bdir ("app-{0}-{1}.zip" -f (Get-Date -Format 'yyyyMMdd-HHmmss'), $tag)
        $stage = Join-Path $tmp 'backup'
        Invoke-WcMirror $appDir (Join-Path $stage 'app')
        foreach ($f in 'Start.cmd', 'README.md', 'LICENSE') {
            $p = Join-Path $AppRoot $f
            if (Test-Path -LiteralPath $p) { Copy-Item -LiteralPath $p -Destination $stage }
        }
        [IO.Compression.ZipFile]::CreateFromDirectory($stage, $backup)
        Get-ChildItem -LiteralPath $bdir -Filter 'app-*.zip' | Sort-Object Name -Descending | Select-Object -Skip 5 | Remove-Item -Force

        # 4. Install; on failure put the old app back
        try {
            Invoke-WcMirror (Join-Path $src 'app') $appDir
            foreach ($f in 'Start.cmd', 'README.md', 'LICENSE') {
                $p = Join-Path $src $f
                if (Test-Path -LiteralPath $p) { Copy-Item -LiteralPath $p -Destination (Join-Path $AppRoot $f) -Force }
            }
            $cfg = Join-Path $AppRoot 'config'
            if (-not (Test-Path -LiteralPath $cfg)) { New-Item -ItemType Directory -Path $cfg -Force | Out-Null }
            Copy-Item -LiteralPath (Join-Path $src 'config\starter.json') -Destination (Join-Path $cfg 'starter.json') -Force
        } catch {
            $msg = $_.Exception.Message
            try { Invoke-WcMirror (Join-Path $stage 'app') $appDir } catch { }
            throw "Installing the update failed and the previous version was put back: $msg"
        }

        # 5. Stamp the new version
        $date = ''; $build = $null
        try {
            $c = ConvertFrom-Json -InputObject (Invoke-WcGitHub "https://api.github.com/repos/$($script:WcUpdateRepo)/commits/$Sha").Content
            $date = [string]$c.commit.committer.date
        } catch { }
        try { $build = Get-WcBuildNumber $Sha } catch { }
        $ver = [ordered]@{ commit = $Sha; date = $date; build = $build; installed = (Get-Date).ToString('o') }
        [IO.File]::WriteAllText((Join-Path $appDir 'version.json'), ($ver | ConvertTo-Json))
        return [ordered]@{ ok = $true; version = $ver; backup = $backup }
    } finally {
        Remove-Item -LiteralPath $tmp -Recurse -Force -ErrorAction SilentlyContinue
    }
}
