<#
.SYNOPSIS
  Builds Brave's adblock-rust engine to wasm, bakes YouTube scriptlets into the
  app's userscript, runs the checks and packages app + service into an .ipk.

.PARAMETER Install
  Also install and launch on the given ares device (e.g. -Install tv).

.PARAMETER SkipWasm
  Reuse the existing service/pkg output.

.PARAMETER UpdateLists
  Re-download Brave's default filter lists and resources before building.

.PARAMETER E2E
  After packaging, play videos in the webOS simulator and fail if any ad runs.

.EXAMPLE
  .\scripts\build.ps1
  .\scripts\build.ps1 -UpdateLists -E2E
  .\scripts\build.ps1 -Install tv
#>
param(
    [string]$Install,
    [switch]$SkipWasm,
    [switch]$UpdateLists,
    [switch]$E2E
)

$ErrorActionPreference = 'Stop'
$Root = Split-Path -Parent $PSScriptRoot
$Kits = Join-Path $Root 'kits'
# Node 16 matches the JS service runtime on webOS 24/25; the webOS CLI and the
# build tools need Node >= 20.
$Node16 = Join-Path $Kits 'node-v16.20.2-win-x64/node.exe'
$CliNode = Get-ChildItem $Kits -Directory -Filter 'node-v2*-win-x64' -ErrorAction SilentlyContinue |
    Sort-Object Name -Descending | Select-Object -First 1
if (-not $CliNode) { throw "Node >= 20 not found in $Kits" }
$env:PATH = "$($CliNode.FullName);$env:PATH"
$Node = Join-Path $CliNode.FullName 'node.exe'
$AppId = 'com.brave.youtube'

function Run($exe, [string[]]$argv) {
    # Native tools log progress on stderr; only the exit code means failure.
    $ErrorActionPreference = 'Continue'
    & $exe @argv
    if ($LASTEXITCODE -ne 0) { throw "$exe failed with exit code $LASTEXITCODE" }
}

Push-Location $Root
try {
    if (-not $SkipWasm) {
        Write-Host '== wasm (adblock-rust, MVP features for Node 16 on webOS 24/25)'
        # Rust's prebuilt wasm std uses encodings Node 16 (V8 9.4) rejects, so
        # std is rebuilt for MVP plus the post-MVP features V8 9.4 supports.
        $env:RUSTFLAGS = '-C target-cpu=mvp -C target-feature=+mutable-globals,+sign-ext,+nontrapping-fptoint,+bulk-memory'
        try {
            Run cargo @('+nightly', 'build', '-Z', 'build-std=std,panic_abort', '-p', 'adblock-wasm',
                '--manifest-path', 'rust/Cargo.toml', '--target', 'wasm32-unknown-unknown', '--release',
                '--target-dir', 'rust/target/wasm-mvp')
        } finally {
            Remove-Item Env:RUSTFLAGS
        }
        Run wasm-bindgen @('--target', 'nodejs', '--no-typescript', '--out-dir', 'service/pkg',
            'rust/target/wasm-mvp/wasm32-unknown-unknown/release/adblock_wasm.wasm')
    }

    if ($UpdateLists -or -not (Test-Path 'service/lists/manifest.json')) {
        Write-Host '== filter lists (Brave defaults)'
        Run $Node @('tools/fetch-lists.js')
    }

    Write-Host '== checks'
    Run $Node16 @('tools/engine-check.js')
    Run $Node16 @('tools/test-service.js')
    Run $Node @('tools/make-icons.js')
    Run $Node @('tools/gen-userscript.js')
    Run $Node @('tools/test-userscript.js')

    Write-Host '== package'
    # The service's runtime data dir must not be shipped.
    Remove-Item -Recurse -Force 'service/data' -ErrorAction SilentlyContinue
    New-Item -ItemType Directory -Force dist | Out-Null
    Run ares-package @('--no-minify', '-o', 'dist', 'app', 'service')
    $ipk = Get-ChildItem dist -Filter "$AppId*.ipk" | Sort-Object LastWriteTime -Descending | Select-Object -First 1
    Write-Host "built $($ipk.FullName) ($([math]::Round($ipk.Length / 1MB, 1)) MB)"

    if ($E2E) {
        Write-Host '== e2e in simulator'
        $shots = Join-Path $Root 'dist/e2e'
        New-Item -ItemType Directory -Force $shots | Out-Null
        Push-Location $shots
        try { Run $Node @((Join-Path $Root 'tools/e2e.js')) } finally { Pop-Location }
    }

    if ($Install) {
        Write-Host "== install on $Install"
        Run ares-install @('--device', $Install, $ipk.FullName)
        Run ares-launch @('--device', $Install, $AppId)
    }
}
finally {
    Pop-Location
}
