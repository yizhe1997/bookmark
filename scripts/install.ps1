# Tells Chrome where the helper is, and gives Claude Code the bookmarks skill. Undo with: install.ps1 -Uninstall
param([switch]$Uninstall)
$ErrorActionPreference = 'Stop'
$name = 'com.bookmark_manager.helper'
$key = "HKCU:\Software\Google\Chrome\NativeMessagingHosts\$name"
$link = Join-Path $HOME '.claude\skills\bookmarks'
if ($Uninstall) {
  if (Test-Path $key) { Remove-Item $key }
  $old = Get-Item $link -ErrorAction SilentlyContinue
  if ($old.LinkType) { [IO.Directory]::Delete($link) } # removes the link, not the files
  Write-Host 'Helper and skill removed.'
  exit
}
$helper = Join-Path (Split-Path $PSScriptRoot) 'helper'
$file = Join-Path $helper "$name.json"
$json = @{
  name = $name
  description = 'Bookmark Manager helper'
  path = (Join-Path $helper 'host.bat')
  type = 'stdio'
  allowed_origins = @('chrome-extension://lbpnfkhgfgpacjijdnmgfjjggihhohdl/')
} | ConvertTo-Json
# No BOM: Chrome rejects the file otherwise.
[IO.File]::WriteAllText($file, $json, (New-Object Text.UTF8Encoding $false))
New-Item $key -Force | Out-Null
Set-Item $key $file
Write-Host "Helper registered: $file"
$old = Get-Item $link -ErrorAction SilentlyContinue
if ($old -and -not $old.LinkType) {
  Write-Warning "Skill not installed: $link already exists and is not ours."
} else {
  if ($old) { [IO.Directory]::Delete($link) }
  New-Item -ItemType Directory -Force (Split-Path $link) | Out-Null
  New-Item -ItemType Junction -Path $link -Target (Join-Path (Split-Path $PSScriptRoot) 'skills\bookmarks') | Out-Null
  Write-Host "Skill installed: $link"
}
