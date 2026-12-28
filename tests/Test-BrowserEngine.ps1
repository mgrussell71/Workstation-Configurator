# Test-BrowserEngine.ps1 - tests for the Browser tab engine (app\lib\BrowserEngine.ps1).
# Read only: it reads the browsers and default apps of this PC, and checks the defaults file it would write without
# writing it. Nothing on the PC changes.
# Run:  powershell -NoProfile -ExecutionPolicy Bypass -File tests\Test-BrowserEngine.ps1

$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent
. (Join-Path $root 'app\lib\Common.ps1')
. (Join-Path $root 'app\lib\RegistryEngine.ps1')
. (Join-Path $root 'app\lib\PowerEngine.ps1')
. (Join-Path $root 'app\lib\FolderEngine.ps1')
. (Join-Path $root 'app\lib\BrowserEngine.ps1')

$script:fail = 0
$script:pass = 0
function Check([string]$Label, [bool]$Cond, [string]$Detail = '') {
    if ($Cond) { $script:pass++; Write-Host "  PASS  $Label" -ForegroundColor Green }
    else { $script:fail++; Write-Host "  FAIL  $Label  $Detail" -ForegroundColor Red }
}
function Throws([scriptblock]$Block) { try { & $Block | Out-Null; return $false } catch { return $true } }

$policyBefore = Get-WcRegData $script:WcDefaultsPolicyKey $script:WcDefaultsPolicyName
$fileBefore = Test-Path -LiteralPath (Get-WcDefaultsFile)

Write-Host 'Reading this PC'
$tab = Get-WcBrowserTab
Check 'the tab reads browsers, defaults, policy and the managed values' ($null -ne $tab.browsers -and $tab.current.Contains('http') -and $tab.current.Contains('.pdf') -and $null -ne $tab.policy -and $tab.reg.Count -ge 30) ($tab | ConvertTo-Json -Depth 3 -Compress)
foreach ($b in $tab.browsers) {
    Check "$($b.name): kind, and a name for web links" ($b.kind -in 'edge', 'chrome', 'firefox' -and $b.progIds['http'] -match '^[\w.\-]+$')
}
Check 'only Edge, Chrome and Firefox, each once' (@($tab.browsers | ForEach-Object kind | Sort-Object -Unique).Count -eq @($tab.browsers).Count)
Check 'the defaults file lives outside the app, in ProgramData' ($tab.file -like "$env:ProgramData\*")

Write-Host 'The defaults file'
$assoc = @(
    [ordered]@{ id = 'http'; progId = 'ChromeHTML'; app = 'Google Chrome' },
    [ordered]@{ id = '.pdf'; progId = 'ChromePDF'; app = 'A & B <Reader>' }
)
$xml = [xml](ConvertTo-WcDefaultsXml $assoc)
$back = @($xml.DefaultAssociations.Association)
Check 'the file Windows reads has one line per association' ($back.Count -eq 2 -and $back[0].Identifier -eq 'http' -and $back[0].ProgId -eq 'ChromeHTML')
Check 'names with & and < are written safely' ($back[1].ApplicationName -eq 'A & B <Reader>')
$op = [pscustomobject]@{ action = 'defaults'; assoc = $assoc }
$st = Test-WcOp $op
Check 'defaults op: status read' ($st.status -in 'match', 'differs') ($st | ConvertTo-Json -Depth 5 -Compress)
Check 'defaults op signature' ((Get-WcOpSignature $op) -eq 'defaults')
$u = New-WcUndoEntry $op 'unused'
Check 'defaults undo entry holds the policy and file as they are' ($u.type -eq 'defaults' -and $u.policy -eq $(if ($policyBefore) { $policyBefore } else { $null }))
Check 'defaults op: something that is not a link or file type is refused before writing' (Throws { Invoke-WcDefaultsOp ([pscustomobject]@{ assoc = @([ordered]@{ id = '.exe'; progId = 'x'; app = 'x' }) }) })
Check 'defaults op: a bad program name is refused before writing' (Throws { Invoke-WcDefaultsOp ([pscustomobject]@{ assoc = @([ordered]@{ id = 'http'; progId = 'a b;c'; app = 'x' }) }) })

Write-Host 'The start page'
Check 'a web address is accepted' ((Test-WcStartPage 'https://example.com/').ok)
Check 'a missing file is refused' (-not (Test-WcStartPage 'C:\WcNoSuchFolder\Start.html').ok)
$tmp = Join-Path $env:TEMP "wc-start $PID.html"
[IO.File]::WriteAllText($tmp, '<html></html>')
try {
    Check 'a file that is there is accepted, as a path or a file:/// address' ((Test-WcStartPage $tmp).ok -and (Test-WcStartPage ('file:///' + ($tmp -replace '\\', '/' -replace ' ', '%20'))).ok)
} finally { Remove-Item -LiteralPath $tmp -Force }
Check 'a name without a path is refused' (-not (Test-WcStartPage 'start.html').ok)

Check 'nothing changed: policy and file as before' ((Get-WcRegData $script:WcDefaultsPolicyKey $script:WcDefaultsPolicyName) -eq $policyBefore -and (Test-Path -LiteralPath (Get-WcDefaultsFile)) -eq $fileBefore)

Write-Host ''
Write-Host "Passed: $script:pass  Failed: $script:fail"
if ($script:fail) { exit 1 }
