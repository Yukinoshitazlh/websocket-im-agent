import { memo, useCallback, useEffect, useMemo, useRef, useState, type MouseEvent } from 'react';
import {
  Bell,
  Captions,
  CheckSquare,
  Copy,
  Loader2,
  Lock,
  MessageSquareText,
  MoreHorizontal,
  Phone,
  Pin,
  RefreshCw,
  Reply,
  Undo2,
  Video
} from 'lucide-react';
import {
  ContextMenu,
  Divider,
  GlassCheckbox,
  GlassMenu,
  Tooltip,
  type GlassMenuItem
} from '@ttqtt/liquid-glass-react';
import { useChatStore } from '../stores/chat';
import type { ChatMessage, ConversationMember, ForwardBundleMeta } from '../types/im';
import {
  formatCallRecordLabel,
  formatFileSize,
  formatTimeShort,
  parseCallRecordMeta,
  parseFileMeta,
  parseForwardBundle
} from '../utils/format';
import { renderMarkdownSafe } from '../utils/markdown';
import { openExternalResource, resolveAssetUrl } from '../utils/runtime';
import { FileMessageCard } from './FileMessageCard';
import { PearlGlassDock } from './PearlGlassDock';
import { UserAvatar } from './UserAvatar';
import { VoiceMessageBubble } from './VoiceMessageBubble';

const QUICK_REACT_EMOJIS = ['👍', '❤️', '😂', '🔥', '🎉', '👌', '👀'];

/** 保证同一时刻仅有一条消息展开快捷操作栏，避免连续消息互相抢占与叠层 */
let activeHoverDismiss: (() => void) | null = null;

export interface MessageItemProps {
  message: ChatMessage;
  isMine: boolean;
  isGroup: boolean;
  showMemberNickname?: boolean;
  demoMode: boolean;
  grouped: boolean;
  members: ConversationMember[];
  multiSelect: boolean;
  selected: boolean;
  highlighted: boolean;
  canRecall: boolean;
  onReply: (msg: ChatMessage) => void;
  onReact: (msgId: string, emoji: string) => void;
  onCopy: (msg: ChatMessage) => void;
  onPin: (msgId: string) => void;
  onEnterMultiSelect: (msgId: string) => void;
  onRecall: (msgId: string) => void;
  onToggleSelect: (msgId: string) => void;
  onOpenReadDetail: (msg: ChatMessage) => void;
  onOpenBundle: (meta: ForwardBundleMeta) => void;
  onOpenProfile: (userId: string) => void;
  onJumpToMsgId: (msgId: string) => void;
  onPreviewImage: (url: string) => void;
  onCopiedToast: (text: string) => void;
  onRetryOutbox?: (clientMsgId: string) => void;
  onRedialCall?: (callType: 'AUDIO' | 'VIDEO') => void;
}

