@echo off
rem Workstation Configurator launcher.
rem Usage: Start.cmd [-NoElevate] [-BrowserTab] [-ConfigDir "D:\path\to\config"] [-ShowWindow] [-CheckUpdate] [-Update]
setlocal
set "WC_APPDIR=%~dp0app"
set "PSEXE=%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe"
if exist "%SystemRoot%\Sysnative\WindowsPowerShell\v1.0\powershell.exe" set "PSEXE=%SystemRoot%\Sysnative\WindowsPowerShell\v1.0\powershell.exe"
rem If started from a PowerShell 7 terminal, its module path breaks Windows PowerShell 5.1; let 5.1 use its defaults.
set "PSModulePath="

rem Pre-flight checks run as -Command, which execution policy does not block,
rem so we can explain a block instead of showing a raw error.
"%PSEXE%" -NoProfile -ExecutionPolicy Bypass -Command "& { $lm = $ExecutionContext.SessionState.LanguageMode; if ($lm -ne 'FullLanguage') { Write-Host ('PowerShell runs in ' + $lm + ' mode on this PC (an AppLocker or WDAC policy).') -ForegroundColor Yellow; Write-Host 'Workstation Configurator needs FullLanguage mode, so it cannot run here. Ask IT, or use an exported script that IT has approved.'; exit 2 }; $gp = $null; foreach ($h in 'HKEY_LOCAL_MACHINE', 'HKEY_CURRENT_USER') { $k = $h + '\SOFTWARE\Policies\Microsoft\Windows\PowerShell'; $en = [Microsoft.Win32.Registry]::GetValue($k, 'EnableScripts', $null); if ($null -ne $en -and -not $gp) { if ($en -eq 0) { $gp = 'Restricted' } else { $gp = [string][Microsoft.Win32.Registry]::GetValue($k, 'ExecutionPolicy', '') } } }; if ($gp -eq 'Restricted' -or $gp -eq 'AllSigned') { Write-Host ('Group Policy sets the PowerShell execution policy to ' + $gp + ' on this PC.') -ForegroundColor Yellow; Write-Host 'Unsigned scripts are blocked by your organization, so the app cannot start here.'; exit 3 }; if ($gp -eq 'RemoteSigned') { $marked = @(Get-ChildItem -LiteralPath $env:WC_APPDIR -Recurse -File | Where-Object { Get-Item -LiteralPath $_.FullName -Stream Zone.Identifier -ErrorAction SilentlyContinue }); if ($marked.Count) { Write-Host 'Group Policy requires RemoteSigned, and these app files are marked as downloaded from the internet.' -ForegroundColor Yellow; Write-Host 'If you trust them, unblock them once with:'; Write-Host ('  Get-ChildItem -Recurse -LiteralPath ''' + $env:WC_APPDIR + ''' | Unblock-File'); exit 4 } }; exit 0 }"
if errorlevel 1 goto :fail

rem One line on purpose: "Start.cmd -Update" replaces this file while it runs, and cmd reads a batch file
rem line by line, so the exit must already be read before Launch.ps1 starts.
"%PSEXE%" -NoProfile -ExecutionPolicy Bypass -File "%WC_APPDIR%\Launch.ps1" %* && exit /b 0 || (echo. & pause & exit /b 1)

:fail
echo.
pause
exit /b 1
