#requires -Version 5.1
param(
  [Parameter(Position = 0)]
  [string]$Action = "menu"
)

Set-StrictMode -Version 2.0
$ErrorActionPreference = "Stop"

if ([System.Environment]::OSVersion.Platform -ne [System.PlatformID]::Win32NT) {
  throw "scripts/god.ps1 is for native Windows PowerShell. Use ./scripts/god.sh on macOS/Linux."
}

function Join-PathMany {
  param([Parameter(ValueFromRemainingArguments = $true)][string[]]$Parts)
  if ($Parts.Count -eq 0) {
    return ""
  }
  $path = $Parts[0]
  for ($i = 1; $i -lt $Parts.Count; $i++) {
    $path = Join-Path $path $Parts[$i]
  }
  return $path
}

function Write-GodLog {
  param([string]$Message)
  Write-Host "[GOD] $Message"
}

function Write-GodDiagnostic {
  param([AllowNull()][string]$Message)
  [Console]::Error.WriteLine($Message)
}

function Stop-God {
  param([string]$Message)
  throw "[GOD] error: $Message"
}

function Test-CommandExists {
  param([string]$Name)
  return [bool](Get-Command $Name -ErrorAction SilentlyContinue)
}

function Get-ToolPath {
  param([string[]]$Names)
  foreach ($name in $Names) {
    $cmd = Get-Command $name -ErrorAction SilentlyContinue
    if ($cmd) {
      return $cmd.Source
    }
  }
  return $Names[0]
}

function Quote-PSLiteral {
  param([AllowNull()][string]$Value)
  if ($null -eq $Value) {
    return "''"
  }
  return "'" + $Value.Replace("'", "''") + "'"
}

function Write-TextUtf8NoBom {
  param(
    [string]$Path,
    [string]$Content
  )
  $parent = Split-Path -Parent $Path
  if ($parent) {
    [System.IO.Directory]::CreateDirectory($parent) | Out-Null
  }
  $encoding = New-Object System.Text.UTF8Encoding($false)
  [System.IO.File]::WriteAllText($Path, $Content, $encoding)
}

$script:RootDir = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$script:EnvFile = if ($env:GOD_ENV_FILE) { $env:GOD_ENV_FILE } else { Join-Path $script:RootDir ".env" }

$script:InitialEnv = @{
  GOD_EXPERIMENT = $env:GOD_EXPERIMENT
  GOD_EXPERIMENT_RUN = $env:GOD_EXPERIMENT_RUN
  GOD_HYPOTHESIS_ID = $env:GOD_HYPOTHESIS_ID
  GOD_EXPERIMENT_ID = $env:GOD_EXPERIMENT_ID
  LIVE_WORKSPACE_PATH = $env:LIVE_WORKSPACE_PATH
  GOD_MAP_ID = $env:GOD_MAP_ID
}

$script:StateDir = Join-Path $script:RootDir ".god"
$script:LogDir = Join-Path $script:StateDir "logs"
$script:PidDir = Join-Path $script:StateDir "pids"
$script:RunDir = Join-Path $script:StateDir "run"
New-Item -ItemType Directory -Force -Path $script:LogDir, $script:PidDir, $script:RunDir | Out-Null

$script:BackendPidFile = Join-Path $script:PidDir "backend.pid"
$script:FrontendPidFile = Join-Path $script:PidDir "frontend.pid"
$script:RuntimePidFile = Join-Path $script:PidDir "runtime.pid"
$script:CurrentExperimentFile = Join-Path $script:StateDir "current_experiment.json"
$script:StartRequestFile = Join-Path $script:RunDir "start-request.json"

$script:BackendLog = Join-Path $script:LogDir "backend.log"
$script:FrontendLog = Join-Path $script:LogDir "frontend.log"
$script:RuntimeLog = Join-Path $script:LogDir "runtime.log"

function Get-EnvValue {
  param(
    [string]$Name,
    [string]$Default = ""
  )
  $value = [System.Environment]::GetEnvironmentVariable($Name, "Process")
  if ([string]::IsNullOrEmpty($value)) {
    return $Default
  }
  return $value
}

function Set-ProcessEnv {
  param(
    [string]$Name,
    [AllowNull()][string]$Value
  )
  [System.Environment]::SetEnvironmentVariable($Name, $Value, "Process")
}

function Remove-ProcessEnv {
  param([string]$Name)
  [System.Environment]::SetEnvironmentVariable($Name, $null, "Process")
}

function Refresh-ConfigFromEnv {
  $script:BackendRoot = Get-EnvValue "BACKEND_ROOT" (Join-Path $script:RootDir "agentsociety")
  $pin = Get-Content -LiteralPath (Join-Path $PSScriptRoot "jiuwen-runtime.sha256") -TotalCount 1
  $script:ManagedRuntime = Join-Path $script:StateDir ("jiuwen-" + $pin.Substring(0, 12))
  $script:RuntimeRoot = Get-EnvValue "RUNTIME_ROOT" $script:ManagedRuntime
  $script:LiveWorkspacePath = Get-EnvValue "LIVE_WORKSPACE_PATH" (Join-Path $script:BackendRoot "quick_experiments")

  $script:RuntimeInstance = Get-EnvValue "RUNTIME_INSTANCE" "god-town"
  $script:RuntimeMode = Get-EnvValue "RUNTIME_MODE" "app"
  $script:RuntimeLanguage = Get-EnvValue "RUNTIME_LANGUAGE" "zh"
  $script:RuntimeLegacyInstances = (Get-EnvValue "RUNTIME_LEGACY_INSTANCES" "jiuwenclaw-town jiuwenclaw-town-native-skill").Split(" ", [System.StringSplitOptions]::RemoveEmptyEntries)
  $script:RuntimeAgentPort = [int](Get-EnvValue "RUNTIME_AGENT_PORT" "19092")
  $script:RuntimeWebPort = [int](Get-EnvValue "RUNTIME_WEB_PORT" "20000")
  $script:RuntimeGatewayPort = [int](Get-EnvValue "RUNTIME_GATEWAY_PORT" "20001")
  $script:RuntimeUiPort = [int](Get-EnvValue "RUNTIME_UI_PORT" "6173")

  $script:GodExperiment = Get-EnvValue "GOD_EXPERIMENT" (Get-EnvValue "GOD_HYPOTHESIS_ID" "god_town")
  $script:GodExperimentRun = Get-EnvValue "GOD_EXPERIMENT_RUN" (Get-EnvValue "GOD_EXPERIMENT_ID" "1")
  $script:GodBackendHost = Get-EnvValue "GOD_BACKEND_HOST" (Get-EnvValue "BACKEND_HOST" "127.0.0.1")
  $script:GodBackendPort = [int](Get-EnvValue "GOD_BACKEND_PORT" (Get-EnvValue "BACKEND_PORT" "8001"))
  $script:GodFrontendPort = [int](Get-EnvValue "GOD_FRONTEND_PORT" (Get-EnvValue "AGENTSOCIETY_FRONTEND_PORT" "5174"))
  $script:GodLiveStepTimeout = Get-EnvValue "GOD_LIVE_STEP_TIMEOUT" (Get-EnvValue "AGENTSOCIETY_LIVE_STEP_TIMEOUT" "900")

  $script:BackendUrl = "http://$($script:GodBackendHost):$($script:GodBackendPort)"
  $script:FrontendUrl = "http://127.0.0.1:$($script:GodFrontendPort)"
  $script:RuntimeUiUrl = "http://localhost:$($script:RuntimeUiPort)"
}

Refresh-ConfigFromEnv

function Show-Usage {
  @"
Usage: .\scripts\god.ps1 [menu|setup|configure|start|restart|new-run|stop|status|tail|open]

menu      Interactive menu.
setup     Install or check Python and Node dependencies only.
configure Open the experiment setup wizard and wait for a new experiment request.
start     Start GOD (idempotent; reuses running services) and open frontend pages.
restart   Stop everything cleanly, then start.
new-run   Stop, wipe the current run, then start a fresh session.
stop      Stop GOD and release its ports.
status    Print URLs, ports, and model status.
tail      Follow GOD service logs.
open      Open the GOD frontend pages in the default browser.
"@ | Write-Host
}

function Update-ProcessPath {
  $currentPath = $env:Path
  $machinePath = [System.Environment]::GetEnvironmentVariable("Path", "Machine")
  $userPath = [System.Environment]::GetEnvironmentVariable("Path", "User")
  $localBin = Join-Path $HOME ".local\bin"
  $separator = [System.IO.Path]::PathSeparator
  $seen = [System.Collections.Generic.HashSet[string]]::new([System.StringComparer]::OrdinalIgnoreCase)
  $parts = @($currentPath, $machinePath, $userPath, $localBin) -split [regex]::Escape([string]$separator)
  $env:Path = (($parts | Where-Object { -not [string]::IsNullOrWhiteSpace($_) -and $seen.Add($_) }) -join $separator)
}

function Require-Winget {
  if (-not (Test-CommandExists "winget")) {
    Stop-God "winget is required to auto-install Git and Node.js on Windows. Install App Installer from Microsoft Store, then rerun this command."
  }
}

