$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'windows-toolchain.ps1')
. (Join-Path $PSScriptRoot 'portable-common.ps1')
$toolchain = Initialize-WindowsToolchain
$paths = Get-PortablePaths
# Debug builds only honor NEXTFLUX_DEV_DATA_DIR; release builds ignore it.
$env:NEXTFLUX_DEV_DATA_DIR = Join-Path $paths.RepoRoot '.desktop-dev-data'
New-Item -ItemType Directory -Force -Path $env:NEXTFLUX_DEV_DATA_DIR | Out-Null
Write-Host "开发测试数据目录：$env:NEXTFLUX_DEV_DATA_DIR"
Push-Location $paths.RepoRoot
try {
    & $toolchain.Npm run tauri -- dev
    if ($LASTEXITCODE -ne 0) { throw 'tauri dev 失败' }
} finally {
    Pop-Location
}

