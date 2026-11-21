<#
.SYNOPSIS
  Sync the preset sources in this repository into the installed DSH bundles.

.DESCRIPTION
  DSH links every installed bundle into the profile's node_modules and reads
  its patch file from there, so editing this repository alone changes nothing
  at runtime. This script copies the bundle files into
  `$DshHome/bundles/<preset>/`, then rewrites the profile patch marker line:
  the HMR profile watcher watches the profile patch and the profile manifest
  only, and the refresh it triggers re-reads every patch layer, bundle
  patches included.

  The workspace-maintenance engine is one source of truth shipped as a
  byte-identical copy per bundle, so a bundle can be installed on its own.
  This script verifies the copies match before deploying and refuses to deploy
  divergent ones: a copy that drifted would silently give the two presets
  different maintenance behaviour.

.PARAMETER DshHome
  DSH home directory. Defaults to `$env:USERPROFILE\.dsh`.

.PARAMETER Profile
  Profile whose patch marker is rewritten to trigger the reload.

.EXAMPLE
  .\sync.ps1
  .\sync.ps1 -Profile web -DshHome 'C:\Users\you\.dsh'
#>
param(
  [string] $DshHome = (Join-Path $env:USERPROFILE '.dsh'),
  [string] $Profile = 'web'
)

$ErrorActionPreference = 'Stop'
$repo = Split-Path -Parent $MyInvocation.MyCommand.Path
$bundles = Join-Path $DshHome 'bundles'
$profilePatch = Join-Path $DshHome "profiles/$Profile/cordis.patch.yml"

# The engine is shared source, copied per bundle. Divergent copies mean the
# presets would run different maintenance behaviour, so stop before deploying.
$engineCopies = Get-ChildItem $repo -Directory | ForEach-Object {
  $engine = Join-Path $_.FullName 'workspace-maintenance.mjs'
  if (Test-Path $engine) { $engine }
}
if ($engineCopies.Count -gt 1) {
  $hashes = $engineCopies | ForEach-Object {
    [pscustomobject]@{
      Path = $_
      Hash = (Get-FileHash $_ -Algorithm SHA256).Hash
    }
  }
  if (($hashes.Hash | Select-Object -Unique).Count -gt 1) {
    'workspace-maintenance.mjs copies differ:'
    $hashes | ForEach-Object { "  $($_.Hash)  $($_.Path)" }
    'Copy one over the others so both bundles run the same engine.'
    exit 1
  }
}

foreach ($preset in Get-ChildItem $repo -Directory) {
  if (-not (Test-Path (Join-Path $preset.FullName 'package.json'))) { continue }
  $target = Join-Path $bundles $preset.Name
  New-Item -ItemType Directory -Path $target -Force | Out-Null
  foreach ($file in Get-ChildItem $preset.FullName -File) {
    # package.json declares the bundle, cordis.patch.yml is its patch layer,
    # and the .mjs files are the function plugins those layers reference.
    if ($file.Extension -notin @('.json', '.yml', '.mjs')) { continue }
    Copy-Item $file.FullName (Join-Path $target $file.Name) -Force
  }
  "synced $($preset.Name) -> $target"
}

if (-not (Test-Path $profilePatch)) {
  "profile patch not found: $profilePatch"
  'restart DSH so the profile reads the bundles again'
  exit 1
}

$stamp = (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ')
$marker = "# bundle-sync: $stamp"
$text = Get-Content $profilePatch -Raw
if ($text -match '(?m)^# bundle-sync: .*$') {
  $text = $text -replace '(?m)^# bundle-sync: .*$', $marker
} else {
  $text = $text.TrimEnd() + "`n`n" + $marker + "`n"
}
# Write without a byte-order mark: the loader reads the patch as UTF-8 YAML.
[System.IO.File]::WriteAllText($profilePatch, $text, (New-Object System.Text.UTF8Encoding($false)))
"reload triggered: $profilePatch"
