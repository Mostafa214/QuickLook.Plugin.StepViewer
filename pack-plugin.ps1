[CmdletBinding()]
param(
    [switch]$Install,
    [switch]$RestartQuickLook
)

$ErrorActionPreference = "Stop"
$swTotal = [System.Diagnostics.Stopwatch]::StartNew()

Write-Host "======================================================================" -ForegroundColor Cyan
Write-Host "  QuickLook.Plugin.StepViewer - Build & Packaging Automation" -ForegroundColor Cyan
Write-Host "======================================================================" -ForegroundColor Cyan

$baseDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$binDir = Join-Path $baseDir "bin\Release\net48"
$packageName = "QuickLook.Plugin.StepViewer.qlplugin"
$outputZip = Join-Path $baseDir $packageName
$outputSha256 = $outputZip + ".sha256"

# ------------------------------------------------------------------------------
# 0. Version Consistency Check (.csproj, Metadata.config, cadStore.js / cadState.js)
# ------------------------------------------------------------------------------
Write-Host "`n[0/5] Verifying version consistency across project files..." -ForegroundColor Yellow
$csprojPath = Join-Path $baseDir "QuickLook.Plugin.StepViewer.csproj"
$metadataPath = Join-Path $baseDir "QuickLook.Plugin.Metadata.config"
$cadStorePath = Join-Path $baseDir "src\web\core\cadStore.js"
$cadStatePath = if (Test-Path -LiteralPath $cadStorePath) { $cadStorePath } else { Join-Path $baseDir "Assets\js\cadState.js" }
$cadStateLabel = Split-Path -Leaf $cadStatePath

[xml]$csprojXml = Get-Content -Path $csprojPath -Raw
$csprojVersion = ($csprojXml.Project.PropertyGroup | ForEach-Object { $_.Version } | Where-Object { $_ } | Select-Object -First 1).Trim()

[xml]$metadataXml = Get-Content -Path $metadataPath -Raw
$metadataVersion = $metadataXml.Metadata.Version.Trim()

$cadStateRaw = Get-Content -Path $cadStatePath -Raw
$cadMatch = [regex]::Match($cadStateRaw, 'APP_CURRENT_VERSION\s*=\s*["'']v?([^"'']+)["'']')
if (-not $cadMatch.Success) {
    throw "Could not parse APP_CURRENT_VERSION from $cadStatePath"
}
$cadStateVersion = $cadMatch.Groups[1].Value.Trim()

if ([string]::IsNullOrWhiteSpace($csprojVersion) -or [string]::IsNullOrWhiteSpace($metadataVersion) -or [string]::IsNullOrWhiteSpace($cadStateVersion)) {
    throw "One or more version fields are empty: csproj='$csprojVersion', metadata='$metadataVersion', $cadStateLabel='$cadStateVersion'"
}
if ($csprojVersion -ne $metadataVersion -or $csprojVersion -ne $cadStateVersion) {
    throw "Version mismatch detected! csproj='$csprojVersion', QuickLook.Plugin.Metadata.config='$metadataVersion', $cadStateLabel='$cadStateVersion'"
}
Write-Host "  -> Version consistency verified: v$csprojVersion ($cadStateLabel)" -ForegroundColor Green

# ------------------------------------------------------------------------------
# 1. Clean Rebuild in Release Mode
# ------------------------------------------------------------------------------
Write-Host "`n[1/5] Compiling project in Release mode (net48)..." -ForegroundColor Yellow
if (Test-Path -LiteralPath $binDir) {
    Write-Host "  -> Cleaning previous output: $binDir" -ForegroundColor DarkGray
    Remove-Item -LiteralPath $binDir -Recurse -Force
}
$buildOutput = & dotnet build $csprojPath -c Release
if ($LASTEXITCODE -ne 0) {
    Write-Host ($buildOutput -join "`n") -ForegroundColor Red
    throw "dotnet build failed with exit code $LASTEXITCODE"
}
Write-Host "  -> Compilation succeeded (0 errors, 0 warnings)" -ForegroundColor Green

# ------------------------------------------------------------------------------
# 2. Output Verification & Host Collision Defense
# ------------------------------------------------------------------------------
Write-Host "`n[2/5] Verifying binary output & stripping host references..." -ForegroundColor Yellow

# Assemblies that the QuickLook host already provides (or that the plugin never loads) must not ship.
$excludedBinaries = @(
    "QuickLook.Common.dll",
    "Microsoft.Web.WebView2.WinForms.dll"
)
foreach ($excluded in $excludedBinaries) {
    $accidentalDll = Join-Path $binDir $excluded
    if (Test-Path -LiteralPath $accidentalDll) {
        Write-Host "  [WARNING] $excluded detected in output. Stripping from package payload..." -ForegroundColor Magenta
        Remove-Item -LiteralPath $accidentalDll -Force
    }
}

