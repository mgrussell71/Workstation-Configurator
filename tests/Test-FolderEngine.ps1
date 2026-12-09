# Test-FolderEngine.ps1 - tests for FolderEngine.ps1 (user folder redirection).
# Uses a scratch registry key (HKCU\Software\WcTest-Folders) in place of the real User Shell Folders key and
# temp folders under %TEMP%, so nothing on this PC is redirected.
# Run: powershell -NoProfile -ExecutionPolicy Bypass -File tests\Test-FolderEngine.ps1

$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent
. (Join-Path $root 'app\lib\Common.ps1')
. (Join-Path $root 'app\lib\RegistryEngine.ps1')
. (Join-Path $root 'app\lib\FolderEngine.ps1')

$script:fail = 0
$script:pass = 0
function Check([string]$Label, [bool]$Cond, [string]$Detail = '') {
    if ($Cond) { $script:pass++; Write-Host "  PASS  $Label" -ForegroundColor Green }
    else { $script:fail++; Write-Host "  FAIL  $Label  $Detail" -ForegroundColor Red }
}
function Op([string]$Folder, [string]$Path) { return [pscustomobject]@{ action = 'folder'; folder = $Folder; path = $Path } }
function RegVal([string]$Key, [string]$Name) { return (Expand-WcUserVars ([string](Get-WcValueState $Key $Name).Data)) }

$TestKey = 'HKCU\Software\WcTest-Folders'
$script:WcUsfKey = "$TestKey\User Shell Folders"
$script:WcSfKey = "$TestKey\Shell Folders"
$Tmp = Join-Path ([IO.Path]::GetTempPath()) ('WcFolderTest-' + [Guid]::NewGuid().ToString('N').Substring(0, 8))
$prof = Get-WcUserProfileDir

