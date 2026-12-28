<#
.SYNOPSIS
    Workstation Configurator - local API and UI server.
.DESCRIPTION
    Started by Launch.ps1 (normally elevated), without a window: it stops when its last page closes, with
    Quit, or after IdleMinutes without use. So it must never wait for input here, and what it has to say goes
    to logs\server.log in this PC's folder (Write-WcServer). Serves the HTML UI and a JSON API on
    http://localhost:<Port>/ only. Every /api/ call must carry the X-Token header.
    Windows PowerShell 5.1 compatible. Keep this file ASCII-only.
#>
param(
    [Parameter(Mandatory = $true)][int]$Port,
    [Parameter(Mandatory = $true)][string]$Token,
    [string]$ConfigDir,
    [int]$IdleMinutes = 0,
    # The signed-in (un-elevated) user, passed by Launch.ps1. If it differs from the
    # account this server runs as, HKCU is redirected to that user's hive.
    [string]$UserSid,
    [string]$UserName,
    # Set by /api/restart: the old server's process id. Wait for it to exit before listening on the same port.
    [int]$WaitForPid = 0,
    # Stop this long after the last open page closed. 0: don't (tests).
    [int]$CloseSeconds = 10,
    # After a request longer than this, goodbyes may be lost: Windows drops requests that wait too long (about 2 minutes).
    [int]$LongSeconds = 45,
    # Then, and after a restart, open pages have this long to say they are still there. Pages speak every minute.
    [int]$ConfirmSeconds = 150,
    # Tests only: read and write folder locations and PATH under this HKCU key instead of the real keys.
    [string]$TestFolderKey
)

$ErrorActionPreference = 'Stop'
$AppDir = $PSScriptRoot
$AppRoot = Split-Path $AppDir -Parent
. (Join-Path $AppDir 'lib\Common.ps1')
. (Join-Path $AppDir 'lib\RegistryEngine.ps1')
. (Join-Path $AppDir 'lib\PowerEngine.ps1')
. (Join-Path $AppDir 'lib\BrowserEngine.ps1')
. (Join-Path $AppDir 'lib\FolderEngine.ps1')
. (Join-Path $AppDir 'lib\PathEngine.ps1')
. (Join-Path $AppDir 'lib\Updater.ps1')
. (Join-Path $AppDir 'lib\LaunchPad.ps1')
if ($TestFolderKey) {
    if ($TestFolderKey -notmatch '^HKCU\\Software\\WorkstationConfiguratorTest(\\|$)') { throw '-TestFolderKey must be under HKCU\Software\WorkstationConfiguratorTest.' }
    $script:WcUsfKey = "$TestFolderKey\User Shell Folders"
    $script:WcSfKey = "$TestFolderKey\Shell Folders"
    $script:WcPathKeys = @{ user = "$TestFolderKey\User Environment"; machine = "$TestFolderKey\System Environment" }
}

$ConfigDir = Get-WcConfigDir -AppRoot $AppRoot -Override $ConfigDir
$ConfigFile = Join-Path $ConfigDir 'config.json'
# First run: start the library from the starter file shipped with the app (config.json itself is never in git).
$StarterFile = Join-Path $AppRoot 'config\starter.json'
# A brand-new library: the page then shows the walk-through once.
$NewLibrary = $false
if (-not (Test-Path -LiteralPath $ConfigFile) -and (Test-Path -LiteralPath $StarterFile)) {
    if (-not (Test-Path -LiteralPath $ConfigDir)) { New-Item -ItemType Directory -Path $ConfigDir -Force | Out-Null }
    Copy-Item -LiteralPath $StarterFile -Destination $ConfigFile
    $NewLibrary = $true
}
$MachineId = Get-WcMachineId
$MachinesDir = Join-Path $ConfigDir 'machines'
# Per-PC folder "NAME (machine-guid)": machine.json, undo.json, keys\, logs\, archives\
$StateDir = Get-WcMachineDir -MachinesDir $MachinesDir
$MachineFile = Join-Path $StateDir 'machine.json'
$ArchiveDir = Join-Path $StateDir 'archives'
$KeysDir = Join-Path $StateDir 'keys'
$LogDir = Join-Path $StateDir 'logs'
$UndoFile = Join-Path $StateDir 'undo.json'
$UiDir = [IO.Path]::GetFullPath((Join-Path $AppDir 'ui'))

$Identity = [Security.Principal.WindowsIdentity]::GetCurrent()
$IsAdmin = Test-WcIsAdmin
$Interactive = $null
if ($UserSid) { $Interactive = [pscustomobject]@{ Sid = $UserSid; Name = $UserName } }
if ($Interactive -and $Interactive.Sid -ne $Identity.User.Value) {
    $script:WcUserSid = $Interactive.Sid
}
$script:SnapBefore = $null
$script:Running = $true
$script:LastSeen = Get-Date
$script:Pages = @{}            # the open pages, by the id each gives itself
$script:StopAt = $null         # when to stop, unless a page opens or speaks first
$script:ConfirmUntil = $null   # until then a page may be open that is not in Pages
$ReqRank = @{ none = 0; explorer = 1; signout = 2; reboot = 3 }
# Item types this server can check and apply. Ops are dispatched by their action, so one item may mix them.
$ItemTypes = @('registry', 'power', 'folder', 'path', 'browser')

# ---------------------------------------------------------------- helpers

function Send-WcBytes($Response, [int]$Status, [byte[]]$Bytes, [string]$ContentType) {
    $Response.StatusCode = $Status
    $Response.ContentType = $ContentType
    $Response.Headers['Cache-Control'] = 'no-store'
    $Response.Headers['X-Content-Type-Options'] = 'nosniff'
    $Response.ContentLength64 = $Bytes.Length
    $Response.OutputStream.Write($Bytes, 0, $Bytes.Length)
}

function Send-WcJson($Response, [int]$Status, $Object) {
    $json = ConvertTo-Json -InputObject $Object -Depth 30 -Compress
    Send-WcBytes $Response $Status ([Text.Encoding]::UTF8.GetBytes($json)) 'application/json; charset=utf-8'
}

