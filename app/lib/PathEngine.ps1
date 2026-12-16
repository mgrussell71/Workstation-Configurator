# PathEngine.ps1 - add folders to PATH for Workstation Configurator.
# Windows PowerShell 5.1 compatible. Keep this file ASCII-only. Dot-source after FolderEngine.ps1.
#
# Operation (op) shape, as stored in config.json:
#   { action: 'path', mode: 'add' | 'remove', scope: 'user' | 'machine', dir: '%OneDrive%\Tools' }
# dir may use the same %VARIABLES% as folder targets; it is worked out on each PC and written as a full path.
#
# Append-only: 'add' puts the folder at the end of PATH and changes nothing else. 'remove' takes out only an
# entry this app added on this PC (it has an undo entry of type 'path'); anything else in PATH is refused.
# Undo also removes just that entry, never the whole old value, so changes made by installers are kept.

$script:WcPathKeys = @{
    user    = 'HKCU\Environment'
    machine = 'HKLM\SYSTEM\CurrentControlSet\Control\Session Manager\Environment'
}
$script:WcPathLabels = @{ user = 'User PATH'; machine = 'System PATH' }
$script:WcPathExts = @('.com', '.exe', '.bat', '.cmd')
# Command Prompt cannot use a variable longer than this.
$script:WcPathMaxLength = 8191

function Get-WcPathScope {
    param([string]$Scope)
    if ($Scope -ieq 'user') { return 'user' }
    if ($Scope -ieq 'machine') { return 'machine' }
    throw "Unknown PATH scope '$Scope' (use user or machine)."
}

# ---------------------------------------------------------------- reading

# The raw PATH value: Text is exactly what the registry holds, with %VARIABLES% left alone.
function Get-WcPathValue {
    param([string]$Scope)
    $st = Get-WcValueState $script:WcPathKeys[(Get-WcPathScope $Scope)] 'Path'
    if (-not $st.Exists) { return [pscustomobject]@{ Exists = $false; Kind = 'ExpandString'; Text = '' } }
    if ($st.Kind -ne 'String' -and $st.Kind -ne 'ExpandString') { throw "$($script:WcPathLabels[$Scope]) is stored as $($st.Kind), not as text, so it was left alone." }
    return [pscustomobject]@{ Exists = $true; Kind = $st.Kind; Text = [string]$st.Data }
}

