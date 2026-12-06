@echo off
REM CogSeed source launcher with isolated runtime variants.
setlocal EnableExtensions EnableDelayedExpansion
set "APP_DIR=%~dp0"
if "%APP_DIR:~-1%"=="\" set "APP_DIR=%APP_DIR:~0,-1%"
set "VARIANT="

:parse_args
if "%~1"=="" goto args_done
set "ARG=%~1"
if "!ARG!"=="--help" goto usage_ok
if "!ARG!"=="-h" goto usage_ok
echo [CogSeed] Unknown argument: !ARG! 1>&2
goto usage_error

:args_done
if defined NODE_OPTIONS (
  echo [CogSeed] Inherited NODE_OPTIONS is not allowed in the source launcher. 1>&2
  exit /b 2
)

REM ELECTRON_RUN_AS_NODE makes the Electron binary run as plain Node, and it is
REM inherited from whichever shell or IDE launched this script. Never let it
REM leak into the app: `require('electron').app` is undefined in that mode and
REM startup fails on the first isPackaged read. run.sh carries the same guard.
set "ELECTRON_RUN_AS_NODE="

if not exist "%APP_DIR%\package.json" (
  echo [CogSeed] %APP_DIR%\package.json not found; check the project directory layout. 1>&2
  exit /b 1
)

set "COGSEED_BUILD_CHANNEL=dev"
for /f "delims=" %%G in ('git -C "%APP_DIR%" rev-parse HEAD 2^>nul') do set "COGSEED_BUILD_COMMIT=%%G"
set "COGSEED_BUILD_DIRTY=0"
for /f "delims=" %%G in ('git -C "%APP_DIR%" status --porcelain 2^>nul') do set "COGSEED_BUILD_DIRTY=1"
for /f "delims=" %%G in ('powershell -NoLogo -NoProfile -Command "[DateTime]::UtcNow.ToString('o')"') do set "COGSEED_BUILD_TIME=%%G"
echo [CogSeed] Build identity: !COGSEED_BUILD_CHANNEL! !COGSEED_BUILD_COMMIT! dirty=!COGSEED_BUILD_DIRTY!

node --version >nul 2>nul
if errorlevel 1 (
  echo [CogSeed] Node.js is unavailable; preparing the pinned bundled runtime...
  powershell -NoLogo -NoProfile -ExecutionPolicy Bypass -File "%APP_DIR%\scripts\bootstrap-node.ps1"
  if errorlevel 1 exit /b 1
  set "RUNTIME_KEY=win32-x64"
  if /I "%PROCESSOR_ARCHITECTURE%"=="ARM64" set "RUNTIME_KEY=win32-arm64"
  if /I "%PROCESSOR_ARCHITEW6432%"=="ARM64" set "RUNTIME_KEY=win32-arm64"
  set "PATH=%APP_DIR%\resources\runtime\node\!RUNTIME_KEY!;%PATH%"
)
node --version >nul 2>nul
if errorlevel 1 (
  echo [CogSeed] Node.js is still unavailable after bootstrap. 1>&2
  exit /b 1
)

REM The first three lines are the variant, display name and log path.
REM Remaining lines contain validated loopback debugger options.
set "DEBUG_ARGS="
set /a FIELD=0
for /f "usebackq delims=" %%G in (`node "%APP_DIR%\scripts\lib\source-launch.cjs" "%APP_DIR%"`) do (
  set /a FIELD+=1
  if !FIELD! equ 1 set "VARIANT=%%G"
  if !FIELD! gtr 3 set "DEBUG_ARGS=!DEBUG_ARGS! %%G"
)
if not defined VARIANT exit /b 2
set "COGSEED_RUNTIME_VARIANT=!VARIANT!"
echo [CogSeed] Starting source runtime: !VARIANT!

call node "%APP_DIR%\scripts\ensure-deps.cjs"
if errorlevel 1 exit /b 1
call node "%APP_DIR%\scripts\ensure-sqlite-electron-abi.mjs"
if errorlevel 1 exit /b 1
call node "%APP_DIR%\scripts\prepare-source-runtime.cjs" --variant=!VARIANT!
if errorlevel 1 exit /b 1

pushd "%APP_DIR%"
call npm run start:electron -- !DEBUG_ARGS! --cogseed-runtime-variant=!VARIANT!
set "RC=%ERRORLEVEL%"
popd
exit /b %RC%

:usage_error
echo Usage: run.cmd 1>&2
exit /b 2

:usage_ok
echo Usage: run.cmd
echo This worktree uses the source runtime identity in package.json.
exit /b 0