function Write-WcLog([string]$File, [string]$Line) {
    if (-not (Test-Path -LiteralPath $LogDir)) { New-Item -ItemType Directory -Path $LogDir -Force | Out-Null }
    $stamp = (Get-Date).ToString('yyyy-MM-dd HH:mm:ss')
    [IO.File]::AppendAllText($File, "$stamp  $Line`r`n", (New-Object Text.UTF8Encoding $false))
}

# The server has no window, so its messages go to a small log too. Never pass it the session token.
function Write-WcServer([string]$Text, [string]$Color = 'Gray') {
    Write-Host $Text -ForegroundColor $Color
    try {
        $file = Join-Path $LogDir 'server.log'
        if ((Test-Path -LiteralPath $file) -and (Get-Item -LiteralPath $file).Length -gt 200KB) { Remove-Item -LiteralPath $file -Force }
        Write-WcLog $file $Text
    } catch { }
}

# ---------------------------------------------------------------- open pages

# A page says when it opens, every minute while open, and when it closes. was: the id it had before a reload, or
# before the browser dropped its sleeping tab without a word. Only an explicit goodbye (or losing track, see
# Reset-WcPages) leads to a stop, never silence: browsers put background tabs to sleep.
function Set-WcPage([string]$Id, [string]$Was, [bool]$Open) {
    if ($Id -notmatch '^[0-9a-f]{16}$') { return }
    if ($Was) { $script:Pages.Remove($Was) }
    if ($Open) { $script:Pages[$Id] = $true; $script:StopAt = $null; return }
    $script:Pages.Remove($Id)
    if ($script:Pages.Count -or $CloseSeconds -le 0) { return }
    $at = (Get-Date).AddSeconds($CloseSeconds)
    if ($script:ConfirmUntil -and $script:ConfirmUntil -gt $at) { $at = $script:ConfirmUntil }
    $script:StopAt = $at
}

# Pages may have closed unheard: forget them and let the ones still open say so.
function Reset-WcPages {
    if ($CloseSeconds -le 0) { return }
    $script:Pages.Clear()
    $script:ConfirmUntil = (Get-Date).AddSeconds($ConfirmSeconds)
    $script:StopAt = $script:ConfirmUntil
}

function Read-WcUndo {
    $list = New-Object System.Collections.Generic.List[object]
    if (Test-Path -LiteralPath $UndoFile) {
        $obj = Read-WcTextFile $UndoFile | ConvertFrom-Json
        foreach ($e in $obj.entries) { $list.Add($e) }
    }
    return ,$list
}

function Save-WcUndo($List) {
    $doc = [ordered]@{ version = 1; machine = $MachineId; updated = (Get-Date).ToString('o'); entries = $List.ToArray() }
    Write-WcTextFile -Path $UndoFile -Text (ConvertTo-Json -InputObject $doc -Depth 20)
}

function Format-WcOp($Op) {
    switch ($Op.action) {
        'set' {
            $d = if ($Op.kind -eq 'MultiString') { (@($Op.data) -join ' | ') } else { "$($Op.data)" }
            return "set $($Op.path) [$($Op.name)] = ($($Op.kind)) $d"
        }
        'deleteValue' { return "delete value $($Op.path) [$($Op.name)]" }
        'power' {
            $parts = @()
            if ($null -ne $Op.ac -and "$($Op.ac)" -ne '') { $parts += "AC=$($Op.ac)" }
            if ($null -ne $Op.dc -and "$($Op.dc)" -ne '') { $parts += "DC=$($Op.dc)" }
            $what = if ($Op.label) { $Op.label } else { "$($Op.subgroup) $($Op.setting)" }
            return "power (active plan) $what $($parts -join ' ')"
        }
        'hibernate' { return "turn hibernation $(if ($Op.on) { 'on' } else { 'off' })$(if ($Op.on -and $Op.type -eq 'full') { ' (full-size file)' })" }
        'plan' { return "make $($Op.scheme) the active power plan" }
        'defaults' { return "set the default apps for the PC: $((@($Op.assoc) | ForEach-Object { "$($_.id) = $($_.app)" }) -join ', ') (applies at sign-in)" }
        'powermode' { return "set Power mode: plugged in $(if ($Op.ac) { $script:WcPowerModes[[string]$Op.ac] } else { 'as is' }), on battery $(if ($Op.dc) { $script:WcPowerModes[[string]$Op.dc] } else { 'as is' })" }
        'folder' { return "redirect folder $($Op.folder) -> $($Op.path)" }
        'path' { return "$($Op.mode) $($Op.dir) ($(if ($Op.scope -eq 'machine') { 'System' } else { 'User' }) PATH)" }
        default { return "$($Op.action) $($Op.path)" }
    }
}

# Folder targets may use %ROOT%: the folder root kept in the library settings. Re-read when config.json changes.
$script:FolderRootStamp = $null
function Sync-WcFolderRoot {
    if (-not (Test-Path -LiteralPath $ConfigFile)) { $script:WcFolderRoot = ''; return }
    $stamp = (Get-Item -LiteralPath $ConfigFile).LastWriteTimeUtc
    if ($stamp -eq $script:FolderRootStamp) { return }
    $script:FolderRootStamp = $stamp
    $root = ''
    try { $c = Read-WcTextFile $ConfigFile | ConvertFrom-Json; if ($c.settings -and $c.settings.folderRoot) { $root = [string]$c.settings.folderRoot } } catch { }
    $script:WcFolderRoot = $root
}

# This PC's user folders: where each one points now, plus anything that manages them.
function Get-WcFolderInfo {
    Sync-WcFolderRoot
    $list = foreach ($k in $script:WcFolders.Keys) {
        $d = $script:WcFolders[$k]
        $c = Get-WcFolderCurrent $d
        [ordered]@{ folder = $k; label = $d.label; current = $c.Full; raw = $c.Raw; default = (Get-WcFolderDefault $d) }
    }
    $root = $null; $rootError = $null
    if ($script:WcFolderRoot) { try { $root = (ConvertTo-WcFullDir (Expand-WcUserVars $script:WcFolderRoot)) } catch { $rootError = $_.Exception.Message } }
    return [ordered]@{
        folders = @($list); profile = (Get-WcUserProfileDir); oneDrive = (Get-WcUserEnv 'OneDrive')
        root = $script:WcFolderRoot; rootFull = $root; rootError = $rootError; policy = (Get-WcFolderPolicyNote)
        testKey = [bool]$TestFolderKey
    }
}

