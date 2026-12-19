# Test-ServerLife.ps1 - the server has no window: when it starts, restarts and stops by itself.
# Starts its own servers on free ports with a throwaway library under %TEMP%; changes no settings on this PC.
# Run: powershell -NoProfile -ExecutionPolicy Bypass -File tests\Test-ServerLife.ps1

$ErrorActionPreference = 'Stop'
[System.Net.WebRequest]::DefaultWebProxy = $null
$root = Split-Path $PSScriptRoot -Parent
$psExe = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
$token = 'life' + [Guid]::NewGuid().ToString('N')
$Tmp = Join-Path ([IO.Path]::GetTempPath()) ('WcLifeTest-' + [Guid]::NewGuid().ToString('N').Substring(0, 8))
$script:fail = 0; $script:pass = 0
function Check([string]$Label, [bool]$Cond, [string]$Detail = '') {
    if ($Cond) { $script:pass++; Write-Host "  PASS  $Label" -ForegroundColor Green }
    else { $script:fail++; Write-Host "  FAIL  $Label  $Detail" -ForegroundColor Red }
}
function Get-FreePort { $t = New-Object Net.Sockets.TcpListener ([Net.IPAddress]::Loopback, 0); $t.Start(); $p = $t.LocalEndpoint.Port; $t.Stop(); return $p }
$script:started = New-Object System.Collections.Generic.List[object]
function Start-Srv([string]$Name, [int]$Port = (Get-FreePort), [int]$Close = 2, [int]$Long = 45, [int]$Confirm = 6) {
    $p = Start-Process -FilePath $psExe -PassThru -WindowStyle Hidden -ArgumentList @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', "`"$root\app\Server.ps1`"",
        '-Port', $Port, '-Token', $token, '-ConfigDir', "`"$Tmp\$Name`"", '-IdleMinutes', 5, '-CloseSeconds', $Close, '-LongSeconds', $Long, '-ConfirmSeconds', $Confirm)
    $null = $p.Handle   # keeps ExitCode readable
    $script:started.Add($p)
    return [pscustomobject]@{ Name = $Name; Port = $Port; Proc = $p }
}
function Api($S, [string]$Method, [string]$Path, $Body) {
    $a = @{ Method = $Method; Uri = "http://localhost:$($S.Port)$Path"; Headers = @{ 'X-Token' = $token }; ContentType = 'application/json'; TimeoutSec = 120 }
    if ($null -ne $Body) { $a.Body = ConvertTo-Json -InputObject $Body -Depth 5 }
    return Invoke-RestMethod @a
}
function Wait-Up($S, [int]$NotPid = 0) {
    $end = (Get-Date).AddSeconds(45)
    while ((Get-Date) -lt $end) { try { $r = Api $S GET '/api/ping'; if ($r.pid -ne $NotPid) { return [int]$r.pid } } catch { }; Start-Sleep -Milliseconds 200 }
    throw "Server $($S.Name) did not answer."
}
function Page($S, [string]$Id, [bool]$Open, [string]$Was = '') { $null = Api $S POST '/api/page' @{ id = $Id; was = $Was; open = $Open } }
function Pages($S) { return [int](Api $S GET '/api/ping').pages }
function Read-Log($S) { return [IO.File]::ReadAllText((Get-ChildItem -LiteralPath "$Tmp\$($S.Name)" -Recurse -Filter server.log | Select-Object -First 1).FullName) }
$a = 'a' * 16; $b = 'b' * 16; $c = 'c' * 16

try {
    # A port somebody else has: started first, checked last, because the server retries for a while.
    $hog = New-Object Net.HttpListener; $hogPort = Get-FreePort; $hog.Prefixes.Add("http://localhost:$hogPort/"); $hog.Start()
    $blocked = Start-Srv 'blocked' -Port $hogPort
    $s = Start-Srv 'main'
    $quiet = Start-Srv 'quiet'
    $long = Start-Srv 'long' -Long 1
    foreach ($x in $s, $quiet, $long) { $null = Wait-Up $x }
    $quietUp = Get-Date

    Page $s $a $true; Page $s $b $true; Page $s $a $true
    Check 'open pages are counted once each' ((Pages $s) -eq 2)
    Page $s $c $true $a
    Check 'a page that comes back under a new id takes its old one off' ((Pages $s) -eq 2)
    Page $s 'x; y' $true
    Check 'an id that is none is ignored' ((Pages $s) -eq 2)
    Page $s $b $false
    Check 'closing one of two pages leaves it running' (-not $s.Proc.WaitForExit(3500))
    Page $s $c $false; Page $s $a $true
    Check 'a reload in time keeps it running' (-not $s.Proc.WaitForExit(3500))

    # Restart: same port and token, no list handed over. Pages still open say so.
    $old = $s.Proc.Id
    $null = Api $s POST '/api/restart' @{}
    $new = Wait-Up $s $old
    $s.Proc = Get-Process -Id $new; $null = $s.Proc.Handle; $script:started.Add($s.Proc)
    Check 'restart: a new server, and the old one is gone' ($new -ne $old -and -not (Get-Process -Id $old -ErrorAction SilentlyContinue))
    Check 'restart: no window either' ($s.Proc.MainWindowHandle -eq [IntPtr]::Zero)
    Page $s $a $true; Page $s $a $false
    Check 'restart: closing one page waits for others to speak' (-not $s.Proc.WaitForExit(2800))
    Page $s $b $true
    Check 'restart: a page that speaks keeps it running' (-not $s.Proc.WaitForExit(6500))
    Page $s $b $false
    Check 'closing the last page stops it' ($s.Proc.WaitForExit(8000))
    $log = Read-Log $s
    Check 'the log says why' ($log -match 'No page is open any more: stopping' -and $log -match 'Restarting\.')
    Check 'the log never holds the session token' ($log -notmatch $token)

    # After a long job goodbyes may be lost, so nobody speaking up means nobody is there.
    $scan = @{ roots = @('HKLM\SOFTWARE'); excludes = @() }
    Page $long $a $true
    $took = (Measure-Command { $null = Api $long POST '/api/snapshot/take' $scan }).TotalSeconds
    Check 'the long job is long enough for this test' ($took -gt 1.2) "$took s"
    Page $long $a $true
    Check 'after a long job a page that speaks keeps it running' (-not $long.Proc.WaitForExit(7000))
    $null = Api $long POST '/api/snapshot/take' $scan
    Check 'after a long job with nobody left it stops' ($long.Proc.WaitForExit(10000))

    $left = [int][Math]::Max(0, 12000 - ((Get-Date) - $quietUp).TotalMilliseconds)
    Check 'a server no page has opened yet waits' (-not $quiet.Proc.WaitForExit($left))
    $logs = @((Api $quiet GET '/api/logs').logs)
    Check 'the server log is in the log list' ($logs[-1].name -eq 'server.log')
    $null = Api $quiet POST '/api/shutdown' @{}
    Check 'Quit stops it' ($quiet.Proc.WaitForExit(8000))

    Check 'a taken port: it gives up instead of waiting unseen' ($blocked.Proc.WaitForExit(40000) -and $blocked.Proc.ExitCode -eq 1) "$($blocked.Proc.HasExited)"
    Check 'and logs it' ((Read-Log $blocked) -match 'Could not listen')
    $src = [IO.File]::ReadAllText("$root\app\Server.ps1")
    Check 'the server never waits for the keyboard' ($src -notmatch 'Read-Host|ReadKey|(?m)^\s*pause\b')
} finally {
    if ($hog) { $hog.Close() }
    foreach ($p in $script:started) { if (-not $p.HasExited) { $p.Kill(); $null = $p.WaitForExit(5000) } }
    Remove-Item -LiteralPath $Tmp -Recurse -Force -ErrorAction SilentlyContinue
}
Write-Host ''
Write-Host "Passed: $script:pass  Failed: $script:fail"
if ($script:fail) { exit 1 }
