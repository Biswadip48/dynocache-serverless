@echo off
setlocal
cd /d "%~dp0"
rem Use the terraform.exe shipped in this folder.
set "PATH=%~dp0;%PATH%"
title DynoCache - Deploy to AWS

echo ============================================
echo   DynoCache - create the AWS server
echo ============================================
echo.

rem --- 1. Tools -------------------------------------------------------------
set MISSING=
where terraform >nul 2>nul || set MISSING=1
where ssh >nul 2>nul || set MISSING=1
if defined MISSING (
  echo terraform.exe is missing from this folder. Installing Terraform...
  winget install --id Hashicorp.Terraform -e --accept-source-agreements --accept-package-agreements
  echo.
  echo Tools installed. CLOSE this window and double-click deploy.bat again.
  pause
  exit /b
)

rem --- 2. AWS keys ----------------------------------------------------------
if not exist terraform.tfvars (
  copy terraform.tfvars.example terraform.tfvars >nul
  echo Notepad will open. Paste the two AWS keys between the quotes,
  echo then SAVE and CLOSE Notepad to continue.
  echo.
  pause
  notepad terraform.tfvars
)
findstr /c:"AKIA" terraform.tfvars >nul || (
  echo The AWS keys in terraform.tfvars are still empty.
  echo Fill them in, save, then double-click deploy.bat again.
  notepad terraform.tfvars
  pause
  exit /b
)

rem --- 3. SSH key (made once, stays on this PC) -----------------------------
if not exist "%USERPROFILE%\.ssh\dynocache" (
  if not exist "%USERPROFILE%\.ssh" mkdir "%USERPROFILE%\.ssh"
  ssh-keygen -t ed25519 -f "%USERPROFILE%\.ssh\dynocache" -N "" -q
)

rem --- 4. Plan --------------------------------------------------------------
terraform init -input=false || goto :failed
echo.
echo Checking what will be created...
terraform plan -input=false -out tfplan || goto :failed

echo.
echo ============================================
echo  Above is the plan. The first time it should say:
echo     Plan: 3 to add, 0 to change, 0 to destroy
echo  This starts a paid AWS server (about $0.04 per hour)
echo  until you run destroy.bat.
echo ============================================
set /p OK=Type yes to create it, anything else to cancel:
if /i not "%OK%"=="yes" (
  echo Cancelled. Nothing was created.
  del tfplan >nul 2>nul
  pause
  exit /b
)

rem --- 5. Apply -------------------------------------------------------------
terraform apply -input=false tfplan || goto :failed
del tfplan >nul 2>nul

echo.
echo ============================================
echo  Server created. It needs about 10-15 minutes to
echo  install everything. Then double-click
echo  open-dashboard.bat
echo ============================================
pause
exit /b

:failed
echo.
echo Something went wrong (see the red text above). Nothing more was done.
echo If it says InvalidClientTokenId or SignatureDoesNotMatch, the AWS keys
echo are wrong: fix them in terraform.tfvars and run deploy.bat again.
pause
exit /b 1
