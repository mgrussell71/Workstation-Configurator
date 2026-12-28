# BrowserEngine.ps1 - the Browser tab for Workstation Configurator: which browsers a PC has, what opens web links
# and PDFs, the browser policies the tab manages, and the 'defaults' op.
# Windows PowerShell 5.1 compatible. Keep this file ASCII-only. Dot-source after RegistryEngine.ps1 and PowerEngine.ps1.
#
# Operation (op) shape: { action: 'defaults', assoc: [ { id: 'http', progId: 'ChromeHTML', app: 'Google Chrome' }, ... ] }
# Windows protects each user's default apps, so they cannot simply be written to the registry. The app uses Microsoft's
# way for organizations instead: an XML file with the defaults, and the policy "Set a default associations configuration
# file" pointing at it. Windows applies it at every sign-in, for every user of the PC.

$script:WcDefaultsPolicyKey = 'HKLM\SOFTWARE\Policies\Microsoft\Windows\System'
$script:WcDefaultsPolicyName = 'DefaultAssociationsConfiguration'
$script:WcDefaultIds = @('http', 'https', '.htm', '.html', '.pdf')

# The file lives outside the app folder: Windows reads it at sign-in, before OneDrive may have synced anything.
function Get-WcDefaultsFile { return (Join-Path $env:ProgramData 'Workstation Configurator\DefaultAssociations.xml') }

# The browsers the tab knows: their key under Clients\StartMenuInternet.
$script:WcBrowserKeys = [ordered]@{ edge = '^Microsoft Edge$'; chrome = '^Google Chrome(\..*)?$'; firefox = '^Firefox-[0-9A-Fa-f]+$' }

# Registry values the tab manages (the page builds its ops on the same paths). Read as "path|name" -> value.
$script:WcBrowserReads = @(
    @('HKLM\SOFTWARE\Policies\Microsoft\Edge', 'DefaultBrowserSettingEnabled'),
    @('HKLM\SOFTWARE\Policies\Microsoft\Edge', 'DefaultBrowserSettingsCampaignEnabled'),
    @('HKLM\SOFTWARE\Policies\Google\Chrome', 'DefaultBrowserSettingEnabled'),
    @('HKLM\SOFTWARE\Policies\Mozilla\Firefox', 'DontCheckDefaultBrowser'),
    @('HKLM\SOFTWARE\Policies\Mozilla\Firefox\Homepage', 'URL'),
    @('HKLM\SOFTWARE\Policies\Mozilla\Firefox\Homepage', 'StartPage'),
    @('HKLM\SOFTWARE\Policies\Mozilla\Firefox\Homepage', 'Locked')
)
foreach ($root in 'HKLM\SOFTWARE\Policies\Microsoft\Edge', 'HKLM\SOFTWARE\Policies\Google\Chrome') {
    foreach ($kind in '', '\Recommended') {
        foreach ($n in 'HomepageLocation', 'HomepageIsNewTabPage', 'ShowHomeButton', 'RestoreOnStartup', 'NewTabPageLocation') { $script:WcBrowserReads += , @("$root$kind", $n) }
        $script:WcBrowserReads += , @("$root$kind\RestoreOnStartupURLs", '1')
    }
}

function Get-WcRegData([string]$Path, [string]$Name) {
    try { $s = Get-WcValueState $Path $Name; if ($s.Exists) { return $s.Data } } catch { }
    return $null
}

