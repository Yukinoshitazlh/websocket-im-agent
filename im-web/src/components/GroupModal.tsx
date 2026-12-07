import { useEffect, useState } from 'react';
import { Search } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { useChatStore } from '../stores/chat';
import type { UserProfile } from '../types/im';
import { UserAvatar } from './UserAvatar';

interface GroupModalProps {
  open: boolean;
  onClose: () => void;
}

export function GroupModal({ open, onClose }: GroupModalProps) {
  const loadFriends = useChatStore((s) => s.loadFriends);
  const createGroup = useChatStore((s) => s.createGroup);
  const pushToast = useChatStore((s) => s.pushToast);

  const [title, setTitle] = useState('');
  const [filterKw, setFilterKw] = useState('');
  const [candidates, setCandidates] = useState<UserProfile[]>([]);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!open) return;
    setTitle('');
    setFilterKw('');
    setSelectedIds([]);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    let active = true;
    (async () => {
      try {
        const list = await loadFriends(filterKw.trim());
        if (active) setCandidates(list);
      } catch {
        if (active) setCandidates([]);
      }
    })();
    return () => {
      active = false;
    };
  }, [open, filterKw, loadFriends]);

  const toggleMember = (uid: string) => {
    setSelectedIds((prev) => (prev.includes(uid) ? prev.filter((id) => id !== uid) : [...prev, uid]));
  };

  const handleCreate = async () => {
    if (!title.trim()) {
      pushToast('请输入群名称', 'error');
      return;
    }
    setSubmitting(true);
    try {
      await createGroup(title.trim(), selectedIds);
      onClose();
    } catch (e: any) {
      pushToast(e.message || '建群失败', 'error');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <DialogContent className="max-w-[480px]">
        <DialogHeader>
          <DialogTitle>创建协作群聊</DialogTitle>
          <DialogDescription>
            已选 <span className="tabular font-semibold text-foreground">{selectedIds.length}</span> 位好友，默认包含自己与 AI 助手
          </DialogDescription>
        </DialogHeader>

        <div className="flex flex-col gap-4">
          <div className="flex flex-col gap-1.5">
            <label htmlFor="group-title-input" className="text-[12px] font-semibold text-muted-foreground">
              群聊名称
            </label>
            <Input
              id="group-title-input"
              placeholder="例如：后端架构评审群"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
            />
          </div>

          <div className="flex flex-col gap-2">
            <div className="relative flex items-center">
              <Search size={14} className="pointer-events-none absolute left-3 text-muted-foreground" />
              <Input
                aria-label="筛选好友"
                placeholder="输入好友用户名、昵称或邮箱筛选..."
                value={filterKw}
                onChange={(e) => setFilterKw(e.target.value)}
                className="pl-9"
              />
            </div>

            <div className="flex max-h-[240px] flex-col gap-1 overflow-y-auto rounded-[14px] border border-sh-border bg-secondary/60 p-2">
              {candidates.length === 0 ? (
                <p className="py-6 text-center text-[12px] text-muted-foreground">
                  暂无可选好友，请先到通讯录添加好友
                </p>
              ) : (
                candidates.map((u) => {
                  const checked = selectedIds.includes(u.id);
                  return (
                    <div
                      key={u.id}
                      onClick={() => toggleMember(u.id)}
                      className="flex cursor-pointer items-center gap-3 rounded-[10px] px-2.5 py-2 transition-colors hover:bg-card"
                    >
                      <div onClick={(e) => e.stopPropagation()} className="flex items-center">
                        <Checkbox
                          aria-label={`选择 ${u.nickname}`}
                          checked={checked}
                          onCheckedChange={() => toggleMember(u.id)}
                        />
                      </div>
                      <UserAvatar name={u.nickname} seed={u.username} src={u.avatar} size="sm" />
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-[14px] font-semibold text-foreground">{u.nickname}</div>
                        <div className="truncate text-[12px] text-muted-foreground">@{u.username}</div>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </div>
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            取消
          </Button>
          <Button variant="default" loading={submitting} onClick={() => void handleCreate()}>
            确认创建
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
