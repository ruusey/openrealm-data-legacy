@echo off
setlocal EnableDelayedExpansion
:::::::::::::::::::::::::::::::::::::::::::::::::::::::::::::::::::::::::::::::
:: Pull live game-data + sprite-sheet edits from PROD back into this repo so
:: they can be reviewed and committed. Deploys are seed-only-if-missing so
:: live edits survive redeploys automatically — this script is only needed
:: when you want to land live edits in version control.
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

:: NOTE: dest path is NOT trailing-slashed and is quoted as a whole word.
:: A trailing "\" inside quotes is parsed by OpenSSH scp as an escaped
:: literal quote (C-string convention), which produced
:: 'local mkdir "...data"": Invalid argument' and aborted the pull.
:: scp treats an unquoted-or-clean-quoted directory dest as "extract into"
:: by default when the source is a glob, so this works fine.
scp %SSH_OPTS% -i "%SSH_KEY%" "%SSH_USER%@%PROD_IP%:/opt/openrealm-data/data/*.json" "%LOCAL_DATA%"
if !errorlevel! neq 0 ( echo ERROR: data scp failed & exit /b 1 )

scp %SSH_OPTS% -i "%SSH_KEY%" "%SSH_USER%@%PROD_IP%:/opt/openrealm-data/sprites/*.png" "%LOCAL_SPRITES%"
if !errorlevel! neq 0 ( echo ERROR: sprite scp failed & exit /b 1 )

echo.
echo Done. Review with:
echo     cd /d "%REPO_DIR%" ^&^& git status
echo.
echo Then commit + push, then deploy-remote.bat to roll out.
exit /b 0
