# FolderEngine.ps1 - redirect user folders (Desktop, Documents...) for Workstation Configurator.
# Windows PowerShell 5.1 compatible. Keep this file ASCII-only. Dot-source after RegistryEngine.ps1.
#
# Operation (op) shape, as stored in config.json:
#   { action: 'folder', folder: 'Desktop', path: '%ROOT%\Desktop' }
# path is a template, resolved on each PC for the signed-in user when it is checked or applied:
#   %ROOT%          the folder root from the library settings (settings.folderRoot)
#   %MACHINE%       this PC's name (also %COMPUTERNAME%), for folders kept per PC
#   %USERPROFILE%, %USERNAME%, %OneDrive%, %OneDriveConsumer%, %OneDriveCommercial%  (the signed-in user's)
#   any machine-wide variable such as %SystemDrive% or %PUBLIC%
# Windows keeps the location in "User Shell Folders" (and a cache in "Shell Folders"). Applying writes those
# values through the registry engine, so drift checks and undo work as they do for registry items. The
# value written uses %USERPROFILE% when the target is inside the profile, as Windows does, never %MACHINE%
# or %OneDrive% (Windows does not expand those).

$script:WcFolderRoot = ''
$script:WcUsfKey = 'HKCU\Software\Microsoft\Windows\CurrentVersion\Explorer\User Shell Folders'
$script:WcSfKey = 'HKCU\Software\Microsoft\Windows\CurrentVersion\Explorer\Shell Folders'

# value = the name Windows uses in User Shell Folders; aliases = other names for the same folder
# (written only if they already exist on the PC); rel = the default location under the profile.
$script:WcFolders = [ordered]@{
    Desktop    = @{ label = 'Desktop';     value = 'Desktop';     rel = 'Desktop';     aliases = @('{754AC886-DF64-4CBA-86B5-F7FBF4FBCEF5}') }
    Documents  = @{ label = 'Documents';   value = 'Personal';    rel = 'Documents';   aliases = @('{F42EE2D3-909F-4907-8871-4C22FC0BF756}') }
    Downloads  = @{ label = 'Downloads';   value = '{374DE290-123F-4565-9164-39C4925E467B}'; rel = 'Downloads'; aliases = @('{7D83EE9B-2244-4E70-B1F5-5393042AF1E4}') }
    Pictures   = @{ label = 'Pictures';    value = 'My Pictures'; rel = 'Pictures';    aliases = @('{0DDD015D-B06C-45D5-8C4C-F59713854639}') }
    Music      = @{ label = 'Music';       value = 'My Music';    rel = 'Music';       aliases = @('{A0C69A99-21C8-4671-8703-7934162FCF1D}') }
    Videos     = @{ label = 'Videos';      value = 'My Video';    rel = 'Videos';      aliases = @('{35286A68-3C57-41A1-BBB1-0EAE73D76C95}') }
    Favorites  = @{ label = 'Favorites';   value = 'Favorites';   rel = 'Favorites';   aliases = @() }
    SavedGames = @{ label = 'Saved Games'; value = '{4C5C32FF-BB9D-43B0-B5B4-2D72E54EAAA4}'; rel = 'Saved Games'; aliases = @() }
    Links      = @{ label = 'Links';       value = '{BFB9D5E0-C6A9-404C-B2B2-AE6DB6AF4968}'; rel = 'Links';       aliases = @() }
    Contacts   = @{ label = 'Contacts';    value = '{56784854-C6CB-462B-8169-88E350ACB882}'; rel = 'Contacts';    aliases = @() }
    Searches   = @{ label = 'Searches';    value = '{7D1D3A04-DEBB-4115-95CF-2F29DA2920DA}'; rel = 'Searches';    aliases = @() }
}

function Get-WcFolderDef {
    param([string]$Name)
    foreach ($k in $script:WcFolders.Keys) { if ($k -ieq $Name) { return $script:WcFolders[$k] } }
    throw "Unknown folder '$Name'."
}

# ---------------------------------------------------------------- the signed-in user's paths

