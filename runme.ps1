# Runs the app in the webOS TV simulator (kits\webOS_TV_*), with the JS
# service registered and the userscript injected the way a real TV's WAM does
# (the simulator itself ignores webOSUserScripts). See README "Simulator".
#   .\runme.ps1              Brave Shields on
#   .\runme.ps1 -NoShields   control run without the userscript
param([switch]$NoShields)
$ErrorActionPreference = 'Stop'
$Kits = Join-Path $PSScriptRoot 'kits'
$CliNode = Get-ChildItem $Kits -Directory -Filter 'node-v2*-win-x64' -ErrorAction SilentlyContinue |
    Sort-Object Name -Descending | Select-Object -First 1
if (-not $CliNode) { throw "Node >= 20 not found in $Kits" }
$simArgs = @((Join-Path $PSScriptRoot 'tools/sim.js'))
if ($NoShields) { $simArgs += '--no-inject' }
& (Join-Path $CliNode.FullName 'node.exe') @simArgs
