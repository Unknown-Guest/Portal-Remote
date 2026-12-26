# Builds the add-on with the C# compiler that comes with Windows. -Testing lets a test reach it from any session.
param([string]$Out = 'dist-unlock', [switch]$Testing)
$ErrorActionPreference = 'Stop'
$csc = "$env:WINDIR\Microsoft.NET\Framework64\v4.0.30319\csc.exe"
New-Item -ItemType Directory -Force $Out | Out-Null
$options = @('/nologo', '/target:winexe', '/platform:x64', '/optimize+', '/warn:4',
  "/out:$Out\PortalRemoteUnlock.exe", "/win32manifest:$PSScriptRoot\app.manifest", "/win32icon:$PSScriptRoot\..\build\icon.ico",
  '/r:System.dll', '/r:System.Core.dll', '/r:System.Drawing.dll', '/r:System.Windows.Forms.dll', '/r:System.ServiceProcess.dll', '/r:System.Web.Extensions.dll')
if ($Testing) { $options += '/define:TESTING' }
& $csc $options "$PSScriptRoot\Unlock.cs"
if ($LASTEXITCODE -ne 0) { throw 'The add-on did not build' }
