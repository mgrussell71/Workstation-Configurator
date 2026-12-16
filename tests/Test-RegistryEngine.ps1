# Test-RegistryEngine.ps1 - round-trip tests for the registry engine.
# Touches ONLY HKCU\Software\WorkstationConfiguratorTest and removes it afterwards.
# Run:  powershell -NoProfile -ExecutionPolicy Bypass -File tests\Test-RegistryEngine.ps1

$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent
. (Join-Path $root 'app\lib\Common.ps1')
. (Join-Path $root 'app\lib\RegistryEngine.ps1')

$base = 'HKCU\Software\WorkstationConfiguratorTest'
$keysDir = Join-Path ([IO.Path]::GetTempPath()) ('wc-test-' + [Guid]::NewGuid().ToString('N'))
$script:fail = 0
$script:pass = 0

function Check([string]$Label, [bool]$Cond, [string]$Detail = '') {
    if ($Cond) { $script:pass++; Write-Host "  PASS  $Label" -ForegroundColor Green }
    else { $script:fail++; Write-Host "  FAIL  $Label  $Detail" -ForegroundColor Red }
}
function Op($h) { [pscustomobject]$h }
function Cleanup { (Get-WcBaseKey 'HKCU').DeleteSubKeyTree('Software\WorkstationConfiguratorTest', $false) }

