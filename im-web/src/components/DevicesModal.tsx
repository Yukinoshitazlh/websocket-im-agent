import { useEffect, useMemo, useState } from 'react';
import {
  Check,
  ChevronLeft,
  ChevronRight,
  Copy,
  Globe,
  Laptop,
  RefreshCw,
  Smartphone
} from 'lucide-react';
import { GlassDialog, GlassIconButton } from '@ttqtt/liquid-glass-react';
import { useChatStore } from '../stores/chat';
import type { DeviceSessionItem } from '../types/im';
import { getOrCreateDeviceIdentity } from '../utils/runtime';

interface DevicesModalProps {
  open: boolean;
  onClose: () => void;
}

function formatLastActive(ts?: number | null): string {
  if (!ts) return '刚刚';
  const diff = Date.now() - ts;
  if (diff < 60_000) return '刚刚';
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} 小时前`;
  return new Date(ts).toLocaleString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit'
  });
}

function formatDateTime(ts?: number | null): string {
  if (!ts) return '';
  return new Date(ts).toLocaleString('zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit'
  });
}

function formatNetworkLabel(ip?: string | null): string {
  const raw = (ip || '').trim().replace(/^::ffff:/i, '');
  if (
    !raw ||
    raw === '127.0.0.1' ||
    raw === '::1' ||
    raw === '0:0:0:0:0:0:0:1' ||
    raw.toLowerCase() === 'localhost' ||
    raw === '本地'
  ) {
    return '本机网络';
  }
  return raw;
}

function PlatformIcon({ platform, size = 18 }: { platform: string; size?: number }) {
  const p = (platform || '').toUpperCase();
  if (p === 'DESKTOP') return <Laptop size={size} />;
  if (p === 'MOBILE') return <Smartphone size={size} />;
  return <Globe size={size} />;
}

function platformTypeLabel(platform: string): string {
  const p = (platform || '').toUpperCase();
  if (p === 'DESKTOP') return '桌面客户端';
  if (p === 'MOBILE') return '移动端';
  return 'Web 浏览器';
}

function formatDeviceTitle(device: DeviceSessionItem): string {
  return (device.deviceName || '').trim() || `PulseIM ${platformTypeLabel(device.platform)}`;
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
  const [kickingAll, setKickingAll] = useState(false);
  const [selectedDeviceId, setSelectedDeviceId] = useState<string | null>(null);
  const [copiedCode, setCopiedCode] = useState(false);

  const currentIdentity = useMemo(() => getOrCreateDeviceIdentity(), []);

  useEffect(() => {
    if (!open) {
      setSelectedDeviceId(null);
      setCopiedCode(false);
      return;
    }
    setLoading(true);
    void loadDevices().finally(() => setLoading(false));
  }, [open, loadDevices]);

  const { currentDevice, otherDevices } = useMemo(() => {
    let curr: DeviceSessionItem | null = null;
    const others: DeviceSessionItem[] = [];
    for (const d of devices) {
      if (!curr && (d.current || d.deviceId === currentIdentity.deviceId)) {
        curr = d;
      } else {
        others.push(d);
      }
    }
    others.sort((a, b) => {
      if (a.online !== b.online) return a.online ? -1 : 1;
      return (b.lastActiveAt || 0) - (a.lastActiveAt || 0);
    });
    return { currentDevice: curr, otherDevices: others };
  }, [devices, currentIdentity.deviceId]);

  const selectedDevice = useMemo(() => {
    if (!selectedDeviceId) return null;
    if (currentDevice && currentDevice.deviceId === selectedDeviceId) {
      return { device: currentDevice, isCurrent: true };
    }
    const found = otherDevices.find((d) => d.deviceId === selectedDeviceId);
    return found ? { device: found, isCurrent: false } : null;
  }, [selectedDeviceId, currentDevice, otherDevices]);

  useEffect(() => {
    if (selectedDeviceId && !selectedDevice && !loading) {
      setSelectedDeviceId(null);
    }
  }, [selectedDeviceId, selectedDevice, loading]);

  const handleRefresh = async () => {
    if (loading) return;
    setLoading(true);
    try {
      await loadDevices();
    } finally {
      setLoading(false);
    }
  };

  const handleKick = async (device: DeviceSessionItem) => {
    const title = formatDeviceTitle(device);
    const ok = await requestConfirm({
      title: '退出该设备',
      message: `确定要退出「${title}」吗？退出后该设备需要重新登录。`,
      confirmLabel: '退出登录',
      destructive: true
    });
    if (!ok) return;
    setKickingId(device.deviceId);
    try {
      await kickDevice(device.deviceId);
      if (selectedDeviceId === device.deviceId) {
        setSelectedDeviceId(null);
      }
    } catch (e: any) {
      pushToast(e?.message || '退出设备失败', 'error');
    } finally {
      setKickingId(null);
    }
  };

  const handleKickAll = async () => {
    if (otherDevices.length === 0 || kickingAll) return;
    const ok = await requestConfirm({
      title: '退出所有其他设备',
      message: `确定要退出其余 ${otherDevices.length} 台设备吗？当前设备将保持登录状态。`,
      confirmLabel: '全部退出',
      destructive: true
    });
    if (!ok) return;
    setKickingAll(true);
    try {
      const results = await Promise.allSettled(
        otherDevices.map((d) => kickDevice(d.deviceId, { silent: true }))
      );
      await loadDevices();
      const failedCount = results.filter((r) => r.status === 'rejected').length;
      if (failedCount === 0) {
        pushToast('已退出所有其他设备', 'success');
      } else {
        pushToast(`部分设备退出失败（${failedCount} 台），请稍后重试`, 'error');
      }
    } finally {
      setKickingAll(false);
    }
  };

  const handleCopyFingerprint = async () => {
    if (!myE2eeFingerprint) return;
    try {
      await navigator.clipboard.writeText(myE2eeFingerprint);
      setCopiedCode(true);
      pushToast('已复制本机安全码', 'success');
      window.setTimeout(() => setCopiedCode(false), 1800);
    } catch {
      pushToast('复制失败，请手动选中复制', 'error');
    }
  };

  return (
    <GlassDialog
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      title={selectedDevice ? '设备详情' : '登录设备'}
      description=""
      className="devices-glass-dialog"
    >
      {selectedDevice ? (
        <div key={selectedDevice.device.deviceId} className="device-view-enter device-detail-view">
          <div className="device-detail-nav">
            <button
              type="button"
              className="device-back-btn"
              onClick={() => setSelectedDeviceId(null)}
            >
              <ChevronLeft size={16} />
              <span>返回</span>
            </button>
          </div>

          <div className="device-detail-hero">
            <div className={`device-icon-tile is-detail ${selectedDevice.isCurrent ? 'is-current' : ''}`}>
              <PlatformIcon platform={selectedDevice.device.platform} size={24} />
              <span
                className={`device-status-dot ${selectedDevice.device.online ? 'is-online' : 'is-offline'}`}
                aria-hidden="true"
              />
            </div>
            <div className="device-detail-name">{formatDeviceTitle(selectedDevice.device)}</div>
            <div
              className={`device-detail-state ${selectedDevice.device.online ? 'device-state-online' : ''}`}
            >
              {selectedDevice.isCurrent
                ? selectedDevice.device.online
                  ? '当前在线'
                  : '当前设备'
                : selectedDevice.device.online
                  ? '在线'
                  : '离线'}
            </div>
          </div>

          <div className="device-group-box">
            <div className="device-kv-row">
              <span className="device-kv-label">类型</span>
              <span className="device-kv-val">{platformTypeLabel(selectedDevice.device.platform)}</span>
            </div>
            <div className="device-kv-divider" />
            <div className="device-kv-row">
              <span className="device-kv-label">网络</span>
              <span className="device-kv-val tabular">
                {formatNetworkLabel(selectedDevice.device.clientIp)}
              </span>
            </div>
            <div className="device-kv-divider" />
            <div className="device-kv-row">
              <span className="device-kv-label">活跃</span>
              <span className="device-kv-val tabular">
                {selectedDevice.isCurrent && selectedDevice.device.online
                  ? '正在使用'
                  : formatLastActive(selectedDevice.device.lastActiveAt)}
              </span>
            </div>
            {selectedDevice.device.createdAt ? (
              <>
                <div className="device-kv-divider" />
                <div className="device-kv-row">
                  <span className="device-kv-label">登录时间</span>
                  <span className="device-kv-val tabular">
                    {formatDateTime(selectedDevice.device.createdAt)}
                  </span>
                </div>
              </>
            ) : null}
            {selectedDevice.isCurrent && myE2eeFingerprint ? (
              <>
                <div className="device-kv-divider" />
                <div className="device-kv-row">
                  <span className="device-kv-label">安全码</span>
                  <span className="device-kv-code-wrap">
                    <code className="device-kv-code">{myE2eeFingerprint}</code>
                    <button
                      type="button"
                      className="device-copy-btn"
                      aria-label="复制安全码"
                      title="复制安全码"
                      onClick={() => void handleCopyFingerprint()}
                    >
                      {copiedCode ? <Check size={13} /> : <Copy size={13} />}
                    </button>
                  </span>
                </div>
              </>
            ) : null}
          </div>

          {!selectedDevice.isCurrent ? (
            <div className="device-group-box">
              <button
                type="button"
                className="device-danger-row-btn"
                disabled={kickingId === selectedDevice.device.deviceId || kickingAll}
                onClick={() => void handleKick(selectedDevice.device)}
              >
                {kickingId === selectedDevice.device.deviceId ? '正在退出...' : '退出此设备'}
              </button>
            </div>
          ) : null}
        </div>
      ) : (
        <div className="device-view-enter device-list-view">
          {/* 本机 */}
          <div className="device-section">
            <div className="device-section-head">
              <span className="device-section-label">本机</span>
              <GlassIconButton
                aria-label="刷新"
                title="刷新"
                variant="glass"
                controlSize="small"
                refraction={14}
                className="floating-crystal-pill device-refresh-btn"
                disabled={loading}
                onClick={() => void handleRefresh()}
              >
                <RefreshCw size={13} className={loading ? 'animate-spin' : undefined} />
              </GlassIconButton>
            </div>

            <div className="device-group-box">
              {currentDevice ? (
                <div className="device-group-row">
                  <button
                    type="button"
                    className="device-row-main"
                    onClick={() => setSelectedDeviceId(currentDevice.deviceId)}
                  >
                    <div className="device-icon-tile is-current">
                      <PlatformIcon platform={currentDevice.platform} size={19} />
                      <span
                        className={`device-status-dot ${currentDevice.online ? 'is-online' : 'is-offline'}`}
                        aria-hidden="true"
                      />
                    </div>
                    <div className="device-meta-col">
                      <span className="device-name-text">{formatDeviceTitle(currentDevice)}</span>
                      <span className="device-sub-row tabular">
                        <span className={currentDevice.online ? 'device-state-online' : undefined}>
                          {currentDevice.online ? '在线' : '连接中'}
                        </span>
                        <span className="device-dot-sep" aria-hidden="true">
                          ·
                        </span>
                        <span>{formatNetworkLabel(currentDevice.clientIp)}</span>
                      </span>
                    </div>
                    <span className="device-current-pill">当前使用</span>
                    <ChevronRight size={15} className="device-chevron" aria-hidden="true" />
                  </button>
                </div>
              ) : (
                <div className="device-group-row">
                  <div className="device-row-static">
                    <div className="device-icon-tile is-current">
                      <PlatformIcon platform={currentIdentity.platform} size={19} />
                    </div>
                    <div className="device-meta-col">
                      <span className="device-name-text">
                        {currentIdentity.deviceName || '当前设备'}
                      </span>
                      <span className="device-sub-row">
                        <span>{loading ? '同步中...' : '本机网络'}</span>
                      </span>
                    </div>
                    <span className="device-current-pill">当前使用</span>
                  </div>
                </div>
              )}
            </div>
          </div>

          {/* 其他设备 */}
          <div className="device-section">
            <div className="device-section-head">
              <span className="device-section-label">其他设备</span>
            </div>

            <div className="device-group-box">
              {otherDevices.length === 0 ? (
                <div className="device-empty-row">
                  {loading ? '正在加载...' : '暂无其他设备'}
                </div>
              ) : (
                <div className="device-other-scroll">
                  {otherDevices.map((d, idx) => {
                    const title = formatDeviceTitle(d);
                    const isKicking = kickingId === d.deviceId;
                    return (
                      <div key={d.deviceId}>
                        {idx > 0 ? <div className="device-group-divider" /> : null}
                        <div className="device-group-row">
                          <button
                            type="button"
                            className="device-row-main"
                            onClick={() => setSelectedDeviceId(d.deviceId)}
                          >
                            <div className="device-icon-tile">
                              <PlatformIcon platform={d.platform} size={17} />
                              <span
                                className={`device-status-dot ${d.online ? 'is-online' : 'is-offline'}`}
                                aria-hidden="true"
                              />
                            </div>
                            <div className="device-meta-col">
                              <span className="device-name-text">{title}</span>
                              <span className="device-sub-row tabular">
                                {d.online ? (
                                  <span className="device-state-online">在线</span>
                                ) : (
                                  <span>{formatLastActive(d.lastActiveAt)}</span>
                                )}
                                <span className="device-dot-sep" aria-hidden="true">
                                  ·
                                </span>
                                <span>{formatNetworkLabel(d.clientIp)}</span>
                              </span>
                            </div>
                          </button>

                          <div className="device-row-trailing">
                            <button
                              type="button"
                              className="device-row-kick"
                              disabled={isKicking || kickingAll}
                              aria-label={`退出 ${title}`}
                              onClick={() => void handleKick(d)}
                            >
                              {isKicking ? '退出中' : '退出'}
                            </button>
                            <button
                              type="button"
                              className="device-row-chevron-hit"
                              aria-label={`查看 ${title} 详情`}
                              onClick={() => setSelectedDeviceId(d.deviceId)}
                            >
                              <ChevronRight size={15} className="device-chevron" />
                            </button>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>

          {/* 独立红字操作行（多台其他设备时显示） */}
          {otherDevices.length > 1 ? (
            <div className="device-group-box">
              <button
                type="button"
                className="device-danger-row-btn"
                disabled={kickingAll || Boolean(kickingId)}
                onClick={() => void handleKickAll()}
              >
                {kickingAll ? '正在退出...' : '退出所有其他设备'}
              </button>
            </div>
          ) : null}
        </div>
      )}
    </GlassDialog>
  );
}
