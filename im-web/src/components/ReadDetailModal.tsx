import { useMemo } from 'react';
import { CheckCheck, Clock } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog';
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

  return (
    <Dialog
      open={Boolean(message)}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <DialogContent className="max-w-[540px]">
        <DialogHeader>
          <DialogTitle>消息已读详情</DialogTitle>
          {message ? <DialogDescription className="tabular">消息序号 #{message.seq}</DialogDescription> : null}
        </DialogHeader>

        <div className="flex flex-col gap-3">
          <div className="flex items-center gap-2">
            <Badge variant="success">已读 {readMembers.length} 人</Badge>
            <Badge variant="default">未读 {unreadMembers.length} 人</Badge>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="flex flex-col gap-2">
              <div className="inline-flex items-center gap-1.5 text-[12px] font-semibold text-success-ink">
                <CheckCheck size={13} />
                <span className="tabular">已读 ({readMembers.length})</span>
              </div>
              <div className="flex max-h-[260px] flex-col gap-1 overflow-y-auto rounded-[14px] border border-sh-border bg-secondary/45 p-2">
                {readMembers.length === 0 ? (
                  <p className="py-6 text-center text-[12px] text-muted-foreground">暂无人已读</p>
                ) : (
                  readMembers.map((m) => (
                    <div
                      key={m.userId}
                      className="flex items-center gap-2.5 rounded-[10px] px-2 py-1.5"
                    >
                      <UserAvatar
                        name={m.nickname}
                        seed={m.username}
                        src={m.avatar}
                        online={m.online}
                        size="sm"
                      />
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-[14px] font-semibold text-foreground">{m.nickname}</div>
                        <div className="text-[12px] text-muted-foreground">已读</div>
                      </div>
                    </div>
                  ))
                )}
              </div>
            </div>

            <div className="flex flex-col gap-2">
              <div className="inline-flex items-center gap-1.5 text-[12px] font-semibold text-muted-foreground">
                <Clock size={13} />
                <span className="tabular">未读 ({unreadMembers.length})</span>
              </div>
              <div className="flex max-h-[260px] flex-col gap-1 overflow-y-auto rounded-[14px] border border-sh-border bg-secondary/45 p-2">
                {unreadMembers.length === 0 ? (
                  <p className="py-6 text-center text-[12px] text-muted-foreground">全员已读</p>
                ) : (
                  unreadMembers.map((m) => (
                    <div
                      key={m.userId}
                      className="flex items-center gap-2.5 rounded-[10px] px-2 py-1.5"
                    >
                      <UserAvatar
                        name={m.nickname}
                        seed={m.username}
                        src={m.avatar}
                        online={m.online}
                        size="sm"
                      />
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-[14px] font-semibold text-foreground">{m.nickname}</div>
                        <div className="text-[12px] text-muted-foreground">{m.online ? '在线' : '离线'}</div>
                      </div>
                    </div>
                  ))
                )}
              </div>
            </div>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
