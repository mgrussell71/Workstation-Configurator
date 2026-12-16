# Test-PathEngine.ps1 - tests for PathEngine.ps1 (adding folders to PATH).
# Uses a scratch registry key (HKCU\Software\WcTest-Path) in place of the real PATH values and temp folders
# under %TEMP%, so the PATH of this PC is never touched.
# Run: powershell -NoProfile -ExecutionPolicy Bypass -File tests\Test-PathEngine.ps1

$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent
. (Join-Path $root 'app\lib\Common.ps1')
. (Join-Path $root 'app\lib\RegistryEngine.ps1')
. (Join-Path $root 'app\lib\FolderEngine.ps1')
. (Join-Path $root 'app\lib\PathEngine.ps1')

$script:fail = 0
$script:pass = 0
function Check([string]$Label, [bool]$Cond, [string]$Detail = '') {
    if ($Cond) { $script:pass++; Write-Host "  PASS  $Label" -ForegroundColor Green }
    else { $script:fail++; Write-Host "  FAIL  $Label  $Detail" -ForegroundColor Red }
}
function Op([string]$Mode, [string]$Dir, [string]$Scope = 'user') { return [pscustomobject]@{ action = 'path'; mode = $Mode; scope = $Scope; dir = $Dir } }
function Item([string]$Id) { return [pscustomobject]@{ id = $Id; name = "Item $Id" } }
function SetPath([string]$Text, [string]$Kind = 'ExpandString', [string]$Scope = 'user') {
    Invoke-WcOp ([pscustomobject]@{ action = 'set'; path = $script:WcPathKeys[$Scope]; name = 'Path'; kind = $Kind; data = $Text })
}
function GetPath([string]$Scope = 'user') { return (Get-WcPathValue $Scope).Text }
function Fails([scriptblock]$Code) { try { & $Code | Out-Null; return '' } catch { return $_.Exception.Message } }

$TestKey = 'HKCU\Software\WcTest-Path'
$script:WcPathKeys = @{ user = "$TestKey\User"; machine = "$TestKey\Machine" }
$Tmp = Join-Path ([IO.Path]::GetTempPath()) ('WcPathTest-' + [Guid]::NewGuid().ToString('N').Substring(0, 8))
$prof = Get-WcUserProfileDir
$A = "$Tmp\Tool A"; $B = "$Tmp\ToolB"; $C = "$Tmp\ToolC"

