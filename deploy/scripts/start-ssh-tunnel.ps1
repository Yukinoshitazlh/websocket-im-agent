<#
.SYNOPSIS
  脉信 PulseIM — 零成本 SSH HTTPS 隧道（localhost.run）一键内测启动脚本
.DESCRIPTION
  1. 检查本地 im-server (8080) 与 im-gateway (9001) 运行状态
  2. 自动拉起单入口本地反向代理 (127.0.0.1:8088 -> HTTP 8080 + WS 9001)
  3. 使用 Windows 内置 ssh 建立免费 HTTPS + WSS 隧道（不限 Cloudflare 429），自动捕获并复制 https://*.lhr.life 地址
.EXAMPLE
  powershell -ExecutionPolicy Bypass -File .\deploy\scripts\start-ssh-tunnel.ps1
#>

param(
  [int]$ProxyPort = 8088,
  [int]$HttpPort = 8080,
  [int]$WsPort = 9001
)

$ErrorActionPreference = 'Stop'
$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$ProxyScript = Join-Path $ScriptDir 'tunnel-proxy.mjs'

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
Write-Host "  脉信 PulseIM — 免费 SSH HTTPS 隧道（localhost.run）启动器" -ForegroundColor Cyan
Write-Host "============================================================" -ForegroundColor Cyan
Write-Host ""

if (Test-LocalPort $HttpPort) {
  Write-Host "[OK] im-server  (127.0.0.1:$HttpPort) 运行中" -ForegroundColor Green
} else {
  Write-Host "[WARN] im-server  (127.0.0.1:$HttpPort) 尚未启动 — 请在 IDEA 中启动 ImServerApplication" -ForegroundColor Yellow
}
if (Test-LocalPort $WsPort) {
  Write-Host "[OK] im-gateway (127.0.0.1:$WsPort) 运行中" -ForegroundColor Green
} else {
  Write-Host "[WARN] im-gateway (127.0.0.1:$WsPort) 尚未启动 — 请在 IDEA 中启动 ImGatewayApplication" -ForegroundColor Yellow
}

# 启动本地统一代理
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

Write-Host ""
Write-Host "[INFO] 正在连接 localhost.run 建立 HTTPS + WSS 隧道（按 Ctrl+C 停止）..." -ForegroundColor Cyan

try {
  $ErrorActionPreference = 'Continue'
  $copied = $false
  & ssh -o StrictHostKeyChecking=no -o UserKnownHostsFile=NUL -o ServerAliveInterval=30 -o ServerAliveCountMax=3 -o ExitOnForwardFailure=yes -R "80:127.0.0.1:$ProxyPort" nokey@localhost.run 2>&1 | ForEach-Object {
    $line = "$_"
    Write-Host $line
    if (-not $copied -and $line -match '(https://[a-zA-Z0-9.-]+\.lhr\.life)') {
      $publicUrl = $Matches[1]
      $copied = $true
      try { Set-Clipboard -Value $publicUrl } catch {}
      Write-Host ""
      Write-Host "============================================================" -ForegroundColor Green
      Write-Host "  内测公网地址已生成（已自动复制到剪贴板）：" -ForegroundColor Green
      Write-Host "  $publicUrl" -ForegroundColor Yellow
      Write-Host ""
      Write-Host "  1) Web 端：把上方链接直接发给朋友，浏览器打开即用" -ForegroundColor White
      Write-Host "  2) 桌面端：登录页点「切换服务器」，粘贴上方地址保存即可" -ForegroundColor White
      Write-Host "============================================================" -ForegroundColor Green
      Write-Host ""
    }
  }
} finally {
  if ($proxyProc -and -not $proxyProc.HasExited) {
    Write-Host "`n[INFO] 正在关闭本地统一代理..." -ForegroundColor Cyan
    Stop-Process -Id $proxyProc.Id -Force -ErrorAction SilentlyContinue
  }
}
