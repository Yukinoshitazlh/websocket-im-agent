import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Bell,
  CheckSquare,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Clock,
  Crown,
  LogOut,
  Minus,
  PanelRightClose,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  X
} from 'lucide-react';
import { MaterialView, Tooltip } from '@ttqtt/liquid-glass-react';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Separator } from '@/components/ui/separator';
import { Switch } from '@/components/ui/switch';
import { selectActiveConversation, useChatStore } from '../stores/chat';
import type { ChatMessage, ConversationMember, UserProfile } from '../types/im';
import { formatIsoDateTime, formatTimeShort } from '../utils/format';
import { isTauriRuntime, toggleMaximizeDesktopWindow } from '../utils/runtime';
import { UserAvatar } from './UserAvatar';
import { WindowControls } from './WindowControls';

export type DrawerTab = 'metrics' | 'info' | 'search';
type InfoSubView = 'main' | 'invite' | 'announcement' | 'joinRequests' | 'search';
type SearchFilterKind = 'all' | 'image' | 'file' | 'link';

interface InspectorDrawerProps {
  requestedTab?: DrawerTab;
  requestNonce?: number;
  onJumpToSeq: (seq: number) => void;
  onOpenGroupModal?: () => void;
  onEnterMultiSelect: () => void;
  onClose: () => void;
}

const MEMBER_COLLAPSE_LIMIT = 14;

function highlightKeyword(text: string, kw: string) {
  const q = kw.trim();
  if (!q || !text) return text;
  const idx = text.toLowerCase().indexOf(q.toLowerCase());
  if (idx < 0) return text;
  return (
    <>
      {text.slice(0, idx)}
      <mark className="sc-search-mark">{text.slice(idx, idx + q.length)}</mark>
      {text.slice(idx + q.length)}
    </>
  );
}

function matchesSearchKind(m: ChatMessage, kind: SearchFilterKind): boolean {
  if (kind === 'all') return true;
  if (kind === 'image') return m.msgType === 'IMAGE';
  if (kind === 'file') return m.msgType === 'FILE' || m.msgType === 'AUDIO' || m.msgType === 'VIDEO';
  if (kind === 'link') return /https?:\/\/\S+/i.test(m.content || '');
  return true;
}

