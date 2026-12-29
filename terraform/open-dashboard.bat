@echo off
setlocal
cd /d "%~dp0"
rem Use the terraform.exe shipped in this folder.
set "PATH=%~dp0;%PATH%"
title DynoCache - Dashboard (keep this window open)

for /f "delims=" %%i in ('terraform output -raw public_ip 2^>nul') do set IP=%%i
if not defined IP (
  echo No server found. Run deploy.bat first.
  pause
  exit /b 1
)
set KEY="%USERPROFILE%\.ssh\dynocache"
set SSHOPTS=-i %KEY% -o StrictHostKeyChecking=accept-new -o ConnectTimeout=15

echo Checking whether the server has finished setting up...
ssh %SSHOPTS% ubuntu@%IP% "grep -q 'DYNOCACHE READY' /var/log/dynocache-setup.log"
if errorlevel 1 (
  echo.
  echo Not ready yet. Last lines of the setup log:
  echo --------------------------------------------
  ssh %SSHOPTS% ubuntu@%IP% "sudo tail -n 15 /var/log/dynocache-setup.log"
  echo --------------------------------------------
  echo Wait a few minutes and double-click open-dashboard.bat again.
  echo ^(If this keeps timing out, your internet IP may have changed:
  echo  run deploy.bat again to update the firewall.^)
  pause
  exit /b
)

echo Ready! Opening http://localhost:5173 in your browser.
echo KEEP THIS WINDOW OPEN while you use the dashboard. Close it when done.
start "" http://localhost:5173
ssh %SSHOPTS% -N -L 5173:localhost:5173 -L 8000:localhost:8000 ubuntu@%IP%
pause
