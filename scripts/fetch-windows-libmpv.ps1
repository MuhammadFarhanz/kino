param(
    [ValidateSet("x86_64", "aarch64")]
    [string]$Arch = "x86_64",
    [string]$OutDir = "src-tauri"
)

$ErrorActionPreference = "Stop"

$headers = @{ "User-Agent" = "kino-build" }
if ($env:GITHUB_TOKEN) {
    $headers["Authorization"] = "Bearer $env:GITHUB_TOKEN"
}

Write-Host "Fetching latest shinchiro/mpv-winbuild-cmake release metadata for $Arch..."
$release = Invoke-RestMethod -Uri "https://api.github.com/repos/shinchiro/mpv-winbuild-cmake/releases/latest" -Headers $headers

# Match baseline architecture package (e.g. mpv-dev-x86_64-YYYYMMDD-git-*.7z, excluding x86_64-v3)
$pattern = "^mpv-dev-$Arch-\d+.*\.7z$"
$asset = $release.assets | Where-Object { $_.name -match $pattern } | Select-Object -First 1

if (-not $asset) {
    $names = ($release.assets | ForEach-Object { $_.name }) -join ", "
    throw "No mpv-dev asset matching '$pattern' found in release $($release.tag_name). Available: $names"
}

$tmpDir = Join-Path ([System.IO.Path]::GetTempPath()) "kino-libmpv-$Arch"
if (Test-Path $tmpDir) {
    Remove-Item -Recurse -Force $tmpDir
}
New-Item -ItemType Directory -Path $tmpDir -Force | Out-Null

$archivePath = Join-Path $tmpDir $asset.name
Write-Host "Downloading $($asset.name)..."
Invoke-WebRequest -Uri $asset.browser_download_url -OutFile $archivePath -Headers $headers

$extractDir = Join-Path $tmpDir "extract"
New-Item -ItemType Directory -Path $extractDir -Force | Out-Null

$sevenZip = Get-Command 7z -ErrorAction SilentlyContinue
if (-not $sevenZip) {
    $default7z = "C:\Program Files\7-Zip\7z.exe"
    if (Test-Path $default7z) {
        $sevenZip = $default7z
    } else {
        throw "7z executable not found. Install 7-Zip to extract $($asset.name)."
    }
}

& $sevenZip x $archivePath "-o$extractDir" -y | Out-Null
if ($LASTEXITCODE -ne 0) {
    throw "7z extraction failed with exit code $LASTEXITCODE"
}

$dll = Get-ChildItem -Path $extractDir -Recurse -Filter "libmpv-2.dll" | Select-Object -First 1
if (-not $dll) {
    throw "libmpv-2.dll not found inside $($asset.name)"
}

New-Item -ItemType Directory -Path $OutDir -Force | Out-Null
$dest = Join-Path $OutDir "libmpv-2.dll"
Copy-Item -Path $dll.FullName -Destination $dest -Force

$sizeMB = [math]::Round((Get-Item $dest).Length / 1MB, 2)
Write-Host "Installed $dest ($sizeMB MB)"
