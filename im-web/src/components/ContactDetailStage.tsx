import { useState } from 'react';
import { Ban, MessageCircle, Phone, UserMinus, Video } from 'lucide-react';
import { useChatStore } from '../stores/chat';
import type { UserProfile } from '../types/im';
import { toggleMaximizeDesktopWindow } from '../utils/runtime';
import { UserAvatar } from './UserAvatar';
import { WindowControls } from './WindowControls';

interface ContactDetailStageProps {
  friend: UserProfile | null;
  onStartCall: (friend: UserProfile, callType: 'AUDIO' | 'VIDEO') => Promise<void>;
  onCleared?: () => void;
}

/**
 * 方案 C（冰川液态）通讯录右侧极简好友资料舞台：
 * 移除冗余 4 个信息盒，仅保留居中大头像、在线状态、签名、核心操作按钮与克制危险操作。
 */
export function ContactDetailStage({ friend, onStartCall, onCleared }: ContactDetailStageProps) {
  const startDirect = useChatStore((s) => s.startDirect);
  const setNavTab = useChatStore((s) => s.setNavTab);
  const blockUser = useChatStore((s) => s.blockUser);
  const deleteFriend = useChatStore((s) => s.deleteFriend);
  const requestConfirm = useChatStore((s) => s.requestConfirm);
  const setLightboxUrl = useChatStore((s) => s.setLightboxUrl);
  const pushToast = useChatStore((s) => s.pushToast);

  const [busy, setBusy] = useState(false);

  const handleMessage = async () => {
    if (!friend || busy) return;
    setBusy(true);
    try {
      await startDirect(friend.id);
      setNavTab('chats');
    } catch (e: any) {
      pushToast(e?.message || '打开私聊失败', 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleCall = async (callType: 'AUDIO' | 'VIDEO') => {
    if (!friend || busy) return;
    setBusy(true);
    try {
      await onStartCall(friend, callType);
    } catch (e: any) {
      pushToast(e?.message || '发起通话失败', 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleBlock = async () => {
    if (!friend || busy) return;
    const ok = await requestConfirm({
      title: `拉黑「${friend.nickname}」？`,
      message: '拉黑后对方将无法向你发送消息或发起通话，可在通讯录黑名单中解除。',
      confirmLabel: '确认拉黑',
      destructive: true
    });
    if (!ok) return;
    setBusy(true);
    try {
      await blockUser(friend.id);
      onCleared?.();
    } catch (e: any) {
      pushToast(e?.message || '拉黑失败', 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleDelete = async () => {
    if (!friend || busy) return;
    const ok = await requestConfirm({
      title: `删除好友「${friend.nickname}」？`,
      message: '删除后双方将不再是好友关系，需要重新添加才能发起私聊。',
      confirmLabel: '删除好友',
      destructive: true
    });
    if (!ok) return;
    setBusy(true);
    try {
      await deleteFriend(friend.id);
      onCleared?.();
    } catch (e: any) {
      pushToast(e?.message || '删除好友失败', 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="sc-profile-stage-wrap">
      <header
        className="sc-stage-bare-header"
        data-tauri-drag-region
        onDoubleClick={() => void toggleMaximizeDesktopWindow()}
      >
        <WindowControls />
      </header>

      {!friend ? (
        <div className="sc-empty-center">
          <div className="empty-watermark">
            <svg width="86" height="86" viewBox="0 0 512 512" fill="none" aria-hidden="true">
              <path
                d="M156 112H356A72 72 0 0 1 428 184V290A72 72 0 0 1 356 362H224L148 420V362A56 56 0 0 1 84 306V184A72 72 0 0 1 156 112Z"
                fill="currentColor"
                fillOpacity="0.06"
                stroke="currentColor"
                strokeWidth="22"
                strokeLinejoin="round"
              />
              <path
                d="M138 238H196L222 192L254 294L286 168L310 238H374"
                stroke="currentColor"
                strokeWidth="22"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
            <span className="empty-brand-label">选择一位好友查看资料</span>
          </div>
        </div>
      ) : (
        <div className="sc-profile-stage-body">
          <div className="sc-profile-glass-sheet">
            <div className="sc-ps-ambient" aria-hidden="true" />

            <div className="sc-ps-hero">
              <div
                className="sc-ps-avatar-ring"
                onClick={() => {
                  if (friend.avatar) setLightboxUrl(friend.avatar);
                }}
              >
                <UserAvatar
                  name={friend.nickname}
                  seed={friend.username}
                  src={friend.avatar}
                  online={Boolean(friend.online)}
                  isAi={friend.userType === 2}
                  size="xl"
                  clickable={Boolean(friend.avatar)}
                />
              </div>

              <div className="sc-ps-name-line">
                <h2>{friend.nickname}</h2>
                <span className={`presence-pill${friend.online ? ' online' : ''}`}>
                  <span className="dot" />
                  <span>{friend.userType === 2 ? 'AI 在线' : friend.online ? '在线' : '离线'}</span>
                </span>
              </div>

              <div className="sc-ps-handle-row">
                <span>@{friend.username}</span>
                {friend.statusText ? (
                  <>
                    <span style={{ opacity: 0.45 }}>·</span>
                    <span className="sc-ps-status-pill">
                      {friend.statusEmoji ? `${friend.statusEmoji} ` : ''}
                      {friend.statusText}
                    </span>
                  </>
                ) : null}
              </div>

              {friend.signature || friend.bio ? (
                <p className="sc-ps-signature">
                  {friend.signature || friend.bio}
                </p>
              ) : null}
            </div>

            <div className="sc-ps-divider" />

            <button
              type="button"
              className="sc-ps-cta-main"
              disabled={busy}
              onClick={() => void handleMessage()}
            >
              <MessageCircle size={17} />
              <span>发消息</span>
            </button>

            {friend.userType !== 2 ? (
              <>
                <div className="sc-ps-actions-sub">
                  <button
                    type="button"
                    className="sc-ps-cta-sub"
                    disabled={busy}
                    onClick={() => void handleCall('AUDIO')}
                  >
                    <Phone size={15} />
                    <span>语音通话</span>
                  </button>
                  <button
                    type="button"
                    className="sc-ps-cta-sub"
                    disabled={busy}
                    onClick={() => void handleCall('VIDEO')}
                  >
                    <Video size={15} />
                    <span>视频通话</span>
                  </button>
                </div>

                <div className="sc-ps-footer-danger">
                  <button
                    type="button"
                    className="sc-ps-link"
                    disabled={busy}
                    onClick={() => void handleBlock()}
                  >
                    <Ban size={13} />
                    <span>拉黑用户</span>
                  </button>
                  <span className="sc-ps-foot-sep" />
                  <button
                    type="button"
                    className="sc-ps-link is-danger"
                    disabled={busy}
                    onClick={() => void handleDelete()}
                  >
                    <UserMinus size={13} />
                    <span>删除好友</span>
                  </button>
                </div>
              </>
            ) : null}
          </div>
        </div>
      )}
    </div>
  );
}