function Install-WingetPackage {
  param(
    [string]$Id,
    [string]$Name
  )
  Require-Winget
  Write-GodLog "Installing $Name with winget"
  & winget install --id $Id -e --accept-package-agreements --accept-source-agreements
  if ($LASTEXITCODE -ne 0) {
    Stop-God "winget failed to install $Name ($Id)"
  }
  Update-ProcessPath
}

function Install-Uv {
  Write-GodLog "Installing uv"
  Invoke-RestMethod https://astral.sh/uv/install.ps1 | Invoke-Expression
  Update-ProcessPath
  if (-not (Test-CommandExists "uv")) {
    Stop-God "uv was installed but is not available on PATH. Open a new PowerShell window and rerun this command."
  }
}

function Test-NpmAvailable {
  return (Test-CommandExists "npm.cmd") -or (Test-CommandExists "npm")
}

function Ensure-Prerequisites {
  if (-not (Test-CommandExists "uv")) {
    Install-Uv
  }
  if (-not (Test-CommandExists "git")) {
    Install-WingetPackage "Git.Git" "Git"
  }
  if (-not (Test-NpmAvailable)) {
    Install-WingetPackage "OpenJS.NodeJS.LTS" "Node.js LTS"
  }

  Update-ProcessPath
  foreach ($tool in @("uv", "git")) {
    if (-not (Test-CommandExists $tool)) {
      Stop-God "$tool is not available after installation. Open a new PowerShell window and rerun this command."
    }
  }
  if (-not (Test-NpmAvailable)) {
    Stop-God "npm is not available after Node.js installation. Open a new PowerShell window and rerun this command."
  }
}

function Read-DotEnv {
  if (-not (Test-Path $script:EnvFile)) {
    return
  }
  foreach ($line in [System.IO.File]::ReadAllLines($script:EnvFile)) {
    if ($line -match '^\s*#' -or $line -notmatch '^\s*([A-Za-z_][A-Za-z0-9_]*)=(.*)$') {
      continue
    }
    $key = $Matches[1]
    $value = $Matches[2].Trim()
    if (($value.StartsWith('"') -and $value.EndsWith('"')) -or ($value.StartsWith("'") -and $value.EndsWith("'"))) {
      if ($value.Length -ge 2) {
        $value = $value.Substring(1, $value.Length - 2)
      }
    }
    Set-ProcessEnv $key $value
  }
}

function Set-EnvValue {
  param(
    [string]$Key,
    [string]$Value
  )
  $lines = @()
  if (Test-Path $script:EnvFile) {
    $lines = [System.IO.File]::ReadAllLines($script:EnvFile)
  }
  $out = New-Object System.Collections.Generic.List[string]
  $seen = $false
  foreach ($line in $lines) {
    if ($line -like "$Key=*") {
      $out.Add("$Key=$Value")
      $seen = $true
    } else {
      $out.Add($line)
    }
  }
  if (-not $seen) {
    if ($out.Count -gt 0 -and $out[$out.Count - 1] -ne "") {
      $out.Add("")
    }
    $out.Add("$Key=$Value")
  }
  Write-TextUtf8NoBom $script:EnvFile (($out -join "`n").TrimEnd() + "`n")
  Set-ProcessEnv $Key $Value
  Refresh-ConfigFromEnv
}

function Set-EnvValuesInFile {
  param(
    [string]$Path,
    [hashtable]$Values
  )
  $lines = @()
  if (Test-Path $Path) {
    $lines = [System.IO.File]::ReadAllLines($Path)
  }
  $out = New-Object System.Collections.Generic.List[string]
  $seen = @{}
  foreach ($line in $lines) {
    $replaced = $false
    foreach ($key in $Values.Keys) {
      if ($line -like "$key=*") {
        $out.Add("$key=$($Values[$key])")
        $seen[$key] = $true
        $replaced = $true
        break
      }
    }
    if (-not $replaced) {
      $out.Add($line)
    }
  }
  foreach ($key in $Values.Keys) {
    if (-not $seen.ContainsKey($key)) {
      if ($out.Count -gt 0 -and $out[$out.Count - 1] -ne "") {
        $out.Add("")
      }
      $out.Add("$key=$($Values[$key])")
    }
  }
  Write-TextUtf8NoBom $Path (($out -join "`n").TrimEnd() + "`n")
}

function Get-ObjectPropertyValue {
  param(
    [AllowNull()][object]$Object,
    [string]$Name,
    [AllowNull()][object]$Default = $null
  )
  if ($null -ne $Object -and $Object.PSObject.Properties[$Name]) {
    return $Object.$Name
  }
  return $Default
}

function Export-InternalEnv {
  $godLlmKey = Get-EnvValue "GOD_LLM_API_KEY" (Get-EnvValue "AGENTSOCIETY_LLM_API_KEY" (Get-EnvValue "JIUWENCLAW_API_KEY" ""))
  $godLlmBase = Get-EnvValue "GOD_LLM_API_BASE" (Get-EnvValue "AGENTSOCIETY_LLM_API_BASE" (Get-EnvValue "JIUWENCLAW_API_BASE" ""))
  $godLlmModel = Get-EnvValue "GOD_LLM_MODEL" (Get-EnvValue "AGENTSOCIETY_LLM_MODEL" (Get-EnvValue "JIUWENCLAW_MODEL" ""))
  $godEmbeddingKey = Get-EnvValue "GOD_EMBEDDING_API_KEY" (Get-EnvValue "AGENTSOCIETY_EMBEDDING_API_KEY" (Get-EnvValue "JIUWENCLAW_EMBED_API_KEY" ""))
  $godEmbeddingBase = Get-EnvValue "GOD_EMBEDDING_API_BASE" (Get-EnvValue "AGENTSOCIETY_EMBEDDING_API_BASE" (Get-EnvValue "JIUWENCLAW_EMBED_API_BASE" ""))
  $godEmbeddingModel = Get-EnvValue "GOD_EMBEDDING_MODEL" (Get-EnvValue "AGENTSOCIETY_EMBEDDING_MODEL" (Get-EnvValue "JIUWENCLAW_EMBED_MODEL" ""))

  if ([string]::IsNullOrEmpty($godLlmBase)) { $godLlmBase = "https://api.openai.com/v1" }
  if ([string]::IsNullOrEmpty($godLlmModel)) { $godLlmModel = "gpt-5.4" }
  $nanoModel = Get-EnvValue "GOD_LLM_NANO_MODEL" ""
  if ([string]::IsNullOrEmpty($nanoModel)) {
    if ($godLlmModel -eq "gpt-5.4") {
      $nanoModel = "gpt-5.4-nano"
    } else {
      $nanoModel = ($godLlmModel -replace '\.[^.]*$', '') + ".*-nano"
    }
  }
  if ([string]::IsNullOrEmpty($godEmbeddingKey)) { $godEmbeddingKey = $godLlmKey }
  if ([string]::IsNullOrEmpty($godEmbeddingBase)) { $godEmbeddingBase = $godLlmBase }
  if ([string]::IsNullOrEmpty($godEmbeddingModel)) { $godEmbeddingModel = "text-embedding-3-large" }

  Set-ProcessEnv "GOD_LLM_API_KEY" $godLlmKey
  Set-ProcessEnv "GOD_LLM_API_BASE" $godLlmBase
  Set-ProcessEnv "GOD_LLM_MODEL" $godLlmModel
  Set-ProcessEnv "GOD_EMBEDDING_API_KEY" $godEmbeddingKey
  Set-ProcessEnv "GOD_EMBEDDING_API_BASE" $godEmbeddingBase
  Set-ProcessEnv "GOD_EMBEDDING_MODEL" $godEmbeddingModel

  Set-ProcessEnv "AGENTSOCIETY_LLM_API_KEY" $godLlmKey
  Set-ProcessEnv "AGENTSOCIETY_LLM_API_BASE" $godLlmBase
  Set-ProcessEnv "AGENTSOCIETY_LLM_MODEL" $godLlmModel
  Set-ProcessEnv "AGENTSOCIETY_NANO_LLM_MODEL" $nanoModel
  Set-ProcessEnv "AGENTSOCIETY_EMBEDDING_API_KEY" $godEmbeddingKey
  Set-ProcessEnv "AGENTSOCIETY_EMBEDDING_API_BASE" $godEmbeddingBase
  Set-ProcessEnv "AGENTSOCIETY_EMBEDDING_MODEL" $godEmbeddingModel

  Set-ProcessEnv "JIUWENCLAW_API_KEY" $godLlmKey
  Set-ProcessEnv "JIUWENCLAW_API_BASE" $godLlmBase
  Set-ProcessEnv "JIUWENCLAW_MODEL" $godLlmModel
  Set-ProcessEnv "JIUWENCLAW_MODEL_PROVIDER" (Get-EnvValue "JIUWENCLAW_MODEL_PROVIDER" "OpenAI")
  Set-ProcessEnv "JIUWENCLAW_EMBED_API_KEY" $godEmbeddingKey
  Set-ProcessEnv "JIUWENCLAW_EMBED_API_BASE" $godEmbeddingBase
  Set-ProcessEnv "JIUWENCLAW_EMBED_MODEL" $godEmbeddingModel

  Set-ProcessEnv "BACKEND_HOST" $script:GodBackendHost
  Set-ProcessEnv "BACKEND_PORT" ([string]$script:GodBackendPort)
  Set-ProcessEnv "AGENTSOCIETY_FRONTEND_PORT" ([string]$script:GodFrontendPort)
  Set-ProcessEnv "GOD_HYPOTHESIS_ID" $script:GodExperiment
  Set-ProcessEnv "GOD_EXPERIMENT_ID" $script:GodExperimentRun
}

