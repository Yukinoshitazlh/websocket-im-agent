import { useEffect, useMemo, useRef, useState, type MutableRefObject } from 'react';
import {
  Bell,
  CheckSquare,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Clock,
  Crown,
  LogOut,
  Minus,
  Plus,
  RefreshCw,
  Search,
  UserCheck,
  X
} from 'lucide-react';
import {
  MaterialView,
  NavigationStack,
  useNavigationStack,
  type NavigationPage
} from '@ttqtt/liquid-glass-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Separator } from '@/components/ui/separator';
import { Switch } from '@/components/ui/switch';
import { selectActiveConversation, useChatStore } from '../stores/chat';
import type { ConversationMember, UserProfile } from '../types/im';
import { formatIsoDateTime, formatTimeShort } from '../utils/format';
import { UserAvatar } from './UserAvatar';

export type DrawerTab = 'metrics' | 'info' | 'search';
type InfoSubView = 'main' | 'invite' | 'announcement' | 'joinRequests' | 'search';

interface InspectorDrawerProps {
  requestedTab?: DrawerTab;
  requestNonce?: number;
  onJumpToSeq: (seq: number) => void;
  onOpenGroupModal: () => void;
  onEnterMultiSelect: () => void;
  onClose: () => void;
}

const MEMBER_COLLAPSE_LIMIT = 14;

/** Bridges NavigationStack push/pop API out to parent handlers so every secondary page gets smooth directional animations. */
function StackBridge({
  apiRef
}: {
  apiRef: MutableRefObject<ReturnType<typeof useNavigationStack> | null>;
}) {
  const api = useNavigationStack();
  apiRef.current = api;
  return null;
}

