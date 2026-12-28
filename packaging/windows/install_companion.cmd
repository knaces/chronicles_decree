@echo off
rem Installs the optional compression companion. Needs Node.js 20 or newer.
rem Arguments are passed on, for example: -data D:\chronicles-data
"%~dp0chronicles-decree.exe" -companion-setup %*
set "code=%errorlevel%"
pause
exit /b %code%
