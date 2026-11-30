import { useMemo } from 'react';
import { Square } from 'lucide-react';
import { GlassButton, GlassProgress, Text } from '@ttqtt/liquid-glass-react';
import type { AgentStreamState } from '../types/im';
import { renderMarkdownSafe } from '../utils/markdown';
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
          <Text variant="caption1" emphasized style={{ margin: 0, color: 'var(--ai)' }}>
            AI 助手
          </Text>
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            {stream.stage !== 'error' ? (
              <GlassProgress variant="circular" aria-label={stageLabel} style={{ width: 14, height: 14 }} />
            ) : null}
            <Text
              variant="caption1"
              tone={stream.stage === 'error' ? 'destructive' : 'secondary'}
              style={{ margin: 0 }}
            >
              {stageLabel}
            </Text>
          </span>
          {stream.stage !== 'error' ? (
            <GlassButton
              variant="destructive"
              controlSize="small"
              icon={<Square size={11} />}
              disabled={stream.stopping}
              onClick={() => onCancel(stream.taskId, stream.conversationId)}
            >
              {stream.stopping ? '中止中' : '停止生成'}
            </GlassButton>
          ) : null}
        </div>

        <div className="stream-bubble">
          {stream.text ? (
            <div className="md-body" dangerouslySetInnerHTML={{ __html: htmlContent }} />
          ) : (
            <Text variant="footnote" tone={stream.stage === 'error' ? 'destructive' : 'secondary'} style={{ margin: 0 }}>
              {fallbackBody}
            </Text>
          )}
        </div>
      </div>
    </div>
  );
}
