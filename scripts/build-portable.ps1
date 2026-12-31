param([switch]$SkipTests)

$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'windows-toolchain.ps1')
. (Join-Path $PSScriptRoot 'portable-common.ps1')

$toolchain = Initialize-WindowsToolchain
$paths = Get-PortablePaths
Write-Host "工具链：node $($toolchain.NodeVersion)，npm $($toolchain.NpmVersion)，rustc $($toolchain.RustcVersion)，MSVC $($toolchain.VcToolsVersion)，Windows SDK $($toolchain.WindowsSdkVersion)"

Invoke-PackageBuild -Toolchain $toolchain -SkipTests:$SkipTests
Update-Licenses -Toolchain $toolchain

$package = Get-Content -LiteralPath (Join-Path $paths.RepoRoot 'package.json') -Raw -Encoding UTF8 | ConvertFrom-Json
$version = [string]$package.version
New-Item -ItemType Directory -Force -Path $paths.ReleaseRoot | Out-Null
$folderName = 'Nextflux-Portable-x64'
$outDir = New-PortableDirectory -Version $version -Variant 'standard' -FolderName $folderName -ExeSource $paths.ExeSource
Assert-PortableDirectoryClean -Directory $outDir
New-PortableZip -SevenZip $toolchain.SevenZip -ReleaseRoot $paths.ReleaseRoot -FolderName $folderName -ZipName ('Nextflux-Portable_' + $version + '_x64.zip')
Update-Sha256Manifest -ReleaseRoot $paths.ReleaseRoot

Write-Host "标准便携版已生成：$outDir"
Write-Host "ZIP：$(Join-Path $paths.ReleaseRoot ('Nextflux-Portable_' + $version + '_x64.zip'))"
Write-Host "SHA256：$(Join-Path $paths.ReleaseRoot 'SHA256SUMS.txt')"