# Edge, Chrome and Firefox as this PC has them: the name each gives web links and PDFs (ProgId), from Capabilities.
function Get-WcBrowsers {
    Initialize-WcPower
    $found = [ordered]@{}
    foreach ($hive in 'HKLM', 'HKCU') {
        $k = Open-WcKey (Resolve-WcRegPath "$hive\SOFTWARE\Clients\StartMenuInternet")
        if (-not $k) { continue }
        try {
            foreach ($n in $k.GetSubKeyNames()) {
                $kind = @($script:WcBrowserKeys.Keys | Where-Object { $n -match $script:WcBrowserKeys[$_] })[0]
                if (-not $kind -or $found.Contains($kind)) { continue }
                $cap = "$hive\SOFTWARE\Clients\StartMenuInternet\$n\Capabilities"
                $prog = [ordered]@{}
                foreach ($id in $script:WcDefaultIds) {
                    $sub = if ($id.StartsWith('.')) { 'FileAssociations' } else { 'URLAssociations' }
                    $v = Get-WcRegData "$cap\$sub" $id
                    if ($v) { $prog[$id] = [string]$v }
                }
                if (-not $prog.Contains('http')) { continue }
                $name = [string](Get-WcRegData $cap 'ApplicationName')
                $name = if ($name) { [WcPower.Api]::Indirect($name) } else { $n }
                $exe = [string](Get-WcRegData "$hive\SOFTWARE\Clients\StartMenuInternet\$n\shell\open\command" '')
                $exe = $exe.Trim().Trim('"') -replace '"\s.*$', ''
                $found[$kind] = [ordered]@{ kind = $kind; name = $name; key = $n; progIds = $prog; installed = ((-not $exe) -or (Test-Path -LiteralPath $exe)) }
            }
        } finally { $k.Close() }
    }
    return @($found.Values | Where-Object { $_.installed })
}

# What opens each kind of link or file now, for the signed-in user (Windows 11 24H2 keeps it in UserChoiceLatest).
function Get-WcCurrentDefaults {
    $out = [ordered]@{}
    foreach ($id in $script:WcDefaultIds) {
        $base = if ($id.StartsWith('.')) { "HKCU\Software\Microsoft\Windows\CurrentVersion\Explorer\FileExts\$id" } else { "HKCU\Software\Microsoft\Windows\Shell\Associations\UrlAssociations\$id" }
        $p = Get-WcRegData "$base\UserChoiceLatest" 'ProgId'
        if (-not $p) { $p = Get-WcRegData "$base\UserChoice" 'ProgId' }
        $name = $null
        if ($p) {
            $name = Get-WcRegData "HKCR\$p\Application" 'ApplicationName'
            if ($name) { try { $name = [WcPower.Api]::Indirect([string]$name) } catch { } }
            if (-not $name) { $name = Get-WcRegData "HKCR\$p" '' }
        }
        $out[$id] = [ordered]@{ progId = $p; name = $(if ($name) { [string]$name } else { $p }) }
    }
    return $out
}

# The defaults file the policy points at, if any: its path and what it sets.
function Get-WcDefaultsPolicy {
    $path = [string](Get-WcRegData $script:WcDefaultsPolicyKey $script:WcDefaultsPolicyName)
    $assoc = @()
    if ($path -and (Test-Path -LiteralPath $path)) {
        try {
            $x = [xml][IO.File]::ReadAllText($path)
            $assoc = @($x.DefaultAssociations.Association | ForEach-Object { [ordered]@{ id = [string]$_.Identifier; progId = [string]$_.ProgId; app = [string]$_.ApplicationName } })
        } catch { }
    }
    return [ordered]@{ path = $(if ($path) { $path } else { $null }); ours = ($path -eq (Get-WcDefaultsFile)); assoc = $assoc }
}

