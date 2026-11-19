#requires -version 5.1
[CmdletBinding()]
param(
    [string]$InstallDirectory = (Join-Path $env:LOCALAPPDATA 'BojiConnector'),
    [string]$StateDirectory = '',
    [switch]$LibraryOnly
)
$ErrorActionPreference = 'Stop'
$script:NodeVersion = '24.22.2'
$script:NodeHashes = @{
    x64 = 'ca1bff5d8ead13c9f2ea404a176db46bd430704d5b5113734049fa365e7799e2'
    arm64 = 'f47968c213105077f64c6510f007632c0ca2574802a0b5067c327c49abe1c468'
}
$script:Animation = -not [Console]::IsOutputRedirected -and -not (Test-Path Env:NO_COLOR) -and $env:TERM -ne 'dumb' -and $env:BOJI_NO_ANIMATION -ne '1' -and -not $env:CI
$script:Tick = 0
$script:Phase = ''
$script:PhaseStarted = Get-Date
$script:InstallerLog = ''
function Write-InstallLog([string]$Message) {
    if ($script:InstallerLog) { Add-Content -LiteralPath $script:InstallerLog -Value ((Get-Date -Format o) + ' ' + $Message) -Encoding UTF8 }
}
function Show-Tick([string]$Detail = '') {
    if (-not $script:Animation) { return }
    $frames = @('|', '/', '-', '\')
    $elapsed = [math]::Round(((Get-Date) - $script:PhaseStarted).TotalSeconds, 1)
    $message = $frames[($script:Tick++ % $frames.Count)] + ' ' + $script:Phase + ' ' + $Detail + ' · ' + $elapsed + 's'
    $width = 90
    try { $width = [math]::Max(20, [Console]::WindowWidth - 2) } catch { }
    $limit = [math]::Max(12, [int]($width / 2))
    if ($message.Length -gt $limit) { $message = $message.Substring(0, $limit - 1) + '…' }
    [Console]::Write([char]13 + (' ' * $width) + [char]13 + $message)
}
function Start-Phase([int]$Step, [string]$Label) {
    $script:Phase = '[' + $Step + '/6] ' + $Label
    $script:PhaseStarted = Get-Date
    Write-InstallLog $script:Phase
    if ($script:Animation) { Show-Tick } else { Write-Host ('🧩 ' + $script:Phase) }
}
function End-Phase([bool]$Success = $true) {
    if ($script:Animation) {
        $width = 90
        try { $width = [math]::Max(20, [Console]::WindowWidth - 2) } catch { }
        [Console]::Write([char]13 + (' ' * $width) + [char]13)
    }
    $icon = if ($Success) { '✅' } else { '❌' }
    $elapsed = [math]::Round(((Get-Date) - $script:PhaseStarted).TotalSeconds, 1)
    Write-Host ($icon + ' ' + $script:Phase + ' (' + $elapsed + 's)')
    Write-InstallLog ($script:Phase + $(if ($Success) { ' OK' } else { ' FAILED' }))
    $script:Phase = ''
}
function Assert-ChildPath([string]$Child, [string]$Parent) {
    $resolvedChild = [IO.Path]::GetFullPath($Child)
    $resolvedParent = [IO.Path]::GetFullPath($Parent).TrimEnd([IO.Path]::DirectorySeparatorChar) + [IO.Path]::DirectorySeparatorChar
    if (-not $resolvedChild.StartsWith($resolvedParent, [StringComparison]::OrdinalIgnoreCase)) { throw '安装临时路径超出预期目录。' }
    $cursor = $resolvedChild
    while ($cursor) {
        if (Test-Path -LiteralPath $cursor) {
            if ((Get-Item -LiteralPath $cursor -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw '安装路径包含链接或重解析点，请选择普通目录。' }
        }
        $parentPath = [IO.Path]::GetDirectoryName($cursor)
        if ($parentPath -eq $cursor) { break }
        $cursor = $parentPath
    }
    return $resolvedChild
}
function Test-NodeRuntime([string]$Executable) {
    if (-not (Test-Path -LiteralPath $Executable -PathType Leaf)) { return $false }
    try {
        $version = (& $Executable --version 2>$null | Out-String).Trim()
        if ($LASTEXITCODE -ne 0 -or $version -notmatch '^v(\d+)\.' -or [int]$Matches[1] -lt 24) { return $false }
        $base = Split-Path -Parent $Executable
        $npm = Join-Path $base 'node_modules\npm\bin\npm-cli.js'
        return (Test-Path -LiteralPath $npm -PathType Leaf)
    } catch { return $false }
}
function Download-NodeArchive([string]$Url, [string]$Destination) {
    Add-Type -AssemblyName System.Net.Http
    [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
    $client = [Net.Http.HttpClient]::new()
    $client.Timeout = [TimeSpan]::FromMinutes(5)
    $response = $null; $inputStream = $null; $outputStream = $null
    try {
        $task = $client.GetAsync($Url, [Net.Http.HttpCompletionOption]::ResponseHeadersRead)
        while (-not $task.Wait(100)) { Show-Tick '下载官方 Node.js' }
        $response = $task.GetAwaiter().GetResult()
        [void]$response.EnsureSuccessStatusCode()
        $length = $response.Content.Headers.ContentLength
        $inputStream = $response.Content.ReadAsStreamAsync().GetAwaiter().GetResult()
        $outputStream = [IO.File]::Create($Destination)
        $buffer = New-Object byte[] 81920
        [long]$received = 0
        $deadline = (Get-Date).AddMinutes(5)
        while ($true) {
            $read = $inputStream.ReadAsync($buffer, 0, $buffer.Length)
            while (-not $read.Wait(100)) {
                if ((Get-Date) -gt $deadline) { $client.CancelPendingRequests(); throw 'Node.js 下载超时，请检查网络后重试。' }
                Show-Tick ('下载 ' + [math]::Round($received / 1MB, 1) + ' MB')
            }
            $count = $read.GetAwaiter().GetResult()
            if ($count -eq 0) { break }
            $outputStream.Write($buffer, 0, $count); $received += $count
            $progress = if ($length -gt 0) { [math]::Floor(100 * $received / $length).ToString() + '%' } else { [math]::Round($received / 1MB, 1).ToString() + ' MB' }
            Show-Tick ('下载 ' + $progress)
        }
    } finally {
        if ($outputStream) { $outputStream.Dispose() }
        if ($inputStream) { $inputStream.Dispose() }
        if ($response) { $response.Dispose() }
        $client.Dispose()
    }
}
function Find-InstalledNode { return Get-Command node.exe -ErrorAction SilentlyContinue }
function Get-NodeRuntime([string]$Root) {
    $portable = Join-Path $Root 'node\node.exe'
    if (Test-NodeRuntime $portable) { return $portable }
    $installed = Find-InstalledNode
    if ($installed -and (Test-NodeRuntime $installed.Source)) { return $installed.Source }
    $architecture = $env:PROCESSOR_ARCHITEW6432
    if (-not $architecture) { $architecture = $env:PROCESSOR_ARCHITECTURE }
    $arch = if ($architecture -eq 'ARM64') { 'arm64' } elseif ($architecture -eq 'AMD64') { 'x64' } else { throw '此安装包支持 Windows x64 / ARM64。' }
    $staging = Assert-ChildPath (Join-Path $Root ('.node-' + [guid]::NewGuid().ToString('N'))) $Root
    [void](New-Item -ItemType Directory -Path $staging)
    try {
        $prefix = 'node-v' + $script:NodeVersion + '-win-' + $arch
        $archive = Join-Path $staging 'node.zip'
        Download-NodeArchive ('https://nodejs.org/dist/v' + $script:NodeVersion + '/' + $prefix + '.zip') $archive
        Show-Tick '校验 SHA-256'
        if ((Get-FileHash -LiteralPath $archive -Algorithm SHA256).Hash.ToLowerInvariant() -ne $script:NodeHashes[$arch]) { throw 'Node.js 文件校验失败，已停止安装；请检查网络后重新下载。' }
        Show-Tick '解压运行环境'
        Expand-Archive -LiteralPath $archive -DestinationPath $staging
        $destination = Assert-ChildPath (Join-Path $Root 'node') $Root
        [void](New-Item -ItemType Directory -Path $destination -Force)
        Get-ChildItem -LiteralPath (Join-Path $staging $prefix) -Force | Copy-Item -Destination $destination -Recurse -Force
        if (-not (Test-NodeRuntime $portable)) { throw 'Node.js 环境检查失败，请查看安装日志。' }
        return $portable
    } finally {
        $checked = Assert-ChildPath $staging $Root
        if (Test-Path -LiteralPath $checked) { Remove-Item -LiteralPath $checked -Recurse -Force }
    }
}
function Copy-ConnectorFiles([string]$Source, [string]$Destination) {
    $files = @('cli.mjs', 'engine.mjs', 'codex-command.mjs', 'codex-install.mjs', 'codex-runtime.mjs', 'codex-hook.mjs', 'codex-mcp.mjs', 'codex\package.json', 'codex\package-lock.json', 'stdio.mjs', 'terminal.mjs', 'install-runtime.mjs', 'ssh-discovery.mjs', 'README.md', 'install-windows.ps1', '双击安装.cmd', 'runtime\package.json', 'runtime\package-lock.json')
    if (Test-Path -LiteralPath (Join-Path $Source 'bootstrap.json')) { $files += 'bootstrap.json' }
    $plugins = Join-Path $Source 'runtime\plugins'
    $files += @(Get-ChildItem -LiteralPath $plugins -File -Filter '*.mjs' | ForEach-Object { 'runtime\plugins\' + $_.Name })
    foreach ($name in $files) {
        $from = Assert-ChildPath (Join-Path $Source $name) $Source
        [void](Assert-ChildPath (Join-Path $Destination $name) $Destination)
        if (-not (Test-Path -LiteralPath $from -PathType Leaf)) { throw ('安装包缺少文件：' + $name + '。请先完整解压 ZIP。') }
    }
    foreach ($name in $files) {
        $from = Join-Path $Source $name
        $to = Assert-ChildPath (Join-Path $Destination $name) $Destination
        if ([IO.Path]::GetFullPath($from) -eq $to) { continue }
        [void](New-Item -ItemType Directory -Path (Split-Path -Parent $to) -Force)
        Copy-Item -LiteralPath $from -Destination $to -Force
        Show-Tick $name
    }
}
function Invoke-Connector([string]$Node, [string]$Cli, [string[]]$Arguments) {
    & $Node $Cli @Arguments | Out-Host
    return $LASTEXITCODE
}
function Install-BojiConnector {
    [Console]::InputEncoding = [Text.UTF8Encoding]::new($false)
    [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
    $OutputEncoding = [Console]::OutputEncoding
    $root = [IO.Path]::GetFullPath($InstallDirectory)
    [void](Assert-ChildPath (Join-Path $root '.check') $root)
    [void](New-Item -ItemType Directory -Path $root -Force)
    $script:InstallerLog = Join-Path $root 'install.log'
    Write-Host ''
    Write-Host '🤖 Boji 电脑连接器 · 一键安装' -ForegroundColor Cyan
    Write-Host '无需管理员权限；安装到当前用户目录，不修改你的项目文件。'
    Write-Host ''
    try {
        Start-Phase 1 '检查 Node.js / npm 运行环境'
        $node = Get-NodeRuntime $root
        $env:PATH = (Split-Path -Parent $node) + ';' + $env:PATH
        End-Phase
        Start-Phase 2 '安装连接器到固定用户目录'
        $stateArgs = @()
        if ($StateDirectory) { $stateArgs = @('--state', [IO.Path]::GetFullPath($StateDirectory)) }
        $previous = Join-Path $root 'cli.mjs'
        if (Test-Path -LiteralPath $previous) {
            $result = Invoke-Connector $node $previous (@('stop') + $stateArgs + @('--lang', 'zh-CN'))
            if ($result -ne 0) { throw '旧连接器停止失败，请检查后重试。' }
        }
        Copy-ConnectorFiles $PSScriptRoot $root
        End-Phase
        $result = Invoke-Connector $node (Join-Path $root 'cli.mjs') (@('wizard') + $stateArgs + @('--lang', 'zh-CN'))
        if ($result -ne 0) { throw '安装向导尚未完成，请根据上方提示处理后再次双击安装。' }
        Write-InstallLog 'Installation finished; device online verified.'
        return 0
    } catch {
        if ($script:Phase) { End-Phase $false }
        Write-Host ('❌ ' + $_.Exception.Message) -ForegroundColor Red
        Write-Host ('📄 安装日志：' + $script:InstallerLog)
        Write-InstallLog 'Installation failed. See terminal error and connector diagnostic logs.'
        return 1
    }
}
if (-not $LibraryOnly) { exit (Install-BojiConnector) }
