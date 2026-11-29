import type { MouseEvent } from 'react';
import { X } from 'lucide-react';
import { GlassIconButton, GlassSheet, List, ListRow, ListSection } from '@ttqtt/liquid-glass-react';
import type { ForwardBundleMeta } from '../types/im';
import { formatDateDivider } from '../utils/format';
import { UserAvatar } from './UserAvatar';

interface BundleViewerModalProps {
  bundle: ForwardBundleMeta | null;
  onClose: () => void;
}

export function BundleViewerModal({ bundle, onClose }: BundleViewerModalProps) {
  const handleBackdropClick = (e: MouseEvent<HTMLDialogElement>) => {
    if (e.target !== e.currentTarget) return;
    const rect = e.currentTarget.getBoundingClientRect();
    if (e.clientX < rect.left || e.clientX > rect.right || e.clientY < rect.top || e.clientY > rect.bottom) {
      onClose();
    }
  };

  return (
    <GlassSheet
      open={Boolean(bundle)}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      onClick={handleBackdropClick}
      detents={['medium', 'large']}
      defaultDetent="large"
      title={bundle?.title || '聊天记录'}
      description={bundle ? `共 ${bundle.items.length} 条合并转发记录` : ''}
    >
      <span className="sheet-close-btn">
        <GlassIconButton aria-label="关闭记录视图" variant="plain" controlSize="small" onClick={onClose}>
          <X size={16} />
        </GlassIconButton>
      </span>
      <div style={{ maxHeight: '60vh', overflowY: 'auto' }}>
        {bundle ? (
          <List variant="insetGrouped" className="glass-options-list">
            <ListSection>
              {bundle.items.map((item, idx) => (
                <ListRow
                  key={idx}
                  label={item.senderNickname}
                  secondaryLabel={item.content}
                  value={formatDateDivider(item.createdAt)}
                  leading={<UserAvatar name={item.senderNickname} size="sm" />}
                />
              ))}
            </ListSection>
          </List>
        ) : null}
      </div>
    </GlassSheet>
  );
}
