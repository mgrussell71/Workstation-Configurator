# PowerEngine.ps1 - power plan settings for Workstation Configurator (powrprof.dll via PowerApi.cs).
# Windows PowerShell 5.1 compatible. Keep this file ASCII-only. Dot-source after RegistryEngine.ps1.
#
# Operation (op) shape, as stored in config.json:
#   { action: 'power', subgroup: '<guid or alias>', setting: '<guid or alias>', label: 'Sleep > ...', ac: 0, dc: 0 }
# ac / dc are unsigned values in the setting's own units (seconds, index, percent...). A missing or
# null ac / dc leaves that side unchanged. Ops always target the power plan that is active when applied.

$script:WcPowerAliases = $null
$script:WcPowerSettingsKey = 'SYSTEM\CurrentControlSet\Control\Power\PowerSettings'
$script:WcGuidRx = '^\{?([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})\}?$'

function Initialize-WcPower {
    if (-not ('WcPower.Api' -as [type])) {
        $src = [IO.File]::ReadAllText((Join-Path $PSScriptRoot 'PowerApi.cs'))
        Add-Type -TypeDefinition $src -Language CSharp
    }
}

# alias (upper case) -> guid (lower case), from "powercfg /aliasesh" (includes hidden settings; not localized).
function Get-WcPowerAliases {
    if ($null -eq $script:WcPowerAliases) {
        $map = @{}
        $ErrorActionPreference = 'Continue'
        $lines = & "$env:SystemRoot\System32\powercfg.exe" /aliasesh 2>$null
        foreach ($l in @($lines)) {
            if ("$l" -match '^\s*([0-9a-fA-F-]{36})\s+(\S+)\s*$') { $map[$Matches[2].ToUpperInvariant()] = $Matches[1].ToLowerInvariant() }
        }
        $script:WcPowerAliases = $map
    }
    return $script:WcPowerAliases
}

function Get-WcPowerAlias {
    param([string]$Guid)
    $al = Get-WcPowerAliases
    foreach ($k in $al.Keys) { if ($al[$k] -eq $Guid -and $k -notlike 'SCHEME_*') { return $k } }
    return $null
}

# GUID or alias -> lower-case GUID string; $null if it is neither.
function ConvertTo-WcPowerGuid {
    param([string]$Text)
    if ([string]::IsNullOrWhiteSpace($Text)) { return $null }
    $t = $Text.Trim()
    if ($t -match $script:WcGuidRx) { return $Matches[1].ToLowerInvariant() }
    $al = Get-WcPowerAliases
    $u = $t.ToUpperInvariant()
    if ($al.ContainsKey($u)) { return $al[$u] }
    return $null
}

