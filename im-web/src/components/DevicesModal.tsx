import { useEffect, useState } from 'react';
import { Globe, KeyRound, Laptop, LogOut, RefreshCw, ShieldCheck, Smartphone } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog';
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
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <DialogContent className="max-w-[540px]">
        <DialogHeader>
          <DialogTitle>登录设备与安全会话</DialogTitle>
          <DialogDescription>
            支持桌面端、Web 端与移动端同时在线；同平台新登录将自动替换旧终端。
          </DialogDescription>
        </DialogHeader>

        <div className="flex flex-col gap-3">
          <div className="flex items-center justify-between gap-2">
            <span className="tabular text-[12px] font-semibold text-muted-foreground">
              当前活跃终端：{devices.length} 台
            </span>
            <Button variant="outline" size="sm" loading={loading} onClick={() => void handleRefresh()}>
              <RefreshCw size={13} />
              <span>刷新列表</span>
            </Button>
          </div>

          <div className="flex max-h-[280px] flex-col gap-2 overflow-y-auto pr-0.5">
            {devices.length === 0 ? (
              <div className="py-6 text-center text-[14px] text-muted-foreground">
                {loading ? '正在加载已登录设备...' : '暂无活跃设备记录'}
              </div>
            ) : (
              devices.map((d) => {
                const isCurrent = d.current || d.deviceId === currentDevId;
                return (
                  <div
                    key={d.deviceId}
                    className={`flex items-center gap-3 rounded-[14px] border p-3 ${
                      isCurrent
                        ? 'border-primary/35 bg-brand-subtle/40'
                        : 'border-sh-border bg-secondary/40'
                    }`}
                  >
                    <div className="relative flex size-10 shrink-0 items-center justify-center rounded-[10px] border border-sh-border bg-background text-foreground">
                      <PlatformIcon platform={d.platform} />
                      <span
                        className={`absolute -right-0.5 -bottom-0.5 size-2.5 rounded-full border-2 border-card ${
                          d.online ? 'bg-[#16a34a]' : 'bg-muted-foreground/50'
                        }`}
                      />
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="truncate text-[14px] font-semibold text-foreground">
                          {d.deviceName || platformLabel(d.platform)}
                        </span>
                        <Badge variant="default">{platformLabel(d.platform)}</Badge>
                        {isCurrent ? <Badge variant="primary">当前设备</Badge> : null}
                      </div>
                      <div className="tabular mt-1 flex flex-wrap items-center gap-1.5 text-[12px] text-muted-foreground">
                        <span>{d.online ? '实时在线' : '离线 / 待机'}</span>
                        <span>·</span>
                        <span>IP: {d.clientIp || '本地'}</span>
                        <span>·</span>
                        <span>{formatLastActive(d.lastActiveAt)}</span>
                      </div>
                    </div>
                    {!isCurrent ? (
                      <Button
                        variant="destructiveGhost"
                        size="sm"
                        loading={kickingId === d.deviceId}
                        onClick={() => void handleKick(d.deviceId, d.deviceName)}
                        aria-label={`踢下线 ${d.deviceName}`}
                      >
                        <LogOut size={13} />
                        <span>踢下线</span>
                      </Button>
                    ) : null}
                  </div>
                );
              })
            )}
          </div>

          {myE2eeFingerprint ? (
            <div className="flex items-start gap-2.5 rounded-[14px] border border-sh-border bg-secondary/50 p-3">
              <KeyRound size={15} className="mt-0.5 shrink-0 text-primary" />
              <div className="min-w-0">
                <div className="text-[12px] font-semibold text-foreground">
                  本机端到端公钥安全指纹（ECDH P-256）
                </div>
                <code className="mt-0.5 block break-all font-mono text-[12px] text-muted-foreground">
                  {myE2eeFingerprint}
                </code>
              </div>
            </div>
          ) : null}

          <div className="flex items-start gap-2.5 rounded-[14px] border border-sh-border bg-brand-subtle/45 p-3">
            <ShieldCheck size={16} className="mt-0.5 shrink-0 text-brand-subtle-ink" />
            <div className="min-w-0">
              <div className="text-[12px] font-semibold text-brand-subtle-ink">
                双 Token 无感续期 + 混合加密保护
              </div>
              <p className="mt-0.5 text-[12px] leading-normal text-foreground/80">
                所有消息默认落库 AES-256-GCM 静态加密；单聊可随时开启私密端到端加密（私钥永不离开本机）。桌面端刷新凭证受操作系统密钥链保护。
              </p>
            </div>
          </div>
        </div>

        <DialogFooter>
          <Button variant="default" onClick={onClose}>
            完成
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