# Before an apply: for each folder op in the jobs, what would change and how many files the old folder has.
function Get-WcFolderPlans($Items) {
    Sync-WcFolderRoot
    $out = foreach ($item in $Items) {
        $ops = if ([string]$item.applyState -eq 'off') { $item.offOps } else { $item.ops }
        foreach ($op in @($ops)) {
            if ($null -ne $op -and $op.action -eq 'folder') {
                $p = Get-WcFolderPlan $op
                $p.id = $item.id
                $p
            }
        }
    }
    # Two folders in the same apply must not end up in the same place.
    $plans = @($out)
    foreach ($p in $plans) {
        if (-not $p.target) { continue }
        $same = @($plans | Where-Object { $_ -ne $p -and $_.target -and (Test-WcSamePath $_.target $p.target) } | ForEach-Object { $_.label })
        if ($same.Count) { $p.warnings = @($p.warnings) + "$($same -join ', ') would also point to $($p.target)." }
    }
    return [ordered]@{ plans = $plans; policy = (Get-WcFolderPolicyNote) }
}

function Get-WcOpsStatus($Ops) {
    $opResults = New-Object System.Collections.Generic.List[object]
    foreach ($op in $Ops) { $opResults.Add((Test-WcOp $op)) }
    $states = @(foreach ($r in $opResults) { $r.status })
    $status = 'notApplied'
    if ($states.Count -eq 0) { $status = 'empty' }
    elseif ($states -contains 'error') { $status = 'error' }
    elseif (@($states | Where-Object { $_ -ne 'match' }).Count -eq 0) { $status = 'applied' }
    elseif ($states -contains 'match') { $status = 'partial' }
    return @{ Status = $status; Ops = $opResults.ToArray() }
}

# @($null).Count is 1 in PowerShell, so test for $null first.
function Test-WcHasOff($Item) { return ($null -ne $Item.offOps -and @($Item.offOps).Count -gt 0) }

# Items are toggles: "ops" is the On state and the optional "offOps" is the Off (reverse) state.
# status/ops describe the On state; offStatus/offOps the Off state; state is on, off or custom.
function Get-WcItemStatus($Item) {
    if ($Item.type -and $ItemTypes -notcontains $Item.type) {
        return [ordered]@{ id = $Item.id; status = 'unsupported'; ops = @() }
    }
    $on = Get-WcOpsStatus $Item.ops
    $out = [ordered]@{ id = $Item.id; status = $on.Status; ops = $on.Ops }
    if (Test-WcHasOff $Item) {
        $off = Get-WcOpsStatus $Item.offOps
        $out.offStatus = $off.Status
        $out.offOps = $off.Ops
        $out.state = if ($on.Status -eq 'applied') { 'on' } elseif ($off.Status -eq 'applied') { 'off' } else { 'custom' }
    }
    return $out
}

# ---------------------------------------------------------------- API handlers

$script:OsCaption = $null
function Get-WcInfo {
    if ($null -eq $script:OsCaption) {
        $script:OsCaption = ''
        try {
            $cv = (Get-WcBaseKey 'HKLM').OpenSubKey('SOFTWARE\Microsoft\Windows NT\CurrentVersion')
            $build = [int]$cv.GetValue('CurrentBuildNumber')
            $prod = [string]$cv.GetValue('ProductName')
            if ($build -ge 22000) { $prod = $prod -replace 'Windows 10', 'Windows 11' }
            $script:OsCaption = "$prod (build $build.$($cv.GetValue('UBR')))"
            $cv.Close()
        } catch { }
    }
    return [ordered]@{
        machine         = $env:COMPUTERNAME
        machineId       = $MachineId
        user            = $Identity.Name
        isAdmin         = $IsAdmin
        interactiveUser = if ($Interactive) { $Interactive.Name } else { $null }
        hkcuRedirected  = [bool]$script:WcUserSid
        configDir       = $ConfigDir
        newLibrary      = $NewLibrary
        stateDir        = $StateDir
        stateName       = (Split-Path $StateDir -Leaf)
        version         = (Get-WcAppVersion $AppDir)
        devCheckout     = (Test-WcDevCheckout $AppRoot)
        psVersion       = $PSVersionTable.PSVersion.ToString()
        languageMode    = $ExecutionContext.SessionState.LanguageMode.ToString()
        os              = $script:OsCaption
    }
}

