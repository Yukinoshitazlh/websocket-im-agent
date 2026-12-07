import { useMemo } from 'react';
import { Loader2, Sparkles, Square } from 'lucide-react';
import type { AgentStreamState } from '../types/im';
import { renderMarkdownSafe } from '../utils/markdown';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { UserAvatar } from './UserAvatar';

interface AgentStreamCardProps {
  stream: AgentStreamState;
  onCancel: (taskId: string, conversationId: string) => void;
}

const TOOL_LABELS: Record<string, string> = {
  search_chat_history: '查阅会话记录',
  create_group_reminder: '设置群提醒'
};

export function AgentStreamCard({ stream, onCancel }: AgentStreamCardProps) {
  const stageLabel = useMemo(() => {
    if (stream.stopping) return '正在停止...';
    switch (stream.stage) {
      case 'thinking':
        return '思考中...';
      case 'tool_call':
        return `正在${TOOL_LABELS[stream.toolName || ''] || '处理请求'}...`;
      case 'delta':
        return '正在回复...';
      case 'error':
        return '回复失败';
      default:
        return '处理中...';
    }
  }, [stream.stopping, stream.stage, stream.toolName]);

  const htmlContent = useMemo(() => renderMarkdownSafe(stream.text), [stream.text]);
  const fallbackBody =
    stream.stage === 'error' ? stream.errorMessage || '请求处理失败，请检查 AI 模型配置后重试' : stageLabel;

  return (
    <div className="stream-row">
      <UserAvatar name="AI 助手" isAi size="sm" />

      <div className="stream-col">
        <div className="stream-head">
          <span className="text-[12px] font-semibold text-ai-ink">AI 助手</span>
          {stream.stage !== 'error' ? (
            <Button
              variant="destructiveSubtle"
              size="sm"
              className="ml-auto h-6 px-2.5 text-[12px]"
              disabled={stream.stopping}
              onClick={() => onCancel(stream.taskId, stream.conversationId)}
            >
              <Square size={10} />
              <span>{stream.stopping ? '中止中' : '停止生成'}</span>
            </Button>
          ) : null}
        </div>

        <Card className="overflow-hidden border-l-2 border-l-ai-fill">
          <div className="flex items-center justify-between gap-2 border-b border-sh-border bg-ai-subtle px-3.5 py-2">
            <span className="inline-flex items-center gap-1.5 text-[12px] font-semibold text-ai-subtle-ink">
              <Sparkles size={13} />
              <span>AI 协同输出</span>
            </span>
            <Badge variant={stream.stage === 'error' ? 'danger' : 'ai'}>
              {stream.stage !== 'error' ? <Loader2 size={11} className="animate-spin" /> : null}
              <span>{stageLabel}</span>
            </Badge>
          </div>

          <div className="px-3.5 py-3 text-[14px] leading-normal text-foreground">
            {stream.text ? (
              <div className="md-body" dangerouslySetInnerHTML={{ __html: htmlContent }} />
            ) : (
              <p
                className="m-0 text-[14px]"
                style={{ color: stream.stage === 'error' ? 'var(--color-danger-ink)' : 'var(--color-text-secondary)' }}
              >
                {fallbackBody}
              </p>
            )}
          </div>
        </Card>
      </div>
    </div>
  );
}
