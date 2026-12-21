#!/usr/bin/env node
/**
 * PulseIM Cloudflare Tunnel 本地统一反向代理（零外部依赖）
 * - 将单条 Cloudflare Tunnel 流量按路径分发到本地两个后端端口：
 *   - /ws* （WebSocket 升级连接） -> 127.0.0.1:9001 (im-gateway)
 *   - 其他所有 HTTP/SSE/文件上传下载 -> 127.0.0.1:8080 (im-server)
 *
 * 用法：node deploy/scripts/tunnel-proxy.mjs
 * 可选环境变量：PROXY_PORT=8088 HTTP_PORT=8080 WS_PORT=9001
 */

import http from 'node:http';
import net from 'node:net';

const PROXY_HOST = process.env.PROXY_HOST || '127.0.0.1';
const PROXY_PORT = Number(process.env.PROXY_PORT || 8088);
const HTTP_HOST = process.env.HTTP_HOST || '127.0.0.1';
const HTTP_PORT = Number(process.env.HTTP_PORT || 8080);
const WS_HOST = process.env.WS_HOST || '127.0.0.1';
const WS_PORT = Number(process.env.WS_PORT || 9001);

const server = http.createServer((clientReq, clientRes) => {
  const reqUrl = clientReq.url || '/';
  const pathname = reqUrl.split('?')[0];

  if (pathname === '/_tunnel_health') {
    clientRes.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    clientRes.end(JSON.stringify({ ok: true, httpTarget: `${HTTP_HOST}:${HTTP_PORT}`, wsTarget: `${WS_HOST}:${WS_PORT}` }));
    return;
  }

  // 严禁通过公网隧道暴露内部服务调用接口与 Actuator 端点
  if (
    pathname === '/internal' ||
    pathname.startsWith('/internal/') ||
    pathname === '/actuator' ||
    pathname.startsWith('/actuator/')
  ) {
    clientRes.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8' });
    clientRes.end(JSON.stringify({ code: 4030, message: 'Forbidden via public tunnel' }));
    return;
  }

  const headers = { ...clientReq.headers };
  const remoteIp = clientReq.socket.remoteAddress || '127.0.0.1';
  const cfIp = typeof clientReq.headers['cf-connecting-ip'] === 'string'
    ? clientReq.headers['cf-connecting-ip'].trim()
    : '';
  // 强制覆写 x-real-ip，防止客户端伪造请求头绕过后端 IP 限流
  headers['x-real-ip'] = cfIp || remoteIp;
  headers['x-forwarded-for'] = headers['x-forwarded-for']
    ? `${headers['x-forwarded-for']}, ${remoteIp}`
    : remoteIp;
  if (!headers['x-forwarded-proto']) {
    headers['x-forwarded-proto'] = 'https';
  }
  headers.host = `${HTTP_HOST}:${HTTP_PORT}`;

  const proxyReq = http.request(
    {
      hostname: HTTP_HOST,
      port: HTTP_PORT,
      path: clientReq.url,
      method: clientReq.method,
      headers
    },
    (proxyRes) => {
      clientRes.writeHead(proxyRes.statusCode || 502, proxyRes.headers);
      proxyRes.pipe(clientRes);
    }
  );

  proxyReq.on('error', (err) => {
    if (!clientRes.headersSent) {
      clientRes.writeHead(502, { 'Content-Type': 'application/json; charset=utf-8' });
      clientRes.end(
        JSON.stringify({
          code: 502,
          message: `本地 im-server (${HTTP_HOST}:${HTTP_PORT}) 未启动或不可达: ${err.message}`
        })
      );
    } else {
      clientRes.destroy();
    }
  });

  clientReq.on('aborted', () => {
    proxyReq.destroy();
  });

  clientReq.pipe(proxyReq);
});

// 原生 TCP 隧道透传 WebSocket Upgrade 到 im-gateway (9001)
server.on('upgrade', (req, clientSocket, head) => {
  const urlPath = req.url || '/';
  const isGatewayWs = urlPath === '/ws' || urlPath.startsWith('/ws?') || urlPath.startsWith('/ws/');
  const targetHost = isGatewayWs ? WS_HOST : HTTP_HOST;
  const targetPort = isGatewayWs ? WS_PORT : HTTP_PORT;

  const upstream = net.connect(targetPort, targetHost, () => {
    upstream.setNoDelay(true);
    clientSocket.setNoDelay(true);

    const rawLines = [`${req.method} ${urlPath} HTTP/${req.httpVersion}`];
    for (let i = 0; i < req.rawHeaders.length; i += 2) {
      const k = req.rawHeaders[i];
      const v = req.rawHeaders[i + 1];
      if (k.toLowerCase() === 'host') {
        rawLines.push(`Host: ${targetHost}:${targetPort}`);
      } else {
        rawLines.push(`${k}: ${v}`);
      }
    }
    rawLines.push('', '');
    upstream.write(rawLines.join('\r\n'));
    if (head && head.length > 0) {
      upstream.write(head);
    }
    upstream.pipe(clientSocket);
    clientSocket.pipe(upstream);
  });

  const tearDown = () => {
    if (!upstream.destroyed) upstream.destroy();
    if (!clientSocket.destroyed) clientSocket.destroy();
  };

  upstream.on('error', (err) => {
    try {
      clientSocket.write(
        `HTTP/1.1 502 Bad Gateway\r\nContent-Type: text/plain; charset=utf-8\r\nConnection: close\r\n\r\nWebSocket upstream (${targetHost}:${targetPort}) unavailable: ${err.message}\r\n`
      );
    } catch {
      // ignore
    }
    tearDown();
  });
  clientSocket.on('error', tearDown);
  upstream.on('close', tearDown);
  clientSocket.on('close', tearDown);
});

server.listen(PROXY_PORT, PROXY_HOST, () => {
  console.log(`[PulseIM Tunnel Proxy] Listening on http://${PROXY_HOST}:${PROXY_PORT}`);
  console.log(`  -> HTTP / API / Uploads : http://${HTTP_HOST}:${HTTP_PORT}`);
  console.log(`  -> WebSocket (/ws)      : ws://${WS_HOST}:${WS_PORT}`);
});
