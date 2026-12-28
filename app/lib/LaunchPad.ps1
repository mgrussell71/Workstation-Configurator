# LaunchPad.ps1 - gets LaunchPad, a start page in one HTML file, from its GitHub repository for the Browser tab.
# Windows PowerShell 5.1 compatible. Keep this file ASCII-only. Dot-source after Updater.ps1 (Invoke-WcWeb).
#
# A LaunchPad file holds its owner's links, notes and settings, so a file that exists is NEVER written to: one that is
# a LaunchPad page is used as it is (it updates itself), anything else is refused.

$script:WcPadRepo = 'mgrussell71/LaunchPad'
$script:WcPadFile = 'LaunchPad.html'
$script:WcPadRaw = 'https://raw.githubusercontent.com'
$script:WcPadOpen = '<script type="application/json" id="hp-config">'

# The settings block of a LaunchPad page: where its text starts, and the text. $null when the page is something else.
function Get-WcPadSettings([string]$Html) {
    $at = $Html.IndexOf($script:WcPadOpen, [StringComparison]::Ordinal)
    if ($at -lt 0) { return $null }
    $from = $at + $script:WcPadOpen.Length
    $to = $Html.IndexOf('</script>', $from, [StringComparison]::OrdinalIgnoreCase)
    if ($to -lt 0) { return $null }
    return @{ Start = $from; Text = $Html.Substring($from, $to - $from) }
}

# Notes in the page which version it is, as its own updater does, so it does not offer an update straight away.
function Add-WcPadStamp([string]$Html, $Release, $Build) {
    $s = Get-WcPadSettings $Html
    if (-not $s) { throw 'The download did not look like a LaunchPad page; nothing was saved.' }
    try { $cfg = ConvertFrom-Json -InputObject $s.Text } catch { throw 'The settings in the downloaded LaunchPad page could not be read; nothing was saved.' }
    if ($cfg.PSObject.Properties['code']) { return $Html }
    $code = [ordered]@{ commit = [string]$Release.sha; date = [string]$Release.date }
    if ($Build) { $code.build = [int]$Build }
    $brace = $Html.IndexOf('{', $s.Start)
    return $Html.Insert($brace + 1, "`n `"code`": " + (ConvertTo-Json -InputObject $code -Compress) + ',')
}

# Puts the newest LaunchPad at $Path: { path, existing, message }.
function Install-WcLaunchPad([string]$Path) {
    $Path = $Path.Trim().Trim('"')
    if ($Path -notmatch '^([A-Za-z]:\\|\\\\)' -or $Path -notmatch '\.html?$') { throw 'Choose a full path that ends in .html, such as C:\Start\LaunchPad.html.' }
    $Path = [IO.Path]::GetFullPath($Path)
    if (Test-Path -LiteralPath $Path) {
        if ((Test-Path -LiteralPath $Path -PathType Leaf) -and (Get-WcPadSettings ([IO.File]::ReadAllText($Path)))) {
            return [ordered]@{ path = $Path; existing = $true; message = 'There is a LaunchPad page here already. It is used as it is, with your links and notes; it gets new versions by itself when you open it.' }
        }
        throw "$Path exists and is not a LaunchPad page. Choose another name; nothing was changed."
    }
    if (-not (Test-Path -LiteralPath (Split-Path $Path) -PathType Container)) { throw "There is no folder $(Split-Path $Path) on this PC." }

    $list = "$($script:WcUpdateApi)/repos/$($script:WcPadRepo)/commits?path=$($script:WcPadFile)"
    $parsed = ConvertFrom-Json -InputObject (Invoke-WcWeb "$list&sha=main&per_page=1").Content
    $top = @($parsed)[0]
    if ([string]$top.sha -notmatch '^[0-9a-f]{40}$') { throw 'No LaunchPad release was found on GitHub.' }
    $rel = @{ sha = [string]$top.sha; date = [string]$top.commit.committer.date }
    $build = $null
    try { $r = Invoke-WcWeb "$list&sha=$($rel.sha)&per_page=1"; if ([string]$r.Headers['Link'] -match '[?&]page=(\d+)[^>]*>; rel="last"') { $build = [int]$Matches[1] } } catch { }

    $tmp = Join-Path ([IO.Path]::GetTempPath()) ('wc-pad-' + [guid]::NewGuid().ToString('N') + '.html')
    try {
        $null = Invoke-WcWeb "$($script:WcPadRaw)/$($script:WcPadRepo)/$($rel.sha)/$($script:WcPadFile)" $tmp
        $utf8 = New-Object Text.UTF8Encoding $false
        $html = Add-WcPadStamp ([IO.File]::ReadAllText($tmp, $utf8)) $rel $build
        $bytes = $utf8.GetBytes($html)
        # CreateNew fails when the file turned up in the meantime, so nothing is ever overwritten.
        $fs = [IO.File]::Open($Path, [IO.FileMode]::CreateNew)
        try { $fs.Write($bytes, 0, $bytes.Length) } finally { $fs.Dispose() }
    } finally { Remove-Item -LiteralPath $tmp -Force -ErrorAction SilentlyContinue }
    return [ordered]@{ path = $Path; existing = $false; message = 'LaunchPad is in place.' }
}

# Windows' own "save as" picker, opened by the server because a web page cannot see full paths.
function Select-WcLaunchPadPlace {
    Add-Type -AssemblyName System.Windows.Forms
    $od = Get-WcUserEnv 'OneDrive'
    $dir = @($(if ($od) { Join-Path $od 'Documents'; $od }), (Join-Path (Get-WcUserProfileDir) 'Documents')) | ForEach-Object { $_ } | Where-Object { $_ -and (Test-Path -LiteralPath $_) } | Select-Object -First 1
    $owner = New-Object System.Windows.Forms.Form -Property @{ TopMost = $true; ShowInTaskbar = $false; Opacity = 0; StartPosition = 'CenterScreen' }
    $dlg = New-Object System.Windows.Forms.SaveFileDialog -Property @{
        Title = 'Choose where LaunchPad goes, or the LaunchPad you already have'
        Filter = 'Web pages (*.html)|*.html'; FileName = 'LaunchPad.html'; InitialDirectory = "$dir"; OverwritePrompt = $false
    }
    try {
        $owner.Show(); $owner.Activate()
        if ($dlg.ShowDialog($owner) -eq [System.Windows.Forms.DialogResult]::OK) { return $dlg.FileName }
        return $null
    } finally { $dlg.Dispose(); $owner.Dispose() }
}