function Invoke-WcApply($Items) {
    $undo = Read-WcUndo
    $logFile = Join-Path $LogDir ((Get-Date).ToString('yyyyMMdd-HHmmss') + '-apply.log')
    Write-WcLog $logFile "Apply started by $($Identity.Name) on $MachineId ($(@($Items).Count) item(s))"
    $results = New-Object System.Collections.Generic.List[object]
    $requires = 'none'
    $foldersChanged = $false
    $pathChanged = $false
    # needs: the id of an item earlier in this apply that must have worked first (hibernation before the settings
    # that hibernate), so a PC is never left with neither sleep nor hibernate.
    $failed = @{}
    Sync-WcFolderRoot
    foreach ($item in $Items) {
        $errors = New-Object System.Collections.Generic.List[string]
        # applyState 'off' applies the item's reverse (offOps) instead of its On ops.
        $turnOff = ([string]$item.applyState -eq 'off')
        $ops = if ($turnOff) { $item.offOps } else { $item.ops }
        $label = if ($turnOff) { "$($item.name) (Off)" } else { $item.name }
        if ($item.needs -and $failed.ContainsKey([string]$item.needs)) {
            $errors.Add("Not changed, because $($failed[[string]$item.needs]) did not work.")
            Write-WcLog $logFile "  SKIP  [$label] because $($failed[[string]$item.needs]) did not work"
        } elseif ($item.type -and $ItemTypes -notcontains $item.type) {
            $errors.Add("Item type '$($item.type)' is not supported yet.")
        } elseif ($turnOff -and -not (Test-WcHasOff $item)) {
            $errors.Add('This item has no Off (reverse) operations.')
        } else {
            foreach ($top in $ops) {
                if ($top.action -eq 'path') {
                    # PATH has its own undo record per folder, so undo never puts back a whole old PATH.
                    try {
                        $note = Invoke-WcPathOp $top $item $undo
                        if ($note -notmatch 'nothing changed$') { $pathChanged = $true }
                        Write-WcLog $logFile "  OK    [$label] $(Format-WcOp $top): $note"
                    } catch {
                        $errors.Add($_.Exception.Message)
                        Write-WcLog $logFile "  FAIL  [$label] $(Format-WcOp $top): $($_.Exception.Message)"
                    }
                    continue
                }
                # A folder op first creates the new folder and moves or copies the files (fileAction: move, copy
                # or leave), then becomes plain registry sets, so undo restores where Windows pointed before.
                $subOps = @($top)
                if ($top.action -eq 'folder') {
                    try {
                        $mode = [string]$item.fileAction
                        $note = Invoke-WcFolderFiles $top $mode
                        Write-WcLog $logFile "  OK    [$label] $(Format-WcOp $top): files: $(if ($mode) { $mode } else { 'leave' })$(if ($note) { " - $note" })"
                        $subOps = @(Get-WcFolderRegOps $top)
                        $foldersChanged = $true
                    } catch {
                        $errors.Add("$(Format-WcOp $top): $($_.Exception.Message)")
                        Write-WcLog $logFile "  FAIL  [$label] $(Format-WcOp $top): $($_.Exception.Message)"
                        continue
                    }
                }
                foreach ($op in $subOps) {
                    try {
                        $sig = Get-WcOpSignature $op
                        $have = $false
                        foreach ($e in $undo) { if ($e.itemId -eq $item.id -and $e.sig -eq $sig) { $have = $true; break } }
                        if (-not $have) {
                            $entry = New-WcUndoEntry $op $KeysDir
                            $entry['itemId'] = $item.id
                            $entry['itemName'] = $item.name
                            $entry['capturedAt'] = (Get-Date).ToString('o')
                            $undo.Add([pscustomobject]$entry)
                        }
                        Invoke-WcOp $op
                        Write-WcLog $logFile "  OK    [$label] $(Format-WcOp $op)"
                    } catch {
                        $errors.Add("$(Format-WcOp $op): $($_.Exception.Message)")
                        Write-WcLog $logFile "  FAIL  [$label] $(Format-WcOp $op): $($_.Exception.Message)"
                    }
                }
            }
        }
        Save-WcUndo $undo
        if ($errors.Count) { $failed[[string]$item.id] = "'$($item.name)'" }
        if ($errors.Count -eq 0) {
            $rq = if ($item.requires -and $ReqRank.ContainsKey([string]$item.requires)) { [string]$item.requires } else { 'none' }
            if ($ReqRank[$rq] -gt $ReqRank[$requires]) { $requires = $rq }
        }
        $st = Get-WcItemStatus $item
        $results.Add([ordered]@{ id = $item.id; ok = ($errors.Count -eq 0); errors = $errors.ToArray(); status = $st })
    }
    if ($foldersChanged) { Send-WcShellFolderChange }
    if ($pathChanged) { Send-WcEnvironmentChange }
    Write-WcLog $logFile "Apply finished. Requires: $requires"
    return [ordered]@{ results = $results.ToArray(); requires = $requires; log = (Split-Path $logFile -Leaf) }
}

function Invoke-WcUndo($Ids, $Items) {
    $undo = Read-WcUndo
    $logFile = Join-Path $LogDir ((Get-Date).ToString('yyyyMMdd-HHmmss') + '-undo.log')
    Write-WcLog $logFile "Undo started by $($Identity.Name) on $MachineId"
    $results = New-Object System.Collections.Generic.List[object]
    $pathChanged = $false
    foreach ($id in $Ids) {
        $mine = @($undo | Where-Object { $_.itemId -eq $id })
        [array]::Reverse($mine)
        $errors = New-Object System.Collections.Generic.List[string]
        foreach ($e in $mine) {
            try {
                Restore-WcUndoEntry $e $KeysDir
                [void]$undo.Remove($e)
                if ($e.type -eq 'path') { $pathChanged = $true }
                Write-WcLog $logFile "  OK    [$($e.itemName)] restored $($e.path) [$($e.name)]"
            } catch {
                $errors.Add("$($e.path) [$($e.name)]: $($_.Exception.Message)")
                Write-WcLog $logFile "  FAIL  [$($e.itemName)] $($e.path) [$($e.name)]: $($_.Exception.Message)"
            }
        }
        Save-WcUndo $undo
        $item = $Items | Where-Object { $_.id -eq $id } | Select-Object -First 1
        $st = if ($item) { Get-WcItemStatus $item } else { $null }
        $results.Add([ordered]@{ id = $id; ok = ($errors.Count -eq 0); restored = $mine.Count; errors = $errors.ToArray(); status = $st })
    }
    if ($pathChanged) { Send-WcEnvironmentChange }
    Write-WcLog $logFile 'Undo finished.'
    return [ordered]@{ results = $results.ToArray(); log = (Split-Path $logFile -Leaf) }
}

function Get-WcUndoSummary {
    $undo = Read-WcUndo
    # The oldest saved value last. Items can share a registry value; undone in this order, the original one is what stays.
    $ids = @($undo | ForEach-Object { $_.itemId } | Select-Object -Unique)
    [array]::Reverse($ids)
    return [ordered]@{ itemIds = $ids; entries = $undo.Count }
}

# ---------------------------------------------------------------- this PC and the other PCs

function Read-WcJsonFile([string]$Path) {
    if (-not (Test-Path -LiteralPath $Path)) { return $null }
    try { return (Read-WcTextFile $Path | ConvertFrom-Json) } catch { return $null }
}

# machine.json: who this PC is, plus its own choices (the Library profile and On/Off per item).
function Read-WcMachine {
    $m = Read-WcJsonFile $MachineFile
    $o = [ordered]@{ id = $MachineId; name = $env:COMPUTERNAME; firstSeen = $null; lastSeen = $null; os = ''; user = ''; profileId = ''; choices = [ordered]@{} }
    if ($m) {
        foreach ($k in @('firstSeen', 'lastSeen', 'os', 'user', 'profileId')) { if ($null -ne $m.$k) { $o[$k] = $m.$k } }
        if ($m.choices) { foreach ($p in $m.choices.PSObject.Properties) { $o.choices[$p.Name] = [string]$p.Value } }
    }
    return $o
}

function Save-WcMachine($M) {
    Write-WcTextFile -Path $MachineFile -Text (ConvertTo-Json -InputObject $M -Depth 6)
}

