@echo off
setlocal EnableDelayedExpansion
:::::::::::::::::::::::::::::::::::::::::::::::::::::::::::::::::::::::::::::::
:: OpenRealm — Remote deployment to EC2 instances
::
:: Build order (target=all):
::   1. PROD_Data-Service (98.95.5.4)
::      - SCP openrealm + openrealm-data
::      - mvn clean install openrealm (dep)
::      - mvn clean package openrealm-data
::      - sync repo data + sprites to /opt/openrealm-data/{data,sprites}
::      - copy jar, restart service, run setup-nginx.sh
::      - bootstrap OPENREALM_RELOAD_TOKEN in /opt/openrealm-data/env
::        (preserves existing token across redeploys)
::   2. US-EAST-1 game server (EU decommissioned)
::      - SCP openrealm, mvn clean package
::      - copy shaded jar
::      - upsert OPENREALM_RELOAD_TOKEN + OPENREALM_ADMIN_PORT in /opt/openrealm/env
::      - restart service
::      To bring EU back: re-add the deploy_game_server "EU-WEST-2" call in the
::      "all" branch and pass the EU IP to wire_game_servers_into_data.
::   3. After all game servers, write OPENREALM_GAME_SERVERS on the data
::      server pointing at every deployed game server's /admin/reloadGameData
::      and restart openrealm-data so PublishController picks it up.
::
:: Usage:
::   deploy-remote.bat [all|data|eu|us]
::   No argument defaults to "all".
::
:: Pre-reqs:
::   - SSH keys at the paths below
::   - On each game server: deploy-server.sh has been run AT LEAST ONCE so
::     /opt/openrealm/ exists and the systemd unit is registered. Subsequent
::     deploys via this script just refresh the jar + env.
::   - On the data server: deploy.sh has been run AT LEAST ONCE so
::     /opt/openrealm-data/ exists with the systemd unit registered.
:::::::::::::::::::::::::::::::::::::::::::::::::::::::::::::::::::::::::::::::

:: ── Paths ────────────────────────────────────────────────────────────────────
set "OPENREALM_DATA_LOCAL=%~dp0"
if "%OPENREALM_DATA_LOCAL:~-1%"=="\" set "OPENREALM_DATA_LOCAL=%OPENREALM_DATA_LOCAL:~0,-1%"
set "OPENREALM_LOCAL=%OPENREALM_DATA_LOCAL%\..\openrealm"

:: USERPROFILE doesn't propagate cleanly when cmd is invoked from MSYS/Git
:: Bash via `cmd //c`, leaving KEY_GCN expanding to "\Documents\..." (invalid).
:: Fall back to a few known sources so this script works no matter who launches it.
if not defined USERPROFILE if defined HOMEDRIVE if defined HOMEPATH set "USERPROFILE=%HOMEDRIVE%%HOMEPATH%"
if not defined USERPROFILE if defined USERNAME set "USERPROFILE=C:\Users\%USERNAME%"

set "KEY_GCN=%USERPROFILE%\Documents\GitHub\global-compute.net\src\main\resources\gcn.rsa"
set "KEY_EU=%USERPROFILE%\Documents\GitHub\global-compute.net\src\main\resources\openrealm-eu.rsa"

set "SSH_USER=ec2-user"
set "SSH_OPTS=-o StrictHostKeyChecking=no -o LogLevel=ERROR"

:: ── VM definitions ───────────────────────────────────────────────────────────
set "PROD_DATA_IP=98.95.5.4"
set "EU_WEST_2_IP=51.24.13.231"
set "US_EAST_1_IP=100.55.103.226"
set "ADMIN_PORT=8088"