function Load-CurrentExperiment {
  if (-not (Test-Path $script:CurrentExperimentFile)) {
    return
  }
  try {
    $data = Get-Content -LiteralPath $script:CurrentExperimentFile -Raw -Encoding UTF8 | ConvertFrom-Json
  } catch {
    return
  }
  $hypothesisId = Get-ObjectPropertyValue $data "hypothesis_id" ""
  $experimentId = Get-ObjectPropertyValue $data "experiment_id" ""
  $workspacePath = Get-ObjectPropertyValue $data "workspace_path" ""
  if (($script:InitialEnv.GOD_EXPERIMENT -eq $null) -and ($script:InitialEnv.GOD_HYPOTHESIS_ID -eq $null) -and $hypothesisId) {
    Set-ProcessEnv "GOD_EXPERIMENT" ([string]$hypothesisId)
  }
  if (($script:InitialEnv.GOD_EXPERIMENT_RUN -eq $null) -and ($script:InitialEnv.GOD_EXPERIMENT_ID -eq $null) -and $experimentId) {
    Set-ProcessEnv "GOD_EXPERIMENT_RUN" ([string]$experimentId)
  }
  if (($script:InitialEnv.LIVE_WORKSPACE_PATH -eq $null) -and $workspacePath) {
    Set-ProcessEnv "LIVE_WORKSPACE_PATH" ([string]$workspacePath)
  }
}

function Load-Env {
  Read-DotEnv

  if ($script:InitialEnv.GOD_EXPERIMENT -ne $null) {
    Set-ProcessEnv "GOD_EXPERIMENT" $script:InitialEnv.GOD_EXPERIMENT
  } elseif ($script:InitialEnv.GOD_HYPOTHESIS_ID -ne $null) {
    Set-ProcessEnv "GOD_EXPERIMENT" $script:InitialEnv.GOD_HYPOTHESIS_ID
  } else {
    Remove-ProcessEnv "GOD_EXPERIMENT"
    Remove-ProcessEnv "GOD_HYPOTHESIS_ID"
  }

  if ($script:InitialEnv.GOD_EXPERIMENT_RUN -ne $null) {
    Set-ProcessEnv "GOD_EXPERIMENT_RUN" $script:InitialEnv.GOD_EXPERIMENT_RUN
  } elseif ($script:InitialEnv.GOD_EXPERIMENT_ID -ne $null) {
    Set-ProcessEnv "GOD_EXPERIMENT_RUN" $script:InitialEnv.GOD_EXPERIMENT_ID
  } else {
    Remove-ProcessEnv "GOD_EXPERIMENT_RUN"
    Remove-ProcessEnv "GOD_EXPERIMENT_ID"
  }

  if ($script:InitialEnv.LIVE_WORKSPACE_PATH -ne $null) {
    Set-ProcessEnv "LIVE_WORKSPACE_PATH" $script:InitialEnv.LIVE_WORKSPACE_PATH
  }
  if ($script:InitialEnv.GOD_MAP_ID -ne $null) {
    Set-ProcessEnv "GOD_MAP_ID" $script:InitialEnv.GOD_MAP_ID
  } else {
    Remove-ProcessEnv "GOD_MAP_ID"
  }

  Refresh-ConfigFromEnv
  Export-InternalEnv
  Load-CurrentExperiment
  Refresh-ConfigFromEnv
  Export-InternalEnv
  Refresh-ConfigFromEnv
}

function Get-ConfiguredState {
  param([string]$Value)
  if ([string]::IsNullOrEmpty($Value)) {
    return "missing"
  }
  return "configured"
}

function Ensure-EnvFile {
  $envWasCreated = $false
  if (-not (Test-Path $script:EnvFile)) {
    Copy-Item (Join-Path $script:RootDir ".env.example") $script:EnvFile
    Set-EnvValuesInFile $script:EnvFile @{
      GOD_BACKEND_PORT = [string]$script:GodBackendPort
      GOD_FRONTEND_PORT = [string]$script:GodFrontendPort
    }
    $envWasCreated = $true
    Write-GodLog "Created .env from .env.example"
  }

  Load-Env

  if ((Get-EnvValue "GOD_SETUP_MODE" "0") -eq "1") {
    Set-EnvValue "GOD_LLM_API_BASE" (Get-EnvValue "GOD_LLM_API_BASE" "https://api.openai.com/v1")
    Set-EnvValue "GOD_LLM_MODEL" (Get-EnvValue "GOD_LLM_MODEL" "gpt-5.4")
    Set-EnvValue "GOD_EMBEDDING_MODEL" (Get-EnvValue "GOD_EMBEDDING_MODEL" "text-embedding-3-large")
    Load-Env
    return
  }

  if ([string]::IsNullOrEmpty((Get-EnvValue "GOD_LLM_API_KEY" ""))) {
    if ([Environment]::UserInteractive) {
      $secureKey = Read-Host "[GOD] LLM API key is required. Paste it now" -AsSecureString
      $bstr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secureKey)
      try {
        $apiKey = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($bstr)
      } finally {
        [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr)
      }
      if ([string]::IsNullOrEmpty($apiKey)) {
        Stop-God "LLM API key is empty"
      }
      Set-EnvValue "GOD_LLM_API_KEY" $apiKey
    } else {
      Stop-God "GOD_LLM_API_KEY is empty. Fill $($script:EnvFile) first."
    }
  }

  if ($envWasCreated -and [Environment]::UserInteractive) {
    $defaultApiBase = Get-EnvValue "GOD_LLM_API_BASE" "https://api.openai.com/v1"
    $defaultModel = Get-EnvValue "GOD_LLM_MODEL" "gpt-5.4"
    $apiBaseInput = Read-Host "[GOD] LLM API base URL [$defaultApiBase]"
    $modelInput = Read-Host "[GOD] LLM model [$defaultModel]"
    if ([string]::IsNullOrEmpty($apiBaseInput)) { $apiBaseInput = $defaultApiBase }
    if ([string]::IsNullOrEmpty($modelInput)) { $modelInput = $defaultModel }
    Set-EnvValue "GOD_LLM_API_BASE" $apiBaseInput
    Set-EnvValue "GOD_LLM_MODEL" $modelInput
  }

  Set-EnvValue "GOD_LLM_API_BASE" (Get-EnvValue "GOD_LLM_API_BASE" "https://api.openai.com/v1")
  Set-EnvValue "GOD_LLM_MODEL" (Get-EnvValue "GOD_LLM_MODEL" "gpt-5.4")
  Set-EnvValue "GOD_EMBEDDING_MODEL" (Get-EnvValue "GOD_EMBEDDING_MODEL" "text-embedding-3-large")
  Load-Env
}

function Test-PortOpen {
  param([int]$Port)
  foreach ($address in @([System.Net.IPAddress]::Loopback, [System.Net.IPAddress]::IPv6Loopback)) {
    $client = $null
    try {
      $client = [System.Net.Sockets.TcpClient]::new($address.AddressFamily)
      $async = $client.BeginConnect($address, $Port, $null, $null)
      if ($async.AsyncWaitHandle.WaitOne(350)) {
        $client.EndConnect($async)
        return $true
      }
    } catch {
    } finally {
      if ($null -ne $client) {
        $client.Close()
      }
    }
  }
  return $false
}

function Wait-ForPort {
  param(
    [int]$Port,
    [string]$Label,
    [int]$TimeoutSeconds,
    [string]$PidFile,
    [string]$Setting
  )
  $serviceId = [int](Get-Content -LiteralPath $PidFile -Raw)
  $deadline = (Get-Date).AddSeconds($TimeoutSeconds)
  while ((Get-Date) -lt $deadline) {
    if (Test-ServicePort $Port $PidFile $Setting) {
      Write-GodLog "$Label ready on port $Port"
      return
    }
    if (-not (Get-Process -Id $serviceId -ErrorAction SilentlyContinue)) {
      $log = Join-Path $script:LogDir ([IO.Path]::GetFileNameWithoutExtension($PidFile) + ".log")
      Stop-God "$Label exited during startup. See $log"
    }
    Start-Sleep -Seconds 1
  }
  Write-WaitTimeoutContext $Label $Port
  Stop-God "Timed out waiting for $Label on port $Port"
}

function Write-WaitTimeoutContext {
  param(
    [string]$Label,
    [int]$Port
  )
  Write-GodDiagnostic "[GOD] timeout diagnostics for $Label on port $Port"
  try {
    Get-NetTCPConnection -State Listen -LocalPort $Port -ErrorAction SilentlyContinue |
      Format-Table -AutoSize |
      Out-String |
      ForEach-Object { Write-GodDiagnostic $_ }
  } catch {
  }
  if ($Label -like "Agent runtime*" -and (Test-Path $script:RuntimeLog)) {
    Write-GodDiagnostic "[GOD] recent runtime log:"
    Get-Content $script:RuntimeLog -Tail 80 | ForEach-Object { Write-GodDiagnostic $_ }
  }
  if ($Label -eq "Backend" -and (Test-Path $script:BackendLog)) {
    Write-GodDiagnostic "[GOD] recent backend log:"
    Get-Content $script:BackendLog -Tail 80 | ForEach-Object { Write-GodDiagnostic $_ }
  }
}

