Set-StrictMode -Version Latest

function Initialize-WindowsToolchain {
    param(
        [string]$ToolList = 'D:\BuildTools\工具清单_最小版.md'
    )

    $ErrorActionPreference = 'Stop'
    if (-not (Test-Path -LiteralPath $ToolList -PathType Leaf)) {
        throw "编译工具清单不存在或不可读：$ToolList。按约定停止所有构建/打包步骤。"
    }
    $content = Get-Content -LiteralPath $ToolList -Raw -Encoding UTF8

    $rows = @{}
    foreach ($line in ($content -split "`r?`n")) {
        if ($line -match '^\|\s*([^|]+?)\s*\|\s*([^|]+?)\s*\|\s*`([^`]+)`\s*\|') {
            $name = $Matches[1].Trim()
            $version = $Matches[2].Trim()
            $path = $Matches[3].Trim()
            if (-not $rows.ContainsKey($name)) {
                $rows[$name] = [pscustomobject]@{ Name = $name; Version = $version; Path = $path }
            }
        }
    }

    foreach ($tool in @('node', 'npm', 'rustc', 'cargo', 'link', 'dumpbin', 'git', '7z', 'python')) {
        if (-not $rows.ContainsKey($tool)) {
            throw "工具清单缺少必要条目：$tool。无法按清单约束继续构建。"
        }
        if (-not (Test-Path -LiteralPath $rows[$tool].Path -PathType Leaf)) {
            throw "工具清单中的 $tool 路径不存在：$($rows[$tool].Path)"
        }
    }

    if ($content -notmatch 'call\s+"([^"]*vcvars64\.bat)"') {
        throw '工具清单缺少 vcvars64.bat 路径。'
    }
    $vcvars = $Matches[1]
    if (-not (Test-Path -LiteralPath $vcvars -PathType Leaf)) {
        throw "vcvars64.bat 不存在：$vcvars"
    }
    if ($content -notmatch "VCToolsVersion -ne '([^']+)'") {
        throw '工具清单缺少期望的 VCToolsVersion。'
    }
    $expectedVcTools = $Matches[1]
    if ($content -notmatch "WindowsSDKVersion\.TrimEnd\([^)]*\) -ne '([^']+)'") {
        throw '工具清单缺少期望的 Windows SDK 版本。'
    }
    $expectedSdk = $Matches[1]
    foreach ($pattern in @(
            "RUSTUP_HOME\s*=\s*'([^']+)'",
            "CARGO_HOME\s*=\s*'([^']+)'",
            "RUSTUP_TOOLCHAIN\s*=\s*'([^']+)'"
        )) {
        if ($content -notmatch $pattern) {
            throw "工具清单缺少 Rust 会话变量：$pattern"
        }
    }
    $null = $content -match "RUSTUP_HOME\s*=\s*'([^']+)'"; $rustupHome = $Matches[1]
    $null = $content -match "CARGO_HOME\s*=\s*'([^']+)'"; $cargoHome = $Matches[1]
    $null = $content -match "RUSTUP_TOOLCHAIN\s*=\s*'([^']+)'"; $rustToolchain = $Matches[1]

    $env:VSCMD_SKIP_SENDTELEMETRY = '1'
    $msvcEnv = & 'C:\Windows\System32\cmd.exe' /d /c "call `"$vcvars`" >nul && set"
    if ($LASTEXITCODE -ne 0) {
        throw 'MSVC x64 环境初始化失败。'
    }
    foreach ($line in $msvcEnv) {
        if ($line -match '^([^=]+)=(.*)$') {
            [Environment]::SetEnvironmentVariable($Matches[1], $Matches[2], 'Process')
        }
    }
    if ($env:VCToolsVersion -ne $expectedVcTools -or $env:WindowsSDKVersion.TrimEnd('\') -ne $expectedSdk -or $env:VSCMD_ARG_TGT_ARCH -ne 'x64') {
        throw "MSVC/SDK/架构与工具清单不符：VCToolsVersion=$env:VCToolsVersion SDK=$env:WindowsSDKVersion ARCH=$env:VSCMD_ARG_TGT_ARCH"
    }

    $env:RUSTUP_HOME = $rustupHome
    $env:CARGO_HOME = $cargoHome
    $env:RUSTUP_TOOLCHAIN = $rustToolchain
    $env:RUSTC = $rows['rustc'].Path
    $env:CARGO_TARGET_X86_64_PC_WINDOWS_MSVC_LINKER = $rows['link'].Path

    $dirs = @(
        (Split-Path -Parent $rows['node'].Path),
        (Split-Path -Parent $rows['npm'].Path),
        (Split-Path -Parent $rows['cargo'].Path),
        (Split-Path -Parent $rows['rustc'].Path),
        (Split-Path -Parent $rows['git'].Path),
        (Split-Path -Parent $rows['7z'].Path),
        (Split-Path -Parent $rows['python'].Path)
    ) | Select-Object -Unique
    $env:Path = ($dirs -join ';') + ';' + $env:Path

    $nodeVersion = (& $rows['node'].Path --version).Trim()
    if ($nodeVersion -ne ('v' + $rows['node'].Version)) {
        throw "Node 版本不符：期望 v$($rows['node'].Version)，实际 $nodeVersion"
    }
    $npmVersion = (& $rows['npm'].Path --version).Trim()
    if ($npmVersion -ne $rows['npm'].Version) {
        throw "npm 版本不符：期望 $($rows['npm'].Version)，实际 $npmVersion"
    }
    $rustcVersion = (& $env:RUSTC --version).Trim()
    if ($rustcVersion -notmatch [regex]::Escape($rows['rustc'].Version)) {
        throw "rustc 版本不符：期望 $($rows['rustc'].Version)，实际 $rustcVersion"
    }
    $cargoVersion = (& $rows['cargo'].Path --version).Trim()
    if ($cargoVersion -notmatch [regex]::Escape($rows['cargo'].Version)) {
        throw "cargo 版本不符：期望 $($rows['cargo'].Version)，实际 $cargoVersion"
    }

    return [pscustomobject]@{
        ToolList          = $ToolList
        Node              = $rows['node'].Path
        Npm               = $rows['npm'].Path
        Rustc             = $rows['rustc'].Path
        Cargo             = $rows['cargo'].Path
        Link              = $rows['link'].Path
        Dumpbin           = $rows['dumpbin'].Path
        Git               = $rows['git'].Path
        SevenZip          = $rows['7z'].Path
        Python            = $rows['python'].Path
        VcVars            = $vcvars
        VcToolsVersion    = $expectedVcTools
        WindowsSdkVersion = $expectedSdk
        NodeVersion       = $nodeVersion
        NpmVersion        = $npmVersion
        RustcVersion      = $rustcVersion
        CargoVersion      = $cargoVersion
    }
}

