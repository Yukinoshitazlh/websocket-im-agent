<#
.SYNOPSIS
  脉信 PulseIM — 零成本 Cloudflare Quick Tunnel 一键内测启动脚本
.DESCRIPTION
  1. 检查本地 im-server (8080) 与 im-gateway (9001) 是否已运行
  2. 自动检测或下载官方 cloudflared.exe 到 deploy/bin/cloudflared.exe
  3. 启动单入口反向代理 (127.0.0.1:8088 -> HTTP 8080 + WS 9001)
  4. 启动 Cloudflare Quick Tunnel（强制 http2 协议提升国内稳定性），捕获公网 https://*.trycloudflare.com 地址并复制到剪贴板
.EXAMPLE
  powershell -ExecutionPolicy Bypass -File .\deploy\scripts\start-cloudflare-tunnel.ps1
#>

param(
  [int]$ProxyPort = 8088,
  [int]$HttpPort = 8080,
  [int]$WsPort = 9001,
  [string]$NamedTunnelToken = ""
)

$ErrorActionPreference = 'Stop'
$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$RepoRoot = Resolve-Path (Join-Path $ScriptDir '..\..')
$ProxyScript = Join-Path $ScriptDir 'tunnel-proxy.mjs'
$BinDir = Join-Path $RepoRoot 'deploy\bin'
$LocalCloudflared = Join-Path $BinDir 'cloudflared.exe'

function Test-LocalPort([int]$Port) {
  try {
    $tcp = New-Object System.Net.Sockets.TcpClient
    $iar = $tcp.BeginConnect('127.0.0.1', $Port, $null, $null)
    $ok = $iar.AsyncWaitHandle.WaitOne(400, $false)
    if ($ok -and $tcp.Connected) {
      $tcp.EndConnect($iar)
      $tcp.Close()
      return $true
    }
    $tcp.Close()
  } catch {}
  return $false
}

Write-Host ""
Write-Host "============================================================" -ForegroundColor Cyan
Write-Host "  脉信 PulseIM — Cloudflare Tunnel 零成本公网内测启动器" -ForegroundColor Cyan
Write-Host "============================================================" -ForegroundColor Cyan
Write-Host ""

# 1. 检查本地后端端口状态
$httpUp = Test-LocalPort $HttpPort
$wsUp = Test-LocalPort $WsPort
if ($httpUp) {
  Write-Host "[OK] im-server  (127.0.0.1:$HttpPort) 运行中" -ForegroundColor Green
} else {
  Write-Host "[WARN] im-server  (127.0.0.1:$HttpPort) 尚未启动 — 请在 IDEA 中启动 ImServerApplication" -ForegroundColor Yellow
}
if ($wsUp) {
  Write-Host "[OK] im-gateway (127.0.0.1:$WsPort) 运行中" -ForegroundColor Green
} else {
  Write-Host "[WARN] im-gateway (127.0.0.1:$WsPort) 尚未启动 — 请在 IDEA 中启动 ImGatewayApplication" -ForegroundColor Yellow
}

