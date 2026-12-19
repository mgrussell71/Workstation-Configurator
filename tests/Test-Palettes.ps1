# Test-Palettes.ps1 - every palette sets every colour, is offered under Appearance, and has the contrast of WCAG AA.
# Reads files only. Run: powershell -NoProfile -ExecutionPolicy Bypass -File tests\Test-Palettes.ps1

$ErrorActionPreference = 'Stop'
$ui = Join-Path (Split-Path $PSScriptRoot -Parent) 'app\ui'
$script:fail = 0; $script:pass = 0
function Check([string]$Label, [bool]$Cond, [string]$Detail = '') {
    if ($Cond) { $script:pass++; Write-Host "  PASS  $Label" -ForegroundColor Green }
    else { $script:fail++; Write-Host "  FAIL  $Label  $Detail" -ForegroundColor Red }
}
$css = [IO.File]::ReadAllText((Join-Path $ui 'palettes.css'))
$js = [IO.File]::ReadAllText((Join-Path $ui 'theme.js'))
$style = [IO.File]::ReadAllText((Join-Path $ui 'style.css'))
$names = @([regex]::Matches($style, '--([a-z-]+): light-dark\(var\(--l-\1\), var\(--d-\1\)\)') | ForEach-Object { $_.Groups[1].Value })
Check 'style.css takes its colours from the palettes' ($names.Count -eq 17) "$($names.Count)"
$own = @([regex]::Matches($style, '(?<=[:\s])#[0-9a-fA-F]{3,8}(?=[;\s])') | ForEach-Object { $_.Value })
Check 'and has none of its own' (-not $own.Count) ($own -join ', ')
$used = @([regex]::Matches($style, 'var\(--([a-z-]+)\)') | ForEach-Object { $_.Groups[1].Value } | Sort-Object -Unique)
$unset = @($used | Where-Object { ($style + $css) -notmatch "--$_\s*:" })
Check 'every colour and size it uses is set' (-not $unset.Count) ($unset -join ', ')
$sizes = @([regex]::Matches(($style -replace '(?m)^\.pv .*$', ''), 'font(?:-size)?: (?:\d+ )?([\d.]+px)') | ForEach-Object { $_.Groups[1].Value })
Check 'text has only the four sizes' (-not $sizes.Count) ($sizes -join ', ')

function Get-Light([string]$Hex) {
    $c = foreach ($i in 0, 2, 4) { $x = [Convert]::ToInt32($Hex.Substring($i, 2), 16) / 255; if ($x -le 0.03928) { $x / 12.92 } else { [Math]::Pow(($x + 0.055) / 1.055, 2.4) } }
    return (0.2126 * $c[0] + 0.7152 * $c[1] + 0.0722 * $c[2])
}
# What is written or drawn on what, and how much contrast it needs.
$all = 'rail', 'side', 'page', 'panel', 'raise', 'sel', 'hover'
$pairs = @(foreach ($b in $all) { foreach ($f in 'text', 'muted', 'ok', 'warn', 'bad', 'change') { , @($f, $b, 4.5) } }) +
    @(foreach ($f in 'text', 'muted', 'ok', 'change') { , @($f, 'change-soft', 4.5) }) +
    @(foreach ($b in 'rail', 'side', 'page', 'panel', 'raise') { , @('edge', $b, 3) }) + @(, @('on-change', 'change', 4.5))
foreach ($mode in 'light', 'dark') {
    $offered = @([regex]::Match($js, "$mode`: \[([^\]]*)\]").Groups[1].Value -split ',' | ForEach-Object { $_.Trim(" '") })
    $rules = @([regex]::Matches($css, "\[data-$mode=([a-z]+)\] \{([^}]*)\}"))
    Check "the $mode palettes are the ones offered" ($offered.Count -and (@($rules | ForEach-Object { $_.Groups[1].Value }) -join ',') -eq ($offered -join ',')) ($offered -join ',')
    Check "the first $mode palette is the default" ($css -match ":root, \[data-$mode=$($offered[0])\]")
    foreach ($r in $rules) {
        $p = @{}; foreach ($m in [regex]::Matches($r.Groups[2].Value, "--$($mode[0])-([a-z-]+): #([0-9a-f]{6});")) { $p[$m.Groups[1].Value] = $m.Groups[2].Value }
        $missing = @($names | Where-Object { -not $p.ContainsKey($_) })
        $low = @(if (-not $missing.Count) { foreach ($x in $pairs) { $a = Get-Light $p[$x[0]]; $b = Get-Light $p[$x[1]]; $c = ([Math]::Max($a, $b) + 0.05) / ([Math]::Min($a, $b) + 0.05); if ($c -lt $x[2]) { "$($x[0]) on $($x[1]) $([Math]::Round($c, 2))" } } })
        Check "$mode $($r.Groups[1].Value): every colour, all readable" (-not $missing.Count -and -not $low.Count) "missing: $($missing -join ', '); too low: $($low -join ', ')"
    }
}
Write-Host ''
Write-Host "Passed: $script:pass  Failed: $script:fail"
if ($script:fail) { exit 1 }
