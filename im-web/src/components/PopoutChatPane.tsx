import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type ClipboardEvent,
  type DragEvent,
  type KeyboardEvent,
  type PointerEvent as ReactPointerEvent
} from 'react';
import {
  ArrowUp,
  Maximize2,
  Minimize2,
  Minus,
  Paperclip,
  Phone,
  Pin,
  Smile,
  Sparkles,
  Upload,
  Users,
  Video,
  X
} from 'lucide-react';
import { GlassButton, Text, Tooltip } from '@ttqtt/liquid-glass-react';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { useChatStore } from '../stores/chat';
import type { ChatMessage, Conversation, ConversationMember } from '../types/im';
import { formatDateDivider } from '../utils/format';
import { MessageItem } from './MessageItem';
import { UserAvatar } from './UserAvatar';
import { VoiceRecorderButton } from './VoiceRecorderButton';

const POPOUT_EMOJIS = [
  '😀', '😂', '🤣', '😅', '😊', '😍', '🥰', '😎',
  '🤔', '😮', '😭', '🥳', '🫡', '👍', '👌', '👏',
  '🙏', '🤝', '💪', '🎉', '🔥', '✨', '❤️', '💯',
  '🚀', '📌', '✅', '❌', '⚡', '💡', '☕', '🧋'
];

const EMPTY_MESSAGES: ChatMessage[] = [];
const EMPTY_MEMBERS: ConversationMember[] = [];

export interface PopoutChatPaneProps {
  convId: string;
  mode: 'web' | 'desktop';
  pinned: boolean;
  maximized?: boolean;
  onTogglePin: () => void;
  onMinimize: () => void;
  onToggleMaximize?: () => void;
  onClose: () => void;
  onHeaderPointerDown?: (e: ReactPointerEvent<HTMLElement>) => void;
  onStartCall?: (conv: Conversation, callType: 'AUDIO' | 'VIDEO') => void;
}