:: ── Pre-flight diagnostics ──────────────────────────────────────────────────
:: Loud echoes at startup so a future "host blank / key blank" failure shows
:: which variable didn't resolve, instead of just dying silently.
echo [pre-flight] USERPROFILE=%USERPROFILE%
echo [pre-flight] KEY_GCN=%KEY_GCN%
echo [pre-flight] PROD_DATA_IP=%PROD_DATA_IP%
echo [pre-flight] US_EAST_1_IP=%US_EAST_1_IP%
echo [pre-flight] OPENREALM_DATA_LOCAL=%OPENREALM_DATA_LOCAL%
echo [pre-flight] OPENREALM_LOCAL=%OPENREALM_LOCAL%

if "%KEY_GCN%"=="" (
    echo ERROR: KEY_GCN is empty - USERPROFILE did not resolve.
    echo        Set USERPROFILE explicitly or run from cmd.exe directly.
    exit /b 2
)
if not exist "%KEY_GCN%" (
    echo ERROR: SSH key not found: %KEY_GCN%
    exit /b 2
)
if "%PROD_DATA_IP%"=="" (
    echo ERROR: PROD_DATA_IP is empty - script is corrupted or var was cleared.
    exit /b 2
)
if not exist "%KEY_EU%" (
    echo WARNING: EU SSH key not found: %KEY_EU%
    echo          eu deploys will fail. Continuing...
)

:: Shared state populated during deploy_data, consumed by deploy_game_server.
set "RELOAD_TOKEN="

:: ── Target selection ─────────────────────────────────────────────────────────
set "TARGET=%~1"
if "%TARGET%"=="" set "TARGET=all"

echo OpenRealm Remote Deployment
echo Target: %TARGET%

if "%TARGET%"=="all" (
    call :deploy_data
    if !errorlevel! neq 0 goto :fail
    call :fetch_reload_token
    if !errorlevel! neq 0 goto :fail
    call :deploy_game_server "US-EAST-1" "%US_EAST_1_IP%" "%KEY_GCN%"
    if !errorlevel! neq 0 goto :fail
    call :wire_game_servers_into_data "%US_EAST_1_IP%"
    if !errorlevel! neq 0 goto :fail
) else if "%TARGET%"=="data" (
    call :deploy_data
    if !errorlevel! neq 0 goto :fail
) else if "%TARGET%"=="eu" (
    call :fetch_reload_token
    if !errorlevel! neq 0 goto :fail
    call :deploy_game_server "EU-WEST-2" "%EU_WEST_2_IP%" "%KEY_EU%"
    if !errorlevel! neq 0 goto :fail
) else if "%TARGET%"=="us" (
    call :fetch_reload_token
    if !errorlevel! neq 0 goto :fail
    call :deploy_game_server "US-EAST-1" "%US_EAST_1_IP%" "%KEY_GCN%"
    if !errorlevel! neq 0 goto :fail
) else (
    echo Usage: %~nx0 [all^|data^|eu^|us]
    exit /b 1
)

echo.
echo =============================================
echo  Deployment complete: %TARGET%
echo =============================================
exit /b 0

:::::::::::::::::::::::::::::::::::::::::::::::::::::::::::::::::::::::::::::::
:: SUBROUTINES
:::::::::::::::::::::::::::::::::::::::::::::::::::::::::::::::::::::::::::::::

:: ── Upload a project to a remote host ────────────────────────────────────────
:: %1 = IP, %2 = key path, %3 = local dir, %4 = remote dir
:upload_project
set "UP_IP=%~1"
set "UP_KEY=%~2"
set "UP_LOCAL=%~3"
set "UP_REMOTE=%~4"

for %%D in ("%UP_LOCAL%") do set "UP_NAME=%%~nxD"
set "UP_TAR_NAME=%UP_NAME%-%UP_IP%.tar"
set "UP_TAR=%TEMP%\%UP_TAR_NAME%"