# One PATH entry -> the folder it means for the signed-in user, for comparing.
function Expand-WcPathEntry {
    param([string]$Entry)
    $t = $Entry.Trim().Trim('"')
    $prof = Get-WcUserProfileDir
    $t = [regex]::Replace($t, '(?i)%LOCALAPPDATA%', { "$prof\AppData\Local" })
    $t = [regex]::Replace($t, '(?i)%APPDATA%', { "$prof\AppData\Roaming" })
    $t = Expand-WcUserVars $t
    $t = [regex]::Replace($t, '%([^%\\/]+)%', { param($m) $v = Get-WcUserEnv $m.Groups[1].Value; if ($v) { $v } else { $m.Value } })
    $t = $t -replace '/', '\'
    if ($t.Length -gt 3) { $t = $t.TrimEnd('\') }
    return $t
}

# The entries of one PATH, in order. Empty entries (";;") are kept, with an empty Full.
function Get-WcPathEntries {
    param([string]$Scope)
    $text = (Get-WcPathValue $Scope).Text
    if ($text -eq '') { return @() }
    return @(foreach ($raw in $text.Split(';')) { [pscustomobject]@{ Raw = $raw; Full = (Expand-WcPathEntry $raw) } })
}

# Where the folder is on PATH now, as seen from $Scope: 'user', 'machine' or $null. Programs get System then
# User, so a folder in System also covers the user.
function Find-WcPathDir {
    param([string]$Scope, [string]$Full)
    $look = if ($Scope -eq 'user') { @('user', 'machine') } else { @('machine') }
    foreach ($s in $look) {
        foreach ($e in Get-WcPathEntries $s) { if ($e.Full -and (Test-WcSamePath $e.Full $Full)) { return $s } }
    }
    return $null
}

# The op's folder on this PC. Accepts quotes (from "Copy as path"); does not check that the folder exists.
function Resolve-WcPathDir {
    param([string]$Dir)
    $t = ([string]$Dir).Trim().Trim('"').Trim()
    if (-not $t) { throw 'Enter a folder.' }
    $x = (Expand-WcPathEntry $t)
    if ($x -match '%([^%\\/]+)%') { throw "The folder uses %$($Matches[1])%, which is not set for this user on this PC." }
    if ($x -notmatch '^[A-Za-z]:\\' -and $x -notmatch '^\\\\[^\\]+\\[^\\]+') { throw "'$t' is not a full path (it must start with a drive letter or \\server\share)." }
    if ($x.Contains(';')) { throw 'The folder name contains a semicolon, which PATH uses to separate entries.' }
    try { $x = [IO.Path]::GetFullPath($x) } catch { throw "'$t' is not a valid path." }
    if ($x.Length -gt 3) { $x = $x.TrimEnd('\') }
    return $x
}

# A full path -> the form kept in the library, so one item works on PCs with other user or OneDrive folders.
function ConvertTo-WcPathTemplate {
    param([string]$Full)
    foreach ($v in @('OneDriveCommercial', 'OneDriveConsumer', 'OneDrive')) {
        $d = Get-WcUserEnv $v
        if ($d -and ((Test-WcSamePath $Full $d) -or (Test-WcPathInside $Full $d))) { return "%$v%" + $Full.Substring($d.TrimEnd('\').Length) }
    }
    $p = Get-WcUserProfileDir
    if ((Test-WcSamePath $Full $p) -or (Test-WcPathInside $Full $p)) { return '%USERPROFILE%' + $Full.Substring($p.Length) }
    return $Full
}

# ---------------------------------------------------------------- check

function Test-WcPathOp {
    param($Op)
    $scope = Get-WcPathScope $Op.scope
    $full = Resolve-WcPathDir $Op.dir
    $in = Find-WcPathDir $scope $full
    $exists = [IO.Directory]::Exists($full)
    $now = [ordered]@{ pathEntry = $true; target = $full; foundIn = $in; folderExists = $exists }
    $where = if ($in) { "In the $($script:WcPathLabels[$in])" } else { "Not in the $($script:WcPathLabels[$scope])" }
    if (-not $exists) { $where += '. The folder was not found on this PC' }
    $want = ([string]$Op.mode -ne 'remove')
    if ($want -eq [bool]$in) { return New-WcOpStatus 'match' $now $where }
    return New-WcOpStatus $(if ($want) { 'missing' } else { 'differs' }) $now $where
}

# ---------------------------------------------------------------- writing

# Write a PATH value and read it back. The kind (REG_SZ or REG_EXPAND_SZ) is kept.
function Set-WcPathValue {
    param([string]$Scope, [string]$Text, [string]$Kind)
    $label = $script:WcPathLabels[$Scope]
    try {
        Invoke-WcOp ([pscustomobject]@{ action = 'set'; path = $script:WcPathKeys[$Scope]; name = 'Path'; kind = $Kind; data = $Text })
    } catch [System.UnauthorizedAccessException], [System.Security.SecurityException] {
        throw "Changing the $label needs administrator rights. Restart the app with Start.cmd and approve the prompt."
    }
    $back = Get-WcPathValue $Scope
    if ($back.Text -cne $Text -or $back.Kind -ne $Kind) { throw "The $label did not read back as written. Check it in Windows before going on." }
}

# Add the folder at the end. Returns the undo entry, or $null if it was already there.
function Add-WcPathDir {
    param($Op)
    $scope = Get-WcPathScope $Op.scope
    $full = Resolve-WcPathDir $Op.dir
    if (Find-WcPathDir $scope $full) { return $null }
    if (-not [IO.Directory]::Exists($full)) { throw "The folder $full was not found on this PC, so it was not added." }
    $cur = Get-WcPathValue $scope
    $sep = if ($cur.Text -eq '' -or $cur.Text.EndsWith(';')) { '' } else { ';' }
    $new = $cur.Text + $sep + $full
    if ($new.Length -gt $script:WcPathMaxLength) { throw "The $($script:WcPathLabels[$scope]) would be $($new.Length) characters long. Command Prompt cannot use more than $($script:WcPathMaxLength), so nothing was changed." }
    Set-WcPathValue $scope $new $cur.Kind
    return [ordered]@{
        sig = (Get-WcPathSignature $scope $full); type = 'path'; path = $script:WcPathLabels[$scope]; name = $full
        scope = $scope; existed = $cur.Exists
    }
}

function Get-WcPathSignature {
    param([string]$Scope, [string]$Full)
    return "path|$Scope|$($Full.ToLowerInvariant())"
}

# Take out the entry an undo record describes. Only text this app wrote matches: the same full path, and the
# last one if there are several. Nothing to do if it is already gone.
function Remove-WcPathEntry {
    param($Entry)
    $scope = Get-WcPathScope $Entry.scope
    $cur = Get-WcPathValue $scope
    $parts = New-Object System.Collections.Generic.List[string]
    if ($cur.Text -ne '') { $parts.AddRange([string[]]$cur.Text.Split(';')) }
    $at = -1
    for ($i = $parts.Count - 1; $i -ge 0; $i--) {
        if ($parts[$i].Trim().Trim('"').TrimEnd('\') -ieq ([string]$Entry.name).TrimEnd('\')) { $at = $i; break }
    }
    if ($at -lt 0) { return $false }
    $last = ($at -eq $parts.Count - 1)
    $parts.RemoveAt($at)
    $new = $parts -join ';'
    # The value ended with ";" before this app added to it: keep that.
    if ($last -and $Entry.trailing) { $new += ';' }
    if ($new -eq '' -and -not $Entry.existed) {
        Invoke-WcOp ([pscustomobject]@{ action = 'deleteValue'; path = $script:WcPathKeys[$scope]; name = 'Path' })
        return $true
    }
    Set-WcPathValue $scope $new $cur.Kind
    return $true
}

# Apply one path op for an item. $Undo is this PC's undo list; it is updated here. Returns a note for the log.
function Invoke-WcPathOp {
    param($Op, $Item, $Undo)
    $scope = Get-WcPathScope $Op.scope
    $label = $script:WcPathLabels[$scope]
    if ([string]$Op.mode -ne 'remove') {
        $before = (Get-WcPathValue $scope).Text
        $entry = Add-WcPathDir $Op
        if (-not $entry) { return 'already in PATH, nothing changed' }
        $entry.trailing = $before.EndsWith(';')
        # A record left from an earlier add whose entry has since been removed by hand: replace it.
        foreach ($e in @($Undo | Where-Object { $_.type -eq 'path' -and $_.sig -eq $entry.sig })) { [void]$Undo.Remove($e) }
        $entry['itemId'] = $Item.id
        $entry['itemName'] = $Item.name
        $entry['capturedAt'] = (Get-Date).ToString('o')
        $Undo.Add([pscustomobject]$entry)
        return "added at the end of the $label (it was: $before)"
    }
    $mine = @($Undo | Where-Object { $_.type -eq 'path' -and $_.itemId -eq $Item.id -and $_.scope -eq $scope })
    if (-not $mine.Count) {
        $in = Find-WcPathDir $scope (Resolve-WcPathDir $Op.dir)
        if ($in) { throw "This folder is in the $($script:WcPathLabels[$in]), but this item did not add it on this PC, so it was left there. Remove it in Windows (Edit the system environment variables) if you want it gone." }
        return 'not in PATH, nothing changed'
    }
    $before = (Get-WcPathValue $scope).Text
    $n = 0
    foreach ($e in $mine) { if (Remove-WcPathEntry $e) { $n++ }; [void]$Undo.Remove($e) }
    if (-not $n) { return 'the entry was already gone, nothing changed' }
    return "removed from the $label (it was: $before)"
}

# ---------------------------------------------------------------- before adding: checks

# Commands in a folder: base name -> file name.
function Get-WcCommands {
    param([string]$Dir)
    $h = @{}
    try {
        foreach ($f in [IO.Directory]::EnumerateFiles($Dir)) {
            $ext = [IO.Path]::GetExtension($f)
            if ($script:WcPathExts -contains $ext) { $n = [IO.Path]::GetFileNameWithoutExtension($f); if (-not $h.ContainsKey($n)) { $h[$n] = [IO.Path]::GetFileName($f) } }
        }
    } catch { }
    return $h
}

# Who, other than administrators and Windows itself, can put files in this folder?
function Get-WcFolderWriters {
    param([string]$Dir)
    $trusted = '^(S-1-5-18|S-1-5-32-544|S-1-5-80-.*|S-1-3-\d+)$'
    $write = [int][Security.AccessControl.FileSystemRights]::CreateFiles
    $generic = 0x40000000 -bor 0x10000000
    $names = @()
    foreach ($r in [IO.Directory]::GetAccessControl($Dir).GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier])) {
        if ($r.AccessControlType -ne 'Allow' -or ($r.PropagationFlags -band [Security.AccessControl.PropagationFlags]::InheritOnly)) { continue }
        if (-not ([int]$r.FileSystemRights -band ($write -bor $generic))) { continue }
        if ($r.IdentityReference.Value -match $trusted) { continue }
        $n = $r.IdentityReference.Value
        try { $n = $r.IdentityReference.Translate([Security.Principal.NTAccount]).Value } catch { }
        if ($names -notcontains $n) { $names += $n }
    }
    return $names
}

# What adding $Path (a folder, or a program in it) would do: for the Add form. Changes nothing.
function Get-WcPathPlan {
    param([string]$Path, [string]$Scope)
    $scope = Get-WcPathScope $Scope
    $p = [ordered]@{ scope = $scope; dir = $null; template = $null; program = $null; programs = @(); already = $null; error = $null; warnings = @(); conflicts = @() }
    try {
        $full = Resolve-WcPathDir $Path
        if ([IO.File]::Exists($full)) { $p.program = [IO.Path]::GetFileName($full); $full = [IO.Path]::GetDirectoryName($full) }
        elseif (-not [IO.Directory]::Exists($full)) {
            $hint = if ($full -match '^[A-Za-z]:' -and -not [IO.Directory]::Exists($full.Substring(0, 3))) { ' Drive letters mapped to a network share are not visible to an app running as administrator; use the \\server\share path.' } else { '' }
            throw "$full was not found on this PC.$hint"
        }
    } catch { $p.error = $_.Exception.Message; return $p }
    $p.dir = $full
    $p.template = if ($scope -eq 'user') { ConvertTo-WcPathTemplate $full } else { $full }
    $p.already = Find-WcPathDir $scope $full
    $mine = Get-WcCommands $full
    $p.programs = @($mine.Values | Sort-Object)
    if ($p.already) { return $p }

    $w = @()
    if (-not $mine.Count) { $w += 'There are no programs (.exe, .com, .bat, .cmd) directly in this folder. Subfolders are not searched.' }
    if ($full.StartsWith('\\')) { $w += 'This is a network folder. Commands can be slow to start, or not found, when the network is not available.' }
    if ($scope -eq 'machine') {
        try {
            $who = @(Get-WcFolderWriters $full)
            if ($who.Count) { $w += "Accounts other than administrators can add files to this folder ($($who -join ', ')). In the System PATH, a program placed there could be run by other users, services or administrators. Use the User PATH, or a folder only administrators can change, such as one under Program Files." }
        } catch { $w += "Could not check who can add files to this folder: $($_.Exception.Message)" }
    }
    $p.warnings = $w

    # Windows runs the first match: System entries in order, then User entries. Ours goes last in its own part.
    $seen = @{}
    $out = New-Object System.Collections.Generic.List[object]
    foreach ($s in @('machine', 'user')) {
        foreach ($e in Get-WcPathEntries $s) {
            if (-not $e.Full -or (Test-WcSamePath $e.Full $full) -or $seen.ContainsKey($e.Full.ToLowerInvariant())) { continue }
            $seen[$e.Full.ToLowerInvariant()] = $true
            if (-not $mine.Count -or -not [IO.Directory]::Exists($e.Full)) { continue }
            $theirs = Get-WcCommands $e.Full
            foreach ($n in $mine.Keys) {
                if ($theirs.ContainsKey($n)) { $out.Add([ordered]@{ program = $mine[$n]; other = (Join-Path $e.Full $theirs[$n]); wins = $(if ($scope -eq 'machine' -and $s -eq 'user') { 'new' } else { 'other' }) }) }
            }
        }
    }
    $p.conflicts = @($out | Sort-Object { $_.program -ne $p.program }, { $_.program })
    return $p
}

# Both PATHs for the read-only list. $Undo marks the entries this app added.
function Get-WcPathInfo {
    param($Undo)
    $first = @{}
    $out = [ordered]@{}
    foreach ($s in @('machine', 'user')) {
        $v = $null; $err = $null; $list = @()
        try {
            $v = Get-WcPathValue $s
            $recs = @($Undo | Where-Object { $_.type -eq 'path' -and $_.scope -eq $s })
            $list = @(foreach ($e in Get-WcPathEntries $s) {
                $key = $e.Full.ToLowerInvariant()
                $rec = $recs | Where-Object { $e.Full -and (Test-WcSamePath $_.name $e.Full) } | Select-Object -First 1
                $dup = if ($key -and $first.ContainsKey($key)) { $first[$key] } else { $null }
                if ($key -and -not $dup) { $first[$key] = $script:WcPathLabels[$s] }
                [ordered]@{ raw = $e.Raw; full = $e.Full; exists = ($e.Full -and [IO.Directory]::Exists($e.Full)); duplicateOf = $dup; itemId = $(if ($rec) { $rec.itemId } else { $null }) }
            })
        } catch { $err = $_.Exception.Message }
        $out[$s] = [ordered]@{ label = $script:WcPathLabels[$s]; length = $(if ($v) { $v.Text.Length } else { 0 }); entries = $list; error = $err }
    }
    return $out
}

# Tell running programs (File Explorer above all) that environment variables changed, so that windows opened
# from now on get the new PATH.
function Send-WcEnvironmentChange {
    try {
        if (-not ('WcPath.Native' -as [type])) {
            Add-Type -Namespace WcPath -Name Native -MemberDefinition '[DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern System.IntPtr SendMessageTimeout(System.IntPtr h, uint m, System.IntPtr w, string l, uint f, uint t, out System.IntPtr r);'
        }
        $r = [IntPtr]::Zero
        [void][WcPath.Native]::SendMessageTimeout([IntPtr]0xffff, 0x1A, [IntPtr]::Zero, 'Environment', 2, 1000, [ref]$r)
    } catch { }
}

# Windows' own file picker, opened by the server because a web page cannot see full paths. Returns $null if cancelled.
function Select-WcProgram {
    Add-Type -AssemblyName System.Windows.Forms
    $owner = New-Object System.Windows.Forms.Form -Property @{ TopMost = $true; ShowInTaskbar = $false; Opacity = 0; StartPosition = 'CenterScreen' }
    $dlg = New-Object System.Windows.Forms.OpenFileDialog -Property @{
        Title = 'Choose the program to make available from any command prompt'
        Filter = 'Programs (*.exe;*.com;*.bat;*.cmd)|*.exe;*.com;*.bat;*.cmd|All files (*.*)|*.*'
    }
    try {
        $owner.Show(); $owner.Activate()
        if ($dlg.ShowDialog($owner) -eq [System.Windows.Forms.DialogResult]::OK) { return $dlg.FileName }
        return $null
    } finally { $dlg.Dispose(); $owner.Dispose() }
}