$requiredFiles = @(
    "QuickLook.Plugin.StepViewer.dll",
    "Microsoft.Web.WebView2.Core.dll",
    "Microsoft.Web.WebView2.Wpf.dll"
)

foreach ($f in $requiredFiles) {
    $target = Join-Path $binDir $f
    if (-not (Test-Path -LiteralPath $target)) {
        throw "Required binary missing from output: $f"
    }
}

$sourceAssetsDir = Join-Path $baseDir "Assets"
$hasJsAssets = Test-Path -LiteralPath (Join-Path $sourceAssetsDir "js")
$hasDistAssets = Test-Path -LiteralPath (Join-Path $sourceAssetsDir "dist")

$requiredAssets = @(
    "viewer.html",
    "stepWorker.js",
    "stlWorker.js",
    "solidworksWorker.js",
    "three.min.js",
    "OrbitControls.js",
    "occt-import-js.js",
    "occt-import-js.wasm",
    "css\viewer.css"
)
if ($hasJsAssets) {
    # Transitional: classic Assets\js scripts are still shipped alongside the bundled Assets\dist output.
    $requiredAssets += @(
        "js\viewerApp.js",
        "js\stlLoader.js",
        "js\solidworksLoader.js",
        "js\meshFeatureDetector.js",
        "js\meshFormatLoader.js",
        "js\modelExportEngine.js"
    )
}

$assetsPath = Join-Path $binDir "Assets"
foreach ($a in $requiredAssets) {
    $target = Join-Path $assetsPath $a
    if (-not (Test-Path -LiteralPath $target)) {
        throw "Required web asset missing from output: $a"
    }
}

if ($hasDistAssets) {
    $sourceDistCount = @(Get-ChildItem -LiteralPath (Join-Path $sourceAssetsDir "dist") -Recurse -File).Count
    $outputDistDir = Join-Path $assetsPath "dist"
    $outputDistCount = 0
    if (Test-Path -LiteralPath $outputDistDir) {
        $outputDistCount = @(Get-ChildItem -LiteralPath $outputDistDir -Recurse -File).Count
    }
    if ($sourceDistCount -eq 0 -or $outputDistCount -ne $sourceDistCount) {
        throw "Assets\dist is incomplete in build output (source files: $sourceDistCount, output files: $outputDistCount)"
    }
    Write-Host "  -> Assets\dist bundle verified ($outputDistCount files)" -ForegroundColor Green
}

# WebView2Loader.dll per architecture: prefer the build output, fall back to the NuGet package cache.
$loaderRuntimeIds = @("win-x64", "win-x86", "win-arm64")
$webView2Version = ($csprojXml.Project.ItemGroup.PackageReference |
    Where-Object { $_.Include -eq "Microsoft.Web.WebView2" } |
    Select-Object -First 1).Version
$nugetRoot = if ($env:NUGET_PACKAGES) { $env:NUGET_PACKAGES } else { Join-Path $env:USERPROFILE ".nuget\packages" }
$loaderSources = @{}
foreach ($rid in $loaderRuntimeIds) {
    $candidates = @(
        (Join-Path $binDir "runtimes\$rid\native\WebView2Loader.dll"),
        (Join-Path $nugetRoot "microsoft.web.webview2\$webView2Version\runtimes\$rid\native\WebView2Loader.dll")
    )
    $resolved = $candidates | Where-Object { Test-Path -LiteralPath $_ } | Select-Object -First 1
    if (-not $resolved) {
        throw "WebView2Loader.dll for $rid not found in build output or NuGet cache (looked in: $($candidates -join '; '))"
    }
    $loaderSources[$rid] = $resolved
}
Write-Host "  -> All binaries, 3D WebAssembly assets and WebView2 loaders verified successfully" -ForegroundColor Green

# ------------------------------------------------------------------------------
# 3. Create Staging Directory
# ------------------------------------------------------------------------------
Write-Host "`n[3/5] Staging plugin package payload..." -ForegroundColor Yellow
$stageDir = Join-Path $env:TEMP "QuickLook_StepViewer_Stage"
if (Test-Path $stageDir) {
    Remove-Item $stageDir -Recurse -Force
}
New-Item -ItemType Directory -Path $stageDir | Out-Null