function ConvertTo-UrlEncoded {
  param([string]$Value)
  return [System.Uri]::EscapeDataString($Value)
}

function Get-ReplayUrl {
  return "$($script:FrontendUrl)/pixel-replay/$($script:GodExperiment)/$($script:GodExperimentRun)"
}

function Get-SessionUrl {
  $workspace = ConvertTo-UrlEncoded $script:LiveWorkspacePath
  return "$($script:BackendUrl)/api/v1/live-experiments/$($script:GodExperiment)/$($script:GodExperimentRun)/sessions?workspace_path=$workspace"
}

function Get-RunStepUrl {
  $workspace = ConvertTo-UrlEncoded $script:LiveWorkspacePath
  return "$($script:BackendUrl)/api/v1/live-experiments/$($script:GodExperiment)/$($script:GodExperimentRun)/run-step?workspace_path=$workspace"
}

function Get-StopLiveUrl {
  $workspace = ConvertTo-UrlEncoded $script:LiveWorkspacePath
  return "$($script:BackendUrl)/api/v1/live-experiments/$($script:GodExperiment)/$($script:GodExperimentRun)/stop?workspace_path=$workspace"
}

function Get-SetupUrl {
  return "$($script:FrontendUrl)/setup"
}

function Show-FrontendLinks {
  Write-Host ("Control room:     {0}" -f (Get-ReplayUrl))
  if (Test-OwnedPort $script:RuntimeUiPort $script:RuntimePidFile) {
    Write-Host ("Agent runtime UI: {0}" -f $script:RuntimeUiUrl)
  }
}

function Open-BrowserWindow {
  param([string]$Url)
  if ((Get-EnvValue "GOD_OPEN_BROWSER" "1") -ne "1") {
    return
  }
  Start-Process $Url | Out-Null
}

function Open-FrontendPages {
  Write-GodLog "Opening frontend pages"
  Open-BrowserWindow (Get-ReplayUrl)
  if (Test-OwnedPort $script:RuntimeUiPort $script:RuntimePidFile) {
    Open-BrowserWindow $script:RuntimeUiUrl
  }
}

function Open-SetupPage {
  Write-GodLog "Opening setup wizard"
  Open-BrowserWindow (Get-SetupUrl)
  Write-Host ("Setup wizard:     {0}" -f (Get-SetupUrl))
}

function Get-CurrentExperimentConfigPath {
  if (-not (Test-Path $script:CurrentExperimentFile)) {
    return $null
  }
  try {
    $data = Get-Content -LiteralPath $script:CurrentExperimentFile -Raw -Encoding UTF8 | ConvertFrom-Json
  } catch {
    return $null
  }
  $hypothesisId = [string](Get-ObjectPropertyValue $data "hypothesis_id" "")
  $rawExperimentId = Get-ObjectPropertyValue $data "experiment_id" ""
  $experimentId = if ($rawExperimentId) { [string]$rawExperimentId } else { "1" }
  if ([string]::IsNullOrWhiteSpace($hypothesisId) -or [string]::IsNullOrWhiteSpace($experimentId)) {
    return $null
  }
  $rawWorkspace = Get-ObjectPropertyValue $data "workspace_path" ""
  $workspace = if ($rawWorkspace) { [string]$rawWorkspace } else { $script:LiveWorkspacePath }
  return Join-PathMany $workspace "hypothesis_$hypothesisId" "experiment_$experimentId" "init" "init_config.json"
}

function Test-CurrentExperimentConfig {
  $configPath = Get-CurrentExperimentConfigPath
  return (-not [string]::IsNullOrEmpty($configPath)) -and (Test-Path -LiteralPath $configPath -PathType Leaf)
}

function Get-ExperimentConfigPath {
  return Join-PathMany $script:LiveWorkspacePath "hypothesis_$($script:GodExperiment)" "experiment_$($script:GodExperimentRun)" "init" "init_config.json"
}

function Test-ExperimentRequiresRuntime {
  $configPath = Get-ExperimentConfigPath
  if (-not (Test-Path -LiteralPath $configPath -PathType Leaf)) {
    Stop-God "Experiment config not found: $configPath"
  }
  $configPath = (Resolve-Path -LiteralPath $configPath).Path
  $helperPath = Join-PathMany "packages" "agentsociety2" "agentsociety2" "agent" "brains" "config.py"
  $required = Invoke-CheckedCommand -FilePath (Get-ToolPath @("uv")) -Arguments @("run", "--no-project", "--managed-python", "python", $helperPath, $configPath) -WorkingDirectory $script:BackendRoot
  return ($required -eq "1")
}

function Test-PendingStartRequest {
  if (-not (Test-Path $script:StartRequestFile)) {
    return $false
  }
  if ((Test-Path $script:CurrentExperimentFile) -and ((Get-Item $script:StartRequestFile).LastWriteTime -lt (Get-Item $script:CurrentExperimentFile).LastWriteTime)) {
    $stalePath = "$($script:StartRequestFile).stale.$((Get-Date).ToString('yyyyMMdd_HHmmss'))"
    Write-GodLog "Ignoring stale setup startup request: $($script:StartRequestFile)"
    try {
      Move-Item $script:StartRequestFile $stalePath -Force
    } catch {
      Remove-Item $script:StartRequestFile -Force -ErrorAction SilentlyContinue
    }
    return $false
  }
  return $true
}

function Test-ReadyStartConfig {
  Load-Env
  return (-not [string]::IsNullOrEmpty((Get-EnvValue "GOD_LLM_API_KEY" ""))) -and (Test-CurrentExperimentConfig)
}

function Require-CurrentExperimentConfig {
  if (-not (Test-CurrentExperimentConfig)) {
    Stop-God "No current experiment is configured. Run .\scripts\god.ps1 start and choose an experiment in setup."
  }
}

function Get-ProcessTree {
  param([int]$ProcessId)
  if ($ProcessId -le 0) {
    return
  }
  $processes = @(Get-CimInstance Win32_Process -ErrorAction Stop)
  $root = $processes | Where-Object { $_.ProcessId -eq $ProcessId } | Select-Object -First 1
  if (-not $root -or -not $root.CreationDate) {
    return
  }
  $members = @{ $ProcessId = $root }
  do {
    $count = $members.Count
    foreach ($process in $processes) {
      $parent = $members[[int]$process.ParentProcessId]
      if ($parent -and -not $members.ContainsKey([int]$process.ProcessId) -and $process.CreationDate -ge $parent.CreationDate) {
        $members[[int]$process.ProcessId] = $process
      }
    }
  } while ($members.Count -gt $count)
  return $members.Values | Sort-Object CreationDate -Descending
}

function Get-ServiceProcessId {
  param([string]$Path)
  if (-not (Test-Path -LiteralPath $Path -PathType Leaf)) {
    return 0
  }
  $text = Get-Content -LiteralPath $Path -ErrorAction SilentlyContinue | Select-Object -First 1
  $processId = 0
  [int]::TryParse($text, [ref]$processId) | Out-Null
  if ($processId -le 0) {
    return 0
  }
  $process = Get-CimInstance Win32_Process -Filter "ProcessId = $processId" -ErrorAction SilentlyContinue
  # The launcher embeds this checkout's log path in its encoded command.
  if ($process -and $process.CommandLine -match '(?:^|\s)-EncodedCommand\s+([A-Za-z0-9+/=]+)') {
    try {
      $command = [System.Text.Encoding]::Unicode.GetString([Convert]::FromBase64String($Matches[1]))
      $log = Join-Path $script:LogDir ([IO.Path]::GetFileNameWithoutExtension($Path) + ".log")
      if ($command.IndexOf((Quote-PSLiteral $log), [StringComparison]::OrdinalIgnoreCase) -ge 0) {
        return $processId
      }
    } catch {
    }
  }
  return 0
}

function Get-PortListeners {
  param([int]$Port)
  $processIds = @()
  try {
    $processIds = @(Get-NetTCPConnection -State Listen -LocalPort $Port -ErrorAction SilentlyContinue |
      Select-Object -ExpandProperty OwningProcess -Unique)
  } catch {
    $processIds = @()
  }

  if ($processIds.Count -eq 0) {
    try {
      $processIds = @(netstat -ano -p tcp |
        Select-String "LISTENING" |
        Where-Object { $_.Line -match "[:.]$Port\s" } |
        ForEach-Object { ($_ -split '\s+')[-1] } |
        Select-Object -Unique)
    } catch {
      $processIds = @()
    }
  }

  return $processIds | Where-Object { $_ -and ([int]$_) -gt 0 } | Select-Object -Unique
}

function Test-OwnedPort {
  param([int]$Port, [string]$PidFile)
  $rootId = Get-ServiceProcessId $PidFile
  if (-not $rootId) {
    return $false
  }
  $listeners = @(Get-PortListeners $Port)
  foreach ($listener in $listeners) {
    $ancestor = [int]$listener
    while ($ancestor -gt 0 -and $ancestor -ne $rootId) {
      $process = Get-CimInstance Win32_Process -Filter "ProcessId = $ancestor" -ErrorAction SilentlyContinue
      if (-not $process -or $process.ParentProcessId -eq $ancestor) {
        return $false
      }
      $ancestor = [int]$process.ParentProcessId
    }
    if ($ancestor -ne $rootId) {
      return $false
    }
  }
  return ($listeners.Count -gt 0)
}