export function PopoutChatPane({
  convId,
  mode,
  pinned,
  maximized = false,
  onTogglePin,
  onMinimize,
  onToggleMaximize,
  onClose,
  onHeaderPointerDown,
  onStartCall
}: PopoutChatPaneProps) {
  const currentUser = useChatStore((s) => s.currentUser);
  const conversations = useChatStore((s) => s.conversations);
  const demoMode = useChatStore((s) => s.demoMode);
  const messages = useChatStore((s) => s.popoutMessagesByConv[convId] || EMPTY_MESSAGES);
  const members = useChatStore((s) => s.popoutMembersByConv[convId] || EMPTY_MEMBERS);
  const hasMore = useChatStore((s) => s.popoutHasMoreByConv[convId] ?? true);

  const loadPopoutThread = useChatStore((s) => s.loadPopoutThread);
  const loadOlderPopoutMessages = useChatStore((s) => s.loadOlderPopoutMessages);
  const sendChatMessage = useChatStore((s) => s.sendChatMessage);
  const sendFileMessage = useChatStore((s) => s.sendFileMessage);
  const sendAudioMessage = useChatStore((s) => s.sendAudioMessage);
  const toggleReaction = useChatStore((s) => s.toggleReaction);
  const recallMessage = useChatStore((s) => s.recallMessage);
  const openProfile = useChatStore((s) => s.openProfile);
  const setLightboxUrl = useChatStore((s) => s.setLightboxUrl);
  const setViewingBundle = useChatStore((s) => s.setViewingBundle);
  const setReadDetailMsg = useChatStore((s) => s.setReadDetailMsg);
  const ackPopoutRead = useChatStore((s) => s.ackPopoutRead);
  const retryOutboxMessage = useChatStore((s) => s.retryOutboxMessage);
  const pushToast = useChatStore((s) => s.pushToast);

  const conv = useMemo(
    () => conversations.find((c) => c.id === convId) || null,
    [conversations, convId]
  );

  const [draft, setDraft] = useState('');
  const [emojiOpen, setEmojiOpen] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [dragFileActive, setDragFileActive] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());

  const scrollRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const atBottomRef = useRef(true);
  const hydratedRef = useRef(false);
  const prevLenRef = useRef(0);
  const prevLastMsgKeyRef = useRef('');
  const dragDepthRef = useRef(0);
  const lastAckedSeqRef = useRef(0);

  const lastMsgKey = useMemo(() => {
    if (messages.length === 0) return '';
    const last = messages[messages.length - 1];
    return last.clientMsgId || last.id || String(last.seq || messages.length);
  }, [messages]);

  useEffect(() => {
    hydratedRef.current = false;
    prevLenRef.current = 0;
    prevLastMsgKeyRef.current = '';
    lastAckedSeqRef.current = 0;
    void loadPopoutThread(convId);
  }, [convId, loadPopoutThread]);

  const maxLoadedSeq = useMemo(
    () => messages.reduce((max, m) => (m.seq > max ? m.seq : max), 0),
    [messages]
  );

  const reportReadIfVisible = useCallback(() => {
    if (!convId || maxLoadedSeq <= 0 || maxLoadedSeq <= lastAckedSeqRef.current) return;
    if (typeof document !== 'undefined' && document.hidden) return;
    lastAckedSeqRef.current = maxLoadedSeq;
    ackPopoutRead(convId, maxLoadedSeq);
  }, [convId, maxLoadedSeq, ackPopoutRead]);

  useEffect(() => {
    reportReadIfVisible();
  }, [reportReadIfVisible]);

  useEffect(() => {
    const handleFocusOrVisible = () => reportReadIfVisible();
    window.addEventListener('focus', handleFocusOrVisible);
    document.addEventListener('visibilitychange', handleFocusOrVisible);
    return () => {
      window.removeEventListener('focus', handleFocusOrVisible);
      document.removeEventListener('visibilitychange', handleFocusOrVisible);
    };
  }, [reportReadIfVisible]);

  const hasRecallableOwnMessage = useMemo(() => {
    if (!currentUser) return false;
    return messages.some(
      (m) =>
        m.id &&
        String(m.senderId) === String(currentUser.id) &&
        m.status !== 2 &&
        m.msgType !== 'REMINDER' &&
        m.msgType !== 'SYSTEM' &&
        nowMs - m.createdAt < 125_000
    );
  }, [currentUser, messages, nowMs]);

  useEffect(() => {
    if (!hasRecallableOwnMessage) return;
    const t = window.setInterval(() => setNowMs(Date.now()), 15_000);
    return () => window.clearInterval(t);
  }, [hasRecallableOwnMessage]);

  useEffect(() => {
    const preventNav = (e: globalThis.DragEvent) => {
      if (e.dataTransfer?.types && Array.from(e.dataTransfer.types).includes('Files')) {
        e.preventDefault();
      }
    };
    const clearDrag = () => {
      dragDepthRef.current = 0;
      setDragFileActive(false);
    };
    window.addEventListener('dragover', preventNav);
    window.addEventListener('drop', preventNav);
    window.addEventListener('drop', clearDrag);
    window.addEventListener('dragend', clearDrag);
    return () => {
      window.removeEventListener('dragover', preventNav);
      window.removeEventListener('drop', preventNav);
      window.removeEventListener('drop', clearDrag);
      window.removeEventListener('dragend', clearDrag);
    };
  }, []);

  // Pre-paint scroll-to-bottom on first hydrate, reconnect sync, & when new messages arrive while pinned to bottom
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    if (!hydratedRef.current && messages.length > 0) {
      hydratedRef.current = true;
      prevLenRef.current = messages.length;
      prevLastMsgKeyRef.current = lastMsgKey;
      el.scrollTop = el.scrollHeight;
      atBottomRef.current = true;
      return;
    }
    const tailChanged = Boolean(lastMsgKey && lastMsgKey !== prevLastMsgKeyRef.current);
    if ((messages.length > prevLenRef.current || tailChanged) && atBottomRef.current) {
      el.scrollTop = el.scrollHeight;
    }
    prevLenRef.current = messages.length;
    prevLastMsgKeyRef.current = lastMsgKey;
  }, [messages.length, lastMsgKey]);

  // Auto-size textarea
  useLayoutEffect(() => {
    const ta = textareaRef.current;
    if (!ta) return;
    ta.style.height = '0px';
    const nextH = Math.max(22, Math.min(96, ta.scrollHeight));
    ta.style.height = `${nextH}px`;
  }, [draft]);

  const handleScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    const dist = el.scrollHeight - el.scrollTop - el.clientHeight;
    atBottomRef.current = dist < 72;
  };

  const handleLoadOlder = async () => {
    if (loadingOlder || !hasMore) return;
    const el = scrollRef.current;
    const prevH = el ? el.scrollHeight : 0;
    setLoadingOlder(true);
    try {
      const added = await loadOlderPopoutMessages(convId);
      if (added > 0 && el) {
        requestAnimationFrame(() => {
          el.scrollTop = el.scrollHeight - prevH;
        });
      }
    } finally {
      setLoadingOlder(false);
    }
  };

  const handleSend = () => {
    const text = draft.trim();
    if (!text) return;
    const ok = sendChatMessage(text, { conversationId: convId });
    if (ok) {
      setDraft('');
      atBottomRef.current = true;
      requestAnimationFrame(() => {
        if (scrollRef.current) scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
        textareaRef.current?.focus({ preventScroll: true });
      });
    }
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      handleSend();
    }
  };

  const handleFileChange = (e: ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (files?.length) {
      Array.from(files).forEach((f) => void sendFileMessage(f, { conversationId: convId }));
    }
    e.target.value = '';
  };

  const handlePaste = (e: ClipboardEvent<HTMLTextAreaElement>) => {
    const items = e.clipboardData?.items;
    if (!items) return;
    const files: File[] = [];
    for (const item of Array.from(items)) {
      if (item.kind === 'file') {
        const f = item.getAsFile();
        if (f) files.push(f);
      }
    }
    if (files.length > 0) {
      e.preventDefault();
      files.forEach((f) => void sendFileMessage(f, { conversationId: convId }));
    }
  };

  const handleDragEnter = (e: DragEvent) => {
    if (!e.dataTransfer?.types || !Array.from(e.dataTransfer.types).includes('Files')) return;
    e.preventDefault();
    dragDepthRef.current++;
    setDragFileActive(true);
  };
  const handleDragLeave = (e: DragEvent) => {
    if (!e.dataTransfer?.types || !Array.from(e.dataTransfer.types).includes('Files')) return;
    e.preventDefault();
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    const nextTarget = e.relatedTarget as Node | null;
    if (dragDepthRef.current === 0 || !nextTarget || !e.currentTarget.contains(nextTarget)) {
      dragDepthRef.current = 0;
      setDragFileActive(false);
    }
  };
  const handleDragOver = (e: DragEvent) => {
    if (!e.dataTransfer?.types || !Array.from(e.dataTransfer.types).includes('Files')) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
    if (!dragFileActive) setDragFileActive(true);
  };
  const handleDrop = (e: DragEvent) => {
    if (!e.dataTransfer?.types || !Array.from(e.dataTransfer.types).includes('Files')) return;
    e.preventDefault();
    e.stopPropagation();
    dragDepthRef.current = 0;
    setDragFileActive(false);

    const files: File[] = [];
    let skippedDirs = 0;
    if (e.dataTransfer.items && e.dataTransfer.items.length > 0) {
      for (const item of Array.from(e.dataTransfer.items)) {
        if (item.kind !== 'file') continue;
        const entry =
          typeof (item as DataTransferItem & { webkitGetAsEntry?: () => { isDirectory?: boolean } | null })
            .webkitGetAsEntry === 'function'
            ? (item as DataTransferItem & { webkitGetAsEntry: () => { isDirectory?: boolean } | null }).webkitGetAsEntry()
            : null;
        if (entry?.isDirectory) {
          skippedDirs++;
          continue;
        }
        const f = item.getAsFile();
        if (f) files.push(f);
      }
    } else if (e.dataTransfer.files?.length) {
      files.push(...Array.from(e.dataTransfer.files));
    }

    if (skippedDirs > 0) {
      pushToast('暂不支持直接拖入文件夹，请压缩或选择文件', 'info');
    }
    if (files.length > 0) {
      files.forEach((f) => void sendFileMessage(f, { conversationId: convId }));
    }
  };

  const insertEmoji = (emo: string) => {
    const el = textareaRef.current;
    const start = el ? el.selectionStart : draft.length;
    const end = el ? el.selectionEnd : draft.length;
    const next = draft.slice(0, start) + emo + draft.slice(end);
    setDraft(next);
    setEmojiOpen(false);
    requestAnimationFrame(() => {
      el?.focus({ preventScroll: true });
      const pos = start + emo.length;
      el?.setSelectionRange(pos, pos);
    });
  };

  const copyMessageContent = useCallback(
    async (msg: ChatMessage) => {
      try {
        await navigator.clipboard.writeText(msg.content);
        pushToast('已复制到剪贴板');
      } catch {
        pushToast('复制失败', 'error');
      }
    },
    [pushToast]
  );

  const canRecallMsg = useCallback(
    (msg: ChatMessage) => {
      if (!currentUser || !msg.id) return false;
      if (String(msg.senderId) !== String(currentUser.id)) return false;
      if (msg.status === 2 || msg.msgType === 'REMINDER' || msg.msgType === 'SYSTEM') return false;
      return nowMs - msg.createdAt < 120_000;
    },
    [currentUser, nowMs]
  );

  const shouldShowDivider = (index: number) => {
    if (index === 0) return true;
    return messages[index].createdAt - messages[index - 1].createdAt > 5 * 60 * 1000;
  };

  const isGroupedMessage = (index: number) => {
    if (index === 0) return false;
    const prev = messages[index - 1];
    const curr = messages[index];
    if (prev.status === 2 || curr.status === 2) return false;
    if (prev.msgType === 'REMINDER' || curr.msgType === 'REMINDER') return false;
    if (prev.msgType === 'SYSTEM' || curr.msgType === 'SYSTEM') return false;
    if (prev.senderId !== curr.senderId) return false;
    return curr.createdAt - prev.createdAt < 2 * 60 * 1000;
  };

  const displayTitle = conv ? conv.groupRemark || conv.title : '独立会话窗口';
  const canSend = draft.trim().length > 0;

  return (
    <div
      className="popout-pane"
      onDragEnter={handleDragEnter}
      onDragLeave={handleDragLeave}
      onDragOver={handleDragOver}
      onDrop={handleDrop}
    >
      {dragFileActive ? (
        <div className="drop-overlay">
          <div className="drop-box">
            <Upload size={28} className="drop-icon" />
            <div>松手直接发送文件到此会话</div>
          </div>
        </div>
      ) : null}

      {/* 顶部栏：左侧头像 + 名称 + 状态；右侧图钉置顶 + 通话 + 窗控并排 */}
      <header
        className="popout-header"
        onMouseDown={(e) => {
          if (mode !== 'desktop') return;
          if (e.button !== 0 || e.detail !== 1) return;
          const target = e.target as HTMLElement | null;
          if (target?.closest('button, input, a, select, [role="button"]')) return;
          onHeaderPointerDown?.(e as unknown as ReactPointerEvent<HTMLElement>);
        }}
        onPointerDown={(e) => {
          if (mode === 'desktop' || e.button !== 0) return;
          const target = e.target as HTMLElement | null;
          if (target?.closest('button, input, a, select, [role="button"]')) return;
          onHeaderPointerDown?.(e);
        }}
        onDoubleClick={(e) => {
          const target = e.target as HTMLElement | null;
          if (target?.closest('button, input, a, select, [role="button"]')) return;
          onToggleMaximize?.();
        }}
      >
        <div className="popout-header-left">
          <UserAvatar
            name={displayTitle}
            src={conv?.type === 1 ? conv.peerAvatar : null}
            isGroup={conv?.type === 2}
            online={conv?.type === 1 && Boolean(conv.peerOnline)}
            size="xs"
          />
          <span className="popout-title" title={displayTitle}>
            {displayTitle}
          </span>
          {conv?.type === 1 ? (
            <span className={`presence-pill${conv.peerOnline ? ' online' : ''}`}>
              <span className="dot" />
              <span>{conv.peerOnline ? '在线' : '离线'}</span>
            </span>
          ) : conv?.type === 2 ? (
            <span className="popout-member-chip tabular">
              <Users size={11} />
              <span>{members.length || conv.memberCount || 2}</span>
            </span>
          ) : null}
        </div>

        <div className="popout-header-right">
          {/* 图钉置顶按钮：按确认放置在右上角与通话/窗控并排 */}
          <Tooltip content={pinned ? '取消窗口置顶' : '窗口置顶'}>
            <button
              type="button"
              className={`popout-icon-btn${pinned ? ' is-pinned' : ''}`}
              aria-label={pinned ? '取消窗口置顶' : '窗口置顶'}
              aria-pressed={pinned}
              onClick={onTogglePin}
            >
              <Pin size={14} />
            </button>
          </Tooltip>

          {conv && conv.type === 1 && conv.peerUserId && onStartCall ? (
            <>
              <Tooltip content="发起语音通话">
                <button
                  type="button"
                  className="popout-icon-btn"
                  aria-label="发起语音通话"
                  onClick={() => onStartCall(conv, 'AUDIO')}
                >
                  <Phone size={14} />
                </button>
              </Tooltip>
              <Tooltip content="发起视频通话">
                <button
                  type="button"
                  className="popout-icon-btn"
                  aria-label="发起视频通话"
                  onClick={() => onStartCall(conv, 'VIDEO')}
                >
                  <Video size={14} />
                </button>
              </Tooltip>
            </>
          ) : null}

          <span className="popout-head-sep" aria-hidden="true" />

          <Tooltip content={mode === 'web' ? '收起为底部小胶囊' : '最小化窗口'}>
            <button
              type="button"
              className="popout-icon-btn"
              aria-label="最小化"
              onClick={onMinimize}
            >
              <Minus size={14} />
            </button>
          </Tooltip>

          {onToggleMaximize ? (
            <Tooltip content={maximized ? '还原窗口大小' : '最大化窗口'}>
              <button
                type="button"
                className="popout-icon-btn"
                aria-label={maximized ? '还原' : '最大化'}
                onClick={onToggleMaximize}
              >
                {maximized ? <Minimize2 size={13} /> : <Maximize2 size={13} />}
              </button>
            </Tooltip>
          ) : null}

          <Tooltip content="关闭独立小窗">
            <button
              type="button"
              className="popout-icon-btn is-close"
              aria-label="关闭窗口"
              onClick={onClose}
            >
              <X size={14} />
            </button>
          </Tooltip>
        </div>
      </header>

      {/* 消息滚动流 */}
      <div className="popout-body">
        <div
          ref={scrollRef}
          className="popout-msg-scroll"
          onScroll={handleScroll}
          onLoadCapture={(e) => {
            if (e.target instanceof HTMLImageElement && atBottomRef.current && scrollRef.current) {
              scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
            }
          }}
        >
          <div className="history-top">
            {hasMore ? (
              <GlassButton
                variant="glass"
                refraction={14}
                className="floating-crystal-pill"
                controlSize="small"
                loading={loadingOlder}
                onClick={() => void handleLoadOlder()}
              >
                查看更多历史消息
              </GlassButton>
            ) : (
              <Text variant="caption1" tone="tertiary" style={{ margin: 0 }}>
                已显示全部消息
              </Text>
            )}
          </div>

          {messages.map((msg, idx) => (
            <div key={msg.clientMsgId || msg.id || `${msg.seq}-${idx}`} className="msg-item-wrap">
              {shouldShowDivider(idx) ? (
                <div className="time-divider">
                  <span>{formatDateDivider(msg.createdAt)}</span>
                </div>
              ) : null}

              <MessageItem
                message={msg}
                isMine={Boolean(currentUser && msg.senderId === currentUser.id)}
                isGroup={conv?.type === 2}
                showMemberNickname={conv?.showMemberNickname !== false}
                demoMode={demoMode}
                grouped={!shouldShowDivider(idx) && isGroupedMessage(idx)}
                members={members}
                multiSelect={false}
                selected={false}
                highlighted={false}
                canRecall={canRecallMsg(msg)}
                onReply={(m) => {
                  setDraft((prev) => (prev ? `${prev} ` : '') + `@${m.senderNickname} `);
                  textareaRef.current?.focus({ preventScroll: true });
                }}
                onReact={(id, emo) => void toggleReaction(id, emo)}
                onCopy={(m) => void copyMessageContent(m)}
                onPin={() => pushToast('请在主窗口管理置顶公告', 'info')}
                onEnterMultiSelect={() => pushToast('请在主窗口使用多选转发', 'info')}
                onRecall={(id) => void recallMessage(id)}
                onToggleSelect={() => {}}
                onOpenReadDetail={setReadDetailMsg}
                onOpenBundle={setViewingBundle}
                onOpenProfile={(uid) => void openProfile(uid)}
                onJumpToMsgId={() => {}}
                onPreviewImage={setLightboxUrl}
                onCopiedToast={(t) => pushToast(t)}
                onRetryOutbox={(cid) => void retryOutboxMessage(cid)}
              />
            </div>
          ))}
        </div>

        {/* 底部渐进穿底柔化遮罩 */}
        <div className="popout-bottom-veil" aria-hidden="true" />

        {/* 紧凑 40px 液态玻璃三岛输入舱（无蓝边） */}
        <footer className="popout-composer-dock">
          <input ref={fileInputRef} type="file" multiple hidden onChange={handleFileChange} />
          <div className="popout-composer-row">
            <VoiceRecorderButton
              variant="orb"
              disabled={!currentUser}
              onSendAudio={(blob, sec, transcript) => sendAudioMessage(blob, sec, transcript, convId)}
              onError={(msg) => pushToast(msg, 'error')}
            />

            <div
              className="popout-glass-pill"
              onClick={(e) => {
                const target = e.target as HTMLElement | null;
                if (!target?.closest('button, textarea')) {
                  textareaRef.current?.focus({ preventScroll: true });
                }
              }}
            >
              <textarea
                ref={textareaRef}
                rows={1}
                className="popout-textarea"
                aria-label={`发给 ${displayTitle}`}
                placeholder={`发给 ${displayTitle}…`}
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                onKeyDown={handleKeyDown}
                onPaste={handlePaste}
              />

              <div className="popout-inline-tools">
                <Popover open={emojiOpen} onOpenChange={setEmojiOpen}>
                  <PopoverTrigger asChild>
                    <button type="button" className="popout-micro-btn" aria-label="选择表情">
                      <Smile size={16} />
                    </button>
                  </PopoverTrigger>
                  <PopoverContent side="top" align="end" sideOffset={10} className="w-auto p-2.5">
                    <div className="mb-1.5 text-[12px] font-semibold text-muted-foreground">常用表情</div>
                    <div className="emoji-grid">
                      {POPOUT_EMOJIS.map((emo) => (
                        <button
                          key={emo}
                          type="button"
                          className="emoji-cell"
                          onClick={() => insertEmoji(emo)}
                        >
                          {emo}
                        </button>
                      ))}
                    </div>
                  </PopoverContent>
                </Popover>

                <Tooltip content="发送图片或文件">
                  <button
                    type="button"
                    className="popout-micro-btn"
                    aria-label="发送图片或文件"
                    onClick={() => fileInputRef.current?.click()}
                  >
                    <Paperclip size={15} />
                  </button>
                </Tooltip>

                <Tooltip content="快速召唤 @AI">
                  <button
                    type="button"
                    className="popout-micro-btn is-ai"
                    aria-label="召唤 AI"
                    onClick={() => {
                      setDraft((prev) => (prev.startsWith('@AI ') ? prev : `@AI ${prev}`));
                      textareaRef.current?.focus({ preventScroll: true });
                    }}
                  >
                    <Sparkles size={14} />
                  </button>
                </Tooltip>
              </div>
            </div>

            <button
              type="button"
              className={`morph-glass-orb morph-send-orb popout-send-orb${canSend ? ' is-ready' : ''}`}
              aria-label="发送消息"
              disabled={!canSend}
              onClick={handleSend}
            >
              <ArrowUp size={17} />
            </button>
          </div>
        </footer>
      </div>
    </div>
  );
}
