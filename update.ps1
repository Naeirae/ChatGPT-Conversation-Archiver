$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

$InstallPath = Split-Path -Parent $MyInvocation.MyCommand.Path
$LogPath = Join-Path $InstallPath 'updater-last.log'

function Write-Log([string]$Message = '') {
  Write-Host $Message
  [Console]::Out.Flush()
  try {
    Add-Content -LiteralPath $LogPath -Value $Message -Encoding UTF8
  } catch {
    # Console output remains available if the log cannot be written.
  }
}

function Get-GitBlobSha([string]$RelativePath) {
  $full = Join-Path $InstallPath ($RelativePath -replace '/', [IO.Path]::DirectorySeparatorChar)
  $bytes = [IO.File]::ReadAllBytes($full)
  $header = [Text.Encoding]::ASCII.GetBytes(('blob ' + $bytes.Length + [char]0))
  $all = New-Object byte[] ($header.Length + $bytes.Length)
  [Buffer]::BlockCopy($header, 0, $all, 0, $header.Length)
  [Buffer]::BlockCopy($bytes, 0, $all, $header.Length, $bytes.Length)
  $sha1 = [Security.Cryptography.SHA1]::Create()
  try {
    return (($sha1.ComputeHash($all) | ForEach-Object { $_.ToString('x2') }) -join '')
  } finally {
    $sha1.Dispose()
  }
}

function Get-StateSha($State, [string]$RelativePath) {
  if (-not $State -or -not $State.files) { return $null }
  $property = $State.files.PSObject.Properties[$RelativePath]
  if (-not $property) { return $null }
  return [string]$property.Value
}

function Get-GitBlobShaBytes([byte[]]$Bytes) {
  $header = [Text.Encoding]::ASCII.GetBytes(('blob ' + $Bytes.Length + [char]0))
  $all = New-Object byte[] ($header.Length + $Bytes.Length)
  [Buffer]::BlockCopy($header, 0, $all, 0, $header.Length)
  [Buffer]::BlockCopy($Bytes, 0, $all, $header.Length, $Bytes.Length)
  $sha1 = [Security.Cryptography.SHA1]::Create()
  try {
    return (($sha1.ComputeHash($all) | ForEach-Object { $_.ToString('x2') }) -join '')
  } finally { $sha1.Dispose() }
}

function Get-RawFileBytes([string]$RelativePath, [string]$Ref = 'main') {
  $encoded = (@($RelativePath -split '/' | ForEach-Object { [Uri]::EscapeDataString($_) }) -join '/')
  $url = 'https://raw.githubusercontent.com/' + $script:repo + '/' + $Ref + '/' + $encoded
  $temp = [IO.Path]::GetTempFileName()
  try {
    Invoke-WebRequest -Uri $url -UseBasicParsing -OutFile $temp -TimeoutSec $script:timeout
    return ,([IO.File]::ReadAllBytes($temp))
  } finally {
    Remove-Item -LiteralPath $temp -Force -ErrorAction SilentlyContinue
  }
}

function Download-RemoteBlob([string]$BlobSha, [string]$RelativePath, [string]$Target) {
  if (-not $BlobSha) {
    throw "Missing Git blob SHA for $RelativePath."
  }

  $url = $script:apiBase + '/git/blobs/' + [Uri]::EscapeDataString($BlobSha)
  $temporary = "$Target.download"

  try {
    if ($script:rawCache -and $script:rawCache.ContainsKey($RelativePath)) {
      $bytes = [byte[]]$script:rawCache[$RelativePath]
    } else {
      try {
        $payload = Invoke-RestMethod -Uri $url -Headers $script:headers -Method Get -TimeoutSec $script:timeout
        if (-not $payload.content -or [string]$payload.encoding -ne 'base64') {
          throw "GitHub API returned no base64 content."
        }
        $bytes = [Convert]::FromBase64String(([string]$payload.content -replace '\\s', ''))
      } catch {
        Write-Log ("  GitHub API unavailable for $RelativePath; retrying via raw.githubusercontent.com.")
        $bytes = [byte[]](Get-RawFileBytes $RelativePath $script:rawRef)
      }
    }
    [IO.File]::WriteAllBytes($temporary, $bytes)

    $header = [Text.Encoding]::ASCII.GetBytes(('blob ' + $bytes.Length + [char]0))
    $all = New-Object byte[] ($header.Length + $bytes.Length)
    [Buffer]::BlockCopy($header, 0, $all, 0, $header.Length)
    [Buffer]::BlockCopy($bytes, 0, $all, $header.Length, $bytes.Length)
    $sha1 = [Security.Cryptography.SHA1]::Create()
    try {
      $actualSha = (($sha1.ComputeHash($all) | ForEach-Object { $_.ToString('x2') }) -join '')
    } finally {
      $sha1.Dispose()
    }

    if ($actualSha -ne $BlobSha) {
      throw "Downloaded blob SHA mismatch for $RelativePath."
    }

    Move-Item -LiteralPath $temporary -Destination $Target -Force
  } catch {
    if (Test-Path -LiteralPath $temporary) {
      Remove-Item -LiteralPath $temporary -Force -ErrorAction SilentlyContinue
    }
    throw "Could not download $RelativePath from GitHub blob $BlobSha. $($_.Exception.Message)"
  }
}