function Get-WcUserProfileDir {
    if ($script:WcUserSid) {
        $k = (Get-WcBaseKey 'HKLM').OpenSubKey("SOFTWARE\Microsoft\Windows NT\CurrentVersion\ProfileList\$($script:WcUserSid)")
        if ($k) {
            try { return ([Environment]::ExpandEnvironmentVariables([string]$k.GetValue('ProfileImagePath'))).TrimEnd('\') } finally { $k.Close() }
        }
    }
    return ([string]$env:USERPROFILE).TrimEnd('\')
}

# A variable from the signed-in user's environment (HKCU\Environment), or $null.
function Get-WcUserEnv {
    param([string]$Name)
    try {
        $st = Get-WcValueState 'HKCU\Environment' $Name
        if ($st.Exists -and "$($st.Data)") { return [string]$st.Data }
    } catch { }
    return $null
}

# Expand %VARS% for the signed-in user. Unknown variables are left as they are.
function Expand-WcUserVars {
    param([string]$Text, [int]$Depth = 0)
    if ($null -eq $Text) { return '' }
    $evaluator = {
        param($m)
        $n = $m.Groups[1].Value
        $v = $null
        switch -regex ($n) {
            '^(?i)USERPROFILE$' { $v = Get-WcUserProfileDir }
            '^(?i)USERNAME$' { $v = Split-Path (Get-WcUserProfileDir) -Leaf }
            '^(?i)(MACHINE|COMPUTERNAME)$' { $v = $env:COMPUTERNAME }
            '^(?i)(OneDrive|OneDriveConsumer|OneDriveCommercial)$' { $v = Get-WcUserEnv $n }
            '^(?i)(APPDATA|LOCALAPPDATA|HOMEPATH|HOMEDRIVE|TEMP|TMP)$' { $v = $null }
            default {
                $v = [Environment]::GetEnvironmentVariable($n, 'Machine')
                if (-not $v -and $n -match '^(?i)(SystemDrive|SystemRoot|windir|PUBLIC|ProgramData|ProgramFiles|ProgramFiles\(x86\)|ALLUSERSPROFILE)$') {
                    $v = [Environment]::GetEnvironmentVariable($n, 'Process')
                }
            }
        }
        if ($v) { return $v }
        return $m.Value
    }
    $out = [regex]::Replace($Text, '%([^%\\/]+)%', $evaluator)
    if ($out -ne $Text -and $out -match '%[^%\\/]+%' -and $Depth -lt 2) { $out = Expand-WcUserVars $out ($Depth + 1) }
    return $out
}

function ConvertTo-WcFullDir {
    param([string]$Path)
    $p = $Path.Trim() -replace '/', '\'
    if ($p -notmatch '^[A-Za-z]:\\' -and $p -notmatch '^\\\\[^\\]+\\[^\\]+') { throw "'$Path' is not a full path (it must start with a drive letter or \\server\share)." }
    $p = [IO.Path]::GetFullPath($p).TrimEnd('\')
    if ($p -match '^[A-Za-z]:$') { throw "A folder cannot be moved to the root of a drive ($p\)." }
    return $p
}

function Test-WcSamePath {
    param([string]$A, [string]$B)
    if (-not $A -or -not $B) { return $false }
    return ($A.TrimEnd('\') -ieq $B.TrimEnd('\'))
}

function Test-WcPathInside {
    param([string]$Child, [string]$Parent)
    if (-not $Child -or -not $Parent) { return $false }
    return $Child.TrimEnd('\').StartsWith($Parent.TrimEnd('\') + '\', [StringComparison]::OrdinalIgnoreCase)
}

# Template -> @{ Full = absolute path; Stored = what goes in User Shell Folders }.
function Resolve-WcFolderTarget {
    param([string]$Template)
    if ([string]::IsNullOrWhiteSpace($Template)) { throw 'The folder has no target path.' }
    $t = $Template.Trim()
    if ($t -match '(?i)%ROOT%') {
        if ([string]::IsNullOrWhiteSpace($script:WcFolderRoot)) { throw 'The path uses %ROOT%, but no folder root is set. Set it on the Folders tab.' }
        $t = [regex]::Replace($t, '(?i)%ROOT%', $script:WcFolderRoot.Trim().TrimEnd('\').Replace('$', '$$'))
    }
    $x = Expand-WcUserVars $t
    if ($x -match '%([^%\\/]+)%') { throw "The path uses %$($Matches[1])%, which is not set for this user on this PC." }
    $full = ConvertTo-WcFullDir $x
    $prof = Get-WcUserProfileDir
    if (Test-WcSamePath $full $prof) { throw 'A folder cannot be moved to the user profile folder itself.' }
    $stored = if ($prof -and (Test-WcPathInside $full $prof)) { '%USERPROFILE%' + $full.Substring($prof.Length) } else { $full }
    return [pscustomobject]@{ Full = $full; Stored = $stored }
}

# Where the folder points now (User Shell Folders), raw and expanded.
function Get-WcFolderCurrent {
    param($Def)
    $st = Get-WcValueState $script:WcUsfKey $Def.value
    if (-not $st.Exists) {
        $def = (Get-WcUserProfileDir) + '\' + $Def.rel
        return [pscustomobject]@{ Raw = $null; Full = $def; Exists = $false }
    }
    $full = (Expand-WcUserVars ([string]$st.Data)).TrimEnd('\')
    return [pscustomobject]@{ Raw = [string]$st.Data; Full = $full; Exists = $true }
}

function Get-WcFolderDefault {
    param($Def)
    return '%USERPROFILE%\' + $Def.rel
}

# ---------------------------------------------------------------- check

function Test-WcFolderOp {
    param($Op)
    $def = Get-WcFolderDef $Op.folder
    $cur = Get-WcFolderCurrent $def
    $now = [ordered]@{ folder = $true; path = $cur.Full; raw = $cur.Raw; target = $null }
    try { $t = Resolve-WcFolderTarget $Op.path } catch { return New-WcOpStatus 'error' $now $_.Exception.Message }
    $now.target = $t.Full
    if (-not (Test-WcSamePath $cur.Full $t.Full)) { return New-WcOpStatus 'differs' $now "Now: $($cur.Full)" }
    foreach ($a in $def.aliases) {
        $st = Get-WcValueState $script:WcUsfKey $a
        if ($st.Exists -and -not (Test-WcSamePath (Expand-WcUserVars ([string]$st.Data)) $t.Full)) {
            return New-WcOpStatus 'differs' $now "Windows also records this folder under $a, which still points to $(Expand-WcUserVars ([string]$st.Data))."
        }
    }
    return New-WcOpStatus 'match' $now ''
}

# ---------------------------------------------------------------- apply

# The registry ops that redirect one folder: User Shell Folders (and aliases that exist), plus the
# Shell Folders cache values that exist.
function Get-WcFolderRegOps {
    param($Op)
    $def = Get-WcFolderDef $Op.folder
    $t = Resolve-WcFolderTarget $Op.path
    $ops = New-Object System.Collections.Generic.List[object]
    $ops.Add([pscustomobject]@{ action = 'set'; path = $script:WcUsfKey; name = $def.value; kind = 'ExpandString'; data = $t.Stored })
    foreach ($a in $def.aliases) {
        if ((Get-WcValueState $script:WcUsfKey $a).Exists) {
            $ops.Add([pscustomobject]@{ action = 'set'; path = $script:WcUsfKey; name = $a; kind = 'ExpandString'; data = $t.Stored })
        }
    }
    foreach ($n in @($def.value) + @($def.aliases)) {
        if ((Get-WcValueState $script:WcSfKey $n).Exists) {
            $ops.Add([pscustomobject]@{ action = 'set'; path = $script:WcSfKey; name = $n; kind = 'String'; data = $t.Full })
        }
    }
    return $ops.ToArray()
}

# The other known folders that live inside $Dir now (they must not be moved with it).
function Get-WcNestedFolders {
    param([string]$Dir, [string]$Except)
    $out = @()
    foreach ($k in $script:WcFolders.Keys) {
        if ($k -ieq $Except) { continue }
        $c = Get-WcFolderCurrent $script:WcFolders[$k]
        if (Test-WcPathInside $c.Full $Dir) { $out += [pscustomobject]@{ Folder = $k; Label = $script:WcFolders[$k].label; Path = $c.Full } }
    }
    return $out
}

# Count files under a folder without following junctions (stops at $Max files).
function Measure-WcFolder {
    param([string]$Dir, [string[]]$Skip = @(), [int]$Max = 500000)
    $r = [ordered]@{ exists = $false; files = 0; bytes = [int64]0; capped = $false }
    if (-not $Dir -or -not [IO.Directory]::Exists($Dir)) { return $r }
    $r.exists = $true
    $stack = New-Object System.Collections.Generic.Stack[string]
    $stack.Push($Dir)
    while ($stack.Count) {
        $d = $stack.Pop()
        try {
            foreach ($f in (New-Object IO.DirectoryInfo $d).EnumerateFileSystemInfos()) {
                if ($f -is [IO.DirectoryInfo]) {
                    if ($f.Attributes -band [IO.FileAttributes]::ReparsePoint) { continue }
                    if (@($Skip | Where-Object { Test-WcSamePath $_ $f.FullName }).Count) { continue }
                    $stack.Push($f.FullName)
                } else {
                    if ($f.Name -ieq 'desktop.ini' -and (Test-WcSamePath $f.DirectoryName $Dir)) { continue }
                    $r.files++
                    $r.bytes += $f.Length
                    if ($r.files -ge $Max) { $r.capped = $true; return $r }
                }
            }
        } catch { }
    }
    return $r
}

function Get-WcFolderPolicyNote {
    $notes = @()
    foreach ($n in @('KFMSilentOptIn', 'KFMBlockOptOut', 'KFMOptInWithWizard')) {
        try { if ((Get-WcValueState 'HKLM\SOFTWARE\Policies\Microsoft\OneDrive' $n).Exists) { $notes += $n } } catch { }
    }
    if ($notes.Count) { return "A OneDrive policy on this PC manages known folders ($($notes -join ', ')). OneDrive may move Desktop, Documents and Pictures back into OneDrive." }
    return $null
}

# Move or copy the old folder's contents into the new one. Never overwrites: anything whose name already
# exists in the new folder stays where it is. Other known folders inside the old folder are left alone.
function Move-WcFolderContents {
    param([string]$From, [string]$To, [string]$Mode, [string]$Folder)
    $res = [ordered]@{ moved = 0; copied = 0; skipped = @(); left = @() }
    if (-not [IO.Directory]::Exists($From)) { return $res }
    if ((Test-WcPathInside $To $From) -or (Test-WcPathInside $From $To)) { throw "Cannot $Mode files between $From and $To because one folder is inside the other." }
    $nested = @(Get-WcNestedFolders $From $Folder | ForEach-Object { $_.Path })
    if (-not [IO.Directory]::Exists($To)) { [void][IO.Directory]::CreateDirectory($To) }
    $sameVolume = ([IO.Path]::GetPathRoot($From) -ieq [IO.Path]::GetPathRoot($To))
    foreach ($e in (New-Object IO.DirectoryInfo $From).EnumerateFileSystemInfos()) {
        if ($e.Name -ieq 'desktop.ini') { continue }
        if (@($nested | Where-Object { (Test-WcSamePath $_ $e.FullName) -or (Test-WcPathInside $_ $e.FullName) }).Count) { $res.left += $e.Name; continue }
        $dest = Join-Path $To $e.Name
        $isDir = $e -is [IO.DirectoryInfo]
        if ($isDir -and ($e.Attributes -band [IO.FileAttributes]::ReparsePoint)) { $res.left += $e.Name; continue }
        if ([IO.File]::Exists($dest) -or [IO.Directory]::Exists($dest)) {
            if ($isDir -and [IO.Directory]::Exists($dest)) {
                # Same folder name on both sides: merge inside it, file by file.
                $sub = Move-WcFolderContents -From $e.FullName -To $dest -Mode $Mode -Folder $Folder
                $res.moved += $sub.moved; $res.copied += $sub.copied
                $res.skipped += @($sub.skipped | ForEach-Object { "$($e.Name)\$_" })
                $res.left += @($sub.left | ForEach-Object { "$($e.Name)\$_" })
                if ($Mode -eq 'move') { try { if (-not @([IO.Directory]::EnumerateFileSystemEntries($e.FullName)).Count) { [IO.Directory]::Delete($e.FullName) } } catch { } }
            } else { $res.skipped += $e.Name }
            continue
        }
        if ($Mode -eq 'move' -and $sameVolume) {
            if ($isDir) { [IO.Directory]::Move($e.FullName, $dest) } else { [IO.File]::Move($e.FullName, $dest) }
            $res.moved++
        } elseif ($isDir) {
            $null = Invoke-WcRobocopy $e.FullName $dest ($Mode -eq 'move')
            if ($Mode -eq 'move') { $res.moved++ } else { $res.copied++ }
        } else {
            [IO.File]::Copy($e.FullName, $dest, $false)
            if ($Mode -eq 'move') { [IO.File]::Delete($e.FullName); $res.moved++ } else { $res.copied++ }
        }
    }
    return $res
}

function Invoke-WcRobocopy {
    param([string]$From, [string]$To, [bool]$Move)
    $a = @($From, $To, '/E', '/XC', '/XN', '/XO', '/XJ', '/R:1', '/W:1', '/NP', '/NFL', '/NDL', '/NJH', '/NJS')
    if ($Move) { $a += '/MOVE' }
    $ErrorActionPreference = 'Continue'
    $out = & "$env:SystemRoot\System32\robocopy.exe" @a 2>&1 | ForEach-Object { "$_" }
    if ($LASTEXITCODE -ge 8) { throw "robocopy could not copy $From (exit $LASTEXITCODE): $((@($out) -join ' ').Trim())" }
    return $LASTEXITCODE
}

# Before applying: what each folder op would do on this PC (for the move / copy / leave question).
function Get-WcFolderPlan {
    param($Op)
    $def = Get-WcFolderDef $Op.folder
    $cur = Get-WcFolderCurrent $def
    $p = [ordered]@{ folder = $Op.folder; label = $def.label; current = $cur.Full; target = $null; same = $false; error = $null; old = $null; new = $null; warnings = @() }
    try { $t = Resolve-WcFolderTarget $Op.path } catch { $p.error = $_.Exception.Message; return $p }
    $p.target = $t.Full
    $p.same = Test-WcSamePath $cur.Full $t.Full
    if ($p.same) { return $p }
    $nested = @(Get-WcNestedFolders $cur.Full $Op.folder)
    $p.old = Measure-WcFolder $cur.Full @($nested | ForEach-Object { $_.Path })
    $p.new = Measure-WcFolder $t.Full
    $w = @()
    if ((Test-WcPathInside $t.Full $cur.Full) -or (Test-WcPathInside $cur.Full $t.Full)) { $w += 'One folder is inside the other, so files cannot be moved or copied. Only the location will change.' }
    if ($nested.Count) { $w += "These folders are inside the old $($def.label) folder and are not moved with it: $(($nested | ForEach-Object { $_.Label }) -join ', ')." }
    foreach ($k in $script:WcFolders.Keys) {
        if ($k -ieq $Op.folder) { continue }
        $o = Get-WcFolderCurrent $script:WcFolders[$k]
        if (Test-WcSamePath $o.Full $t.Full) { $w += "$($script:WcFolders[$k].label) already points to $($t.Full)." }
    }
    if ($p.new.exists -and $p.new.files) { $w += "The new folder already has $($p.new.files) file(s). Files with the same name are not overwritten; they stay in the old folder." }
    $p.warnings = $w
    return $p
}

# Apply one folder op: create the new folder, optionally move or copy the files, and return the registry
# ops that point Windows at it (the caller writes them with undo).
function Invoke-WcFolderFiles {
    param($Op, [string]$Mode)
    $def = Get-WcFolderDef $Op.folder
    $cur = Get-WcFolderCurrent $def
    $t = Resolve-WcFolderTarget $Op.path
    $summary = ''
    if (-not [IO.Directory]::Exists($t.Full)) { [void][IO.Directory]::CreateDirectory($t.Full); $summary = "created $($t.Full)" }
    if ((Test-WcSamePath $cur.Full $t.Full) -or $Mode -notin @('move', 'copy')) { return $summary }
    $r = Move-WcFolderContents -From $cur.Full -To $t.Full -Mode $Mode -Folder $Op.folder
    $parts = @()
    if ($r.moved) { $parts += "moved $($r.moved) item(s)" }
    if ($r.copied) { $parts += "copied $($r.copied) item(s)" }
    if ($r.skipped.Count) { $parts += "kept $($r.skipped.Count) item(s) in the old folder because the name already exists in the new one: $(($r.skipped | Select-Object -First 10) -join ', ')" }
    if ($r.left.Count) { $parts += "left $($r.left.Count) item(s) that belong to other folders: $(($r.left | Select-Object -First 10) -join ', ')" }
    if (-not $parts.Count) { $parts += 'no files to ' + $Mode }
    return (@($summary) + $parts | Where-Object { $_ }) -join '; '
}

# Tell Explorer the folders changed (it still needs a restart or sign-out for everything to follow).
function Send-WcShellFolderChange {
    try {
        if (-not ('WcFolder.Native' -as [type])) {
            Add-Type -Namespace WcFolder -Name Native -MemberDefinition '[DllImport("shell32.dll")] public static extern void SHChangeNotify(int e, uint f, System.IntPtr a, System.IntPtr b);'
        }
        [WcFolder.Native]::SHChangeNotify(0x08000000, 0, [IntPtr]::Zero, [IntPtr]::Zero)
    } catch { }
}
