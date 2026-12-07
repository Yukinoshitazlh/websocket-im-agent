import { useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { createPortal } from 'react-dom';
import {
  Bell,
  BellOff,
  CheckCheck,
  ExternalLink,
  FileText,
  Loader2,
  MessageSquare,
  MessageSquareDot,
  Pin,
  PinOff,
  Plus,
  Search,
  Trash2,
  Users,
  Wifi,
  WifiOff,
  X
} from 'lucide-react';
import {
  ContextMenu,
  GlassMenuButton,
  MaterialView,
  ScrollEdge,
  type GlassMenuItem
} from '@ttqtt/liquid-glass-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Kbd } from '@/components/ui/kbd';
import { Separator } from '@/components/ui/separator';
import { useChatStore } from '../stores/chat';
import type { Conversation, UserProfile } from '../types/im';
import { formatTimeShort } from '../utils/format';
import { isTauriRuntime } from '../utils/runtime';
import { UserAvatar } from './UserAvatar';

export interface PopoutDropPosition {
  clientX: number;
  clientY: number;
  screenX: number;
  screenY: number;
}

interface SidebarRailProps {
  onOpenGroupModal: () => void;
  onJumpToConversationSeq: (conversationId: string, seq: number) => void;
  onOpenPopout?: (conv: Conversation, pos: PopoutDropPosition) => void;
  searchFocusNonce?: number;
}

type SearchFilterTab = 'all' | 'convs' | 'users' | 'messages' | 'files';

function highlightText(text: string, keyword: string) {
  const kw = keyword.trim();
  if (!kw || !text) return text;
  const lower = text.toLowerCase();
  const idx = lower.indexOf(kw.toLowerCase());
  if (idx < 0) return text;
  return (
    <>
      {text.slice(0, idx)}
      <span className="font-semibold text-primary">{text.slice(idx, idx + kw.length)}</span>
      {text.slice(idx + kw.length)}
    </>
  );
}

export function SidebarRail({
  onOpenGroupModal,
  onJumpToConversationSeq,
  onOpenPopout,
  searchFocusNonce = 0
}: SidebarRailProps) {
  const conversations = useChatStore((s) => s.conversations);
  const activeConvId = useChatStore((s) => s.activeConvId);
  const openPopoutConvIds = useChatStore((s) => s.openPopoutConvIds);
  const drafts = useChatStore((s) => s.drafts);
  const demoMode = useChatStore((s) => s.demoMode);
  const authConfig = useChatStore((s) => s.authConfig);
  const wsState = useChatStore((s) => s.wsState);
  const wsStatusText = useChatStore((s) => s.wsStatusText);
  const wsRttMs = useChatStore((s) => s.wsRttMs);
  const wsUrl = useChatStore((s) => s.wsUrl);
  const manualOffline = useChatStore((s) => s.manualOffline);
  const globalSearchResult = useChatStore((s) => s.globalSearchResult);
  const globalSearchLoading = useChatStore((s) => s.globalSearchLoading);

  const searchUsers = useChatStore((s) => s.searchUsers);
  const globalSearch = useChatStore((s) => s.globalSearch);
  const clearGlobalSearch = useChatStore((s) => s.clearGlobalSearch);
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
  const [searchingUsers, setSearchingUsers] = useState(false);
  const [searchTab, setSearchTab] = useState<SearchFilterTab>('all');
  const [dragState, setDragState] = useState<{ conv: Conversation; ready: boolean; initX: number; initY: number } | null>(null);
  const ghostRef = useRef<HTMLDivElement | null>(null);
  const suppressClickConvRef = useRef<string | null>(null);
  const dragCleanupRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    return () => {
      dragCleanupRef.current?.();
    };
  }, []);

  const handleConvPointerDown = (conv: Conversation, e: ReactPointerEvent<HTMLButtonElement>) => {
    if (!onOpenPopout || e.button !== 0 || e.pointerType === 'touch') return;
    const startX = e.clientX;
    const startY = e.clientY;
    const sidebarEl = scrollRef.current?.closest('.sidebar-pane') as HTMLElement | null;
    const sidebarRect = sidebarEl?.getBoundingClientRect() || null;

    let dragging = false;
    let ready = false;

    const handleMove = (ev: PointerEvent) => {
      const dx = ev.clientX - startX;
      const dy = ev.clientY - startY;
      const dist = Math.hypot(dx, dy);

      if (!dragging) {
        if (dist < 10) return;
        dragging = true;
        document.body.style.userSelect = 'none';
        setDragState({
          conv,
          ready: false,
          initX: Math.round(ev.clientX - 42),
          initY: Math.round(ev.clientY - 26)
        });
      }

      const outsideSidebar = sidebarRect
        ? ev.clientX > sidebarRect.right + 10 || ev.clientX < sidebarRect.left - 10
        : dist >= 84;
      const nextReady = outsideSidebar || dist >= 104;
      if (nextReady !== ready) {
        ready = nextReady;
        setDragState({
          conv,
          ready: nextReady,
          initX: Math.round(ev.clientX - 42),
          initY: Math.round(ev.clientY - 26)
        });
      }

      if (ghostRef.current) {
        ghostRef.current.style.transform = `translate3d(${Math.round(ev.clientX - 42)}px, ${Math.round(ev.clientY - 26)}px, 0)`;
      }
    };

    const cleanup = () => {
      window.removeEventListener('pointermove', handleMove);
      window.removeEventListener('pointerup', handleUp);
      window.removeEventListener('pointercancel', handleCancel);
      document.body.style.userSelect = '';
      dragCleanupRef.current = null;
    };

    const handleUp = (ev: PointerEvent) => {
      cleanup();
      if (dragging) {
        suppressClickConvRef.current = conv.id;
        window.setTimeout(() => {
          if (suppressClickConvRef.current === conv.id) suppressClickConvRef.current = null;
        }, 80);
        setDragState(null);
        if (ready) {
          onOpenPopout(conv, {
            clientX: ev.clientX,
            clientY: ev.clientY,
            screenX: ev.screenX,
            screenY: ev.screenY
          });
        }
      }
    };

    const handleCancel = () => {
      cleanup();
      if (dragging) setDragState(null);
    };

    dragCleanupRef.current?.();
    dragCleanupRef.current = cleanup;
    window.addEventListener('pointermove', handleMove);
    window.addEventListener('pointerup', handleUp);
    window.addEventListener('pointercancel', handleCancel);
  };

  const searchTimerRef = useRef<number | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    return () => {
      if (searchTimerRef.current) window.clearTimeout(searchTimerRef.current);
      clearGlobalSearch();
    };
  }, [clearGlobalSearch]);

  // Ctrl+K / Cmd+K 统一聚焦侧栏融合搜索框
  useEffect(() => {
    if (searchFocusNonce > 0) {
      requestAnimationFrame(() => {
        searchInputRef.current?.focus();
        searchInputRef.current?.select();
      });
    }
  }, [searchFocusNonce]);

  const matchedLocalConvs = useMemo(() => {
    const kw = searchKeyword.trim().toLowerCase();
    if (!kw) return [];
    return conversations.filter(
      (c) =>
        c.title.toLowerCase().includes(kw) ||
        (c.groupRemark || '').toLowerCase().includes(kw) ||
        (c.lastMsgPreview || '').toLowerCase().includes(kw)
    );
  }, [conversations, searchKeyword]);

  // 合并本地会话命中 + 远端全局会话命中（按 ID 去重）
  const mergedConversations = useMemo(() => {
    const map = new Map<string, Conversation>();
    for (const c of matchedLocalConvs) map.set(c.id, c);
    for (const c of globalSearchResult?.conversations || []) {
      if (!map.has(c.id)) map.set(c.id, c);
    }
    return Array.from(map.values());
  }, [matchedLocalConvs, globalSearchResult]);

  // 合并远端用户搜索（支持陌生人加好友）+ 全局搜索联系人（按 ID 去重）
  const mergedUsers = useMemo(() => {
    const map = new Map<string, UserProfile>();
    for (const u of searchHits) map.set(u.id, u);
    for (const u of globalSearchResult?.friends || []) {
      if (!map.has(u.id)) {
        map.set(u.id, { ...u, relationStatus: u.relationStatus || 'FRIEND' });
      }
    }
    return Array.from(map.values());
  }, [searchHits, globalSearchResult]);

  const matchedMessages = globalSearchResult?.messages || [];
  const matchedFiles = globalSearchResult?.files || [];
  const isSearching = searchingUsers || globalSearchLoading;
  const totalHits =
    mergedConversations.length + mergedUsers.length + matchedMessages.length + matchedFiles.length;

  const handleSearchChange = (val: string) => {
    setSearchKeyword(val);
    setSearchTab('all');
    if (searchTimerRef.current) window.clearTimeout(searchTimerRef.current);
    const kw = val.trim();
    if (!kw) {
      setSearchHits([]);
      clearGlobalSearch();
      return;
    }
    searchTimerRef.current = window.setTimeout(async () => {
      setSearchingUsers(true);
      try {
        const [hits] = await Promise.all([
          searchUsers(kw).catch(() => [] as UserProfile[]),
          globalSearch(kw)
        ]);
        setSearchHits(hits);
      } finally {
        setSearchingUsers(false);
      }
    }, 220);
  };

  const clearSearch = () => {
    if (searchTimerRef.current) window.clearTimeout(searchTimerRef.current);
    setSearchKeyword('');
    setSearchHits([]);
    setSearchTab('all');
    clearGlobalSearch();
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

  const handleJumpMessage = (conversationId: string, seq: number) => {
    clearSearch();
    onJumpToConversationSeq(conversationId, seq);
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

  const showConvs = searchTab === 'all' || searchTab === 'convs';
  const showUsers = searchTab === 'all' || searchTab === 'users';
  const showMsgs = searchTab === 'all' || searchTab === 'messages';
  const showFiles = searchTab === 'all' || searchTab === 'files';

  return (
    <MaterialView
      thickness="thin"
      radius={20}
      className="pane-surface sidebar-pane"
      role="complementary"
      aria-label="会话列表"
    >
      {/* 统一搜索入口（集合本地会话、用户搜索、跨会话消息与文件全局检索）+ 发起群聊 */}
      <div className="search-row">
        <div className="flex h-9 min-w-0 flex-1 items-center gap-2 rounded-[10px] border border-sh-border bg-background px-2.5 shadow-[inset_0_1px_2px_hsla(226,41%,7%,0.07)] transition-colors focus-within:border-ring focus-within:outline-2 focus-within:outline-offset-0 focus-within:outline-ring/30">
          {isSearching ? (
            <Loader2 size={14} className="shrink-0 animate-spin text-primary" />
          ) : (
            <Search size={14} className="shrink-0 text-muted-foreground" />
          )}
          <input
            ref={searchInputRef}
            type="text"
            aria-label="全局搜索会话、用户、消息或文件"
            placeholder="搜索会话、用户、消息..."
            value={searchKeyword}
            onChange={(e) => handleSearchChange(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                clearSearch();
                searchInputRef.current?.blur();
              }
            }}
            className="min-w-0 flex-1 border-0 bg-transparent text-[14px] text-foreground placeholder:text-muted-foreground focus:outline-none focus-visible:outline-none"
          />
          {searchKeyword ? (
            <button
              type="button"
              aria-label="清除搜索"
              onClick={clearSearch}
              className="inline-flex size-5 shrink-0 cursor-pointer items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground"
            >
              <X size={13} />
            </button>
          ) : (
            <Kbd className="shrink-0">⌘K</Kbd>
          )}
        </div>

        <Button
          variant="outline"
          size="icon"
          aria-label="新建群聊"
          title="新建群聊"
          onClick={onOpenGroupModal}
          className="shrink-0"
        >
          <Plus size={16} />
        </Button>
      </div>

      {/* 统一聚合搜索结果面板（会话 + 用户/好友 + 历史消息 + 文件） */}
      {searchKeyword.trim() ? (
        <div className="unified-search-panel">
          {totalHits > 0 ? (
            <div className="flex flex-wrap items-center gap-1 border-b border-sh-border px-2.5 py-2">
              {(
                [
                  { id: 'all', label: `全部 ${totalHits}` },
                  mergedConversations.length > 0
                    ? { id: 'convs', label: `会话 ${mergedConversations.length}` }
                    : null,
                  mergedUsers.length > 0 ? { id: 'users', label: `用户 ${mergedUsers.length}` } : null,
                  matchedMessages.length > 0
                    ? { id: 'messages', label: `消息 ${matchedMessages.length}` }
                    : null,
                  matchedFiles.length > 0 ? { id: 'files', label: `文件 ${matchedFiles.length}` } : null
                ].filter(Boolean) as Array<{ id: SearchFilterTab; label: string }>
              ).map((t) => (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setSearchTab(t.id)}
                  className={`tabular cursor-pointer rounded-full px-2.5 py-1 text-[12px] font-semibold transition-colors ${
                    searchTab === t.id
                      ? 'bg-brand-subtle text-brand-subtle-ink'
                      : 'bg-transparent text-muted-foreground hover:bg-secondary hover:text-foreground'
                  }`}
                >
                  {t.label}
                </button>
              ))}
            </div>
          ) : null}

          <div className="flex flex-col gap-2 p-2">
            {isSearching && totalHits === 0 ? (
              <div className="flex items-center justify-center gap-2 py-6 text-[12px] text-muted-foreground">
                <Loader2 size={14} className="animate-spin text-primary" />
                <span>正在跨会话检索联系人、消息与文件...</span>
              </div>
            ) : !isSearching && totalHits === 0 ? (
              <div className="flex flex-col items-center gap-1.5 px-3 py-6 text-center">
                <span className="text-[14px] font-semibold text-foreground">
                  未找到「{searchKeyword.trim()}」相关结果
                </span>
                <span className="text-[12px] text-muted-foreground">
                  端到端私密加密消息不参与服务端索引
                </span>
              </div>
            ) : (
              <>
                {showConvs && mergedConversations.length > 0 ? (
                  <section className="flex flex-col gap-1">
                    <div className="flex items-center justify-between px-2 py-1 text-[12px] font-semibold text-muted-foreground">
                      <span className="inline-flex items-center gap-1.5">
                        <MessageSquare size={12} />
                        <span>会话与群聊</span>
                      </span>
                      <span className="tabular">{mergedConversations.length}</span>
                    </div>
                    {mergedConversations.map((c) => (
                      <button
                        key={`sc-${c.id}`}
                        type="button"
                        onClick={() => void handlePickConversation(c.id)}
                        className="flex w-full cursor-pointer items-center gap-2.5 rounded-[10px] px-2 py-2 text-left transition-colors hover:bg-secondary"
                      >
                        <UserAvatar
                          name={c.groupRemark || c.title}
                          src={c.type === 1 ? c.peerAvatar : null}
                          isGroup={c.type === 2}
                          size="sm"
                        />
                        <div className="min-w-0 flex-1">
                          <div className="truncate text-[14px] font-semibold text-foreground">
                            {highlightText(c.groupRemark || c.title, searchKeyword)}
                          </div>
                          <div className="truncate text-[12px] text-muted-foreground">
                            {c.lastMsgPreview || (c.type === 2 ? '群聊' : '私聊')}
                          </div>
                        </div>
                      </button>
                    ))}
                  </section>
                ) : null}

                {showUsers && mergedUsers.length > 0 ? (
                  <section className="flex flex-col gap-1">
                    {showConvs && mergedConversations.length > 0 ? <Separator className="my-1" /> : null}
                    <div className="flex items-center justify-between px-2 py-1 text-[12px] font-semibold text-muted-foreground">
                      <span className="inline-flex items-center gap-1.5">
                        <Users size={12} />
                        <span>用户与联系人</span>
                      </span>
                      <span className="tabular">{mergedUsers.length}</span>
                    </div>
                    {mergedUsers.map((u) => (
                      <button
                        key={`su-${u.id}`}
                        type="button"
                        onClick={() => void handlePickUser(u)}
                        className="flex w-full cursor-pointer items-center gap-2.5 rounded-[10px] px-2 py-2 text-left transition-colors hover:bg-secondary"
                      >
                        <UserAvatar name={u.nickname} seed={u.username} src={u.avatar} size="sm" />
                        <div className="min-w-0 flex-1">
                          <div className="truncate text-[14px] font-semibold text-foreground">
                            {highlightText(u.nickname, searchKeyword)}
                          </div>
                          <div className="truncate text-[12px] text-muted-foreground">@{u.username}</div>
                        </div>
                        <Badge variant={u.relationStatus === 'FRIEND' ? 'primary' : 'default'}>
                          {relationLabel(u.relationStatus)}
                        </Badge>
                      </button>
                    ))}
                  </section>
                ) : null}

                {showMsgs && matchedMessages.length > 0 ? (
                  <section className="flex flex-col gap-1">
                    {(showConvs && mergedConversations.length > 0) || (showUsers && mergedUsers.length > 0) ? (
                      <Separator className="my-1" />
                    ) : null}
                    <div className="flex items-center justify-between px-2 py-1 text-[12px] font-semibold text-muted-foreground">
                      <span className="inline-flex items-center gap-1.5">
                        <Search size={12} />
                        <span>历史聊天记录</span>
                      </span>
                      <span className="tabular">{matchedMessages.length}</span>
                    </div>
                    {matchedMessages.map((m) => (
                      <button
                        key={`sm-${m.id}`}
                        type="button"
                        onClick={() => handleJumpMessage(m.conversationId, m.seq)}
                        className="flex w-full cursor-pointer items-start gap-2.5 rounded-[10px] px-2 py-2 text-left transition-colors hover:bg-secondary"
                      >
                        <UserAvatar name={m.senderNickname} size="sm" />
                        <div className="min-w-0 flex-1">
                          <div className="flex items-baseline justify-between gap-2">
                            <span className="truncate text-[12px] font-semibold text-foreground">
                              {m.conversationTitle}
                            </span>
                            <span className="tabular shrink-0 text-[12px] text-muted-foreground">
                              {formatTimeShort(m.createdAt)}
                            </span>
                          </div>
                          <div className="mt-0.5 line-clamp-2 text-[12px] text-muted-foreground">
                            {m.senderNickname}: {highlightText(m.content, searchKeyword)}
                          </div>
                        </div>
                      </button>
                    ))}
                  </section>
                ) : null}

                {showFiles && matchedFiles.length > 0 ? (
                  <section className="flex flex-col gap-1">
                    <Separator className="my-1" />
                    <div className="flex items-center justify-between px-2 py-1 text-[12px] font-semibold text-muted-foreground">
                      <span className="inline-flex items-center gap-1.5">
                        <FileText size={12} />
                        <span>文件与媒体</span>
                      </span>
                      <span className="tabular">{matchedFiles.length}</span>
                    </div>
                    {matchedFiles.map((f) => (
                      <button
                        key={`sf-${f.id}`}
                        type="button"
                        onClick={() => handleJumpMessage(f.conversationId, f.seq)}
                        className="flex w-full cursor-pointer items-center gap-2.5 rounded-[10px] px-2 py-2 text-left transition-colors hover:bg-secondary"
                      >
                        <div className="flex size-8 shrink-0 items-center justify-center rounded-[10px] border border-sh-border bg-secondary text-primary">
                          <FileText size={15} />
                        </div>
                        <div className="min-w-0 flex-1">
                          <div className="flex items-baseline justify-between gap-2">
                            <span className="truncate text-[12px] font-semibold text-foreground">
                              {highlightText(f.content, searchKeyword)}
                            </span>
                            <span className="tabular shrink-0 text-[12px] text-muted-foreground">
                              {formatTimeShort(f.createdAt)}
                            </span>
                          </div>
                          <div className="truncate text-[12px] text-muted-foreground">
                            来自「{f.conversationTitle}」· {f.senderNickname}
                          </div>
                        </div>
                      </button>
                    ))}
                  </section>
                ) : null}
              </>
            )}
          </div>
        </div>
      ) : null}

      {/* 面试演练模式 / 断网重连网关控制条 */}
      {demoMode || wsState !== 'connected' ? (
        <div className="mx-2.5 mt-2 rounded-[14px] border border-sh-border bg-card p-2.5">
          <div className="ws-line">
            <span className={`ws-indicator ${wsState}`}>
              {wsState === 'connected' ? <Wifi size={12} /> : <WifiOff size={12} />}
              <span>{wsStatusText}</span>
            </span>
            {demoMode && wsRttMs !== null ? (
              <span className="tabular font-mono text-[12px] text-muted-foreground">RTT {wsRttMs}ms</span>
            ) : null}
          </div>

          {(authConfig.showDemoMode && demoMode) || manualOffline ? (
            <div className="gateway-controls mt-2">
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
              <Button
                variant={manualOffline ? 'default' : 'outline'}
                size="sm"
                onClick={toggleManualOffline}
              >
                {manualOffline ? '恢复联网' : '模拟断网'}
              </Button>
            </div>
          ) : null}
        </div>
      ) : null}

      {/* 会话列表（保留右键 / 长按 ContextMenu） */}
      <div className="conv-scroll-wrap">
        <ScrollEdge targetRef={scrollRef} edge="top" variant="soft" height={20} />
        <ScrollEdge targetRef={scrollRef} edge="bottom" variant="soft" height={20} />
        <div ref={scrollRef} className="conv-scroll">
          {conversations.length === 0 ? (
            <p className="px-4 py-8 text-center text-[12px] text-muted-foreground">
              暂无会话，在上方搜索用户名发起私聊或点 + 建群
            </p>
          ) : (
            <div className="conv-list">
              {conversations.map((conv) => {
                const draftText = getDraftText(conv.id);
                const isActive = conv.id === activeConvId;
                const isPoppedOut = openPopoutConvIds.includes(conv.id);
                const isDraggingThis = dragState?.conv.id === conv.id;
                return (
                  <ContextMenu
                    key={conv.id}
                    aria-label={`${conv.groupRemark || conv.title} 会话操作`}
                    items={buildConvMenuItems(conv)}
                  >
                    <button
                      type="button"
                      className={`conv-item${isActive ? ' active' : ''}${conv.pinned ? ' pinned' : ''}${
                        isDraggingThis ? ' is-drag-source' : ''
                      }`}
                      title="拖出左侧栏可打开独立小窗 · 右键可置顶、免打扰或删除"
                      onPointerDown={(e) => handleConvPointerDown(conv, e)}
                      onClick={() => {
                        if (suppressClickConvRef.current === conv.id) {
                          suppressClickConvRef.current = null;
                          return;
                        }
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
                            {conv.pinned ? <Pin size={12} className="pin-mark" /> : null}
                            <span className="conv-title">{conv.groupRemark || conv.title}</span>
                            {isPoppedOut ? (
                              <span className="conv-popout-tag">
                                {isTauriRuntime() ? '独立窗' : '小窗'}
                              </span>
                            ) : null}
                          </span>
                          <span className="conv-time tabular">{formatTimeShort(conv.lastMsgTime)}</span>
                        </div>
                        <div className="conv-bottom">
                          <span className="conv-preview">
                            {isDraggingThis ? (
                              <span className="text-primary">拖出侧栏松手以独立小窗打开…</span>
                            ) : draftText ? (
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
                            {conv.muted ? (
                              <BellOff size={12} className="mute-icon" aria-label="已开启免打扰" />
                            ) : null}
                            {conv.unreadCount > 0 ? (
                              <Badge
                                variant={conv.muted ? 'countMuted' : 'count'}
                                aria-label={`${conv.unreadCount} 条未读`}
                              >
                                {conv.unreadCount > 99 ? '99+' : conv.unreadCount}
                              </Badge>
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
      {/* 拖拽联系人跟手液态玻璃预览卡（Portal 至 body，纯 transform 1:1 零重渲染跟手） */}
      {dragState && typeof document !== 'undefined'
        ? createPortal(
            <div
              ref={ghostRef}
              className={`drag-popout-ghost${dragState.ready ? ' is-ready' : ''}`}
              style={{ transform: `translate3d(${dragState.initX}px, ${dragState.initY}px, 0)` }}
              aria-hidden="true"
            >
              <div className="drag-popout-ghost-row">
                <UserAvatar
                  name={dragState.conv.groupRemark || dragState.conv.title}
                  src={dragState.conv.type === 1 ? dragState.conv.peerAvatar : null}
                  isGroup={dragState.conv.type === 2}
                  online={dragState.conv.type === 1 && Boolean(dragState.conv.peerOnline)}
                  size="sm"
                />
                <div className="drag-popout-ghost-meta">
                  <strong>{dragState.conv.groupRemark || dragState.conv.title}</strong>
                  <span>{dragState.conv.lastMsgPreview || '独立会话窗口'}</span>
                </div>
              </div>
              <div className="drag-popout-ghost-tip">
                <ExternalLink size={12} />
                <span>
                  {dragState.ready
                    ? isTauriRuntime()
                      ? '松手以独立系统窗口打开'
                      : '松手在此处打开独立小窗'
                    : '继续向外拖出以打开小窗'}
                </span>
              </div>
            </div>,
            document.body
          )
        : null}
    </MaterialView>
  );
}
