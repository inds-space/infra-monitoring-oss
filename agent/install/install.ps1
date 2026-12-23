#Requires -RunAsAdministrator
param(
    [string]$BinaryPath = (Join-Path $PSScriptRoot 'monitor-agent.exe'),
    [string]$InstallDirectory = (Join-Path $env:ProgramFiles 'INDs Space\monitor-agent')
)

$ErrorActionPreference = 'Stop'
if (-not $env:MONITOR_AGENT_ID) { throw 'MONITOR_AGENT_ID is required' }
if (-not $env:MONITOR_AGENT_TOKEN) { throw 'MONITOR_AGENT_TOKEN is required' }
if (Get-Service -Name 'monitor-agent' -ErrorAction SilentlyContinue) {
    throw 'monitor-agent service already exists'
}

New-Item -ItemType Directory -Force -Path $InstallDirectory | Out-Null
$destination = Join-Path $InstallDirectory 'monitor-agent.exe'
Copy-Item -LiteralPath $BinaryPath -Destination $destination

$quoted = '"' + $destination + '" service'
New-Service -Name 'monitor-agent' -BinaryPathName $quoted -StartupType Automatic -DisplayName "IND's Space Monitoring Agent" | Out-Null
& sc.exe description monitor-agent "Maintains monitoring presence and installs verified GitHub releases." | Out-Null
& sc.exe failure monitor-agent reset= 86400 actions= restart/5000/restart/15000/restart/60000 | Out-Null

$serviceKey = 'HKLM:\SYSTEM\CurrentControlSet\Services\monitor-agent'
$environment = @(
    "MONITOR_AGENT_ID=$($env:MONITOR_AGENT_ID)",
    "MONITOR_AGENT_TOKEN=$($env:MONITOR_AGENT_TOKEN)",
    "MONITOR_AGENT_ENDPOINT=$(if ($env:MONITOR_AGENT_ENDPOINT) { $env:MONITOR_AGENT_ENDPOINT } else { 'wss://new.status.example.com/agent/ws' })",
    'MONITOR_AGENT_SUPERVISED=1'
)
if ($env:MONITOR_AGENT_GITHUB_TOKEN) {
    $environment += "MONITOR_AGENT_GITHUB_TOKEN=$($env:MONITOR_AGENT_GITHUB_TOKEN)"
}
New-ItemProperty -Path $serviceKey -Name Environment -PropertyType MultiString -Value $environment -Force | Out-Null
Start-Service monitor-agent
