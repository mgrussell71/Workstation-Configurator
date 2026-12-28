# Test-ServerApi.ps1 - smoke test of the HTTP API against a running Server.ps1.
# Uses only HKCU\Software\WorkstationConfiguratorTest. Start the server first, e.g.:
#   powershell -File app\Server.ps1 -Port 18765 -Token testtoken123 -ConfigDir $env:TEMP\wc-config -TestFolderKey HKCU\Software\WorkstationConfiguratorTest\Folders
param([int]$Port = 18765, [string]$Token = 'testtoken123')

$ErrorActionPreference = 'Stop'
[System.Net.WebRequest]::DefaultWebProxy = $null   # never send localhost calls through a system proxy
$base = "http://localhost:$Port"
$h = @{ 'X-Token' = $Token }
$script:fail = 0; $script:pass = 0
function Check([string]$Label, [bool]$Cond, [string]$Detail = '') {
    if ($Cond) { $script:pass++; Write-Host "  PASS  $Label" -ForegroundColor Green }
    else { $script:fail++; Write-Host "  FAIL  $Label  $Detail" -ForegroundColor Red }
}
function Api($Method, $Path, $Body) {
    $p = @{ Method = $Method; Uri = "$base$Path"; Headers = $h; ContentType = 'application/json' }
    if ($null -ne $Body) { $p.Body = if ($Body -is [string]) { $Body } else { ConvertTo-Json -InputObject $Body -Depth 20 } }
    Invoke-RestMethod @p
}

