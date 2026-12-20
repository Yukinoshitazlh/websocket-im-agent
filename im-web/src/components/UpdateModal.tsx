import { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { ArrowDownToLine, CheckCircle2, Package, RefreshCw } from 'lucide-react';
import { useChatStore } from '../stores/chat';
import { formatFileSize } from '../utils/format';
import type { DesktopUpdateProgress, DesktopUpdateResult } from '../utils/runtime';
import { parseReleaseNotes } from '../utils/userFeedback';

interface UpdateModalProps {
  update: DesktopUpdateResult | null;
  onClose: () => void;
}

type InstallStage = 'ready' | 'downloading' | 'installing' | 'failed';

export function UpdateModal({ update, onClose }: UpdateModalProps) {
  const pushToast = useChatStore((s) => s.pushToast);
  const [stage, setStage] = useState<InstallStage>('ready');
  const [progress, setProgress] = useState<DesktopUpdateProgress>({
    percent: 0,
    downloaded: 0,
    total: 0
  });
  const [errorText, setErrorText] = useState('');

  useEffect(() => {
    if (update) {
      setStage('ready');
      setProgress({ percent: 0, downloaded: 0, total: 0 });
      setErrorText('');
    }
  }, [update?.version]);

  useEffect(() => {
    if (!update) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && stage !== 'installing') {
        onClose();
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [update, stage, onClose]);

  const notes = useMemo(() => parseReleaseNotes(update?.body), [update?.body]);

  if (!update || !update.available) return null;

  const targetVer = update.version || '';
  const currentVer = (update.currentVersion || '').replace(/-web$/, '');

  const handleStartUpdate = async () => {
    if (!update.install || stage === 'downloading' || stage === 'installing') return;
    setStage('downloading');
    setErrorText('');
    setProgress({ percent: 0, downloaded: 0, total: 0 });
    try {
      await update.install((next) => {
        setProgress(next);
        if (next.percent >= 100) {
          setStage('installing');
        }
      });
    } catch {
      setStage('failed');
      setErrorText('网络波动导致下载未能完成，请重试');
      pushToast('更新下载中断', 'error', {
        description: '请检查网络后重新尝试更新'
      });
    }
  };

  const handleRunInBackground = () => {
    pushToast(`正在后台下载脉信 v${targetVer}`, 'info', {
      description: '下载完成后将自动安装并重启'
    });
    onClose();
  };

  const sizeLabel =
    progress.total > 0
      ? `${formatFileSize(progress.downloaded)} / ${formatFileSize(progress.total)}`
      : stage === 'downloading'
        ? '正在连接下载节点…'
        : '';

  return createPortal(
    <div
      className="update-modal-backdrop"
      role="presentation"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && stage !== 'installing') {
          onClose();
        }
      }}
    >
      <div
        className="update-modal-card"
        role="dialog"
        aria-modal="true"
        aria-labelledby="pulseim-update-title"
      >
        <div className="update-modal-sheen" aria-hidden="true" />

        {/* 方案 B 居中视觉头图区 */}
        <div className="update-modal-hero">
          <div className={`update-modal-orb${stage === 'downloading' ? ' is-pulsing' : ''}`}>
            {stage === 'installing' ? (
              <CheckCircle2 size={26} strokeWidth={2.1} />
            ) : stage === 'downloading' ? (
              <ArrowDownToLine size={24} strokeWidth={2.2} />
            ) : (
              <Package size={25} strokeWidth={2} />
            )}
          </div>
          <h2 id="pulseim-update-title" className="update-modal-title">
            {stage === 'downloading'
              ? `正在下载脉信 ${targetVer}`
              : stage === 'installing'
                ? '下载完成，正在更新…'
                : `脉信 ${targetVer} 已就绪`}
          </h2>
          <p className="update-modal-meta">
            {currentVer ? `从 ${currentVer} 升级` : '新版本更新'}
            {' · '}
            {stage === 'installing' ? '即将自动重启客户端' : '已通过安全签名校验'}
          </p>
        </div>

        {/* 中部内容区：要点列表 / 实时液态进度 */}
        <div className="update-modal-body">
          {stage === 'downloading' || stage === 'installing' ? (
            <div className="update-progress-panel">
              <div className="update-progress-row">
                <span className="update-progress-label">
                  {stage === 'installing' ? '正在校验并安装更新包' : '正在下载安装包'}
                </span>
                <span className="update-progress-pct tabular">{progress.percent}%</span>
              </div>
              <div className="update-progress-track">
                <div
                  className="update-progress-fill"
                  style={{ width: `${Math.max(stage === 'downloading' ? 6 : 100, progress.percent)}%` }}
                />
              </div>
              <div className="update-progress-sub">
                <span>{sizeLabel || '完成后将自动重启应用'}</span>
                <span>请保持网络连接</span>
              </div>
            </div>
          ) : (
            <>
              <div className="update-notes-heading">本次更新亮点</div>
              <ul className="update-notes-list">
                {notes.map((item, idx) => (
                  <li key={`${item.title}-${idx}`} className="update-notes-item">
                    <span className="update-notes-dot" aria-hidden="true" />
                    <span className="update-notes-text">
                      <strong>{item.title}</strong>
                      {item.detail ? <span className="update-notes-detail">，{item.detail}</span> : null}
                    </span>
                  </li>
                ))}
              </ul>
              {stage === 'failed' && errorText ? (
                <div className="update-error-banner" role="alert">
                  {errorText}
                </div>
              ) : null}
            </>
          )}
        </div>

        {/* 底部通栏双按钮 */}
        <div className="update-modal-actions">
          {stage === 'downloading' ? (
            <button type="button" className="update-btn-secondary update-btn-full" onClick={handleRunInBackground}>
              转入后台下载
            </button>
          ) : stage === 'installing' ? (
            <button type="button" className="update-btn-primary update-btn-full" disabled>
              <RefreshCw size={15} className="spin" />
              <span>正在重启应用…</span>
            </button>
          ) : (
            <>
              <button type="button" className="update-btn-secondary" onClick={onClose}>
                以后再说
              </button>
              <button type="button" className="update-btn-primary" onClick={() => void handleStartUpdate()}>
                {stage === 'failed' ? '重新下载' : '立即下载并重启'}
              </button>
            </>
          )}
        </div>
      </div>
    </div>,
    document.body
  );
}