echo     Packaging %UP_NAME%...
pushd "%TEMP%"
:: bsdtar 3.5.2 (Windows-native tar.exe) silently produces an empty archive
:: when given the "./.*" glob exclude — appears to over-match and skip every
:: entry. Enumerate the dotfile entries we actually want to exclude instead.
tar -cf "%UP_TAR_NAME%" --exclude="./target" --exclude="./.git" --exclude="./.github" --exclude="./.settings" --exclude="./.vscode" --exclude="./.idea" --exclude="./.classpath" --exclude="./.factorypath" --exclude="./.project" --exclude="./.editorconfig" --exclude="./.gitattributes" --exclude="./.gitignore" -C "%UP_LOCAL%" .
if !errorlevel! neq 0 ( popd & echo     ERROR: tar failed & exit /b 1 )
popd

echo     Clearing remote %UP_REMOTE%...
ssh %SSH_OPTS% -i "%UP_KEY%" %SSH_USER%@%UP_IP% "sudo rm -rf %UP_REMOTE%; mkdir -p %UP_REMOTE%"
if !errorlevel! neq 0 ( echo     ERROR: remote clear failed & exit /b 1 )

echo     Uploading %UP_NAME% to %UP_REMOTE%...
scp %SSH_OPTS% -i "%UP_KEY%" "%UP_TAR%" %SSH_USER%@%UP_IP%:/tmp/%UP_NAME%.tar
if !errorlevel! neq 0 ( echo     ERROR: scp failed & exit /b 1 )

ssh %SSH_OPTS% -i "%UP_KEY%" %SSH_USER%@%UP_IP% "tar -xf /tmp/%UP_NAME%.tar -C %UP_REMOTE%; rm -f /tmp/%UP_NAME%.tar"
if !errorlevel! neq 0 ( echo     ERROR: remote extract failed & exit /b 1 )

del /q "%UP_TAR%" 2>nul
echo     %UP_NAME% uploaded.
exit /b 0

:: ── Deploy: PROD_Data-Service ────────────────────────────────────────────────
:deploy_data
echo.
echo =============================================
echo  Deploying to PROD_Data-Service (%PROD_DATA_IP%)
echo =============================================

call :upload_project "%PROD_DATA_IP%" "%KEY_GCN%" "%OPENREALM_LOCAL%" "/home/ec2-user/openrealm"
if !errorlevel! neq 0 exit /b 1

call :upload_project "%PROD_DATA_IP%" "%KEY_GCN%" "%OPENREALM_DATA_LOCAL%" "/home/ec2-user/openrealm-data"
if !errorlevel! neq 0 exit /b 1

echo     Building openrealm (mvn clean install)...
ssh %SSH_OPTS% -i "%KEY_GCN%" %SSH_USER%@%PROD_DATA_IP% "mvn -B clean install -DskipTests -f /home/ec2-user/openrealm/pom.xml"
if !errorlevel! neq 0 ( echo     ERROR: openrealm build failed & exit /b 1 )

echo     Building openrealm-data (mvn clean package)...
ssh %SSH_OPTS% -i "%KEY_GCN%" %SSH_USER%@%PROD_DATA_IP% "mvn -B clean package -DskipTests -f /home/ec2-user/openrealm-data/pom.xml"
if !errorlevel! neq 0 ( echo     ERROR: openrealm-data build failed & exit /b 1 )

echo     Seeding NEW game-data + sprite files only (preserving live edits)...
:: cp -n (no-clobber) so editor saves on the live host survive deploys.
:: Only brand-new JSONs/PNGs in the repo get copied. To force-push a
:: repo file over a live one, ssh in and delete it on the host first.
ssh %SSH_OPTS% -i "%KEY_GCN%" %SSH_USER%@%PROD_DATA_IP% "sudo mkdir -p /opt/openrealm-data/data /opt/openrealm-data/sprites && sudo cp -n /home/ec2-user/openrealm-data/src/main/resources/data/*.json /opt/openrealm-data/data/ 2>/dev/null; sudo cp -n /home/ec2-user/openrealm-data/src/main/resources/entity/*.png /opt/openrealm-data/sprites/ 2>/dev/null; true"
if !errorlevel! neq 0 ( echo     ERROR: data/sprite seed failed & exit /b 1 )

