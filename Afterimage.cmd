@echo off
rem Opens Afterimage in its own window, without tabs or an address bar.
setlocal
set "PAGE=%~dp0index.html"
for %%B in (
  "%ProgramFiles%\Google\Chrome\Application\chrome.exe"
  "%ProgramFiles(x86)%\Google\Chrome\Application\chrome.exe"
  "%LocalAppData%\Google\Chrome\Application\chrome.exe"
  "%ProgramFiles(x86)%\Microsoft\Edge\Application\msedge.exe"
  "%ProgramFiles%\Microsoft\Edge\Application\msedge.exe"
) do if exist %%B (
  start "" %%B "--app=file:///%PAGE:\=/%"
  exit /b
)
rem Neither Chrome nor Edge was found, so use whatever opens web pages.
start "" "%PAGE%"
