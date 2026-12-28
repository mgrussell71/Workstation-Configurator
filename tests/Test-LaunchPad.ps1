# Test-LaunchPad.ps1 - getting LaunchPad (app\lib\LaunchPad.ps1) and reading what Edge and Chrome open (BrowserEngine.ps1).
# Offline: a fake GitHub and temp folders; no browser and no real file of yours is touched.
# Run:  powershell -NoProfile -ExecutionPolicy Bypass -File tests\Test-LaunchPad.ps1   (-Online gets the real one too, into a temp folder)
param([switch]$Online)
$ErrorActionPreference = 'Stop'
$repo = Split-Path $PSScriptRoot -Parent
foreach ($f in 'Common', 'RegistryEngine', 'PowerEngine', 'BrowserEngine', 'FolderEngine', 'Updater', 'LaunchPad') { . (Join-Path $repo "app\lib\$f.ps1") }
$script:fail = 0; $script:pass = 0
function Check([string]$Label, [bool]$Cond, [string]$Detail = '') {
    if ($Cond) { $script:pass++; Write-Host "  PASS  $Label" -ForegroundColor Green }
    else { $script:fail++; Write-Host "  FAIL  $Label  $Detail" -ForegroundColor Red }
}
function Try-It([scriptblock]$B) { try { $null = & $B; return '' } catch { return $_.Exception.Message } }
$utf8 = New-Object Text.UTF8Encoding $false
$tmp = Join-Path ([IO.Path]::GetTempPath()) "wc pad $PID"
$null = New-Item -ItemType Directory -Path $tmp -Force
$sha = 'a' * 40
$odd = [string][char]0x00E9 + [char]0x2019 + [char]::ConvertFromUtf32(0x1F680)
$script:Page = "<!doctype html><title>$odd</title>`n<script type=`"application/json`" id=`"hp-config`">`n{`n `"version`": 1, `"meta`": { `"rev`": `"template`" }, `"t`": `"$odd`"`n}`n</script><script>1</script>"
function Use-Fake {
    $script:Calls = @()
    $script:WcWebHook = {
        param($Url, $OutFile)
        $script:Calls += $Url
        if ($OutFile) { [IO.File]::WriteAllText($OutFile, $script:Page, (New-Object Text.UTF8Encoding $false)); return @{ Content = $null; Headers = @{} } }
        return @{ Content = "[{`"sha`":`"$('a' * 40)`",`"commit`":{`"committer`":{`"date`":`"2030-01-02T03:04:05Z`"}}}]"; Headers = @{ Link = '<https://x/commits?page=2>; rel="next", <https://x/commits?per_page=1&page=41>; rel="last"' } }
    }
}
try {
    Write-Host 'Getting LaunchPad'
    Use-Fake
    $p = Join-Path $tmp 'Launch Pad.html'
    $r = Install-WcLaunchPad $p
    $text = [IO.File]::ReadAllText($p, $utf8)
    $cfg = ConvertFrom-Json -InputObject (Get-WcPadSettings $text).Text
    Check 'a new file is written' (-not $r.existing -and $r.path -eq $p)
    Check 'exactly the release GitHub names is downloaded' ($script:Calls[-1] -eq "https://raw.githubusercontent.com/mgrussell71/LaunchPad/$sha/LaunchPad.html") $script:Calls[-1]
    Check 'stamped with its version' ($cfg.code.commit -eq $sha -and $cfg.code.build -eq 41 -and $text -match '"date":"2030-01-02T03:04:05Z"') ($cfg.code | ConvertTo-Json -Compress)
    Check 'the rest of its settings is as released, so its welcome still runs' ($cfg.version -eq 1 -and $cfg.meta.rev -eq 'template')
    Check 'letters outside plain English survive' ($cfg.t -ceq $odd -and $text.Contains("<title>$odd</title>"))
    Check 'no byte order mark' ([IO.File]::ReadAllBytes($p)[0] -eq 0x3C)
    Check 'only the stamp was added' (($text -replace "`n `"code`": \{[^}]*\},", '') -ceq $script:Page)

    Write-Host 'A file that is there'
    [IO.File]::WriteAllText($p, $text.Replace('template', 'mine'), $utf8)
    $before = [IO.File]::ReadAllText($p, $utf8); $script:Calls = @()
    $r = Install-WcLaunchPad $p
    Check 'your LaunchPad is used as it is, without a download' ($r.existing -and [IO.File]::ReadAllText($p, $utf8) -ceq $before -and -not $script:Calls.Count)
    $o = Join-Path $tmp 'other.html'; [IO.File]::WriteAllText($o, '<html>mine</html>')
    Check 'another page is refused and kept' ((Try-It { Install-WcLaunchPad $o }) -match 'not a LaunchPad page' -and [IO.File]::ReadAllText($o) -eq '<html>mine</html>')
    $script:Page = '<html>error</html>'; $n = Join-Path $tmp 'new.html'
    Check 'a bad download saves nothing' ((Try-It { Install-WcLaunchPad $n }) -match 'did not look like' -and -not (Test-Path -LiteralPath $n))
    $script:Page = '<script type="application/json" id="hp-config">{ broken</script>'
    Check 'unreadable settings save nothing' ((Try-It { Install-WcLaunchPad $n }) -match 'could not be read' -and -not (Test-Path -LiteralPath $n))
    Check 'a folder that is not there is refused' ((Try-It { Install-WcLaunchPad (Join-Path $tmp 'no\x.html') }) -match 'no folder')
    Check 'only full .html paths' ((Try-It { Install-WcLaunchPad 'x.html' }) -and (Try-It { Install-WcLaunchPad (Join-Path $tmp 'x.exe') }))
    $script:WcWebHook = $null
    if ($Online) { $n = Join-Path $tmp 'real.html'; $r = Install-WcLaunchPad $n; $c = ConvertFrom-Json -InputObject (Get-WcPadSettings ([IO.File]::ReadAllText($n, $utf8))).Text
        Check 'the real LaunchPad from GitHub' ($c.code.commit -match '^[0-9a-f]{40}$' -and $c.code.build -gt 1) ($c.code | ConvertTo-Json -Compress) }

    Write-Host 'What Edge and Chrome open'
    $ud = Join-Path $tmp 'User Data'
    $put = { param($rel, $json) $f = Join-Path $ud $rel; $null = New-Item -ItemType Directory -Path (Split-Path $f) -Force; [IO.File]::WriteAllText($f, $json, $utf8) }
    Check 'a browser that was never opened: not read' (-not (Get-WcOwnPages $ud).read)
    & $put 'Default\Preferences' '{"a":1,"A":2}'
    $x = Get-WcOwnPages $ud
    Check 'nothing set: its own pages' ($x.read -and $x.home -eq '' -and @($x.start).Count -eq 0 -and $null -eq $x.homeShown)
    & $put 'Default\Secure Preferences' '{"homepage":"https://h/","homepage_is_newtabpage":false,"browser":{"show_home_button":true},"session":{"restore_on_startup":4,"startup_urls":["https://a/"]}}'
    $x = Get-WcOwnPages $ud
    Check 'home page, button and startup page are read' ($x.home -eq 'https://h/' -and $x.homeShown -and @($x.start).Count -eq 1 -and $x.start[0] -eq 'https://a/') ($x | ConvertTo-Json -Compress)
    & $put 'Default\Secure Preferences' '{"homepage":"https://h/","homepage_is_newtabpage":true,"session":{"restore_on_startup":5,"startup_urls":["https://a/"]}}'
    $x = Get-WcOwnPages $ud
    Check 'pages it keeps but does not use do not count' ($x.home -eq '' -and @($x.start).Count -eq 0)
    & $put 'Local State' '{"profile":{"last_used":"Profile 2"}}'
    & $put 'Profile 2\Secure Preferences' '{"session":{"restore_on_startup":4,"startup_urls":["https://two/","https://three/"]}}'
    $x = Get-WcOwnPages $ud
    Check 'the profile used last counts' ($x.profile -eq 'Profile 2' -and @($x.start).Count -eq 2)
    & $put 'Profile 2\Secure Preferences' '{ broken'
    Check 'a file that cannot be read: says so' (-not (Get-WcOwnPages $ud).read)
} finally { $script:WcWebHook = $null; Remove-Item -LiteralPath $tmp -Recurse -Force }
Write-Host ''
Write-Host "Passed: $script:pass  Failed: $script:fail"
if ($script:fail) { exit 1 }
