import { useEffect, useState, type RefObject } from 'react';
import { ArrowLeft, AtSign, MoreHorizontal, Pin, Sparkles, Users, X } from 'lucide-react';
import { Banner, GlassBadge, GlassIconButton, Tooltip } from '@ttqtt/liquid-glass-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import type { UnreadDigestState } from '../stores/chat';
import type { Conversation, ConversationMember, PinnedMessage } from '../types/im';
import { toggleMaximizeDesktopWindow } from '../utils/runtime';
import type { DrawerTab } from './InspectorDrawer';
import { StealthHeaderBanner } from './StealthHeaderBanner';
import { UserAvatar } from './UserAvatar';
import { WindowControls } from './WindowControls';

export interface ChatStageHeaderProps {
  topOverlayRef: RefObject<HTMLDivElement | null>;
  activeConversation: Conversation;
  activeConvId: string | null;
  activeMembers: ConversationMember[];
  activePins: PinnedMessage[];
  latestPin: PinnedMessage | null;
  typingHint: string;
  syncNotice: string;
  demoMode: boolean;
  isStealthNow: boolean;
  hasUnreadForStealth: boolean;
  showInspector: boolean;
  isDesktop: boolean;
  windowControlsOnChatHeader: boolean;
  unreadDigestBanner: UnreadDigestState | null;
  mentionJumpSeq: number | null;
  summarizing: boolean;
  onBackMobile: () => void;
  onOpenProfile: (userId: string) => void;
  onToggleDrawerTab: (tab: DrawerTab) => void;
  onMarkReadManual: (convId: string) => void;
  onOpenPresenceModal: () => void;
  onJumpToSeq: (seq: number) => void;
  onUnpinMessage: (msgId: string) => void;
  onSummarizeUnread: (afterSeq: number) => void;
  onDismissUnreadDigest: () => void;
}

