import { useEffect, useState } from 'react';
import { Globe, KeyRound, Laptop, LogOut, RefreshCw, ShieldCheck, Smartphone } from 'lucide-react';
import { Banner, GlassButton, GlassDialog, Text } from '@ttqtt/liquid-glass-react';
import { useChatStore } from '../stores/chat';
import { getOrCreateDeviceIdentity } from '../utils/runtime';

interface DevicesModalProps {
  open: boolean;
  onClose: () => void;
}

function formatLastActive(ts?: number | null): string {
  if (!ts) return '刚刚';
  const diff = Date.now() - ts;
  if (diff < 60_000) return '刚刚活跃';
  if (diff < 3600_000) return `${Math.floor(diff / 60_000)} 分钟前`;
  if (diff < 86400_000) return `${Math.floor(diff / 3600_000)} 小时前`;
  return new Date(ts).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
}

function PlatformIcon({ platform }: { platform: string }) {
  const p = (platform || '').toUpperCase();
  if (p === 'DESKTOP') return <Laptop size={18} />;
  if (p === 'MOBILE') return <Smartphone size={18} />;
  return <Globe size={18} />;
}

function platformLabel(platform: string): string {
  const p = (platform || '').toUpperCase();
  if (p === 'DESKTOP') return '桌面客户端';
  if (p === 'MOBILE') return '移动端';
  return 'Web 浏览器';
}

export function DevicesModal({ open, onClose }: DevicesModalProps) {
  const devices = useChatStore((s) => s.devices);
  const myE2eeFingerprint = useChatStore((s) => s.myE2eeFingerprint);
  const loadDevices = useChatStore((s) => s.loadDevices);
  const kickDevice = useChatStore((s) => s.kickDevice);
  const requestConfirm = useChatStore((s) => s.requestConfirm);
  const pushToast = useChatStore((s) => s.pushToast);

  const [loading, setLoading] = useState(false);
  const [kickingId, setKickingId] = useState<string | null>(null);
  const currentDevId = getOrCreateDeviceIdentity().deviceId;

  useEffect(() => {
    if (!open) return;
    setLoading(true);
    void loadDevices().finally(() => setLoading(false));
  }, [open, loadDevices]);

  const handleRefresh = async () => {
    setLoading(true);
    try {
      await loadDevices();
    } finally {
      setLoading(false);
    }
  };

  const handleKick = async (deviceId: string, deviceName: string) => {
    const ok = await requestConfirm({
      title: '强制踢下线确认',
      message: `确定要将设备「${deviceName || deviceId}」强制下线吗？该设备的访问令牌与长连接将立即失效。`,
      confirmLabel: '强制下线',
      destructive: true
    });
    if (!ok) return;
    setKickingId(deviceId);
    try {
      await kickDevice(deviceId);
    } catch (e: any) {
      pushToast(e?.message || '移出设备失败', 'error');
    } finally {
      setKickingId(null);
    }
  };

  return (
    <GlassDialog
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      title="登录设备与安全会话"
      description="支持桌面端、Web 端与移动端同时在线；同平台新登录将自动替换旧终端。"
      className="devices-modal-dialog"
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
          <Text variant="footnote" tone="secondary">
            当前活跃终端：{devices.length} 台
          </Text>
          <GlassButton
            variant="glass"
            controlSize="small"
            refraction={14}
            loading={loading}
            onClick={() => void handleRefresh()}
          >
            <RefreshCw size={13} /> 刷新列表
          </GlassButton>
        </div>

        <div className="devices-list-scroll">
          {devices.length === 0 ? (
            <div style={{ padding: '24px 0', textAlign: 'center', color: 'var(--ink-muted)', fontSize: 13 }}>
              {loading ? '正在加载已登录设备...' : '暂无活跃设备记录'}
            </div>
          ) : (
            devices.map((d) => {
              const isCurrent = d.current || d.deviceId === currentDevId;
              return (
                <div key={d.deviceId} className={`device-session-card${isCurrent ? ' is-current' : ''}`}>
                  <div className="device-session-icon">
                    <PlatformIcon platform={d.platform} />
                    <span className={`device-online-dot${d.online ? ' online' : ''}`} />
                  </div>
                  <div className="device-session-meta">
                    <div className="device-session-title">
                      <strong>{d.deviceName || platformLabel(d.platform)}</strong>
                      <span className="device-platform-pill">{platformLabel(d.platform)}</span>
                      {isCurrent ? <span className="device-current-pill">当前设备</span> : null}
                    </div>
                    <div className="device-session-sub">
                      <span>{d.online ? '实时在线' : '离线 / 待机'}</span>
                      <span>·</span>
                      <span>IP: {d.clientIp || '本地'}</span>
                      <span>·</span>
                      <span>{formatLastActive(d.lastActiveAt)}</span>
                    </div>
                  </div>
                  {!isCurrent ? (
                    <GlassButton
                      variant="glass"
                      controlSize="small"
                      refraction={14}
                      loading={kickingId === d.deviceId}
                      onClick={() => void handleKick(d.deviceId, d.deviceName)}
                      aria-label={`踢下线 ${d.deviceName}`}
                    >
                      <LogOut size={13} /> 踢下线
                    </GlassButton>
                  ) : null}
                </div>
              );
            })
          )}
        </div>

        {myE2eeFingerprint ? (
          <div className="e2ee-fingerprint-box">
            <KeyRound size={15} />
            <div style={{ minWidth: 0 }}>
              <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--ink)' }}>本机端到端公钥安全指纹（ECDH P-256）</div>
              <code style={{ fontSize: 11, color: 'var(--ink-secondary)', wordBreak: 'break-all' }}>{myE2eeFingerprint}</code>
            </div>
          </div>
        ) : null}

        <Banner
          title="双 Token 无感续期 + 混合加密保护"
          message="所有消息默认落库 AES-256-GCM 静态加密；单聊可随时开启私密端到端加密（私钥永不离开本机）。桌面端刷新凭证受操作系统密钥链保护。"
          icon={<ShieldCheck size={15} />}
          tone="info"
        />

        <div className="dialog-actions">
          <GlassButton variant="glassProminent" refraction={18} onClick={onClose}>
            完成
          </GlassButton>
        </div>
      </div>
    </GlassDialog>
  );
}
