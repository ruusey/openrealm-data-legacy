@echo off
setlocal EnableDelayedExpansion
:::::::::::::::::::::::::::::::::::::::::::::::::::::::::::::::::::::::::::::::
:: Pull live game-data + sprite-sheet edits from PROD back into this repo so
:: they can be reviewed and committed. See pull-data.sh for the workflow
:: rationale (repo-wins-everything: deploys clobber live edits, so you must
:: pull-back before redeploying if you want to keep them).
::
:: Usage: pull-data.bat
:::::::::::::::::::::::::::::::::::::::::::::::::::::::::::::::::::::::::::::::

set "REPO_DIR=%~dp0"
if "%REPO_DIR:~-1%"=="\" set "REPO_DIR=%REPO_DIR:~0,-1%"

set "PROD_IP=98.95.5.4"
set "SSH_USER=ec2-user"
set "SSH_KEY=%USERPROFILE%\Documents\GitHub\global-compute.net\src\main\resources\gcn.rsa"
set "SSH_OPTS=-o StrictHostKeyChecking=no -o LogLevel=ERROR"

set "LOCAL_DATA=%REPO_DIR%\src\main\resources\data"
set "LOCAL_SPRITES=%REPO_DIR%\src\main\resources\entity"

echo Pulling live game data from %PROD_IP%...

scp %SSH_OPTS% -i "%SSH_KEY%" "%SSH_USER%@%PROD_IP%:/opt/openrealm-data/data/*.json" "%LOCAL_DATA%\"
if !errorlevel! neq 0 ( echo ERROR: data scp failed & exit /b 1 )

scp %SSH_OPTS% -i "%SSH_KEY%" "%SSH_USER%@%PROD_IP%:/opt/openrealm-data/sprites/*.png" "%LOCAL_SPRITES%\"
if !errorlevel! neq 0 ( echo ERROR: sprite scp failed & exit /b 1 )

echo.
echo Done. Review with:
echo     cd /d "%REPO_DIR%" ^&^& git status
echo.
echo Then commit + push, then deploy-remote.bat to roll out.
exit /b 0
