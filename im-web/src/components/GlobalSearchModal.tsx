import { useEffect, useRef, useState } from 'react';
import { FileText, MessageSquare, Search, Users } from 'lucide-react';
import { GlassBadge, GlassDialog, SearchField, Text } from '@ttqtt/liquid-glass-react';
import { useChatStore } from '../stores/chat';
import { formatTimeShort } from '../utils/format';
import { UserAvatar } from './UserAvatar';

interface GlobalSearchModalProps {
  open: boolean;
  onClose: () => void;
  onJumpToConversationSeq: (conversationId: string, seq: number) => void;
}

export function GlobalSearchModal({
  open,
  onClose,
  onJumpToConversationSeq
}: GlobalSearchModalProps) {
  const result = useChatStore((s) => s.globalSearchResult);
  const loading = useChatStore((s) => s.globalSearchLoading);
  const globalSearch = useChatStore((s) => s.globalSearch);
  const clearGlobalSearch = useChatStore((s) => s.clearGlobalSearch);
  const startDirect = useChatStore((s) => s.startDirect);
  const selectConversation = useChatStore((s) => s.selectConversation);
  const setNavTab = useChatStore((s) => s.setNavTab);
  const pushToast = useChatStore((s) => s.pushToast);

  const [keyword, setKeyword] = useState('');
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    if (!open) {
      if (timerRef.current) window.clearTimeout(timerRef.current);
      setKeyword('');
      clearGlobalSearch();
    }
  }, [open, clearGlobalSearch]);

  useEffect(() => {
    return () => {
      if (timerRef.current) window.clearTimeout(timerRef.current);
    };
  }, []);

  const handleChange = (val: string) => {
    setKeyword(val);
    if (timerRef.current) window.clearTimeout(timerRef.current);
    if (!val.trim()) {
      clearGlobalSearch();
      return;
    }
    timerRef.current = window.setTimeout(() => {
      void globalSearch(val);
    }, 220);
  };

  const hasAnyHit =
    result &&
    (result.friends.length > 0 ||
      result.conversations.length > 0 ||
      result.messages.length > 0 ||
      result.files.length > 0);

  return (
    <GlassDialog
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      title="全局聚合搜索"
      description="跨所有私聊与群聊检索联系人、会话、历史消息与文件（支持服务端静态加密消息检索）"
      className="global-search-dialog"
    >
      <div className="global-search-body">
        <SearchField
          aria-label="全局搜索关键词"
          placeholder="输入关键词检索好友、群聊、聊天记录或文件名..."
          value={keyword}
          onValueChange={handleChange}
          autoFocus
        />

        <div className="global-search-results">
          {!keyword.trim() ? (
            <div className="global-search-empty">
              <Search size={26} style={{ opacity: 0.45 }} />
              <Text variant="footnote" tone="tertiary" style={{ margin: 0 }}>
                随时按 Ctrl+K / Cmd+K 呼出全局搜索 · 端到端私密加密消息不参与服务端索引
              </Text>
            </div>
          ) : loading ? (
            <div className="global-search-empty">
              <Text variant="footnote" tone="secondary" style={{ margin: 0 }}>
                正在跨会话检索中...
              </Text>
            </div>
          ) : !hasAnyHit ? (
            <div className="global-search-empty">
              <Text variant="footnote" tone="tertiary" style={{ margin: 0 }}>
                未找到与「{keyword.trim()}」匹配的联系人、会话、消息或文件
              </Text>
            </div>
          ) : (
            <>
              {result.friends.length > 0 ? (
                <section className="gs-section">
                  <div className="gs-section-head">
                    <Users size={13} />
                    <span>联系人</span>
                    <GlassBadge tone="neutral">{result.friends.length}</GlassBadge>
                  </div>
                  <div className="gs-list">
                    {result.friends.map((u) => (
                      <button
                        key={`gs-f-${u.id}`}
                        type="button"
                        className="gs-row"
                        onClick={async () => {
                          try {
                            setNavTab('chats');
                            await startDirect(u.id);
                            onClose();
                          } catch (e: any) {
                            pushToast(e?.message || '发起私聊失败', 'error');
                          }
                        }}
                      >
                        <UserAvatar name={u.nickname} seed={u.username} src={u.avatar} size="sm" />
                        <div className="gs-row-main">
                          <strong>{u.nickname}</strong>
                          <small>@{u.username}</small>
                        </div>
                      </button>
                    ))}
                  </div>
                </section>
              ) : null}

              {result.conversations.length > 0 ? (
                <section className="gs-section">
                  <div className="gs-section-head">
                    <MessageSquare size={13} />
                    <span>会话与群聊</span>
                    <GlassBadge tone="neutral">{result.conversations.length}</GlassBadge>
                  </div>
                  <div className="gs-list">
                    {result.conversations.map((c) => (
                      <button
                        key={`gs-c-${c.id}`}
                        type="button"
                        className="gs-row"
                        onClick={async () => {
                          setNavTab('chats');
                          await selectConversation(c.id);
                          onClose();
                        }}
                      >
                        <UserAvatar
                          name={c.groupRemark || c.title}
                          src={c.type === 1 ? c.peerAvatar : null}
                          isGroup={c.type === 2}
                          size="sm"
                        />
                        <div className="gs-row-main">
                          <strong>{c.groupRemark || c.title}</strong>
                          <small>{c.lastMsgPreview || (c.type === 2 ? '群聊' : '私聊')}</small>
                        </div>
                      </button>
                    ))}
                  </div>
                </section>
              ) : null}

              {result.messages.length > 0 ? (
                <section className="gs-section">
                  <div className="gs-section-head">
                    <Search size={13} />
                    <span>历史聊天记录</span>
                    <GlassBadge tone="accent">{result.messages.length}</GlassBadge>
                  </div>
                  <div className="gs-list">
                    {result.messages.map((m) => (
                      <button
                        key={`gs-m-${m.id}`}
                        type="button"
                        className="gs-row"
                        onClick={() => {
                          setNavTab('chats');
                          onClose();
                          onJumpToConversationSeq(m.conversationId, m.seq);
                        }}
                      >
                        <UserAvatar name={m.senderNickname} size="sm" />
                        <div className="gs-row-main">
                          <div className="gs-row-top">
                            <strong>{m.conversationTitle}</strong>
                            <span className="gs-time tabular">{formatTimeShort(m.createdAt)}</span>
                          </div>
                          <small>
                            {m.senderNickname}: {m.content}
                          </small>
                        </div>
                      </button>
                    ))}
                  </div>
                </section>
              ) : null}

              {result.files.length > 0 ? (
                <section className="gs-section">
                  <div className="gs-section-head">
                    <FileText size={13} />
                    <span>文件与媒体</span>
                    <GlassBadge tone="neutral">{result.files.length}</GlassBadge>
                  </div>
                  <div className="gs-list">
                    {result.files.map((f) => (
                      <button
                        key={`gs-file-${f.id}`}
                        type="button"
                        className="gs-row"
                        onClick={() => {
                          setNavTab('chats');
                          onClose();
                          onJumpToConversationSeq(f.conversationId, f.seq);
                        }}
                      >
                        <div className="gs-file-icon">
                          <FileText size={16} />
                        </div>
                        <div className="gs-row-main">
                          <div className="gs-row-top">
                            <strong>{f.content}</strong>
                            <span className="gs-time tabular">{formatTimeShort(f.createdAt)}</span>
                          </div>
                          <small>
                            来自「{f.conversationTitle}」· {f.senderNickname}
                          </small>
                        </div>
                      </button>
                    ))}
                  </div>
                </section>
              ) : null}
            </>
          )}
        </div>
      </div>
    </GlassDialog>
  );
}
