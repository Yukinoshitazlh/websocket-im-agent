import { useEffect, useMemo, useRef, useState } from 'react';
import { Check, MessageCircle, UserCheck, UserPlus, Users } from 'lucide-react';
import {
  DisclosureGroup,
  Divider,
  GlassBadge,
  GlassButton,
  GlassIconButton,
  GlassSegmentedControl,
  GlassSurface,
  MaterialView,
  ScrollEdge,
  SearchField,
  Text,
  Tooltip
} from '@ttqtt/liquid-glass-react';
import { useChatStore } from '../stores/chat';
import type { UserProfile } from '../types/im';
import { groupByInitial } from '../utils/pinyin';
import { UserAvatar } from './UserAvatar';

export function ContactsPanel() {
  const friends = useChatStore((s) => s.friends);
  const friendRequests = useChatStore((s) => s.friendRequests);
  const blockedUsers = useChatStore((s) => s.blockedUsers);

  const loadContactsData = useChatStore((s) => s.loadContactsData);
  const searchUsers = useChatStore((s) => s.searchUsers);
  const openProfile = useChatStore((s) => s.openProfile);
  const sendFriendRequest = useChatStore((s) => s.sendFriendRequest);
  const acceptFriendRequest = useChatStore((s) => s.acceptFriendRequest);
  const rejectFriendRequest = useChatStore((s) => s.rejectFriendRequest);
  const startDirect = useChatStore((s) => s.startDirect);
  const setNavTab = useChatStore((s) => s.setNavTab);
  const unblockUser = useChatStore((s) => s.unblockUser);
  const pushToast = useChatStore((s) => s.pushToast);

  const [searchKeyword, setSearchKeyword] = useState('');
  const [searchHits, setSearchHits] = useState<UserProfile[]>([]);
  const [searching, setSearching] = useState(false);
  const [friendFilter, setFriendFilter] = useState<'all' | 'online'>('all');
  const [busyId, setBusyId] = useState<string | null>(null);
  const [highlightedLetter, setHighlightedLetter] = useState<string | null>(null);

  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const searchTimerRef = useRef<number | null>(null);
  const highlightTimerRef = useRef<number | null>(null);

  const incomingPending = useMemo(
    () => friendRequests.filter((r) => r.direction === 'INCOMING' && r.status === 'PENDING'),
    [friendRequests]
  );

  const handledOrOutgoing = useMemo(
    () => friendRequests.filter((r) => !(r.direction === 'INCOMING' && r.status === 'PENDING')).slice(0, 10),
    [friendRequests]
  );

  const totalRequestRecords = incomingPending.length + handledOrOutgoing.length;

  const [newFriendsOpen, setNewFriendsOpen] = useState(incomingPending.length > 0);
  const prevPendingRef = useRef(incomingPending.length);

  useEffect(() => {
    if (incomingPending.length > 0 && prevPendingRef.current === 0) {
      setNewFriendsOpen(true);
    } else if (incomingPending.length === 0 && prevPendingRef.current > 0) {
      setNewFriendsOpen(false);
    }
    prevPendingRef.current = incomingPending.length;
  }, [incomingPending.length]);

  useEffect(() => {
    void loadContactsData({ force: false });
    return () => {
      if (searchTimerRef.current) window.clearTimeout(searchTimerRef.current);
      if (highlightTimerRef.current) window.clearTimeout(highlightTimerRef.current);
    };
  }, [loadContactsData]);

  const onlineFriendCount = useMemo(() => friends.filter((f) => Boolean(f.online)).length, [friends]);

  const visibleFriends = useMemo(
    () => (friendFilter === 'online' ? friends.filter((f) => Boolean(f.online)) : friends),
    [friends, friendFilter]
  );

  const friendGroups = useMemo(
    () => groupByInitial(visibleFriends, (f) => f.nickname || f.username),
    [visibleFriends]
  );

  const availableLetters = useMemo(() => friendGroups.map((g) => g.letter), [friendGroups]);

  const scrollToLetter = (letter: string) => {
    const container = scrollContainerRef.current;
    if (!container) return;
    const target = container.querySelector<HTMLElement>(`[data-alpha-group="${letter}"]`);
    if (!target) return;
    target.scrollIntoView({ behavior: 'smooth', block: 'start' });
    setHighlightedLetter(letter);
    if (highlightTimerRef.current) window.clearTimeout(highlightTimerRef.current);
    highlightTimerRef.current = window.setTimeout(() => setHighlightedLetter(null), 1100);
  };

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
        setSearchHits(await searchUsers(kw));
      } catch {
        setSearchHits([]);
      } finally {
        setSearching(false);
      }
    }, 220);
  };

  const handleSendRequest = async (user: UserProfile) => {
    setBusyId(user.id);
    try {
      await sendFriendRequest(user.id, '');
      if (searchKeyword.trim()) {
        setSearchHits(await searchUsers(searchKeyword.trim()));
      }
    } finally {
      setBusyId(null);
    }
  };

  const handleAccept = async (requestId: string) => {
    setBusyId(requestId);
    try {
      await acceptFriendRequest(requestId);
      if (searchKeyword.trim()) {
        setSearchHits(await searchUsers(searchKeyword.trim()));
      }
    } finally {
      setBusyId(null);
    }
  };

  const handleReject = async (requestId: string) => {
    setBusyId(requestId);
    try {
      await rejectFriendRequest(requestId);
    } finally {
      setBusyId(null);
    }
  };

  const handleStartChat = async (userId: string) => {
    try {
      await startDirect(userId);
      setNavTab('chats');
    } catch (e: any) {
      pushToast(e.message || '打开私聊失败', 'error');
    }
  };

  const handleUnblock = async (userId: string) => {
    setBusyId(userId);
    try {
      await unblockUser(userId);
    } finally {
      setBusyId(null);
    }
  };

  return (
    <MaterialView thickness="thin" radius={24} className="pane-surface contacts-pane" role="complementary" aria-label="通讯录">
      <div className="contacts-head">
        <div className="head-bar">
          <div className="head-title">
            <Users size={16} />
            <span>通讯录</span>
          </div>
          {friends.length > 0 ? (
            <span className="online-chip tabular" title="当前在线好友数">
              <i className="live-dot" />
              <span>
                {onlineFriendCount}/{friends.length} 在线
              </span>
            </span>
          ) : null}
        </div>

        <SearchField
          aria-label="搜索账号、昵称或邮箱添加好友"
          placeholder="搜索账号、昵称或邮箱添加好友..."
          value={searchKeyword}
          onValueChange={handleSearchChange}
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              setSearchKeyword('');
              setSearchHits([]);
            }
          }}
        />
      </div>

      <Divider />

      <div className="contacts-body">
        <ScrollEdge targetRef={scrollContainerRef} edge="top" variant="soft" height={22} />
        <ScrollEdge targetRef={scrollContainerRef} edge="bottom" variant="soft" height={18} />
        <div ref={scrollContainerRef} className="contacts-scroll">
          {/* 搜索添加新朋友结果 */}
          {searchKeyword.trim() ? (
            <MaterialView thickness="regular" radius={18} className="contacts-search-sheet">
              <Text variant="caption1" emphasized tone="secondary" style={{ margin: '0 0 6px 4px' }}>
                搜索结果
              </Text>
              {searching ? (
                <Text variant="footnote" tone="tertiary" style={{ textAlign: 'center', margin: '8px 0' }}>
                  搜索中...
                </Text>
              ) : searchHits.length === 0 ? (
                <Text variant="footnote" tone="tertiary" style={{ textAlign: 'center', margin: '8px 0' }}>
                  未找到匹配用户
                </Text>
              ) : (
                <div className="contact-list-inner">
                  {searchHits.map((u) => (
                    <div key={u.id} className="contact-row-card">
                      <div className="user-main" onClick={() => void openProfile(u.id)}>
                        <UserAvatar name={u.nickname} seed={u.username} src={u.avatar} size="sm" clickable />
                        <div className="user-meta">
                          <strong>{u.nickname}</strong>
                          <small>@{u.username}</small>
                        </div>
                      </div>
                      <div>
                        {u.relationStatus === 'FRIEND' ? (
                          <GlassButton
                            variant="glassProminent"
                            controlSize="small"
                            icon={<MessageCircle size={12} />}
                            onClick={() => void handleStartChat(u.id)}
                          >
                            发消息
                          </GlassButton>
                        ) : u.relationStatus === 'PENDING_IN' && u.pendingRequestId ? (
                          <GlassButton
                            variant="glassProminent"
                            controlSize="small"
                            icon={<Check size={12} />}
                            disabled={busyId === u.pendingRequestId}
                            onClick={() => void handleAccept(u.pendingRequestId!)}
                          >
                            同意
                          </GlassButton>
                        ) : u.relationStatus === 'PENDING_OUT' ? (
                          <GlassBadge tone="neutral">已申请</GlassBadge>
                        ) : u.relationStatus === 'BLOCKED' ? (
                          <GlassBadge tone="notification">已拉黑</GlassBadge>
                        ) : (
                          <GlassButton
                            variant="glass"
                            controlSize="small"
                            icon={<UserPlus size={12} />}
                            disabled={busyId === u.id}
                            onClick={() => void handleSendRequest(u)}
                          >
                            加好友
                          </GlassButton>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </MaterialView>
          ) : null}

          {/* 新的朋友（Liquid Glass DisclosureGroup） */}
          <DisclosureGroup
            label={
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                <span>新的朋友</span>
                {incomingPending.length > 0 ? (
                  <GlassBadge count={incomingPending.length} tone="notification" aria-label={`${incomingPending.length} 条新邀请`} />
                ) : totalRequestRecords > 0 ? (
                  <GlassBadge count={totalRequestRecords} tone="neutral" aria-label={`${totalRequestRecords} 条历史记录`} />
                ) : null}
              </span>
            }
            open={newFriendsOpen}
            onOpenChange={setNewFriendsOpen}
          >
            <div className="contact-list-inner">
              {totalRequestRecords === 0 ? (
                <Text variant="footnote" tone="tertiary" style={{ textAlign: 'center', margin: '6px 0' }}>
                  暂无好友申请记录
                </Text>
              ) : null}

              {incomingPending.map((req) => (
                <div key={req.id} className="contact-row-card">
                  <div className="user-main" onClick={() => void openProfile(req.peerUserId)}>
                    <UserAvatar name={req.peerNickname} seed={req.peerUsername} src={req.peerAvatar} size="sm" clickable />
                    <div className="user-meta">
                      <strong>{req.peerNickname}</strong>
                      <small>{req.remark || '请求添加你为好友'}</small>
                    </div>
                  </div>
                  <div style={{ display: 'inline-flex', gap: 4 }}>
                    <GlassButton
                      variant="glassProminent"
                      controlSize="small"
                      disabled={busyId === req.id}
                      onClick={() => void handleAccept(req.id)}
                    >
                      同意
                    </GlassButton>
                    <GlassButton
                      variant="glass"
                      controlSize="small"
                      disabled={busyId === req.id}
                      onClick={() => void handleReject(req.id)}
                    >
                      拒绝
                    </GlassButton>
                  </div>
                </div>
              ))}

              {handledOrOutgoing.map((req) => (
                <div key={req.id} className="contact-row-card">
                  <div className="user-main" onClick={() => void openProfile(req.peerUserId)}>
                    <UserAvatar name={req.peerNickname} seed={req.peerUsername} src={req.peerAvatar} size="sm" clickable />
                    <div className="user-meta">
                      <strong>{req.peerNickname}</strong>
                      <small>
                        {req.direction === 'OUTGOING' ? '我发起的申请' : '收到申请'}
                        {req.remark ? ` · ${req.remark}` : ''}
                      </small>
                    </div>
                  </div>
                  <GlassBadge tone={req.status === 'ACCEPTED' ? 'accent' : 'neutral'}>
                    {req.status === 'PENDING' ? '等待验证' : req.status === 'ACCEPTED' ? '已添加' : '已拒绝'}
                  </GlassBadge>
                </div>
              ))}
            </div>
          </DisclosureGroup>

          {/* 我的好友（保留创意杂志风 A–Z 拼音目录 + Liquid Glass 分段筛选） */}
          <section className="friends-section">
            <div className="friends-header">
              <div className="friends-title-group">
                <Text variant="caption1" emphasized tone="secondary" style={{ margin: 0 }}>
                  我的好友
                </Text>
                <GlassBadge count={visibleFriends.length} tone="neutral" aria-label={`共 ${visibleFriends.length} 位好友`} />
              </div>

              {friends.length > 0 ? (
                <div style={{ width: 120 }}>
                  <GlassSegmentedControl
                    className="segmented-full"
                    aria-label="筛选好友状态"
                    value={friendFilter}
                    onValueChange={(v) => setFriendFilter(v as 'all' | 'online')}
                    items={[
                      { value: 'all', label: '全部' },
                      { value: 'online', label: '在线' }
                    ]}
                  />
                </div>
              ) : null}
            </div>

            {friends.length === 0 ? (
              <Text variant="footnote" tone="tertiary" style={{ textAlign: 'center', padding: '14px 8px', margin: 0 }}>
                还没有好友，在上方搜索账号或邮箱添加吧
              </Text>
            ) : friendGroups.length === 0 ? (
              <Text variant="footnote" tone="tertiary" style={{ textAlign: 'center', padding: '14px 8px', margin: 0 }}>
                当前暂无在线好友
              </Text>
            ) : (
              <div className="alpha-directory">
                {friendGroups.map((group) => (
                  <div
                    key={group.letter}
                    data-alpha-group={group.letter}
                    className={`alpha-group${highlightedLetter === group.letter ? ' is-highlighted' : ''}`}
                  >
                    <div className="alpha-gutter">
                      <span className="alpha-stamp">{group.letter}</span>
                      <span className="alpha-spine" />
                    </div>

                    <div className="alpha-rows">
                      {group.items.map((f) => (
                        <div key={f.id} className="friend-item" onClick={() => void openProfile(f.id)}>
                          <UserAvatar
                            name={f.nickname}
                            seed={f.username}
                            src={f.avatar}
                            online={Boolean(f.online)}
                            size="sm"
                            clickable
                          />
                          <div className="friend-meta">
                            <strong className="friend-name">{f.nickname}</strong>
                            {f.statusText ? (
                              <small className="friend-sub">
                                {f.statusEmoji ? <span>{f.statusEmoji}</span> : null}
                                <span>{f.statusText}</span>
                              </small>
                            ) : (
                              <small className="friend-sub">@{f.username}</small>
                            )}
                          </div>
                          <Tooltip content="发消息">
                            <GlassIconButton
                              aria-label={`给 ${f.nickname} 发消息`}
                              variant="glass"
                              refraction={16}
                              className="floating-crystal-pill"
                              controlSize="small"
                              onClick={(e) => {
                                e.stopPropagation();
                                void handleStartChat(f.id);
                              }}
                            >
                              <MessageCircle size={14} />
                            </GlassIconButton>
                          </Tooltip>
                        </div>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>

          {/* 黑名单（Liquid Glass DisclosureGroup） */}
          <DisclosureGroup
            label={
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                <span>黑名单</span>
                <GlassBadge count={blockedUsers.length} tone="neutral" aria-label={`黑名单共 ${blockedUsers.length} 人`} />
              </span>
            }
          >
            <div className="contact-list-inner">
              {blockedUsers.length === 0 ? (
                <Text variant="footnote" tone="tertiary" style={{ textAlign: 'center', margin: '6px 0' }}>
                  黑名单为空
                </Text>
              ) : (
                blockedUsers.map((b) => (
                  <div key={b.id} className="contact-row-card">
                    <div className="user-main" onClick={() => void openProfile(b.id)}>
                      <UserAvatar name={b.nickname} seed={b.username} src={b.avatar} size="sm" />
                      <div className="user-meta">
                        <strong>{b.nickname}</strong>
                        <small>@{b.username}</small>
                      </div>
                    </div>
                    <GlassButton
                      variant="glass"
                      controlSize="small"
                      icon={<UserCheck size={12} />}
                      disabled={busyId === b.id}
                      onClick={() => void handleUnblock(b.id)}
                    >
                      解除
                    </GlassButton>
                  </div>
                ))
              )}
            </div>
          </DisclosureGroup>
        </div>

        {/* iPhone 通讯录风格悬浮字母指示气泡 */}
        {highlightedLetter ? (
          <GlassSurface
            size="small"
            radius={18}
            refraction={20}
            className="floating-crystal-pill alpha-hud"
            aria-hidden="true"
          >
            {highlightedLetter}
          </GlassSurface>
        ) : null}

        {/* 右侧悬浮快捷字母索引轨 */}
        {!searchKeyword.trim() && availableLetters.length >= 2 ? (
          <nav className="alpha-rail" aria-label="好友首字母快捷定位">
            {availableLetters.map((letter) => (
              <button
                key={letter}
                type="button"
                className={`alpha-rail-btn${highlightedLetter === letter ? ' active' : ''}`}
                title={`跳转到 ${letter}`}
                onClick={() => scrollToLetter(letter)}
              >
                {letter}
              </button>
            ))}
          </nav>
        ) : null}
      </div>
    </MaterialView>
  );
}
