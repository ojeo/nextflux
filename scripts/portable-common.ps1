Set-StrictMode -Version Latest

$script:PortableRepoRoot = Split-Path -Parent $PSScriptRoot

function Get-PortablePaths {
    $repo = $script:PortableRepoRoot
    $workspace = Split-Path -Parent $repo
    $releaseRoot = Join-Path $workspace 'release'
    [pscustomobject]@{
        RepoRoot    = $repo
        WorkspaceRoot = $workspace
        ReleaseRoot = $releaseRoot
        ExeSource   = (Join-Path $repo 'src-tauri\target\release\nextflux.exe')
    }
}

function Invoke-PackageBuild {
    param($Toolchain, [switch]$SkipTests)
    $paths = Get-PortablePaths
    Push-Location $paths.RepoRoot
    try {
        if (-not (Test-Path -LiteralPath (Join-Path $paths.RepoRoot 'node_modules'))) {
            Write-Host 'node_modules 不存在，执行 npm ci...'
            & $Toolchain.Npm ci
            if ($LASTEXITCODE -ne 0) { throw 'npm ci 失败' }
        }
        if (-not $SkipTests) {
            Write-Host '执行前端单元测试...'
            & $Toolchain.Npm test
            if ($LASTEXITCODE -ne 0) { throw 'npm test 失败' }
        }
        Write-Host '执行 Tauri Release 构建（--no-bundle）...'
        & $Toolchain.Npm run tauri -- build --no-bundle
        if ($LASTEXITCODE -ne 0) { throw 'Tauri Release 构建失败' }
    } finally {
        Pop-Location
    }
    if (-not (Test-Path -LiteralPath $paths.ExeSource -PathType Leaf)) {
        throw "未找到 Release EXE：$($paths.ExeSource)"
    }
}

function Update-Licenses {
    param($Toolchain)
    $paths = Get-PortablePaths
    Push-Location $paths.RepoRoot
    try {
        & $Toolchain.Node (Join-Path $paths.RepoRoot 'scripts\generate-licenses.mjs')
        if ($LASTEXITCODE -ne 0) { throw '第三方许可证清单生成失败' }
    } finally {
        Pop-Location
    }
}

function Write-Utf8File {
    param([string]$Path, [string]$Text)
    [IO.File]::WriteAllText($Path, $Text, [Text.UTF8Encoding]::new($false))
}