export function ChatStageHeader({
  topOverlayRef,
  activeConversation,
  activeConvId,
  activeMembers,
  activePins,
  latestPin,
  typingHint,
  syncNotice,
  demoMode,
  isStealthNow,
  hasUnreadForStealth,
  showInspector,
  isDesktop,
  windowControlsOnChatHeader,
  unreadDigestBanner,
  mentionJumpSeq,
  summarizing,
  onBackMobile,
  onOpenProfile,
  onToggleDrawerTab,
  onMarkReadManual,
  onOpenPresenceModal,
  onJumpToSeq,
  onUnpinMessage,
  onSummarizeUnread,
  onDismissUnreadDigest
}: ChatStageHeaderProps) {
  const [pinsOpen, setPinsOpen] = useState(false);

  useEffect(() => {
    setPinsOpen(false);
  }, [activeConvId]);

  return (
    <div className="chat-top-overlay">
      <div ref={topOverlayRef} className="chat-top-overlay-content">
        <header
          className="chat-header"
          data-tauri-drag-region
          onDoubleClick={() => void toggleMaximizeDesktopWindow()}
        >
          <div
            key={activeConversation.id}
            className="header-left chat-header-enter"
            data-tauri-drag-region
          >
            <span className="mobile-back-btn" onDoubleClick={(e) => e.stopPropagation()}>
              <GlassIconButton
                aria-label="返回会话列表"
                variant="glass"
                controlSize="small"
                onClick={onBackMobile}
              >
                <ArrowLeft size={18} />
              </GlassIconButton>
            </span>

            {activeConversation.type === 1 && activeConversation.peerUserId ? (
              <button
                type="button"
                className="peer-title-btn"
                title="点击查看对方资料名片"
                onDoubleClick={(e) => e.stopPropagation()}
                onClick={() => onOpenProfile(activeConversation.peerUserId!)}
              >
                <UserAvatar
                  name={activeConversation.title}
                  src={activeConversation.peerAvatar}
                  online={Boolean(activeConversation.peerOnline)}
                  size="xs"
                  clickable
                />
                <span className="conv-heading">{activeConversation.title}</span>
              </button>
            ) : (
              <div className="inline-flex items-center gap-2.5" data-tauri-drag-region>
                <UserAvatar
                  name={activeConversation.groupRemark || activeConversation.title}
                  isGroup
                  size="xs"
                />
                <h2 className="conv-heading">
                  {activeConversation.groupRemark || activeConversation.title}
                </h2>
              </div>
            )}

            {activeConversation.type === 1 ? (
              <span className={`presence-pill${activeConversation.peerOnline ? ' online' : ''}`}>
                <span className="dot" />
                <span>{activeConversation.peerOnline ? '在线' : '离线'}</span>
              </span>
            ) : (
              <button
                type="button"
                className="sc-group-count-pill"
                title="查看群成员与群聊信息"
                onDoubleClick={(e) => e.stopPropagation()}
                onClick={() => onToggleDrawerTab('info')}
              >
                <Users size={13} />
                <span>{activeMembers.length || activeConversation.memberCount || 2}</span>
              </button>
            )}

            {activeConversation.type === 1 && activeConversation.peerStatusText ? (
              <span className="peer-status-pill">
                {activeConversation.peerStatusEmoji} {activeConversation.peerStatusText}
              </span>
            ) : null}

            {typingHint ? (
              <span className="typing-pill">
                <span className="typing-dots">
                  <i />
                  <i />
                  <i />
                </span>
                <span>{typingHint}</span>
              </span>
            ) : null}
          </div>

          <div className="header-right" onDoubleClick={(e) => e.stopPropagation()}>
            <StealthHeaderBanner
              visible={isStealthNow}
              hasUnread={hasUnreadForStealth}
              onMarkRead={() => onMarkReadManual(activeConversation.id)}
              onAdjustStealth={onOpenPresenceModal}
            />

            {syncNotice && (demoMode || syncNotice.includes('补齐')) ? (
              <GlassBadge tone="neutral">{syncNotice}</GlassBadge>
            ) : null}

            <Tooltip content={activeConversation.type === 2 ? '群聊信息' : '聊天信息'}>
              <button
                type="button"
                className={`sc-hdr-icon-btn${showInspector ? ' is-active' : ''}`}
                aria-label={activeConversation.type === 2 ? '群聊信息' : '聊天信息'}
                aria-pressed={showInspector}
                onClick={() => onToggleDrawerTab('info')}
              >
                <MoreHorizontal size={17} />
              </button>
            </Tooltip>

            {isDesktop && windowControlsOnChatHeader ? (
              <>
                <span className="sc-hdr-divider" />
                <WindowControls />
              </>
            ) : null}
          </div>
        </header>

        {/* 飞书式群置顶公告栏 */}
        {latestPin ? (
          <div className="pin-banner">
            <button
              type="button"
              className="pin-main"
              onClick={() => {
                setPinsOpen(false);
                onJumpToSeq(latestPin.seq);
              }}
            >
              <Pin size={13} style={{ color: 'var(--accent)', flexShrink: 0 }} />
              <Badge variant="primary">置顶</Badge>
              <strong style={{ flexShrink: 0, fontSize: 12, fontWeight: 600 }}>
                {latestPin.senderNickname}:
              </strong>
              <span className="pin-text">{latestPin.preview}</span>
            </button>

            <div className="pin-actions">
              {activePins.length > 1 ? (
                <Popover open={pinsOpen} onOpenChange={setPinsOpen}>
                  <PopoverTrigger asChild>
                    <Button variant="outline" size="sm">
                      全部 {activePins.length} 条
                    </Button>
                  </PopoverTrigger>
                  <PopoverContent align="end" className="w-[300px] p-2">
                    <div className="px-2 py-1 text-[12px] font-semibold text-muted-foreground">
                      全部 {activePins.length} 条置顶消息
                    </div>
                    <div className="mt-1 flex max-h-[260px] flex-col gap-1 overflow-y-auto">
                      {activePins.map((p) => (
                        <div
                          key={p.msgId}
                          className="flex items-center gap-2 rounded-[10px] px-2 py-1.5 transition-colors hover:bg-secondary"
                        >
                          <button
                            type="button"
                            className="min-w-0 flex-1 cursor-pointer text-left"
                            onClick={() => {
                              setPinsOpen(false);
                              onJumpToSeq(p.seq);
                            }}
                          >
                            <div className="truncate text-[12px] font-semibold text-foreground">
                              {p.senderNickname}
                            </div>
                            <div className="truncate text-[12px] text-muted-foreground">{p.preview}</div>
                          </button>
                          <Button
                            variant="ghost"
                            size="iconSm"
                            aria-label="取消置顶"
                            onClick={() => onUnpinMessage(p.msgId)}
                          >
                            <X size={13} />
                          </Button>
                        </div>
                      ))}
                    </div>
                  </PopoverContent>
                </Popover>
              ) : null}

              <Tooltip content="取消置顶">
                <Button
                  variant="ghost"
                  size="iconSm"
                  aria-label="取消置顶"
                  onClick={() => onUnpinMessage(latestPin.msgId)}
                >
                  <X size={13} />
                </Button>
              </Tooltip>
            </div>
          </div>
        ) : null}

        {/* 悬浮提醒横幅区（AI 未读省流 / @我定位） */}
        {(unreadDigestBanner && unreadDigestBanner.conversationId === activeConvId) || mentionJumpSeq ? (
          <div className="stage-banners">
            {unreadDigestBanner && unreadDigestBanner.conversationId === activeConvId ? (
              <Banner
                title={`有 ${unreadDigestBanner.count} 条未读消息`}
                message="让 AI 3 秒帮你省流总结重点"
                icon={<Sparkles size={15} />}
                tone="success"
                action={{
                  label: summarizing ? '提炼中...' : '一键省流',
                  onSelect: () => onSummarizeUnread(unreadDigestBanner.afterSeq)
                }}
                onDismiss={onDismissUnreadDigest}
              />
            ) : null}

            {mentionJumpSeq ? (
              <Banner
                title="有人 @ 了你"
                icon={<AtSign size={15} />}
                tone="warning"
                action={{
                  label: '定位原消息',
                  onSelect: () => onJumpToSeq(mentionJumpSeq)
                }}
              />
            ) : null}
          </div>
        ) : null}
      </div>
      {/* 顶部渐进式柔化模糊过渡裙边 */}
      <div className="chat-top-veil" aria-hidden="true" />
    </div>
  );
}