Cleanup
try {
    Write-Host 'Path handling'
    Check 'long hive name' ((ConvertTo-WcRegPath 'HKEY_CURRENT_USER\Software\X\') -eq 'HKCU\Software\X')
    Check 'PS drive form' ((ConvertTo-WcRegPath 'HKLM:\SOFTWARE\X') -eq 'HKLM\SOFTWARE\X')
    Check 'provider form' ((ConvertTo-WcRegPath 'Registry::HKEY_USERS\.DEFAULT') -eq 'HKU\.DEFAULT')
    $threw = $false; try { ConvertTo-WcRegPath 'HKXX\Foo' | Out-Null } catch { $threw = $true }
    Check 'unknown hive rejected' $threw
    $threw = $false; try { Invoke-WcOp (Op @{ action = 'deleteKey'; path = 'HKCU\Software' }) } catch { $threw = $true }
    Check 'top-level deleteKey refused' $threw

    $cases = @(
        @{ n = 'Str';     kind = 'String';       data = 'hello "world" \ back' },
        @{ n = '';        kind = 'String';       data = 'default value' },
        @{ n = 'Exp';     kind = 'ExpandString'; data = '%SystemRoot%\system32' },
        @{ n = 'Multi';   kind = 'MultiString';  data = @('one', '', 'three') },
        @{ n = 'Multi1';  kind = 'MultiString';  data = @('only') },
        @{ n = 'DwHi';    kind = 'DWord';        data = 4294967197 },
        @{ n = 'DwZero';  kind = 'DWord';        data = 0 },
        @{ n = 'DwHex';   kind = 'DWord';        data = '0xffffffff' },
        @{ n = 'Qw';      kind = 'QWord';        data = '18446744073709551615' },
        @{ n = 'Bin';     kind = 'Binary';       data = '01,02,ff,00' },
        @{ n = 'BinNone'; kind = 'None';         data = 'aa,bb' }
    )

    Write-Host 'Set / drift / read-back per kind'
    foreach ($c in $cases) {
        $op = Op @{ action = 'set'; path = "$base\Kinds"; name = $c.n; kind = $c.kind; data = $c.data }
        $before = Test-WcOp $op
        Check "$($c.kind) '$($c.n)' missing before" ($before.status -eq 'missing') $before.status
        Invoke-WcOp $op
        $after = Test-WcOp $op
        Check "$($c.kind) '$($c.n)' matches after set" ($after.status -eq 'match') "$($after.status) $($after.message)"
    }
    $st = Get-WcValueState "$base\Kinds" 'Exp'
    Check 'ExpandString stays unexpanded' ($st.Data -eq '%SystemRoot%\system32') $st.Data
    $st = Get-WcValueState "$base\Kinds" 'DwHi'
    Check 'DWord read back unsigned' ($st.Data -eq [uint32]4294967197) "$($st.Data)"
    $st = Get-WcValueState "$base\Kinds" 'Multi1'
    Check 'single-item MultiString stays an array' ($st.Data -is [array] -and $st.Data.Count -eq 1) ($st.Data.GetType().FullName)
    $json = ConvertTo-Json -InputObject (Read-WcKey "$base\Kinds") -Depth 10 -Compress
    Check 'Read-WcKey JSON keeps single-item multi as array' ($json -match '"name":"Multi1","kind":"MultiString","data":\["only"\]') $json

    $drift = Test-WcOp (Op @{ action = 'set'; path = "$base\Kinds"; name = 'DwZero'; kind = 'DWord'; data = 1 })
    Check 'drift detected for different data' ($drift.status -eq 'differs') $drift.status
    $drift = Test-WcOp (Op @{ action = 'set'; path = "$base\Kinds"; name = 'Str'; kind = 'ExpandString'; data = 'hello "world" \ back' })
    Check 'drift detected for different kind' ($drift.status -eq 'differs') $drift.status

    Write-Host 'Undo: value changed, value created, key created'
    Invoke-WcOp (Op @{ action = 'set'; path = "$base\Undo"; name = 'Existing'; kind = 'DWord'; data = 5 })
    $ops = @(
        (Op @{ action = 'set'; path = "$base\Undo"; name = 'Existing'; kind = 'DWord'; data = 9 }),
        (Op @{ action = 'set'; path = "$base\Undo"; name = 'Brand'; kind = 'String'; data = 'new' }),
        (Op @{ action = 'set'; path = "$base\Undo\Fresh\Deep"; name = 'X'; kind = 'String'; data = 'y' }),
        (Op @{ action = 'deleteValue'; path = "$base\Kinds"; name = 'Bin' }),
        (Op @{ action = 'createKey'; path = "$base\Undo\EmptyKey" })
    )
    $entries = @(foreach ($o in $ops) { New-WcUndoEntry $o $keysDir })
    foreach ($o in $ops) { Invoke-WcOp $o }
    $allMatch = @($ops | ForEach-Object { (Test-WcOp $_).status } | Where-Object { $_ -ne 'match' }).Count -eq 0
    Check 'all undo-test ops applied' $allMatch
    [array]::Reverse($entries)
    foreach ($e in $entries) { Restore-WcUndoEntry ([pscustomobject]$e) $keysDir }
    Check 'changed value restored' ((Get-WcValueState "$base\Undo" 'Existing').Data -eq 5)
    Check 'created value removed' (-not (Get-WcValueState "$base\Undo" 'Brand').Exists)
    Check 'created leaf key removed' (-not (Get-WcValueState "$base\Undo\Fresh\Deep" 'X').KeyExists)
    Check 'created parent key removed' ($null -eq (Open-WcKey (Resolve-WcRegPath "$base\Undo\Fresh")))
    # On creates Parent\Leaf, Off deletes Parent: undo must leave neither key behind, and keep keys that hold something else.
    $on = Op @{ action = 'set'; path = "$base\Undo\Parent\Leaf"; name = ''; kind = 'String'; data = '' }
    $off = Op @{ action = 'deleteKey'; path = "$base\Undo\Parent" }
    $u1 = New-WcUndoEntry $on $keysDir; Invoke-WcOp $on
    $u2 = New-WcUndoEntry $off $keysDir; Invoke-WcOp $off; Invoke-WcOp $on
    Restore-WcUndoEntry ([pscustomobject]$u2) $keysDir; Restore-WcUndoEntry ([pscustomobject]$u1) $keysDir
    Check 'on, off, undo leaves no empty parent' ($null -eq (Open-WcKey (Resolve-WcRegPath "$base\Undo\Parent")))
    $u3 = New-WcUndoEntry $on $keysDir; Invoke-WcOp $on
    Invoke-WcOp (Op @{ action = 'set'; path = "$base\Undo\Parent"; name = 'Other'; kind = 'DWord'; data = 1 })
    Restore-WcUndoEntry ([pscustomobject]$u3) $keysDir
    Check 'undo keeps a parent that is in use' ((Get-WcValueState "$base\Undo\Parent" 'Other').Exists -and $null -eq (Open-WcKey (Resolve-WcRegPath "$base\Undo\Parent\Leaf")))
    Check 'deleted value restored' ((Get-WcValueState "$base\Kinds" 'Bin').Data -eq '01,02,ff,00')
    Check 'created empty key removed' ($null -eq (Open-WcKey (Resolve-WcRegPath "$base\Undo\EmptyKey")))

    Write-Host 'Undo: deleteKey via reg export/import'
    Invoke-WcOp (Op @{ action = 'set'; path = "$base\Tree\Child"; name = 'V'; kind = 'MultiString'; data = @('a', 'b') })
    $del = Op @{ action = 'deleteKey'; path = "$base\Tree" }
    $e = New-WcUndoEntry $del $keysDir
    Invoke-WcOp $del
    Check 'key deleted' ((Test-WcOp $del).status -eq 'match')
    Restore-WcUndoEntry ([pscustomobject]$e) $keysDir
    $v = Get-WcValueState "$base\Tree\Child" 'V'
    Check 'deleted key tree restored' ($v.Exists -and ($v.Data -join ',') -eq 'a,b') "$($v.Data)"

    Write-Host 'HKCU redirection mapping'
    $script:WcUserSid = 'S-1-5-21-1-2-3-1001'
    Check 'HKCU -> HKU\sid' ((Resolve-WcRegPath 'HKCU\Software\X').Native -eq 'HKU\S-1-5-21-1-2-3-1001\Software\X')
    Check 'HKCU classes -> HKU\sid_Classes' ((Resolve-WcRegPath 'HKCU\Software\Classes\.txt').Native -eq 'HKU\S-1-5-21-1-2-3-1001_Classes\.txt')
    Check 'display path unchanged' ((Resolve-WcRegPath 'HKCU\Software\X').Display -eq 'HKCU\Software\X')
    $script:WcUserSid = $null

    Write-Host 'Snapshot diff'
    Invoke-WcOp (Op @{ action = 'set'; path = "$base\Snap"; name = 'Keep'; kind = 'DWord'; data = 1 })
    Invoke-WcOp (Op @{ action = 'set'; path = "$base\Snap"; name = 'Change'; kind = 'DWord'; data = 1 })
    Invoke-WcOp (Op @{ action = 'set'; path = "$base\Snap\Gone\Sub"; name = 'Z'; kind = 'String'; data = 'z' })
    Invoke-WcOp (Op @{ action = 'set'; path = "$base\Snap\Noise"; name = 'N'; kind = 'DWord'; data = 1 })
    $s1 = New-WcSnapshot @("$base\Snap") @("$base\Snap\Noise")
    Invoke-WcOp (Op @{ action = 'set'; path = "$base\Snap"; name = 'Change'; kind = 'DWord'; data = 2 })
    Invoke-WcOp (Op @{ action = 'set'; path = "$base\Snap\New\Deep"; name = 'A'; kind = 'String'; data = 'a' })
    Invoke-WcOp (Op @{ action = 'createKey'; path = "$base\Snap\EmptyNew" })
    Invoke-WcOp (Op @{ action = 'deleteKey'; path = "$base\Snap\Gone" })
    Invoke-WcOp (Op @{ action = 'set'; path = "$base\Snap\Noise"; name = 'N'; kind = 'DWord'; data = 2 })
    $s2 = New-WcSnapshot @("$base\Snap") @("$base\Snap\Noise")
    $d = @([WcSnap.Snapshot]::Diff($s1, $s2))
    $summary = ($d | ForEach-Object { "$($_.Type):$($_.Path.Substring($base.Length))|$($_.Name)" }) -join '; '
    Write-Host "    $summary"
    Check 'changed value found' (@($d | Where-Object { $_.Type -eq 'changed' -and $_.Name -eq 'Change' -and $_.Data -eq '2' -and $_.OldData -eq '1' }).Count -eq 1)
    Check 'added value found' (@($d | Where-Object { $_.Type -eq 'added' -and $_.Name -eq 'A' }).Count -eq 1)
    Check 'implicit keyAdded collapsed' (@($d | Where-Object { $_.Type -eq 'keyAdded' -and $_.Path -like '*\New*' }).Count -eq 0)
    Check 'empty new key reported' (@($d | Where-Object { $_.Type -eq 'keyAdded' -and $_.Path -like '*\EmptyNew' }).Count -eq 1)
    Check 'removed tree collapsed to one keyRemoved' (@($d | Where-Object { $_.Path -like '*\Gone*' }).Count -eq 1 -and @($d | Where-Object { $_.Type -eq 'keyRemoved' -and $_.Path -like '*\Gone' }).Count -eq 1)
    Check 'excluded key ignored' (@($d | Where-Object { $_.Path -like '*\Noise*' }).Count -eq 0)
    Check 'unchanged value ignored' (@($d | Where-Object { $_.Name -eq 'Keep' }).Count -eq 0)
}
finally {
    Cleanup
    if (Test-Path $keysDir) { Remove-Item $keysDir -Recurse -Force }
}

Write-Host ''
Write-Host "Passed: $script:pass  Failed: $script:fail"
if ($script:fail) { exit 1 }