export function InspectorDrawer({
  requestedTab,
  requestNonce = 0,
  onJumpToSeq,
  onEnterMultiSelect,
  onClose
}: InspectorDrawerProps) {
  const activeConversation = useChatStore(selectActiveConversation);
  const activeConvId = useChatStore((s) => s.activeConvId);
  const activeMembers = useChatStore((s) => s.activeMembers);
  const activeJoinRequests = useChatStore((s) => s.activeJoinRequests);
  const currentUser = useChatStore((s) => s.currentUser);
  const demoMode = useChatStore((s) => s.demoMode);
  const metrics = useChatStore((s) => s.metrics);
  const searchResults = useChatStore((s) => s.searchResults);
  const searchLoading = useChatStore((s) => s.searchLoading);

  const loadAgentMetrics = useChatStore((s) => s.loadAgentMetrics);
  const loadActiveJoinRequests = useChatStore((s) => s.loadActiveJoinRequests);
  const searchConversationHistory = useChatStore((s) => s.searchConversationHistory);
  const renameGroup = useChatStore((s) => s.renameGroup);
  const updateConvPreferences = useChatStore((s) => s.updateConvPreferences);
  const updateGroupAnnouncement = useChatStore((s) => s.updateGroupAnnouncement);
  const updateGroupSettings = useChatStore((s) => s.updateGroupSettings);
  const loadFriends = useChatStore((s) => s.loadFriends);
  const inviteGroupMembers = useChatStore((s) => s.inviteGroupMembers);
  const kickGroupMember = useChatStore((s) => s.kickGroupMember);
  const approveJoinRequest = useChatStore((s) => s.approveJoinRequest);
  const rejectJoinRequest = useChatStore((s) => s.rejectJoinRequest);
  const leaveGroup = useChatStore((s) => s.leaveGroup);
  const deleteConversationForMe = useChatStore((s) => s.deleteConversationForMe);
  const openProfile = useChatStore((s) => s.openProfile);
  const pushToast = useChatStore((s) => s.pushToast);
  const requestConfirm = useChatStore((s) => s.requestConfirm);

  const isDesktop = isTauriRuntime();
  const isGroup = activeConversation?.type === 2;

  const availableTabs = useMemo<DrawerTab[]>(() => {
    const tabs: DrawerTab[] = [];
    if (demoMode) tabs.push('metrics');
    tabs.push('info');
    return tabs;
  }, [demoMode]);

  const [activeTab, setActiveTab] = useState<DrawerTab>(() => {
    if (requestedTab && availableTabs.includes(requestedTab)) return requestedTab;
    return availableTabs[0];
  });
  const [infoSubView, setInfoSubView] = useState<InfoSubView>('main');

  const [keyword, setKeyword] = useState('');
  const [searchKind, setSearchKind] = useState<SearchFilterKind>('all');
  const [memberSearchOpen, setMemberSearchOpen] = useState(false);
  const [memberSearch, setMemberSearch] = useState('');
  const [membersExpanded, setMembersExpanded] = useState(false);
  const [removeMode, setRemoveMode] = useState(false);

  const [editingField, setEditingField] = useState<'title' | 'remark' | 'groupNickname' | null>(null);
  const [fieldDraft, setFieldDraft] = useState('');
  const [savingField, setSavingField] = useState(false);
  const fieldInputRef = useRef<HTMLInputElement | null>(null);

  const [announcementDraft, setAnnouncementDraft] = useState('');
  const [savingAnnouncement, setSavingAnnouncement] = useState(false);

  const [inviteKeyword, setInviteKeyword] = useState('');
  const [inviteFriends, setInviteFriends] = useState<UserProfile[]>([]);
  const [selectedInviteIds, setSelectedInviteIds] = useState<string[]>([]);
  const [loadingFriends, setLoadingFriends] = useState(false);
  const [submittingInvite, setSubmittingInvite] = useState(false);

  const [togglingKey, setTogglingKey] = useState<string | null>(null);

  const selfMember = useMemo(
    () => activeMembers.find((m) => String(m.userId) === String(currentUser?.id)),
    [activeMembers, currentUser?.id]
  );
  const myRole = selfMember?.role ?? 1;
  const isAdminOrOwner = myRole >= 2;

  const removableMembers = useMemo(() => {
    if (!isAdminOrOwner || !currentUser) return [];
    return activeMembers.filter(
      (m) => String(m.userId) !== String(currentUser.id) && (m.role ?? 1) < myRole
    );
  }, [isAdminOrOwner, currentUser, activeMembers, myRole]);

  const filteredMembers = useMemo(() => {
    const q = memberSearch.trim().toLowerCase();
    if (!q) return activeMembers;
    return activeMembers.filter(
      (m) =>
        (m.groupNickname || '').toLowerCase().includes(q) ||
        (m.nickname || '').toLowerCase().includes(q) ||
        (m.username || '').toLowerCase().includes(q)
    );
  }, [activeMembers, memberSearch]);

  const displayedMembers = useMemo(() => {
    if (memberSearch.trim() || membersExpanded) return filteredMembers;
    return filteredMembers.slice(0, MEMBER_COLLAPSE_LIMIT);
  }, [filteredMembers, memberSearch, membersExpanded]);

  const hasHiddenMembers = !memberSearch.trim() && filteredMembers.length > MEMBER_COLLAPSE_LIMIT;

  const filteredInviteCandidates = useMemo(() => {
    const existingIds = new Set(activeMembers.map((m) => String(m.userId)));
    const q = inviteKeyword.trim().toLowerCase();
    return inviteFriends.filter((u) => {
      if (existingIds.has(String(u.id))) return false;
      if (!q) return true;
      return (
        u.nickname.toLowerCase().includes(q) ||
        u.username.toLowerCase().includes(q) ||
        (u.email || '').toLowerCase().includes(q)
      );
    });
  }, [activeMembers, inviteFriends, inviteKeyword]);

  const filteredSearchResults = useMemo(
    () => searchResults.filter((m) => matchesSearchKind(m, searchKind)),
    [searchResults, searchKind]
  );

  const showMemberNicknameOn = activeConversation?.showMemberNickname !== false;

  useEffect(() => {
    if (!requestedTab) return;
    if (requestedTab === 'search') {
      setActiveTab('info');
      setInfoSubView('search');
      return;
    }
    if (availableTabs.includes(requestedTab)) {
      setActiveTab(requestedTab);
      if (requestedTab === 'info') setInfoSubView('main');
    } else {
      setActiveTab(availableTabs[0]);
    }
  }, [requestedTab, requestNonce, availableTabs]);

  useEffect(() => {
    if (!availableTabs.includes(activeTab)) {
      setActiveTab(availableTabs[0]);
    }
  }, [availableTabs, activeTab]);

  useEffect(() => {
    setInfoSubView('main');
    setMemberSearchOpen(false);
    setMemberSearch('');
    setMembersExpanded(false);
    setRemoveMode(false);
    setEditingField(null);
    setKeyword('');
    setSearchKind('all');
    if (activeConvId && isGroup && isAdminOrOwner) {
      void loadActiveJoinRequests(activeConvId);
    }
  }, [activeConvId, isGroup, isAdminOrOwner, loadActiveJoinRequests]);

  useEffect(() => {
    if (editingField) {
      requestAnimationFrame(() => {
        fieldInputRef.current?.focus();
        fieldInputRef.current?.select();
      });
    }
  }, [editingField]);

  const displayMemberName = (m: ConversationMember) =>
    (m.groupNickname && m.groupNickname.trim()) || m.nickname;

  const canRemoveMember = (m: ConversationMember) =>
    Boolean(isAdminOrOwner && currentUser && String(m.userId) !== String(currentUser.id) && (m.role ?? 1) < myRole);

  const startEditField = (field: 'title' | 'remark' | 'groupNickname') => {
    if (!activeConversation) return;
    setEditingField(field);
    if (field === 'title') setFieldDraft(activeConversation.title || '');
    else if (field === 'remark') setFieldDraft(activeConversation.groupRemark || '');
    else setFieldDraft(activeConversation.myGroupNickname || '');
  };

  const cancelEditField = () => {
    setEditingField(null);
    setFieldDraft('');
  };

  const commitEditField = async () => {
    if (!activeConversation || !editingField || savingField) return;
    const val = fieldDraft.trim();
    if (editingField === 'title' && (!val || val === activeConversation.title)) {
      cancelEditField();
      return;
    }
    if (editingField === 'remark' && val === (activeConversation.groupRemark || '')) {
      cancelEditField();
      return;
    }
    if (editingField === 'groupNickname' && val === (activeConversation.myGroupNickname || '')) {
      cancelEditField();
      return;
    }
    setSavingField(true);
    try {
      if (editingField === 'title') {
        await renameGroup(activeConversation.id, val);
      } else if (editingField === 'remark') {
        await updateConvPreferences(activeConversation.id, { groupRemark: val });
      } else {
        await updateConvPreferences(activeConversation.id, { groupNickname: val });
      }
      setEditingField(null);
    } catch (e: any) {
      pushToast(e.message || '保存失败', 'error');
    } finally {
      setSavingField(false);
    }
  };

  const openAnnouncementView = () => {
    setAnnouncementDraft(activeConversation?.announcement || '');
    setInfoSubView('announcement');
  };

  const handleSaveAnnouncement = async (clear = false) => {
    if (!activeConvId || savingAnnouncement) return;
    const content = clear ? '' : announcementDraft.trim();
    if (!clear && !content) {
      pushToast('请输入群公告内容，或点击清空公告', 'error');
      return;
    }
    if (clear) {
      const ok = await requestConfirm({
        title: '清空群公告？',
        message: '清空后当前群公告将不再显示。',
        confirmLabel: '清空公告',
        destructive: true
      });
      if (!ok) return;
    }
    setSavingAnnouncement(true);
    try {
      await updateGroupAnnouncement(activeConvId, content);
      setAnnouncementDraft(content);
      setInfoSubView('main');
    } catch (e: any) {
      pushToast(e.message || '发布群公告失败', 'error');
    } finally {
      setSavingAnnouncement(false);
    }
  };

  const openInviteView = async () => {
    setRemoveMode(false);
    setInviteKeyword('');
    setSelectedInviteIds([]);
    setInfoSubView('invite');
    setLoadingFriends(true);
    try {
      setInviteFriends(await loadFriends(''));
    } catch {
      setInviteFriends([]);
    } finally {
      setLoadingFriends(false);
    }
  };

  const toggleInviteSelect = (uid: string) => {
    setSelectedInviteIds((prev) =>
      prev.includes(uid) ? prev.filter((id) => id !== uid) : [...prev, uid]
    );
  };

  const submitInvites = async () => {
    if (!activeConvId || selectedInviteIds.length === 0 || submittingInvite) return;
    setSubmittingInvite(true);
    try {
      await inviteGroupMembers(activeConvId, selectedInviteIds);
      setSelectedInviteIds([]);
      setInfoSubView('main');
    } catch (e: any) {
      pushToast(e.message || '邀请成员失败', 'error');
    } finally {
      setSubmittingInvite(false);
    }
  };

  const handleKick = async (uid: string, nick: string) => {
    if (!activeConvId) return;
    const ok = await requestConfirm({
      title: `移出「${nick}」？`,
      message: '移出后该成员将不再接收本群消息。',
      confirmLabel: '移出群聊',
      destructive: true
    });
    if (!ok) return;
    try {
      await kickGroupMember(activeConvId, uid);
      if (removableMembers.length <= 1) setRemoveMode(false);
    } catch (e: any) {
      pushToast(e.message || '移出失败', 'error');
    }
  };

  const handleMemberTileClick = (m: ConversationMember) => {
    if (removeMode) {
      if (canRemoveMember(m)) {
        void handleKick(m.userId, displayMemberName(m));
      }
      return;
    }
    void openProfile(m.userId);
  };

  const handleReviewJoin = async (requestId: string, approve: boolean) => {
    if (!activeConvId) return;
    try {
      if (approve) await approveJoinRequest(activeConvId, requestId);
      else await rejectJoinRequest(activeConvId, requestId);
    } catch (e: any) {
      pushToast(e.message || '处理入群申请失败', 'error');
    }
  };

  const toggleJoinApproval = async (nextVal: boolean) => {
    if (!activeConversation || togglingKey) return;
    if (!isAdminOrOwner) {
      pushToast('仅群主或群管理员可修改此设置', 'info');
      return;
    }
    setTogglingKey('joinApproval');
    try {
      await updateGroupSettings(activeConversation.id, { joinApprovalRequired: nextVal });
    } catch (e: any) {
      pushToast(e.message || '更新群设置失败', 'error');
    } finally {
      setTogglingKey(null);
    }
  };

  const togglePref = async (key: 'muted' | 'pinned' | 'showMemberNickname', nextVal: boolean) => {
    if (!activeConversation || togglingKey) return;
    setTogglingKey(key);
    try {
      if (key === 'muted') await updateConvPreferences(activeConversation.id, { muted: nextVal });
      else if (key === 'pinned') await updateConvPreferences(activeConversation.id, { pinned: nextVal });
      else await updateConvPreferences(activeConversation.id, { showMemberNickname: nextVal });
    } catch (e: any) {
      pushToast(e.message || '保存设置失败', 'error');
    } finally {
      setTogglingKey(null);
    }
  };

  const handleLeave = async () => {
    if (!activeConvId) return;
    const ok = await requestConfirm({
      title: '退出群聊？',
      message: '退出后将不再接收该群的新消息。',
      confirmLabel: '退出群聊',
      destructive: true
    });
    if (!ok) return;
    try {
      await leaveGroup(activeConvId);
      onClose();
    } catch (e: any) {
      pushToast(e.message || '退群失败', 'error');
    }
  };

  const handleDeleteDirectChat = async () => {
    if (!activeConversation) return;
    const ok = await requestConfirm({
      title: `删除与「${activeConversation.title}」的聊天？`,
      message: '删除后将清空该聊天的个人消息记录并从会话列表移除（不会删除好友关系）。',
      confirmLabel: '删除聊天',
      destructive: true
    });
    if (!ok) return;
    await deleteConversationForMe(activeConversation.id);
    onClose();
  };

  const headerTitle = useMemo(() => {
    if (activeTab === 'metrics' && demoMode) return 'AI 观测';
    if (infoSubView === 'search') return '查找记录';
    if (infoSubView === 'announcement') return '群公告';
    if (infoSubView === 'invite') return '添加群成员';
    if (infoSubView === 'joinRequests') return '入群申请审核';
    return isGroup ? '群聊信息' : '聊天信息';
  }, [activeTab, demoMode, infoSubView, isGroup]);

  const showBackButton = activeTab === 'info' && infoSubView !== 'main';

  const renderDirectMain = () => {
    if (!activeConversation) return null;
    const peerSub = activeConversation.peerStatusText
      ? `${activeConversation.peerStatusEmoji || ''} ${activeConversation.peerStatusText}`.trim()
      : activeConversation.peerOnline
        ? '当前在线 · 点击查看完整名片'
        : '当前离线 · 点击查看完整名片';

    return (
      <div className="sc-mod4-scroll">
        {/* 卡片 1：合并后的一体化对方名片卡（移除重复成员区与建群项、移除端到端加密卡） */}
        <button
          type="button"
          className="sc-peer-hero-card"
          title={`查看 ${activeConversation.title} 的资料名片`}
          onClick={() => {
            if (activeConversation.peerUserId) {
              void openProfile(activeConversation.peerUserId);
            }
          }}
        >
          <UserAvatar
            name={activeConversation.title}
            src={activeConversation.peerAvatar}
            online={Boolean(activeConversation.peerOnline)}
            size="lg"
          />
          <div className="sc-peer-hero-meta">
            <div className="sc-peer-hero-top">
              <strong>{activeConversation.title}</strong>
              <span className={`presence-pill${activeConversation.peerOnline ? ' online' : ''}`}>
                <span className="dot" />
                <span>{activeConversation.peerOnline ? '在线' : '离线'}</span>
              </span>
            </div>
            <div className="sc-peer-hero-sub">{peerSub}</div>
          </div>
          <ChevronRight size={15} className="shrink-0 text-muted-foreground" />
        </button>

        {/* 卡片 2：快捷工具分组框 */}
        <div className="sc-d-card is-flush">
          <button
            type="button"
            className="sc-d-row"
            onClick={() => setInfoSubView('search')}
          >
            <span className="sc-d-row-left">
              <span className="sc-d-row-ic">
                <Search size={14} />
              </span>
              <span>查找聊天内容</span>
            </span>
            <span className="sc-d-row-right">
              <ChevronRight size={14} />
            </span>
          </button>

          <div className="sc-d-sep" />

          <button
            type="button"
            className="sc-d-row"
            onClick={() => {
              onEnterMultiSelect();
              onClose();
            }}
          >
            <span className="sc-d-row-left">
              <span className="sc-d-row-ic">
                <CheckSquare size={14} />
              </span>
              <span>批量选择消息</span>
            </span>
            <span className="sc-d-row-right">
              <span>转发 / AI 提炼</span>
              <ChevronRight size={14} />
            </span>
          </button>
        </div>

        {/* 卡片 3：会话偏好开关框 */}
        <div className="sc-d-card is-flush">
          <div className="sc-d-row is-static">
            <span>置顶聊天</span>
            <Switch
              aria-label="置顶聊天"
              checked={Boolean(activeConversation.pinned)}
              disabled={togglingKey === 'pinned'}
              onCheckedChange={(v) => void togglePref('pinned', v)}
            />
          </div>
          <div className="sc-d-sep" />
          <div className="sc-d-row is-static">
            <span>消息免打扰</span>
            <Switch
              aria-label="消息免打扰"
              checked={Boolean(activeConversation.muted)}
              disabled={togglingKey === 'muted'}
              onCheckedChange={(v) => void togglePref('muted', v)}
            />
          </div>
        </div>

        {/* 底部柔红危险操作 */}
        <button
          type="button"
          className="sc-danger-soft-btn"
          onClick={() => void handleDeleteDirectChat()}
        >
          <Trash2 size={14} />
          <span>删除该聊天</span>
        </button>
      </div>
    );
  };

  const renderGroupMain = () => {
    if (!activeConversation) return null;
    const totalCount = activeMembers.length || activeConversation.memberCount || 0;

    return (
      <div className="sc-mod4-scroll">
        {/* 卡片 1：群成员网格（不含待确认入群申请横幅） */}
        <div className="sc-d-card">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[12px] font-semibold text-muted-foreground">群成员</span>
            <div className="flex items-center gap-1.5">
              <span className="tabular text-[12px] font-semibold text-foreground">{totalCount} 人</span>
              <Button
                variant={memberSearchOpen || memberSearch ? 'secondary' : 'ghost'}
                size="iconSm"
                aria-label="搜索群成员"
                title="搜索群成员"
                className="size-6"
                onClick={() => {
                  setMemberSearchOpen((v) => {
                    if (v) setMemberSearch('');
                    return !v;
                  });
                }}
              >
                <Search size={13} />
              </Button>
            </div>
          </div>

          {memberSearchOpen ? (
            <div className="relative flex items-center">
              <Search size={13} className="pointer-events-none absolute left-2.5 text-muted-foreground" />
              <Input
                aria-label="搜索群成员"
                placeholder="输入昵称或账号筛选成员..."
                value={memberSearch}
                onChange={(e) => setMemberSearch(e.target.value)}
                className="h-8 pl-8 pr-7 text-[12px]"
                autoFocus
              />
              {memberSearch ? (
                <button
                  type="button"
                  aria-label="清除筛选"
                  onClick={() => setMemberSearch('')}
                  className="absolute right-2 cursor-pointer text-muted-foreground hover:text-foreground"
                >
                  <X size={13} />
                </button>
              ) : null}
            </div>
          ) : null}

          {removeMode ? (
            <div className="flex items-center justify-between gap-2 rounded-[10px] border border-sh-border bg-warning-subtle px-3 py-1.5">
              <span className="text-[12px] font-semibold text-warning-subtle-ink">
                点击头像右上角 - 移出成员
              </span>
              <Button variant="outline" size="sm" className="h-6 px-2 text-[12px]" onClick={() => setRemoveMode(false)}>
                完成
              </Button>
            </div>
          ) : null}

          <div className="grid grid-cols-4 gap-x-1.5 gap-y-2.5">
            {displayedMembers.map((m) => {
              const removable = canRemoveMember(m);
              const name = displayMemberName(m);
              return (
                <button
                  key={m.userId}
                  type="button"
                  className={`wx-member-tile${removeMode && !removable ? ' is-dimmed' : ''}${
                    removeMode && removable ? ' is-jiggling' : ''
                  }`}
                  title={removeMode && removable ? `点击移出 ${name}` : `查看 ${name} 资料`}
                  onClick={() => handleMemberTileClick(m)}
                >
                  <div className="relative flex size-9 items-center justify-center">
                    <UserAvatar name={name} seed={m.username} src={m.avatar} online={m.online} size="sm" />
                    {m.role === 3 && !removeMode ? (
                      <span className="wx-owner-dot" title="群主">
                        <Crown size={9} />
                      </span>
                    ) : null}
                    {removeMode && removable ? (
                      <span className="wx-kick-badge">
                        <Minus size={10} />
                      </span>
                    ) : null}
                  </div>
                  <span className="max-w-full truncate text-[11.5px] text-foreground/85">{name}</span>
                </button>
              );
            })}

            {!memberSearch.trim() ? (
              <button
                type="button"
                className="wx-member-tile"
                title="邀请好友加入群聊"
                onClick={() => void openInviteView()}
              >
                <span className="flex size-9 items-center justify-center rounded-full border border-dashed border-sh-border-strong bg-muted text-muted-foreground transition-colors hover:border-primary hover:text-primary">
                  <Plus size={15} />
                </span>
                <span className="text-[11.5px] text-muted-foreground">邀请</span>
              </button>
            ) : null}

            {!memberSearch.trim() && isAdminOrOwner && removableMembers.length > 0 ? (
              <button
                type="button"
                className={`wx-member-tile${removeMode ? ' is-active-remove' : ''}`}
                title={removeMode ? '退出移出模式' : '移出群成员'}
                onClick={() => setRemoveMode((v) => !v)}
              >
                <span
                  className={`flex size-9 items-center justify-center rounded-full border border-dashed transition-colors ${
                    removeMode
                      ? 'border-destructive-ink bg-destructive-subtle text-destructive-ink'
                      : 'border-sh-border-strong bg-muted text-muted-foreground hover:border-destructive-ink hover:text-destructive-ink'
                  }`}
                >
                  <Minus size={15} />
                </span>
                <span className="text-[11.5px] text-muted-foreground">{removeMode ? '完成' : '移出'}</span>
              </button>
            ) : null}
          </div>

          {memberSearch.trim() && filteredMembers.length === 0 ? (
            <p className="py-1.5 text-center text-[12px] text-muted-foreground">未找到匹配的群成员</p>
          ) : null}

          {hasHiddenMembers ? (
            <Button
              variant="ghost"
              size="sm"
              className="h-7 w-full text-[12px] text-muted-foreground"
              onClick={() => setMembersExpanded((v) => !v)}
            >
              <span>{membersExpanded ? '收起群成员' : `查看更多群成员 (${filteredMembers.length})`}</span>
              {membersExpanded ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
            </Button>
          ) : null}
        </div>

        {/* 卡片 2：群聊资料字段框 */}
        <div className="sc-d-card">
          {editingField === 'title' ? (
            <div className="flex flex-col gap-1">
              <span className="sc-d-field-label">群聊名称</span>
              <Input
                ref={fieldInputRef}
                aria-label="群聊名称"
                maxLength={40}
                placeholder="输入群聊名称"
                value={fieldDraft}
                onChange={(e) => setFieldDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    void commitEditField();
                  } else if (e.key === 'Escape') {
                    e.preventDefault();
                    cancelEditField();
                  }
                }}
                onBlur={() => void commitEditField()}
              />
            </div>
          ) : (
            <button type="button" className="sc-d-field-btn" onClick={() => startEditField('title')}>
              <span className="sc-d-field-label">群聊名称</span>
              <span className="sc-d-field-val">
                <span className="truncate">{activeConversation.title}</span>
                <ChevronRight size={14} className="shrink-0 text-muted-foreground" />
              </span>
            </button>
          )}

          <button type="button" className="sc-d-field-btn" onClick={openAnnouncementView}>
            <span className="sc-d-field-label">群公告</span>
            <span className={`sc-d-field-val${activeConversation.announcement ? '' : ' is-muted'}`}>
              <span className="truncate font-normal">
                {activeConversation.announcement || '暂无群公告，点击查看或发布'}
              </span>
              <ChevronRight size={14} className="shrink-0 text-muted-foreground" />
            </span>
          </button>

          <div className="grid grid-cols-2 gap-2">
            <div className={editingField === 'remark' ? 'col-span-2' : undefined}>
              {editingField === 'remark' ? (
                <div className="flex flex-col gap-1">
                  <span className="sc-d-field-label">群聊备注</span>
                  <Input
                    ref={fieldInputRef}
                    aria-label="群聊备注"
                    maxLength={64}
                    placeholder="仅自己可见（留空恢复原名）"
                    value={fieldDraft}
                    onChange={(e) => setFieldDraft(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        void commitEditField();
                      } else if (e.key === 'Escape') {
                        e.preventDefault();
                        cancelEditField();
                      }
                    }}
                    onBlur={() => void commitEditField()}
                  />
                </div>
              ) : (
                <button type="button" className="sc-d-field-btn" onClick={() => startEditField('remark')}>
                  <span className="sc-d-field-label">群聊备注</span>
                  <span className={`sc-d-field-val text-[12px]${activeConversation.groupRemark ? '' : ' is-muted'}`}>
                    <span className="truncate">{activeConversation.groupRemark || '未设置'}</span>
                    <ChevronRight size={13} className="shrink-0 text-muted-foreground" />
                  </span>
                </button>
              )}
            </div>

            <div className={editingField === 'groupNickname' ? 'col-span-2' : undefined}>
              {editingField === 'groupNickname' ? (
                <div className="flex flex-col gap-1">
                  <span className="sc-d-field-label">我在本群的昵称</span>
                  <Input
                    ref={fieldInputRef}
                    aria-label="我在本群的昵称"
                    maxLength={64}
                    placeholder="留空恢复默认昵称"
                    value={fieldDraft}
                    onChange={(e) => setFieldDraft(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        void commitEditField();
                      } else if (e.key === 'Escape') {
                        e.preventDefault();
                        cancelEditField();
                      }
                    }}
                    onBlur={() => void commitEditField()}
                  />
                </div>
              ) : (
                <button type="button" className="sc-d-field-btn" onClick={() => startEditField('groupNickname')}>
                  <span className="sc-d-field-label">我在本群的昵称</span>
                  <span className="sc-d-field-val text-[12px]">
                    <span className="truncate">
                      {activeConversation.myGroupNickname || currentUser?.nickname || '未设置'}
                    </span>
                    <ChevronRight size={13} className="shrink-0 text-muted-foreground" />
                  </span>
                </button>
              )}
            </div>
          </div>
        </div>

        {/* 卡片 3：检索与偏好开关框 */}
        <div className="sc-d-card is-flush">
          <button type="button" className="sc-d-row" onClick={() => setInfoSubView('search')}>
            <span className="sc-d-row-left">
              <span className="sc-d-row-ic">
                <Search size={14} />
              </span>
              <span>查找聊天内容</span>
            </span>
            <span className="sc-d-row-right">
              <ChevronRight size={14} />
            </span>
          </button>

          <div className="sc-d-sep" />

          <button
            type="button"
            className="sc-d-row"
            onClick={() => {
              onEnterMultiSelect();
              onClose();
            }}
          >
            <span className="sc-d-row-left">
              <span className="sc-d-row-ic">
                <CheckSquare size={14} />
              </span>
              <span>批量选择消息</span>
            </span>
            <span className="sc-d-row-right">
              <ChevronRight size={14} />
            </span>
          </button>

          <div className="sc-d-sep" />

          <div className="sc-d-row is-static">
            <span>置顶聊天</span>
            <Switch
              aria-label="置顶聊天"
              checked={Boolean(activeConversation.pinned)}
              disabled={togglingKey === 'pinned'}
              onCheckedChange={(v) => void togglePref('pinned', v)}
            />
          </div>

          <div className="sc-d-sep" />

          <div className="sc-d-row is-static">
            <span>消息免打扰</span>
            <Switch
              aria-label="消息免打扰"
              checked={Boolean(activeConversation.muted)}
              disabled={togglingKey === 'muted'}
              onCheckedChange={(v) => void togglePref('muted', v)}
            />
          </div>

          <div className="sc-d-sep" />

          <div className="sc-d-row is-static">
            <span>显示群成员昵称</span>
            <Switch
              aria-label="显示群成员昵称"
              checked={showMemberNicknameOn}
              disabled={togglingKey === 'showMemberNickname'}
              onCheckedChange={(v) => void togglePref('showMemberNickname', v)}
            />
          </div>

          <div className="sc-d-sep" />

          <div
            className="sc-d-row is-static"
            title={!isAdminOrOwner ? '仅群主或管理员可修改' : undefined}
          >
            <span className={!isAdminOrOwner ? 'text-muted-foreground' : undefined}>进群需管理员确认</span>
            <Switch
              aria-label="进群需要管理员确认"
              checked={Boolean(activeConversation.joinApprovalRequired)}
              disabled={!isAdminOrOwner || togglingKey === 'joinApproval'}
              onCheckedChange={(v) => void toggleJoinApproval(v)}
            />
          </div>
        </div>

        {/* 底部柔红危险操作 */}
        <button type="button" className="sc-danger-soft-btn" onClick={() => void handleLeave()}>
          <LogOut size={14} />
          <span>退出群聊</span>
        </button>
      </div>
    );
  };

  const renderSearchSubView = () => (
    <div className="sc-mod4-scroll">
      <div className="flex items-center gap-2">
        <div className="relative flex-1">
          <Search size={14} className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-muted-foreground" />
          <Input
            aria-label="搜索当前会话历史消息"
            placeholder={isGroup ? '输入关键词检索本群消息...' : '输入关键词搜索聊天记录...'}
            value={keyword}
            onChange={(e) => setKeyword(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') void searchConversationHistory(keyword);
            }}
            className="h-9 pr-7 pl-8"
            autoFocus
          />
          {keyword ? (
            <button
              type="button"
              aria-label="清空搜索关键词"
              onClick={() => setKeyword('')}
              className="absolute top-1/2 right-2.5 -translate-y-1/2 cursor-pointer text-muted-foreground hover:text-foreground"
            >
              <X size={13} />
            </button>
          ) : null}
        </div>
        <Button
          variant="default"
          size="default"
          loading={searchLoading}
          onClick={() => void searchConversationHistory(keyword)}
          className="h-9 shrink-0 px-3.5"
        >
          搜索
        </Button>
      </div>

      <div className="sc-filter-chips">
        {(
          [
            ['all', '全部'],
            ['image', '图片'],
            ['file', '文件'],
            ['link', '链接']
          ] as const
        ).map(([k, label]) => (
          <button
            key={k}
            type="button"
            className={`sc-filter-chip${searchKind === k ? ' is-on' : ''}`}
            onClick={() => setSearchKind(k)}
          >
            {label}
          </button>
        ))}
      </div>

      {filteredSearchResults.length > 0 ? (
        <div className="flex flex-col gap-2">
          {filteredSearchResults.map((m) => (
            <button
              key={m.id || m.seq}
              type="button"
              className="sc-search-hit-card"
              onClick={() => onJumpToSeq(m.seq)}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex min-w-0 items-center gap-2">
                  <UserAvatar name={m.senderNickname} src={m.senderAvatar} size="xs" />
                  <span className="truncate text-[12.5px] font-semibold text-foreground">{m.senderNickname}</span>
                </span>
                <span className="tabular shrink-0 text-[11px] text-muted-foreground">
                  {formatTimeShort(m.createdAt)}
                </span>
              </div>
              <span className="line-clamp-2 text-[12.5px] leading-relaxed text-muted-foreground">
                {highlightKeyword(m.content, keyword)}
              </span>
            </button>
          ))}
        </div>
      ) : (
        <p className="py-8 text-center text-[12px] text-muted-foreground">
          {keyword.trim() ? '未搜索到匹配消息' : '输入关键词后回车即可检索历史记录'}
        </p>
      )}
    </div>
  );

  const renderAnnouncementSubView = () => {
    if (!activeConversation) return null;
    return (
      <div className="sc-mod4-scroll">
        <div className="sc-d-card">
          {activeConversation.announcementUpdatedAt ? (
            <div className="flex items-center justify-between text-[12px] text-muted-foreground">
              <span>{activeConversation.announcementPublisher || '群管理员'}</span>
              <span className="tabular">{formatTimeShort(activeConversation.announcementUpdatedAt)}</span>
            </div>
          ) : null}

          {isAdminOrOwner ? (
            <>
              <textarea
                rows={8}
                aria-label="群公告内容"
                maxLength={1000}
                placeholder="输入群公告内容，发布后会通知全部群成员..."
                value={announcementDraft}
                onChange={(e) => setAnnouncementDraft(e.target.value)}
                className="w-full resize-none rounded-[10px] border border-sh-border bg-background p-3 text-[13.5px] leading-normal text-foreground placeholder:text-muted-foreground focus-visible:border-ring focus-visible:outline-2 focus-visible:outline-ring/35"
              />
              <div className="tabular text-[12px] text-muted-foreground">
                {announcementDraft.length} / 1000 · 发布后将在群内发出系统通知
              </div>
              <div className="flex items-center justify-end gap-2 pt-1">
                {activeConversation.announcement ? (
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={savingAnnouncement}
                    onClick={() => void handleSaveAnnouncement(true)}
                  >
                    清空公告
                  </Button>
                ) : null}
                <Button
                  variant="default"
                  size="sm"
                  loading={savingAnnouncement}
                  onClick={() => void handleSaveAnnouncement(false)}
                >
                  发布公告
                </Button>
              </div>
            </>
          ) : (
            <>
              <div className="rounded-[10px] border border-sh-border bg-muted p-3 text-[13.5px] leading-relaxed whitespace-pre-wrap text-foreground">
                {activeConversation.announcement || '暂无群公告'}
              </div>
              <p className="text-[12px] text-muted-foreground">仅群主或群管理员可编辑和发布群公告。</p>
            </>
          )}
        </div>
      </div>
    );
  };

  const renderInviteSubView = () => {
    if (!activeConversation) return null;
    return (
      <div className="sc-mod4-scroll">
        {activeConversation.joinApprovalRequired && !isAdminOrOwner ? (
          <div className="rounded-[12px] border border-sh-border bg-brand-subtle/60 p-3 text-[12px] leading-normal text-brand-subtle-ink">
            群主已开启进群确认，提交后需等待群主或管理员审核通过才会入群。
          </div>
        ) : null}

        <div className="relative flex items-center">
          <Search size={14} className="pointer-events-none absolute left-3 text-muted-foreground" />
          <Input
            aria-label="搜索好友昵称或账号"
            placeholder="搜索好友昵称或账号..."
            value={inviteKeyword}
            onChange={(e) => setInviteKeyword(e.target.value)}
            className="pl-9"
          />
        </div>

        <div className="sc-d-card is-flush">
          {loadingFriends ? (
            <p className="py-6 text-center text-[12px] text-muted-foreground">正在加载好友列表...</p>
          ) : filteredInviteCandidates.length === 0 ? (
            <p className="py-6 text-center text-[12px] text-muted-foreground">
              {inviteKeyword.trim() ? '未找到可邀请的匹配好友' : '暂无可邀请的新好友（你的好友均已在群内）'}
            </p>
          ) : (
            filteredInviteCandidates.map((u) => {
              const checked = selectedInviteIds.includes(u.id);
              return (
                <div
                  key={u.id}
                  onClick={() => toggleInviteSelect(u.id)}
                  className="sc-d-row"
                >
                  <div onClick={(e) => e.stopPropagation()} className="flex items-center">
                    <Checkbox
                      aria-label={`选择 ${u.nickname}`}
                      checked={checked}
                      onCheckedChange={() => toggleInviteSelect(u.id)}
                    />
                  </div>
                  <UserAvatar name={u.nickname} seed={u.username} src={u.avatar} size="sm" />
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-[13.5px] font-semibold text-foreground">{u.nickname}</div>
                    <div className="truncate text-[12px] text-muted-foreground">@{u.username}</div>
                  </div>
                </div>
              );
            })
          )}
        </div>

        <Button
          variant="default"
          size="default"
          disabled={selectedInviteIds.length === 0}
          loading={submittingInvite}
          onClick={() => void submitInvites()}
          className="mt-auto w-full shrink-0"
        >
          {activeConversation.joinApprovalRequired && !isAdminOrOwner
            ? `提交入群申请 (${selectedInviteIds.length})`
            : `确定邀请 (${selectedInviteIds.length})`}
        </Button>
      </div>
    );
  };

  const renderJoinRequestsSubView = () => (
    <div className="sc-mod4-scroll">
      {activeJoinRequests.length === 0 ? (
        <p className="py-8 text-center text-[12px] text-muted-foreground">暂无待确认的入群申请</p>
      ) : (
        <div className="flex flex-col gap-2">
          {activeJoinRequests.map((req) => (
            <div key={req.id} className="sc-d-card">
              <div className="flex items-center gap-2.5">
                <UserAvatar
                  name={req.inviteeNickname}
                  seed={req.inviteeUsername}
                  src={req.inviteeAvatar}
                  size="sm"
                />
                <div className="min-w-0 flex-1">
                  <div className="truncate text-[13.5px] font-semibold text-foreground">{req.inviteeNickname}</div>
                  <div className="truncate text-[12px] text-muted-foreground">{req.inviterNickname} 邀请加入</div>
                </div>
              </div>
              <div className="flex items-center justify-end gap-2">
                <Button variant="outline" size="sm" onClick={() => void handleReviewJoin(req.id, false)}>
                  拒绝
                </Button>
                <Button variant="default" size="sm" onClick={() => void handleReviewJoin(req.id, true)}>
                  同意入群
                </Button>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );

  const renderMetricsBody = () => (
    <div className="sc-mod4-scroll">
      <div className="flex items-center justify-between">
        <span className="text-[13.5px] font-semibold text-foreground">Agent 执行指标</span>
        <Button
          variant="outline"
          size="iconSm"
          aria-label="刷新观测"
          title="刷新观测"
          onClick={() => void loadAgentMetrics()}
        >
          <RefreshCw size={13} />
        </Button>
      </div>

      {metrics ? (
        <div className="grid grid-cols-2 gap-2">
          <Card className="p-3">
            <div className="text-[12px] text-muted-foreground">总任务 / 完成</div>
            <div className="tabular mt-1 text-[16px] font-semibold text-foreground">
              {metrics.totalTasks} / {metrics.doneCount}
            </div>
          </Card>
          <Card className="p-3">
            <div className="text-[12px] text-muted-foreground">平均 TTFT</div>
            <div className="tabular mt-1 text-[16px] font-semibold text-foreground">
              {metrics.avgTtftMs != null ? `${Math.round(metrics.avgTtftMs)}ms` : '-'}
            </div>
          </Card>
          <Card className="p-3">
            <div className="text-[12px] text-muted-foreground">平均总耗时</div>
            <div className="tabular mt-1 text-[16px] font-semibold text-foreground">
              {metrics.avgTotalMs != null ? `${Math.round(metrics.avgTotalMs)}ms` : '-'}
            </div>
          </Card>
          <Card className="p-3">
            <div className="text-[12px] text-muted-foreground">累计 Tokens</div>
            <div className="tabular mt-1 text-[16px] font-semibold text-foreground">
              {(metrics.totalPromptTokens || 0) + (metrics.totalCompletionTokens || 0)}
            </div>
          </Card>
        </div>
      ) : (
        <p className="text-[12px] text-muted-foreground">选择会话后自动加载 Agent 观测数据</p>
      )}

      <Separator />

      <div className="text-[12px] font-semibold text-muted-foreground">最近 Agent 任务</div>
      {metrics?.recentTasks?.length ? (
        <div className="flex flex-col gap-2">
          {metrics.recentTasks.map((t) => (
            <Card key={t.id} className="p-2.5">
              <div className="flex items-center justify-between">
                <span className="font-mono text-[12px] text-foreground">#{t.id.slice(-6)}</span>
                <span className={`pill pill-${t.status}`}>{t.status}</span>
              </div>
              <div className="tabular mt-1 flex gap-2.5 text-[12px] text-muted-foreground">
                <span>步数 {t.currentStep}</span>
                {t.ttftMs != null ? <span>TTFT {t.ttftMs}ms</span> : null}
                {t.totalMs != null ? <span>总计 {t.totalMs}ms</span> : null}
              </div>
            </Card>
          ))}
        </div>
      ) : (
        <p className="text-[12px] text-muted-foreground">暂无 Agent 执行记录</p>
      )}

      <Separator />

      <div className="text-[12px] font-semibold text-muted-foreground">群日程定时提醒（ZSet 延迟队列）</div>
      {metrics?.reminders?.length ? (
        <div className="flex flex-col gap-2">
          {metrics.reminders.map((r) => (
            <Card key={r.id} className="p-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 text-[12px] font-semibold text-foreground">
                  <Bell size={12} />
                  <span>{r.title}</span>
                </span>
                <span className={`pill pill-${r.status}`}>{r.status}</span>
              </div>
              <p className="mt-1 text-[12px] text-muted-foreground">{r.content}</p>
              <div className="tabular mt-1 inline-flex items-center gap-1 text-[12px] text-muted-foreground">
                <Clock size={12} />
                <span>{formatIsoDateTime(r.remindAt)}</span>
              </div>
            </Card>
          ))}
        </div>
      ) : (
        <p className="text-[12px] text-muted-foreground">
          试试发送「@AI 15秒后提醒大家代码评审」，审批通过后将进入 Redis ZSet 延迟队列自动推送！
        </p>
      )}
    </div>
  );

  return (
    <MaterialView
      thickness="ultraThin"
      radius={20}
      className="pane-surface inspector-pane"
      role="complementary"
      aria-label="会话详情模块"
    >
      {/* 顶部齐平 60px 标题栏：左 = 标题/返回胶囊；右 = 收起面板 + 内嵌圆形窗控 */}
      <header
        className="sc-mod4-header"
        data-tauri-drag-region
        onDoubleClick={() => void toggleMaximizeDesktopWindow()}
      >
        <div className="sc-mod4-head-left" data-tauri-drag-region>
          {showBackButton ? (
            <button
              type="button"
              className="sc-back-pill"
              onDoubleClick={(e) => e.stopPropagation()}
              onClick={() => setInfoSubView('main')}
            >
              <ChevronLeft size={14} />
              <span>返回</span>
            </button>
          ) : null}
          <span className="sc-mod4-title" data-tauri-drag-region>
            {headerTitle}
          </span>
        </div>

        <div className="sc-mod4-head-right" onDoubleClick={(e) => e.stopPropagation()}>
          <Tooltip content="收起右侧模块">
            <button
              type="button"
              className="sc-hdr-icon-btn"
              aria-label="收起右侧模块"
              onClick={onClose}
            >
              <PanelRightClose size={16} />
            </button>
          </Tooltip>
          {isDesktop ? (
            <>
              <span className="sc-hdr-divider" />
              <WindowControls />
            </>
          ) : null}
        </div>
      </header>

      {/* 演练模式双 Tab 切换条 */}
      {availableTabs.length > 1 ? (
        <div className="shrink-0 border-b border-sh-border px-3 py-2">
          <div className="grid grid-cols-2 gap-1 rounded-[10px] border border-sh-border bg-secondary p-0.5">
            {availableTabs.map((t) => (
              <button
                key={t}
                type="button"
                onClick={() => setActiveTab(t)}
                className={`h-7 cursor-pointer rounded-[7px] text-[12px] font-semibold transition-colors ${
                  activeTab === t
                    ? 'bg-background text-foreground shadow-[0_1px_2px_hsla(226,41%,7%,0.08)]'
                    : 'text-muted-foreground hover:text-foreground'
                }`}
              >
                {t === 'metrics' ? 'AI 观测' : isGroup ? '群聊信息' : '聊天信息'}
              </button>
            ))}
          </div>
        </div>
      ) : null}

      {/* 模块 4 内容区 */}
      {activeTab === 'metrics' && demoMode
        ? renderMetricsBody()
        : activeConversation
          ? infoSubView === 'search'
            ? renderSearchSubView()
            : isGroup && infoSubView === 'announcement'
              ? renderAnnouncementSubView()
              : isGroup && infoSubView === 'invite'
                ? renderInviteSubView()
                : isGroup && infoSubView === 'joinRequests'
                  ? renderJoinRequestsSubView()
                  : isGroup
                    ? renderGroupMain()
                    : renderDirectMain()
          : null}
    </MaterialView>
  );
}