function Update-WcMachineRecord {
    $m = Read-WcMachine
    $now = (Get-Date).ToString('o')
    if (-not $m.firstSeen) { $m.firstSeen = $now }
    $m.lastSeen = $now
    $m.name = $env:COMPUTERNAME
    $m.os = (Get-WcInfo).os
    $m.user = if ($Interactive) { $Interactive.Name } else { $Identity.Name }
    Save-WcMachine $m
}

function Set-WcMachineChoices($Body) {
    $m = Read-WcMachine
    if ($null -ne $Body.profileId) { $m.profileId = [string]$Body.profileId }
    if ($null -ne $Body.choices) {
        $c = [ordered]@{}
        foreach ($p in $Body.choices.PSObject.Properties) {
            if (@('on', 'off') -contains [string]$p.Value) { $c[$p.Name] = [string]$p.Value }
        }
        $m.choices = $c
    }
    Save-WcMachine $m
    return $m
}

function Get-WcArchiveFiles([string]$Dir) {
    $ad = Join-Path $Dir 'archives'
    if (-not (Test-Path -LiteralPath $ad)) { return @() }
    return @(Get-ChildItem -LiteralPath $ad -Filter '*.json' | Sort-Object Name -Descending)
}

function Get-WcMachines {
    $list = New-Object System.Collections.Generic.List[object]
    if (Test-Path -LiteralPath $MachinesDir) {
        foreach ($d in Get-ChildItem -LiteralPath $MachinesDir -Directory) {
            if ($d.Name -notmatch '^(.*) \(([^()]+)\)$') { continue }
            $id = $Matches[2]
            $m = Read-WcJsonFile (Join-Path $d.FullName 'machine.json')
            $arch = Get-WcArchiveFiles $d.FullName
            $list.Add([ordered]@{
                id = $id; folder = $d.Name; name = if ($m -and $m.name) { $m.name } else { $Matches[1] }
                thisPc = ($id -eq $MachineId); firstSeen = if ($m) { $m.firstSeen } else { $null }; lastSeen = if ($m) { $m.lastSeen } else { $null }
                os = if ($m) { $m.os } else { '' }; profileId = if ($m) { $m.profileId } else { '' }
                choices = if ($m -and $m.choices) { $m.choices } else { @{} }
                archives = $arch.Count; lastArchive = if ($arch.Count) { $arch[0].Name } else { $null }
            })
        }
    }
    return [ordered]@{ machines = $list.ToArray() }
}

# An archive is a dated record of every library item on this PC: its On/Off state and the current values.
function Save-WcArchive($Items, [string]$Reason) {
    $entries = New-Object System.Collections.Generic.List[object]
    $counts = @{ on = 0; off = 0; custom = 0; other = 0 }
    foreach ($item in $Items) {
        $st = Get-WcItemStatus $item
        $state = if ($st.state) { $st.state } elseif ($st.status -eq 'applied') { 'on' } else { 'custom' }
        if ($counts.ContainsKey($state)) { $counts[$state]++ } else { $counts.other++ }
        $entries.Add([ordered]@{ id = $item.id; name = $item.name; category = $item.category; state = $state; status = $st.status; ops = $st.ops; offStatus = $st.offStatus; offOps = $st.offOps })
    }
    $why = if ($Reason -match '^[a-z-]{1,20}$') { $Reason } else { 'manual' }
    $stamp = (Get-Date).ToString('yyyyMMdd-HHmmss')
    $doc = [ordered]@{
        version = 1; takenAt = (Get-Date).ToString('o'); reason = $why
        machine = [ordered]@{ id = $MachineId; name = $env:COMPUTERNAME; os = (Get-WcInfo).os }
        counts = $counts; items = $entries.ToArray()
    }
    $file = Join-Path $ArchiveDir "$stamp-$why.json"
    Write-WcTextFile -Path $file -Text (ConvertTo-Json -InputObject $doc -Depth 12)
    # Keep the 30 newest automatic archives; archives you take yourself are kept.
    $auto = @(Get-WcArchiveFiles $StateDir | Where-Object { $_.Name -notmatch '-manual\.json$' })
    if ($auto.Count -gt 30) { $auto | Select-Object -Skip 30 | Remove-Item -Force }
    return [ordered]@{ name = (Split-Path $file -Leaf); counts = $counts }
}

function Get-WcArchives([string]$Id) {
    $dir = if ($Id) { Find-WcMachineDir -MachinesDir $MachinesDir -Id $Id } else { $StateDir }
    if (-not $dir) { throw "No folder for machine $Id." }
    $out = foreach ($f in Get-WcArchiveFiles $dir) {
        $d = Read-WcJsonFile $f.FullName
        if ($d) { [ordered]@{ name = $f.Name; takenAt = $d.takenAt; reason = $d.reason; counts = $d.counts } }
    }
    return [ordered]@{ archives = @($out) }
}

function Read-WcArchive([string]$Id, [string]$Name) {
    $dir = Find-WcMachineDir -MachinesDir $MachinesDir -Id $Id
    $leaf = [IO.Path]::GetFileName($Name)
    if (-not $dir -or $leaf -notmatch '^\d{8}-\d{6}-[a-z-]+\.json$') { throw 'Archive not found.' }
    $file = Join-Path (Join-Path $dir 'archives') $leaf
    if (-not (Test-Path -LiteralPath $file)) { throw 'Archive not found.' }
    return Read-WcTextFile $file
}

function Invoke-WcSnapshotDiff {
    if (-not $script:SnapBefore) { throw 'Take a "before" snapshot first.' }
    $b = $script:SnapBefore
    $after = New-WcSnapshot $b.Roots $b.Excludes
    $changes = New-Object System.Collections.Generic.List[object]
    foreach ($c in [WcSnap.Snapshot]::Diff($b.Snap, $after)) {
        $current = $null
        if ($c.Type -eq 'added' -or $c.Type -eq 'changed') {
            try {
                $st = Get-WcValueState $c.Path $c.Name
                if ($st.Exists) { $current = [ordered]@{ kind = $st.Kind; data = $st.Data } }
            } catch { }
        }
        $changes.Add([ordered]@{
            type = $c.Type; path = $c.Path; name = $c.Name
            kind = $c.Kind; data = $c.Data; oldKind = $c.OldKind; oldData = $c.OldData; current = $current
        })
    }
    return [ordered]@{ changes = $changes.ToArray(); seconds = [math]::Round($after.Seconds, 1); keys = $after.KeyCount; values = $after.ValueCount }
}