function Test-ServicePort {
  param([int]$Port, [string]$PidFile, [string]$Setting)
  if (-not (Test-PortOpen $Port)) {
    return $false
  }
  if (-not (Test-OwnedPort $Port $PidFile)) {
    Stop-God "Port $Port is occupied. Set $Setting to an unused port in $script:EnvFile and retry."
  }
  return $true
}

function Confirm-ControlPorts {
  param([switch]$ReuseServices)
  $frontendUp = Test-ServicePort $script:GodFrontendPort $script:FrontendPidFile GOD_FRONTEND_PORT
  $backendUp = Test-ServicePort $script:GodBackendPort $script:BackendPidFile GOD_BACKEND_PORT
  if ($ReuseServices -and (
    (-not $backendUp -and ($frontendUp -or (Get-ServiceProcessId $script:BackendPidFile))) -or
    (-not $frontendUp -and (Get-ServiceProcessId $script:FrontendPidFile))
  )) {
    Stop-God "Running GOD services do not match the configured ports. Run .\scripts\god.cmd restart."
  }
}

function Stop-PidFile {
  param([string]$Path, [string]$Label)
  $processId = Get-ServiceProcessId $Path
  if ($processId -gt 0) {
    $snapshot = @(Get-ProcessTree -ProcessId $processId)
    Write-GodLog "Stopping $Label pid=$processId"
    # Native stop can remove the Front before its independently launched workers.
    if ($Path -eq $script:RuntimePidFile) {
      Stop-RuntimeInstance $script:RuntimeInstance
    }
    foreach ($process in $snapshot) {
      $current = Get-CimInstance Win32_Process -Filter "ProcessId = $($process.ProcessId)" -ErrorAction SilentlyContinue
      if ($current -and $current.CreationDate -eq $process.CreationDate) {
        $target = Get-Process -Id $process.ProcessId -ErrorAction SilentlyContinue
        if ($target) {
          try {
            Stop-Process -InputObject $target -Force -ErrorAction Stop
            if (-not $target.WaitForExit(2000)) {
              Stop-God "Service process $($process.ProcessId) did not stop"
            }
          } catch {
            # The shell may exit on its own as soon as its last child stops.
            $remaining = Get-CimInstance Win32_Process -Filter "ProcessId = $($process.ProcessId)" -ErrorAction Stop
            if ($remaining -and $remaining.CreationDate -eq $process.CreationDate) { throw }
          }
        }
      }
    }
  }
  Remove-Item -LiteralPath $Path -Force -ErrorAction SilentlyContinue
}

function Stop-ControlServices {
  Stop-PidFile $script:FrontendPidFile "control room"
  Stop-PidFile $script:BackendPidFile "backend"
}

function Start-DetachedService {
  param(
    [string]$SessionName,
    [string]$PidFile,
    [string]$Command,
    [string]$LogPath = ""
  )
  $psExe = (Get-Process -Id $PID).Path
  if ([string]::IsNullOrEmpty($psExe)) {
    $psExe = "powershell.exe"
  }
  if (-not [string]::IsNullOrEmpty($LogPath)) {
    $Command = @(
      "`$ErrorActionPreference = 'Stop'",
      "try {",
      $Command,
      "} catch {",
      "  '[GOD] service startup error' | Out-File -FilePath $(Quote-PSLiteral $LogPath) -Append -Encoding utf8",
      "  `$_.Exception.Message | Out-File -FilePath $(Quote-PSLiteral $LogPath) -Append -Encoding utf8",
      "  `$_.ScriptStackTrace | Out-File -FilePath $(Quote-PSLiteral $LogPath) -Append -Encoding utf8",
      "  exit 1",
      "}"
    ) -join "`n"
  }
  $encoded = [Convert]::ToBase64String([System.Text.Encoding]::Unicode.GetBytes($Command))
  $process = Start-Process -FilePath $psExe `
    -ArgumentList @("-NoProfile", "-ExecutionPolicy", "Bypass", "-EncodedCommand", $encoded) `
    -PassThru `
    -WindowStyle Hidden
  Write-TextUtf8NoBom $PidFile ("$($process.Id)`n")
  Start-Sleep -Seconds 2
  if (-not (Get-Process -Id $process.Id -ErrorAction SilentlyContinue)) {
    if (-not [string]::IsNullOrEmpty($LogPath) -and (Test-Path $LogPath)) {
      Write-GodDiagnostic "[GOD] recent $SessionName log ($LogPath):"
      Get-Content $LogPath -Tail 80 -ErrorAction SilentlyContinue | ForEach-Object { Write-GodDiagnostic $_ }
    }
    Stop-God "$SessionName exited during startup. See $LogPath"
  }
}

function Stop-RuntimeInstance {
  param([string]$Name)
  if (-not (Test-Path -LiteralPath $script:RuntimeRoot -PathType Container)) {
    return
  }
  Push-Location -LiteralPath $script:RuntimeRoot
  try {
    $launcher = Join-PathMany (Get-EnvValue "UV_PROJECT_ENVIRONMENT" ".venv") "Scripts" "jiuwenswarm-start.exe"
    if (Test-Path -LiteralPath $launcher -PathType Leaf) {
      Invoke-NativeCommand -FilePath (Resolve-Path -LiteralPath $launcher).Path -ArgumentList @("--stop", $Name) *> $null
    }
  } catch {
  } finally {
    Pop-Location
  }
}

function Stop-All {
  Write-GodLog "Stopping GOD services"
  if (Test-OwnedPort $script:GodBackendPort $script:BackendPidFile) {
    try {
      Invoke-RestMethod -Method Post -Uri (Get-StopLiveUrl) -TimeoutSec 10 | Out-Null
    } catch {
    }
  }
  Stop-ControlServices
  Stop-PidFile $script:RuntimePidFile "agent runtime"
}

function Remove-PathSafe {
  param(
    [string]$Path,
    [string]$Label
  )
  if (Test-Path $Path) {
    Write-GodLog "Removing $Label"
    Remove-Item $Path -Recurse -Force -ErrorAction SilentlyContinue
  }
}

function Remove-ExperimentRuns {
  if (-not (Test-Path $script:LiveWorkspacePath)) {
    return
  }
  Write-GodLog "Removing experiment run directories"
  Get-ChildItem -Path $script:LiveWorkspacePath -Directory -Recurse -ErrorAction SilentlyContinue |
    Where-Object { $_.Name -eq "run" -or $_.Name -like "run_*" } |
    ForEach-Object { Remove-Item $_.FullName -Recurse -Force -ErrorAction SilentlyContinue }
}

function Remove-RuntimeRegistryEntries {
  if (-not (Test-Path $script:RuntimeRoot) -or -not (Test-CommandExists "uv")) {
    return
  }
  $names = @($script:RuntimeInstance) + $script:RuntimeLegacyInstances
  $helper = Join-PathMany $script:RootDir "scripts" "god_runtime_instance.py"
  Push-Location $script:RuntimeRoot
  try {
    & (Get-ToolPath @("uv")) run --no-sync python $helper forget @names
    if ($LASTEXITCODE -ne 0) {
      Write-GodLog "Could not update runtime registry; continuing reset"
    }
  } catch {
    Write-GodLog "Could not update runtime registry; continuing reset"
  } finally {
    Pop-Location
  }
}

function Reset-Factory {
  Ensure-Prerequisites
  Write-GodLog "Factory reset"
  Stop-All
  Remove-ExperimentRuns
  Remove-RuntimeRegistryEntries
  $runtimeHome = Get-EnvValue "JIUWENSWARM_HOME" $HOME
  foreach ($name in @($script:RuntimeInstance) + $script:RuntimeLegacyInstances) {
    if ($name -notmatch '^[a-zA-Z0-9_-]{1,64}$') {
      continue
    }
    Remove-PathSafe (Join-PathMany $HOME ".jiuwenclaw-instances" $name) "legacy runtime instance state"
    Remove-PathSafe (Join-PathMany $runtimeHome ".jiuwenswarm-instances" $name) "runtime instance state"
  }
  Remove-PathSafe $script:EnvFile ".env"
  Remove-PathSafe $script:StateDir "state and logs"
  Remove-PathSafe (Join-Path $script:BackendRoot ".venv") "backend virtualenv"
  Remove-PathSafe (Join-PathMany $script:BackendRoot "frontend" "node_modules") "frontend dependencies"
  Write-GodLog "Factory reset complete."
}