echo     Bootstrapping /opt/openrealm-data/env (heal + idempotent upsert)...
:: env-bootstrap.sh handles CR-stripping, dedup, trailing-newline, and
:: delete-then-append upserts so the file converges to a single canonical
:: line per managed key. Preserves OPENREALM_RELOAD_TOKEN across reruns.
ssh %SSH_OPTS% -i "%KEY_GCN%" %SSH_USER%@%PROD_DATA_IP% "chmod +x /home/ec2-user/openrealm-data/env-bootstrap.sh && sudo /home/ec2-user/openrealm-data/env-bootstrap.sh"
if !errorlevel! neq 0 ( echo     ERROR: env bootstrap failed & exit /b 1 )

echo     Deploying openrealm-data.jar and restarting service...
ssh %SSH_OPTS% -i "%KEY_GCN%" %SSH_USER%@%PROD_DATA_IP% "sudo cp /home/ec2-user/openrealm-data/target/openrealm-data.jar /opt/openrealm-data/openrealm-data.jar && sudo systemctl restart openrealm-data"
if !errorlevel! neq 0 ( echo     ERROR: jar copy or service restart failed & exit /b 1 )

echo     Setting up nginx HTTPS reverse proxy...
ssh %SSH_OPTS% -i "%KEY_GCN%" %SSH_USER%@%PROD_DATA_IP% "chmod +x /home/ec2-user/openrealm-data/setup-nginx.sh; sudo /home/ec2-user/openrealm-data/setup-nginx.sh"
if !errorlevel! neq 0 ( echo     WARNING: nginx setup had errors ^(may need manual certbot run^) )

:: Reset errorlevel so the nginx warning doesn't poison subsequent calls
cmd /c "exit /b 0"

echo     PROD_Data-Service deployed.
exit /b 0

:: ── Read OPENREALM_RELOAD_TOKEN from data server into RELOAD_TOKEN var ───────
:: Uses a temp file rather than `for /f` backticks because `for /f` invokes
:: a child cmd /c that re-parses the line and mangles `-o key=value` flags
:: in SSH_OPTS (OpenSSH then errors: "no argument after stricthostkeychecking").
:fetch_reload_token
echo.
echo Fetching OPENREALM_RELOAD_TOKEN from data server...
set "RELOAD_TOKEN="
set "TOKEN_TMP=%TEMP%\openrealm-reload-token.txt"
del /q "%TOKEN_TMP%" 2>nul
ssh %SSH_OPTS% -i "%KEY_GCN%" %SSH_USER%@%PROD_DATA_IP% "sudo grep OPENREALM_RELOAD_TOKEN= /opt/openrealm-data/env | cut -d= -f2-" > "%TOKEN_TMP%"
if !errorlevel! neq 0 (
    echo     ERROR: ssh to data server failed while fetching token.
    exit /b 1
)
set /p RELOAD_TOKEN=<"%TOKEN_TMP%"
del /q "%TOKEN_TMP%" 2>nul
if "!RELOAD_TOKEN!"=="" (
    echo     ERROR: could not read OPENREALM_RELOAD_TOKEN from data server.
    echo            Run "deploy-remote.bat data" first to generate it.
    exit /b 1
)
echo     Token loaded ^(prefix=!RELOAD_TOKEN:~0,8!...^).
exit /b 0

:: ── Deploy: Game server (generic) ────────────────────────────────────────────
:: %1 = name, %2 = IP, %3 = key path
:: Requires RELOAD_TOKEN to be set (call fetch_reload_token first).
:deploy_game_server
set "GS_NAME=%~1"
set "GS_IP=%~2"
set "GS_KEY=%~3"

echo.
echo =============================================
echo  Deploying to %GS_NAME% (%GS_IP%)
echo =============================================

if not exist "%GS_KEY%" (
    echo     ERROR: SSH key not found: %GS_KEY%
    exit /b 1
)
if "!RELOAD_TOKEN!"=="" (
    echo     ERROR: RELOAD_TOKEN is empty - deploy_data must run first.
    exit /b 1
)