export function InspectorDrawer({
  requestedTab,
  requestNonce = 0,
  onJumpToSeq,
  onOpenGroupModal,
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
  const stackApiRef = useRef<ReturnType<typeof useNavigationStack> | null>(null);

  const pushInfoSubView = (sub: Exclude<InfoSubView, 'main'>, title: string) => {
    if (stackApiRef.current) {
      stackApiRef.current.push({ key: sub, title, content: null });
    } else {
      setInfoSubView(sub);
    }
  };

  const popInfoSubView = () => {
    if (stackApiRef.current?.canGoBack) {
      stackApiRef.current.pop();
    } else {
      setInfoSubView('main');
    }
  };

  const [keyword, setKeyword] = useState('');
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

  const pendingJoinCount = isAdminOrOwner
    ? Math.max(activeJoinRequests.length, activeConversation?.pendingJoinRequestCount || 0)
    : 0;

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
    pushInfoSubView('announcement', '群公告');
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
      popInfoSubView();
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
    pushInfoSubView('invite', '添加群成员');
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
      popInfoSubView();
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

  const openJoinRequestsView = async () => {
    if (!activeConvId) return;
    pushInfoSubView('joinRequests', '入群申请审核');
    await loadActiveJoinRequests(activeConvId);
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

  const closeDrawerButton = (
    <Button
      variant="ghost"
      size="iconSm"
      aria-label="关闭面板"
      title="关闭面板"
      onClick={onClose}
    >
      <X size={16} />
    </Button>
  );

  const renderSearchBody = (placeholder: string, emptyPrompt: string) => (
    <div className="flex flex-col gap-3">
      <div className="flex items-center gap-2">
        <div className="relative flex-1">
          <Search size={14} className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-muted-foreground" />
          <Input
            aria-label={placeholder}
            placeholder={placeholder}
            value={keyword}
            onChange={(e) => setKeyword(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') void searchConversationHistory(keyword);
            }}
            className="h-9 pl-8"
          />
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

      {searchResults.length > 0 ? (
        <div className="flex flex-col gap-1.5">
          {searchResults.map((m) => (
            <button
              key={m.id || m.seq}
              type="button"
              onClick={() => onJumpToSeq(m.seq)}
              className="flex w-full cursor-pointer flex-col gap-1 rounded-[10px] border border-sh-border bg-muted px-3 py-2.5 text-left transition-colors hover:border-sh-border-strong hover:bg-secondary"
            >
              <div className="flex items-baseline justify-between gap-2">
                <span className="truncate text-[12px] font-semibold text-foreground">{m.senderNickname}</span>
                <span className="tabular shrink-0 text-[12px] text-muted-foreground">
                  {formatTimeShort(m.createdAt)}
                </span>
              </div>
              <span className="line-clamp-2 text-[12px] leading-normal text-muted-foreground">
                {m.content}
              </span>
            </button>
          ))}
        </div>
      ) : (
        <p className="py-6 text-center text-[12px] text-muted-foreground">
          {keyword.trim() ? '未搜索到匹配消息' : emptyPrompt}
        </p>
      )}
    </div>
  );

  const renderGroupMainContent = () => {
    if (!activeConversation) return null;
    const totalCount = activeMembers.length || activeConversation.memberCount || 0;

    return (
      <div className="flex flex-col gap-4 px-4 pt-3 pb-5">
        {/* 1. 群成员区（无外框，直接铺在洁净表面上，焦点直达人像） */}
        <section className="flex flex-col gap-3">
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
            <div className="flex items-center justify-between gap-2 rounded-[10px] border border-sh-border bg-warning-subtle px-3 py-2">
              <span className="text-[12px] font-semibold text-warning-subtle-ink">
                点击抖动头像右上角 - 移出成员
              </span>
              <Button variant="outline" size="sm" className="h-6 px-2 text-[12px]" onClick={() => setRemoveMode(false)}>
                完成
              </Button>
            </div>
          ) : null}

          <div className="grid grid-cols-4 gap-x-2 gap-y-3">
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
                  <div className="relative flex size-10 items-center justify-center">
                    <UserAvatar name={name} seed={m.username} src={m.avatar} online={m.online} size="md" />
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
                  <span className="max-w-full truncate text-[12px] text-foreground/85">{name}</span>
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
                <span className="flex size-10 items-center justify-center rounded-full border border-dashed border-sh-border-strong bg-muted text-muted-foreground transition-colors hover:border-primary hover:text-primary">
                  <Plus size={16} />
                </span>
                <span className="text-[12px] text-muted-foreground">邀请</span>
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
                  className={`flex size-10 items-center justify-center rounded-full border border-dashed transition-colors ${
                    removeMode
                      ? 'border-destructive-ink bg-destructive-subtle text-destructive-ink'
                      : 'border-sh-border-strong bg-muted text-muted-foreground hover:border-destructive-ink hover:text-destructive-ink'
                  }`}
                >
                  <Minus size={16} />
                </span>
                <span className="text-[12px] text-muted-foreground">{removeMode ? '完成' : '移出'}</span>
              </button>
            ) : null}
          </div>

          {memberSearch.trim() && filteredMembers.length === 0 ? (
            <p className="py-2 text-center text-[12px] text-muted-foreground">未找到匹配的群成员</p>
          ) : null}

          {hasHiddenMembers ? (
            <Button
              variant="ghost"
              size="sm"
              className="w-full text-muted-foreground"
              onClick={() => setMembersExpanded((v) => !v)}
            >
              <span>{membersExpanded ? '收起群成员' : `查看更多群成员 (${filteredMembers.length})`}</span>
              {membersExpanded ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
            </Button>
          ) : null}

          {isAdminOrOwner && pendingJoinCount > 0 ? (
            <button
              type="button"
              onClick={() => void openJoinRequestsView()}
              className="flex w-full cursor-pointer items-center gap-2 rounded-[10px] border border-sh-border bg-brand-subtle/60 px-3 py-2 text-left transition-colors hover:bg-brand-subtle"
            >
              <UserCheck size={14} className="shrink-0 text-brand-subtle-ink" />
              <span className="flex-1 text-[12px] font-semibold text-brand-subtle-ink">待确认的入群申请</span>
              <Badge variant="danger">{pendingJoinCount}</Badge>
              <ChevronRight size={14} className="text-brand-subtle-ink" />
            </button>
          ) : null}
        </section>

        <Separator />

        {/* 2. 核心信息字段区（外置弱化标签 + 浅底圆角字段盒，主次一目了然） */}
        <section className="flex flex-col gap-3">
          {/* 群聊名称 */}
          <div className="flex flex-col gap-1.5">
            <span className="text-[12px] text-muted-foreground">群聊名称</span>
            {editingField === 'title' ? (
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
            ) : (
              <button
                type="button"
                onClick={() => startEditField('title')}
                className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-[10px] border border-sh-border bg-muted px-3 py-2.5 text-left text-[14px] text-foreground transition-colors hover:border-sh-border-strong hover:bg-secondary"
              >
                <span className="truncate">{activeConversation.title}</span>
                <ChevronRight size={14} className="shrink-0 text-muted-foreground" />
              </button>
            )}
          </div>

          {/* 群公告 */}
          <div className="flex flex-col gap-1.5">
            <span className="text-[12px] text-muted-foreground">群公告</span>
            <button
              type="button"
              onClick={openAnnouncementView}
              className="flex w-full cursor-pointer items-start justify-between gap-2 rounded-[10px] border border-sh-border bg-muted px-3 py-2.5 text-left transition-colors hover:border-sh-border-strong hover:bg-secondary"
            >
              <span
                className={`line-clamp-3 flex-1 text-[12px] leading-relaxed ${
                  activeConversation.announcement ? 'text-foreground/85' : 'text-muted-foreground'
                }`}
              >
                {activeConversation.announcement || '暂无群公告，点击查看或发布'}
              </span>
              <ChevronRight size={14} className="mt-0.5 shrink-0 text-muted-foreground" />
            </button>
          </div>

          {/* 备注 & 我在本群的昵称（双列紧凑字段盒，编辑态自动撑满一行） */}
          <div className="grid grid-cols-2 gap-2.5">
            <div className={`flex flex-col gap-1.5${editingField === 'remark' ? ' col-span-2' : ''}`}>
              <span className="text-[12px] text-muted-foreground">群聊备注</span>
              {editingField === 'remark' ? (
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
              ) : (
                <button
                  type="button"
                  onClick={() => startEditField('remark')}
                  className="flex w-full cursor-pointer items-center justify-between gap-1.5 rounded-[10px] border border-sh-border bg-muted px-2.5 py-2 text-left text-[12px] transition-colors hover:border-sh-border-strong hover:bg-secondary"
                >
                  <span
                    className={`truncate ${
                      activeConversation.groupRemark ? 'text-foreground' : 'text-muted-foreground'
                    }`}
                  >
                    {activeConversation.groupRemark || '未设置'}
                  </span>
                  <ChevronRight size={13} className="shrink-0 text-muted-foreground" />
                </button>
              )}
            </div>

            <div className={`flex flex-col gap-1.5${editingField === 'groupNickname' ? ' col-span-2' : ''}`}>
              <span className="text-[12px] text-muted-foreground">我在本群的昵称</span>
              {editingField === 'groupNickname' ? (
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
              ) : (
                <button
                  type="button"
                  onClick={() => startEditField('groupNickname')}
                  className="flex w-full cursor-pointer items-center justify-between gap-1.5 rounded-[10px] border border-sh-border bg-muted px-2.5 py-2 text-left text-[12px] text-foreground transition-colors hover:border-sh-border-strong hover:bg-secondary"
                >
                  <span className="truncate">
                    {activeConversation.myGroupNickname || currentUser?.nickname || '未设置'}
                  </span>
                  <ChevronRight size={13} className="shrink-0 text-muted-foreground" />
                </button>
              )}
            </div>
          </div>

          {/* 快捷入口（无边框轻量行，与上方资料字段盒形成清晰层级区分） */}
          <div className="flex flex-col gap-0.5 pt-1">
            <button
              type="button"
              onClick={() => pushInfoSubView('search', '查找聊天内容')}
              className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-[10px] px-2 py-2 text-left text-[14px] text-foreground transition-colors hover:bg-secondary"
            >
              <span className="inline-flex items-center gap-2">
                <Search size={15} className="text-muted-foreground" />
                <span>查找聊天内容</span>
              </span>
              <ChevronRight size={14} className="text-muted-foreground" />
            </button>
            <button
              type="button"
              onClick={() => {
                onEnterMultiSelect();
                onClose();
              }}
              className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-[10px] px-2 py-2 text-left text-[14px] text-foreground transition-colors hover:bg-secondary"
            >
              <span className="inline-flex items-center gap-2">
                <CheckSquare size={15} className="text-muted-foreground" />
                <span>批量选择消息</span>
              </span>
              <ChevronRight size={14} className="text-muted-foreground" />
            </button>
          </div>
        </section>

        <Separator />

        {/* 3. 开关设置区（纯净无框排版：左标题 + 右 shadcn Switch） */}
        <section className="flex flex-col gap-3">
          <div className="flex items-center justify-between gap-3 text-[14px] text-foreground">
            <span>置顶聊天</span>
            <Switch
              aria-label="置顶聊天"
              checked={Boolean(activeConversation.pinned)}
              disabled={togglingKey === 'pinned'}
              onCheckedChange={(v) => void togglePref('pinned', v)}
            />
          </div>

          <div className="flex items-center justify-between gap-3 text-[14px] text-foreground">
            <span>消息免打扰</span>
            <Switch
              aria-label="消息免打扰"
              checked={Boolean(activeConversation.muted)}
              disabled={togglingKey === 'muted'}
              onCheckedChange={(v) => void togglePref('muted', v)}
            />
          </div>

          <div className="flex items-center justify-between gap-3 text-[14px] text-foreground">
            <span>显示群成员昵称</span>
            <Switch
              aria-label="显示群成员昵称"
              checked={showMemberNicknameOn}
              disabled={togglingKey === 'showMemberNickname'}
              onCheckedChange={(v) => void togglePref('showMemberNickname', v)}
            />
          </div>

          <div
            className="flex items-center justify-between gap-3 text-[14px] text-foreground"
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
        </section>

        <Separator />

        {/* 4. 危险操作（严格降级为柔和浅红，确认弹窗再升格实心红） */}
        <Button variant="destructiveSubtle" className="w-full" onClick={() => void handleLeave()}>
          <LogOut size={14} />
          <span>退出群聊</span>
        </Button>
      </div>
    );
  };

  const renderDirectMainContent = () => {
    if (!activeConversation) return null;
    const peerStatusSummary = activeConversation.peerStatusText
      ? `${activeConversation.peerStatusEmoji || ''} ${activeConversation.peerStatusText}`.trim()
      : activeConversation.peerOnline
        ? '当前在线'
        : '当前离线';

    return (
      <div className="flex flex-col gap-4 px-4 pt-3 pb-5">
        {/* 1. 成员头像区（无外框，4 列对齐，虚线圆形 + 建群） */}
        <section className="flex flex-col gap-3">
          <div className="flex items-center justify-between">
            <span className="text-[12px] font-semibold text-muted-foreground">聊天成员</span>
            <Badge variant={activeConversation.peerOnline ? 'success' : 'default'}>
              {activeConversation.peerOnline ? '在线' : '离线'}
            </Badge>
          </div>

          <div className="grid grid-cols-4 gap-x-2 gap-y-3">
            <button
              type="button"
              className="wx-member-tile"
              title={`查看 ${activeConversation.title} 的资料名片`}
              onClick={() => {
                if (activeConversation.peerUserId) {
                  void openProfile(activeConversation.peerUserId);
                }
              }}
            >
              <div className="relative flex size-10 items-center justify-center">
                <UserAvatar
                  name={activeConversation.title}
                  src={activeConversation.peerAvatar}
                  online={Boolean(activeConversation.peerOnline)}
                  size="md"
                />
              </div>
              <span className="max-w-full truncate text-[12px] text-foreground/85">
                {activeConversation.title}
              </span>
            </button>

            <button
              type="button"
              className="wx-member-tile"
              title="新建群聊"
              onClick={() => {
                onClose();
                onOpenGroupModal();
              }}
            >
              <span className="flex size-10 items-center justify-center rounded-full border border-dashed border-sh-border-strong bg-muted text-muted-foreground transition-colors hover:border-primary hover:text-primary">
                <Plus size={16} />
              </span>
              <span className="text-[12px] text-muted-foreground">建群</span>
            </button>
          </div>
        </section>

        <Separator />

        {/* 2. 对方资料字段盒 + 快捷操作 */}
        <section className="flex flex-col gap-3">
          {activeConversation.peerUserId ? (
            <div className="flex flex-col gap-1.5">
              <span className="text-[12px] text-muted-foreground">对方资料与状态</span>
              <button
                type="button"
                onClick={() => void openProfile(activeConversation.peerUserId!)}
                className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-[10px] border border-sh-border bg-muted px-3 py-2.5 text-left transition-colors hover:border-sh-border-strong hover:bg-secondary"
              >
                <div className="min-w-0 flex-1">
                  <div className="truncate text-[14px] font-semibold text-foreground">
                    {activeConversation.title}
                  </div>
                  <div className="mt-0.5 truncate text-[12px] text-muted-foreground">
                    {peerStatusSummary}
                  </div>
                </div>
                <ChevronRight size={14} className="shrink-0 text-muted-foreground" />
              </button>
            </div>
          ) : null}

          <div className="flex flex-col gap-0.5">
            <button
              type="button"
              onClick={() => pushInfoSubView('search', '查找聊天内容')}
              className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-[10px] px-2 py-2 text-left text-[14px] text-foreground transition-colors hover:bg-secondary"
            >
              <span className="inline-flex items-center gap-2">
                <Search size={15} className="text-muted-foreground" />
                <span>查找聊天内容</span>
              </span>
              <ChevronRight size={14} className="text-muted-foreground" />
            </button>

            <button
              type="button"
              onClick={() => {
                onEnterMultiSelect();
                onClose();
              }}
              className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-[10px] px-2 py-2 text-left transition-colors hover:bg-secondary"
            >
              <span className="inline-flex items-center gap-2 text-[14px] text-foreground">
                <CheckSquare size={15} className="text-muted-foreground" />
                <span>批量选择消息</span>
              </span>
              <span className="inline-flex items-center gap-1 text-[12px] text-muted-foreground">
                <span>转发 / AI 提炼</span>
                <ChevronRight size={14} />
              </span>
            </button>
          </div>
        </section>

        <Separator />

        {/* 3. 纯净无框开关区 */}
        <section className="flex flex-col gap-3">
          <div className="flex items-center justify-between gap-3 text-[14px] text-foreground">
            <span>置顶聊天</span>
            <Switch
              aria-label="置顶聊天"
              checked={Boolean(activeConversation.pinned)}
              disabled={togglingKey === 'pinned'}
              onCheckedChange={(v) => void togglePref('pinned', v)}
            />
          </div>

          <div className="flex items-center justify-between gap-3 text-[14px] text-foreground">
            <span>消息免打扰</span>
            <Switch
              aria-label="消息免打扰"
              checked={Boolean(activeConversation.muted)}
              disabled={togglingKey === 'muted'}
              onCheckedChange={(v) => void togglePref('muted', v)}
            />
          </div>
        </section>

        <Separator />

        {/* 4. 危险操作 */}
        <Button
          variant="destructiveSubtle"
          className="w-full"
          onClick={() => void handleDeleteDirectChat()}
        >
          <span>删除该聊天</span>
        </Button>
      </div>
    );
  };

  const renderInfoSubPage = (): NavigationPage[] => {
    if (!activeConversation || infoSubView === 'main') return [];
    const trailing = availableTabs.length === 1 ? closeDrawerButton : undefined;
    if (isGroup && infoSubView === 'announcement') {
      return [
        {
          key: 'announcement',
          title: '群公告',
          trailing,
          content: (
            <div className="flex flex-col gap-3 px-4 pt-3 pb-5">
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
                    className="w-full resize-none rounded-[10px] border border-sh-border bg-background p-3 text-[14px] leading-normal text-foreground placeholder:text-muted-foreground focus-visible:border-ring focus-visible:outline-2 focus-visible:outline-ring/35"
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
                  <div className="rounded-[10px] border border-sh-border bg-muted p-3 text-[14px] leading-relaxed whitespace-pre-wrap text-foreground">
                    {activeConversation.announcement || '暂无群公告'}
                  </div>
                  <p className="text-[12px] text-muted-foreground">仅群主或群管理员可编辑和发布群公告。</p>
                </>
              )}
            </div>
          )
        }
      ];
    }
    if (isGroup && infoSubView === 'invite') {
      return [
        {
          key: 'invite',
          title: '添加群成员',
          trailing,
          content: (
            <div className="flex flex-col gap-3 px-4 pt-3 pb-5">
              {activeConversation.joinApprovalRequired && !isAdminOrOwner ? (
                <div className="rounded-[10px] border border-sh-border bg-brand-subtle/60 p-3 text-[12px] leading-normal text-brand-subtle-ink">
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

              {loadingFriends ? (
                <p className="py-6 text-center text-[12px] text-muted-foreground">正在加载好友列表...</p>
              ) : filteredInviteCandidates.length === 0 ? (
                <p className="py-6 text-center text-[12px] text-muted-foreground">
                  {inviteKeyword.trim() ? '未找到可邀请的匹配好友' : '暂无可邀请的新好友（你的好友均已在群内）'}
                </p>
              ) : (
                <div className="flex flex-col gap-1">
                  {filteredInviteCandidates.map((u) => {
                    const checked = selectedInviteIds.includes(u.id);
                    return (
                      <div
                        key={u.id}
                        onClick={() => toggleInviteSelect(u.id)}
                        className="flex cursor-pointer items-center gap-2.5 rounded-[10px] px-2.5 py-2 transition-colors hover:bg-secondary"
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
                          <div className="truncate text-[14px] font-semibold text-foreground">{u.nickname}</div>
                          <div className="truncate text-[12px] text-muted-foreground">@{u.username}</div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}

              <Button
                variant="default"
                size="default"
                disabled={selectedInviteIds.length === 0}
                loading={submittingInvite}
                onClick={() => void submitInvites()}
                className="w-full"
              >
                {activeConversation.joinApprovalRequired && !isAdminOrOwner
                  ? `提交入群申请 (${selectedInviteIds.length})`
                  : `确定邀请 (${selectedInviteIds.length})`}
              </Button>
            </div>
          )
        }
      ];
    }
    if (isGroup && infoSubView === 'joinRequests') {
      return [
        {
          key: 'joinRequests',
          title: '入群申请审核',
          trailing,
          content: (
            <div className="flex flex-col gap-3 px-4 pt-3 pb-5">
              {activeJoinRequests.length === 0 ? (
                <p className="py-6 text-center text-[12px] text-muted-foreground">暂无待确认的入群申请</p>
              ) : (
                <div className="flex flex-col gap-2">
                  {activeJoinRequests.map((req) => (
                    <Card key={req.id} className="p-3">
                      <div className="mb-2.5 flex items-center gap-2.5">
                        <UserAvatar
                          name={req.inviteeNickname}
                          seed={req.inviteeUsername}
                          src={req.inviteeAvatar}
                          size="sm"
                        />
                        <div className="min-w-0 flex-1">
                          <div className="truncate text-[14px] font-semibold text-foreground">
                            {req.inviteeNickname}
                          </div>
                          <div className="truncate text-[12px] text-muted-foreground">
                            {req.inviterNickname} 邀请加入
                          </div>
                        </div>
                      </div>
                      <div className="flex items-center justify-end gap-2">
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => void handleReviewJoin(req.id, false)}
                        >
                          拒绝
                        </Button>
                        <Button
                          variant="default"
                          size="sm"
                          onClick={() => void handleReviewJoin(req.id, true)}
                        >
                          同意入群
                        </Button>
                      </div>
                    </Card>
                  ))}
                </div>
              )}
            </div>
          )
        }
      ];
    }
    return [
      {
        key: 'search',
        title: '查找聊天内容',
        trailing,
        content: (
          <div className="px-4 pt-3 pb-5">
            {renderSearchBody(
              isGroup ? '输入关键词检索本群消息...' : '搜索当前会话历史消息...',
              isGroup
                ? '输入关键字检索本群历史记录，点击结果可直接定位'
                : '输入关键字检索会话内历史记录，点击结果可直接定位'
            )}
          </div>
        )
      }
    ];
  };

  return (
    <MaterialView
      thickness="ultraThin"
      radius={24}
      className="pane-surface inspector-pane"
      role="complementary"
      aria-label="会话详情与观测抽屉"
    >
      {/* 顶部栏（演练模式下显示 shadcn 分段 Tab 切换） */}
      {availableTabs.length > 1 ? (
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-sh-border px-4 py-3">
          <div className="grid flex-1 grid-cols-2 gap-1 rounded-[10px] border border-sh-border bg-secondary p-0.5">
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
          {closeDrawerButton}
        </div>
      ) : null}

      {/* Tab 1: AI 观测（仅演练模式） */}
      {activeTab === 'metrics' && demoMode ? (
        <div className="inspector-body">
          <div className="flex items-center justify-between">
            <span className="text-[14px] font-semibold text-foreground">Agent 执行指标</span>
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
      ) : activeConversation ? (
        <div className="inspector-stack-scroll">
          <NavigationStack
            key={activeConversation.id}
            className="inspector-stack"
            backLabel="title"
            headingLevel={2}
            root={{
              key: 'main',
              title: isGroup ? '群聊信息' : '聊天信息',
              trailing: availableTabs.length === 1 ? closeDrawerButton : undefined,
              content: (
                <>
                  <StackBridge apiRef={stackApiRef} />
                  {isGroup ? renderGroupMainContent() : renderDirectMainContent()}
                </>
              )
            }}
            pages={renderInfoSubPage().map((p) => ({
              ...p,
              content: (
                <>
                  <StackBridge apiRef={stackApiRef} />
                  {p.content}
                </>
              )
            }))}
            onPagesChange={(next) => {
              if (next.length === 0) setInfoSubView('main');
              else setInfoSubView(next[next.length - 1].key as InfoSubView);
            }}
          />
        </div>
      ) : null}
    </MaterialView>
  );
}
