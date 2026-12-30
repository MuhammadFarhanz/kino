# Install the latest Kino release on Windows.
# Usage:
#   powershell -NoProfile -ExecutionPolicy Bypass -Command "irm https://raw.githubusercontent.com/MuhammadFarhanz/kino/main/scripts/install.ps1 | iex"

$ErrorActionPreference = 'Stop'

$Repo = 'MuhammadFarhanz/kino'
$Version = $env:KINO_VERSION

if ([string]::IsNullOrWhiteSpace($Version)) {
    $release = Invoke-RestMethod `
        -Uri "https://api.github.com/repos/$Repo/releases/latest" `
        -Headers @{ 'User-Agent' = 'kino-installer' }
    $Version = $release.tag_name.TrimStart('v')
} else {
    $Version = $Version.TrimStart('v')
}

$arch = switch ($env:PROCESSOR_ARCHITECTURE) {
    'AMD64' { 'x64' }
    'ARM64' { 'arm64' }
    default { throw "Unsupported Windows architecture: $env:PROCESSOR_ARCHITECTURE" }
}

$asset = "Kino_${Version}_${arch}-setup.exe"
$url = "https://github.com/$Repo/releases/download/v$Version/$asset"
$out = Join-Path $env:TEMP $asset

Write-Host "Downloading Kino $Version ($arch)..."
$ProgressPreference = 'SilentlyContinue'
Invoke-WebRequest -Uri $url -OutFile $out -UseBasicParsing

Write-Host 'Installing Kino...'
Start-Process -FilePath $out -ArgumentList '/S' -Wait
Remove-Item -Force $out

Write-Host 'Kino installed. Open it from the Start menu.'
Write-Host 'Windows builds are not code-signed yet, so SmartScreen may ask you to confirm.'
