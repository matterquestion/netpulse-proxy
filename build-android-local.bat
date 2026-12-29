@echo off
setlocal
cd /d "%~dp0"

set "JAVA_HOME=%~dp0.toolchain\jdk-17"
set "ANDROID_HOME=%LOCALAPPDATA%\Android\Sdk"
set "GRADLE_USER_HOME=%USERPROFILE%\.gradle"
set "PATH=%JAVA_HOME%\bin;%PATH%"

echo [1/3] Building web frontend...
call npm run build:web
if errorlevel 1 exit /b 1

echo [2/3] Syncing Capacitor Android project...
call npx cap sync android
if errorlevel 1 exit /b 1

echo [3/3] Assembling Android Debug APK...
cd android
call gradlew.bat assembleDebug
if errorlevel 1 exit /b 1

echo.
echo APK ready at:
echo %~dp0android\app\build\outputs\apk\debug\app-debug.apk
endlocal