# 2. 查找或下载 cloudflared.exe
$cloudflaredCmd = $null
$sysCmd = Get-Command cloudflared -ErrorAction SilentlyContinue
if ($sysCmd) {
  $cloudflaredCmd = $sysCmd.Source
} elseif (Test-Path $LocalCloudflared) {
  $cloudflaredCmd = $LocalCloudflared
} else {
  Write-Host "[INFO] 未检测到 cloudflared，正在下载官方 Windows 版本到 $LocalCloudflared ..." -ForegroundColor Cyan
  New-Item -ItemType Directory -Force -Path $BinDir | Out-Null
  $ProgressPreference = 'SilentlyContinue'
  [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
  Invoke-WebRequest -UseBasicParsing -Uri 'https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-windows-amd64.exe' -OutFile $LocalCloudflared
  $cloudflaredCmd = $LocalCloudflared
  Write-Host "[OK] cloudflared 下载完成" -ForegroundColor Green
}

# 3. 启动本地统一代理（若未监听则后台拉起）
$proxyProc = $null
if (-not (Test-LocalPort $ProxyPort)) {
  $env:PROXY_PORT = "$ProxyPort"
  $env:HTTP_PORT = "$HttpPort"
  $env:WS_PORT = "$WsPort"
  $proxyProc = Start-Process -FilePath 'node' -ArgumentList "`"$ProxyScript`"" -NoNewWindow -PassThru
  Start-Sleep -Milliseconds 700
  if (-not (Test-LocalPort $ProxyPort)) {
    throw "本地统一代理未能监听 127.0.0.1:$ProxyPort，请检查 Node.js 是否安装。"
  }
  Write-Host "[OK] 本地统一代理已就绪：127.0.0.1:$ProxyPort -> HTTP:$HttpPort + WS:$WsPort" -ForegroundColor Green
} else {
  Write-Host "[OK] 复用已运行的本地统一代理：127.0.0.1:$ProxyPort" -ForegroundColor Green
}

# 3.5 自动继承 Windows 系统代理（若已开启），并确保本地回环不走代理
if (-not $env:HTTPS_PROXY) {
  try {
    $ie = Get-ItemProperty -Path 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Internet Settings' -ErrorAction SilentlyContinue
    if ($ie -and $ie.ProxyEnable -eq 1 -and $ie.ProxyServer) {
      $rawProxy = "$($ie.ProxyServer)".Trim()
      if ($rawProxy -notmatch '^https?://') {
        $rawProxy = "http://$rawProxy"
      }
      $env:HTTPS_PROXY = $rawProxy
      $env:HTTP_PROXY = $rawProxy
      $env:NO_PROXY = '127.0.0.1,localhost'
      Write-Host "[OK] 已自动继承 Windows 系统代理：$rawProxy (NO_PROXY=127.0.0.1,localhost)" -ForegroundColor Green
    }
  } catch {}
}

# 4. 启动 Cloudflare Tunnel
Write-Host ""
Write-Host "[INFO] 正在建立 Cloudflare Tunnel（按 Ctrl+C 停止内测）..." -ForegroundColor Cyan

try {
  # PowerShell 5.1 下 cloudflared 正常 INF 日志输出在 stderr，需切回 Continue 避免 2>&1 触发终止异常
  $ErrorActionPreference = 'Continue'
  if ($NamedTunnelToken) {
    & $cloudflaredCmd tunnel --protocol http2 run --token $NamedTunnelToken
  } else {
    $copied = $false
    & $cloudflaredCmd tunnel --protocol http2 --url "http://127.0.0.1:$ProxyPort" 2>&1 | ForEach-Object {
      $line = "$_"
      Write-Host $line
      if (
        -not $copied -and
        $line -match '(https://[a-zA-Z0-9-]+\.trycloudflare\.com)' -and
        $Matches[1] -ne 'https://api.trycloudflare.com'
      ) {
        $publicUrl = $Matches[1]
        $copied = $true
        try { Set-Clipboard -Value $publicUrl } catch {}
        Write-Host ""
        Write-Host "============================================================" -ForegroundColor Green
        Write-Host "  内测公网地址已生成（已自动复制到剪贴板）：" -ForegroundColor Green
        Write-Host "  $publicUrl" -ForegroundColor Yellow
        Write-Host ""
        Write-Host "  1) Web 端：把上方链接直接发给朋友，浏览器打开即用" -ForegroundColor White
        Write-Host "  2) 桌面端：登录页点右上角「服务器」，粘贴上方地址即可" -ForegroundColor White
        Write-Host "============================================================" -ForegroundColor Green
        Write-Host ""
      }
    }
  }
} finally {
  if ($proxyProc -and -not $proxyProc.HasExited) {
    Write-Host "`n[INFO] 正在关闭本地统一代理..." -ForegroundColor Cyan
    Stop-Process -Id $proxyProc.Id -Force -ErrorAction SilentlyContinue
  }
}