function Invoke-NativeCommand {
  param(
    [Parameter(ValueFromPipeline = $true)]
    [AllowNull()][object]$InputObject,
    [string]$FilePath,
    [object[]]$ArgumentList,
    [string]$LogPath = ""
  )
  begin {
    $previousEap = $ErrorActionPreference
    $previousOutputEncoding = $OutputEncoding
    $previousInputEncoding = $null
    $ErrorActionPreference = "Continue"
    $pipelineInput = New-Object System.Collections.Generic.List[object]
  }
  process {
    if ($null -ne $InputObject) {
      $pipelineInput.Add($InputObject)
    }
  }
  end {
    try {
      $hasInput = $pipelineInput.Count -gt 0
      $inputText = if ($hasInput) { ($pipelineInput | ForEach-Object { [string]$_ }) -join [Environment]::NewLine } else { $null }
      if ($hasInput) {
        $utf8 = [System.Text.UTF8Encoding]::new($false)
        $previousInputEncoding = [Console]::InputEncoding
        [Console]::InputEncoding = $utf8
        $OutputEncoding = $utf8
      }
      if ($LogPath) {
        if ($hasInput) {
          $inputText | & $FilePath @ArgumentList 2>&1 | Out-File -FilePath $LogPath -Append -Encoding utf8
        } else {
          & $FilePath @ArgumentList 2>&1 | Out-File -FilePath $LogPath -Append -Encoding utf8
        }
      } else {
        if ($hasInput) {
          $inputText | & $FilePath @ArgumentList
        } else {
          & $FilePath @ArgumentList
        }
      }
    } finally {
      $ErrorActionPreference = $previousEap
      $OutputEncoding = $previousOutputEncoding
      if ($null -ne $previousInputEncoding) {
        [Console]::InputEncoding = $previousInputEncoding
      }
    }
  }
}

function Get-DetachedNativeExecLine {
  param(
    [string]$FilePath,
    [string]$ArgumentExpression,
    [string]$LogPath = ""
  )
  $redirect = if ($LogPath) {
    " 2>&1 | Out-File -FilePath $(Quote-PSLiteral $LogPath) -Append -Encoding utf8"
  } else {
    ""
  }
  return "`$ErrorActionPreference = 'Continue'; & $(Quote-PSLiteral $FilePath) $ArgumentExpression$redirect; if (`$LASTEXITCODE -ne 0) { exit `$LASTEXITCODE }"
}

function Invoke-CheckedCommand {
  param(
    [string]$FilePath,
    [string[]]$Arguments,
    [string]$WorkingDirectory
  )
  Push-Location $WorkingDirectory
  try {
    Invoke-NativeCommand -FilePath $FilePath -ArgumentList $Arguments
    if ($LASTEXITCODE -ne 0) {
      Stop-God "Command failed: $FilePath $($Arguments -join ' ')"
    }
  } finally {
    Pop-Location
  }
}

function Ensure-BackendDependencies {
  if ((Get-EnvValue "GOD_SKIP_SETUP" "0") -eq "1") {
    return
  }
  $uv = Get-ToolPath @("uv")
  Write-GodLog "Ensuring backend Python dependencies (first run may take several minutes)"
  $sync = @("sync", "--managed-python", "--locked", "--no-dev", "--inexact")
  Invoke-CheckedCommand -FilePath $uv -Arguments $sync -WorkingDirectory $script:BackendRoot
}

function Setup-Dependencies {
  param([Nullable[bool]]$RuntimeRequired = $null)
  Ensure-Prerequisites
  if ((Get-EnvValue "GOD_SKIP_SETUP" "0") -eq "1") {
    Write-GodLog "Skipping dependency setup (GOD_SKIP_SETUP=1)"
    return
  }

  if ($null -eq $RuntimeRequired) {
    $selected = $script:InitialEnv.GOD_EXPERIMENT -or $script:InitialEnv.GOD_HYPOTHESIS_ID -or (Test-CurrentExperimentConfig)
    $RuntimeRequired = $selected -and (Test-ExperimentRequiresRuntime)
  }

  $node = Get-ToolPath @("node.exe", "node")
  $installFrontend = Join-PathMany $script:RootDir "scripts" "god_frontend_deps.mjs"

  Ensure-BackendDependencies

  $backendFrontend = Join-Path $script:BackendRoot "frontend"
  Invoke-CheckedCommand -FilePath $node -Arguments @($installFrontend, "control-room") -WorkingDirectory $backendFrontend

  if ($RuntimeRequired) { Install-RuntimeDependencies }
}

function Install-RuntimeDependencies {
  $uv = Get-ToolPath @("uv")
  if ($script:RuntimeRoot -eq $script:ManagedRuntime) {
    $install = @("run", "--no-sync", "--managed-python", "python", (Join-Path $PSScriptRoot "god_runtime.py"), "--sync")
    Invoke-CheckedCommand -FilePath $uv -Arguments $install -WorkingDirectory $script:BackendRoot
  } else {
    Write-GodLog "Syncing external agent runtime Python dependencies"
    Invoke-CheckedCommand -FilePath $uv -Arguments @("sync", "--locked", "--managed-python") -WorkingDirectory $script:RuntimeRoot
  }

  if ($script:RuntimeMode -ne "dev") { return }
  $node = Get-ToolPath @("node.exe", "node")
  $installFrontend = Join-PathMany $script:RootDir "scripts" "god_frontend_deps.mjs"
  $runtimeFrontend = Join-PathMany $script:RuntimeRoot "jiuwenswarm" "channels" "web" "frontend"
  Invoke-CheckedCommand -FilePath $node -Arguments @($installFrontend, "runtime UI") -WorkingDirectory $runtimeFrontend
}

function Sync-RuntimeModelEnv {
  param([string]$Workspace)
  if (-not (Test-Path $workspace)) {
    return
  }
  $apiKey = Get-EnvValue "GOD_LLM_API_KEY" ""
  $apiBase = Get-EnvValue "GOD_LLM_API_BASE" ""
  $model = Get-EnvValue "GOD_LLM_MODEL" ""
  if ([string]::IsNullOrEmpty($apiKey) -or [string]::IsNullOrEmpty($apiBase) -or [string]::IsNullOrEmpty($model)) {
    return
  }
  Write-GodLog "Syncing runtime model config"
  $configEnv = Join-PathMany $workspace "config" ".env"
  Set-EnvValuesInFile $configEnv @{
    API_KEY = $apiKey
    API_BASE = $apiBase
    MODEL_NAME = $model
    MODEL_PROVIDER = Get-EnvValue "JIUWENCLAW_MODEL_PROVIDER" "OpenAI"
    EMBED_API_KEY = Get-EnvValue "GOD_EMBEDDING_API_KEY" $apiKey
    EMBED_API_BASE = Get-EnvValue "GOD_EMBEDDING_API_BASE" $apiBase
    EMBED_MODEL = Get-EnvValue "GOD_EMBEDDING_MODEL" ""
  }
}

function Ensure-RuntimeInstance {
  $uv = Get-ToolPath @("uv")
  $helper = Join-PathMany $script:RootDir "scripts" "god_runtime_instance.py"
  $arguments = @(
    "run", "--locked", "python", $helper, "configure",
    $script:RuntimeInstance, $script:RuntimeLanguage,
    $script:RuntimeAgentPort, $script:RuntimeWebPort, $script:RuntimeGatewayPort, $script:RuntimeUiPort
  )
  Push-Location $script:RuntimeRoot
  try {
    $workspace = (Invoke-NativeCommand -FilePath $uv -ArgumentList $arguments | ConvertFrom-Json).workspace
    if ($LASTEXITCODE -ne 0) {
      Stop-God "Failed to configure runtime instance"
    }
  } finally {
    Pop-Location
  }
  Sync-RuntimeModelEnv $workspace
}

function Prepare-Experiment {
  param([Nullable[bool]]$RuntimeRequired = $null)
  $configPath = Get-ExperimentConfigPath
  if (-not (Test-Path -LiteralPath $configPath -PathType Leaf)) {
    Stop-God "Experiment config not found: $configPath"
  }
  if ($null -eq $RuntimeRequired) {
    $RuntimeRequired = Test-ExperimentRequiresRuntime
  }

  $port = if ($RuntimeRequired) { $script:RuntimeAgentPort } else { 0 }
  $helper = Join-PathMany "packages" "agentsociety2" "agentsociety2" "society" "launch_config.py"
  Write-GodLog "Preparing experiment: $($script:GodExperiment) (run $($script:GodExperimentRun))"
  Invoke-CheckedCommand -FilePath (Get-ToolPath @("uv")) -Arguments @("run", "--no-project", "--managed-python", "python", $helper, (Resolve-Path -LiteralPath $configPath).Path, (Resolve-Path -LiteralPath $script:BackendRoot).Path, [string]$port) -WorkingDirectory $script:BackendRoot
}

