# 脉信 PulseIM 后端四模块 7 阶段工程治理报告

> 范围：`im-common` / `im-gateway` / `im-server` / `im-agent`（不改动 `im-web` 与 `promo-video`）
> 运行环境：OpenJDK Temurin `21.0.13.1-LTS`（Windows x64）｜Apache Maven `3.9.9`｜阶段 6 权衡优先级：**低延迟与 P99 尾延迟优先（严控峰值内存与单次分配不回归）**

---

## Stage 1：基线与防复发护栏

### 1.1 代码规模与测试基线（起始 HEAD `adbf6b4`）

| 模块 | 主代码文件数 | 主代码行数 (LOC) | 原始测试数 | 阶段 1 补齐后测试数 |
| :--- | ---: | ---: | ---: | ---: |
| `im-common` | 29 | 1,318 | 9 | 14 |
| `im-gateway` | 8 | 1,293 | 8 | 10 |
| `im-server` | 138 | 10,631 | 42 | 47 |
| `im-agent` | 22 | 2,046 | 2 | 4 |
| **合计** | **197** | **15,288** | **61** | **75（全绿，21.08 s）** |

### 1.2 历史 Bug 与防复发护栏清单（来自 Git 历史与防御注释）

- `[G1]` `b302979`：`RtcSignalPayload` 的 19 位雪花 ID 必须序列化为 JSON 字符串（防 JS 53-bit 精度截断）。
- `[G2]` `eded9da`：目标对呼叫方隐身时拒绝 WebRTC `OFFER`（防通过呼叫探测在线状态）。
- `[G3]` `f4234a2`：双向同时呼叫碰撞时旧端回 `BUSY` 不写入「对方忙线」通话记录。
- `[G4]` `541d205`：`SecretCryptoUtil` `ENC2:` HKDF 域分离 + AAD 绑定 + 永不跳过用户明文前缀 + 兼容历史 `ENC1:` + `BYOK2:` 绑定 `userId`。
- `[G5]` `149e7ce`：AI 未读总结与置顶预览必须解密静态落盘密文。
- `[G6]` `9093acb`：拉黑原好友保留 `STATUS_BLOCKED_FRIEND(3)`，解除拉黑自动恢复；删除好友时将对方 `STATUS_BLOCKED_FRIEND` 降级为 `STATUS_BLOCKED(2)` 防复活。
- `[G7]` `541d205`：`OutboundUrlGuard` 拦截本机/私网/云元数据（含 `100.64.0.0/10`、`169.254.169.254`、IPv6 ULA/Mapped-IPv4、十六进制/整型 IP）与非白名单 Web Push。
- `[G8]` `541d205`/`3ac3d74`：`LocalChannelManager` 原子 `compute` 管理多端映射、同平台顶号、陈旧 `FORCE_LOGOUT`（>1000ms）防误杀、慢消费者背压策略（瞬时帧丢弃 vs 可靠帧断连）。
- `[G9]` `b34105b`/`541d205`：全站公共 AI 日熔断触发时回滚个人日配额。
- `[G10]` `541d205`：`UnreadService.markAsRead` 将客户端 `readSeq` 钳制在 `conversation.currentSeq` 内防投毒。
- `[G11]` `541d205`：`MessageService.toMessageVOs` 纵深防御屏蔽跨会话 `replyToMsgId`。
- `[G12]` `541d205`：`ActiveTaskRegistry` 保留早到 `CANCEL`、`attachStream` 二次检查消 TOCTOU、`cancelFlags` 有界淘汰防广播 OOM。
- `[G13]` `97d4be6`/`5cd2cbd`：`RtcIceConfigService` 主构造器 `@Autowired` 与 TURN 故障降级 STUN。
- `[G14]` `209e354`/`3ac3d74`：`FileStorageService` 扩展名白名单 + 文件头魔数校验 + 路径穿越拦截。
- `[G15]` `3ac3d74`：`TxAfterCommit` 仅在实际活跃事务提交后执行，无事务时立即执行；`pushDispatchExecutor` 规避 JDK 21 虚拟线程 `amqp-client` 载体固定（Pinning）。

### 1.3 性能与内存分配基线（Temurin JDK 21, `ThreadMXBean.getThreadAllocatedBytes`）

| 热路径基准项 | 迭代次数 | 冷启动 | Avg (us) | P50 (us) | P99 (us) | 堆分配 (B/op) |
| :--- | ---: | ---: | ---: | ---: | ---: | ---: |
| `SecretCrypto.atRestRoundtrip` | 2,000 | 56,607 us | 25.69 | 21.20 | 130.60 | **18,692** |
| `JwtTokenUtil.parseAndValidate` | 4,000 | 118,530 us | 31.96 | 25.50 | 178.90 | **41,534** |
| `SecretCrypto.hmacSha256Hex` | 4,000 | - | 1.41 | 1.10 | 2.90 | **1,392** |
| `OutboundUrlGuard.literalIpCheck` | 5,000 | - | 7.75 | 7.00 | 21.30 | **5,896** |
| `LocalChannelManager.renewThrottle` | 20,000 | - | 0.12 | 0.10 | 0.30 | **24** |
| `MessagePushHelper.pushSync(100u)` | 5,000 | - | 17.91 | 11.90 | 54.90 | **26,329** |
