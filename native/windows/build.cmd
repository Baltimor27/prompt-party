@echo off
setlocal
cd /d "%~dp0..\.."
if exist .audio-helper\PromptPartyAudio.exe exit /b 0
if not exist .audio-helper mkdir .audio-helper
if defined VCToolsInstallDir goto compile
set "vswhere=%ProgramFiles(x86)%\Microsoft Visual Studio\Installer\vswhere.exe"
if not exist "%vswhere%" goto missing
for /f "usebackq tokens=*" %%i in (`"%vswhere%" -latest -products * -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath`) do set "vs=%%i"
if not defined vs goto missing
call "%vs%\Common7\Tools\VsDevCmd.bat" -arch=x64 -host_arch=x64
if errorlevel 1 exit /b 1
:compile
cl.exe /nologo /std:c++17 /EHsc /DUNICODE /D_UNICODE /D_WIN32_WINNT=0x0A00 /O2 /MT /utf-8 /Fo.audio-helper\AudioCapture.obj /Fe.audio-helper\PromptPartyAudio.exe native\windows\AudioCapture.cpp ole32.lib mmdevapi.lib user32.lib
exit /b %errorlevel%
:missing
echo Install Visual Studio Build Tools with Desktop development with C++ and Windows 11 SDK.
exit /b 1
