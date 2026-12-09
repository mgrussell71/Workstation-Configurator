# Common.ps1 - shared helpers for Workstation Configurator.
# Windows PowerShell 5.1 compatible. Keep this file ASCII-only.

function Get-WcConfigDir {
    param([string]$AppRoot, [string]$Override)
    if ($Override) { return [Environment]::ExpandEnvironmentVariables($Override).TrimEnd('\') }
    $pointer = Join-Path $AppRoot 'config-path.txt'
    if (Test-Path -LiteralPath $pointer) {
        $line = Get-Content -LiteralPath $pointer |
            Where-Object { $_.Trim() -and -not $_.Trim().StartsWith('#') } |
            Select-Object -First 1
        if ($line) {
            $p = [Environment]::ExpandEnvironmentVariables($line.Trim()).TrimEnd('\')
            if (-not [IO.Path]::IsPathRooted($p)) { $p = Join-Path $AppRoot $p }
            return $p
        }
    }
    return (Join-Path $AppRoot 'config')
}

# Write UTF-8 (no BOM) text via temp file + move, optionally keeping a .bak of the previous file.
function Write-WcTextFile {
    param([string]$Path, [string]$Text, [switch]$Backup)
    $dir = Split-Path -Path $Path -Parent
    if (-not (Test-Path -LiteralPath $dir)) { New-Item -ItemType Directory -Path $dir -Force | Out-Null }
    $tmp = "$Path.tmp"
    [IO.File]::WriteAllText($tmp, $Text, (New-Object Text.UTF8Encoding $false))
    if ($Backup -and (Test-Path -LiteralPath $Path)) {
        Copy-Item -LiteralPath $Path -Destination "$Path.bak" -Force
    }
    Move-Item -LiteralPath $tmp -Destination $Path -Force
}

function Read-WcTextFile {
    param([string]$Path)
    return [IO.File]::ReadAllText($Path, [Text.Encoding]::UTF8)
}

# Windows MachineGuid: set when Windows is installed, so a rebuilt PC with the same name gets a new one.
function Get-WcMachineGuid {
    $guid = ''
    try {
        $base = [Microsoft.Win32.RegistryKey]::OpenBaseKey([Microsoft.Win32.RegistryHive]::LocalMachine, [Microsoft.Win32.RegistryView]::Registry64)
        $k = $base.OpenSubKey('SOFTWARE\Microsoft\Cryptography')
        if ($k) { $guid = [string]$k.GetValue('MachineGuid'); $k.Close() }
    } catch { }
    if ($guid -notmatch '^[0-9a-fA-F-]{36}$') { return $null }
    return $guid.ToLowerInvariant()
}

# Machine id used in logs and undo data: the MachineGuid (or the PC name if Windows has none).
function Get-WcMachineId {
    $g = Get-WcMachineGuid
    if ($g) { return $g }
    return "noguid-$($env:COMPUTERNAME)"
}

# The folder for this PC under <config>\machines: "NAME (machine-guid)". It is found by the GUID, and renamed
# when the PC has been renamed. Folders from older versions ("NAME-1a2b3c4d") are renamed to the new form.
function Get-WcMachineDir {
    param([string]$MachinesDir)
    $id = Get-WcMachineId
    $want = "$($env:COMPUTERNAME) ($id)"
    if (-not (Test-Path -LiteralPath $MachinesDir)) { New-Item -ItemType Directory -Path $MachinesDir -Force | Out-Null }
    $dirs = @(Get-ChildItem -LiteralPath $MachinesDir -Directory)
    $mine = $dirs | Where-Object { $_.Name.EndsWith("($id)", [StringComparison]::OrdinalIgnoreCase) } | Select-Object -First 1
    if (-not $mine -and $id -notlike 'noguid-*') {
        $legacy = "$($env:COMPUTERNAME)-$($id.Substring(0, 8))"
        $mine = $dirs | Where-Object { $_.Name -ieq $legacy } | Select-Object -First 1
    }
    $target = Join-Path $MachinesDir $want
    if ($mine) {
        if ($mine.Name -cne $want) {
            try { Rename-Item -LiteralPath $mine.FullName -NewName $want -ErrorAction Stop } catch { return $mine.FullName }
        }
        return $target
    }
    New-Item -ItemType Directory -Path $target -Force | Out-Null
    return $target
}

# Find another PC's folder by its id (the part in brackets).
function Find-WcMachineDir {
    param([string]$MachinesDir, [string]$Id)
    if ($Id -notmatch '^[0-9A-Za-z_.-]{1,64}$') { throw 'Invalid machine id.' }
    if (-not (Test-Path -LiteralPath $MachinesDir)) { return $null }
    $d = Get-ChildItem -LiteralPath $MachinesDir -Directory | Where-Object { $_.Name.EndsWith("($Id)", [StringComparison]::OrdinalIgnoreCase) } | Select-Object -First 1
    if ($d) { return $d.FullName }
    return $null
}

function Test-WcIsAdmin {
    $id = [Security.Principal.WindowsIdentity]::GetCurrent()
    return (New-Object Security.Principal.WindowsPrincipal $id).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
}

function Get-WcHash {
    param([string]$Text)
    $sha = [Security.Cryptography.SHA1]::Create()
    try {
        $bytes = $sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($Text))
        return ([BitConverter]::ToString($bytes) -replace '-', '').Substring(0, 16).ToLowerInvariant()
    } finally { $sha.Dispose() }
}
