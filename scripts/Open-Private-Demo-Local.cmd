@echo off
setlocal
set "ROOT=%~dp0.."
for %%I in ("%ROOT%") do set "ROOT=%%~fI"
set "PS_EXE=C:\Program Files\WindowsApps\OpenAI.CodexPrimaryRuntime.v26-1205-1369-0_26.1205.1369.0_x64__3k8sg7r9htsxt\dependencies\native\powershell\pwsh.exe"
if not exist "%PS_EXE%" (
  echo PowerShell 7 executable was not found.
  pause
  exit /b 1
)
start "Amuhon private demo" "%PS_EXE%" -NoLogo -NoProfile -NoExit -Command "Set-Location -LiteralPath '%ROOT%'; npm run dev:private-bookshelf"
endlocal
