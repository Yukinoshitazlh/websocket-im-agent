package com.imagent.gateway.netty;

import com.imagent.gateway.config.GatewayProperties;
import io.netty.bootstrap.ServerBootstrap;
import io.netty.channel.Channel;
import io.netty.channel.ChannelInitializer;
import io.netty.channel.ChannelOption;
import io.netty.channel.EventLoopGroup;
import io.netty.channel.WriteBufferWaterMark;
import io.netty.channel.nio.NioEventLoopGroup;
import io.netty.channel.socket.SocketChannel;
import io.netty.channel.socket.nio.NioServerSocketChannel;
import io.netty.handler.codec.http.HttpObjectAggregator;
import io.netty.handler.codec.http.HttpServerCodec;
import io.netty.handler.codec.http.websocketx.WebSocketFrameAggregator;
import io.netty.handler.codec.http.websocketx.WebSocketServerProtocolHandler;
import io.netty.handler.timeout.IdleStateHandler;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.context.SmartLifecycle;
import org.springframework.stereotype.Component;

import java.net.InetSocketAddress;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * Netty WebSocket 服务端优雅启停（与 Spring SmartLifecycle 绑定）：
 * 停机时依次停止接收新连接 -> 排空活跃长连接并清理 Redis 路由 -> 同步等待 EventLoop 优雅关闭。
 */
@Slf4j
@Component
@RequiredArgsConstructor
public class NettyServerBootstrap implements SmartLifecycle {

    private final GatewayProperties properties;
    private final JwtHandshakeAuthHandler jwtHandshakeAuthHandler;
    private final WsFrameDispatchHandler wsFrameDispatchHandler;
    private final LocalChannelManager localChannelManager;
    private final AtomicBoolean running = new AtomicBoolean(false);

    private EventLoopGroup bossGroup;
    private EventLoopGroup workerGroup;
    private Channel serverChannel;

    @Override
    public void start() {
        if (!running.compareAndSet(false, true)) {
            return;
        }
        bossGroup = new NioEventLoopGroup(properties.getBossThreads());
        workerGroup = properties.getWorkerThreads() > 0
                ? new NioEventLoopGroup(properties.getWorkerThreads())
                : new NioEventLoopGroup();

        try {
            ServerBootstrap bootstrap = new ServerBootstrap();
            bootstrap.group(bossGroup, workerGroup)
                    .channel(NioServerSocketChannel.class)
                    .option(ChannelOption.SO_BACKLOG, 1024)
                    .childOption(ChannelOption.SO_KEEPALIVE, true)
                    .childOption(ChannelOption.TCP_NODELAY, true)
                    .childOption(ChannelOption.WRITE_BUFFER_WATER_MARK, new WriteBufferWaterMark(64 * 1024, 256 * 1024))
                    .childHandler(new ChannelInitializer<SocketChannel>() {
                        @Override
                        protected void initChannel(SocketChannel ch) {
                            ch.pipeline()
                                    .addLast(new HttpServerCodec())
                                    .addLast(new HttpObjectAggregator(65536))
                                    .addLast(new IdleStateHandler(properties.getReaderIdleSeconds(), 0, 0, TimeUnit.SECONDS))
                                    .addLast(jwtHandshakeAuthHandler)
                                    .addLast(new WebSocketServerProtocolHandler(properties.getWsPath(), null, true, 65536))
                                    .addLast(new WebSocketFrameAggregator(65536))
                                    .addLast(wsFrameDispatchHandler);
                        }
                    });

            String bindHost = (properties.getWsBindAddress() == null || properties.getWsBindAddress().isBlank())
                    ? "0.0.0.0" : properties.getWsBindAddress().trim();
            serverChannel = bootstrap.bind(new InetSocketAddress(bindHost, properties.getWsPort())).sync().channel();
            log.info("Netty WebSocket 网关启动成功: nodeId={}, bind={}:{}, path={}",
                    properties.getNodeId(), bindHost, properties.getWsPort(), properties.getWsPath());
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            stop();
            throw new IllegalStateException("Netty 网关启动被中断", e);
        } catch (Exception e) {
            stop();
            throw new IllegalStateException("Netty 网关启动失败: " + e.getMessage(), e);
        }
    }

    @Override
    public void stop() {
        if (!running.compareAndSet(true, false)) {
            return;
        }
        log.info("正在优雅关闭 Netty WebSocket 网关: nodeId={}", properties.getNodeId());
        try {
            if (serverChannel != null) {
                serverChannel.close().syncUninterruptibly();
            }
            localChannelManager.drainAllConnections();
        } catch (Exception e) {
            log.warn("排空 Netty 连接期间出现异常: {}", e.getMessage());
        } finally {
            if (bossGroup != null) {
                bossGroup.shutdownGracefully(1, 5, TimeUnit.SECONDS).syncUninterruptibly();
            }
            if (workerGroup != null) {
                workerGroup.shutdownGracefully(1, 5, TimeUnit.SECONDS).syncUninterruptibly();
            }
            log.info("Netty WebSocket 网关已优雅停机: nodeId={}", properties.getNodeId());
        }
    }

    @Override
    public boolean isRunning() {
        return running.get();
    }
}
