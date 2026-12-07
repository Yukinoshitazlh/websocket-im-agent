import { Check, ShieldAlert, X } from 'lucide-react';
import type { ApprovalCardState } from '../types/im';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';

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
      <Card className="overflow-hidden">
        <div className="flex items-center gap-2 border-b border-sh-border px-3.5 py-2.5">
          <ShieldAlert size={15} className="shrink-0 text-warning-ink" />
          <span className="text-[12px] font-semibold text-foreground">操作确认</span>
          <Badge variant="warning" className="ml-auto">
            {actionLabel}
          </Badge>
        </div>

        <div className="px-3.5 py-3 text-[14px] leading-normal whitespace-pre-wrap text-foreground/85">
          {card.summary}
        </div>

        <div className="flex items-center gap-2 px-3.5 pb-3">
          {!card.decided ? (
            <>
              <Button variant="default" size="sm" onClick={() => onDecide(card, true)}>
                <Check size={13} />
                <span>确认</span>
              </Button>
              <Button variant="outline" size="sm" onClick={() => onDecide(card, false)}>
                <X size={13} />
                <span>取消</span>
              </Button>
            </>
          ) : (
            <span
              className="text-[12px] font-semibold"
              style={{ color: card.decided === 'approved' ? 'var(--color-success-ink)' : 'var(--color-danger-ink)' }}
            >
              {card.decided === 'approved'
                ? '已确认，正在处理...'
                : card.decided === 'failed'
                  ? '处理失败，请重试'
                  : '已取消'}
            </span>
          )}
        </div>
      </Card>
    </div>
  );
}