try {
    Invoke-WcOp ([pscustomobject]@{ action = 'deleteKey'; path = $TestKey })
    New-Item -ItemType Directory -Path $Tmp | Out-Null

    Write-Host 'Resolving paths'
    $script:WcFolderRoot = $Tmp
    $r = Resolve-WcFolderTarget '%ROOT%\Desktop - %MACHINE%'
    Check 'ROOT and MACHINE expand' ($r.Full -eq "$Tmp\Desktop - $env:COMPUTERNAME") $r.Full
    $r = Resolve-WcFolderTarget '%USERPROFILE%\Stuff\Docs\'
    Check 'inside the profile is stored with %USERPROFILE%' ($r.Stored -eq '%USERPROFILE%\Stuff\Docs' -and $r.Full -eq "$prof\Stuff\Docs") "$($r.Stored) | $($r.Full)"
    $r = Resolve-WcFolderTarget 'D:\Data\Docs'
    Check 'outside the profile is stored as a full path' ($r.Stored -eq 'D:\Data\Docs')
    $script:WcFolderRoot = ''
    $msg = try { Resolve-WcFolderTarget '%ROOT%\x' | Out-Null; '' } catch { $_.Exception.Message }
    Check 'ROOT without a root set is refused' ($msg -match 'no folder root')
    foreach ($bad in @('%NOT_A_VAR%\x', 'relative\path', 'C:\', '%USERPROFILE%')) {
        $msg = try { Resolve-WcFolderTarget $bad | Out-Null; '' } catch { $_.Exception.Message }
        Check "refuses '$bad'" ([bool]$msg)
    }
    $script:WcFolderRoot = $Tmp

    Write-Host 'Status'
    $st = Test-WcOp (Op 'Desktop' '%USERPROFILE%\Desktop')
    Check 'no value = Windows default location, matches' ($st.status -eq 'match') $st.message
    Invoke-WcOp ([pscustomobject]@{ action = 'set'; path = $script:WcUsfKey; name = 'Personal'; kind = 'ExpandString'; data = "$prof\Documents" })
    $st = Test-WcOp (Op 'Documents' '%USERPROFILE%\Documents')
    Check 'full path and %USERPROFILE% form count as the same' ($st.status -eq 'match') $st.message
    $st = Test-WcOp (Op 'Documents' '%ROOT%\Documents')
    Check 'other target differs' ($st.status -eq 'differs' -and $st.current.target -eq "$Tmp\Documents")
    $st = Test-WcOp (Op 'Nope' 'C:\x')
    Check 'unknown folder is an error' ($st.status -eq 'error')

    Write-Host 'Aliases and the Shell Folders cache'
    Invoke-WcOp ([pscustomobject]@{ action = 'set'; path = $script:WcUsfKey; name = '{F42EE2D3-909F-4907-8871-4C22FC0BF756}'; kind = 'ExpandString'; data = 'C:\Elsewhere' })
    Invoke-WcOp ([pscustomobject]@{ action = 'set'; path = $script:WcSfKey; name = 'Personal'; kind = 'String'; data = 'C:\Old' })
    $st = Test-WcOp (Op 'Documents' '%USERPROFILE%\Documents')
    Check 'alias pointing elsewhere = differs' ($st.status -eq 'differs' -and $st.message -match 'F42EE2D3') $st.message
    $ops = @(Get-WcFolderRegOps (Op 'Documents' '%ROOT%\Docs'))
    Check 'reg ops: main value, existing alias, existing cache value' ($ops.Count -eq 3) "$($ops.Count)"
    Check 'Favorites has no alias or cache here: one op' (@(Get-WcFolderRegOps (Op 'Favorites' '%ROOT%\Fav')).Count -eq 1)
    Invoke-WcOp (Op 'Documents' '%ROOT%\Docs')
    Check 'apply writes the main value' ((RegVal $script:WcUsfKey 'Personal') -eq "$Tmp\Docs")
    Check 'apply writes the alias' ((RegVal $script:WcUsfKey '{F42EE2D3-909F-4907-8871-4C22FC0BF756}') -eq "$Tmp\Docs")
    Check 'apply writes the cache as a full path' ((RegVal $script:WcSfKey 'Personal') -eq "$Tmp\Docs")
    Check 'then it matches' ((Test-WcOp (Op 'Documents' '%ROOT%\Docs')).status -eq 'match')
    $u = New-WcUndoEntry $ops[0] $Tmp
    Invoke-WcOp (Op 'Documents' '%ROOT%\Other')
    Restore-WcUndoEntry ([pscustomobject]$u) $Tmp
    Check 'undo entry restores the old value' ((RegVal $script:WcUsfKey 'Personal') -eq "$Tmp\Docs")

    Write-Host 'Moving files'
    $src = Join-Path $Tmp 'src'; $dst = Join-Path $Tmp 'dst'
    New-Item -ItemType Directory -Path "$src\sub", "$src\both", "$dst\both" -Force | Out-Null
    Set-Content "$src\a.txt" 'from src'; Set-Content "$src\sub\b.txt" 'b'; Set-Content "$src\desktop.ini" 'ini'
    Set-Content "$src\both\new.txt" 'n'; Set-Content "$src\both\clash.txt" 'src clash'
    Set-Content "$dst\a.txt" 'already there'; Set-Content "$dst\both\clash.txt" 'dst clash'
    $m = Measure-WcFolder $src
    Check 'measure counts files, not desktop.ini' ($m.files -eq 4) "$($m.files)"
    $copy = Move-WcFolderContents -From $src -To $dst -Mode 'copy' -Folder 'Desktop'
    Check 'copy leaves the source' ((Test-Path "$src\sub\b.txt") -and (Test-Path "$dst\sub\b.txt"))
    Remove-Item "$dst\sub" -Recurse -Force; Remove-Item "$dst\both\new.txt"
    $r = Move-WcFolderContents -From $src -To $dst -Mode 'move' -Folder 'Desktop'
    Check 'move: folder moved' ((Test-Path "$dst\sub\b.txt") -and -not (Test-Path "$src\sub"))
    Check 'move: never overwrites' ((Get-Content "$dst\a.txt") -eq 'already there' -and (Test-Path "$src\a.txt"))
    Check 'move: same-name folders are merged' ((Test-Path "$dst\both\new.txt") -and (Get-Content "$dst\both\clash.txt") -eq 'dst clash' -and (Test-Path "$src\both\clash.txt"))
    Check 'move: reports what it kept' (@($r.skipped) -contains 'a.txt' -and @($r.skipped) -contains 'both\clash.txt') ($r.skipped -join ',')
    Check 'move: desktop.ini stays' (Test-Path "$src\desktop.ini")
    $msg = try { Move-WcFolderContents -From $src -To "$src\inner" -Mode 'move' -Folder 'Desktop' | Out-Null; '' } catch { $_.Exception.Message }
    Check 'refuses to move a folder into itself' ($msg -match 'inside')

    Write-Host 'Apply a folder end to end (files + location)'
    $old = Join-Path $Tmp 'OldDesk'; New-Item -ItemType Directory -Path $old | Out-Null; Set-Content "$old\note.txt" 'hi'
    Invoke-WcOp ([pscustomobject]@{ action = 'set'; path = $script:WcUsfKey; name = 'Desktop'; kind = 'ExpandString'; data = $old })
    $plan = Get-WcFolderPlan (Op 'Desktop' '%ROOT%\NewDesk')
    Check 'plan shows the file count' ($plan.old.files -eq 1 -and -not $plan.same -and $plan.target -eq "$Tmp\NewDesk")
    $inside = Get-WcFolderPlan (Op 'Desktop' "$old\Inner")
    Check 'plan warns when the new folder is inside the old one' (@($inside.warnings | Where-Object { $_ -match 'inside' }).Count -eq 1)
    $note = Invoke-WcFolderFiles (Op 'Desktop' '%ROOT%\NewDesk') 'move'
    Check 'files moved into the new folder' ((Test-Path "$Tmp\NewDesk\note.txt") -and -not (Test-Path "$old\note.txt")) $note
    foreach ($o in Get-WcFolderRegOps (Op 'Desktop' '%ROOT%\NewDesk')) { Invoke-WcOp $o }
    Check 'Desktop now matches' ((Test-WcOp (Op 'Desktop' '%ROOT%\NewDesk')).status -eq 'match')
    $note = Invoke-WcFolderFiles (Op 'Desktop' '%ROOT%\Leave') 'leave'
    Check 'leave creates the folder and moves nothing' ((Test-Path "$Tmp\Leave") -and (Test-Path "$Tmp\NewDesk\note.txt"))
} finally {
    Invoke-WcOp ([pscustomobject]@{ action = 'deleteKey'; path = $TestKey })
    if (Test-Path $Tmp) { Remove-Item $Tmp -Recurse -Force }
}

Write-Host ''
Write-Host "Passed: $script:pass  Failed: $script:fail"
if ($script:fail) { exit 1 }