function Open-WcPowerSettingKey {
    param([string]$Sub, [string]$Setting)
    $rel = $script:WcPowerSettingsKey + '\' + $Sub
    if ($Setting) { $rel += '\' + $Setting }
    return (Get-WcBaseKey 'HKLM').OpenSubKey($rel)
}

# Find the subgroup that holds a setting GUID.
function Find-WcPowerSubgroup {
    param([string]$Setting)
    $root = (Get-WcBaseKey 'HKLM').OpenSubKey($script:WcPowerSettingsKey)
    try {
        foreach ($s in $root.GetSubKeyNames()) {
            $k = $root.OpenSubKey("$s\$Setting")
            if ($k) { $k.Close(); return $s.ToLowerInvariant() }
        }
    } finally { $root.Close() }
    return $null
}

# Resolve a subgroup + setting pair (GUIDs or aliases) and check that it exists on this PC.
function Resolve-WcPowerSetting {
    param([string]$Subgroup, [string]$Setting)
    $set = ConvertTo-WcPowerGuid $Setting
    if (-not $set) { throw "'$Setting' is not a power setting GUID or alias." }
    $sub = ConvertTo-WcPowerGuid $Subgroup
    if ($sub) {
        $k = Open-WcPowerSettingKey $sub $set
        if ($k) { $k.Close(); return [pscustomobject]@{ Subgroup = $sub; Setting = $set } }
    }
    $found = Find-WcPowerSubgroup $set
    if (-not $found) { throw "Power setting $set does not exist on this PC. Check the GUID (powercfg /qh lists the valid ones)." }
    return [pscustomobject]@{ Subgroup = $found; Setting = $set }
}

# Free text -> subgroup + setting. Accepts "SUB_SLEEP UNATTENDSLEEP", "<sub>\<setting>", a bare
# setting GUID or alias, a registry path under ...\Power\PowerSettings, or a whole powercfg command line.
function Find-WcPowerSetting {
    param([string]$Query)
    if ([string]::IsNullOrWhiteSpace($Query)) { throw 'Enter a power setting GUID or alias.' }
    $guids = New-Object System.Collections.Generic.List[string]
    $values = New-Object System.Collections.Generic.List[string]
    foreach ($tok in ($Query -split '[\s\\/]+')) {
        $t = $tok.Trim().Trim('"', "'", ',', ';', '[', ']')
        if (-not $t) { continue }
        if ($t -like 'SCHEME_*') { continue }
        if ($t -match '^(0x[0-9a-fA-F]+|\d+)$') { $values.Add($t); continue }
        $g = ConvertTo-WcPowerGuid $t
        if ($g) {
            $isScheme = (Get-WcBaseKey 'HKLM').OpenSubKey("SYSTEM\CurrentControlSet\Control\Power\User\PowerSchemes\$g")
            if ($isScheme) { $isScheme.Close(); continue }
            $guids.Add($g)
        }
    }
    if ($guids.Count -eq 0) { throw "No power setting GUID or alias found in '$Query'." }
    $last = $guids[$guids.Count - 1]
    $prev = if ($guids.Count -ge 2) { $guids[$guids.Count - 2] } else { $null }
    $k = Open-WcPowerSettingKey $last ''
    if ($k -and $k.SubKeyCount -gt 0 -and -not (Find-WcPowerSubgroup $last)) {
        $k.Close()
        throw "$last is a group of power settings (for example Sleep), not a single setting. Add the setting GUID or alias after it."
    }
    if ($k) { $k.Close() }
    $r = Resolve-WcPowerSetting $prev $last
    $r | Add-Member -NotePropertyName Value -NotePropertyValue $(if ($values.Count) { $values[$values.Count - 1] } else { $null })
    return $r
}

function Read-WcPowerValue {
    param([Guid]$Scheme, [string]$Sub, [string]$Setting, [bool]$Ac)
    Initialize-WcPower
    [uint32]$v = 0
    $rc = [WcPower.Api]::TryRead($Scheme, [Guid]$Sub, [Guid]$Setting, $Ac, [ref]$v)
    if ($rc -ne 0) { throw "Could not read power setting $Setting ($(New-Object ComponentModel.Win32Exception ([int]$rc)).Message)" }
    return $v
}

function Get-WcPowerSchemeName {
    param([Guid]$Scheme)
    foreach ($root in 'User', 'Default') {
        $k = (Get-WcBaseKey 'HKLM').OpenSubKey("SYSTEM\CurrentControlSet\Control\Power\$root\PowerSchemes\$Scheme")
        if ($k) {
            try {
                $n = $k.GetValue('FriendlyName', $null, [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)
                if ($n) { return [WcPower.Api]::Indirect([string]$n) }
            } finally { $k.Close() }
        }
    }
    return [string]$Scheme
}

# Everything the UI shows about a setting: names, units, range, choices, and the active plan's values.
function Get-WcPowerInfo {
    param([string]$Subgroup, [string]$Setting)
    Initialize-WcPower
    $r = Resolve-WcPowerSetting $Subgroup $Setting
    $info = [ordered]@{
        subgroup = $r.Subgroup; setting = $r.Setting
        subgroupAlias = Get-WcPowerAlias $r.Subgroup; settingAlias = Get-WcPowerAlias $r.Setting
        subgroupName = ''; settingName = ''; description = ''
        units = ''; min = $null; max = $null; increment = $null; choices = @()
        attributes = $null; hidden = $false
    }
    $gk = Open-WcPowerSettingKey $r.Subgroup ''
    if ($gk) { $info.subgroupName = [WcPower.Api]::Indirect([string]$gk.GetValue('FriendlyName', '', 'DoNotExpandEnvironmentNames')); $gk.Close() }
    $sk = Open-WcPowerSettingKey $r.Subgroup $r.Setting
    try {
        $info.settingName = [WcPower.Api]::Indirect([string]$sk.GetValue('FriendlyName', '', 'DoNotExpandEnvironmentNames'))
        $info.description = [WcPower.Api]::Indirect([string]$sk.GetValue('Description', '', 'DoNotExpandEnvironmentNames'))
        $names = @($sk.GetValueNames())
        if ($names -contains 'Attributes') {
            $a = ConvertFrom-WcRawValue 'DWord' $sk.GetValue('Attributes')
            $info.attributes = $a
            $info.hidden = [bool]($a -band 1)
        }
        if ($names -contains 'ValueMax') {
            $info.min = ConvertFrom-WcRawValue 'DWord' $sk.GetValue('ValueMin', 0)
            $info.max = ConvertFrom-WcRawValue 'DWord' $sk.GetValue('ValueMax')
            $info.increment = ConvertFrom-WcRawValue 'DWord' $sk.GetValue('ValueIncrement', 1)
            $info.units = [WcPower.Api]::Indirect([string]$sk.GetValue('ValueUnits', '', 'DoNotExpandEnvironmentNames'))
        }
        # Multiple-choice settings keep one numbered sub key (0, 1, 2...) per choice; the number is the index powercfg uses.
        $choices = New-Object System.Collections.Generic.List[object]
        foreach ($n in @($sk.GetSubKeyNames() | Where-Object { $_ -match '^\d+$' } | Sort-Object { [int]$_ })) {
            $ck = $sk.OpenSubKey($n)
            $choices.Add([ordered]@{ index = [int]$n; name = [WcPower.Api]::Indirect([string]$ck.GetValue('FriendlyName', $n, 'DoNotExpandEnvironmentNames')) })
            $ck.Close()
        }
        $info.choices = $choices.ToArray()
    } finally { $sk.Close() }
    $scheme = [WcPower.Api]::GetActiveScheme()
    $info.scheme = [string]$scheme
    $info.schemeName = Get-WcPowerSchemeName $scheme
    $info.ac = Read-WcPowerValue $scheme $r.Subgroup $r.Setting $true
    $info.dc = Read-WcPowerValue $scheme $r.Subgroup $r.Setting $false
    $info.label = "$($info.subgroupName) > $($info.settingName)".Trim(' ', '>')
    $info.registryPath = "HKLM\$($script:WcPowerSettingsKey)\$($r.Subgroup)\$($r.Setting)"
    return $info
}

function Get-WcPowerOpSignature {
    param($Op)
    $r = Resolve-WcPowerSetting $Op.subgroup $Op.setting
    return "p|$($r.Subgroup)|$($r.Setting)"
}

function Assert-WcPowerValue {
    param($Info, $Value, [string]$Side)
    $v = ConvertTo-WcUInt32 $Value
    if ($Info.choices.Count) {
        if ($v -ge $Info.choices.Count) { throw "$Side value $v is not one of the choices (0-$($Info.choices.Count - 1))." }
    } elseif ($null -ne $Info.max) {
        if ($v -lt $Info.min -or $v -gt $Info.max) { throw "$Side value $v is outside the allowed range $($Info.min)-$($Info.max)." }
    }
    return $v
}

function Test-WcPowerOp {
    param($Op)
    $info = Get-WcPowerInfo $Op.subgroup $Op.setting
    $cur = [ordered]@{ power = $true; ac = $info.ac; dc = $info.dc; units = $info.units; scheme = $info.schemeName }
    $diff = @()
    if ($null -ne $Op.ac -and "$($Op.ac)" -ne '' -and (ConvertTo-WcUInt32 $Op.ac) -ne $info.ac) { $diff += 'AC' }
    if ($null -ne $Op.dc -and "$($Op.dc)" -ne '' -and (ConvertTo-WcUInt32 $Op.dc) -ne $info.dc) { $diff += 'DC' }
    if ($diff.Count) { return New-WcOpStatus 'differs' $cur "$($diff -join ' and ') differ$(if ($diff.Count -eq 1) { 's' }) in $($info.schemeName)" }
    return New-WcOpStatus 'match' $cur ''
}

function Invoke-WcPowerOp {
    param($Op)
    $info = Get-WcPowerInfo $Op.subgroup $Op.setting
    $hasAc = $null -ne $Op.ac -and "$($Op.ac)" -ne ''
    $hasDc = $null -ne $Op.dc -and "$($Op.dc)" -ne ''
    if (-not $hasAc -and -not $hasDc) { throw 'Give an AC (plugged in) or DC (on battery) value.' }
    $scheme = [Guid]$info.scheme
    if ($hasAc) { [WcPower.Api]::Write($scheme, [Guid]$info.subgroup, [Guid]$info.setting, $true, (Assert-WcPowerValue $info $Op.ac 'AC')) }
    if ($hasDc) { [WcPower.Api]::Write($scheme, [Guid]$info.subgroup, [Guid]$info.setting, $false, (Assert-WcPowerValue $info $Op.dc 'DC')) }
    # Re-activating the plan makes the new values take effect now (same as powercfg /setactive).
    [WcPower.Api]::SetActiveScheme($scheme)
}

function New-WcPowerUndoEntry {
    param($Op)
    $info = Get-WcPowerInfo $Op.subgroup $Op.setting
    return [ordered]@{
        sig = "p|$($info.subgroup)|$($info.setting)"; type = 'power'; path = "Power: $($info.label) ($($info.schemeName))"; name = ''
        scheme = $info.scheme; subgroup = $info.subgroup; setting = $info.setting; ac = $info.ac; dc = $info.dc
    }
}

function Restore-WcPowerUndoEntry {
    param($Entry)
    Initialize-WcPower
    $scheme = [Guid]$Entry.scheme
    [WcPower.Api]::Write($scheme, [Guid]$Entry.subgroup, [Guid]$Entry.setting, $true, (ConvertTo-WcUInt32 $Entry.ac))
    [WcPower.Api]::Write($scheme, [Guid]$Entry.subgroup, [Guid]$Entry.setting, $false, (ConvertTo-WcUInt32 $Entry.dc))
    if ([WcPower.Api]::GetActiveScheme() -eq $scheme) { [WcPower.Api]::SetActiveScheme($scheme) }
}

# ---------------------------------------------------------------- hibernation on or off
# Operation (op) shape: { action: 'hibernate', on: true, type: 'full' }   (type is optional; 'full' also makes the
# hibernation file full size: a "reduced" file only serves Fast Startup, and the PC cannot hibernate with it.)
# It is not a registry value: setting HibernateEnabled alone did nothing in a test VM with Windows 11 25H2, because it does
# not make the hibernation file. powercfg is Microsoft's documented way. The state is read from Windows, not the registry.
# (VMware guests lose hibernation at every restart, also with powercfg, so staying on can only be tested on a real PC.)

function Get-WcHibernation {
    Initialize-WcPower
    $c = [WcPower.Api]::Capabilities()
    $k = (Get-WcBaseKey 'HKLM').OpenSubKey('SYSTEM\CurrentControlSet\Control\Power')
    try {
        return [ordered]@{ supported = [bool]$c[6]; on = [bool]($c[6] -and $c[8]); size = [int]$k.GetValue('HiberFileSizePercent', 0); reduced = ([int]$k.GetValue('HiberFileType', 2) -eq 1) }
    } finally { $k.Close() }
}

function Invoke-WcPowercfg {
    param([string[]]$Arguments)
    $ErrorActionPreference = 'Continue'
    $out = & "$env:SystemRoot\System32\powercfg.exe" @Arguments 2>&1 | ForEach-Object { "$_" }
    if ($LASTEXITCODE -ne 0) { throw "Windows refused: $((@($out) -join ' ').Trim())" }
}

# What Windows says about its sleep states (powercfg /a). Its text is in the language of Windows, so it is only shown,
# never read for meaning.
function Get-WcSleepStatesText {
    $ErrorActionPreference = 'Continue'
    $out = & "$env:SystemRoot\System32\powercfg.exe" /a 2>&1 | ForEach-Object { "$_" }
    $t = (@($out) -join "`n").Trim()
    if ($t.Length -gt 2000) { $t = $t.Substring(0, 2000) }
    return $t
}

function Test-WcHibernateOp {
    param($Op)
    $h = Get-WcHibernation
    $cur = [ordered]@{ hibernate = $true; on = $h.on }
    if ($h.on -eq [bool]$Op.on) {
        if ($Op.on -and [string]$Op.type -eq 'full' -and $h.reduced) { return New-WcOpStatus 'differs' $cur 'The hibernation file is reduced: only Fast Startup can use it' }
        return New-WcOpStatus 'match' $cur ''
    }
    return New-WcOpStatus 'differs' $cur $(if ($h.supported -or $h.reduced) { '' } else { 'This PC does not support hibernation' })
}

function Invoke-WcHibernateOp {
    param($Op)
    $h = Get-WcHibernation
    $full = [bool]$Op.on -and [string]$Op.type -eq 'full'
    if ($h.on -eq [bool]$Op.on -and -not ($full -and $h.reduced)) { return }
    if (-not $Op.on) {
        Invoke-WcPowercfg @('/hibernate', 'off')
        if ((Get-WcHibernation).on) { throw 'Windows accepted the change, but hibernation did not change.' }
        return
    }
    # A reduced file makes Windows report that it cannot hibernate, so try before giving up, and say why if it fails.
    if (-not $h.supported -and -not $h.reduced) { throw "This PC cannot hibernate. Windows says:`n$(Get-WcSleepStatesText)" }
    try {
        if (-not $h.on -or $h.reduced) { Invoke-WcPowercfg @('/hibernate', 'on') }
        if ($full -and (Get-WcHibernation).reduced) { Invoke-WcPowercfg @('/hibernate', '/type', 'full') }
    } catch { throw "Hibernation could not be turned on. $($_.Exception.Message)" }
    $a = Get-WcHibernation
    if (-not $a.on -or ($full -and $a.reduced)) { throw "Windows accepted the change, but this PC still cannot hibernate. Windows says:`n$(Get-WcSleepStatesText)" }
}

function New-WcHibernateUndoEntry {
    $h = Get-WcHibernation
    return [ordered]@{ sig = 'hibernate'; type = 'hibernate'; path = 'Hibernation'; name = ''; on = $h.on; size = $h.size; reduced = $h.reduced }
}

function Restore-WcHibernateUndoEntry {
    param($Entry)
    Invoke-WcHibernateOp ([pscustomobject]@{ on = [bool]$Entry.on })
    if (-not $Entry.on) { return }
    # Turning hibernation off forgets the size of its file.
    $h = Get-WcHibernation
    if ($Entry.reduced -and -not $h.reduced) { Invoke-WcPowercfg @('/hibernate', '/type', 'reduced') }
    elseif ([int]$Entry.size -ge 40 -and [int]$Entry.size -ne $h.size) { Invoke-WcPowercfg @('/hibernate', '/size', [string][int]$Entry.size) }
}

# ---------------------------------------------------------------- the active power plan
# Operation (op) shape: { action: 'plan', scheme: '<plan guid>' } - makes that plan the active one.

$script:WcPowerOverlays = @('961cc777-2547-4f9d-8174-7d86181b8a7a', '3af9b8d9-7c97-431d-ad78-34a8bfea439f', 'ded574b5-45a0-4f42-8737-46345c09c238')   # see power mode below
function Get-WcPowerPlans {
    Initialize-WcPower
    $k = (Get-WcBaseKey 'HKLM').OpenSubKey('SYSTEM\CurrentControlSet\Control\Power\User\PowerSchemes')
    $list = New-Object System.Collections.Generic.List[object]
    if ($k) {
        try {
            foreach ($n in $k.GetSubKeyNames()) {
                # The power mode overlays (Best battery / Better performance / Best performance) live here too, but are not plans.
                if ($n -match $script:WcGuidRx -and $script:WcPowerOverlays -notcontains $Matches[1].ToLowerInvariant()) { $g = $Matches[1].ToLowerInvariant(); $list.Add([ordered]@{ guid = $g; name = (Get-WcPowerSchemeName ([Guid]$g)) }) }
            }
        } finally { $k.Close() }
    }
    return @($list | Sort-Object { $_.name })
}

function Test-WcPlanOp {
    param($Op)
    Initialize-WcPower
    $cur = [string][WcPower.Api]::GetActiveScheme()
    $now = [ordered]@{ plan = $true; scheme = $cur; name = (Get-WcPowerSchemeName ([Guid]$cur)) }
    if ($cur -eq ([string]$Op.scheme).ToLowerInvariant()) { return New-WcOpStatus 'match' $now '' }
    return New-WcOpStatus 'differs' $now "The active plan is $($now.name)"
}

function Invoke-WcPlanOp {
    param($Op)
    $g = ([string]$Op.scheme).Trim('{', '}').ToLowerInvariant()
    if (-not (@(Get-WcPowerPlans) | Where-Object { $_.guid -eq $g })) { throw "This PC has no power plan $g." }
    [WcPower.Api]::SetActiveScheme([Guid]$g)
}

function New-WcPlanUndoEntry {
    Initialize-WcPower
    $cur = [string][WcPower.Api]::GetActiveScheme()
    return [ordered]@{ sig = 'plan'; type = 'plan'; path = "Power plan ($(Get-WcPowerSchemeName ([Guid]$cur)))"; name = ''; scheme = $cur }
}

function Restore-WcPlanUndoEntry {
    param($Entry)
    Invoke-WcPlanOp ([pscustomobject]@{ scheme = $Entry.scheme })
}

# ---------------------------------------------------------------- power mode (Windows Settings > Power & battery)
# Operation (op) shape: { action: 'powermode', ac: '<overlay guid>' or null, dc: ... } - null leaves that side alone.
# Windows keeps the choice for each power source as text next to ActivePowerScheme; no value means Balanced.
# Windows uses it only while the Balanced plan is active.
$script:WcSchemesPath = 'SYSTEM\CurrentControlSet\Control\Power\User\PowerSchemes'
$script:WcPowerModeBalanced = '00000000-0000-0000-0000-000000000000'
$script:WcPowerModes = [ordered]@{
    '961cc777-2547-4f9d-8174-7d86181b8a7a' = 'Best power efficiency'
    '00000000-0000-0000-0000-000000000000' = 'Balanced'
    '3af9b8d9-7c97-431d-ad78-34a8bfea439f' = 'Better performance'
    'ded574b5-45a0-4f42-8737-46345c09c238' = 'Best performance'
}
$script:WcPowerModeValues = [ordered]@{ ac = 'ActiveOverlayAcPowerScheme'; dc = 'ActiveOverlayDcPowerScheme' }

# The values as stored: text, or $null when there is none.
function Get-WcPowerModeRaw {
    $out = [ordered]@{ ac = $null; dc = $null }
    $k = (Get-WcBaseKey 'HKLM').OpenSubKey($script:WcSchemesPath)
    if ($k) {
        try { foreach ($s in 'ac', 'dc') { $v = $k.GetValue($script:WcPowerModeValues[$s]); if ($null -ne $v) { $out[$s] = [string]$v } } } finally { $k.Close() }
    }
    return $out
}

function Get-WcPowerMode {
    Initialize-WcPower
    $raw = Get-WcPowerModeRaw
    $eff = { param($v) if ($v -and $v -match $script:WcGuidRx) { $Matches[1].ToLowerInvariant() } else { $script:WcPowerModeBalanced } }
    return [ordered]@{ ac = (& $eff $raw.ac); dc = (& $eff $raw.dc); onAc = [WcPower.Api]::OnAc(); names = $script:WcPowerModes }
}

function Test-WcPowerModeOp {
    param($Op)
    $m = Get-WcPowerMode
    $now = [ordered]@{ powerMode = $true; ac = $m.ac; dc = $m.dc }
    $off = @(foreach ($s in 'ac', 'dc') { if ($Op.$s -and ([string]$Op.$s).Trim('{', '}').ToLowerInvariant() -ne $m[$s]) { $s } })
    if ($off.Count) { return New-WcOpStatus 'differs' $now "Power mode is $(($off | ForEach-Object { $script:WcPowerModes[$m[$_]] }) -join ', ')" }
    return New-WcOpStatus 'match' $now ''
}

# Writes the values, then tells Windows the one for the power source in use, so it counts now.
function Set-WcPowerModeValues($Values) {
    $k = (Get-WcBaseKey 'HKLM').OpenSubKey($script:WcSchemesPath, $true)
    if (-not $k) { throw 'The power plans key cannot be opened for writing. Run the app as administrator.' }
    try {
        foreach ($s in 'ac', 'dc') {
            if (-not $Values.Contains($s)) { continue }
            if ($null -eq $Values[$s]) { $k.DeleteValue($script:WcPowerModeValues[$s], $false) }
            else { $k.SetValue($script:WcPowerModeValues[$s], [string]$Values[$s], [Microsoft.Win32.RegistryValueKind]::String) }
        }
    } finally { $k.Close() }
    $m = Get-WcPowerMode
    $null = [WcPower.Api]::TrySetOverlay([Guid]($(if ($m.onAc) { $m.ac } else { $m.dc })))
}

function Invoke-WcPowerModeOp {
    param($Op)
    Initialize-WcPower
    $vals = [ordered]@{}
    foreach ($s in 'ac', 'dc') {
        if (-not $Op.$s) { continue }
        $g = ([string]$Op.$s).Trim('{', '}').ToLowerInvariant()
        if (-not $script:WcPowerModes.Contains($g)) { throw "$g is not a power mode." }
        $vals[$s] = $g
    }
    if ($vals.Count) { Set-WcPowerModeValues $vals }
}

function New-WcPowerModeUndoEntry {
    $raw = Get-WcPowerModeRaw
    return [ordered]@{ sig = 'powermode'; type = 'powermode'; path = 'Power mode'; name = ''; ac = $raw.ac; dc = $raw.dc }
}

function Restore-WcPowerModeUndoEntry {
    param($Entry)
    Initialize-WcPower
    Set-WcPowerModeValues ([ordered]@{ ac = $Entry.ac; dc = $Entry.dc })
}

# ---------------------------------------------------------------- the Power tab: how this PC is set now
# key -> subgroup + setting GUID. The page decides what to change; this only reads.
$script:WcPowerTabSettings = [ordered]@{
    STANDBYIDLE   = @('238c9fa8-0aad-41ed-83f4-97be242c8f20', '29f6c1db-86da-48c5-9fdb-f2b67b1f44da')
    HIBERNATEIDLE = @('238c9fa8-0aad-41ed-83f4-97be242c8f20', '9d7815a6-7ee4-497e-8888-515a05f02364')
    ALLOWSTANDBY  = @('238c9fa8-0aad-41ed-83f4-97be242c8f20', 'abfc2519-3608-4c2a-94ea-171b0ed546ab')
    RTCWAKE       = @('238c9fa8-0aad-41ed-83f4-97be242c8f20', 'bd3b718a-0680-4d9d-8ab2-e1d2b4ac806d')
    VIDEOIDLE     = @('7516b95f-f776-4464-8c53-06167f40cc99', '3c0bc021-c8a8-4e07-a973-6b14cbcb2b7e')
    DISKIDLE      = @('0012ee47-9041-4b5d-9b77-535fba8b1442', '6738e2c4-e8a5-4a42-b16a-e040e769756e')
    PBUTTONACTION = @('4f971e89-eebd-4455-a8de-9e59040e7347', '7648efa3-dd9c-4e3e-b566-50f929386280')
    SBUTTONACTION = @('4f971e89-eebd-4455-a8de-9e59040e7347', '96996bc0-ad50-47ec-923b-6f41874dd9eb')
    LIDACTION     = @('4f971e89-eebd-4455-a8de-9e59040e7347', '5ca83367-6e45-459f-a27b-476b1d01c936')
    USBSUSPEND    = @('2a737441-1930-4402-8d77-b2bebba308a3', '48e6b7a6-50f5-4782-a5d4-53bb8f07e226')
}
$script:WcPowerPolicyKey = 'HKLM\SOFTWARE\Policies\Microsoft\Power\PowerSettings'

function Get-WcRegNumber([string]$Path, [string]$Name) {
    try { $s = Get-WcValueState $Path $Name; if ($s.Exists) { return [long]$s.Data } } catch { }
    return $null
}

# Scheme: the plan whose values to read (the active one if empty). Every setting is read on its own, so a setting this
# PC does not have is reported as missing instead of failing the whole page.
function Get-WcPowerTab {
    param([string]$Scheme)
    Initialize-WcPower
    $c = [WcPower.Api]::Capabilities()
    $active = [string][WcPower.Api]::GetActiveScheme()
    $sch = if ($Scheme -match $script:WcGuidRx) { $Matches[1].ToLowerInvariant() } else { $active }
    $settings = [ordered]@{}
    foreach ($key in $script:WcPowerTabSettings.Keys) {
        $sub = $script:WcPowerTabSettings[$key][0]; $set = $script:WcPowerTabSettings[$key][1]
        try {
            $info = Get-WcPowerInfo $sub $set
            $pk = "$($script:WcPowerPolicyKey)\$set"
            $settings[$key] = [ordered]@{
                exists = $true; subgroup = $sub; setting = $set; name = $info.settingName; choices = $info.choices
                ac = (Read-WcPowerValue ([Guid]$sch) $sub $set $true); dc = (Read-WcPowerValue ([Guid]$sch) $sub $set $false)
                polAc = (Get-WcRegNumber $pk 'ACSettingIndex'); polDc = (Get-WcRegNumber $pk 'DCSettingIndex')
            }
        } catch { $settings[$key] = [ordered]@{ exists = $false; subgroup = $sub; setting = $set; error = $_.Exception.Message } }
    }
    $h = Get-WcHibernation
    $aoac = [bool]$c[20]
    $why = if (-not $h.on -or $h.reduced -or $aoac) { Get-WcSleepStatesText } else { '' }
    # A full hibernation file takes about 40 percent of the memory (or the size set with powercfg /hibernate /size).
    $disk = $null
    try {
        $ram = [double](Get-CimInstance Win32_ComputerSystem -ErrorAction Stop).TotalPhysicalMemory
        $pct = if ($h.size -ge 40) { $h.size } else { 40 }
        $file = 0
        try { $fi = New-Object IO.FileInfo "$env:SystemDrive\hiberfil.sys"; if ($fi.Exists) { $file = $fi.Length } } catch { }
        $free = (New-Object IO.DriveInfo $env:SystemDrive).AvailableFreeSpace
        $disk = [ordered]@{ drive = $env:SystemDrive; free = $free; needed = [math]::Round($ram * $pct / 100); file = $file }
    } catch { }
    $exp = 'HKLM\SOFTWARE\Microsoft\Windows\CurrentVersion\Explorer\FlyoutMenuSettings'
    $pexp = 'HKLM\SOFTWARE\Policies\Microsoft\Windows\Explorer'
    $attr = "HKLM\$($script:WcPowerSettingsKey)\238c9fa8-0aad-41ed-83f4-97be242c8f20\7bc4a2f9-d8fc-4469-b07b-33eb785aaca0"
    return [ordered]@{
        scheme = $sch; active = $active; plans = @(Get-WcPowerPlans)
        caps = [ordered]@{ powerButton = [bool]$c[0]; sleepButton = [bool]$c[1]; lid = [bool]$c[2]; s3 = [bool]$c[5]; s4 = [bool]$c[6]; modernStandby = $aoac; battery = [bool]$c[30] }
        hibernation = [ordered]@{ on = $h.on; supported = $h.supported; reduced = $h.reduced; size = $h.size; windowsSays = $why }
        disk = $disk
        settings = $settings
        menu = [ordered]@{ hib = (Get-WcRegNumber $exp 'ShowHibernateOption'); sleep = (Get-WcRegNumber $exp 'ShowSleepOption'); polHib = (Get-WcRegNumber $pexp 'ShowHibernateOption'); polSleep = (Get-WcRegNumber $pexp 'ShowSleepOption') }
        altF4 = (Get-WcRegNumber 'HKCU\SOFTWARE\Policies\Microsoft\Windows\Explorer' 'PowerButtonAction')
        fastStartup = (Get-WcRegNumber 'HKLM\SYSTEM\CurrentControlSet\Control\Session Manager\Power' 'HiberbootEnabled')
        unattended = (Get-WcRegNumber $attr 'Attributes')
        powerMode = (Get-WcPowerMode)
    }
}