function Start-Runtime {
  $agentReady = Test-ServicePort $script:RuntimeAgentPort $script:RuntimePidFile RUNTIME_AGENT_PORT
  $webReady = Test-ServicePort $script:RuntimeWebPort $script:RuntimePidFile RUNTIME_WEB_PORT
  $gatewayReady = Test-ServicePort $script:RuntimeGatewayPort $script:RuntimePidFile RUNTIME_GATEWAY_PORT
  $uiReady = $script:RuntimeMode -eq "app" -or (Test-ServicePort $script:RuntimeUiPort $script:RuntimePidFile RUNTIME_UI_PORT)
  $ready = $agentReady -and $webReady -and $gatewayReady -and $uiReady
  if ((-not $ready) -and (Get-ServiceProcessId $script:RuntimePidFile)) {
    Stop-PidFile $script:RuntimePidFile "agent runtime"
  }
  Ensure-RuntimeInstance
  if ($ready) {
    Write-GodLog "Agent runtime already up"
    return
  }

  Write-GodLog "Starting agent runtime"
  Write-TextUtf8NoBom $script:RuntimeLog ""
  $uv = Get-ToolPath @("uv")
  $runtimeCmd = @(
    "`$ErrorActionPreference = 'Stop'",
    "Set-Location $(Quote-PSLiteral $script:RuntimeRoot)",
    "`$env:GOD_JIUWEN_LOCAL_MEMORY = '1'",
    (Get-DetachedNativeExecLine -FilePath $uv -ArgumentExpression "run --locked jiuwenswarm-start $(Quote-PSLiteral $script:RuntimeMode) --name $(Quote-PSLiteral $script:RuntimeInstance)" -LogPath $script:RuntimeLog)
  ) -join "; "
  Start-DetachedService -SessionName $script:RuntimeInstance -PidFile $script:RuntimePidFile -Command $runtimeCmd -LogPath $script:RuntimeLog

  Wait-ForPort $script:RuntimeAgentPort "Agent runtime" 180 $script:RuntimePidFile RUNTIME_AGENT_PORT
  Wait-ForPort $script:RuntimeWebPort "Agent runtime web" 120 $script:RuntimePidFile RUNTIME_WEB_PORT
  Wait-ForPort $script:RuntimeGatewayPort "Agent runtime gateway" 120 $script:RuntimePidFile RUNTIME_GATEWAY_PORT
  if ($script:RuntimeMode -ne "app") {
    Wait-ForPort $script:RuntimeUiPort "Agent runtime UI" 120 $script:RuntimePidFile RUNTIME_UI_PORT
  }
}

function Test-BackendHealthy {
  if (-not (Test-OwnedPort $script:GodBackendPort $script:BackendPidFile)) {
    return $false
  }
  try {
    Invoke-RestMethod -Uri "$($script:BackendUrl)/health" -TimeoutSec 5 | Out-Null
    return $true
  } catch {
    return $false
  }
}

function Start-Backend {
  Ensure-EnvFile
  if (Test-ServicePort $script:GodBackendPort $script:BackendPidFile GOD_BACKEND_PORT) {
    if (-not (Test-BackendHealthy)) {
      Stop-God "Backend is not responding. See $script:BackendLog"
    }
    Write-GodLog "Backend already up"
    return
  }

  Ensure-BackendDependencies
  Write-GodLog "Starting backend"
  Write-TextUtf8NoBom $script:BackendLog ""
  $uv = Get-ToolPath @("uv")
  $backendLogLevel = Get-EnvValue "BACKEND_LOG_LEVEL" "info"
  $backendCmd = @(
    "`$ErrorActionPreference = 'Stop'",
    "Set-Location $(Quote-PSLiteral $script:BackendRoot)",
    "`$env:GOD_ROOT = $(Quote-PSLiteral $script:RootDir)",
    "`$env:GOD_ENV_FILE = $(Quote-PSLiteral $script:EnvFile)",
    "`$env:LIVE_WORKSPACE_PATH = $(Quote-PSLiteral $script:LiveWorkspacePath)",
    "`$env:AGENTSOCIETY_LLM_API_BASE = $(Quote-PSLiteral (Get-EnvValue 'AGENTSOCIETY_LLM_API_BASE' 'https://api.openai.com/v1'))",
    "`$env:AGENTSOCIETY_LLM_MODEL = $(Quote-PSLiteral (Get-EnvValue 'AGENTSOCIETY_LLM_MODEL' 'gpt-5.4'))",
    "`$env:AGENTSOCIETY_NANO_LLM_MODEL = $(Quote-PSLiteral (Get-EnvValue 'AGENTSOCIETY_NANO_LLM_MODEL' 'gpt-5.4-nano'))",
    "`$env:AGENTSOCIETY_EMBEDDING_API_BASE = $(Quote-PSLiteral (Get-EnvValue 'AGENTSOCIETY_EMBEDDING_API_BASE' (Get-EnvValue 'AGENTSOCIETY_LLM_API_BASE' 'https://api.openai.com/v1')))",
    "`$env:AGENTSOCIETY_EMBEDDING_MODEL = $(Quote-PSLiteral (Get-EnvValue 'AGENTSOCIETY_EMBEDDING_MODEL' 'text-embedding-3-large'))",
    "`$env:BACKEND_HOST = $(Quote-PSLiteral $script:GodBackendHost)",
    "`$env:BACKEND_PORT = $(Quote-PSLiteral ([string]$script:GodBackendPort))",
    "`$env:AGENTSOCIETY_LIVE_STEP_TIMEOUT = $(Quote-PSLiteral $script:GodLiveStepTimeout)",
    "`$env:BACKEND_LOG_LEVEL = $(Quote-PSLiteral $backendLogLevel)",
    (Get-DetachedNativeExecLine -FilePath $uv -ArgumentExpression "run --locked --no-dev python -m agentsociety2.backend.run --log-level $(Quote-PSLiteral $backendLogLevel)" -LogPath $script:BackendLog)
  ) -join "; "
  Start-DetachedService -SessionName "god-backend" -PidFile $script:BackendPidFile -Command $backendCmd -LogPath $script:BackendLog

  $backendStartTimeout = [int](Get-EnvValue "GOD_BACKEND_START_TIMEOUT" "180")
  Wait-ForPort $script:GodBackendPort "Backend" $backendStartTimeout $script:BackendPidFile GOD_BACKEND_PORT
  $deadline = (Get-Date).AddSeconds(30)
  while ((Get-Date) -lt $deadline) {
    if (Test-BackendHealthy) {
      return
    }
    Start-Sleep -Seconds 1
  }
  Stop-God "Backend port is open but /health did not respond"
}

function Start-Frontend {
  if (Test-ServicePort $script:GodFrontendPort $script:FrontendPidFile GOD_FRONTEND_PORT) {
    Write-GodLog "Control room already up"
    return
  }

  Write-GodLog "Starting control room"
  Write-TextUtf8NoBom $script:FrontendLog ""
  $npm = Get-ToolPath @("npm.cmd", "npm")
  $frontendRoot = Join-Path $script:BackendRoot "frontend"
  $frontendCmd = @(
    "`$ErrorActionPreference = 'Stop'",
    "Set-Location $(Quote-PSLiteral $frontendRoot)",
    "`$env:NODE_ENV = 'development'",
    "`$env:VITE_REPLAY_WORKSPACE_PATH = $(Quote-PSLiteral $script:LiveWorkspacePath)",
    "`$env:VITE_DEFAULT_REPLAY_HYPOTHESIS_ID = $(Quote-PSLiteral $script:GodExperiment)",
    "`$env:VITE_DEFAULT_REPLAY_EXPERIMENT_ID = $(Quote-PSLiteral $script:GodExperimentRun)",
    (Get-DetachedNativeExecLine -FilePath $npm -ArgumentExpression "run dev -- --host 127.0.0.1 --port $(Quote-PSLiteral ([string]$script:GodFrontendPort))" -LogPath $script:FrontendLog)
  ) -join "; "
  Start-DetachedService -SessionName "god-frontend" -PidFile $script:FrontendPidFile -Command $frontendCmd -LogPath $script:FrontendLog
  Wait-ForPort $script:GodFrontendPort "Control room" 120 $script:FrontendPidFile GOD_FRONTEND_PORT
}

function Start-SetupServices {
  Set-ProcessEnv "GOD_SETUP_MODE" "1"
  Ensure-EnvFile
  Confirm-ControlPorts
  Setup-Dependencies -RuntimeRequired $false
  Remove-Item $script:StartRequestFile -Force -ErrorAction SilentlyContinue
  Stop-All
  Start-Backend
  Start-Frontend
  Open-SetupPage
}

function Receive-StartRequest {
  try {
    $data = Get-Content -LiteralPath $script:StartRequestFile -Raw -Encoding UTF8 | ConvertFrom-Json
  } catch {
    Stop-God "Could not read setup start request"
  }
  $hypothesisId = [string](Get-ObjectPropertyValue $data "hypothesis_id" "")
  $rawExperimentId = Get-ObjectPropertyValue $data "experiment_id" ""
  $experimentId = if ($rawExperimentId) { [string]$rawExperimentId } else { "1" }
  $rawWorkspacePath = Get-ObjectPropertyValue $data "workspace_path" ""
  $workspacePath = if ($rawWorkspacePath) { [string]$rawWorkspacePath } else { "" }
  if ([string]::IsNullOrWhiteSpace($hypothesisId)) {
    Stop-God "Setup start request is missing hypothesis_id"
  }
  try {
    Move-Item $script:StartRequestFile "$($script:StartRequestFile).consumed" -Force
  } catch {
    Remove-Item $script:StartRequestFile -Force -ErrorAction SilentlyContinue
  }
  Set-ProcessEnv "GOD_EXPERIMENT" $hypothesisId
  Set-ProcessEnv "GOD_EXPERIMENT_RUN" $experimentId
  if (-not [string]::IsNullOrWhiteSpace($workspacePath)) {
    Set-ProcessEnv "LIVE_WORKSPACE_PATH" $workspacePath
  }
  Load-Env
  Write-GodLog "Received start request: $($script:GodExperiment) / experiment_$($script:GodExperimentRun)"
}

