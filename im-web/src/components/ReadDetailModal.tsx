import { useMemo, type MouseEvent } from 'react';
import { CheckCheck, Clock, X } from 'lucide-react';
import {
  GlassBadge,
  GlassIconButton,
  GlassSheet,
  List,
  ListRow,
  ListSection,
  Text
} from '@ttqtt/liquid-glass-react';
import type { ChatMessage, ConversationMember } from '../types/im';
import { UserAvatar } from './UserAvatar';

interface ReadDetailModalProps {
  message: ChatMessage | null;
  members: ConversationMember[];
  onClose: () => void;
}

export function ReadDetailModal({ message, members, onClose }: ReadDetailModalProps) {
  const { readMembers, unreadMembers } = useMemo(() => {
    if (!message) return { readMembers: [], unreadMembers: [] };
    const others = members.filter((m) => String(m.userId) !== String(message.senderId));
    return {
      readMembers: others.filter((m) => (m.lastReadSeq || 0) >= message.seq),
      unreadMembers: others.filter((m) => (m.lastReadSeq || 0) < message.seq)
    };
  }, [message, members]);

  const handleBackdropClick = (e: MouseEvent<HTMLDialogElement>) => {
    if (e.target !== e.currentTarget) return;
    const rect = e.currentTarget.getBoundingClientRect();
    if (e.clientX < rect.left || e.clientX > rect.right || e.clientY < rect.top || e.clientY > rect.bottom) {
      onClose();
    }
  };

  return (
    <GlassSheet
      open={Boolean(message)}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      onClick={handleBackdropClick}
      detents={['medium', 'large']}
      defaultDetent="medium"
      title="消息已读详情"
      description={message ? `消息序号 #${message.seq}` : ''}
    >
      <span className="sheet-close-btn">
        <GlassIconButton aria-label="关闭已读详情" variant="plain" controlSize="small" onClick={onClose}>
          <X size={16} />
        </GlassIconButton>
      </span>
      <div className="dialog-stack">
        <div style={{ display: 'flex', gap: 8 }}>
          <GlassBadge tone="accent">已读 {readMembers.length} 人</GlassBadge>
          <GlassBadge tone="neutral">未读 {unreadMembers.length} 人</GlassBadge>
        </div>

        <div className="read-columns">
          <div className="read-col">
            <div style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontWeight: 700, fontSize: 12, color: 'var(--ok)' }}>
              <CheckCheck size={13} />
              <span>已读 ({readMembers.length})</span>
            </div>
            {readMembers.length === 0 ? (
              <Text variant="footnote" tone="tertiary" style={{ textAlign: 'center', margin: '16px 0' }}>
                暂无人已读
              </Text>
            ) : (
              <List variant="insetGrouped" className="glass-options-list">
                <ListSection>
                  {readMembers.map((m) => (
                    <ListRow
                      key={m.userId}
                      label={m.nickname}
                      secondaryLabel="已读"
                      leading={<UserAvatar name={m.nickname} seed={m.username} src={m.avatar} online={m.online} size="sm" />}
                    />
                  ))}
                </ListSection>
              </List>
            )}
          </div>

          <div className="read-col">
            <div style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontWeight: 700, fontSize: 12, color: 'var(--ink-secondary)' }}>
              <Clock size={13} />
              <span>未读 ({unreadMembers.length})</span>
            </div>
            {unreadMembers.length === 0 ? (
              <Text variant="footnote" tone="tertiary" style={{ textAlign: 'center', margin: '16px 0' }}>
                全员已读
              </Text>
            ) : (
              <List variant="insetGrouped" className="glass-options-list">
                <ListSection>
                  {unreadMembers.map((m) => (
                    <ListRow
                      key={m.userId}
                      label={m.nickname}
                      secondaryLabel={m.online ? '在线' : '离线'}
                      leading={<UserAvatar name={m.nickname} seed={m.username} src={m.avatar} online={m.online} size="sm" />}
                    />
                  ))}
                </ListSection>
              </List>
            )}
          </div>
        </div>
      </div>
    </GlassSheet>
  );
}
