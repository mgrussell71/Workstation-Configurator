# RegistryEngine.ps1 - registry read / write / compare / undo for Workstation Configurator.
# Windows PowerShell 5.1 compatible. Keep this file ASCII-only.
#
# Operation (op) shape, as stored in config.json:
#   { action: 'set',         path: 'HKCU\...', name: 'Value' ('' = default), kind: 'DWord', data: 1 }
#   { action: 'deleteValue', path: 'HKCU\...', name: 'Value' }
#   { action: 'deleteKey',   path: 'HKCU\...' }
#   { action: 'createKey',   path: 'HKCU\...' }
#   { action: 'power', 'hibernate', 'plan' or 'powermode', ... }  -> handled by PowerEngine.ps1 (dot-source it too)
#   { action: 'defaults', ... }  -> handled by BrowserEngine.ps1 (dot-source it too)
#   { action: 'folder', ... } -> handled by FolderEngine.ps1 (dot-source it too)
#   { action: 'path', ... }   -> handled by PathEngine.ps1 (dot-source it too); applied with Invoke-WcPathOp
# Data by kind: String/ExpandString = string, MultiString = string[], DWord = number (unsigned),
#               QWord = decimal string (unsigned), Binary/None = hex string "0a,ff,..."

# When set, HKCU paths are redirected to HKU\<sid> (used when elevated as a different account).
$script:WcUserSid = $null

$script:WcHiveAliases = @{
    'HKLM' = 'HKLM'; 'HKEY_LOCAL_MACHINE'  = 'HKLM'
    'HKCU' = 'HKCU'; 'HKEY_CURRENT_USER'   = 'HKCU'
    'HKCR' = 'HKCR'; 'HKEY_CLASSES_ROOT'   = 'HKCR'
    'HKU'  = 'HKU';  'HKEY_USERS'          = 'HKU'
    'HKCC' = 'HKCC'; 'HKEY_CURRENT_CONFIG' = 'HKCC'
}
$script:WcHiveEnum = @{
    'HKLM' = [Microsoft.Win32.RegistryHive]::LocalMachine
    'HKCU' = [Microsoft.Win32.RegistryHive]::CurrentUser
    'HKCR' = [Microsoft.Win32.RegistryHive]::ClassesRoot
    'HKU'  = [Microsoft.Win32.RegistryHive]::Users
    'HKCC' = [Microsoft.Win32.RegistryHive]::CurrentConfig
}
$script:WcKinds = @('String', 'ExpandString', 'MultiString', 'DWord', 'QWord', 'Binary', 'None')

# ---------------------------------------------------------------- paths

