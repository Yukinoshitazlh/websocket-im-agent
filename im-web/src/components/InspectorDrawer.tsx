import { useEffect, useMemo, useRef, useState, type MutableRefObject } from 'react';
import {
  Bell,
  BellOff,
  CheckSquare,
  ChevronDown,
  ChevronUp,
  Clock,
  Crown,
  LogOut,
  Megaphone,
  Minus,
  PenLine,
  Pin,
  Plus,
  RefreshCw,
  Search,
  ShieldCheck,
  Tag,
  Trash2,
  User,
  UserCheck,
  Users,
  X
} from 'lucide-react';
import {
  Banner,
  Card,
  Divider,
  GlassBadge,
  GlassButton,
  GlassCheckbox,
  GlassIconButton,
  GlassSegmentedControl,
  GlassSurface,
  GlassSwitch,
  List,
  ListRow,
  ListSection,
  MaterialView,
  NavigationStack,
  SearchField,
  Text,
  TextField,
  Tooltip,
  useNavigationStack,
  type NavigationPage
} from '@ttqtt/liquid-glass-react';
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

/** Bridges NavigationStack push/pop API out to parent handlers so every secondary page gets native iOS directional animations. */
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

  const renderSearchBody = (placeholder: string, emptyPrompt: string) => (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
        <div style={{ flex: 1, minWidth: 0 }}>
          <SearchField
            aria-label={placeholder}
            placeholder={placeholder}
            value={keyword}
            onValueChange={setKeyword}
            onSubmitQuery={(val) => {
              void searchConversationHistory(val);
            }}
          />
        </div>
        <GlassButton
          variant="glassProminent"
          controlSize="small"
          loading={searchLoading}
          onClick={() => void searchConversationHistory(keyword)}
        >
          搜索
        </GlassButton>
      </div>

      {searchResults.length > 0 ? (
        <List variant="insetGrouped" className="glass-options-list">
          <ListSection>
            {searchResults.map((m) => (
              <ListRow
                key={m.id || m.seq}
                label={m.senderNickname}
                secondaryLabel={m.content}
                value={formatTimeShort(m.createdAt)}
                onSelect={() => onJumpToSeq(m.seq)}
              />
            ))}
          </ListSection>
        </List>
      ) : (
        <Text variant="footnote" tone="tertiary" style={{ textAlign: 'center', margin: '12px 0' }}>
          {keyword.trim() ? '未搜索到匹配消息' : emptyPrompt}
        </Text>
      )}
    </div>
  );

  const closeDrawerButton = (
    <Tooltip content="关闭面板">
      <GlassIconButton
        aria-label="关闭面板"
        variant="glass"
        refraction={18}
        className="floating-crystal-pill"
        controlSize="small"
        onClick={onClose}
      >
        <X size={14} />
      </GlassIconButton>
    </Tooltip>
  );

  const renderGroupMainContent = () => {
    if (!activeConversation) return null;
    return (
      <div className="inspector-stack-content">
        <SearchField
          aria-label="搜索群成员"
          placeholder="搜索群成员"
          value={memberSearch}
          onValueChange={setMemberSearch}
        />

        {removeMode ? (
          <Banner
            title="移出成员模式"
            message="点击抖动成员头像右上角 - 移出群聊"
            tone="warning"
            action={{ label: '完成', onSelect: () => setRemoveMode(false) }}
          />
        ) : null}

        {/* 4 列群成员液态玻璃卡片（移出模式附带 iPhone 主屏微幅抖动动效） */}
        <GlassSurface size="large" radius={22} refraction={20} className="drawer-glass-card">
          <div className="wx-member-grid">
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
                  <div className="wx-avatar-box">
                    <UserAvatar name={name} seed={m.username} src={m.avatar} online={m.online} size="lg" />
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
                  <span className="wx-member-name">{name}</span>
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
                <span className="wx-dashed-box">
                  <Plus size={18} />
                </span>
                <span className="wx-member-name">添加</span>
              </button>
            ) : null}

            {!memberSearch.trim() && isAdminOrOwner && removableMembers.length > 0 ? (
              <button
                type="button"
                className={`wx-member-tile${removeMode ? ' is-active-remove' : ''}`}
                title={removeMode ? '退出移出模式' : '移出群成员'}
                onClick={() => setRemoveMode((v) => !v)}
              >
                <span className="wx-dashed-box">
                  <Minus size={18} />
                </span>
                <span className="wx-member-name">{removeMode ? '完成' : '移出'}</span>
              </button>
            ) : null}
          </div>

          {memberSearch.trim() && filteredMembers.length === 0 ? (
            <Text variant="footnote" tone="tertiary" style={{ textAlign: 'center', margin: '10px 0 0' }}>
              未找到匹配的群成员
            </Text>
          ) : null}

          {hasHiddenMembers ? (
            <div style={{ marginTop: 12 }}>
              <GlassButton
                variant="glass"
                controlSize="small"
                trailingIcon={membersExpanded ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
                onClick={() => setMembersExpanded((v) => !v)}
                style={{ width: '100%' }}
              >
                {membersExpanded ? '收起群成员' : `查看更多群成员 (${filteredMembers.length})`}
              </GlassButton>
            </div>
          ) : null}
        </GlassSurface>

        {isAdminOrOwner && pendingJoinCount > 0 ? (
          <List variant="insetGrouped" className="glass-options-list">
            <ListSection>
              <ListRow
                label="待确认的入群申请"
                leading={<UserCheck size={15} />}
                accessory={
                  <GlassBadge count={pendingJoinCount} tone="notification" aria-label={`${pendingJoinCount} 条待确认申请`} />
                }
                disclosure
                onSelect={() => void openJoinRequestsView()}
              />
            </ListSection>
          </List>
        ) : null}

        {/* 群信息项（每个选项独立液态玻璃胶囊） */}
        <List variant="insetGrouped" className="glass-options-list">
          <ListSection header="群聊信息">
            {editingField === 'title' ? (
              <div className="glass-inline-editor">
                <TextField
                  ref={fieldInputRef}
                  label="群聊名称"
                  controlSize="small"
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
              <ListRow
                label="群聊名称"
                secondaryLabel={activeConversation.title}
                leading={<PenLine size={15} />}
                disclosure
                onSelect={() => startEditField('title')}
              />
            )}

            <ListRow
              label="群公告"
              secondaryLabel={activeConversation.announcement || '发布后会通知全部群成员'}
              leading={<Megaphone size={15} />}
              disclosure
              onSelect={openAnnouncementView}
            />

            {editingField === 'remark' ? (
              <div className="glass-inline-editor">
                <TextField
                  ref={fieldInputRef}
                  label="群聊备注"
                  controlSize="small"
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
              <ListRow
                label="备注"
                secondaryLabel={activeConversation.groupRemark || '群聊的备注仅自己可见'}
                leading={<Tag size={15} />}
                disclosure
                onSelect={() => startEditField('remark')}
              />
            )}

            {editingField === 'groupNickname' ? (
              <div className="glass-inline-editor">
                <TextField
                  ref={fieldInputRef}
                  label="我在本群的昵称"
                  controlSize="small"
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
              <ListRow
                label="我在本群的昵称"
                secondaryLabel={activeConversation.myGroupNickname || currentUser?.nickname || '未设置'}
                leading={<User size={15} />}
                disclosure
                onSelect={() => startEditField('groupNickname')}
              />
            )}
          </ListSection>

          <ListSection>
            <ListRow
              label="查找聊天内容"
              leading={<Search size={15} />}
              disclosure
              onSelect={() => pushInfoSubView('search', '查找聊天内容')}
            />
          </ListSection>

          <ListSection header="群设置">
            <ListRow
              label="进群需要管理员确认"
              leading={<ShieldCheck size={15} />}
              accessory={
                <GlassSwitch
                  aria-label="进群需要管理员确认"
                  checked={Boolean(activeConversation.joinApprovalRequired)}
                  disabled={!isAdminOrOwner || togglingKey === 'joinApproval'}
                  onCheckedChange={(v) => void toggleJoinApproval(v)}
                />
              }
            />
            <ListRow
              label="消息免打扰"
              leading={<BellOff size={15} />}
              accessory={
                <GlassSwitch
                  aria-label="消息免打扰"
                  checked={Boolean(activeConversation.muted)}
                  disabled={togglingKey === 'muted'}
                  onCheckedChange={(v) => void togglePref('muted', v)}
                />
              }
            />
            <ListRow
              label="置顶聊天"
              leading={<Pin size={15} />}
              accessory={
                <GlassSwitch
                  aria-label="置顶聊天"
                  checked={Boolean(activeConversation.pinned)}
                  disabled={togglingKey === 'pinned'}
                  onCheckedChange={(v) => void togglePref('pinned', v)}
                />
              }
            />
            <ListRow
              label="显示群成员昵称"
              leading={<Users size={15} />}
              accessory={
                <GlassSwitch
                  aria-label="显示群成员昵称"
                  checked={showMemberNicknameOn}
                  disabled={togglingKey === 'showMemberNickname'}
                  onCheckedChange={(v) => void togglePref('showMemberNickname', v)}
                />
              }
            />
          </ListSection>
        </List>

        <GlassButton
          variant="glass"
          refraction={20}
          className="floating-crystal-pill glass-destructive-btn"
          icon={<LogOut size={15} />}
          onClick={() => void handleLeave()}
          style={{ width: '100%' }}
        >
          退出群聊
        </GlassButton>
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
      <div className="inspector-stack-content">
        {/* 顶部 4 列液态玻璃成员卡片：对方头像 + 发起群聊（与群聊信息视觉一致） */}
        <GlassSurface size="large" radius={22} refraction={20} className="drawer-glass-card">
          <div className="wx-member-grid">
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
              <div className="wx-avatar-box">
                <UserAvatar
                  name={activeConversation.title}
                  src={activeConversation.peerAvatar}
                  online={Boolean(activeConversation.peerOnline)}
                  size="lg"
                />
              </div>
              <span className="wx-member-name">{activeConversation.title}</span>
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
              <span className="wx-dashed-box">
                <Plus size={18} />
              </span>
              <span className="wx-member-name">建群</span>
            </button>
          </div>
        </GlassSurface>

        {/* 聊天信息与操作（每个选项独立液态玻璃胶囊） */}
        <List variant="insetGrouped" className="glass-options-list">
          <ListSection header="聊天信息">
            {activeConversation.peerUserId ? (
              <ListRow
                label="查看对方资料"
                secondaryLabel={peerStatusSummary}
                leading={<User size={15} />}
                disclosure
                onSelect={() => void openProfile(activeConversation.peerUserId!)}
              />
            ) : null}
            <ListRow
              label="查找聊天内容"
              leading={<Search size={15} />}
              disclosure
              onSelect={() => pushInfoSubView('search', '查找聊天内容')}
            />
            <ListRow
              label="批量选择消息"
              secondaryLabel="合并转发或交给 AI 提炼纪要"
              leading={<CheckSquare size={15} />}
              disclosure
              onSelect={() => {
                onEnterMultiSelect();
                onClose();
              }}
            />
          </ListSection>

          <ListSection header="聊天设置">
            <ListRow
              label="消息免打扰"
              leading={<BellOff size={15} />}
              accessory={
                <GlassSwitch
                  aria-label="消息免打扰"
                  checked={Boolean(activeConversation.muted)}
                  disabled={togglingKey === 'muted'}
                  onCheckedChange={(v) => void togglePref('muted', v)}
                />
              }
            />
            <ListRow
              label="置顶聊天"
              leading={<Pin size={15} />}
              accessory={
                <GlassSwitch
                  aria-label="置顶聊天"
                  checked={Boolean(activeConversation.pinned)}
                  disabled={togglingKey === 'pinned'}
                  onCheckedChange={(v) => void togglePref('pinned', v)}
                />
              }
            />
          </ListSection>
        </List>

        <GlassButton
          variant="glass"
          refraction={20}
          className="floating-crystal-pill glass-destructive-btn"
          icon={<Trash2 size={15} />}
          onClick={() => void handleDeleteDirectChat()}
          style={{ width: '100%' }}
        >
          删除该聊天
        </GlassButton>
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
            <div className="inspector-stack-content">
              {activeConversation.announcementUpdatedAt ? (
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12, color: 'var(--ink-muted)' }}>
                  <span>{activeConversation.announcementPublisher || '群管理员'}</span>
                  <span className="tabular">{formatTimeShort(activeConversation.announcementUpdatedAt)}</span>
                </div>
              ) : null}

              {isAdminOrOwner ? (
                <>
                  <TextField
                    multiline
                    rows={8}
                    label="群公告内容"
                    labelHidden
                    maxLength={1000}
                    placeholder="输入群公告内容，发布后会通知全部群成员..."
                    hint={`${announcementDraft.length} / 1000 · 发布后将在群内发出系统通知`}
                    value={announcementDraft}
                    onChange={(e) => setAnnouncementDraft(e.target.value)}
                  />
                  <div className="dialog-actions">
                    {activeConversation.announcement ? (
                      <GlassButton
                        variant="glass"
                        controlSize="small"
                        disabled={savingAnnouncement}
                        onClick={() => void handleSaveAnnouncement(true)}
                      >
                        清空公告
                      </GlassButton>
                    ) : null}
                    <GlassButton
                      variant="glassProminent"
                      chroma
                      controlSize="small"
                      loading={savingAnnouncement}
                      onClick={() => void handleSaveAnnouncement(false)}
                    >
                      发布公告
                    </GlassButton>
                  </div>
                </>
              ) : (
                <>
                  <Card padding={12} radius={16}>
                    <Text variant="footnote" style={{ margin: 0, whiteSpace: 'pre-wrap' }}>
                      {activeConversation.announcement || '暂无群公告'}
                    </Text>
                  </Card>
                  <Text variant="caption1" tone="tertiary" style={{ margin: 0 }}>
                    仅群主或群管理员可编辑和发布群公告。
                  </Text>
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
            <div className="inspector-stack-content">
              {activeConversation.joinApprovalRequired && !isAdminOrOwner ? (
                <Banner
                  title="需要入群审核"
                  message="群主已开启进群确认，提交后需等待群主或管理员审核通过才会入群。"
                  tone="info"
                />
              ) : null}

              <SearchField
                aria-label="搜索好友昵称或账号"
                placeholder="搜索好友昵称或账号..."
                value={inviteKeyword}
                onValueChange={setInviteKeyword}
              />

              {loadingFriends ? (
                <Text variant="footnote" tone="tertiary" style={{ textAlign: 'center', margin: '12px 0' }}>
                  正在加载好友列表...
                </Text>
              ) : filteredInviteCandidates.length === 0 ? (
                <Text variant="footnote" tone="tertiary" style={{ textAlign: 'center', margin: '12px 0' }}>
                  {inviteKeyword.trim() ? '未找到可邀请的匹配好友' : '暂无可邀请的新好友（你的好友均已在群内）'}
                </Text>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  {filteredInviteCandidates.map((u) => {
                    const checked = selectedInviteIds.includes(u.id);
                    return (
                      <div
                        key={u.id}
                        className="contact-row-card"
                        style={{ cursor: 'pointer' }}
                        onClick={() => toggleInviteSelect(u.id)}
                      >
                        <div style={{ display: 'flex', alignItems: 'center', gap: 9, minWidth: 0 }} onClick={(e) => e.stopPropagation()}>
                          <GlassCheckbox
                            aria-label={`选择 ${u.nickname}`}
                            checked={checked}
                            onCheckedChange={() => toggleInviteSelect(u.id)}
                          />
                          <UserAvatar name={u.nickname} seed={u.username} src={u.avatar} size="sm" />
                          <div className="user-meta" onClick={() => toggleInviteSelect(u.id)}>
                            <strong>{u.nickname}</strong>
                            <small>@{u.username}</small>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}

              <GlassButton
                variant="glassProminent"
                chroma
                disabled={selectedInviteIds.length === 0}
                loading={submittingInvite}
                onClick={() => void submitInvites()}
                style={{ width: '100%' }}
              >
                {activeConversation.joinApprovalRequired && !isAdminOrOwner
                  ? `提交入群申请 (${selectedInviteIds.length})`
                  : `确定邀请 (${selectedInviteIds.length})`}
              </GlassButton>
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
            <div className="inspector-stack-content">
              {activeJoinRequests.length === 0 ? (
                <Text variant="footnote" tone="tertiary" style={{ textAlign: 'center', margin: '12px 0' }}>
                  暂无待确认的入群申请
                </Text>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  {activeJoinRequests.map((req) => (
                    <Card key={req.id} padding={12} radius={16}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 9, marginBottom: 10 }}>
                        <UserAvatar
                          name={req.inviteeNickname}
                          seed={req.inviteeUsername}
                          src={req.inviteeAvatar}
                          size="sm"
                        />
                        <div className="user-meta">
                          <strong>{req.inviteeNickname}</strong>
                          <small>{req.inviterNickname} 邀请加入</small>
                        </div>
                      </div>
                      <div className="dialog-actions">
                        <GlassButton
                          variant="glass"
                          controlSize="small"
                          onClick={() => void handleReviewJoin(req.id, false)}
                        >
                          拒绝
                        </GlassButton>
                        <GlassButton
                          variant="glassProminent"
                          controlSize="small"
                          onClick={() => void handleReviewJoin(req.id, true)}
                        >
                          同意入群
                        </GlassButton>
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
          <div className="inspector-stack-content">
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
      {/* 顶部栏（演练模式下显示双 Tab 分段切换） */}
      {availableTabs.length > 1 ? (
        <>
          <div className="inspector-head">
            <div style={{ flex: 1, minWidth: 0 }}>
              <GlassSegmentedControl
                className="segmented-full"
                aria-label="抽屉视图切换"
                value={activeTab}
                onValueChange={(v) => setActiveTab(v as DrawerTab)}
                items={availableTabs.map((t) => ({
                  value: t,
                  label: t === 'metrics' ? 'AI 观测' : isGroup ? '群聊信息' : '聊天信息'
                }))}
              />
            </div>
            {closeDrawerButton}
          </div>
          <Divider />
        </>
      ) : null}

      {/* Tab 1: AI 观测（仅演练模式） */}
      {activeTab === 'metrics' && demoMode ? (
        <div className="inspector-body">
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <Text variant="subhead" emphasized style={{ margin: 0 }}>
              Agent 执行指标
            </Text>
            <Tooltip content="刷新观测">
              <GlassIconButton
                aria-label="刷新观测"
                variant="glass"
                controlSize="small"
                onClick={() => void loadAgentMetrics()}
              >
                <RefreshCw size={13} />
              </GlassIconButton>
            </Tooltip>
          </div>

          {metrics ? (
            <div className="kpi-grid">
              <Card padding={10} radius={16}>
                <Text variant="caption1" tone="secondary" style={{ margin: 0 }}>
                  总任务 / 完成
                </Text>
                <Text variant="headline" emphasized tabular style={{ margin: '4px 0 0' }}>
                  {metrics.totalTasks} / {metrics.doneCount}
                </Text>
              </Card>
              <Card padding={10} radius={16}>
                <Text variant="caption1" tone="secondary" style={{ margin: 0 }}>
                  平均 TTFT
                </Text>
                <Text variant="headline" emphasized tabular style={{ margin: '4px 0 0' }}>
                  {metrics.avgTtftMs != null ? `${Math.round(metrics.avgTtftMs)}ms` : '-'}
                </Text>
              </Card>
              <Card padding={10} radius={16}>
                <Text variant="caption1" tone="secondary" style={{ margin: 0 }}>
                  平均总耗时
                </Text>
                <Text variant="headline" emphasized tabular style={{ margin: '4px 0 0' }}>
                  {metrics.avgTotalMs != null ? `${Math.round(metrics.avgTotalMs)}ms` : '-'}
                </Text>
              </Card>
              <Card padding={10} radius={16}>
                <Text variant="caption1" tone="secondary" style={{ margin: 0 }}>
                  累计 Tokens
                </Text>
                <Text variant="headline" emphasized tabular style={{ margin: '4px 0 0' }}>
                  {(metrics.totalPromptTokens || 0) + (metrics.totalCompletionTokens || 0)}
                </Text>
              </Card>
            </div>
          ) : (
            <Text variant="footnote" tone="tertiary" style={{ margin: 0 }}>
              选择会话后自动加载 Agent 观测数据
            </Text>
          )}

          <Text variant="subhead" emphasized style={{ margin: '4px 0 0' }}>
            最近 Agent 任务
          </Text>
          {metrics?.recentTasks?.length ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {metrics.recentTasks.map((t) => (
                <Card key={t.id} padding={10} radius={16}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <span style={{ fontFamily: 'var(--font-mono)', fontSize: 12 }}>#{t.id.slice(-6)}</span>
                    <span className={`pill pill-${t.status}`}>{t.status}</span>
                  </div>
                  <div
                    className="tabular"
                    style={{ display: 'flex', gap: 10, fontSize: 11.5, color: 'var(--ink-muted)', marginTop: 4 }}
                  >
                    <span>步数 {t.currentStep}</span>
                    {t.ttftMs != null ? <span>TTFT {t.ttftMs}ms</span> : null}
                    {t.totalMs != null ? <span>总计 {t.totalMs}ms</span> : null}
                  </div>
                </Card>
              ))}
            </div>
          ) : (
            <Text variant="footnote" tone="tertiary" style={{ margin: 0 }}>
              暂无 Agent 执行记录
            </Text>
          )}

          <Text variant="subhead" emphasized style={{ margin: '4px 0 0' }}>
            群日程定时提醒（ZSet 延迟队列）
          </Text>
          {metrics?.reminders?.length ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {metrics.reminders.map((r) => (
                <Card key={r.id} padding={10} radius={16}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontWeight: 600, fontSize: 12.5 }}>
                      <Bell size={12} />
                      <span>{r.title}</span>
                    </span>
                    <span className={`pill pill-${r.status}`}>{r.status}</span>
                  </div>
                  <Text variant="footnote" tone="secondary" style={{ margin: '4px 0' }}>
                    {r.content}
                  </Text>
                  <div
                    className="tabular"
                    style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 11, color: 'var(--ink-muted)' }}
                  >
                    <Clock size={11} />
                    <span>{formatIsoDateTime(r.remindAt)}</span>
                  </div>
                </Card>
              ))}
            </div>
          ) : (
            <Text variant="footnote" tone="tertiary" style={{ margin: 0 }}>
              试试发送「@AI 15秒后提醒大家代码评审」，审批通过后将进入 Redis ZSet 延迟队列自动推送！
            </Text>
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