function Wait-ForStartRequest {
  Write-GodLog "Waiting for setup wizard to save and request startup"
  $nextNotice = (Get-Date).AddSeconds(30)
  $pidFiles = @($script:FrontendPidFile, $script:BackendPidFile)
  $setupPids = @(Get-Content -LiteralPath $pidFiles -ErrorAction SilentlyContinue)
  function Test-SetupServicesMatch {
    $recordedPids = @(Get-Content -LiteralPath $pidFiles -ErrorAction SilentlyContinue)
    return $setupPids.Count -eq 2 -and ($setupPids -join ",") -eq ($recordedPids -join ",")
  }
  while (Test-SetupServicesMatch) {
    if (Test-Path $script:StartRequestFile) {
      Receive-StartRequest
      $setupError = $null
      if ((Get-EnvValue "GOD_SKIP_SETUP" "0") -ne "1" -and (Test-ExperimentRequiresRuntime)) {
        try {
          Install-RuntimeDependencies
        } catch {
          $setupError = $_.Exception
        }
      }
      # A slow install can outlive stop or a new wizard. Leave its request and services alone.
      if (-not (Test-SetupServicesMatch)) { break }
      if ($setupError) {
        Move-Item -LiteralPath "$($script:StartRequestFile).consumed" -Destination "$($script:StartRequestFile).failed" -Force
        Write-GodDiagnostic $setupError.Message
        Write-GodLog "Runtime setup failed. Retry or choose another backend in the setup wizard."
        continue
      }
      return
    }
    Start-Sleep -Seconds 2
    if ((Get-Date) -ge $nextNotice) {
      Write-GodLog "Still waiting on $(Get-SetupUrl)"
      $nextNotice = (Get-Date).AddSeconds(30)
    }
  }
  Stop-God "Setup services stopped or restarted. Run .\scripts\god.cmd start to open setup again."
}

function Start-WithSetupIfNeeded {
  Load-Env
  if (Test-PendingStartRequest) {
    Write-GodLog "Applying pending setup startup request"
    Receive-StartRequest
    Remove-ProcessEnv "GOD_SETUP_MODE"
    Stop-All
    Start-All
    return
  }
  if (Test-ReadyStartConfig) {
    Start-All
    return
  }

  Write-GodLog "No complete experiment configuration found; starting setup wizard first"
  Configure-Experiment
}

function Configure-Experiment {
  Write-GodLog "Starting new experiment setup wizard"
  Start-SetupServices
  Wait-ForStartRequest
  Remove-ProcessEnv "GOD_SETUP_MODE"
  Stop-ControlServices
  Start-All -FromWizard
}

function New-LiveSession {
  if (-not (Test-BackendHealthy)) {
    Confirm-ControlPorts -ReuseServices
    Start-Backend
  }
  Write-GodLog "Creating live session"
  try {
    $statusJson = Invoke-RestMethod -Method Post -Uri (Get-SessionUrl) -ContentType "application/json" -Body "{}"
  } catch {
    Stop-God "Failed to create live session"
  }
  $stepCount = if ($statusJson.PSObject.Properties["step_count"]) { [int]$statusJson.step_count } else { 0 }
  if ((Get-EnvValue "GOD_PRIME_FIRST_STEP" "1") -ne "0" -and $stepCount -eq 0) {
    Write-GodLog "Priming live session (step 1)"
    try {
      Invoke-RestMethod -Method Post -Uri (Get-RunStepUrl) -ContentType "application/json" -Body '{"initial_only":true}' | Out-Null
    } catch {
      Stop-God "Failed to run the first live step"
    }
  }
}

function Start-All {
  param([switch]$FromWizard)
  Load-Env
  Require-CurrentExperimentConfig
  Ensure-EnvFile
  Confirm-ControlPorts -ReuseServices
  Ensure-Prerequisites
  $runtimeRequired = Test-ExperimentRequiresRuntime
  if (-not $FromWizard) { Setup-Dependencies -RuntimeRequired $runtimeRequired }
  Prepare-Experiment -RuntimeRequired $runtimeRequired
  if ($runtimeRequired) {
    Start-Runtime
  }
  Start-Backend
  Start-Frontend
  New-LiveSession
  Show-Status
}

function Restart-All {
  Ensure-Prerequisites
  Stop-All
  Start-WithSetupIfNeeded
}

function Start-NewRun {
  Ensure-Prerequisites
  Load-Env
  Require-CurrentExperimentConfig
  $freshPrefix = "$($script:GodExperiment)_fresh_$((Get-Date).ToString('yyyyMMdd_HHmmss'))"
  Stop-All
  $runDir = Join-PathMany $script:LiveWorkspacePath "hypothesis_$($script:GodExperiment)" "experiment_$($script:GodExperimentRun)" "run"
  Write-GodLog "New run will clear: $runDir"
  if (Test-Path -LiteralPath $runDir) {
    Remove-Item -LiteralPath $runDir -Recurse -Force
  }
  Write-GodLog "Cleared previous run"
  Write-TextUtf8NoBom (Join-Path $runDir ".god-session-prefix") "$freshPrefix`n"
  Set-ProcessEnv "GOD_SESSION_PREFIX" $freshPrefix
  Start-All
}

function Show-PortStatus {
  param([string]$Label, [int]$Port, [string]$PidFile)
  $status = "down"
  if (Test-PortOpen $Port) {
    $status = if (Test-OwnedPort $Port $PidFile) { "up" } else { "occupied" }
  }
  "{0,-24} {1} {2}" -f $Label, $Port, $status | Write-Host
}

function Show-Status {
  Load-Env
  Write-Host ""
  Write-Host "GOD status"
  Write-Host "----------"
  Show-PortStatus "Backend" $script:GodBackendPort $script:BackendPidFile
  Show-PortStatus "Control room" $script:GodFrontendPort $script:FrontendPidFile
  Show-PortStatus "Agent runtime" $script:RuntimeAgentPort $script:RuntimePidFile
  Show-PortStatus "Agent runtime web" $script:RuntimeWebPort $script:RuntimePidFile
  Show-PortStatus "Agent runtime gateway" $script:RuntimeGatewayPort $script:RuntimePidFile
  if ($script:RuntimeMode -ne "app" -or (Test-OwnedPort $script:RuntimeUiPort $script:RuntimePidFile)) {
    Show-PortStatus "Agent runtime UI" $script:RuntimeUiPort $script:RuntimePidFile
  }
  Write-Host ""
  Write-Host "URLs"
  Show-FrontendLinks
  Write-Host ("Backend:          {0}/health" -f $script:BackendUrl)
  Write-Host ""
  Write-Host "Current experiment"
  if (Test-CurrentExperimentConfig) {
    Write-Host ("Experiment:     {0} / experiment_{1}" -f $script:GodExperiment, $script:GodExperimentRun)
    Write-Host ("Workspace:      {0}" -f $script:LiveWorkspacePath)
  } else {
    Write-Host "Experiment:     <not configured>"
  }
  Write-Host ""
  Write-Host "Model"
  Write-Host ("API key:       {0}" -f (Get-ConfiguredState (Get-EnvValue "GOD_LLM_API_KEY" "")))
  Write-Host ("API base:      {0}" -f (Get-EnvValue "GOD_LLM_API_BASE" "<unset>"))
  Write-Host ("Model:         {0}" -f (Get-EnvValue "GOD_LLM_MODEL" "<unset>"))
}

function Watch-Logs {
  foreach ($logPath in @($script:RuntimeLog, $script:BackendLog, $script:FrontendLog)) {
    if (-not (Test-Path $logPath)) {
      Write-TextUtf8NoBom $logPath ""
    }
  }
  Get-Content $script:RuntimeLog, $script:BackendLog, $script:FrontendLog -Wait
}

function Open-Replay {
  Load-Env
  if (-not (Test-CurrentExperimentConfig)) {
    Open-SetupPage
    return
  }
  Open-FrontendPages
}

function Show-InteractiveMenu {
  @"

GOD - Govern, Observe, Direct

1. Start
2. Restart
3. New run (reset replay and start fresh)
4. Configure new experiment
5. Status
6. Stop
7. Tail logs
8. Setup dependencies only

"@ | Write-Host
  $choice = Read-Host "Choose"
  switch ($choice) {
    "1" { Start-WithSetupIfNeeded }
    "" { Start-WithSetupIfNeeded }
    "2" { Restart-All }
    "3" { Start-NewRun }
    "4" { Configure-Experiment; Open-FrontendPages }
    "5" { Show-Status }
    "6" { Stop-All }
    "7" { Watch-Logs }
    "8" { Setup-Dependencies; Set-ProcessEnv "GOD_SETUP_MODE" "1"; Ensure-EnvFile }
    default { Show-Usage; exit 2 }
  }
}

Load-Env

switch ($Action) {
  "menu" { Show-InteractiveMenu }
  "setup" { Setup-Dependencies; Set-ProcessEnv "GOD_SETUP_MODE" "1"; Ensure-EnvFile }
  "configure" { Configure-Experiment; Open-FrontendPages }
  "start" { Start-WithSetupIfNeeded; Open-FrontendPages }
  "restart" { Restart-All; Open-FrontendPages }
  "new-run" { Start-NewRun; Open-FrontendPages }
  "factory-reset" { Reset-Factory }
  "reset" { Reset-Factory }
  "session" { Ensure-Prerequisites; Prepare-Experiment; New-LiveSession }
  "stop" { Stop-All }
  "status" { Show-Status }
  "tail" { Watch-Logs }
  "open" { Open-Replay }
  "-h" { Show-Usage }
  "--help" { Show-Usage }
  "help" { Show-Usage }
  default { Show-Usage; exit 2 }
}