function Save-UpdaterState($RemoteFiles, [string]$RemoteVersion, [string]$StatePath) {
  $files = [ordered]@{}
  foreach ($item in $RemoteFiles) {
    $relative = [string]$item.path
    if ($relative -in @('update.cmd', 'update.ps1')) { continue }
    $files[$relative] = [string]$item.sha
  }

  $state = [ordered]@{
    schemaVersion = 2
    repository = $script:repo
    branch = $script:branch
    remoteVersion = $RemoteVersion
    updatedAtUtc = (Get-Date).ToUniversalTime().ToString('o')
    files = $files
  }

  $json = $state | ConvertTo-Json -Depth 5
  Set-Content -LiteralPath $StatePath -Value $json -Encoding UTF8
}

try {
  try {
    if (Test-Path -LiteralPath $LogPath) {
      Remove-Item -LiteralPath $LogPath -Force
    }
  } catch {
    # Logging must not prevent startup.
  }

  Write-Log '[0/4] Updater started.'

  $InstallPath = [IO.Path]::GetFullPath($InstallPath)
  Set-Location -LiteralPath $InstallPath

  $script:repo = 'Naeirae/ChatGPT-Conversation-Archiver'
  $script:branch = 'main'
  $script:apiBase = 'https://api.github.com/repos/' + $script:repo
  $script:headers = @{
    'User-Agent' = 'ChatGPT-Conversation-Archiver-Updater'
    'Accept' = 'application/vnd.github+json'
    'X-GitHub-Api-Version' = '2022-11-28'
  }
  $script:timeout = 20

  $localManifest = Join-Path $InstallPath 'manifest.json'
  if (-not (Test-Path -LiteralPath $localManifest)) {
    throw 'manifest.json not found. Keep update.cmd and update.ps1 in the unpacked extension folder.'
  }

  try {
    $localManifestData = Get-Content -Raw -LiteralPath $localManifest | ConvertFrom-Json
    $localVersion = [string]$localManifestData.version
  } catch {
    throw 'Could not read local manifest.json.'
  }

  Write-Log '[1/4] Checking GitHub...'
  $script:rawCache = @{}
  $script:rawRef = $script:branch
  $managedFiles = @(
    'manifest.json','service-worker.js','content-chatgpt-scroll.js','content-chatgpt.js',
    'popup.html','popup.css','popup.js',
    'help.html','help.css',
    'updater.html','updater.css','updater.js',
    'planner.html','planner.css','planner.js',
    'offscreen.html','offscreen.js',
    'Update ChatGPT Archiver.vbs'
  )
  $commitSha = ''
  $remoteFiles = @()
  try {
    $commitUrl = $script:apiBase + '/commits/' + [Uri]::EscapeDataString($script:branch)
    $commit = Invoke-RestMethod -Uri $commitUrl -Headers $script:headers -Method Get -TimeoutSec $script:timeout
    $commitSha = [string]$commit.sha
    $treeSha = [string]$commit.commit.tree.sha
    if (-not $commitSha -or -not $treeSha) { throw 'Missing commit/tree SHA.' }
    $script:rawRef = $commitSha
    $treeUrl = $script:apiBase + '/git/trees/' + [Uri]::EscapeDataString($treeSha) + '?recursive=1'
    $tree = Invoke-RestMethod -Uri $treeUrl -Headers $script:headers -Method Get -TimeoutSec $script:timeout
    if ($tree.truncated) { throw 'GitHub returned a truncated tree.' }
    $remoteFiles = @($tree.tree | Where-Object {
      $_.type -eq 'blob' -and (
        $managedFiles -contains [string]$_.path -or
        [string]$_.path -like 'icons/*' -or
        [string]$_.path -like 'lib/*'
      )
    })
  } catch {
    Write-Log ('  GitHub API: ' + $_.Exception.Message)
    Write-Log '  Switching to raw.githubusercontent.com (no API key or rate limit).'
    $indexBytes = [byte[]](Get-RawFileBytes 'updater-index.json' $script:branch)
    $index = [Text.Encoding]::UTF8.GetString($indexBytes) | ConvertFrom-Json
    if (-not $index.files -or @($index.files).Count -eq 0 -or
        -not (@($index.files) -contains 'manifest.json')) {
      throw 'Missing or invalid GitHub fallback release inventory.'
    }
    $remoteFiles = @()
    foreach ($path in @($index.files)) {
      $relative = [string]$path
      if (-not ($managedFiles -contains $relative -or
          $relative -in @('update.cmd','update.ps1') -or
          $relative -like 'icons/*' -or $relative -like 'lib/*')) {
        throw ('Invalid inventory path: ' + $relative)
      }
      $bytes = [byte[]](Get-RawFileBytes $relative $script:branch)
      $script:rawCache[$relative] = $bytes
      $remoteFiles += [pscustomobject]@{
        path = $relative; sha = (Get-GitBlobShaBytes $bytes); type = 'blob'
      }
    }
    $manifestBytes = [byte[]]$script:rawCache['manifest.json']
    $manifestFromRaw = [Text.Encoding]::UTF8.GetString($manifestBytes) | ConvertFrom-Json
    $manifestAgain = [byte[]](Get-RawFileBytes 'manifest.json' $script:branch)
    if ([string]$manifestFromRaw.version -ne [string]$index.version -or
        (Get-GitBlobShaBytes $manifestAgain) -ne (Get-GitBlobShaBytes $manifestBytes)) {
      throw 'GitHub release changed during fallback download. Retry.'
    }
    $commitSha = 'raw-' + [string]$index.version
    $script:rawRef = $script:branch
  }
  $remoteManifestItem = $remoteFiles | Where-Object { $_.path -eq 'manifest.json' } | Select-Object -First 1
  if (-not $remoteManifestItem) { throw 'Remote manifest.json not found.' }
  $remoteManifestPath = Join-Path $env:TEMP 'ChatGPT-Conversation-Archiver-manifest.json'
  try {
    Download-RemoteBlob ([string]$remoteManifestItem.sha) 'manifest.json' $remoteManifestPath
    $remoteManifestData = Get-Content -Raw -LiteralPath $remoteManifestPath | ConvertFrom-Json
    $remoteVersion = [string]$remoteManifestData.version
  } finally {
    if (Test-Path -LiteralPath $remoteManifestPath) {
      Remove-Item -LiteralPath $remoteManifestPath -Force -ErrorAction SilentlyContinue
    }
  }

  $statePath = Join-Path $InstallPath '.chatgpt-archiver-updater-state.json'
  $state = $null
  if (Test-Path -LiteralPath $statePath) {
    try {
      $state = Get-Content -Raw -LiteralPath $statePath | ConvertFrom-Json
    } catch {
      throw 'Updater state file is damaged. Remove only .chatgpt-archiver-updater-state.json and run again.'
    }
  }

  $firstRun = -not $state
  if ($firstRun) {
    Write-Log ('  First updater run for local version ' + $localVersion + '. Existing changed files will be backed up before replacement.')
  }

  $changed = @()
  $conflicts = @()

  foreach ($item in $remoteFiles) {
    $relative = [string]$item.path

    # Stable updater control plane: never replace the files that are running the update.
    if ($relative -in @('update.cmd', 'update.ps1')) {
      continue
    }

    $target = Join-Path $InstallPath ($relative -replace '/', [IO.Path]::DirectorySeparatorChar)
    if (-not (Test-Path -LiteralPath $target)) {
      $changed += [pscustomobject]@{
        Path = $relative
        Sha = [string]$item.sha
        Exists = $false
        Reason = 'missing'
      }
      continue
    }

    $localSha = Get-GitBlobSha $relative
    $remoteSha = [string]$item.sha

    if ($localSha -eq $remoteSha) {
      continue
    }

    if ($firstRun) {
      $changed += [pscustomobject]@{
        Path = $relative
        Sha = $remoteSha
        Exists = $true
        Reason = 'first-run'
      }
      continue
    }

    $baselineSha = Get-StateSha $state $relative
    if (-not $baselineSha -or $localSha -ne $baselineSha) {
      $conflicts += [pscustomobject]@{
        Path = $relative
        LocalSha = $localSha
        BaselineSha = $baselineSha
        RemoteSha = $remoteSha
      }
      continue
    }

    $changed += [pscustomobject]@{
      Path = $relative
      Sha = $remoteSha
      Exists = $true
      Reason = 'remote'
    }
  }

  if ($conflicts.Count -gt 0) {
    Write-Log '[2/4] Local changes detected. Update stopped before writing extension files.'
    foreach ($item in $conflicts) {
      Write-Log ('  Local change: ' + $item.Path)
    }
    throw 'Local changes would be overwritten.'
  }

  if ($changed.Count -eq 0) {
    Write-Log ("[2/4] Already up to date: $localVersion")
    Save-UpdaterState $remoteFiles $remoteVersion $statePath
    Write-Log '[3/4] Updater state saved.'
    Write-Log '[4/4] No files to update.'
    return
  }

  $changed = @($changed | Sort-Object @{ Expression = { if ($_.Path -eq 'manifest.json') { 1 } else { 0 } } }, Path)

  Write-Log ("[2/4] Updating $localVersion -> $remoteVersion")
  Write-Log ('  Snapshot: ' + $commitSha)
  Write-Log ('  Files to update: ' + $changed.Count)

  $backupRoot = $null
  if ($firstRun -and @($changed | Where-Object { $_.Exists }).Count -gt 0) {
    $stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
    $backupRoot = Join-Path (Join-Path $InstallPath '.archiver-update-backup') $stamp
    New-Item -ItemType Directory -Path $backupRoot -Force | Out-Null
    Write-Log ('  First-run backup: ' + $backupRoot)
  }

  foreach ($item in $changed) {
    $target = Join-Path $InstallPath ($item.Path -replace '/', [IO.Path]::DirectorySeparatorChar)
    $directory = Split-Path -Parent $target
    if ($directory -and -not (Test-Path -LiteralPath $directory)) {
      New-Item -ItemType Directory -Path $directory -Force | Out-Null
    }

    if ($backupRoot -and $item.Exists) {
      $backupTarget = Join-Path $backupRoot ($item.Path -replace '/', [IO.Path]::DirectorySeparatorChar)
      $backupDirectory = Split-Path -Parent $backupTarget
      if ($backupDirectory -and -not (Test-Path -LiteralPath $backupDirectory)) {
        New-Item -ItemType Directory -Path $backupDirectory -Force | Out-Null
      }
      Copy-Item -LiteralPath $target -Destination $backupTarget -Force
      Write-Log ('  Backed up: ' + $item.Path)
    }

    Download-RemoteBlob ([string]$item.Sha) $item.Path $target
    $writtenSha = Get-GitBlobSha $item.Path
    if ($writtenSha -ne [string]$item.Sha) {
      throw ('Written file SHA mismatch: ' + $item.Path)
    }
    Write-Log ('  Updated and verified: ' + $item.Path)
  }

  $finalManifestData = Get-Content -Raw -LiteralPath $localManifest | ConvertFrom-Json
  $finalVersion = [string]$finalManifestData.version
  if ($finalVersion -ne $remoteVersion) {
    throw "manifest.json remained $finalVersion after update; expected $remoteVersion."
  }

  Save-UpdaterState $remoteFiles $remoteVersion $statePath
  Write-Log '[3/4] Updater state saved.'
  Write-Log ("[4/4] Update complete: $remoteVersion")
  Write-Log 'Reload the extension at chrome://extensions.'
} catch {
  Write-Log ''
  Write-Log ('ERROR: ' + $_.Exception.Message)
  exit 1
}
