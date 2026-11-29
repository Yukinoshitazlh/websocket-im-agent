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

export function AgentStreamCard({ stream, onCancel }: AgentStreamCardProps) {
  const stageLabel = useMemo(() => {
    if (stream.stopping) return '正在中断生成...';
    switch (stream.stage) {
      case 'thinking':
        return '正在规划思路...';
      case 'tool_call':
        return `正在调用工具：${stream.toolName || 'tool'}`;
      case 'delta':
        return 'SSE 流式生成中...';
      case 'error':
        return stream.errorMessage || '执行异常';
      default:
        return '处理中...';
    }
  }, [stream.stopping, stream.stage, stream.toolName, stream.errorMessage]);

  const htmlContent = useMemo(() => renderMarkdownSafe(stream.text), [stream.text]);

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
            <Text variant="footnote" tone="secondary" style={{ margin: 0 }}>
              {stageLabel}
            </Text>
          )}
        </div>
      </div>
    </div>
  );
}