function Restart-WcExplorer {
    $sid = (Get-Process -Id $PID).SessionId
    $old = @(Get-Process -Name explorer -ErrorAction SilentlyContinue | Where-Object { $_.SessionId -eq $sid })
    try { $old | Stop-Process -Force -ErrorAction Stop }
    catch { return [ordered]@{ restarted = $false; message = "Explorer could not be stopped: $($_.Exception.Message)" } }
    $oldIds = @($old | ForEach-Object { $_.Id })
    # Windows restarts the shell automatically (Winlogon AutoRestartShell); do not start it from this elevated process.
    for ($i = 0; $i -lt 20; $i++) {
        Start-Sleep -Milliseconds 500
        if (Get-Process -Name explorer -ErrorAction SilentlyContinue | Where-Object { $_.SessionId -eq $sid -and $oldIds -notcontains $_.Id }) {
            return [ordered]@{ restarted = $true }
        }
    }
    return [ordered]@{ restarted = $false; message = 'Explorer did not come back by itself. Press Ctrl+Shift+Esc, choose Run new task, and enter explorer.exe.' }
}

# Start a fresh copy of this server (same port, token and user, same elevation), then stop this one.
# The new copy waits for this process to exit before it takes over the port.
function Start-WcRestart {
    $q = { param($s) '"' + ([string]$s).TrimEnd('\') + '"' }
    $argList = @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', (& $q (Join-Path $AppDir 'Server.ps1')),
        '-Port', $Port, '-Token', $Token, '-IdleMinutes', $IdleMinutes, '-ConfigDir', (& $q $ConfigDir), '-WaitForPid', $PID,
        '-CloseSeconds', $CloseSeconds, '-LongSeconds', $LongSeconds, '-ConfirmSeconds', $ConfirmSeconds)
    if ($TestFolderKey) { $argList += @('-TestFolderKey', (& $q $TestFolderKey)) }
    if ($UserSid) { $argList += @('-UserSid', $UserSid, '-UserName', (& $q $UserName)) }
    Start-Process -FilePath (Join-Path $PSHOME 'powershell.exe') -ArgumentList $argList -WindowStyle Hidden | Out-Null
    Write-WcServer 'Restarting.'
    $script:Running = $false
}

# Before an import changes the library: keep a copy in this PC's folder (the 10 newest). Importing one puts it back.
function Backup-WcLibrary {
    if (-not (Test-Path -LiteralPath $ConfigFile)) { return [ordered]@{ file = $null } }
    $dir = Join-Path $StateDir 'library'
    if (-not (Test-Path -LiteralPath $dir)) { New-Item -ItemType Directory -Path $dir -Force | Out-Null }
    $file = Join-Path $dir "config-$((Get-Date).ToString('yyyyMMdd-HHmmss-fff')).json"
    Copy-Item -LiteralPath $ConfigFile -Destination $file
    Get-ChildItem -LiteralPath $dir -Filter 'config-*.json' | Sort-Object Name -Descending | Select-Object -Skip 10 | Remove-Item -Force
    return [ordered]@{ file = $file }
}

# Every day the library changes: keep it as it was before the first change, in config\backups (the 7 newest).
# A file there is a whole library, which Import opens like an export.
$BackupKeep = 7
function Get-WcBackupDir { Join-Path $ConfigDir 'backups' }
function Save-WcDailyBackup {
    try {
        if (-not (Test-Path -LiteralPath $ConfigFile)) { return }
        $dir = Get-WcBackupDir
        $file = Join-Path $dir ('config-{0}.json' -f (Get-Date -Format 'yyyy-MM-dd'))
        if (Test-Path -LiteralPath $file) { return }
        if (-not (Test-Path -LiteralPath $dir)) { New-Item -ItemType Directory -Path $dir -Force | Out-Null }
        Copy-Item -LiteralPath $ConfigFile -Destination $file
        Get-ChildItem -LiteralPath $dir -Filter 'config-*.json' | Sort-Object Name -Descending | Select-Object -Skip $BackupKeep | Remove-Item -Force
    } catch {
        Write-WcServer "Could not keep the daily copy of the library: $($_.Exception.Message)"
    }
}
function Get-WcBackups {
    $dir = Get-WcBackupDir
    $files = @()
    if (Test-Path -LiteralPath $dir) {
        $files = @(Get-ChildItem -LiteralPath $dir -Filter 'config-*.json' | Where-Object { $_.Name -match '^config-(\d{4}-\d{2}-\d{2})\.json$' } |
            Sort-Object Name -Descending | ForEach-Object { [ordered]@{ name = $_.Name; day = $_.Name.Substring(7, 10); size = $_.Length } })
    }
    return [ordered]@{ dir = $dir; keep = $BackupKeep; files = $files }
}
function Get-WcBackupText([string]$Name) {
    if ($Name -notmatch '^config-\d{4}-\d{2}-\d{2}\.json$') { throw 'There is no such backup.' }
    $file = Join-Path (Get-WcBackupDir) $Name
    if (-not (Test-Path -LiteralPath $file)) { throw 'There is no such backup.' }
    return Read-WcTextFile $file
}

function Get-WcLogs {
    if (-not (Test-Path -LiteralPath $LogDir)) { return [ordered]@{ logs = @() } }
    $logs = @(Get-ChildItem -LiteralPath $LogDir -Filter '*.log' | Sort-Object @{ Expression = { $_.Name -eq 'server.log' } }, @{ Expression = 'Name'; Descending = $true } | ForEach-Object {
        [ordered]@{ name = $_.Name; size = $_.Length; time = $_.LastWriteTime.ToString('o') }
    })
    return [ordered]@{ logs = $logs }
}

# ---------------------------------------------------------------- routing

$ContentTypes = @{
    '.html' = 'text/html; charset=utf-8'; '.js' = 'text/javascript; charset=utf-8'
    '.css' = 'text/css; charset=utf-8'; '.json' = 'application/json; charset=utf-8'
    '.svg' = 'image/svg+xml'; '.png' = 'image/png'; '.ico' = 'image/x-icon'
}

function Send-WcStatic($Request, $Response) {
    $rel = [Uri]::UnescapeDataString($Request.Url.AbsolutePath).TrimStart('/')
    if (-not $rel) { $rel = 'index.html' }
    $full = [IO.Path]::GetFullPath((Join-Path $UiDir $rel))
    if (-not $full.StartsWith($UiDir + '\', [StringComparison]::OrdinalIgnoreCase) -or -not (Test-Path -LiteralPath $full -PathType Leaf)) {
        Send-WcBytes $Response 404 ([Text.Encoding]::UTF8.GetBytes('Not found')) 'text/plain'
        return
    }
    $ext = [IO.Path]::GetExtension($full).ToLowerInvariant()
    $type = if ($ContentTypes.ContainsKey($ext)) { $ContentTypes[$ext] } else { 'application/octet-stream' }
    if ($ext -eq '.html') {
        $Response.Headers['Content-Security-Policy'] = "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:"
    }
    Send-WcBytes $Response 200 ([IO.File]::ReadAllBytes($full)) $type
}

function Invoke-WcRequest($Ctx) {
    $req = $Ctx.Request
    $res = $Ctx.Response
    try {
        $path = $req.Url.AbsolutePath
        if (-not $path.StartsWith('/api/')) { Send-WcStatic $req $res; return }
        if ($req.Headers['X-Token'] -ne $Token) { Send-WcJson $res 401 @{ error = 'Missing or invalid session token. Start the app with Start.cmd.' }; return }

        $text = ''
        if ($req.HasEntityBody) {
            $sr = New-Object IO.StreamReader($req.InputStream, [Text.Encoding]::UTF8)
            $text = $sr.ReadToEnd(); $sr.Close()
        }
        $body = $null
        if ($text -and $path -ne '/api/config') { $body = ConvertFrom-Json -InputObject $text }

        $route = "$($req.HttpMethod) $path"
        switch ($route) {
            'GET /api/ping' { Send-WcJson $res 200 @{ ok = $true; pid = $PID; pages = $script:Pages.Count } }
            'POST /api/page' { Set-WcPage ([string]$body.id) ([string]$body.was) ([bool]$body.open); Send-WcJson $res 200 @{ ok = $true } }
            'GET /api/info' { Send-WcJson $res 200 (Get-WcInfo) }
            'GET /api/config' {
                $json = if (Test-Path -LiteralPath $ConfigFile) { Read-WcTextFile $ConfigFile } else { '{"schemaVersion":1,"items":[],"profiles":[]}' }
                Send-WcBytes $res 200 ([Text.Encoding]::UTF8.GetBytes($json)) 'application/json; charset=utf-8'
            }
            'PUT /api/config' {
                try { $null = ConvertFrom-Json -InputObject $text } catch { throw "Config is not valid JSON: $($_.Exception.Message)" }
                Save-WcDailyBackup
                Write-WcTextFile -Path $ConfigFile -Text $text -Backup
                Send-WcJson $res 200 @{ ok = $true }
            }
            'POST /api/config/backup' { Send-WcJson $res 200 (Backup-WcLibrary) }
            'GET /api/config/backups' { Send-WcJson $res 200 (Get-WcBackups) }
            'GET /api/config/backups/file' {
                $json = Get-WcBackupText ([string]$req.QueryString['name'])
                Send-WcBytes $res 200 ([Text.Encoding]::UTF8.GetBytes($json)) 'application/json; charset=utf-8'
            }
            'GET /api/folders' { Send-WcJson $res 200 (Get-WcFolderInfo) }
            'POST /api/folders/plan' { Send-WcJson $res 200 (Get-WcFolderPlans @($body.items)) }
            'POST /api/folders/resolve' {
                Sync-WcFolderRoot
                if ($null -ne $body.root) { $script:WcFolderRoot = [string]$body.root; $script:FolderRootStamp = $null }
                $out = foreach ($p in @($body.paths)) {
                    try { [ordered]@{ path = $p; full = (Resolve-WcFolderTarget ([string]$p)).Full; error = $null } }
                    catch { [ordered]@{ path = $p; full = $null; error = $_.Exception.Message } }
                }
                Send-WcJson $res 200 @{ results = @($out) }
            }
            'GET /api/path' { Send-WcJson $res 200 (Get-WcPathInfo (Read-WcUndo)) }
            'POST /api/path/plan' { Send-WcJson $res 200 (Get-WcPathPlan ([string]$body.path) ([string]$body.scope)) }
            'POST /api/path/browse' { Send-WcJson $res 200 @{ path = (Select-WcProgram) } }
            'POST /api/status' {
                Sync-WcFolderRoot
                $out = @(foreach ($item in $body.items) { Get-WcItemStatus $item })
                Send-WcJson $res 200 @{ results = $out }
            }
            'POST /api/apply' { Send-WcJson $res 200 (Invoke-WcApply $body.items) }
            'POST /api/undo' { Sync-WcFolderRoot; Send-WcJson $res 200 (Invoke-WcUndo @($body.ids) $body.items) }
            'GET /api/machine' { Send-WcJson $res 200 (Read-WcMachine) }
            'PUT /api/machine' { Send-WcJson $res 200 (Set-WcMachineChoices $body) }
            'GET /api/machines' { Send-WcJson $res 200 (Get-WcMachines) }
            'POST /api/archive' { Sync-WcFolderRoot; Send-WcJson $res 200 (Save-WcArchive @($body.items) ([string]$body.reason)) }
            'GET /api/archives' { Send-WcJson $res 200 (Get-WcArchives ([string]$req.QueryString['id'])) }
            'GET /api/archive' {
                $json = Read-WcArchive ([string]$req.QueryString['id']) ([string]$req.QueryString['name'])
                Send-WcBytes $res 200 ([Text.Encoding]::UTF8.GetBytes($json)) 'application/json; charset=utf-8'
            }
            'GET /api/undo' { Send-WcJson $res 200 (Get-WcUndoSummary) }
            'POST /api/reg/read' { Send-WcJson $res 200 (Read-WcKey $body.path) }
            'POST /api/power/lookup' {
                $found = Find-WcPowerSetting ([string]$body.query)
                $info = Get-WcPowerInfo $found.Subgroup $found.Setting
                $info.value = $found.Value
                Send-WcJson $res 200 $info
            }
            'GET /api/browser/tab' { Send-WcJson $res 200 (Get-WcBrowserTab) }
            'POST /api/browser/browse' { Send-WcJson $res 200 @{ path = (Select-WcWebPage) } }
            'POST /api/launchpad/browse' { Send-WcJson $res 200 @{ path = (Select-WcLaunchPadPlace) } }
            'POST /api/launchpad/get' { Send-WcJson $res 200 (Install-WcLaunchPad ([string]$body.path)) }
            'POST /api/browser/check' { Send-WcJson $res 200 (Test-WcStartPage ([string]$body.page)) }
            'GET /api/power/tab' { Send-WcJson $res 200 (Get-WcPowerTab ([string]$req.QueryString['scheme'])) }
            'POST /api/snapshot/take' {
                $roots = @($body.roots); $excl = @($body.excludes)
                $snap = New-WcSnapshot $roots $excl
                $script:SnapBefore = @{ Snap = $snap; Roots = $roots; Excludes = $excl }
                Send-WcJson $res 200 @{ keys = $snap.KeyCount; values = $snap.ValueCount; errors = $snap.Errors; seconds = [math]::Round($snap.Seconds, 1) }
            }
            'POST /api/snapshot/diff' { Send-WcJson $res 200 (Invoke-WcSnapshotDiff) }
            'POST /api/explorer/restart' { Send-WcJson $res 200 (Restart-WcExplorer) }
            'GET /api/logs' { Send-WcJson $res 200 (Get-WcLogs) }
            'GET /api/log' {
                $name = [IO.Path]::GetFileName([string]$req.QueryString['name'])
                $file = Join-Path $LogDir $name
                if (-not $name -or -not (Test-Path -LiteralPath $file -PathType Leaf)) { Send-WcJson $res 404 @{ error = 'Log not found' } }
                else { Send-WcBytes $res 200 ([IO.File]::ReadAllBytes($file)) 'text/plain; charset=utf-8' }
            }
            'GET /api/update/check' { Send-WcJson $res 200 (Get-WcUpdateStatus $AppRoot $StateDir ([string]$req.QueryString['mode'])) }
            'GET /api/starter' { Send-WcBytes $res 200 ([IO.File]::ReadAllBytes($StarterFile)) 'application/json; charset=utf-8' }
            'GET /api/update/settings' { Send-WcJson $res 200 @{ auto = (Read-WcUpdateState $StateDir).auto } }
            'POST /api/update/settings' { Send-WcJson $res 200 (Set-WcUpdateSettings $StateDir $body) }
            'POST /api/update/apply' {
                Write-WcServer "Installing update $([string]$body.sha)"
                Send-WcJson $res 200 (Install-WcUpdate $AppRoot $StateDir ([string]$body.sha))
            }
            'POST /api/restart' { Send-WcJson $res 200 @{ ok = $true }; Start-WcRestart }
            'POST /api/shutdown' { $script:Running = $false; Send-WcJson $res 200 @{ ok = $true } }
            default { Send-WcJson $res 404 @{ error = "No such endpoint: $route" } }
        }
    } catch {
        Write-WcServer "ERROR $($req.HttpMethod) $($req.Url.AbsolutePath): $($_.Exception.Message)" 'Red'
        try { Send-WcJson $res 500 @{ error = $_.Exception.Message } } catch { }
    } finally {
        try { $res.Close() } catch { }
    }
}

# ---------------------------------------------------------------- main loop

if ($WaitForPid) {
    try { (Get-Process -Id $WaitForPid -ErrorAction Stop).WaitForExit(10000) | Out-Null } catch { }
    Reset-WcPages
}

try { Update-WcMachineRecord } catch { Write-WcServer "Could not update machine.json: $($_.Exception.Message)" 'Yellow' }

$listener = New-Object System.Net.HttpListener
$listener.Prefixes.Add("http://localhost:$Port/")
try {
    # Retry briefly: after a restart the old listener can hold the port for a moment.
    for ($try = 1; ; $try++) {
        try { $listener.Start(); break } catch {
            if ($try -ge 20) { throw }
            $listener.Close(); Start-Sleep -Milliseconds 500
            $listener = New-Object System.Net.HttpListener
            $listener.Prefixes.Add("http://localhost:$Port/")
        }
    }
} catch {
    Write-WcServer "Could not listen on http://localhost:$Port/ : $($_.Exception.Message)" 'Red'
    exit 1
}

try { $host.UI.RawUI.WindowTitle = "Workstation Configurator server (port $Port)" } catch { }
Write-WcServer "Started on http://localhost:$Port/ (process $PID, administrator: $IsAdmin, library: $ConfigFile)"
if ($script:WcUserSid) { Write-WcServer "HKCU is redirected to $($Interactive.Name) ($($script:WcUserSid))" 'Yellow' }

try {
    $tick = Get-Date
    while ($script:Running) {
        $task = $listener.GetContextAsync()
        while (-not $task.AsyncWaitHandle.WaitOne(500)) {
            $now = Get-Date
            # A long gap between two looks at the clock means the PC slept. That is not idle time.
            $gap = $now - $tick
            $tick = $now
            if ($gap.TotalSeconds -gt 20) {
                $script:LastSeen += $gap
                if ($script:StopAt) { $script:StopAt += $gap }
                if ($script:ConfirmUntil) { $script:ConfirmUntil += $gap }
            }
            # Only between requests, so an apply that is running always finishes and is logged.
            if ($IdleMinutes -gt 0 -and ($now - $script:LastSeen).TotalMinutes -ge $IdleMinutes) {
                Write-WcServer "Nothing used the app for $IdleMinutes minutes: stopping."
                $script:Running = $false
                break
            }
            if ($script:StopAt -and $now -ge $script:StopAt) {
                Write-WcServer 'No page is open any more: stopping.'
                $script:Running = $false
                break
            }
        }
        if (-not $script:Running) { break }
        $ctx = $task.GetAwaiter().GetResult()
        $began = Get-Date
        Invoke-WcRequest $ctx
        $tick = $script:LastSeen = Get-Date
        if (($tick - $began).TotalSeconds -ge $LongSeconds) { Reset-WcPages }
    }
} finally {
    $listener.Stop()
    $listener.Close()
    Write-WcServer 'Stopped.'
}
