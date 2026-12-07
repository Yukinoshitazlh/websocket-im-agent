import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog';
import type { ForwardBundleMeta } from '../types/im';
import { formatDateDivider } from '../utils/format';
import { UserAvatar } from './UserAvatar';

interface BundleViewerModalProps {
  bundle: ForwardBundleMeta | null;
  onClose: () => void;
}

export function BundleViewerModal({ bundle, onClose }: BundleViewerModalProps) {
  return (
    <Dialog
      open={Boolean(bundle)}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <DialogContent className="max-w-[540px]">
        <DialogHeader>
          <DialogTitle>{bundle?.title || '聊天记录'}</DialogTitle>
          {bundle ? (
            <DialogDescription className="tabular">
              共 {bundle.items.length} 条合并转发记录
            </DialogDescription>
          ) : null}
        </DialogHeader>

        <div className="flex max-h-[60vh] flex-col gap-1.5 overflow-y-auto rounded-[14px] border border-sh-border bg-secondary/45 p-2">
          {bundle?.items.map((item, idx) => (
            <div
              key={idx}
              className="flex items-start gap-2.5 rounded-[10px] border border-sh-border bg-card p-2.5"
            >
              <UserAvatar name={item.senderNickname} size="sm" />
              <div className="min-w-0 flex-1">
                <div className="flex items-baseline justify-between gap-2">
                  <span className="truncate text-[14px] font-semibold text-foreground">
                    {item.senderNickname}
                  </span>
                  <span className="tabular shrink-0 text-[12px] text-muted-foreground">
                    {formatDateDivider(item.createdAt)}
                  </span>
                </div>
                <p className="mt-1 text-[14px] leading-normal whitespace-pre-wrap text-foreground/85">
                  {item.content}
                </p>
              </div>
            </div>
          ))}
        </div>
      </DialogContent>
    </Dialog>
  );
}