# The start page and home page Edge and Chrome really use. On a PC that no organization manages they ignore the policies
# for these, and guard their own settings against other programs, so the app only reads them: the person sets them in the
# browser. The profile used last counts. $UserData: the browser's data folder.
function Get-WcOwnPages([string]$UserData) {
    $out = [ordered]@{ read = $false; profile = 'Default'; home = ''; homeShown = $null; start = @() }
    try {
        Add-Type -AssemblyName System.Web.Extensions
        $js = New-Object Web.Script.Serialization.JavaScriptSerializer -Property @{ MaxJsonLength = [int]::MaxValue; RecursionLimit = 1000 }
        $load = {
            param($f)
            if (-not (Test-Path -LiteralPath $f -PathType Leaf)) { return $null }
            $fs = New-Object IO.FileStream($f, [IO.FileMode]::Open, [IO.FileAccess]::Read, ([IO.FileShare]'ReadWrite, Delete'))
            try { return $js.DeserializeObject((New-Object IO.StreamReader($fs, [Text.Encoding]::UTF8)).ReadToEnd()) } finally { $fs.Dispose() }
        }
        $dig = {
            param($o, $keys)
            foreach ($k in $keys) { if ($o -isnot [Collections.IDictionary] -or -not $o.ContainsKey($k)) { return $null }; $o = $o[$k] }
            return , $o
        }
        $last = & $dig (& $load (Join-Path $UserData 'Local State')) @('profile', 'last_used')
        if ("$last" -match '^[\w .\-]+$' -and (Test-Path -LiteralPath (Join-Path $UserData "$last"))) { $out.profile = "$last" }
        $files = @('Secure Preferences', 'Preferences' | ForEach-Object { & $load (Join-Path $UserData "$($out.profile)\$_") } | Where-Object { $_ })
        if (-not $files.Count) { return $out }
        $get = { param($keys) foreach ($f in $files) { $v = & $dig $f $keys; if ($null -ne $v) { return , $v } }; return $null }
        $isNew = & $get @('homepage_is_newtabpage')
        if ($isNew -eq $false) { $out.home = [string](& $get @('homepage')) }
        # $null: never chosen in the browser, so the policy an earlier version set (which counts for this one) decides.
        $out.homeShown = & $get @('browser', 'show_home_button')
        # 4: these pages. 6: these pages and the last session.
        if ((& $get @('session', 'restore_on_startup')) -in 4, 6) { $out.start = @(& $get @('session', 'startup_urls') | ForEach-Object { $_ } | Where-Object { $_ } | ForEach-Object { [string]$_ }) }
        $out.read = $true
    } catch { }
    return $out
}

function Get-WcBrowserTab {
    $reads = [ordered]@{}
    foreach ($r in $script:WcBrowserReads) { $reads["$($r[0])|$($r[1])"] = (Get-WcRegData $r[0] $r[1]) }
    $local = Join-Path (Get-WcUserProfileDir) 'AppData\Local'
    $own = [ordered]@{ edge = (Get-WcOwnPages (Join-Path $local 'Microsoft\Edge\User Data')); chrome = (Get-WcOwnPages (Join-Path $local 'Google\Chrome\User Data')) }
    return [ordered]@{ browsers = @(Get-WcBrowsers); current = (Get-WcCurrentDefaults); policy = (Get-WcDefaultsPolicy); own = $own; reg = $reads; file = (Get-WcDefaultsFile) }
}

# ---------------------------------------------------------------- the 'defaults' op
function ConvertTo-WcDefaultsXml($Assoc) {
    $lines = @('<?xml version="1.0" encoding="UTF-8"?>', '<DefaultAssociations>')
    foreach ($a in $Assoc) {
        $e = { param($s) [Security.SecurityElement]::Escape([string]$s) }
        $lines += "  <Association Identifier=`"$(& $e $a.id)`" ProgId=`"$(& $e $a.progId)`" ApplicationName=`"$(& $e $a.app)`" />"
    }
    $lines += '</DefaultAssociations>'
    return ($lines -join "`r`n") + "`r`n"
}

function Test-WcDefaultsOp {
    param($Op)
    $pol = Get-WcDefaultsPolicy
    $now = [ordered]@{ defaults = $true; path = $pol.path; assoc = $pol.assoc }
    $want = @($Op.assoc | ForEach-Object { "$($_.id)=$($_.progId)".ToLowerInvariant() } | Sort-Object)
    $have = @($pol.assoc | ForEach-Object { "$($_.id)=$($_.progId)".ToLowerInvariant() } | Sort-Object)
    if ($pol.ours -and (($want -join ',') -eq ($have -join ','))) { return New-WcOpStatus 'match' $now '' }
    $why = if (-not $pol.path) { 'No default apps are set for the PC' } elseif (-not $pol.ours) { "Another file sets the default apps: $($pol.path)" } else { 'The default apps differ' }
    return New-WcOpStatus 'differs' $now $why
}

