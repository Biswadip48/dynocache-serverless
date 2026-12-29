@echo off
setlocal
cd /d "%~dp0"
rem Use the terraform.exe shipped in this folder.
set "PATH=%~dp0;%PATH%"
title DynoCache - Delete the AWS server

echo ============================================
echo   DynoCache - delete the AWS server
echo   This stops all AWS charges for DynoCache.
echo ============================================
echo.
terraform plan -destroy -input=false || goto :failed
echo.
echo Above is everything that will be DELETED (should be 3 items).
set /p OK=Type yes to delete it, anything else to cancel:
if /i not "%OK%"=="yes" (
  echo Cancelled. Nothing was deleted.
  pause
  exit /b
)
terraform destroy -auto-approve -input=false || goto :failed
echo.
echo Done. The server is gone and billing has stopped.
pause
exit /b

:failed
echo.
echo Something went wrong (see the red text above).
pause
exit /b 1
