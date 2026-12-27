@echo off
rem Command line of the app. Electron runs here only as Node.js, without a window.
setlocal
set ELECTRON_RUN_AS_NODE=1
"%~dp0..\..\PDF.exe" "%~dp0..\app.asar\dist\cli.cjs" %*
