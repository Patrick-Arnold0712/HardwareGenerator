param(
  [Parameter(Mandatory=$true)][string]$Zip,
  [Parameter(Mandatory=$true)][string]$Receipt,
  [Parameter(Mandatory=$true)][string]$ScratchRoot,
  [switch]$CheckWiring
)
$ErrorActionPreference='Stop'
function Get-LocalSHA256([string]$Path) {
  $stream=[IO.File]::OpenRead($Path)
  $hash=[Security.Cryptography.SHA256]::Create()
  try { return [BitConverter]::ToString($hash.ComputeHash($stream)).Replace('-', '').ToLowerInvariant() }
  finally { $hash.Dispose(); $stream.Dispose() }
}
try {
  # Use only the shell's own module, not user profiles or inherited module discovery.
  $utility=Join-Path $PSHOME 'Modules\Microsoft.PowerShell.Utility\Microsoft.PowerShell.Utility.psd1'
  Import-Module -Name $utility -ErrorAction Stop
  $record=Get-Content -LiteralPath $Receipt -Raw -Encoding UTF8 | ConvertFrom-Json
  if ($record.version -cne 'hg-preview-delivery/1' -or
      $record.engineeringStatus -cne 'UNKNOWN' -or
      $record.template -cnotin @('5v-led-indicator','rc-low-pass-filter') -or
      $record.generation -lt 1 -or
      $record.sessionId -cnotmatch '^[a-f0-9]{16}$') { throw 'INVALID_DELIVERY_RECEIPT' }
  foreach($field in @('requestSHA256','manifestSHA256','zipSHA256')){
    if ($record.$field -cnotmatch '^[a-f0-9]{64}$') { throw "INVALID_DIGEST $field" }
  }
  $zipFile=(Get-Item -LiteralPath $Zip)
  if ($zipFile.PSIsContainer -or $zipFile.Length -gt 16777216) {throw 'UNSUPPORTED_ZIP_SIZE'}
  if ((Get-LocalSHA256 $zipFile.FullName) -ine $record.zipSHA256) {
    throw 'ZIP_DOES_NOT_MATCH_DELIVERY_RECEIPT'
  }
  $root=Get-Item -LiteralPath $ScratchRoot
  if (!$root.PSIsContainer -or [IO.Path]::GetPathRoot($root.FullName).TrimEnd('\') -ieq $env:SystemDrive) {
    throw 'NON_SYSTEM_SCRATCH_REQUIRED'
  }
  $tmp=Join-Path $root.FullName ('preview-verify-'+[guid]::NewGuid().ToString('N'))
  $null=New-Item -ItemType Directory -Path $tmp
  $env:TEMP=$tmp; $env:TMP=$tmp
  $staged=Join-Path $tmp 'delivery.zip'
  Copy-Item -LiteralPath $zipFile.FullName -Destination $staged
  if ((Get-LocalSHA256 $staged) -ine $record.zipSHA256) {
    throw 'ZIP_CHANGED_DURING_READ'
  }
  Add-Type -AssemblyName System.IO.Compression.FileSystem
  $archive=[IO.Compression.ZipFile]::OpenRead($staged)
  try {
    if ($archive.Entries.Count -gt 256 -or ($archive.Entries | Measure-Object Length -Sum).Sum -gt 33554432) {
      throw 'UNSUPPORTED_ZIP_CONTENT_SIZE'
    }
    $seen=[Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
    foreach($entry in $archive.Entries){
      $name=$entry.FullName.Replace('\','/').TrimEnd('/')
      if ($name -notmatch '^[a-zA-Z0-9_-]+(?:/[a-zA-Z0-9_.-]+)*$' -or
          ($name -split '/' | Where-Object {$_ -eq '.' -or $_ -eq '..' -or $_.EndsWith('.') -or $_ -match '^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(\.|$)'}) -or
          !$seen.Add($name)) {throw 'UNSUPPORTED_ZIP_MEMBER'}
    }
  } finally { $archive.Dispose() }
  $unpacked=Join-Path $tmp 'extracted'
  [IO.Compression.ZipFile]::ExtractToDirectory($staged, $unpacked)
  $items=@(Get-ChildItem -LiteralPath $unpacked -Force)
  if ($items.Count -ne 1 -or !$items[0].PSIsContainer) { throw 'UNEXPECTED_ZIP_ROOT' }
  $entry = if ($CheckWiring) { 'verify-fixed-preview-content.js' } else { 'verify-preview-package.js' }
  $verifier=Join-Path $PSScriptRoot $entry
  & node $verifier $items[0].FullName $record.template $record.requestSHA256 $record.manifestSHA256
  exit $LASTEXITCODE
} catch {
  [Console]::Error.WriteLine($_.Exception.Message)
  exit 2
}
