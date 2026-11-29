import type { MouseEvent } from 'react';
import { X } from 'lucide-react';
import {
  GlassBadge,
  GlassIconButton,
  GlassSheet,
  List,
  ListRow,
  ListSection,
  Text
} from '@ttqtt/liquid-glass-react';
import { useChatStore } from '../stores/chat';
import { UserAvatar } from './UserAvatar';

interface ForwardModalProps {
  open: boolean;
  onClose: () => void;
}

export function ForwardModal({ open, onClose }: ForwardModalProps) {
  const conversations = useChatStore((s) => s.conversations);
  const selectedMsgIds = useChatStore((s) => s.selectedMsgIds);
  const sendForwardBundle = useChatStore((s) => s.sendForwardBundle);

  const handleForwardTo = (convId: string) => {
    const ok = sendForwardBundle(convId);
    if (ok) onClose();
  };

  const handleBackdropClick = (e: MouseEvent<HTMLDialogElement>) => {
    if (e.target !== e.currentTarget) return;
    const rect = e.currentTarget.getBoundingClientRect();
    if (e.clientX < rect.left || e.clientX > rect.right || e.clientY < rect.top || e.clientY > rect.bottom) {
      onClose();
    }
  };

  return (
    <GlassSheet
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      onClick={handleBackdropClick}
      detents={['medium', 'large']}
      defaultDetent="medium"
      title={`合并转发 ${selectedMsgIds.length} 条消息`}
      description="选择要发送的目标会话"
    >
      <span className="sheet-close-btn">
        <GlassIconButton aria-label="关闭转发窗口" variant="plain" controlSize="small" onClick={onClose}>
          <X size={16} />
        </GlassIconButton>
      </span>
      <div style={{ maxHeight: 360, overflowY: 'auto' }}>
        {conversations.length === 0 ? (
          <Text variant="footnote" tone="tertiary" style={{ textAlign: 'center', margin: '18px 0' }}>
            暂无可转发的会话
          </Text>
        ) : (
          <List variant="insetGrouped" className="glass-options-list">
            <ListSection>
              {conversations.map((c) => (
                <ListRow
                  key={c.id}
                  label={c.groupRemark || c.title}
                  secondaryLabel={c.type === 2 ? `群聊 (${c.memberCount || 2}人)` : '单聊会话'}
                  leading={
                    <UserAvatar
                      name={c.groupRemark || c.title}
                      src={c.type === 1 ? c.peerAvatar : null}
                      isGroup={c.type === 2}
                      size="sm"
                    />
                  }
                  accessory={<GlassBadge tone="accent">转发</GlassBadge>}
                  onSelect={() => handleForwardTo(c.id)}
                />
              ))}
            </ListSection>
          </List>
        )}
      </div>
    </GlassSheet>
  );
}