call :upload_project "%GS_IP%" "%GS_KEY%" "%OPENREALM_LOCAL%" "/home/ec2-user/openrealm"
if !errorlevel! neq 0 exit /b 1

echo     Building openrealm (mvn clean package)...
ssh %SSH_OPTS% -i "%GS_KEY%" %SSH_USER%@%GS_IP% "mvn -B clean package -DskipTests -f /home/ec2-user/openrealm/pom.xml"
if !errorlevel! neq 0 ( echo     ERROR: openrealm build failed & exit /b 1 )

echo     Upserting /opt/openrealm/env (token + admin port)...
:: Strip any existing OPENREALM_RELOAD_TOKEN / OPENREALM_ADMIN_PORT lines
:: and append fresh ones. Creates the file if missing. Idempotent.
ssh %SSH_OPTS% -i "%GS_KEY%" %SSH_USER%@%GS_IP% "sudo bash -c 'F=/opt/openrealm/env; mkdir -p /opt/openrealm; touch \"$F\"; sed -i \"/^OPENREALM_RELOAD_TOKEN=/d;/^OPENREALM_ADMIN_PORT=/d\" \"$F\"; echo OPENREALM_RELOAD_TOKEN=!RELOAD_TOKEN! >> \"$F\"; echo OPENREALM_ADMIN_PORT=%ADMIN_PORT% >> \"$F\"; chmod 600 \"$F\"'"
if !errorlevel! neq 0 ( echo     ERROR: env upsert failed & exit /b 1 )

echo     Deploying openrealm.jar and restarting service...
ssh %SSH_OPTS% -i "%GS_KEY%" %SSH_USER%@%GS_IP% "sudo cp /home/ec2-user/openrealm/target/openrealm-*-shaded.jar /opt/openrealm/openrealm.jar && sudo systemctl restart openrealm"
if !errorlevel! neq 0 ( echo     ERROR: jar copy or service restart failed & exit /b 1 )

echo     Verifying admin listener...
:: Best-effort ping; doesn't block the deploy if the SG hasn't opened 8088
:: yet. Use sudo curl on the box itself so we don't need an open SG rule.
ssh %SSH_OPTS% -i "%GS_KEY%" %SSH_USER%@%GS_IP% "for i in 1 2 3 4 5; do sleep 2; curl -fs -o /dev/null http://127.0.0.1:%ADMIN_PORT%/admin/ping && break; done; curl -fs http://127.0.0.1:%ADMIN_PORT%/admin/ping || echo '(admin listener not responding yet — check journalctl -u openrealm)'"

echo     %GS_NAME% deployed.
exit /b 0

:: ── Wire game servers into the data server's OPENREALM_GAME_SERVERS env ─────
:: %1 = US IP (EU decommissioned; add back as a 2nd arg + comma when restored)
:wire_game_servers_into_data
set "US_IP=%~1"
echo.
echo Wiring game servers into data service OPENREALM_GAME_SERVERS...
set "GS_LIST=us-east=http://%US_IP%:%ADMIN_PORT%/admin/reloadGameData"
ssh %SSH_OPTS% -i "%KEY_GCN%" %SSH_USER%@%PROD_DATA_IP% "sudo bash -c 'F=/opt/openrealm-data/env; sed -i \"/^OPENREALM_GAME_SERVERS=/d\" \"$F\"; echo OPENREALM_GAME_SERVERS=%GS_LIST% >> \"$F\"; chmod 600 \"$F\"; systemctl restart openrealm-data'"
if !errorlevel! neq 0 ( echo     ERROR: failed to wire game servers in data env & exit /b 1 )
echo     OPENREALM_GAME_SERVERS=%GS_LIST%
echo     Data service restarted.
exit /b 0

:fail
echo.
echo =============================================
echo  Deployment FAILED
echo =============================================
exit /b 1