function ConvertTo-WcRegPath {
    param([string]$Path)
    if ([string]::IsNullOrWhiteSpace($Path)) { throw 'Registry path is empty.' }
    $p = $Path.Trim()
    $p = $p -replace '^(Microsoft\.PowerShell\.Core\\)?Registry::', ''
    $p = $p -replace '/', '\'
    $p = $p -replace '\\{2,}', '\'
    $p = $p.TrimEnd('\')
    $idx = $p.IndexOf('\')
    $hivePart = if ($idx -ge 0) { $p.Substring(0, $idx) } else { $p }
    $rest = if ($idx -ge 0) { $p.Substring($idx + 1) } else { '' }
    $hive = $script:WcHiveAliases[$hivePart.TrimEnd(':')]
    if (-not $hive) { throw "Unknown registry hive in path '$Path'." }
    if ($rest) { return "$hive\$rest" }
    return $hive
}

function Resolve-WcRegPath {
    param([string]$Path)
    $norm = ConvertTo-WcRegPath $Path
    $idx = $norm.IndexOf('\')
    $hive = if ($idx -ge 0) { $norm.Substring(0, $idx) } else { $norm }
    $sub = if ($idx -ge 0) { $norm.Substring($idx + 1) } else { '' }
    if ($hive -eq 'HKCU' -and $script:WcUserSid) {
        if ($sub -match '^Software\\Classes(\\|$)') {
            $sub = "$($script:WcUserSid)_Classes" + $sub.Substring('Software\Classes'.Length)
        } elseif ($sub) {
            $sub = "$($script:WcUserSid)\$sub"
        } else {
            $sub = $script:WcUserSid
        }
        $hive = 'HKU'
    }
    $native = if ($sub) { "$hive\$sub" } else { $hive }
    return [pscustomobject]@{ Display = $norm; Hive = $hive; SubKey = $sub; Native = $native }
}

function Get-WcBaseKey {
    param([string]$Hive)
    return [Microsoft.Win32.RegistryKey]::OpenBaseKey($script:WcHiveEnum[$Hive], [Microsoft.Win32.RegistryView]::Registry64)
}

function Open-WcKey {
    param($Resolved, [switch]$Writable, [switch]$Create)
    $base = Get-WcBaseKey $Resolved.Hive
    if (-not $Resolved.SubKey) { return $base }
    if ($Create) { return $base.CreateSubKey($Resolved.SubKey) }
    return $base.OpenSubKey($Resolved.SubKey, [bool]$Writable)
}

# ---------------------------------------------------------------- value conversion

function ConvertTo-WcHex {
    param([byte[]]$Bytes)
    if (-not $Bytes -or $Bytes.Length -eq 0) { return '' }
    return [BitConverter]::ToString($Bytes).Replace('-', ',').ToLowerInvariant()
}

function ConvertFrom-WcHex {
    param([string]$Hex)
    $clean = if ($Hex) { $Hex -replace '[\s,:\-\\]', '' } else { '' }
    if ($clean.Length % 2) { throw 'Hex data has an odd number of digits.' }
    if ($clean -notmatch '^[0-9a-fA-F]*$') { throw 'Hex data contains non-hex characters.' }
    $bytes = New-Object byte[] ($clean.Length / 2)
    for ($i = 0; $i -lt $bytes.Length; $i++) { $bytes[$i] = [Convert]::ToByte($clean.Substring($i * 2, 2), 16) }
    return ,$bytes
}

function ConvertTo-WcUInt32 {
    param($Value)
    if ($null -eq $Value -or "$Value" -eq '') { throw 'DWORD value is empty.' }
    if ($Value -is [string]) {
        $s = $Value.Trim()
        if ($s -match '^0x([0-9a-fA-F]{1,8})$') { return [Convert]::ToUInt32($Matches[1], 16) }
        $Value = [decimal]::Parse($s, [Globalization.CultureInfo]::InvariantCulture)
    }
    $d = [decimal]$Value
    if ($d -ne [decimal]::Truncate($d)) { throw "DWORD value $Value is not a whole number." }
    if ($d -lt 0) {
        if ($d -lt [int32]::MinValue) { throw "DWORD value $Value is out of range." }
        return [BitConverter]::ToUInt32([BitConverter]::GetBytes([int32]$d), 0)
    }
    if ($d -gt [uint32]::MaxValue) { throw "DWORD value $Value is out of range." }
    return [uint32]$d
}

function ConvertTo-WcUInt64 {
    param($Value)
    if ($null -eq $Value -or "$Value" -eq '') { throw 'QWORD value is empty.' }
    if ($Value -is [string]) {
        $s = $Value.Trim()
        if ($s -match '^0x([0-9a-fA-F]{1,16})$') { return [Convert]::ToUInt64($Matches[1], 16) }
        $Value = [decimal]::Parse($s, [Globalization.CultureInfo]::InvariantCulture)
    }
    $d = [decimal]$Value
    if ($d -ne [decimal]::Truncate($d)) { throw "QWORD value $Value is not a whole number." }
    if ($d -lt 0) {
        if ($d -lt [int64]::MinValue) { throw "QWORD value $Value is out of range." }
        return [BitConverter]::ToUInt64([BitConverter]::GetBytes([int64]$d), 0)
    }
    if ($d -gt [uint64]::MaxValue) { throw "QWORD value $Value is out of range." }
    return [uint64]$d
}

# Raw .NET registry value -> JSON-friendly data.
function ConvertFrom-WcRawValue {
    param([string]$Kind, $Raw)
    switch ($Kind) {
        'String'       { return [string]$Raw }
        'ExpandString' { return [string]$Raw }
        'MultiString'  { return ,([string[]]@($Raw)) }
        'DWord'        { return [BitConverter]::ToUInt32([BitConverter]::GetBytes([int32]$Raw), 0) }
        'QWord'        { return ([BitConverter]::ToUInt64([BitConverter]::GetBytes([int64]$Raw), 0)).ToString() }
        default        { return ConvertTo-WcHex ([byte[]]$Raw) }
    }
}

# JSON data -> raw .NET value for RegistryKey.SetValue.
function ConvertTo-WcRawValue {
    param([string]$Kind, $Data)
    switch ($Kind) {
        'String'       { return [string]$Data }
        'ExpandString' { return [string]$Data }
        'MultiString'  {
            $list = New-Object System.Collections.Generic.List[string]
            foreach ($s in @($Data)) { if ($null -ne $s) { $list.Add([string]$s) } }
            return ,($list.ToArray())
        }
        'DWord'        { $u = ConvertTo-WcUInt32 $Data; return [BitConverter]::ToInt32([BitConverter]::GetBytes($u), 0) }
        'QWord'        { $u = ConvertTo-WcUInt64 $Data; return [BitConverter]::ToInt64([BitConverter]::GetBytes($u), 0) }
        'Binary'       { return ,(ConvertFrom-WcHex ([string]$Data)) }
        'None'         { return ,(ConvertFrom-WcHex ([string]$Data)) }
        default        { throw "Unsupported value kind '$Kind'." }
    }
}

# Canonical string used to compare desired vs current data.
function Get-WcDataKey {
    param([string]$Kind, $Data)
    switch ($Kind) {
        'MultiString' {
            $parts = foreach ($s in @($Data)) { if ($null -ne $s) { [string]$s } }
            return 'm:' + (@($parts) -join [char]0)
        }
        'DWord'  { return 'd:' + (ConvertTo-WcUInt32 $Data) }
        'QWord'  { return 'q:' + (ConvertTo-WcUInt64 $Data) }
        'Binary' { return 'b:' + (ConvertTo-WcHex (ConvertFrom-WcHex ([string]$Data))) }
        'None'   { return 'b:' + (ConvertTo-WcHex (ConvertFrom-WcHex ([string]$Data))) }
        default  { return 's:' + [string]$Data }
    }
}

# ---------------------------------------------------------------- reading

function Get-WcValueState {
    param([string]$Path, [string]$Name)
    $r = Resolve-WcRegPath $Path
    $key = Open-WcKey $r
    if ($null -eq $key) {
        return [pscustomobject]@{ KeyExists = $false; Exists = $false; Kind = $null; Data = $null }
    }
    try {
        $nm = if ($null -eq $Name) { '' } else { $Name }
        if (@($key.GetValueNames()) -notcontains $nm) {
            return [pscustomobject]@{ KeyExists = $true; Exists = $false; Kind = $null; Data = $null }
        }
        $kind = $key.GetValueKind($nm).ToString()
        $raw = $key.GetValue($nm, $null, [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)
        $data = ConvertFrom-WcRawValue $kind $raw
        return [pscustomobject]@{ KeyExists = $true; Exists = $true; Kind = $kind; Data = $data }
    } finally {
        $key.Close()
    }
}

function Read-WcKey {
    param([string]$Path)
    $r = Resolve-WcRegPath $Path
    $key = Open-WcKey $r
    if ($null -eq $key) {
        return [ordered]@{ path = $r.Display; exists = $false; values = @(); subkeys = @() }
    }
    try {
        $values = New-Object System.Collections.Generic.List[object]
        foreach ($n in @($key.GetValueNames() | Sort-Object)) {
            try {
                $kind = $key.GetValueKind($n).ToString()
                $raw = $key.GetValue($n, $null, [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)
                $data = ConvertFrom-WcRawValue $kind $raw
                $values.Add([ordered]@{ name = $n; kind = $kind; data = $data })
            } catch {
                $values.Add([ordered]@{ name = $n; kind = 'Error'; data = $_.Exception.Message })
            }
        }
        $subs = @($key.GetSubKeyNames() | Sort-Object)
        return [ordered]@{ path = $r.Display; exists = $true; values = $values.ToArray(); subkeys = $subs }
    } finally {
        $key.Close()
    }
}

# ---------------------------------------------------------------- drift check

function New-WcOpStatus {
    param([string]$Status, $Current, [string]$Message)
    return [ordered]@{ status = $Status; current = $Current; message = $Message }
}

function Test-WcOp {
    param($Op)
    try {
        switch ($Op.action) {
            'set' {
                $st = Get-WcValueState $Op.path $Op.name
                if (-not $st.Exists) {
                    $msg = if ($st.KeyExists) { 'Value not present' } else { 'Key not present' }
                    return New-WcOpStatus 'missing' $null $msg
                }
                $cur = [ordered]@{ kind = $st.Kind; data = $st.Data }
                if ($st.Kind -ne $Op.kind) { return New-WcOpStatus 'differs' $cur "Type is $($st.Kind)" }
                if ((Get-WcDataKey $st.Kind $st.Data) -ceq (Get-WcDataKey $Op.kind $Op.data)) {
                    return New-WcOpStatus 'match' $cur ''
                }
                return New-WcOpStatus 'differs' $cur 'Data differs'
            }
            'deleteValue' {
                $st = Get-WcValueState $Op.path $Op.name
                if ($st.Exists) { return New-WcOpStatus 'differs' ([ordered]@{ kind = $st.Kind; data = $st.Data }) 'Value still present' }
                return New-WcOpStatus 'match' $null ''
            }
            'deleteKey' {
                $k = Open-WcKey (Resolve-WcRegPath $Op.path)
                if ($k) { $k.Close(); return New-WcOpStatus 'differs' $null 'Key still present' }
                return New-WcOpStatus 'match' $null ''
            }
            'createKey' {
                $k = Open-WcKey (Resolve-WcRegPath $Op.path)
                if ($k) { $k.Close(); return New-WcOpStatus 'match' $null '' }
                return New-WcOpStatus 'missing' $null 'Key not present'
            }
            'power' { return Test-WcPowerOp $Op }
            'hibernate' { return Test-WcHibernateOp $Op }
            'plan' { return Test-WcPlanOp $Op }
            'powermode' { return Test-WcPowerModeOp $Op }
            'defaults' { return Test-WcDefaultsOp $Op }
            'folder' { return Test-WcFolderOp $Op }
            'path' { return Test-WcPathOp $Op }
            default { return New-WcOpStatus 'error' $null "Unknown action '$($Op.action)'" }
        }
    } catch {
        return New-WcOpStatus 'error' $null $_.Exception.Message
    }
}

# ---------------------------------------------------------------- writing

function Assert-WcDeletableKey {
    param($Resolved)
    $depth = @($Resolved.Display.Split('\')).Count - 1
    if ($depth -lt 2) { throw "Refusing to delete top-level key '$($Resolved.Display)'." }
}

function Invoke-WcOp {
    param($Op)
    if ($Op.action -eq 'power') { Invoke-WcPowerOp $Op; return }
    if ($Op.action -eq 'hibernate') { Invoke-WcHibernateOp $Op; return }
    if ($Op.action -eq 'plan') { Invoke-WcPlanOp $Op; return }
    if ($Op.action -eq 'powermode') { Invoke-WcPowerModeOp $Op; return }
    if ($Op.action -eq 'defaults') { Invoke-WcDefaultsOp $Op; return }
    if ($Op.action -eq 'folder') { foreach ($o in (Get-WcFolderRegOps $Op)) { Invoke-WcOp $o }; return }
    $r = Resolve-WcRegPath $Op.path
    switch ($Op.action) {
        'set' {
            if ($script:WcKinds -notcontains $Op.kind) { throw "Unsupported value kind '$($Op.kind)'." }
            if (-not $r.SubKey) { throw 'Cannot set a value on a hive root.' }
            $raw = ConvertTo-WcRawValue $Op.kind $Op.data
            $key = Open-WcKey $r -Create
            try {
                $key.SetValue([string]$Op.name, $raw, [Microsoft.Win32.RegistryValueKind]$Op.kind)
            } finally { $key.Close() }
        }
        'deleteValue' {
            $key = Open-WcKey $r -Writable
            if ($key) {
                try { $key.DeleteValue([string]$Op.name, $false) } finally { $key.Close() }
            }
        }
        'deleteKey' {
            Assert-WcDeletableKey $r
            $base = Get-WcBaseKey $r.Hive
            $base.DeleteSubKeyTree($r.SubKey, $false)
        }
        'createKey' {
            if (-not $r.SubKey) { throw 'Cannot create a hive root.' }
            $key = Open-WcKey $r -Create
            $key.Close()
        }
        default { throw "Unknown action '$($Op.action)'." }
    }
}

function Remove-WcKeyIfEmpty {
    param($Resolved)
    if (-not $Resolved.SubKey) { return }
    $k = Open-WcKey $Resolved
    if ($null -eq $k) { return }
    $empty = ($k.SubKeyCount -eq 0 -and $k.ValueCount -eq 0)
    $k.Close()
    if ($empty) { (Get-WcBaseKey $Resolved.Hive).DeleteSubKey($Resolved.SubKey, $false) }
}

# The topmost ancestor of a missing key that is missing too, i.e. the first key that creating it would add.
function Get-WcFirstMissingKey {
    param($Resolved)
    $parts = @([string]$Resolved.SubKey -split '\\')
    for ($i = 1; $i -le $parts.Count; $i++) {
        $sub = $parts[0..($i - 1)] -join '\'
        try { $k = Open-WcKey ([pscustomobject]@{ Hive = $Resolved.Hive; SubKey = $sub }) } catch { continue }
        if ($null -eq $k) { return $sub }
        $k.Close()
    }
    return $null
}

# Remove $Resolved and then its parents, up to and including $Top, for as long as they are empty.
function Remove-WcCreatedKeys {
    param($Resolved, [string]$Top)
    $sub = [string]$Resolved.SubKey
    while ($sub) {
        Remove-WcKeyIfEmpty ([pscustomobject]@{ Hive = $Resolved.Hive; SubKey = $sub })
        if (-not $Top -or $sub.Length -le $Top.Length -or $sub -notlike '*\*') { return }
        $sub = $sub.Substring(0, $sub.LastIndexOf('\'))
    }
}

# ---------------------------------------------------------------- undo

function Get-WcOpSignature {
    param($Op)
    if ($Op.action -eq 'power') { return Get-WcPowerOpSignature $Op }
    if ($Op.action -eq 'hibernate') { return 'hibernate' }
    if ($Op.action -eq 'plan') { return 'plan' }
    if ($Op.action -eq 'powermode') { return 'powermode' }
    if ($Op.action -eq 'defaults') { return 'defaults' }
    $p = (ConvertTo-WcRegPath $Op.path).ToLowerInvariant()
    if ($Op.action -eq 'set' -or $Op.action -eq 'deleteValue') {
        return "v|$p|$(([string]$Op.name).ToLowerInvariant())"
    }
    return "k|$p"
}

function Invoke-WcRegExe {
    param([string[]]$Arguments)
    $ErrorActionPreference = 'Continue'
    $out = & "$env:SystemRoot\System32\reg.exe" @Arguments 2>&1 | ForEach-Object { "$_" }
    return [pscustomobject]@{ ExitCode = $LASTEXITCODE; Output = (@($out) -join ' ').Trim() }
}

# Capture the current state of whatever $Op is about to change.
function New-WcUndoEntry {
    param($Op, [string]$KeysDir)
    if ($Op.action -eq 'power') { return New-WcPowerUndoEntry $Op }
    if ($Op.action -eq 'hibernate') { return New-WcHibernateUndoEntry }
    if ($Op.action -eq 'plan') { return New-WcPlanUndoEntry }
    if ($Op.action -eq 'powermode') { return New-WcPowerModeUndoEntry }
    if ($Op.action -eq 'defaults') { return New-WcDefaultsUndoEntry }
    $sig = Get-WcOpSignature $Op
    $r = Resolve-WcRegPath $Op.path
    switch ($Op.action) {
        { $_ -eq 'set' -or $_ -eq 'deleteValue' } {
            $st = Get-WcValueState $Op.path $Op.name
            return [ordered]@{
                sig = $sig; type = 'value'; path = $r.Display; name = [string]$Op.name
                keyExisted = $st.KeyExists; existed = $st.Exists; kind = $st.Kind; data = $st.Data
                createdFrom = $(if (-not $st.KeyExists) { Get-WcFirstMissingKey $r })
            }
        }
        'deleteKey' {
            $k = Open-WcKey $r
            if ($null -eq $k) {
                return [ordered]@{ sig = $sig; type = 'key'; path = $r.Display; existed = $false; file = $null }
            }
            $k.Close()
            if (-not (Test-Path -LiteralPath $KeysDir)) { New-Item -ItemType Directory -Path $KeysDir -Force | Out-Null }
            $leaf = (Get-WcHash $sig) + '.reg'
            $file = Join-Path $KeysDir $leaf
            $res = Invoke-WcRegExe @('export', $r.Native, $file, '/y', '/reg:64')
            if ($res.ExitCode -ne 0) { throw "Could not back up key $($r.Display) before deleting it: $($res.Output)" }
            return [ordered]@{ sig = $sig; type = 'key'; path = $r.Display; existed = $true; file = $leaf }
        }
        'createKey' {
            $k = Open-WcKey $r
            $existed = $null -ne $k
            if ($k) { $k.Close() }
            return [ordered]@{ sig = $sig; type = 'createKey'; path = $r.Display; existed = $existed }
        }
        default { throw "Unknown action '$($Op.action)'." }
    }
}

function Restore-WcUndoEntry {
    param($Entry, [string]$KeysDir)
    if ($Entry.type -eq 'power') { Restore-WcPowerUndoEntry $Entry; return }
    if ($Entry.type -eq 'hibernate') { Restore-WcHibernateUndoEntry $Entry; return }
    if ($Entry.type -eq 'plan') { Restore-WcPlanUndoEntry $Entry; return }
    if ($Entry.type -eq 'powermode') { Restore-WcPowerModeUndoEntry $Entry; return }
    if ($Entry.type -eq 'defaults') { Restore-WcDefaultsUndoEntry $Entry; return }
    if ($Entry.type -eq 'path') { [void](Remove-WcPathEntry $Entry); return }
    $r = Resolve-WcRegPath $Entry.path
    switch ($Entry.type) {
        'value' {
            if ($Entry.existed) {
                Invoke-WcOp ([pscustomobject]@{ action = 'set'; path = $Entry.path; name = $Entry.name; kind = $Entry.kind; data = $Entry.data })
            } else {
                Invoke-WcOp ([pscustomobject]@{ action = 'deleteValue'; path = $Entry.path; name = $Entry.name })
                if (-not $Entry.keyExisted) { Remove-WcCreatedKeys $r ([string]$Entry.createdFrom) }
            }
        }
        'key' {
            if ($Entry.existed) {
                $file = Join-Path $KeysDir $Entry.file
                if (-not (Test-Path -LiteralPath $file)) { throw "Backup file for $($Entry.path) is missing ($file)." }
                $res = Invoke-WcRegExe @('import', $file, '/reg:64')
                if ($res.ExitCode -ne 0) { throw "reg import failed for $($Entry.path): $($res.Output)" }
            }
        }
        'createKey' {
            if (-not $Entry.existed) { Remove-WcKeyIfEmpty $r }
        }
        default { throw "Unknown undo entry type '$($Entry.type)'." }
    }
}

# ---------------------------------------------------------------- snapshots (watch mode)

function Initialize-WcSnapshot {
    if (-not ('WcSnap.Snapshot' -as [type])) {
        $src = [IO.File]::ReadAllText((Join-Path $PSScriptRoot 'RegSnapshot.cs'))
        Add-Type -TypeDefinition $src -Language CSharp
    }
}

function New-WcSnapshot {
    param([string[]]$Roots, [string[]]$Excludes)
    Initialize-WcSnapshot
    $hives = New-Object System.Collections.Generic.List[string]
    $subs = New-Object System.Collections.Generic.List[string]
    $disp = New-Object System.Collections.Generic.List[string]
    foreach ($root in $Roots) {
        if ([string]::IsNullOrWhiteSpace($root)) { continue }
        $r = Resolve-WcRegPath $root
        $hives.Add($script:WcHiveEnum[$r.Hive].ToString())
        $subs.Add($r.SubKey)
        $disp.Add($r.Display)
    }
    $ex = @(foreach ($e in $Excludes) { if (-not [string]::IsNullOrWhiteSpace($e)) { ConvertTo-WcRegPath $e } })
    return [WcSnap.Snapshot]::Take($hives.ToArray(), $subs.ToArray(), $disp.ToArray(), [string[]]$ex)
}
