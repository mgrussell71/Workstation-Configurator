# Test-PowerEngine.ps1 - tests for the power plan engine.
# Reads several power settings. The write test changes "System unattended sleep timeout" (AC only) in the
# active plan by one second and puts the original value back, also if a test fails.
# Run:  powershell -NoProfile -ExecutionPolicy Bypass -File tests\Test-PowerEngine.ps1

$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent
. (Join-Path $root 'app\lib\Common.ps1')
. (Join-Path $root 'app\lib\RegistryEngine.ps1')
. (Join-Path $root 'app\lib\PowerEngine.ps1')

$script:fail = 0
$script:pass = 0
function Check([string]$Label, [bool]$Cond, [string]$Detail = '') {
    if ($Cond) { $script:pass++; Write-Host "  PASS  $Label" -ForegroundColor Green }
    else { $script:fail++; Write-Host "  FAIL  $Label  $Detail" -ForegroundColor Red }
}
function Throws([scriptblock]$Block) { try { & $Block | Out-Null; return $false } catch { return $true } }

$SUB = '238c9fa8-0aad-41ed-83f4-97be242c8f20'
$SET = '7bc4a2f9-d8fc-4469-b07b-33eb785aaca0'

Write-Host 'Lookup'
Check 'alias -> guid (hidden setting)' ((ConvertTo-WcPowerGuid 'unattendsleep') -eq $SET)
Check 'braced guid accepted' ((ConvertTo-WcPowerGuid "{$($SET.ToUpper())}") -eq $SET)
$f = Find-WcPowerSetting 'powercfg /setdcvalueindex SCHEME_CURRENT SUB_SLEEP UNATTENDSLEEP 300'
Check 'powercfg command parsed' ($f.Subgroup -eq $SUB -and $f.Setting -eq $SET -and $f.Value -eq '300')
$f = Find-WcPowerSetting "HKEY_LOCAL_MACHINE\SYSTEM\CurrentControlSet\Control\Power\PowerSettings\$SUB\$SET"
Check 'registry path parsed' ($f.Subgroup -eq $SUB -and $f.Setting -eq $SET)
$f = Find-WcPowerSetting $SET
Check 'subgroup found from setting alone' ($f.Subgroup -eq $SUB)
Check 'unknown setting rejected' (Throws { Find-WcPowerSetting '7bc499c7-dda4-4e9b-8b2c-72c7dd8f5ba7' })
Check 'subgroup alone rejected' (Throws { Find-WcPowerSetting 'SUB_SLEEP' })
Check 'garbage rejected' (Throws { Find-WcPowerSetting 'hello world' })

$i = Get-WcPowerInfo 'SUB_SLEEP' 'UNATTENDSLEEP'
Check 'names resolved' ($i.settingName -eq 'System unattended sleep timeout' -and $i.subgroupName -eq 'Sleep') "$($i.subgroupName) / $($i.settingName)"
Check 'range + units' ($i.units -eq 'Seconds' -and $i.min -eq 0 -and $i.max -eq 4294967295)
Check 'current values read' ($i.ac -is [uint32] -and $i.dc -is [uint32])
$lid = Get-WcPowerInfo $null 'LIDACTION'
Check 'choices listed' (@($lid.choices).Count -ge 4 -and $lid.choices[1].name -eq 'Sleep') "$(@($lid.choices).Count)"

Write-Host 'Validation'
Check 'choice index out of range rejected' (Throws { Assert-WcPowerValue $lid 9 'AC' })
Check 'choice index in range accepted' (-not (Throws { Assert-WcPowerValue $lid 0 'AC' }))
Check 'op with no values rejected' (Throws { Invoke-WcOp ([pscustomobject]@{ action = 'power'; subgroup = 'SUB_SLEEP'; setting = 'UNATTENDSLEEP' }) })

Write-Host 'Apply, drift and undo (active plan, AC only)'
$orig = $i.ac
$scheme = [Guid]$i.scheme
try {
    $op = [pscustomobject]@{ action = 'power'; subgroup = 'SUB_SLEEP'; setting = 'UNATTENDSLEEP'; ac = ($orig + 1); dc = $null }
    Check 'signature' ((Get-WcOpSignature $op) -eq "p|$SUB|$SET")
    Check 'differs before apply' ((Test-WcOp $op).status -eq 'differs')
    $undo = [pscustomobject](New-WcUndoEntry $op 'unused')
    Check 'undo captured old values' ($undo.type -eq 'power' -and $undo.ac -eq $orig -and $undo.dc -eq $i.dc)
    Invoke-WcOp $op
    Check 'matches after apply' ((Test-WcOp $op).status -eq 'match')
    Check 'DC left alone' ((Get-WcPowerInfo $SUB $SET).dc -eq $i.dc)
    Restore-WcUndoEntry $undo 'unused'
    $after = Get-WcPowerInfo $SUB $SET
    Check 'undo restored AC' ($after.ac -eq $orig) "$($after.ac)"
} finally {
    [WcPower.Api]::Write($scheme, [Guid]$SUB, [Guid]$SET, $true, [uint32]$orig)
    [WcPower.Api]::SetActiveScheme($scheme)
}

# Hibernation: read only. Turning it on and off is tested in a virtual machine, not on your PC.
$h = Get-WcHibernation
$there = [IO.Directory]::GetFiles("$env:SystemDrive\", "hiberfil.sys").Count -eq 1
Check 'hibernation state agrees with its file' ($h.on -eq $there) "on=$($h.on) file=$there"
$same = [pscustomobject]@{ action = 'hibernate'; on = $h.on }; $other = [pscustomobject]@{ action = 'hibernate'; on = -not $h.on }
Check 'hibernate op: match and differs' ((Test-WcOp $same).status -eq 'match' -and (Test-WcOp $other).status -eq 'differs')
Invoke-WcOp $same
$u = New-WcUndoEntry $same 'unused'
Check 'hibernate undo entry holds the state' ($u.type -eq 'hibernate' -and $u.on -eq $h.on -and $u.sig -eq (Get-WcOpSignature $other))
Check 'nothing changed' ((Get-WcHibernation).on -eq $h.on)

Write-Host ''
Write-Host "Passed: $script:pass  Failed: $script:fail"
if ($script:fail) { exit 1 }
