import { useEffect, useState } from 'react';
import {
  GlassButton,
  GlassCheckbox,
  GlassDialog,
  MaterialView,
  SearchField,
  Text,
  TextField
} from '@ttqtt/liquid-glass-react';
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
    <GlassDialog
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      title="创建协作群聊"
      description={`已选 ${selectedIds.length} 位好友，默认包含自己与 AI 助手`}
    >
      <div className="dialog-stack">
        <TextField
          label="群聊名称"
          placeholder="例如：后端架构评审群"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
        />

        <SearchField
          aria-label="筛选好友"
          placeholder="输入好友用户名、昵称或邮箱筛选..."
          value={filterKw}
          onValueChange={setFilterKw}
        />

        <MaterialView thickness="ultraThin" radius={16} className="group-candidate-box">
          {candidates.length === 0 ? (
            <Text variant="footnote" tone="tertiary" style={{ textAlign: 'center', margin: '14px 0' }}>
              暂无可选好友，请先到通讯录添加好友
            </Text>
          ) : (
            candidates.map((u) => {
              const checked = selectedIds.includes(u.id);
              return (
                <div
                  key={u.id}
                  className="contact-row-card"
                  style={{ cursor: 'pointer' }}
                  onClick={() => toggleMember(u.id)}
                >
                  <div
                    style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}
                    onClick={(e) => e.stopPropagation()}
                  >
                    <GlassCheckbox
                      aria-label={`选择 ${u.nickname}`}
                      checked={checked}
                      onCheckedChange={() => toggleMember(u.id)}
                    />
                    <UserAvatar name={u.nickname} seed={u.username} src={u.avatar} size="sm" />
                    <div className="user-meta" onClick={() => toggleMember(u.id)}>
                      <strong>{u.nickname}</strong>
                      <small>@{u.username}</small>
                    </div>
                  </div>
                </div>
              );
            })
          )}
        </MaterialView>

        <div className="dialog-actions">
          <GlassButton variant="glass" refraction={16} className="floating-crystal-pill" onClick={onClose}>
            取消
          </GlassButton>
          <GlassButton variant="glassProminent" refraction={18} chroma loading={submitting} onClick={() => void handleCreate()}>
            确认创建
          </GlassButton>
        </div>
      </div>
    </GlassDialog>
  );
}
