param(
    [string]$RuntimeArchive = '',
    [string]$RuntimeVersion = '159.0.4402.78',
    [string]$RuntimeSourceUrl = 'https://msedge.sf.dl.delivery.mp.microsoft.com/filestreamingservice/files/bedba21e-005c-4139-81c2-3d01146d4940/Microsoft.WebView2.FixedVersionRuntime.159.0.4402.78.x64.cab',
    [switch]$SkipTests,
    [switch]$SkipBuild
)

$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'windows-toolchain.ps1')
. (Join-Path $PSScriptRoot 'portable-common.ps1')

$toolchain = Initialize-WindowsToolchain
$paths = Get-PortablePaths
if ([string]::IsNullOrWhiteSpace($RuntimeArchive)) {
    $RuntimeArchive = Join-Path $paths.WorkspaceRoot ('.cache\webview2\Microsoft.WebView2.FixedVersionRuntime.' + $RuntimeVersion + '.x64.cab')
}
if (-not (Test-Path -LiteralPath $RuntimeArchive -PathType Leaf)) {
    throw "未找到官方 WebView2 Fixed Runtime CAB：$RuntimeArchive。请从 Microsoft 官方分发页面下载对应版本并传入 -RuntimeArchive，或放到 .cache\webview2\。"
}

if (-not $SkipBuild) {
    Invoke-PackageBuild -Toolchain $toolchain -SkipTests:$SkipTests
} elseif (-not (Test-Path -LiteralPath $paths.ExeSource -PathType Leaf)) {
    throw "-SkipBuild 需要已存在的 Release EXE：$($paths.ExeSource)"
}
Update-Licenses -Toolchain $toolchain

$cacheRoot = Join-Path $paths.WorkspaceRoot '.cache\webview2'
New-Item -ItemType Directory -Force -Path $cacheRoot | Out-Null
$extractRoot = Join-Path $cacheRoot ('extract-' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Force -Path $extractRoot | Out-Null
try {
    Write-Host '解压 WebView2 Fixed Runtime CAB...'
    & $toolchain.SevenZip x $RuntimeArchive ("-o$extractRoot") -y | Out-Null
    if ($LASTEXITCODE -ne 0) { throw 'WebView2 Runtime CAB 解压失败' }
    $wvExe = Get-ChildItem -LiteralPath $extractRoot -Recurse -Filter 'msedgewebview2.exe' -File | Select-Object -First 1
    if (-not $wvExe) { throw 'CAB 中未找到 msedgewebview2.exe' }
    $runtimeDir = $wvExe.Directory.FullName
    $fileVersion = (Get-Item -LiteralPath $wvExe.FullName).VersionInfo.FileVersion
    if ($fileVersion -notlike ($RuntimeVersion + '*')) { throw "WebView2 Runtime 版本不符：期望 $RuntimeVersion，实际 $fileVersion" }
    $headers = (& $toolchain.Dumpbin /headers $wvExe.FullName 2>&1 | Out-String)
    if ($headers -notmatch 'machine \(x64\)') { throw 'WebView2 Fixed Runtime 不是 x64 架构' }
    $baseName = [IO.Path]::GetFileNameWithoutExtension($RuntimeArchive)
    if ($baseName -notmatch [regex]::Escape($RuntimeVersion) -or $baseName -notmatch 'x64') { throw 'RuntimeArchive 文件名必须包含版本号与 x64' }
    $archiveHash = (Get-FileHash -LiteralPath $RuntimeArchive -Algorithm SHA256).Hash.ToLowerInvariant()
    $package = Get-Content -LiteralPath (Join-Path $paths.RepoRoot 'package.json') -Raw -Encoding UTF8 | ConvertFrom-Json
    $version = [string]$package.version
    New-Item -ItemType Directory -Force -Path $paths.ReleaseRoot | Out-Null
    $folderName = 'Nextflux-Portable-Full-x64'
    $outDir = New-PortableDirectory -Version $version -Variant 'full' -FolderName $folderName -ExeSource $paths.ExeSource -RuntimeVersion $RuntimeVersion -RuntimeSourceUrl $RuntimeSourceUrl -RuntimeArchiveHash $archiveHash -RuntimeSourceDir $runtimeDir
    Assert-PortableDirectoryClean -Directory $outDir
    New-PortableZip -SevenZip $toolchain.SevenZip -ReleaseRoot $paths.ReleaseRoot -FolderName $folderName -ZipName ('Nextflux-Portable-Full_' + $version + '_x64.zip')
    Update-Sha256Manifest -ReleaseRoot $paths.ReleaseRoot
    Write-Host "完整便携版已生成：$outDir"
    Write-Host "ZIP：$(Join-Path $paths.ReleaseRoot ('Nextflux-Portable-Full_' + $version + '_x64.zip'))"
    Write-Host "Runtime CAB SHA-256：$archiveHash"
} finally {
    if (Test-Path -LiteralPath $extractRoot) { Remove-Item -LiteralPath $extractRoot -Recurse -Force -ErrorAction SilentlyContinue }
}

