import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Bell,
  BellOff,
  CheckCheck,
  MessageSquareDot,
  Pin,
  PinOff,
  Plus,
  Search,
  Trash2,
  Wifi,
  WifiOff
} from 'lucide-react';
import {
  ContextMenu,
  Divider,
  GlassBadge,
  GlassButton,
  GlassIconButton,
  GlassMenuButton,
  List,
  ListRow,
  ListSection,
  MaterialView,
  ScrollEdge,
  SearchField,
  Text,
  Tooltip,
  type GlassMenuItem
} from '@ttqtt/liquid-glass-react';
import { useChatStore } from '../stores/chat';
import type { Conversation, UserProfile } from '../types/im';
import { formatTimeShort } from '../utils/format';
import { UserAvatar } from './UserAvatar';

interface SidebarRailProps {
  onOpenGroupModal: () => void;
  onOpenGlobalSearch?: () => void;
}

export function SidebarRail({ onOpenGroupModal, onOpenGlobalSearch }: SidebarRailProps) {
  const conversations = useChatStore((s) => s.conversations);
  const activeConvId = useChatStore((s) => s.activeConvId);
  const drafts = useChatStore((s) => s.drafts);
  const demoMode = useChatStore((s) => s.demoMode);
  const authConfig = useChatStore((s) => s.authConfig);
  const wsState = useChatStore((s) => s.wsState);
  const wsStatusText = useChatStore((s) => s.wsStatusText);
  const wsRttMs = useChatStore((s) => s.wsRttMs);
  const wsUrl = useChatStore((s) => s.wsUrl);
  const manualOffline = useChatStore((s) => s.manualOffline);

  const searchUsers = useChatStore((s) => s.searchUsers);
  const selectConversation = useChatStore((s) => s.selectConversation);
  const startDirect = useChatStore((s) => s.startDirect);
  const openProfile = useChatStore((s) => s.openProfile);
  const pushToast = useChatStore((s) => s.pushToast);
  const switchGateway = useChatStore((s) => s.switchGateway);
  const toggleManualOffline = useChatStore((s) => s.toggleManualOffline);
  const updateConvPreferences = useChatStore((s) => s.updateConvPreferences);
  const markConvAsReadManual = useChatStore((s) => s.markConvAsReadManual);
  const markConvAsUnreadManual = useChatStore((s) => s.markConvAsUnreadManual);
  const deleteConversationForMe = useChatStore((s) => s.deleteConversationForMe);
  const requestConfirm = useChatStore((s) => s.requestConfirm);

  const [searchKeyword, setSearchKeyword] = useState('');
  const [searchHits, setSearchHits] = useState<UserProfile[]>([]);
  const [searching, setSearching] = useState(false);

  const searchTimerRef = useRef<number | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    return () => {
      if (searchTimerRef.current) window.clearTimeout(searchTimerRef.current);
    };
  }, []);

  const matchedLocalConvs = useMemo(() => {
    const kw = searchKeyword.trim().toLowerCase();
    if (!kw) return [];
    return conversations.filter(
      (c) => c.title.toLowerCase().includes(kw) || (c.groupRemark || '').toLowerCase().includes(kw)
    );
  }, [conversations, searchKeyword]);

  const handleSearchChange = (val: string) => {
    setSearchKeyword(val);
    if (searchTimerRef.current) window.clearTimeout(searchTimerRef.current);
    const kw = val.trim();
    if (!kw) {
      setSearchHits([]);
      return;
    }
    searchTimerRef.current = window.setTimeout(async () => {
      setSearching(true);
      try {
        const hits = await searchUsers(kw);
        setSearchHits(hits);
      } catch {
        setSearchHits([]);
      } finally {
        setSearching(false);
      }
    }, 200);
  };

  const clearSearch = () => {
    setSearchKeyword('');
    setSearchHits([]);
  };

  const handlePickConversation = async (convId: string) => {
    clearSearch();
    await selectConversation(convId);
  };

  const handlePickUser = async (user: UserProfile) => {
    clearSearch();
    if (user.relationStatus === 'FRIEND') {
      try {
        await startDirect(user.id);
      } catch (e: any) {
        pushToast(e.message || '创建私聊失败', 'error');
      }
    } else {
      await openProfile(user.id);
    }
  };

  const handleDeleteChat = async (conv: Conversation) => {
    const displayName = conv.groupRemark || conv.title;
    const ok = await requestConfirm({
      title: `删除「${displayName}」？`,
      message: '删除后将清空该聊天的个人消息记录并从列表移除（不会退出群聊或删除好友）。',
      confirmLabel: '删除聊天',
      destructive: true
    });
    if (!ok) return;
    await deleteConversationForMe(conv.id);
  };

  const getDraftText = (convId: string) => {
    if (convId === activeConvId) return '';
    return drafts[convId] || '';
  };

  const buildConvMenuItems = (conv: Conversation): GlassMenuItem[] => [
    {
      key: 'pin',
      label: conv.pinned ? '取消置顶' : '置顶会话',
      icon: conv.pinned ? <PinOff size={14} /> : <Pin size={14} />,
      onSelect: () => {
        void updateConvPreferences(conv.id, { pinned: !conv.pinned });
      }
    },
    conv.unreadCount > 0
      ? {
          key: 'read',
          label: '标为已读',
          icon: <CheckCheck size={14} />,
          onSelect: () => {
            void markConvAsReadManual(conv.id);
          }
        }
      : {
          key: 'unread',
          label: '标为未读',
          icon: <MessageSquareDot size={14} />,
          onSelect: () => {
            void markConvAsUnreadManual(conv.id);
          }
        },
    {
      key: 'mute',
      label: conv.muted ? '取消免打扰' : '消息免打扰',
      icon: conv.muted ? <Bell size={14} /> : <BellOff size={14} />,
      onSelect: () => {
        void updateConvPreferences(conv.id, { muted: !conv.muted });
      }
    },
    {
      key: 'delete',
      label: '删除该聊天',
      icon: <Trash2 size={14} />,
      destructive: true,
      separatorBefore: true,
      onSelect: () => {
        void handleDeleteChat(conv);
      }
    }
  ];

  const relationLabel = (status?: UserProfile['relationStatus']) => {
    if (status === 'FRIEND') return '好友';
    if (status === 'PENDING_OUT') return '已申请';
    if (status === 'PENDING_IN') return '待通过';
    if (status === 'BLOCKED') return '已拉黑';
    return '加好友';
  };

  return (
    <MaterialView thickness="thin" radius={24} className="pane-surface sidebar-pane" role="complementary" aria-label="会话列表">
      {/* 顶部搜索栏 + 发起群聊 */}
      <div className="search-row">
        <div className="search-field-flex">
          <SearchField
            aria-label="搜索会话或用户"
            placeholder="搜索会话或用户..."
            value={searchKeyword}
            onValueChange={handleSearchChange}
            onKeyDown={(e) => {
              if (e.key === 'Escape') clearSearch();
            }}
          />
        </div>
        {onOpenGlobalSearch ? (
          <Tooltip content="全局聚合搜索（Ctrl+K）">
            <GlassIconButton
              aria-label="全局聚合搜索"
              variant="glass"
              refraction={18}
              className="floating-crystal-pill"
              onClick={onOpenGlobalSearch}
            >
              <Search size={15} />
            </GlassIconButton>
          </Tooltip>
        ) : null}
        <Tooltip content="新建群聊">
          <GlassIconButton
            aria-label="新建群聊"
            variant="glass"
            refraction={18}
            className="floating-crystal-pill"
            onClick={onOpenGroupModal}
          >
            <Plus size={16} />
          </GlassIconButton>
        </Tooltip>
      </div>

      {/* 聚合搜索结果面板（iOS 磨砂浮层卡片：本地会话 + 远端用户） */}
      {searchKeyword.trim() ? (
        <MaterialView thickness="regular" radius={18} className="search-results-sheet">
          <List variant="plain">
            {matchedLocalConvs.length > 0 ? (
              <ListSection header="最近会话">
                {matchedLocalConvs.map((c) => (
                  <ListRow
                    key={`c-${c.id}`}
                    label={c.groupRemark || c.title}
                    secondaryLabel={c.lastMsgPreview || (c.type === 2 ? '群聊' : '私聊')}
                    leading={
                      <UserAvatar
                        name={c.groupRemark || c.title}
                        src={c.type === 1 ? c.peerAvatar : null}
                        isGroup={c.type === 2}
                        size="sm"
                      />
                    }
                    onSelect={() => {
                      void handlePickConversation(c.id);
                    }}
                  />
                ))}
              </ListSection>
            ) : null}

            <ListSection header="用户搜索（好友开聊 / 陌生人加好友）">
              {searching ? (
                <Text variant="footnote" tone="tertiary" style={{ textAlign: 'center', padding: '10px 0', margin: 0 }}>
                  搜索中...
                </Text>
              ) : searchHits.length === 0 ? (
                <Text variant="footnote" tone="tertiary" style={{ textAlign: 'center', padding: '10px 0', margin: 0 }}>
                  未找到其他匹配用户
                </Text>
              ) : (
                searchHits.map((u) => (
                  <ListRow
                    key={`u-${u.id}`}
                    label={u.nickname}
                    secondaryLabel={`@${u.username}`}
                    leading={<UserAvatar name={u.nickname} seed={u.username} src={u.avatar} size="sm" />}
                    accessory={
                      <GlassBadge tone={u.relationStatus === 'FRIEND' ? 'accent' : 'neutral'}>
                        {relationLabel(u.relationStatus)}
                      </GlassBadge>
                    }
                    onSelect={() => {
                      void handlePickUser(u);
                    }}
                  />
                ))
              )}
            </ListSection>
          </List>
        </MaterialView>
      ) : null}

      {/* 面试演练模式 / 断网重连网关控制条 */}
      {demoMode || wsState !== 'connected' ? (
        <MaterialView thickness="ultraThin" radius={16} className="gateway-panel">
          <div className="ws-line">
            <span className={`ws-indicator ${wsState}`}>
              {wsState === 'connected' ? <Wifi size={12} /> : <WifiOff size={12} />}
              <span>{wsStatusText}</span>
            </span>
            {demoMode && wsRttMs !== null ? (
              <Text variant="caption1" tone="tertiary" tabular style={{ margin: 0, fontFamily: 'var(--font-mono)' }}>
                RTT {wsRttMs}ms
              </Text>
            ) : null}
          </div>

          {(authConfig.showDemoMode && demoMode) || manualOffline ? (
            <div className="gateway-controls">
              {authConfig.showDemoMode && demoMode ? (
                <GlassMenuButton
                  kind="popUp"
                  aria-label="选择网关节点"
                  variant="glass"
                  controlSize="small"
                  value={wsUrl}
                  onValueChange={switchGateway}
                  options={[
                    { value: 'ws://127.0.0.1:9001/ws', label: '网关 1 (:9001)' },
                    { value: 'ws://127.0.0.1:9002/ws', label: '网关 2 (:9002)' }
                  ]}
                />
              ) : null}
              <GlassButton
                variant={manualOffline ? 'glassProminent' : 'glass'}
                controlSize="small"
                onClick={toggleManualOffline}
              >
                {manualOffline ? '恢复联网' : '模拟断网'}
              </GlassButton>
            </div>
          ) : null}
        </MaterialView>
      ) : null}

      <Divider />

      {/* 会话列表（右键 / 长按 / Shift+F10 打开 Liquid Glass ContextMenu） */}
      <div className="conv-scroll-wrap">
        <ScrollEdge targetRef={scrollRef} edge="top" variant="soft" height={24} />
        <ScrollEdge targetRef={scrollRef} edge="bottom" variant="soft" height={20} />
        <div ref={scrollRef} className="conv-scroll">
          {conversations.length === 0 ? (
            <Text variant="footnote" tone="tertiary" style={{ textAlign: 'center', padding: '28px 14px', margin: 0 }}>
              暂无会话，在上方搜索用户名发起私聊或点 + 建群
            </Text>
          ) : (
            <div className="conv-list">
              {conversations.map((conv) => {
                const draftText = getDraftText(conv.id);
                const isActive = conv.id === activeConvId;
                return (
                  <ContextMenu
                    key={conv.id}
                    aria-label={`${conv.groupRemark || conv.title} 会话操作`}
                    items={buildConvMenuItems(conv)}
                  >
                    <button
                      type="button"
                      className={`conv-item${isActive ? ' active' : ''}${conv.pinned ? ' pinned' : ''}`}
                      title="右键可置顶、免打扰、标为未读或删除"
                      onClick={() => {
                        void selectConversation(conv.id);
                      }}
                    >
                      <UserAvatar
                        name={conv.groupRemark || conv.title}
                        src={conv.type === 1 ? conv.peerAvatar : null}
                        isGroup={conv.type === 2}
                        online={conv.type === 1 && Boolean(conv.peerOnline)}
                        size="md"
                      />
                      <div className="conv-body">
                        <div className="conv-top">
                          <span className="conv-title-wrap">
                            {conv.pinned ? <Pin size={11} className="pin-mark" /> : null}
                            <span className="conv-title">{conv.groupRemark || conv.title}</span>
                          </span>
                          <span className="conv-time tabular">{formatTimeShort(conv.lastMsgTime)}</span>
                        </div>
                        <div className="conv-bottom">
                          <span className="conv-preview">
                            {draftText ? (
                              <>
                                <span className="alert-prefix">[草稿]</span> {draftText}
                              </>
                            ) : conv.mentionSeq && conv.id !== activeConvId ? (
                              <>
                                <span className="alert-prefix">[有人@我]</span>{' '}
                                {conv.lastMsgPreview || '提到了你'}
                              </>
                            ) : (
                              conv.lastMsgPreview || '暂无消息'
                            )}
                          </span>
                          <span className="conv-badges">
                            {conv.muted ? <BellOff size={12} className="mute-icon" aria-label="已开启免打扰" /> : null}
                            {conv.unreadCount > 0 ? (
                              <GlassBadge
                                count={conv.unreadCount}
                                max={99}
                                tone={conv.muted ? 'neutral' : 'notification'}
                                aria-label={`${conv.unreadCount} 条未读`}
                              />
                            ) : null}
                          </span>
                        </div>
                      </div>
                    </button>
                  </ContextMenu>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </MaterialView>
  );
}