$k = 'HKCU\Software\WorkstationConfiguratorTest\Api'
$item = [ordered]@{
    id = 'itm-test1'; type = 'registry'; name = 'API test'; requires = 'explorer'
    ops = @(
        [ordered]@{ action = 'set'; path = $k; name = 'D'; kind = 'DWord'; data = 1 },
        [ordered]@{ action = 'set'; path = $k; name = 'M'; kind = 'MultiString'; data = @('x') }
    )
}
try {
    $null = Api POST '/api/update/settings' @{ auto = $false }
    Check 'automatic update checks can be turned off' ((Api GET '/api/update/settings').auto -eq $false)
    $null = Api POST '/api/update/settings' @{ auto = $true }
    Check '...and on again' ((Api GET '/api/update/settings').auto -eq $true)
    Check 'the settings that come with the app can be read' (@((Api GET '/api/starter').items).Count -gt 50)
    $unauth = $null
    try { Invoke-RestMethod "$base/api/info" | Out-Null } catch { $unauth = $_.Exception.Response.StatusCode.value__ }
    Check 'API rejects missing token' ($unauth -eq 401) "$unauth"
    $page = Invoke-WebRequest "$base/" -UseBasicParsing
    Check 'UI served without token' ($page.StatusCode -eq 200)
    $trav = $null
    try { Invoke-WebRequest "$base/..%2f..%2fServer.ps1" -UseBasicParsing | Out-Null } catch { $trav = $_.Exception.Response.StatusCode.value__ }
    Check 'path traversal blocked' ($trav -in 400, 403, 404) "$trav"

    $info = Api GET '/api/info'
    Check 'info has machineId' ([bool]$info.machineId) ($info | ConvertTo-Json -Compress)
    Check 'info says whether the library was just made' ($info.newLibrary -is [bool]) ($info | ConvertTo-Json -Compress)

    $cfg = '{"schemaVersion":1,"items":[],"profiles":[],"note":"caf' + [char]92 + 'u00e9 ' + [char]0x00E9 + '"}'   # a JSON escape plus a real e-acute
    Invoke-WebRequest "$base/api/config" -Method PUT -Headers $h -ContentType 'application/json; charset=utf-8' -Body ([Text.Encoding]::UTF8.GetBytes($cfg)) -UseBasicParsing | Out-Null
    $back = Invoke-WebRequest "$base/api/config" -Headers $h -UseBasicParsing
    Check 'config round-trips verbatim' ([Text.Encoding]::UTF8.GetString($back.RawContentStream.ToArray()) -eq $cfg)
    $bad = $null
    try { Api PUT '/api/config' '{not json' | Out-Null } catch { $bad = $_.Exception.Response.StatusCode.value__ }
    Check 'invalid config rejected' ($bad -eq 500)

    $null = Api POST '/api/config/backup'
    $bk = Api POST '/api/config/backup'
    Check 'library copy made before an import' ((Split-Path $bk.file -Leaf) -match '^config-\d{8}-\d{6}-\d{3}\.json$' -and [IO.File]::ReadAllText($bk.file, [Text.Encoding]::UTF8) -eq $cfg) "$($bk.file)"
    1..11 | ForEach-Object { $null = Api POST '/api/config/backup' }
    Check 'only the 10 newest copies are kept' (@(Get-ChildItem (Split-Path $bk.file) -Filter 'config-*.json').Count -eq 10)

    # Daily backups: before the first change of a day, the library as it was goes to config\backups (7 kept).
    $bdir = (Api GET '/api/config/backups').dir
    if (Test-Path $bdir) { Remove-Item $bdir -Recurse -Force }
    $today = Join-Path $bdir ('config-{0}.json' -f (Get-Date -Format 'yyyy-MM-dd'))
    $cfg2 = '{"schemaVersion":1,"items":[],"profiles":[],"note":"second"}'
    $null = Api PUT '/api/config' $cfg2
    Check 'daily backup keeps the library as it was before the change' ((Test-Path $today) -and [IO.File]::ReadAllText($today, [Text.Encoding]::UTF8) -eq $cfg) "$today"
    $null = Api PUT '/api/config' $cfg2
    Check 'only one daily backup a day' (@(Get-ChildItem $bdir).Count -eq 1 -and [IO.File]::ReadAllText($today, [Text.Encoding]::UTF8) -eq $cfg)
    Remove-Item $today
    1..9 | ForEach-Object { Set-Content (Join-Path $bdir ('config-2000-01-{0:D2}.json' -f $_)) '{}' }
    $null = Api PUT '/api/config' $cfg2
    $left = @(Get-ChildItem $bdir | ForEach-Object Name | Sort-Object)
    Check 'only the 7 newest daily backups are kept' ($left.Count -eq 7 -and $left[0] -eq 'config-2000-01-04.json' -and (Test-Path $today)) ($left -join ', ')
    $bl = Api GET '/api/config/backups'
    Check 'backups are listed newest first' ($bl.keep -eq 7 -and $bl.files.Count -eq 7 -and $bl.files[0].day -eq (Get-Date -Format 'yyyy-MM-dd')) ($bl | ConvertTo-Json -Depth 4 -Compress)
    $bt = Invoke-WebRequest "$base/api/config/backups/file?name=$(Split-Path $today -Leaf)" -Headers $h -UseBasicParsing
    Check 'a backup can be opened' ([Text.Encoding]::UTF8.GetString($bt.RawContentStream.ToArray()) -eq $cfg2)
    $bad = $null
    try { Api GET '/api/config/backups/file?name=..%5Cconfig.json' | Out-Null } catch { $bad = $_.Exception.Response.StatusCode.value__ }
    Check 'only backup files can be opened' ($bad -eq 500)

    $s = Api POST '/api/status' @{ items = @($item) }
    Check 'status notApplied before' ($s.results[0].status -eq 'notApplied') ($s | ConvertTo-Json -Depth 9 -Compress)
    $a = Api POST '/api/apply' @{ items = @($item) }
    Check 'apply ok' ($a.results[0].ok) ($a | ConvertTo-Json -Depth 9 -Compress)
    Check 'apply returns applied status' ($a.results[0].status.status -eq 'applied')
    Check 'apply reports requires' ($a.requires -eq 'explorer')
    $u = Api GET '/api/undo'
    Check 'undo summary lists item' (@($u.itemIds) -contains 'itm-test1')
    $r = Api POST '/api/reg/read' @{ path = $k }
    $m = $r.values | Where-Object { $_.name -eq 'M' }
    Check 'reg read single multi as array' ($m.data -is [array]) ($r | ConvertTo-Json -Depth 9 -Compress)
    $un = Api POST '/api/undo' @{ ids = @('itm-test1'); items = @($item) }
    Check 'undo ok' ($un.results[0].ok -and $un.results[0].restored -eq 2) ($un | ConvertTo-Json -Depth 9 -Compress)
    Check 'status notApplied after undo' ($un.results[0].status.status -eq 'notApplied')
    $r = Api POST '/api/reg/read' @{ path = $k }
    Check 'undo removed created key' (-not $r.exists)

    $t = Api POST '/api/snapshot/take' @{ roots = @('HKCU\Software\WorkstationConfiguratorTest'); excludes = @() }
    Check 'snapshot taken' ($null -ne $t.keys)
    $null = Api POST '/api/apply' @{ items = @($item) }
    $d = Api POST '/api/snapshot/diff' @{}
    Check 'diff sees applied values' (@($d.changes | Where-Object { $_.type -eq 'added' }).Count -eq 2) ($d | ConvertTo-Json -Depth 9 -Compress)
    $dm = $d.changes | Where-Object { $_.name -eq 'M' }
    Check 'diff carries structured current data' ($dm.current.kind -eq 'MultiString' -and $dm.current.data -is [array])
    $null = Api POST '/api/undo' @{ ids = @('itm-test1'); items = @($item) }

    # Two items on one value (Search on the taskbar): undone in the order of the summary, the original value stays.
    $sk = 'HKCU\Software\WorkstationConfiguratorTest\Shared'
    $mk = { param($id, $n) @{ id = $id; type = 'registry'; name = $id; ops = @(@{ action = 'set'; path = $sk; name = 'Mode'; kind = 'DWord'; data = $n }); offOps = @(@{ action = 'set'; path = $sk; name = 'Mode'; kind = 'DWord'; data = 2 }) } }
    foreach ($pair in @(@('zz', 'aa'), @('aa', 'zz'))) {
        $null = New-Item "Registry::HKEY_CURRENT_USER\Software\WorkstationConfiguratorTest\Shared" -Force
        Set-ItemProperty 'HKCU:\Software\WorkstationConfiguratorTest\Shared' Mode 7 -Type DWord
        $one = & $mk $pair[0] 0; $two = & $mk $pair[1] 1
        foreach ($i in $one, $two, $one) { $null = Api POST '/api/apply' @{ items = @($i) } }
        $ids = @((Api GET '/api/undo').itemIds | Where-Object { $pair -contains $_ })
        $null = Api POST '/api/undo' @{ ids = $ids; items = @($one, $two) }
        $left = (Get-ItemProperty 'HKCU:\Software\WorkstationConfiguratorTest\Shared').Mode
        Check "two items on one value: undo puts the original back ($($pair[0]) first)" ($ids.Count -eq 2 -and $left -eq 7) "ids $($ids -join ','), value $left"
    }
    Remove-Item 'HKCU:\Software\WorkstationConfiguratorTest\Shared' -Recurse

    # Toggle: ops = On, offOps = Off.
    $tk = 'HKCU\Software\WorkstationConfiguratorTest\Toggle'
    $titem = [ordered]@{ id = 'itm-testtg'; type = 'registry'; name = 'API toggle test'; requires = 'none'
        ops = @([ordered]@{ action = 'set'; path = $tk; name = 'T'; kind = 'DWord'; data = 1 })
        offOps = @([ordered]@{ action = 'set'; path = $tk; name = 'T'; kind = 'DWord'; data = 0 }) }
    $ts = Api POST '/api/status' @{ items = @($titem) }
    Check 'toggle state custom before' ($ts.results[0].state -eq 'custom' -and $ts.results[0].offStatus -eq 'notApplied') ($ts | ConvertTo-Json -Depth 9 -Compress)
    $titem.applyState = 'off'
    $ta = Api POST '/api/apply' @{ items = @($titem) }
    Check 'toggle apply Off' ($ta.results[0].ok -and $ta.results[0].status.state -eq 'off') ($ta | ConvertTo-Json -Depth 9 -Compress)
    $titem.applyState = 'on'
    $ta = Api POST '/api/apply' @{ items = @($titem) }
    Check 'toggle apply On' ($ta.results[0].ok -and $ta.results[0].status.state -eq 'on') ($ta | ConvertTo-Json -Depth 9 -Compress)
    $tu = Api POST '/api/undo' @{ ids = @('itm-testtg'); items = @($titem) }
    Check 'toggle undo restores original' ($tu.results[0].ok -and $tu.results[0].status.state -eq 'custom') ($tu | ConvertTo-Json -Depth 9 -Compress)
    $nitem = [ordered]@{ id = 'itm-testno'; type = 'registry'; name = 'API no-off test'; applyState = 'off'
        ops = @([ordered]@{ action = 'set'; path = $tk; name = 'N'; kind = 'DWord'; data = 1 }) }
    $na = Api POST '/api/apply' @{ items = @($nitem) }
    Check 'Off refused without offOps' (-not $na.results[0].ok) ($na | ConvertTo-Json -Depth 9 -Compress)

    # needs: an item is not changed when the item it needs failed earlier in the same apply.
    $nk = 'HKCU\Software\WorkstationConfiguratorTest\Needs'
    $nA = [ordered]@{ id = 'itm-needa'; type = 'nosuchtype'; name = 'API needs A'; ops = @() }
    $nB = [ordered]@{ id = 'itm-needb'; type = 'registry'; name = 'API needs B'; needs = 'itm-needa'
        ops = @([ordered]@{ action = 'set'; path = $nk; name = 'B'; kind = 'DWord'; data = 1 }) }
    $nC = [ordered]@{ id = 'itm-needc'; type = 'registry'; name = 'API needs C'
        ops = @([ordered]@{ action = 'set'; path = $nk; name = 'C'; kind = 'DWord'; data = 1 }) }
    $nr = Api POST '/api/apply' @{ items = @($nA, $nB, $nC) }
    $nv = (Api POST '/api/reg/read' @{ path = $nk }).values
    Check 'an item whose needed item failed is not changed' (-not $nr.results[1].ok -and "$($nr.results[1].errors)" -match 'API needs A' -and -not ($nv | Where-Object { $_.name -eq 'B' })) ($nr | ConvertTo-Json -Depth 9 -Compress)
    Check '...and the others still are' ($nr.results[2].ok -and ($nv | Where-Object { $_.name -eq 'C' })) ($nr | ConvertTo-Json -Depth 9 -Compress)
    $null = Api POST '/api/undo' @{ ids = @('itm-needc'); items = @() }

    # The Power tab reads this PC (it changes nothing).
    $pt = Api GET '/api/power/tab'
    Check 'power tab reads plans and settings' (@($pt.plans).Count -ge 1 -and $pt.active -and $pt.settings.STANDBYIDLE.exists -and $null -ne $pt.caps -and $null -ne $pt.hibernation -and $pt.powerMode.ac) ($pt | ConvertTo-Json -Depth 3 -Compress)
    $bt = Api GET '/api/browser/tab'
    Check 'browser tab reads browsers, defaults and policies' ($null -ne $bt.current.http -and $null -ne $bt.policy -and $null -ne $bt.reg) ($bt | ConvertTo-Json -Depth 3 -Compress)
    Check 'start page check: a web address is fine, a missing file is not' ((Api POST '/api/browser/check' @{ page = 'https://example.com' }).ok -and -not (Api POST '/api/browser/check' @{ page = 'C:\WcNoSuchFolder\x.html' }).ok)
    $pt2 = Api GET "/api/power/tab?scheme=$($pt.active)"
    Check 'power tab reads a chosen plan' ($pt2.scheme -eq $pt.active -and $pt2.settings.VIDEOIDLE.ac -eq $pt.settings.VIDEOIDLE.ac) ($pt2 | ConvertTo-Json -Depth 3 -Compress)

    $pw = Api POST '/api/power/lookup' @{ query = 'SUB_SLEEP UNATTENDSLEEP' }
    Check 'power lookup' ($pw.settingName -eq 'System unattended sleep timeout' -and $null -ne $pw.ac) ($pw | ConvertTo-Json -Compress)
    $pbad = $null
    try { Api POST '/api/power/lookup' @{ query = '7bc499c7-dda4-4e9b-8b2c-72c7dd8f5ba7' } | Out-Null } catch { $pbad = $_.Exception.Response.StatusCode.value__ }
    Check 'power lookup rejects unknown GUID' ($pbad -eq 500)
    # Same value as now, so applying changes nothing; undo then writes the same value back.
    $pitem = [ordered]@{ id = 'itm-testpw'; type = 'power'; name = 'API power test'; requires = 'none'
        ops = @([ordered]@{ action = 'power'; subgroup = 'SUB_SLEEP'; setting = 'UNATTENDSLEEP'; ac = $pw.ac; dc = $null }) }
    $ps = Api POST '/api/status' @{ items = @($pitem) }
    Check 'power status matches current value' ($ps.results[0].status -eq 'applied') ($ps | ConvertTo-Json -Depth 9 -Compress)
    $pa = Api POST '/api/apply' @{ items = @($pitem) }
    Check 'power apply ok' ($pa.results[0].ok) ($pa | ConvertTo-Json -Depth 9 -Compress)
    $pu = Api POST '/api/undo' @{ ids = @('itm-testpw'); items = @($pitem) }
    Check 'power undo ok' ($pu.results[0].ok -and $pu.results[0].restored -eq 1) ($pu | ConvertTo-Json -Depth 9 -Compress)

    # Folders: read-only checks (nothing is redirected).
    $fi = Api GET '/api/folders'
    Check 'folders listed' (@($fi.folders).Count -eq 11 -and $fi.profile) ($fi | ConvertTo-Json -Depth 4 -Compress)
    $music = ($fi.folders | Where-Object { $_.folder -eq 'Music' }).current
    $fr = Api POST '/api/folders/resolve' @{ root = 'C:\WcRootTest'; paths = @('%ROOT%\Music - %MACHINE%', '%NOPE%\x') }
    Check 'folder paths resolve per PC' ($fr.results[0].full -eq "C:\WcRootTest\Music - $env:COMPUTERNAME" -and $fr.results[1].error) ($fr | ConvertTo-Json -Depth 4 -Compress)
    $fitem = [ordered]@{ id = 'fld-test'; type = 'folder'; name = 'API folder test'; requires = 'signout'
        ops = @([ordered]@{ action = 'folder'; folder = 'Music'; path = $music })
        offOps = @([ordered]@{ action = 'folder'; folder = 'Music'; path = 'C:\WcRootTest\Music' }) }
    $fs = Api POST '/api/status' @{ items = @($fitem) }
    Check 'folder status: current location = On' ($fs.results[0].state -eq 'on' -and $fs.results[0].offStatus -eq 'notApplied') ($fs | ConvertTo-Json -Depth 9 -Compress)
    $fp = Api POST '/api/folders/plan' @{ items = @(([pscustomobject]$fitem) | Select-Object *, @{ n = 'applyState'; e = { 'off' } }) }
    Check 'folder plan for Off' ($fp.plans[0].id -eq 'fld-test' -and $fp.plans[0].target -eq 'C:\WcRootTest\Music' -and -not $fp.plans[0].same) ($fp | ConvertTo-Json -Depth 6 -Compress)

    if ($fi.testKey) {
        # Apply + undo a folder for real, but against the sandbox key and temp folders.
        $usf = 'Software\WorkstationConfiguratorTest\Folders\User Shell Folders'
        $hk = [Microsoft.Win32.RegistryKey]::OpenBaseKey('CurrentUser', 'Registry64')
        function UsfDesktop { $k = $hk.OpenSubKey($usf); try { [Environment]::ExpandEnvironmentVariables([string]$k.GetValue('Desktop', '', 'DoNotExpandEnvironmentNames')) } finally { $k.Close() } }
        $ft = Join-Path $env:TEMP ('wc-apifolder-' + [Guid]::NewGuid().ToString('N').Substring(0, 6))
        New-Item -ItemType Directory "$ft\Old" -Force | Out-Null; Set-Content "$ft\Old\keep.txt" 'x'
        $k = $hk.CreateSubKey($usf); $k.SetValue('Desktop', "$ft\Old", 'ExpandString'); $k.Close()
        try {
            $ditem = [ordered]@{ id = 'fld-apitest'; type = 'folder'; name = 'API folder test'; requires = 'signout'
                ops = @([ordered]@{ action = 'folder'; folder = 'Desktop'; path = "$ft\New" })
                offOps = @([ordered]@{ action = 'folder'; folder = 'Desktop'; path = "$ft\Old" }) }
            $da = Api POST '/api/apply' @{ items = @(([pscustomobject]$ditem) | Select-Object *, @{ n = 'applyState'; e = { 'on' } }, @{ n = 'fileAction'; e = { 'move' } }) }
            Check 'folder apply ok, needs sign-out' ($da.results[0].ok -and $da.requires -eq 'signout') ($da | ConvertTo-Json -Depth 9 -Compress)
            Check 'folder apply moved the files' ((Test-Path "$ft\New\keep.txt") -and -not (Test-Path "$ft\Old\keep.txt"))
            Check 'folder apply changed the location' ((UsfDesktop) -eq "$ft\New") (UsfDesktop)
            Check 'folder now On' ($da.results[0].status.state -eq 'on')
            Check 'folder undo saved' (@((Api GET '/api/undo').itemIds) -contains 'fld-apitest')
            $du = Api POST '/api/undo' @{ ids = @('fld-apitest'); items = @($ditem) }
            Check 'folder undo restores the location' ($du.results[0].ok -and (UsfDesktop) -eq "$ft\Old") (UsfDesktop)
            $bad = [ordered]@{ id = 'fld-apitest'; type = 'folder'; name = 'API folder test'; requires = 'signout'
                ops = @([ordered]@{ action = 'folder'; folder = 'Desktop'; path = '%NOPE%\x' }) }
            $db = Api POST '/api/apply' @{ items = @($bad) }
            Check 'folder apply with a bad path fails and writes nothing' (-not $db.results[0].ok -and (UsfDesktop) -eq "$ft\Old") ($db | ConvertTo-Json -Depth 9 -Compress)
        } finally { Remove-Item $ft -Recurse -Force -ErrorAction SilentlyContinue }
    } else {
        Write-Host '  SKIP  folder apply/undo (start the server with -TestFolderKey HKCU\Software\WorkstationConfiguratorTest\Folders)' -ForegroundColor Yellow
    }

    # PATH: only with the sandbox key, never the real PATH.
    if ($fi.testKey) {
        $pk = [Microsoft.Win32.RegistryKey]::OpenBaseKey('CurrentUser', 'Registry64').CreateSubKey('Software\WorkstationConfiguratorTest\Folders\User Environment')
        $pk.SetValue('Path', 'C:\One;%SystemRoot%;', 'ExpandString')
        function RawPath { [string]$pk.GetValue('Path', '', 'DoNotExpandEnvironmentNames') }
        $pd = Join-Path $env:TEMP ('wc-apipath-' + [Guid]::NewGuid().ToString('N').Substring(0, 6))
        New-Item -ItemType Directory $pd | Out-Null; Set-Content "$pd\wcapi.exe" 'x'
        try {
            $pp = Api POST '/api/path/plan' @{ path = "$pd\wcapi.exe"; scope = 'user' }
            Check 'path plan' ($pp.dir -and $pp.program -eq 'wcapi.exe' -and $pp.programs -is [array] -and -not $pp.error) ($pp | ConvertTo-Json -Depth 5 -Compress)
            $o = { param($m) [ordered]@{ action = 'path'; mode = $m; scope = 'user'; dir = $pp.template } }
            $xi = [ordered]@{ id = 'itm-testpath'; type = 'path'; name = 'API path test'; requires = 'none'; ops = @(& $o 'add'); offOps = @(& $o 'remove') }
            $xa = Api POST '/api/apply' @{ items = @($xi) }
            Check 'path apply adds at the end' ($xa.results[0].ok -and $xa.results[0].status.state -eq 'on' -and (RawPath) -eq "C:\One;%SystemRoot%;$($pp.dir)") (RawPath)
            $xl = Api GET '/api/path'
            Check 'path list marks the entry' ($xl.user.entries[-1].itemId -eq 'itm-testpath' -and $xl.machine.entries -is [array]) ($xl | ConvertTo-Json -Depth 5 -Compress)
            $xi.applyState = 'off'
            $xo = Api POST '/api/apply' @{ items = @($xi) }
            Check 'path Off restores the old text' ($xo.results[0].ok -and $xo.results[0].status.state -eq 'off' -and (RawPath) -eq 'C:\One;%SystemRoot%;') (RawPath)
            $xi.applyState = 'on'
            $null = Api POST '/api/apply' @{ items = @($xi) }
            $xu = Api POST '/api/undo' @{ ids = @('itm-testpath'); items = @() }
            Check 'path undo works without the library item' ($xu.results[0].ok -and (RawPath) -eq 'C:\One;%SystemRoot%;') (RawPath)
        } finally { $pk.Close(); Remove-Item $pd -Recurse -Force -ErrorAction SilentlyContinue }
    }

    $l = Api GET '/api/logs'
    Check 'logs listed' (@($l.logs).Count -ge 2)
    $txt = Invoke-WebRequest "$base/api/log?name=$($l.logs[0].name)" -Headers $h -UseBasicParsing
    Check 'log readable' ($txt.Content -match 'API (power |toggle |no-off |folder |path )?test')
} finally {
    $b = [Microsoft.Win32.RegistryKey]::OpenBaseKey('CurrentUser', 'Registry64')
    $b.DeleteSubKeyTree('Software\WorkstationConfiguratorTest', $false)
}
Write-Host ''
Write-Host "Passed: $script:pass  Failed: $script:fail"
if ($script:fail) { exit 1 }