function New-PortableDirectory {
    param(
        [string]$Version,
        [ValidateSet('standard', 'full')] [string]$Variant,
        [string]$FolderName,
        [string]$ExeSource,
        [string]$RuntimeVersion = '',
        [string]$RuntimeSourceUrl = '',
        [string]$RuntimeArchiveHash = '',
        [string]$RuntimeSourceDir = ''
    )
    $paths = Get-PortablePaths
    if (-not (Test-Path -LiteralPath $ExeSource -PathType Leaf)) { throw "EXE 不存在：$ExeSource" }
    $outDir = Join-Path $paths.ReleaseRoot $FolderName
    if (Test-Path -LiteralPath $outDir) { Remove-Item -LiteralPath $outDir -Recurse -Force }
    New-Item -ItemType Directory -Force -Path $outDir | Out-Null
    Copy-Item -LiteralPath $ExeSource -Destination (Join-Path $outDir 'Nextflux.exe')
    Copy-Item -LiteralPath (Join-Path $paths.RepoRoot 'packaging\README.txt') -Destination (Join-Path $outDir 'README.txt')
    $licDir = Join-Path $outDir 'LICENSES'
    New-Item -ItemType Directory -Force -Path $licDir | Out-Null
    Copy-Item -Path (Join-Path $paths.RepoRoot 'LICENSES\*') -Destination $licDir -Recurse -Force
    if ($Variant -eq 'full') {
        if (-not (Test-Path -LiteralPath $RuntimeSourceDir -PathType Container)) { throw "WebView2 Runtime 目录不存在：$RuntimeSourceDir" }
        $runtimeParent = Join-Path $outDir 'runtime'
        New-Item -ItemType Directory -Force -Path $runtimeParent | Out-Null
        $runtimeDest = Join-Path $runtimeParent 'WebView2'
        Copy-Item -LiteralPath $RuntimeSourceDir -Destination $runtimeDest -Recurse -Force
        Write-Utf8File -Path (Join-Path $runtimeDest 'VERSION.txt') -Text ($RuntimeVersion + "`n" + 'Source: Microsoft Edge WebView2 official Fixed Version distribution' + "`n" + 'Download: ' + $RuntimeSourceUrl + "`n" + 'CAB SHA-256: ' + $RuntimeArchiveHash + "`n")
        $manifest = Get-ChildItem -LiteralPath $RuntimeSourceDir -Filter '*.manifest' -File | Select-Object -First 1
        if ($manifest) { Copy-Item -LiteralPath $manifest.FullName -Destination (Join-Path $licDir 'WebView2-FixedRuntime-manifest.xml') }
        $showLic = Join-Path $RuntimeSourceDir 'show_third_party_software_licenses.bat'
        if (Test-Path -LiteralPath $showLic) { Copy-Item -LiteralPath $showLic -Destination (Join-Path $licDir 'WebView2-show_third_party_software_licenses.bat') }
        $licenseNotice = @(
            'Microsoft Edge WebView2 Fixed Version Runtime',
            'Version: ' + $RuntimeVersion,
            'Architecture: x64',
            'Source: ' + $RuntimeSourceUrl,
            'CAB SHA-256: ' + $RuntimeArchiveHash,
            '',
            'This runtime is redistributed unmodified as part of the official Microsoft Edge WebView2 Fixed Version package.',
            'License terms and third-party notices are provided by Microsoft in the runtime package.',
            'Run runtime\WebView2\show_third_party_software_licenses.bat or the copy in LICENSES to view bundled third-party licenses.',
            'Official distribution documentation: https://learn.microsoft.com/microsoft-edge/webview2/concepts/distribution',
            ''
        ) -join "`n"
        Write-Utf8File -Path (Join-Path $licDir 'WebView2-FixedRuntime-LICENSE.txt') -Text $licenseNotice
    }
    $variantLine = if ($Variant -eq 'full') { 'Full (bundled Microsoft Edge WebView2 Fixed Version Runtime)' } else { 'Standard (system Evergreen Microsoft Edge WebView2 Runtime)' }
    $versionLines = @()
    $versionLines += 'Nextflux Desktop Portable ' + $Version
    $versionLines += 'Variant: ' + $variantLine
    $versionLines += 'Platform: Windows 10/11 x64'
    $versionLines += 'Build time (UTC): ' + (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ')
    $versionLines += 'Executable: Nextflux.exe'
    $versionLines += 'Portable data directory: data\ (created on first launch; not shipped in the archive)'
    if ($Variant -eq 'full') {
        $versionLines += 'WebView2 Fixed Runtime: ' + $RuntimeVersion + ' x64'
        $versionLines += 'WebView2 Runtime source: ' + $RuntimeSourceUrl
        $versionLines += 'WebView2 Runtime CAB SHA-256: ' + $RuntimeArchiveHash
    } else {
        $versionLines += 'WebView2 Fixed Runtime: not bundled (system Evergreen required)'
    }
    $versionLines += 'No installer, no service, no scheduled task, no file association.'
    Write-Utf8File -Path (Join-Path $outDir 'VERSION.txt') -Text (($versionLines -join "`n") + "`n")
    return $outDir
}

function Assert-PortableDirectoryClean {
    param([string]$Directory)
    if (Test-Path -LiteralPath (Join-Path $Directory 'data')) { throw "发布目录包含 data/，拒绝打包：$Directory" }
    $forbidden = Get-ChildItem -LiteralPath $Directory -Recurse -File | Where-Object {
        $_.Name -eq 'instance.lock' -or $_.Name -eq 'window-state.json' -or $_.Name -like 'account-*.bin' -or $_.Name -eq 'ai-provider.bin' -or $_.Extension -eq '.log'
    }
    if ($forbidden) { throw "发布目录包含运行数据文件：$($forbidden[0].FullName)" }
}

function New-PortableZip {
    param([string]$SevenZip, [string]$ReleaseRoot, [string]$FolderName, [string]$ZipName)
    $zip = Join-Path $ReleaseRoot $ZipName
    if (Test-Path -LiteralPath $zip) { Remove-Item -LiteralPath $zip -Force }
    Push-Location $ReleaseRoot
    try {
        Write-Host "生成 ZIP：$ZipName ..."
        & $SevenZip a -tzip -mx=5 -y $zip $FolderName | Out-Null
        if ($LASTEXITCODE -ne 0) { throw "7-Zip 打包失败：$ZipName" }
    } finally {
        Pop-Location
    }
}

function Update-Sha256Manifest {
    param([string]$ReleaseRoot)
    $files = @()
    $files += Get-ChildItem -LiteralPath $ReleaseRoot -File -Filter 'Nextflux-Portable*.zip' -ErrorAction SilentlyContinue
    foreach ($folder in @('Nextflux-Portable-x64', 'Nextflux-Portable-Full-x64')) {
        $exe = Join-Path $ReleaseRoot (Join-Path $folder 'Nextflux.exe')
        if (Test-Path -LiteralPath $exe -PathType Leaf) { $files += Get-Item -LiteralPath $exe }
    }
    $lines = @()
    foreach ($file in ($files | Sort-Object FullName)) {
        $relative = $file.FullName.Substring($ReleaseRoot.Length).TrimStart('\').Replace('\', '/')
        $hash = (Get-FileHash -LiteralPath $file.FullName -Algorithm SHA256).Hash.ToLowerInvariant()
        $lines += "$hash  $relative"
    }
    Write-Utf8File -Path (Join-Path $ReleaseRoot 'SHA256SUMS.txt') -Text (($lines -join "`n") + "`n")
}