export const MessageItem = memo(function MessageItem({
  message,
  isMine,
  isGroup,
  showMemberNickname = true,
  demoMode,
  grouped,
  members,
  multiSelect,
  selected,
  highlighted,
  canRecall,
  onReply,
  onReact,
  onCopy,
  onPin,
  onEnterMultiSelect,
  onRecall,
  onToggleSelect,
  onOpenReadDetail,
  onOpenBundle,
  onOpenProfile,
  onJumpToMsgId,
  onPreviewImage,
  onCopiedToast,
  onRetryOutbox,
  onRedialCall
}: MessageItemProps) {
  const isAi = message.msgType === 'AGENT_TEXT' || message.senderId === '10000';
  const isRecalled = message.status === 2;
  const isReminder = message.msgType === 'REMINDER';
  const isSystem = message.msgType === 'SYSTEM';

  const hoverActionsEnabled = useChatStore((s) => s.hoverActionsEnabled);
  const [actionsOpen, setActionsOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const closeTimerRef = useRef<number | null>(null);
  const pointerInsideRef = useRef(false);
  const menuOpenRef = useRef(false);
  menuOpenRef.current = menuOpen;

  const clearCloseTimer = useCallback(() => {
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
  }, []);

  const dismissNow = useCallback(() => {
    clearCloseTimer();
    pointerInsideRef.current = false;
    setActionsOpen(false);
    if (activeHoverDismiss === dismissNow) {
      activeHoverDismiss = null;
    }
  }, [clearCloseTimer]);

  const handleAnchorEnter = useCallback(() => {
    if (!hoverActionsEnabled || multiSelect || !message.id) return;
    pointerInsideRef.current = true;
    clearCloseTimer();
    if (activeHoverDismiss && activeHoverDismiss !== dismissNow) {
      activeHoverDismiss();
    }
    activeHoverDismiss = dismissNow;
    setActionsOpen(true);
  }, [clearCloseTimer, dismissNow, hoverActionsEnabled, message.id, multiSelect]);

  const handleAnchorLeave = useCallback(() => {
    pointerInsideRef.current = false;
    clearCloseTimer();
    if (menuOpenRef.current) return;
    closeTimerRef.current = window.setTimeout(() => {
      closeTimerRef.current = null;
      if (!pointerInsideRef.current && !menuOpenRef.current) {
        setActionsOpen(false);
        if (activeHoverDismiss === dismissNow) {
          activeHoverDismiss = null;
        }
      }
    }, 160);
  }, [clearCloseTimer, dismissNow]);

  const handleMenuOpenChange = useCallback(
    (next: boolean) => {
      setMenuOpen(next);
      menuOpenRef.current = next;
      if (next) {
        clearCloseTimer();
        setActionsOpen(true);
      } else if (!pointerInsideRef.current) {
        clearCloseTimer();
        closeTimerRef.current = window.setTimeout(() => {
          closeTimerRef.current = null;
          if (!pointerInsideRef.current && !menuOpenRef.current) {
            setActionsOpen(false);
            if (activeHoverDismiss === dismissNow) {
              activeHoverDismiss = null;
            }
          }
        }, 120);
      }
    },
    [clearCloseTimer, dismissNow]
  );

  useEffect(() => {
    if (!hoverActionsEnabled) {
      dismissNow();
      setMenuOpen(false);
    }
  }, [hoverActionsEnabled, dismissNow]);

  useEffect(() => {
    return () => {
      clearCloseTimer();
      if (activeHoverDismiss === dismissNow) {
        activeHoverDismiss = null;
      }
    };
  }, [clearCloseTimer, dismissNow]);

  const actionsVisible =
    hoverActionsEnabled && !multiSelect && Boolean(message.id) && (actionsOpen || menuOpen);

  const transcribeAudioMessage = useChatStore((s) => s.transcribeAudioMessage);

  const fileMeta = useMemo(() => parseFileMeta(message.extra), [message.extra]);
  const [transcriptOpen, setTranscriptOpen] = useState(false);
  const [transcriptLoading, setTranscriptLoading] = useState(false);
  const [transcriptText, setTranscriptText] = useState<string | null>(() => fileMeta?.transcript || null);
  const [transcriptError, setTranscriptError] = useState<string | null>(null);

  useEffect(() => {
    if (fileMeta?.transcript) {
      setTranscriptText(fileMeta.transcript);
    }
  }, [fileMeta?.transcript]);

  const handleToggleTranscribe = useCallback(async () => {
    if (transcriptOpen) {
      setTranscriptOpen(false);
      return;
    }
    setTranscriptOpen(true);
    setTranscriptError(null);

    const cached = (fileMeta?.transcript || transcriptText || '').trim();
    if (cached) {
      setTranscriptText(cached);
      return;
    }

    if (!message.id) {
      setTranscriptError('该语音尚未同步完成，请稍后重试');
      return;
    }

    setTranscriptLoading(true);
    try {
      const text = await transcribeAudioMessage(message.id);
      setTranscriptText(text);
    } catch (e: any) {
      const raw = String(e?.message || '');
      if (raw.includes('404') || raw.includes('Not Found')) {
        setTranscriptError('该历史语音未附带识别文本；重启后端或新录制语音即可自动转文字');
      } else {
        setTranscriptError(raw || '语音转文字失败，请稍后重试');
      }
    } finally {
      setTranscriptLoading(false);
    }
  }, [fileMeta?.transcript, message.id, transcribeAudioMessage, transcriptOpen, transcriptText]);
  const bundleMeta = useMemo(
    () => (message.msgType === 'FORWARD_BUNDLE' ? parseForwardBundle(message.extra) : null),
    [message.msgType, message.extra]
  );
  const callRecordMeta = useMemo(
    () => (message.msgType === 'CALL_RECORD' ? parseCallRecordMeta(message.extra) : null),
    [message.msgType, message.extra]
  );

  const resolvedAvatar = useMemo(() => {
    if (message.senderAvatar) return message.senderAvatar;
    const hit = members.find((m) => String(m.userId) === String(message.senderId));
    return hit?.avatar || '';
  }, [message.senderAvatar, message.senderId, members]);

  const resolvedSenderNickname = useMemo(() => {
    if (isGroup && !isAi) {
      const hit = members.find((m) => String(m.userId) === String(message.senderId));
      if (hit?.groupNickname && hit.groupNickname.trim()) {
        return hit.groupNickname.trim();
      }
    }
    return message.senderNickname;
  }, [isGroup, isAi, members, message.senderId, message.senderNickname]);

  const showMetaHeader = useMemo(() => {
    if (grouped) return false;
    if (demoMode) return true;
    if (isAi) return true;
    if (isGroup && !isMine) return showMemberNickname !== false;
    return false;
  }, [grouped, demoMode, isAi, isGroup, isMine, showMemberNickname]);

  const renderedMarkdown = useMemo(
    () => (isAi ? renderMarkdownSafe(message.content) : ''),
    [isAi, message.content]
  );

  const readStats = useMemo(() => {
    if (!isMine || message.seq <= 0 || isRecalled || isSystem) return null;
    const others = members.filter((m) => String(m.userId) !== String(message.senderId));
    if (others.length === 0) return null;
    const readCount = others.filter((m) => (m.lastReadSeq || 0) >= message.seq).length;
    const total = others.length;
    const ratio = readCount / total;
    return {
      readCount,
      total,
      allRead: readCount >= total,
      ratio,
      dashOffset: 37.7 * (1 - ratio)
    };
  }, [isMine, message.seq, message.senderId, isRecalled, isSystem, members]);

  const menuItems = useMemo<GlassMenuItem[]>(() => {
    const items: GlassMenuItem[] = [];
    if (message.msgType === 'AUDIO') {
      items.push({
        key: 'transcribe',
        label: transcriptOpen ? '收起文字' : '转文字',
        icon: <Captions size={14} />,
        onSelect: () => {
          void handleToggleTranscribe();
        }
      });
    }
    items.push(
      {
        key: 'reply',
        label: '引用回复',
        icon: <Reply size={14} />,
        onSelect: () => onReply(message)
      },
      {
        key: 'copy',
        label: '复制内容',
        icon: <Copy size={14} />,
        onSelect: () => onCopy(message)
      }
    );
    if (message.id) {
      const msgId = message.id;
      items.push(
        {
          key: 'pin',
          label: '置顶到公告栏',
          icon: <Pin size={14} />,
          onSelect: () => onPin(msgId)
        },
        {
          key: 'multi',
          label: '多选（转发 / AI 提炼）',
          icon: <CheckSquare size={14} />,
          onSelect: () => onEnterMultiSelect(msgId)
        }
      );
      if (canRecall && message.msgType !== 'CALL_RECORD') {
        items.push({
          key: 'recall',
          label: '撤回消息',
          icon: <Undo2 size={14} />,
          destructive: true,
          separatorBefore: true,
          onSelect: () => onRecall(msgId)
        });
      }
    }
    return items;
  }, [message, canRecall, onReply, onCopy, onPin, onEnterMultiSelect, onRecall, handleToggleTranscribe, transcriptOpen]);

  const handleMarkdownClick = async (ev: MouseEvent<HTMLDivElement>) => {
    const target = ev.target as HTMLElement | null;
    if (!target) return;
    // 拦截 Markdown 内外链点击：在桌面端安全校验并交由系统默认浏览器打开，避免弹出未受保护的 WebView2 窗口
    const anchor = target.closest('a[href]') as HTMLAnchorElement | null;
    if (anchor) {
      const href = anchor.getAttribute('href') || '';
      if (href && /^(https?:|mailto:)/i.test(href)) {
        ev.preventDefault();
        ev.stopPropagation();
        void openExternalResource(href);
      }
      return;
    }
    if (!target.classList.contains('code-copy-btn')) return;
    const codeBlock = target.closest('.code-block');
    const codeEl = codeBlock?.querySelector('pre code');
    const text = codeEl?.textContent || '';
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      const old = target.textContent;
      target.textContent = '已复制';
      window.setTimeout(() => {
        target.textContent = old || '复制';
      }, 1400);
    } catch {
      onCopiedToast('代码复制失败');
    }
  };

  if (isSystem) {
    return (
      <div className="recalled-row" data-msg-seq={message.seq}>
        <span className="recalled-pill system-pill">{message.content}</span>
      </div>
    );
  }

  if (isRecalled) {
    return (
      <div className="recalled-row" data-msg-seq={message.seq}>
        <span className="recalled-pill">{message.content}</span>
      </div>
    );
  }

  if (isReminder) {
    return (
      <div
        className={`reminder-row${highlighted ? ' highlighted' : ''}`}
        data-msg-seq={message.seq}
        data-msg-id={message.id}
      >
        <div className="reminder-card">
          <div className="reminder-head">
            <Bell size={14} />
            <span>群日程定时提醒</span>
            {demoMode ? (
              <span className="tabular" style={{ fontFamily: 'var(--font-mono)', opacity: 0.75 }}>
                #{message.seq}
              </span>
            ) : null}
            <span className="reminder-time tabular">{formatTimeShort(message.createdAt)}</span>
          </div>
          <div className="reminder-body">{message.content}</div>
        </div>
      </div>
    );
  }

  const bubbleContent = (
    <div
      className={`bubble${isMine ? ' bubble-mine' : ''}${isAi ? ' bubble-ai' : ''}${
        message.localStatus === 'failed' ? ' bubble-error' : ''
      }${
        message.msgType === 'IMAGE' || message.msgType === 'VIDEO' ? ' bubble-media' : ''
      }${message.msgType === 'IMAGE' ? ' bubble-image' : ''}${message.msgType === 'FORWARD_BUNDLE' ? ' bubble-bundle' : ''}${
        message.msgType === 'E2EE_TEXT' ? ' bubble-e2ee' : ''
      }${message.msgType === 'CALL_RECORD' ? ' bubble-call' : ''}${
        message.msgType === 'AUDIO' ? ' bubble-audio' : ''
      }${message.msgType === 'FILE' ? ' bubble-file' : ''}`}
      title={formatTimeShort(message.createdAt)}
    >
      {message.msgType === 'FORWARD_BUNDLE' && bundleMeta ? (
        <div
          className="bundle-card"
          onClick={(e) => {
            e.stopPropagation();
            onOpenBundle(bundleMeta);
          }}
        >
          <div className="bundle-card-title">
            <MessageSquareText size={14} />
            <span>{bundleMeta.title}</span>
          </div>
          <div className="bundle-card-lines">
            {bundleMeta.items.slice(0, 4).map((it, idx) => (
              <div key={idx} className="bundle-line">
                <strong>{it.senderNickname}:</strong> {it.content}
              </div>
            ))}
          </div>
          <div className="bundle-card-foot">聊天记录 (共 {bundleMeta.items.length} 条，点击展开)</div>
        </div>
      ) : message.msgType === 'IMAGE' ? (
        <div className="image-wrap">
          <img
            src={resolveAssetUrl(fileMeta?.thumbnailUrl || fileMeta?.url || message.content)}
            alt={fileMeta?.fileName || '图片'}
            className="msg-image"
            loading="lazy"
            decoding="async"
            onClick={(e) => {
              e.stopPropagation();
              onPreviewImage(resolveAssetUrl(fileMeta?.url || message.content));
            }}
          />
          {demoMode && fileMeta?.instantHit ? <div className="media-tag">SHA-256 秒传</div> : null}
        </div>
      ) : message.msgType === 'AUDIO' ? (
        <VoiceMessageBubble
          src={resolveAssetUrl(fileMeta?.url)}
          durationSec={fileMeta?.durationSec}
          seedKey={message.id || message.clientMsgId || fileMeta?.url}
          isMine={isMine}
        />
      ) : message.msgType === 'VIDEO' ? (
        <div className="video-wrap" onClick={(e) => e.stopPropagation()}>
          <video
            controls
            playsInline
            preload="none"
            src={resolveAssetUrl(fileMeta?.url)}
            className="msg-video"
          />
          {fileMeta?.fileName ? (
            <div className="video-caption">
              <span>{fileMeta.fileName}</span>
              {fileMeta.fileSize ? <span className="tabular">{formatFileSize(fileMeta.fileSize)}</span> : null}
            </div>
          ) : null}
        </div>
      ) : message.msgType === 'FILE' ? (
        <FileMessageCard
          fileName={fileMeta?.fileName || message.content}
          fileSize={fileMeta?.fileSize}
          url={fileMeta?.url}
          storageType={fileMeta?.storageType}
          instantHit={fileMeta?.instantHit}
          demoMode={demoMode}
          isMine={isMine}
        />
      ) : message.msgType === 'CALL_RECORD' ? (
        <button
          type="button"
          className={`call-record-chip${isMine ? ' is-mine' : ''}`}
          data-call-status={callRecordMeta?.callStatus || ''}
          data-call-media={callRecordMeta?.mediaType || 'AUDIO'}
          title={
            onRedialCall
              ? `点击再次发起${callRecordMeta?.mediaType === 'VIDEO' ? '视频' : '语音'}通话`
              : undefined
          }
          onClick={(e) => {
            e.stopPropagation();
            onRedialCall?.(callRecordMeta?.mediaType === 'VIDEO' ? 'VIDEO' : 'AUDIO');
          }}
        >
          {!isMine ? (
            <span className="call-record-icon">
              {callRecordMeta?.mediaType === 'VIDEO' ? <Video size={15} /> : <Phone size={15} />}
            </span>
          ) : null}
          <span className="call-record-label tabular">
            {formatCallRecordLabel(callRecordMeta, isMine, message.content)}
          </span>
          {isMine ? (
            <span className="call-record-icon">
              {callRecordMeta?.mediaType === 'VIDEO' ? <Video size={15} /> : <Phone size={15} />}
            </span>
          ) : null}
        </button>
      ) : message.msgType === 'E2EE_TEXT' ? (
        <div className="e2ee-body">
          <span className="e2ee-msg-badge" title="双方设备端到端加密消息，服务端与 AI 均不可见">
            <Lock size={10} /> 端到端加密
          </span>
          <div className="text-body">{message.content}</div>
        </div>
      ) : isAi ? (
        <div
          className="md-body"
          dangerouslySetInnerHTML={{ __html: renderedMarkdown }}
          onClick={handleMarkdownClick}
        />
      ) : (
        <div className="text-body">{message.content}</div>
      )}
    </div>
  );

  return (
    <div
      className={`msg-row${isMine ? ' mine' : ''}${grouped ? ' grouped' : ''}${
        multiSelect ? ' selectable' : ''
      }${selected ? ' selected' : ''}${highlighted ? ' highlighted' : ''}${
        actionsVisible ? ' actions-open' : ''
      }`}
      data-msg-seq={message.seq}
      data-msg-id={message.id}
      onClick={() => {
        if (multiSelect && message.id) {
          onToggleSelect(message.id);
        }
      }}
    >
      {multiSelect && message.id ? (
        <div className="select-col" onClick={(e) => e.stopPropagation()}>
          <GlassCheckbox
            aria-label="勾选该消息"
            checked={selected}
            onCheckedChange={() => onToggleSelect(message.id!)}
          />
        </div>
      ) : null}

      <div className="avatar-col">
        {!grouped ? (
          isMine ? (
            <UserAvatar name={resolvedSenderNickname} src={resolvedAvatar} isAi={isAi} size="sm" />
          ) : (
            <button
              type="button"
              className="avatar-click-btn"
              title={`点击查看 ${resolvedSenderNickname} 的资料名片`}
              onClick={(e) => {
                e.stopPropagation();
                onOpenProfile(message.senderId);
              }}
            >
              <UserAvatar name={resolvedSenderNickname} src={resolvedAvatar} isAi={isAi} size="sm" clickable />
            </button>
          )
        ) : null}
      </div>

      <div className="msg-col">
        {showMetaHeader ? (
          <div className="msg-meta">
            <span className="sender-name">{resolvedSenderNickname}</span>
            {isAi ? <span className="ai-badge">AI</span> : null}
            {demoMode && message.seq > 0 ? (
              <span className="tabular" style={{ fontFamily: 'var(--font-mono)', fontSize: 10.5 }}>
                #{message.seq}
              </span>
            ) : null}
            {message.localStatus === 'sending' ? (
              <span style={{ color: 'var(--accent)' }}>发送中...</span>
            ) : null}
            {message.localStatus === 'aborted' ? (
              <span style={{ color: 'var(--danger)', fontWeight: 600 }}>已中止</span>
            ) : null}
            {message.localStatus === 'failed' ? (
              <span style={{ color: 'var(--danger)', fontWeight: 600 }}>回复失败</span>
            ) : null}
          </div>
        ) : null}

        <div className="bubble-wrap">
          <div
            className="bubble-anchor"
            onMouseEnter={handleAnchorEnter}
            onMouseLeave={handleAnchorLeave}
          >
            {!multiSelect && message.id ? (
              <ContextMenu aria-label="消息操作菜单" items={menuItems}>
                {bubbleContent}
              </ContextMenu>
            ) : (
              bubbleContent
            )}

            {/* 仅在当前悬停/展开菜单的唯一一条消息上按需挂载液态玻璃快捷栏，避免每条历史消息常驻 2 个 SVG 滤镜导致内存暴涨 */}
            {actionsVisible ? (
              <div
                className="hover-actions is-open"
                onClick={(e) => e.stopPropagation()}
              >
                <PearlGlassDock
                  refraction={24}
                  lensRefraction={32}
                  syncKey={actionsVisible}
                  className="react-dock-pill"
                  aria-label="消息快捷操作"
                >
                  {QUICK_REACT_EMOJIS.map((emo) => (
                    <button
                      key={emo}
                      type="button"
                      data-dock-item
                      className="hover-emoji-btn"
                      title={`表态 ${emo}`}
                      onClick={() => onReact(message.id!, emo)}
                    >
                      {emo}
                    </button>
                  ))}
                  <Divider orientation="vertical" style={{ height: 16, alignSelf: 'center', marginInline: 2 }} />
                  <Tooltip content="引用回复">
                    <button
                      type="button"
                      data-dock-item
                      aria-label="引用回复"
                      className="pearl-dock-icon-btn"
                      onClick={() => onReply(message)}
                    >
                      <Reply size={14} />
                    </button>
                  </Tooltip>
                  <GlassMenu
                    open={menuOpen}
                    onOpenChange={handleMenuOpenChange}
                    aria-label="更多消息操作"
                    align={isMine ? 'end' : 'start'}
                    placement="auto"
                    refraction={22}
                    items={menuItems}
                    trigger={
                      <button
                        type="button"
                        data-dock-item
                        aria-label="更多消息操作"
                        className="pearl-dock-icon-btn"
                      >
                        <MoreHorizontal size={15} />
                      </button>
                    }
                  />
                </PearlGlassDock>
              </div>
            ) : null}
          </div>

          {isMine && message.localStatus === 'failed' && message.clientMsgId && onRetryOutbox ? (
            <button
              type="button"
              className="outbox-retry-btn"
              title="发送失败或处于离线发件箱，点击立即重发"
              onClick={(e) => {
                e.stopPropagation();
                onRetryOutbox(message.clientMsgId!);
              }}
            >
              <RefreshCw size={12} />
              <span>重发</span>
            </button>
          ) : isMine && message.localStatus === 'sending' ? (
            <span className="outbox-sending-tag">发送中...</span>
          ) : null}

          {readStats && !multiSelect ? (
            <button
              type="button"
              className={`read-ring-btn${readStats.allRead ? ' all' : ''}`}
              title={
                readStats.allRead
                  ? readStats.total === 1
                    ? '对方已读（点击查看详情）'
                    : `全部已读 ${readStats.readCount}/${readStats.total}`
                  : readStats.total === 1
                    ? '对方未读'
                    : `${readStats.readCount}/${readStats.total} 人已读（点击查看明细）`
              }
              onClick={(e) => {
                e.stopPropagation();
                onOpenReadDetail(message);
              }}
            >
              <svg viewBox="0 0 18 18" width="17" height="17">
                <circle cx="9" cy="9" r="6" className="ring-track" />
                {readStats.readCount > 0 && !readStats.allRead ? (
                  <circle
                    cx="9"
                    cy="9"
                    r="6"
                    className="ring-fill"
                    strokeDasharray={37.7}
                    strokeDashoffset={readStats.dashOffset}
                  />
                ) : null}
                {readStats.allRead ? (
                  <>
                    <circle cx="9" cy="9" r="7" className="ring-done-bg" />
                    <path d="M6.2 9.2 L8.2 11.1 L12 7.2" className="ring-check" />
                  </>
                ) : null}
              </svg>
            </button>
          ) : null}

          {!multiSelect && !showMetaHeader ? (
            <span className="hover-time tabular">{formatTimeShort(message.createdAt)}</span>
          ) : null}
        </div>

        {message.replyToContent || message.replyToThumbnailUrl ? (
          (() => {
            const thumbSrc =
              message.replyToThumbnailUrl && message.replyToContent !== '已撤回一条消息'
                ? resolveAssetUrl(message.replyToThumbnailUrl)
                : '';
            const authorLabel = message.replyToSender || '引用消息';
            if (thumbSrc) {
              return (
                <div
                  role="button"
                  tabIndex={0}
                  className="quote-pill is-image"
                  title="点击定位到被引用的原消息"
                  onClick={(e) => {
                    e.stopPropagation();
                    if (message.replyToMsgId) onJumpToMsgId(message.replyToMsgId);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      e.stopPropagation();
                      if (message.replyToMsgId) onJumpToMsgId(message.replyToMsgId);
                    }
                  }}
                >
                  <span className="quote-pill-author">{authorLabel}:</span>
                  <img
                    src={thumbSrc}
                    alt="引用图片"
                    className="quote-pill-thumb"
                    loading="lazy"
                    decoding="async"
                    title="点击查看大图"
                    onClick={(e) => {
                      e.stopPropagation();
                      onPreviewImage(thumbSrc);
                    }}
                  />
                </div>
              );
            }
            return (
              <button
                type="button"
                className="quote-pill"
                title="点击定位到被引用的原消息"
                onClick={(e) => {
                  e.stopPropagation();
                  if (message.replyToMsgId) onJumpToMsgId(message.replyToMsgId);
                }}
              >
                <span className="quote-pill-text">
                  <span className="quote-pill-author">{authorLabel}:</span>{' '}
                  <span>{message.replyToContent}</span>
                </span>
              </button>
            );
          })()
        ) : null}

        {message.msgType === 'AUDIO' && transcriptOpen ? (
          <div
            className={`voice-transcript-card${isMine ? ' is-mine' : ''}`}
            onClick={(e) => e.stopPropagation()}
          >
            {transcriptLoading ? (
              <div className="voice-transcript-loading">
                <Loader2 size={13} className="spin" />
                <span>正在转文字...</span>
              </div>
            ) : transcriptError ? (
              <div className="voice-transcript-error">
                <span>{transcriptError}</span>
                <button
                  type="button"
                  className="voice-transcript-btn"
                  onClick={() => setTranscriptOpen(false)}
                >
                  收起
                </button>
              </div>
            ) : (
              <>
                <div className="voice-transcript-text">{transcriptText}</div>
                <div className="voice-transcript-foot">
                  <span className="voice-transcript-tag">
                    <Captions size={11} />
                    <span>语音转文字</span>
                  </span>
                  <div className="voice-transcript-actions">
                    <button
                      type="button"
                      className="voice-transcript-btn"
                      onClick={() => {
                        if (!transcriptText) return;
                        void navigator.clipboard?.writeText(transcriptText).then(() => {
                          onCopiedToast('已复制语音文字');
                        });
                      }}
                    >
                      复制
                    </button>
                    <button
                      type="button"
                      className="voice-transcript-btn"
                      onClick={() => setTranscriptOpen(false)}
                    >
                      收起
                    </button>
                  </div>
                </div>
              </>
            )}
          </div>
        ) : null}

        {message.reactions && message.reactions.length > 0 && message.id ? (
          <div className="reaction-bar" onClick={(e) => e.stopPropagation()}>
            {message.reactions.map((g) => (
              <button
                key={g.emoji}
                type="button"
                className={`reaction-pill${g.reactedByMe ? ' mine' : ''}`}
                title={`${g.users.join('、')} 点了 ${g.emoji}`}
                onClick={() => onReact(message.id!, g.emoji)}
              >
                <span>{g.emoji}</span>
                <span className="tabular">{g.count}</span>
              </button>
            ))}
          </div>
        ) : null}
      </div>
    </div>
  );
});
