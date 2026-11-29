import { Check, ShieldAlert, X } from 'lucide-react';
import { GlassBadge, GlassButton, Text } from '@ttqtt/liquid-glass-react';
import type { ApprovalCardState } from '../types/im';

interface ApprovalCardProps {
  card: ApprovalCardState;
  onDecide: (card: ApprovalCardState, approved: boolean) => void;
}

export function ApprovalCard({ card, onDecide }: ApprovalCardProps) {
  return (
    <div className="approval-wrap">
      <div className="approval-card">
        <div className="approval-head">
          <ShieldAlert size={15} />
          <span>高风险动作人工审批（Human-in-the-Loop）</span>
          <span style={{ marginLeft: 'auto' }}>
            <GlassBadge tone="neutral">{card.actionName}</GlassBadge>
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
                同意执行
              </GlassButton>
              <GlassButton
                variant="glass"
                controlSize="small"
                icon={<X size={13} />}
                onClick={() => onDecide(card, false)}
              >
                拒绝
              </GlassButton>
            </>
          ) : (
            <Text
              variant="caption1"
              emphasized
              style={{ margin: 0, color: card.decided === 'approved' ? 'var(--ok)' : 'var(--danger)' }}
            >
              {card.decided === 'approved' ? '已同意，正在恢复 Agent 执行...' : '已拒绝该高风险动作'}
            </Text>
          )}
        </div>
      </div>
    </div>
  );
}