function Set-WcDefaultsPolicy([string]$Path) {
    $k = Open-WcKey (Resolve-WcRegPath $script:WcDefaultsPolicyKey) -Create
    if (-not $k) { throw 'The policy key cannot be written. Run the app as administrator.' }
    try {
        if ($Path) { $k.SetValue($script:WcDefaultsPolicyName, $Path, [Microsoft.Win32.RegistryValueKind]::String) }
        else { $k.DeleteValue($script:WcDefaultsPolicyName, $false) }
    } finally { $k.Close() }
}

function Invoke-WcDefaultsOp {
    param($Op)
    $assoc = @($Op.assoc)
    if (-not $assoc.Count) { throw 'No default apps to set.' }
    foreach ($a in $assoc) {
        if ($script:WcDefaultIds -notcontains ([string]$a.id).ToLowerInvariant()) { throw "$($a.id) is not something this app sets a default for." }
        if ([string]$a.progId -notmatch '^[\w.\-]{1,100}$') { throw "$($a.progId) is not a valid program name." }
    }
    $file = Get-WcDefaultsFile
    $dir = Split-Path $file
    if (-not (Test-Path -LiteralPath $dir)) { $null = New-Item -ItemType Directory -Path $dir -Force }
    [IO.File]::WriteAllText($file, (ConvertTo-WcDefaultsXml $assoc), (New-Object Text.UTF8Encoding $false))
    Set-WcDefaultsPolicy $file
}

function New-WcDefaultsUndoEntry {
    $file = Get-WcDefaultsFile
    $old = $null
    if (Test-Path -LiteralPath $file) { $old = [IO.File]::ReadAllText($file) }
    $pol = [string](Get-WcRegData $script:WcDefaultsPolicyKey $script:WcDefaultsPolicyName)
    return [ordered]@{ sig = 'defaults'; type = 'defaults'; path = 'Default apps (web links and PDF)'; name = ''; policy = $(if ($pol) { $pol } else { $null }); file = $old }
}

function Restore-WcDefaultsUndoEntry {
    param($Entry)
    $file = Get-WcDefaultsFile
    if ($null -ne $Entry.file) { [IO.File]::WriteAllText($file, [string]$Entry.file, (New-Object Text.UTF8Encoding $false)) }
    elseif (Test-Path -LiteralPath $file) { Remove-Item -LiteralPath $file -Force }
    Set-WcDefaultsPolicy ([string]$Entry.policy)
}

# ---------------------------------------------------------------- the start page
# Windows' own file picker for a web page, opened by the server because a web page cannot see full paths.
function Select-WcWebPage {
    Add-Type -AssemblyName System.Windows.Forms
    $owner = New-Object System.Windows.Forms.Form -Property @{ TopMost = $true; ShowInTaskbar = $false; Opacity = 0; StartPosition = 'CenterScreen' }
    $dlg = New-Object System.Windows.Forms.OpenFileDialog -Property @{
        Title = 'Choose the page browsers start with'
        Filter = 'Web pages (*.html;*.htm)|*.html;*.htm|All files (*.*)|*.*'
    }
    try {
        $owner.Show(); $owner.Activate()
        if ($dlg.ShowDialog($owner) -eq [System.Windows.Forms.DialogResult]::OK) { return $dlg.FileName }
        return $null
    } finally { $dlg.Dispose(); $owner.Dispose() }
}

# Is this start page there? A web address is not checked (the PC may be offline); a file must exist.
function Test-WcStartPage([string]$Page) {
    $p = $Page.Trim()
    if (-not $p) { return [ordered]@{ ok = $true; message = '' } }
    if ($p -match '^(https?|file)://') {
        if ($p -notmatch '^file://') { return [ordered]@{ ok = $true; message = '' } }
        $p = [Uri]::UnescapeDataString(($p -replace '^file:///?', '')) -replace '/', '\'
    }
    if ($p -notmatch '^([A-Za-z]:\\|\\\\)') { return [ordered]@{ ok = $false; message = 'Enter a web address (https://...) or the full path of a file.' } }
    if (-not (Test-Path -LiteralPath $p -PathType Leaf)) { return [ordered]@{ ok = $false; message = "There is no file $p on this PC." } }
    return [ordered]@{ ok = $true; message = '' }
}