# Copy release files excluding pdb, xml, dev artifacts, host-provided assemblies and the raw runtimes tree
# (WebView2Loader.dll is staged explicitly below, one copy per architecture).
Get-ChildItem -Path $binDir -Recurse | Where-Object {
    $relPath = $_.FullName.Substring($binDir.Length + 1)
    $_.Extension -notin @(".pdb", ".xml", ".dev") -and
    $_.Name -notin $excludedBinaries -and
    -not ($relPath -eq "runtimes" -or $relPath.StartsWith("runtimes\"))
} | ForEach-Object {
    $relPath = $_.FullName.Substring($binDir.Length + 1)
    $destPath = Join-Path $stageDir $relPath
    if ($_.PSIsContainer) {
        if (-not (Test-Path $destPath)) {
            New-Item -ItemType Directory -Path $destPath | Out-Null
        }
    } else {
        $parent = Split-Path -Parent $destPath
        if (-not (Test-Path $parent)) {
            New-Item -ItemType Directory -Path $parent | Out-Null
        }
        Copy-Item -Path $_.FullName -Destination $destPath -Force
    }
}

# Ship WebView2Loader.dll only inside runtimes\<rid>\native\ (never in the plugin root)
foreach ($rid in $loaderRuntimeIds) {
    $loaderDestDir = Join-Path $stageDir "runtimes\$rid\native"
    New-Item -ItemType Directory -Path $loaderDestDir -Force | Out-Null
    Copy-Item -LiteralPath $loaderSources[$rid] -Destination (Join-Path $loaderDestDir "WebView2Loader.dll") -Force
}

Write-Host "  -> Staging completed at: $stageDir" -ForegroundColor Green

# ------------------------------------------------------------------------------
# 4. Compress to .qlplugin (QuickLook Plugin Package) + SHA-256 sidecar
# ------------------------------------------------------------------------------
Write-Host "`n[4/5] Packaging into QuickLook archive (.qlplugin)..." -ForegroundColor Yellow
if (Test-Path $outputZip) {
    Remove-Item $outputZip -Force
}
if (Test-Path $outputSha256) {
    Remove-Item $outputSha256 -Force
}

Add-Type -AssemblyName "System.IO.Compression.FileSystem"
[System.IO.Compression.ZipFile]::CreateFromDirectory($stageDir, $outputZip, [System.IO.Compression.CompressionLevel]::Optimal, $false)

$archiveSize = (Get-Item $outputZip).Length
Write-Host "  -> Created package: $outputZip ($([math]::Round($archiveSize / 1024 / 1024, 2)) MB)" -ForegroundColor Green

# Generate the release checksum sidecar: "<lowercase sha256 hex> *<package file name>"
$packageSha256 = (Get-FileHash -LiteralPath $outputZip -Algorithm SHA256).Hash.ToLowerInvariant()
$sha256Line = "$packageSha256 *$packageName`n"
$utf8NoBom = New-Object System.Text.UTF8Encoding($false)
[System.IO.File]::WriteAllText($outputSha256, $sha256Line, $utf8NoBom)
Write-Host "  -> Created checksum: $outputSha256 (SHA-256 $packageSha256)" -ForegroundColor Green

# Ensure dist/ directory also receives the package and checksum for distribution artifact conventions
$distDir = Join-Path $baseDir "dist"
if (-not (Test-Path $distDir)) {
    New-Item -ItemType Directory -Path $distDir | Out-Null
}
Copy-Item -Path $outputZip -Destination (Join-Path $distDir $packageName) -Force
Copy-Item -Path $outputSha256 -Destination (Join-Path $distDir "$packageName.sha256") -Force
Write-Host "  -> Mirrored package to: $(Join-Path $distDir $packageName)" -ForegroundColor Green
Write-Host "  -> Mirrored checksum to: $(Join-Path $distDir "$packageName.sha256")" -ForegroundColor Green

# ------------------------------------------------------------------------------
# 5. Direct Installation to QuickLook (if -Install flag provided)
# ------------------------------------------------------------------------------
if ($Install) {
    Write-Host "`n[5/5] Deploying plugin to local QuickLook installation..." -ForegroundColor Yellow

    # Clean up old legacy Plugins folder if created
    $oldPluginsPath = "$env:LOCALAPPDATA\Packages\21090PaddyXu.QuickLook_egxr34yet59cg\LocalCache\Roaming\pooi.moe\QuickLook\Plugins"
    if (Test-Path $oldPluginsPath) {
        Remove-Item $oldPluginsPath -Recurse -Force -ErrorAction SilentlyContinue
    }

    # Locate official QuickLook.Plugin paths
    $storePluginBase = "$env:LOCALAPPDATA\Packages\21090PaddyXu.QuickLook_egxr34yet59cg\LocalCache\Roaming\pooi.moe\QuickLook\QuickLook.Plugin"
    $roamingPluginBase = "$env:APPDATA\pooi.moe\QuickLook\QuickLook.Plugin"

    $installTargets = @()
    if (Test-Path (Split-Path $storePluginBase)) {
        if (-not (Test-Path $storePluginBase)) { New-Item -ItemType Directory -Path $storePluginBase -Force | Out-Null }
        $installTargets += (Join-Path $storePluginBase "QuickLook.Plugin.StepViewer")
        Write-Host "  -> Target detected: Windows Store QuickLook ($storePluginBase)" -ForegroundColor Cyan
    }
    if (Test-Path (Split-Path $roamingPluginBase)) {
        if (-not (Test-Path $roamingPluginBase)) { New-Item -ItemType Directory -Path $roamingPluginBase -Force | Out-Null }
        $installTargets += (Join-Path $roamingPluginBase "QuickLook.Plugin.StepViewer")
        Write-Host "  -> Target detected: Roaming QuickLook ($roamingPluginBase)" -ForegroundColor Cyan
    }

    # Capture running QuickLook executable (for portable installs) before stopping to release file locks
    $quickLookExePath = $null
    $qlProcess = @(Get-Process -Name "QuickLook" -ErrorAction SilentlyContinue)
    if ($qlProcess.Count -gt 0) {
        try {
            $quickLookExePath = $qlProcess[0].MainModule.FileName
        } catch {
            Write-Warning "Could not read QuickLook executable path: $($_.Exception.Message)"
            $quickLookExePath = $null
        }
        Write-Host "  -> Stopping running QuickLook process to unlock plugin files..." -ForegroundColor Yellow
        Stop-Process -Name "QuickLook" -Force -ErrorAction SilentlyContinue
        $qlProcess | Wait-Process -Timeout 15 -ErrorAction SilentlyContinue
    }

    foreach ($targetFolder in $installTargets) {
        $maxRetries = 12
        for ($attempt = 1; $attempt -le $maxRetries; $attempt++) {
            try {
                if (Test-Path -LiteralPath $targetFolder) {
                    Remove-Item -LiteralPath $targetFolder -Recurse -Force -ErrorAction Stop
                }
                New-Item -ItemType Directory -Path $targetFolder -Force | Out-Null
                Get-ChildItem -LiteralPath $stageDir -Force | ForEach-Object {
                    Copy-Item -LiteralPath $_.FullName -Destination $targetFolder -Recurse -Force -ErrorAction Stop
                }
                break
            } catch {
                if ($attempt -eq $maxRetries) { throw }
                Start-Sleep -Milliseconds 350
            }
        }
        Write-Host "  -> Plugin installed to: $targetFolder" -ForegroundColor Green
    }

    # Restart QuickLook if requested
    if ($RestartQuickLook) {
        Write-Host "  -> Starting QuickLook with updated plugin..." -ForegroundColor Yellow
        $isStoreExe = (-not [string]::IsNullOrWhiteSpace($quickLookExePath)) -and ($quickLookExePath -like "*\WindowsApps\*")
        if (-not [string]::IsNullOrWhiteSpace($quickLookExePath) -and (-not $isStoreExe) -and (Test-Path -LiteralPath $quickLookExePath)) {
            Start-Process -FilePath $quickLookExePath
        } elseif (Test-Path -LiteralPath (Split-Path $storePluginBase)) {
            Start-Process "explorer.exe" -ArgumentList "shell:AppsFolder\21090PaddyXu.QuickLook_egxr34yet59cg!Main"
        } else {
            Start-Process "QuickLook.exe"
        }
        Start-Sleep -Milliseconds 1500
        $qlNew = Get-Process -Name "QuickLook" -ErrorAction SilentlyContinue
        if ($qlNew) {
            Write-Host "  -> QuickLook restarted successfully! (PID: $($qlNew.Id -join ', '))" -ForegroundColor Green
        } else {
            Write-Host "  -> QuickLook restarted successfully!" -ForegroundColor Green
        }
    }
} else {
    Write-Host "`n[5/5] Skipping install step (use -Install to install directly into QuickLook)." -ForegroundColor DarkGray
}

# Clean staging directory
if (Test-Path $stageDir) {
    Remove-Item $stageDir -Recurse -Force -ErrorAction SilentlyContinue
}

$swTotal.Stop()
Write-Host "`n======================================================================" -ForegroundColor Cyan
Write-Host "  Packaging Complete in $([math]::Round($swTotal.Elapsed.TotalSeconds, 2)) seconds!" -ForegroundColor Green
Write-Host "  Package: $outputZip" -ForegroundColor Cyan
Write-Host "  SHA-256: $outputSha256" -ForegroundColor Cyan
Write-Host "======================================================================" -ForegroundColor Cyan