try {
    Invoke-WcOp ([pscustomobject]@{ action = 'deleteKey'; path = $TestKey })
    New-Item -ItemType Directory -Path $A, $B, $C | Out-Null
    Set-Content "$A\wctool.exe" 'x'; Set-Content "$A\other.txt" 'x'; Set-Content "$B\wctool.cmd" 'x'

    Write-Host 'Paths'
    Check 'quotes and trailing backslash are dropped' ((Resolve-WcPathDir "`"$A\`"") -eq $A)
    Check 'LOCALAPPDATA is the signed-in user''s' ((Resolve-WcPathDir '%LOCALAPPDATA%\x') -eq "$prof\AppData\Local\x")
    Check 'a drive root keeps its backslash' ((Resolve-WcPathDir 'C:\') -eq 'C:\')
    foreach ($bad in @('', 'relative\x', 'C:\a;b', '%NOT_A_VAR%\x')) { Check "refuses '$bad'" ([bool](Fails { Resolve-WcPathDir $bad })) }
    Check 'profile folders are saved as a template' ((ConvertTo-WcPathTemplate "$prof\zz-tools") -eq '%USERPROFILE%\zz-tools')
    Check 'other folders are saved as they are' ((ConvertTo-WcPathTemplate 'C:\Tools') -eq 'C:\Tools')

    Write-Host 'Add, then remove: the old text comes back exactly'
    $cases = @(
        @{ t = 'C:\One;%SystemRoot%\Two'; k = 'ExpandString'; w = "C:\One;%SystemRoot%\Two;$A" },
        @{ t = 'C:\One;C:\Two;'; k = 'ExpandString'; w = "C:\One;C:\Two;$A" },
        @{ t = 'C:\One;;"C:\T wo\";;'; k = 'ExpandString'; w = "C:\One;;`"C:\T wo\`";;$A" },
        @{ t = 'C:\One'; k = 'String'; w = "C:\One;$A" },
        @{ t = ''; k = 'ExpandString'; w = $A },
        @{ t = ';'; k = 'ExpandString'; w = ";$A" }
    )
    foreach ($case in $cases) {
        SetPath $case.t $case.k
        $undo = New-Object System.Collections.Generic.List[object]
        [void](Invoke-WcPathOp (Op 'add' $A) (Item 'a') $undo)
        Check "add to '$($case.t)' ($($case.k))" ((GetPath) -ceq $case.w -and (Get-WcPathValue 'user').Kind -eq $case.k -and $undo.Count -eq 1) (GetPath)
        [void](Invoke-WcPathOp (Op 'remove' $A) (Item 'a') $undo)
        Check '  Off restores it' ((GetPath) -ceq $case.t -and (Get-WcPathValue 'user').Kind -eq $case.k -and $undo.Count -eq 0) (GetPath)
    }
    Invoke-WcOp ([pscustomobject]@{ action = 'deleteKey'; path = $TestKey })
    $undo = New-Object System.Collections.Generic.List[object]
    [void](Invoke-WcPathOp (Op 'add' $A) (Item 'a') $undo)
    Check 'no PATH value yet: created as expandable text' ((GetPath) -eq $A -and (Get-WcPathValue 'user').Kind -eq 'ExpandString')
    Restore-WcUndoEntry $undo[0] $Tmp
    Check '  Undo removes the value again' (-not (Get-WcPathValue 'user').Exists)

    Write-Host 'Only its own entries'
    SetPath 'C:\One'
    $undo = New-Object System.Collections.Generic.List[object]
    [void](Invoke-WcPathOp (Op 'add' $A) (Item 'a') $undo)
    [void](Invoke-WcPathOp (Op 'add' $B) (Item 'b') $undo)
    SetPath ((GetPath) + ';C:\Installer')
    $undo = New-Object System.Collections.Generic.List[object] (, [object[]]@((ConvertTo-Json -InputObject $undo.ToArray() -Depth 5 | ConvertFrom-Json) | ForEach-Object { $_ }))
    Restore-WcUndoEntry ($undo | Where-Object { $_.itemId -eq 'a' }) $Tmp
    Check 'undo of one item keeps the others and later changes' ((GetPath) -eq "C:\One;$B;C:\Installer") (GetPath)
    $n = $undo.Count
    $note = Invoke-WcPathOp (Op 'add' $B) (Item 'x') $undo
    Check 'adding a folder that is there changes nothing' ((GetPath) -eq "C:\One;$B;C:\Installer" -and $undo.Count -eq $n -and $note -match 'nothing changed') $note
    $msg = Fails { Invoke-WcPathOp (Op 'remove' 'C:\One') (Item 'x') $undo }
    Check 'Off refuses an entry the app did not add' ($msg -match 'did not add' -and (GetPath) -match '^C:\\One;') $msg
    SetPath 'C:\One'
    $note = Invoke-WcPathOp (Op 'remove' $B) (Item 'b') $undo
    Check 'Off when the entry was removed by hand' ((GetPath) -eq 'C:\One' -and $note -match 'already gone') $note
    $msg = Fails { Invoke-WcPathOp (Op 'add' "$Tmp\Missing") (Item 'm') $undo }
    Check 'a missing folder is not added' ($msg -match 'not found' -and (GetPath) -eq 'C:\One') $msg
    SetPath ('C:\' + ('x' * 8180))
    $msg = Fails { Invoke-WcPathOp (Op 'add' $A) (Item 'a') $undo }
    Check 'a PATH that would be too long is refused' ($msg -match 'characters long' -and (GetPath).Length -eq 8183) $msg
    Invoke-WcOp ([pscustomobject]@{ action = 'set'; path = $script:WcPathKeys.user; name = 'Path'; kind = 'DWord'; data = 1 })
    Check 'a PATH that is not text is refused' ([bool](Fails { Invoke-WcPathOp (Op 'add' $A) (Item 'a') $undo }))

    Write-Host 'Status'
    SetPath ("C:\One;`"" + $A.ToUpper() + "\`"")
    SetPath "%SystemRoot%;$B" 'ExpandString' 'machine'
    Check 'found whatever the case, quotes and trailing backslash' ((Test-WcOp (Op 'add' $A)).status -eq 'match')
    Check 'and then Off does not match' ((Test-WcOp (Op 'remove' $A)).status -eq 'differs')
    Check 'variables in PATH are expanded to compare' ((Test-WcOp (Op 'add' $env:SystemRoot 'machine')).status -eq 'match')
    Check 'a folder in System counts for the user' ((Test-WcOp (Op 'add' $B)).status -eq 'match')
    Check 'a folder in User does not count for System' ((Test-WcOp (Op 'add' $A 'machine')).status -eq 'missing')

    Write-Host 'Checks before adding'
    SetPath 'C:\One'; SetPath "%SystemRoot%;$B" 'ExpandString' 'machine'
    $p = Get-WcPathPlan "`"$A\wctool.exe`"" 'user'
    Check 'a program means the folder it is in' ($p.dir -eq $A -and $p.program -eq 'wctool.exe' -and -not $p.error) "$($p.error)"
    Check 'same command name earlier in PATH is reported' (@($p.conflicts).Count -eq 1 -and $p.conflicts[0].other -eq "$B\wctool.cmd" -and $p.conflicts[0].wins -eq 'other')
    SetPath "C:\One;$B"; SetPath '%SystemRoot%' 'ExpandString' 'machine'
    $p = Get-WcPathPlan $A 'machine'
    Check 'adding to System takes over from User' (@($p.conflicts).Count -eq 1 -and $p.conflicts[0].wins -eq 'new')
    Check 'System warns when others can write to the folder' (@($p.warnings | Where-Object { $_ -match 'other than administrators' }).Count -eq 1) ($p.warnings -join ' | ')
    Check 'Windows folder: only Windows and administrators can write' (-not @(Get-WcFolderWriters "$env:SystemRoot\System32").Count) ((Get-WcFolderWriters "$env:SystemRoot\System32") -join ',')
    Check 'already there is reported' ((Get-WcPathPlan $B 'user').already -eq 'user')
    Check 'missing folder is reported' ((Get-WcPathPlan "$Tmp\Missing" 'user').error -match 'not found')
    Check 'a folder with no programs warns' (@((Get-WcPathPlan $C 'user').warnings | Where-Object { $_ -match 'no programs' }).Count -eq 1)

    Write-Host 'List'
    SetPath "$B;%SystemRoot%\;;$Tmp\Gone"; SetPath '%SystemRoot%' 'ExpandString' 'machine'
    $undo = New-Object System.Collections.Generic.List[object]
    [void](Invoke-WcPathOp (Op 'add' $A) (Item 'a') $undo)
    $i = Get-WcPathInfo $undo
    $u = @($i.user.entries)
    Check 'all entries listed in order' ($u.Count -eq 5 -and $u[0].raw -eq $B -and $u[4].raw -eq $A) "$($u.Count)"
    Check 'duplicate of System flagged' ($u[1].duplicateOf -eq 'System PATH')
    Check 'missing folder flagged' (-not $u[3].exists -and $u[0].exists)
    Check 'own entry marked' ($u[4].itemId -eq 'a' -and -not $u[0].itemId)
} finally {
    Invoke-WcOp ([pscustomobject]@{ action = 'deleteKey'; path = $TestKey })
    if (Test-Path $Tmp) { Remove-Item $Tmp -Recurse -Force }
}

Write-Host ''
Write-Host "Passed: $script:pass  Failed: $script:fail"
if ($script:fail) { exit 1 }
