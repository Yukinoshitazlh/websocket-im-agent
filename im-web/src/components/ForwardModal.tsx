import { Badge } from '@/components/ui/badge';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog';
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

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <DialogContent className="max-w-[448px]">
        <DialogHeader>
          <DialogTitle>合并转发 {selectedMsgIds.length} 条消息</DialogTitle>
          <DialogDescription>选择要发送的目标会话</DialogDescription>
        </DialogHeader>

        <div className="flex max-h-[360px] flex-col gap-1 overflow-y-auto rounded-[14px] border border-sh-border bg-secondary/45 p-2">
          {conversations.length === 0 ? (
            <p className="py-6 text-center text-[12px] text-muted-foreground">暂无可转发的会话</p>
          ) : (
            conversations.map((c) => (
              <button
                key={c.id}
                type="button"
                onClick={() => handleForwardTo(c.id)}
                className="flex w-full cursor-pointer items-center gap-3 rounded-[10px] px-2.5 py-2 text-left transition-colors hover:bg-card"
              >
                <UserAvatar
                  name={c.groupRemark || c.title}
                  src={c.type === 1 ? c.peerAvatar : null}
                  isGroup={c.type === 2}
                  size="sm"
                />
                <div className="min-w-0 flex-1">
                  <div className="truncate text-[14px] font-semibold text-foreground">
                    {c.groupRemark || c.title}
                  </div>
                  <div className="truncate text-[12px] text-muted-foreground">
                    {c.type === 2 ? `群聊 (${c.memberCount || 2}人)` : '单聊会话'}
                  </div>
                </div>
                <Badge variant="primary">转发</Badge>
              </button>
            ))
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
