@echo off
setlocal EnableDelayedExpansion
REM ===========================================================================
REM  Force-push local JSON edits up to PROD data server, bypassing the
REM  deploy-remote.bat `cp -n` no-clobber seed behavior.
REM
REM  Why this is needed:
REM    - WinSCP/scp on the source files often fails with an in-use error
REM      because the local openrealm-data process or its file watcher is
REM      holding the JSON open.
REM    - This script snapshots the files via `copy /Y` first (which uses
REM      shared-read access and works even when the source is locked),
REM      then PSCPs the snapshot.
REM    - The remote service is briefly stopped and restarted around the
REM      copy so the JVM picks up the new files cleanly.
REM
REM  Usage:
REM    push-data.bat                            (tiles + setpieces + animations)
REM    push-data.bat tiles                      (just one)
REM    push-data.bat tiles setpieces game-items (arbitrary set)
REM ===========================================================================

set "REPO_DIR=%~dp0"
if "%REPO_DIR:~-1%"=="\" set "REPO_DIR=%REPO_DIR:~0,-1%"

set "PROD_IP=98.95.5.4"
set "SSH_USER=ec2-user"
set "SSH_KEY=%USERPROFILE%\Documents\GitHub\global-compute.net\src\main\resources\gcn.rsa"
set "SSH_OPTS=-o StrictHostKeyChecking=no -o LogLevel=ERROR"

set "LOCAL_DATA=%REPO_DIR%\src\main\resources\data"
set "REMOTE_DATA=/opt/openrealm-data/data"

REM Default file set when no args passed
if "%~1"=="" (
    set "FILES=tiles setpieces animations"
) else (
    set "FILES=%*"
)

REM ---- Snapshot to a temp dir so the local service's file lock can't
REM      block the read. copy /Y with the file already-open succeeds where
REM      WinSCP's direct read does not. ----
set "TMP_DIR=%TEMP%\openrealm-push-%RANDOM%"
mkdir "%TMP_DIR%" 2>nul
echo Snapshotting local files to %TMP_DIR%...
for %%F in (%FILES%) do (
    set "BASENAME=%%F"
    if "!BASENAME:~-5!" neq ".json" set "BASENAME=!BASENAME!.json"
    if not exist "%LOCAL_DATA%\!BASENAME!" (
        echo     ERROR: %LOCAL_DATA%\!BASENAME! not found, skipping
    ) else (
        copy /Y "%LOCAL_DATA%\!BASENAME!" "%TMP_DIR%\!BASENAME!" >nul
        if !errorlevel! neq 0 (
            echo     ERROR: snapshot copy of !BASENAME! failed
            rmdir /S /Q "%TMP_DIR%"
            exit /b 1
        )
        echo     snapshot ok: !BASENAME!
    )
)

REM ---- Stop remote service so the live JVM doesn't see half-swapped files
echo.
echo Stopping remote openrealm-data...
ssh %SSH_OPTS% -i "%SSH_KEY%" %SSH_USER%@%PROD_IP% "sudo systemctl stop openrealm-data"
if !errorlevel! neq 0 (
    echo     ERROR: remote stop failed
    rmdir /S /Q "%TMP_DIR%"
    exit /b 1
)

REM ---- SCP each snapshot to /tmp on the remote, then sudo mv into the data
REM      dir + chown so the service user can read them after restart.
echo Uploading to %PROD_IP%:%REMOTE_DATA%/...
for %%F in (%FILES%) do (
    set "BASENAME=%%F"
    if "!BASENAME:~-5!" neq ".json" set "BASENAME=!BASENAME!.json"
    if exist "%TMP_DIR%\!BASENAME!" (
        scp %SSH_OPTS% -i "%SSH_KEY%" "%TMP_DIR%\!BASENAME!" "%SSH_USER%@%PROD_IP%:/tmp/!BASENAME!"
        if !errorlevel! neq 0 (
            echo     ERROR: scp !BASENAME! failed
            ssh %SSH_OPTS% -i "%SSH_KEY%" %SSH_USER%@%PROD_IP% "sudo systemctl start openrealm-data"
            rmdir /S /Q "%TMP_DIR%"
            exit /b 1
        )
        ssh %SSH_OPTS% -i "%SSH_KEY%" %SSH_USER%@%PROD_IP% "sudo mv /tmp/!BASENAME! %REMOTE_DATA%/!BASENAME! && sudo chown ec2-user:ec2-user %REMOTE_DATA%/!BASENAME!"
        if !errorlevel! neq 0 (
            echo     ERROR: remote mv/chown !BASENAME! failed
            ssh %SSH_OPTS% -i "%SSH_KEY%" %SSH_USER%@%PROD_IP% "sudo systemctl start openrealm-data"
            rmdir /S /Q "%TMP_DIR%"
            exit /b 1
        )
        echo     uploaded: !BASENAME!
    )
)

REM ---- Start service
echo.
echo Starting remote openrealm-data...
ssh %SSH_OPTS% -i "%SSH_KEY%" %SSH_USER%@%PROD_IP% "sudo systemctl start openrealm-data"
if !errorlevel! neq 0 (
    echo     ERROR: remote start failed
    rmdir /S /Q "%TMP_DIR%"
    exit /b 1
)

rmdir /S /Q "%TMP_DIR%"
echo.
echo Done. Pushed: %FILES%
exit /b 0
