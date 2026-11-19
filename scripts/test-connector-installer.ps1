#requires -version 5.1
param([string]$Workspace, [string]$Fixture)
$ErrorActionPreference = 'Stop'
Import-Module (Join-Path $PSHOME 'Modules\Microsoft.PowerShell.Utility\Microsoft.PowerShell.Utility.psd1') -ErrorAction Stop
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
function Check([bool]$Value, [string]$Message) { if (-not $Value) { throw $Message } }
$installer = Join-Path $Workspace 'connector\install-windows.ps1'
$tokens = $null; $parseErrors = $null
[void][System.Management.Automation.Language.Parser]::ParseFile($installer, [ref]$tokens, [ref]$parseErrors)
Check ($parseErrors.Count -eq 0) 'Windows PowerShell 5.1 parser rejected installer'
$source = Join-Path $Fixture '解压 package'
$destination = Join-Path $Fixture '用户 install'
[void](New-Item -ItemType Directory -Path $source)
Get-ChildItem -LiteralPath (Join-Path $Workspace 'connector') -File | Copy-Item -Destination $source
Copy-Item -LiteralPath (Join-Path $Workspace 'connector\codex') -Destination (Join-Path $source 'codex') -Recurse
[void](New-Item -ItemType Directory -Path (Join-Path $source 'runtime\plugins') -Force)
foreach ($name in @('package.json', 'package-lock.json')) { Copy-Item -LiteralPath (Join-Path $Workspace ('dsh-runtime\' + $name)) -Destination (Join-Path $source 'runtime') }
Get-ChildItem -LiteralPath (Join-Path $Workspace 'dsh-runtime\plugins') -File -Filter '*.mjs' | Copy-Item -Destination (Join-Path $source 'runtime\plugins')
[IO.File]::WriteAllText((Join-Path $source 'bootstrap.json'), '{"server":"https://fixture.test"}')
[IO.File]::WriteAllText((Join-Path $source '.env'), 'fixture-private-do-not-copy')
. (Join-Path $source 'install-windows.ps1') -LibraryOnly -InstallDirectory $destination -StateDirectory (Join-Path $Fixture 'state')
Check (-not $script:Animation) 'redirected output should not animate'
$rejects = $false
try { [void](Assert-ChildPath (Join-Path $Fixture 'outside') $destination) } catch { $rejects = $true }
Check $rejects 'path guard accepted traversal'
$node = Join-Path $Workspace 'build\dsh\node\node.exe'
Check (-not (Test-NodeRuntime $node)) 'bare Node without npm should not pass installer detection'
# Build a tiny fixture distribution to exercise download/hash/extraction/cleanup without network or global installs.
$fixtureArchive = Join-Path $Fixture 'node-fixture.zip'
$distribution = Join-Path $Fixture 'distribution'
$prefix = 'node-v24.22.2-win-x64'
[void](New-Item -ItemType Directory -Path (Join-Path $distribution ($prefix + '\node_modules\npm\bin')) -Force)
Copy-Item -LiteralPath $node -Destination (Join-Path $distribution ($prefix + '\node.exe'))
[IO.File]::WriteAllText((Join-Path $distribution ($prefix + '\node_modules\npm\bin\npm-cli.js')), 'process.exit(0)')
Compress-Archive -LiteralPath (Join-Path $distribution $prefix) -DestinationPath $fixtureArchive
$script:NodeHashes.x64 = (Get-FileHash -LiteralPath $fixtureArchive -Algorithm SHA256).Hash.ToLowerInvariant()
function Download-NodeArchive([string]$Url, [string]$Destination) { Copy-Item -LiteralPath $fixtureArchive -Destination $Destination }
# Isolate PATH detection so the portable branch is exercised even on a developer machine.
function Find-InstalledNode { return $null }
$env:PROCESSOR_ARCHITECTURE = 'AMD64'; $env:PROCESSOR_ARCHITEW6432 = ''
$portableRoot = Join-Path $Fixture 'portable'; [void](New-Item -ItemType Directory -Path $portableRoot)
$portable = Get-NodeRuntime $portableRoot
Check (Test-NodeRuntime $portable) 'portable runtime did not validate'
Check (@(Get-ChildItem -LiteralPath $portableRoot -Directory -Filter '.node-*').Count -eq 0) 'staging was not cleaned'
$badRoot = Join-Path $Fixture 'bad-hash'; [void](New-Item -ItemType Directory -Path $badRoot)
$script:NodeHashes.x64 = 'invalid-checksum'; $rejects = $false
try { [void](Get-NodeRuntime $badRoot) } catch { $rejects = $true }
Check $rejects 'checksum mismatch did not stop installation'
Check (-not (Test-Path -LiteralPath (Join-Path $badRoot 'node\node.exe'))) 'unverified binary was installed'
Check (@(Get-ChildItem -LiteralPath $badRoot -Directory -Filter '.node-*').Count -eq 0) 'failed staging was not cleaned'
# Mock the only side-effecting boundary: never run cli wizard/install or register HKCU Run in this test.
$script:Invocations = @(); $script:FailCommand = ''
function Get-NodeRuntime([string]$Root) { return $node }
function Invoke-Connector([string]$Node, [string]$Cli, [string[]]$Arguments) {
    $script:Invocations += ,$Arguments
    if ($Arguments[0] -eq $script:FailCommand) { return 7 }
    return 0
}
$result = Install-BojiConnector
Check ($result -eq 0) 'first installation failed'
Check (Test-Path -LiteralPath (Join-Path $destination 'runtime\package-lock.json')) 'runtime lockfile missing'
Check (Test-Path -LiteralPath (Join-Path $destination '双击安装.cmd')) 'Unicode entry point missing'
Check (-not (Test-Path -LiteralPath (Join-Path $destination '.env'))) 'unexpected private file copied'
Check ($script:Invocations.Count -eq 1 -and $script:Invocations[0][0] -eq 'wizard') 'first install command ordering wrong'
Check ($script:Invocations[0] -contains '--state') 'isolated state path was not forwarded'
$script:Invocations = @()
$result = Install-BojiConnector
Check ($result -eq 0) 'update installation failed'
Check ($script:Invocations.Count -eq 2 -and $script:Invocations[0][0] -eq 'stop' -and $script:Invocations[1][0] -eq 'wizard') 'update did not stop before restarting'
$script:Invocations = @(); $script:FailCommand = 'stop'
$result = Install-BojiConnector
Check ($result -eq 1 -and $script:Invocations.Count -eq 1) 'failed stop did not abort installation'
$script:Invocations = @(); $script:FailCommand = 'wizard'
$result = Install-BojiConnector
Check ($result -eq 1) 'failed wizard was reported as successful'
Write-Host 'INSTALLER_TEST_OK'
