import { useEffect, useMemo, useState } from 'react';
import {
  Check,
  ChevronLeft,
  ChevronRight,
  Copy,
  Globe,
  Laptop,
  Loader2,
  LogOut,
  RefreshCw,
  ShieldCheck,
  Smartphone,
  X
} from 'lucide-react';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { useChatStore } from '../stores/chat';
import type { DeviceSessionItem } from '../types/im';
import { getOrCreateDeviceIdentity } from '../utils/runtime';

/**
 * Constraint brief (Refactoring UI):
 * - Primary: current device & other device names, online state, and safe logout action.
 * - Secondary: platform type, network IP, last active time, live device summary count.
 * - Tertiary: detail chevron, security hint footer, inline cancel button.
 * - Layering: uses Radix Dialog (never native Top-Layer <dialog>.showModal()) with inline
 *   two-step destructive confirmation so AlertDialog / Toast / pointer-events never deadlock.
 */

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
  const pushToast = useChatStore((s) => s.pushToast);

  const [loading, setLoading] = useState(false);
  const [confirmingId, setConfirmingId] = useState<string | null>(null);
  const [confirmingAll, setConfirmingAll] = useState(false);
  const [kickingId, setKickingId] = useState<string | null>(null);
  const [kickingAll, setKickingAll] = useState(false);
  const [selectedDeviceId, setSelectedDeviceId] = useState<string | null>(null);
  const [copiedCode, setCopiedCode] = useState(false);

  const currentIdentity = useMemo(() => getOrCreateDeviceIdentity(), []);

  useEffect(() => {
    if (!open) {
      setSelectedDeviceId(null);
      setConfirmingId(null);
      setConfirmingAll(false);
      setCopiedCode(false);
      return;
    }
    setLoading(true);
    void loadDevices().finally(() => setLoading(false));
  }, [open, loadDevices]);

  const { currentDevice, otherDevices, onlineCount } = useMemo(() => {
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
    const online = (curr?.online ? 1 : 0) + others.filter((d) => d.online).length;
    return { currentDevice: curr, otherDevices: others, onlineCount: online };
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

  useEffect(() => {
    if (confirmingId && !otherDevices.some((d) => d.deviceId === confirmingId)) {
      setConfirmingId(null);
    }
  }, [confirmingId, otherDevices]);

  const totalCount = (currentDevice ? 1 : 0) + otherDevices.length;

  const handleRefresh = async () => {
    if (loading) return;
    setLoading(true);
    try {
      await loadDevices();
    } finally {
      setLoading(false);
    }
  };

  const handleConfirmKick = async (device: DeviceSessionItem) => {
    if (kickingId || kickingAll) return;
    setKickingId(device.deviceId);
    try {
      await kickDevice(device.deviceId);
      setConfirmingId(null);
      if (selectedDeviceId === device.deviceId) {
        setSelectedDeviceId(null);
      }
    } catch (e: any) {
      pushToast(e?.message || '退出设备失败', 'error');
    } finally {
      setKickingId(null);
    }
  };

  const handleConfirmKickAll = async () => {
    if (otherDevices.length === 0 || kickingAll || kickingId) return;
    setKickingAll(true);
    try {
      const results = await Promise.allSettled(
        otherDevices.map((d) => kickDevice(d.deviceId, { silent: true }))
      );
      await loadDevices();
      setConfirmingAll(false);
      setConfirmingId(null);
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

  const handleEscapeKeyDown = (e: KeyboardEvent) => {
    if (confirmingId || confirmingAll) {
      e.preventDefault();
      setConfirmingId(null);
      setConfirmingAll(false);
      return;
    }
    if (selectedDevice) {
      e.preventDefault();
      setSelectedDeviceId(null);
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <DialogContent
        hideClose
        onOpenAutoFocus={(e) => e.preventDefault()}
        onEscapeKeyDown={handleEscapeKeyDown}
        className="devices-modal-dialog"
      >
        {/* 统一顶栏：标题/返回 + 实时摘要 + 刷新/关闭按钮同行齐平 */}
        <div className="device-modal-header">
          {selectedDevice ? (
            <div className="device-header-left is-detail">
              <button
                type="button"
                className="device-back-btn"
                onClick={() => {
                  setConfirmingId(null);
                  setSelectedDeviceId(null);
                }}
              >
                <ChevronLeft size={16} />
                <span>返回</span>
              </button>
              <DialogTitle className="device-modal-title is-detail">设备详情</DialogTitle>
            </div>
          ) : (
            <div className="device-header-left">
              <DialogTitle className="device-modal-title">登录设备</DialogTitle>
              <DialogDescription className="device-modal-subtitle tabular">
                {loading && totalCount === 0
                  ? '正在同步登录会话…'
                  : onlineCount > 0
                    ? `共 ${Math.max(1, totalCount)} 台设备 · ${onlineCount} 台在线`
                    : `共 ${Math.max(1, totalCount)} 台设备`}
              </DialogDescription>
            </div>
          )}

          {selectedDevice ? (
            <DialogDescription className="sr-only">
              {formatDeviceTitle(selectedDevice.device)} 设备登录信息
            </DialogDescription>
          ) : null}

          <div className="device-header-actions">
            {!selectedDevice ? (
              <button
                type="button"
                className="device-header-icon-btn"
                aria-label="刷新设备列表"
                title="刷新设备列表"
                disabled={loading}
                onClick={() => void handleRefresh()}
              >
                <RefreshCw size={14} className={loading ? 'animate-spin' : undefined} />
              </button>
            ) : null}
            <button
              type="button"
              className="device-header-icon-btn"
              aria-label="关闭"
              title="关闭"
              onClick={onClose}
            >
              <X size={15} />
            </button>
          </div>
        </div>

        {selectedDevice ? (
          <div key={selectedDevice.device.deviceId} className="device-view-enter device-detail-view">
            <div className="device-detail-hero">
              <div className={`device-icon-tile is-detail ${selectedDevice.isCurrent ? 'is-current' : ''}`}>
                <PlatformIcon platform={selectedDevice.device.platform} size={24} />
                <span
                  className={`device-status-dot ${selectedDevice.device.online ? 'is-online' : 'is-offline'}`}
                  aria-hidden="true"
                />
              </div>
              <div className="device-detail-name">{formatDeviceTitle(selectedDevice.device)}</div>
              <span
                className={`device-detail-pill ${selectedDevice.device.online ? 'is-online' : 'is-offline'}`}
              >
                {selectedDevice.isCurrent
                  ? selectedDevice.device.online
                    ? '当前在线'
                    : '当前设备'
                  : selectedDevice.device.online
                    ? '在线'
                    : '离线'}
              </span>
            </div>

            <div className="device-group-box">
              <div className="device-kv-row">
                <span className="device-kv-label">设备类型</span>
                <span className="device-kv-val">{platformTypeLabel(selectedDevice.device.platform)}</span>
              </div>
              <div className="device-kv-divider" />
              <div className="device-kv-row">
                <span className="device-kv-label">登录网络</span>
                <span className="device-kv-val tabular">
                  {formatNetworkLabel(selectedDevice.device.clientIp)}
                </span>
              </div>
              <div className="device-kv-divider" />
              <div className="device-kv-row">
                <span className="device-kv-label">最近活跃</span>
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
                    <span className="device-kv-label">端到端安全码</span>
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
                {confirmingId === selectedDevice.device.deviceId ? (
                  <div className="device-confirm-bar">
                    <span className="device-confirm-copy">退出后该设备需重新登录</span>
                    <div className="device-confirm-actions">
                      <button
                        type="button"
                        className="device-inline-cancel"
                        disabled={kickingId === selectedDevice.device.deviceId}
                        onClick={() => setConfirmingId(null)}
                      >
                        取消
                      </button>
                      <button
                        type="button"
                        className="device-inline-confirm"
                        disabled={kickingId === selectedDevice.device.deviceId || kickingAll}
                        onClick={() => void handleConfirmKick(selectedDevice.device)}
                      >
                        {kickingId === selectedDevice.device.deviceId ? (
                          <>
                            <Loader2 size={12} className="animate-spin" />
                            <span>退出中…</span>
                          </>
                        ) : (
                          '确认退出'
                        )}
                      </button>
                    </div>
                  </div>
                ) : (
                  <button
                    type="button"
                    className="device-danger-row-btn"
                    disabled={kickingId === selectedDevice.device.deviceId || kickingAll}
                    onClick={() => {
                      setConfirmingAll(false);
                      setConfirmingId(selectedDevice.device.deviceId);
                    }}
                  >
                    <LogOut size={14} />
                    <span>退出此设备</span>
                  </button>
                )}
              </div>
            ) : null}
          </div>
        ) : (
          <div className="device-view-enter device-list-view">
            {/* 本机 */}
            <div className="device-section">
              <div className="device-section-head">
                <span className="device-section-label">当前设备</span>
              </div>

              <div className="device-group-box is-current-box">
                {currentDevice ? (
                  <div className="device-group-row">
                    <button
                      type="button"
                      className="device-row-main"
                      onClick={() => {
                        setConfirmingId(null);
                        setConfirmingAll(false);
                        setSelectedDeviceId(currentDevice.deviceId);
                      }}
                    >
                      <div className="device-icon-tile is-current">
                        <PlatformIcon platform={currentDevice.platform} size={20} />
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
                      <span className="device-current-pill">本机</span>
                      <ChevronRight size={15} className="device-chevron" aria-hidden="true" />
                    </button>
                  </div>
                ) : (
                  <div className="device-group-row">
                    <div className="device-row-static">
                      <div className="device-icon-tile is-current">
                        <PlatformIcon platform={currentIdentity.platform} size={20} />
                      </div>
                      <div className="device-meta-col">
                        <span className="device-name-text">
                          {currentIdentity.deviceName || '当前设备'}
                        </span>
                        <span className="device-sub-row">
                          <span>{loading ? '同步中…' : '本机网络'}</span>
                        </span>
                      </div>
                      <span className="device-current-pill">本机</span>
                    </div>
                  </div>
                )}
              </div>
            </div>

            {/* 其他设备 */}
            <div className="device-section">
              <div className="device-section-head">
                <span className="device-section-label">
                  其他设备{otherDevices.length > 0 ? `（${otherDevices.length}）` : ''}
                </span>
              </div>

              <div className="device-group-box">
                {otherDevices.length === 0 ? (
                  <div className="device-empty-state">
                    <div className="device-empty-icon">
                      <ShieldCheck size={18} />
                    </div>
                    <div className="device-empty-copy">
                      <div className="device-empty-title">
                        {loading ? '正在同步登录设备…' : '仅当前设备已登录'}
                      </div>
                      <div className="device-empty-desc">
                        {loading ? '请稍候' : '账号暂无其他活跃会话，当前登录状态安全'}
                      </div>
                    </div>
                  </div>
                ) : (
                  <div className="device-other-scroll">
                    {otherDevices.map((d, idx) => {
                      const title = formatDeviceTitle(d);
                      const isKicking = kickingId === d.deviceId;
                      const isConfirming = confirmingId === d.deviceId;
                      return (
                        <div key={d.deviceId}>
                          {idx > 0 ? <div className="device-group-divider" /> : null}
                          <div className={`device-group-row${isConfirming ? ' is-confirming' : ''}`}>
                            <button
                              type="button"
                              className="device-row-main"
                              onClick={() => {
                                setConfirmingId(null);
                                setConfirmingAll(false);
                                setSelectedDeviceId(d.deviceId);
                              }}
                            >
                              <div className="device-icon-tile">
                                <PlatformIcon platform={d.platform} size={18} />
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
                              {isConfirming ? (
                                <div className="device-confirm-actions">
                                  <button
                                    type="button"
                                    className="device-inline-cancel"
                                    disabled={isKicking}
                                    onClick={() => setConfirmingId(null)}
                                  >
                                    取消
                                  </button>
                                  <button
                                    type="button"
                                    className="device-inline-confirm"
                                    disabled={isKicking || kickingAll}
                                    onClick={() => void handleConfirmKick(d)}
                                  >
                                    {isKicking ? (
                                      <>
                                        <Loader2 size={12} className="animate-spin" />
                                        <span>退出中</span>
                                      </>
                                    ) : (
                                      '确认退出'
                                    )}
                                  </button>
                                </div>
                              ) : (
                                <>
                                  <button
                                    type="button"
                                    className="device-row-kick"
                                    disabled={isKicking || kickingAll}
                                    aria-label={`退出 ${title}`}
                                    onClick={() => {
                                      setConfirmingAll(false);
                                      setConfirmingId(d.deviceId);
                                    }}
                                  >
                                    <LogOut size={12} />
                                    <span>退出</span>
                                  </button>
                                  <button
                                    type="button"
                                    className="device-row-chevron-hit"
                                    aria-label={`查看 ${title} 详情`}
                                    onClick={() => {
                                      setConfirmingId(null);
                                      setConfirmingAll(false);
                                      setSelectedDeviceId(d.deviceId);
                                    }}
                                  >
                                    <ChevronRight size={15} className="device-chevron" />
                                  </button>
                                </>
                              )}
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>

            {/* 独立批量操作行（多台其他设备时显示，同样支持原地两步微确认） */}
            {otherDevices.length > 1 ? (
              <div className="device-group-box">
                {confirmingAll ? (
                  <div className="device-confirm-bar">
                    <span className="device-confirm-copy">
                      将退出其余 {otherDevices.length} 台设备，本机保持登录
                    </span>
                    <div className="device-confirm-actions">
                      <button
                        type="button"
                        className="device-inline-cancel"
                        disabled={kickingAll}
                        onClick={() => setConfirmingAll(false)}
                      >
                        取消
                      </button>
                      <button
                        type="button"
                        className="device-inline-confirm"
                        disabled={kickingAll || Boolean(kickingId)}
                        onClick={() => void handleConfirmKickAll()}
                      >
                        {kickingAll ? (
                          <>
                            <Loader2 size={12} className="animate-spin" />
                            <span>退出中…</span>
                          </>
                        ) : (
                          '全部退出'
                        )}
                      </button>
                    </div>
                  </div>
                ) : (
                  <button
                    type="button"
                    className="device-danger-row-btn"
                    disabled={kickingAll || Boolean(kickingId)}
                    onClick={() => {
                      setConfirmingId(null);
                      setConfirmingAll(true);
                    }}
                  >
                    <LogOut size={14} />
                    <span>退出所有其他设备</span>
                  </button>
                )}
              </div>
            ) : null}

            <div className="device-security-hint">
              <ShieldCheck size={13} aria-hidden="true" />
              <span>点击任意设备可查看登录详情，如发现陌生设备请及时退出并修改密码</span>
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
