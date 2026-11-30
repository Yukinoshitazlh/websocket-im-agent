import { Check, ShieldAlert, X } from 'lucide-react';
import { GlassBadge, GlassButton, Text } from '@ttqtt/liquid-glass-react';
import type { ApprovalCardState } from '../types/im';

interface ApprovalCardProps {
  card: ApprovalCardState;
  onDecide: (card: ApprovalCardState, approved: boolean) => void;
}

const ACTION_LABELS: Record<string, string> = {
  create_group_reminder: '群日程提醒'
};

export function ApprovalCard({ card, onDecide }: ApprovalCardProps) {
  const actionLabel = ACTION_LABELS[card.actionName] || card.actionName;
  return (
    <div className="approval-wrap">
      <div className="approval-card">
        <div className="approval-head">
          <ShieldAlert size={15} />
          <span>操作确认</span>
          <span style={{ marginLeft: 'auto' }}>
            <GlassBadge tone="neutral">{actionLabel}</GlassBadge>
          </span>
        </div>

        <Text variant="footnote" style={{ margin: 0, whiteSpace: 'pre-wrap' }}>
          {card.summary}
        </Text>

        <div className="approval-footer">
          {!card.decided ? (
            <>
              <GlassButton
                variant="glassProminent"
                chroma
                controlSize="small"
                tint="#138A47"
                tintContrast="#FFFFFF"
                icon={<Check size={13} />}
                onClick={() => onDecide(card, true)}
              >
                确认
              </GlassButton>
              <GlassButton
                variant="glass"
                controlSize="small"
                icon={<X size={13} />}
                onClick={() => onDecide(card, false)}
              >
                取消
              </GlassButton>
            </>
          ) : (
            <Text
              variant="caption1"
              emphasized
              style={{ margin: 0, color: card.decided === 'approved' ? 'var(--ok)' : 'var(--danger)' }}
            >
              {card.decided === 'approved'
                ? '已确认，正在处理...'
                : card.decided === 'failed'
                  ? '处理失败，请重试'
                  : '已取消'}
            </Text>
          )}
        </div>
      </div>
    </div>
  );
}
