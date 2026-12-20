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
# Operation (op) shape: { action: 'hibernate', on: true }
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

function Test-WcHibernateOp {
    param($Op)
    $h = Get-WcHibernation
    $cur = [ordered]@{ hibernate = $true; on = $h.on }
    if ($h.on -eq [bool]$Op.on) { return New-WcOpStatus 'match' $cur '' }
    return New-WcOpStatus 'differs' $cur $(if ($h.supported) { '' } else { 'This PC does not support hibernation' })
}

function Invoke-WcHibernateOp {
    param($Op)
    $h = Get-WcHibernation
    if ($h.on -eq [bool]$Op.on) { return }
    if (-not $h.supported) { throw 'This PC does not support hibernation. Run powercfg /a in a terminal to see why.' }
    Invoke-WcPowercfg @('/hibernate', $(if ($Op.on) { 'on' } else { 'off' }))
    if ((Get-WcHibernation).on -ne [bool]$Op.on) { throw 'Windows accepted the change, but hibernation did not change.' }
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
