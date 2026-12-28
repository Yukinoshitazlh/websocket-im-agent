import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { EyeOff, MoonStar, Radio, ShieldCheck, UserCheck, UserX, X } from 'lucide-react';
import {
  Banner,
  elementAt,
  GlassBadge,
  GlassButton,
  GlassCheckbox,
  GlassSurface,
  GroupBox,
  SearchField,
  Text,
  useGlassPolicy,
  usePull
} from '@ttqtt/liquid-glass-react';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog';
import { useChatStore } from '../stores/chat';
import type { PresenceMode } from '../types/im';
import { groupByInitial } from '../utils/pinyin';
import { UserAvatar } from './UserAvatar';

interface PresenceModalProps {
  open: boolean;
  onClose: () => void;
}

const MODE_CARDS: Array<{ key: PresenceMode; title: string; desc: string }> = [
  { key: 'ALL', title: '在线可见', desc: '所有人可见在线与正常已读' },
  { key: 'NONE', title: '全员隐身', desc: '对所有人离线 · 看消息不显已读' },
  { key: 'EXCEPT', title: '不给谁看', desc: '对选中的好友隐藏在线与已读' },
  { key: 'ONLY', title: '部分可见', desc: '仅白名单好友可见，其余人隐身' }
];

function getLensOrigin(lens: HTMLElement | null) {
  if (!lens) return null;
  const r = lens.getBoundingClientRect();
  if (!r.width || !r.height) return null;
  const sx = parseFloat(lens.style.getPropertyValue('--lg-shift-x')) || 0;
  const sy = parseFloat(lens.style.getPropertyValue('--lg-shift-y')) || 0;
  return { x: r.left + r.width / 2 - sx, y: r.top + r.height / 2 - sy };
}

function getTrackSpanX(track: HTMLElement | null, lens: HTMLElement | null) {
  const origin = getLensOrigin(lens);
  if (!track || !lens || !origin) return null;
  const rect = track.getBoundingClientRect();
  if (!rect.width || !rect.height) return null;
  const half = lens.offsetWidth / 2;
  const min = rect.left + half - origin.x;
  const max = rect.right - half - origin.x;
  return { x: min <= max ? ([min, max] as [number, number]) : ([0, 0] as [number, number]) };
}

export function PresenceModal({ open, onClose }: PresenceModalProps) {
  const currentUser = useChatStore((s) => s.currentUser);
  const friends = useChatStore((s) => s.friends);
  const presenceSettings = useChatStore((s) => s.presenceSettings);
  const loadMyPresence = useChatStore((s) => s.loadMyPresence);
  const loadContactsData = useChatStore((s) => s.loadContactsData);
  const saveMyPresence = useChatStore((s) => s.saveMyPresence);
  const pushToast = useChatStore((s) => s.pushToast);

  const [mode, setMode] = useState<PresenceMode>(presenceSettings.mode || 'ALL');
  const [exceptIds, setExceptIds] = useState<string[]>([...presenceSettings.exceptUserIds]);
  const [onlyIds, setOnlyIds] = useState<string[]>([...presenceSettings.onlyUserIds]);
  const [friendKeyword, setFriendKeyword] = useState('');
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);

  const policy = useGlassPolicy();
  const [trackNode, setTrackNode] = useState<HTMLDivElement | null>(null);
  const trackRef = useRef<HTMLDivElement | null>(null);
  const setTrackEl = useCallback((el: HTMLDivElement | null) => {
    trackRef.current = el;
    setTrackNode(el);
  }, []);
  const lensRef = useRef<HTMLDivElement | null>(null);
  const prevSlotXRef = useRef<number | null>(null);
  const modeRef = useRef(mode);
  modeRef.current = mode;
  const initializedRef = useRef(false);

  useEffect(() => {
    if (!open) {
      initializedRef.current = false;
      prevSlotXRef.current = null;
      return;
    }
    let active = true;
    setLoading(true);
    (async () => {
      try {
        const [fresh] = await Promise.all([loadMyPresence(), loadContactsData()]);
        if (!active) return;
        const src = fresh || useChatStore.getState().presenceSettings;
        setMode(src.mode || 'ALL');
        setExceptIds([...src.exceptUserIds]);
        setOnlyIds([...src.onlyUserIds]);
      } finally {
        if (active) setLoading(false);
      }
    })();
    return () => {
      active = false;
    };
  }, [open, loadMyPresence, loadContactsData]);

  // 与 NavRail 同款的原生滑动透镜定位（兼容 dialog 初次展开时的延迟尺寸布局）
  useLayoutEffect(() => {
    const track = trackRef.current;
    const lens = lensRef.current;
    if (!open || !track || !lens) return;

    const place = () => {
      const activeEl = track.querySelector<HTMLElement>('.presence-dock-tab[aria-checked="true"]');
      if (!activeEl || !activeEl.offsetWidth || !activeEl.offsetHeight) {
        lens.style.setProperty('--lg-lens-shown', '0');
        return;
      }
      const firstPaint = !initializedRef.current;
      if (firstPaint) lens.style.transition = 'none';
      const nx = activeEl.offsetLeft;
      const ny = activeEl.offsetTop;
      if (lens.dataset.pulling === 'true' && prevSlotXRef.current !== null) {
        const sx = parseFloat(lens.style.getPropertyValue('--lg-shift-x')) || 0;
        lens.style.setProperty('--lg-shift-x', `${(sx - (nx - prevSlotXRef.current)).toFixed(2)}px`);
      }
      prevSlotXRef.current = nx;
      lens.style.width = `${activeEl.offsetWidth}px`;
      lens.style.height = `${activeEl.offsetHeight}px`;
      lens.style.setProperty('--lg-slot-x', `${nx}px`);
      lens.style.setProperty('--lg-slot-y', `${ny}px`);
      lens.style.setProperty('--lg-lens-shown', '1');
      initializedRef.current = true;
      if (firstPaint) {
        void lens.offsetWidth;
        lens.style.transition = '';
      }
    };

    place();
    const rafId = requestAnimationFrame(place);
    const ro = new ResizeObserver(place);
    ro.observe(track);
    return () => {
      cancelAnimationFrame(rafId);
      ro.disconnect();
    };
  }, [mode, open, trackNode]);

  // 保留按住白光透镜拖拽划选（usePull），移除常驻 SVG 黏连离屏滤镜以保持 60fps 流畅
  usePull(
    trackRef,
    {
      axis: 'x',
      limit: 16,
      stretch: 0.92,
      threshold: 5,
      targets: () => (lensRef.current ? [lensRef.current] : []),
      origin: () => getLensOrigin(lensRef.current),
      range: () => getTrackSpanX(trackRef.current, lensRef.current),
      grab: (ev) => Boolean((ev.target as HTMLElement | null)?.closest('.presence-dock-tab')),
      onPress: (ev) => {
        const hit = (ev.target as HTMLElement | null)?.closest<HTMLElement>('.presence-dock-tab');
        const pressedMode = hit?.dataset.mode as PresenceMode | undefined;
        if (pressedMode && pressedMode !== modeRef.current) {
          setMode(pressedMode);
        }
      },
      onMove: (ev) => {
        const hit = elementAt(ev, '.presence-dock-tab');
        const nextMode = hit?.dataset.mode as PresenceMode | undefined;
        if (nextMode && nextMode !== modeRef.current) {
          setMode(nextMode);
        }
      }
    },
    open && Boolean(trackNode) && !policy.reduceMotion
  );

  const needsPicker = mode === 'EXCEPT' || mode === 'ONLY';
  const activeSelectedIds = mode === 'EXCEPT' ? exceptIds : onlyIds;

  const toggleUser = (uid: string) => {
    const strId = String(uid);
    const updater = (prev: string[]) =>
      prev.includes(strId) ? prev.filter((id) => id !== strId) : [...prev, strId];
    if (mode === 'EXCEPT') setExceptIds(updater);
    else if (mode === 'ONLY') setOnlyIds(updater);
  };

  const selectedFriendProfiles = useMemo(() => {
    const idSet = new Set(activeSelectedIds);
    return friends.filter((f) => idSet.has(String(f.id)));
  }, [friends, activeSelectedIds]);

  const groupedFriends = useMemo(() => {
    const q = friendKeyword.trim().toLowerCase();
    const list = q
      ? friends.filter(
          (f) =>
            f.nickname.toLowerCase().includes(q) ||
            f.username.toLowerCase().includes(q) ||
            (f.email || '').toLowerCase().includes(q)
        )
      : friends;
    return groupByInitial(list, (f) => f.nickname || f.username);
  }, [friends, friendKeyword]);

  const radarCaption = useMemo(() => {
    if (mode === 'ALL') return '在线信号广播中 · 好友与群成员均可看到你在线';
    if (mode === 'NONE') return '静默隐身中 · 所有人看到你离线，看消息不发已读';
    if (mode === 'EXCEPT') {
      return exceptIds.length > 0
        ? `定向隐身 · 已对 ${exceptIds.length} 位好友隐藏在线与已读`
        : '请选择不希望看到你在线状态的好友';
    }
    return onlyIds.length > 0
      ? `白名单可见 · 仅 ${onlyIds.length} 位好友可见你在线，其余人隐身`
      : '未选白名单时，效果等同于对所有好友隐身';
  }, [mode, exceptIds.length, onlyIds.length]);

  const handleSave = async () => {
    if (saving) return;
    setSaving(true);
    try {
      await saveMyPresence({
        mode,
        exceptUserIds: exceptIds,
        onlyUserIds: onlyIds
      });
      onClose();
    } catch (e: any) {
      pushToast(e.message || '保存在线状态设置失败', 'error');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <DialogContent
        className="presence-modal-dialog"
        onOpenAutoFocus={(e) => e.preventDefault()}
      >
        <DialogHeader>
          <DialogTitle>在线信号与隐身</DialogTitle>
          <DialogDescription>自由掌控谁能看到你在线与已读</DialogDescription>
        </DialogHeader>
        <div className="dialog-stack">
        {/* 保留创意信号雷达视窗（CSS 磨砂玻璃 + 动态扫描光束） */}
        <GlassSurface size="large" radius={22} renderer="css" refraction={0} className={`radar-stage mode-${mode.toLowerCase()}`}>
          <div className="radar-rings" aria-hidden="true">
            <span className="radar-sweep-beam" />
            <span className="ring r1" />
            <span className="ring r2" />
            <span className="ring r3" />
          </div>
          <div className="radar-avatar-wrap">
            <UserAvatar
              name={currentUser?.nickname || 'U'}
              seed={currentUser?.username || 'u'}
              src={currentUser?.avatar}
              size="lg"
            />
            <span className={`radar-badge mode-${mode.toLowerCase()}`}>
              {mode === 'ALL' ? (
                <Radio size={11} />
              ) : mode === 'NONE' ? (
                <MoonStar size={11} />
              ) : mode === 'EXCEPT' ? (
                <EyeOff size={11} />
              ) : (
                <UserCheck size={11} />
              )}
            </span>
          </div>
          <Text variant="caption1" tone="secondary" style={{ margin: 0, textAlign: 'center', position: 'relative', zIndex: 1 }}>
            {radarCaption}
          </Text>
        </GlassSurface>

        {/* NavRail 同款：一体式通透玻璃模式胶囊（支持点击弹簧滑移 + 按住拖拽划选） */}
        <GlassSurface
          size="large"
          material="clear"
          radius="pill"
          renderer="css"
          refraction={0}
          className="floating-crystal-pill crystal-glass-shell presence-dock-surface"
        >
          <div
            ref={setTrackEl}
            className="presence-dock-track"
            role="radiogroup"
            aria-label="在线状态可见模式"
          >
            <GlassSurface
              ref={lensRef}
              material="clear"
              size="small"
              radius="pill"
              renderer="css"
              refraction={0}
              chroma={false}
              aria-hidden="true"
              className={`lg-selection-lens presence-dock-lens liquid-crystal-lens tone-${mode.toLowerCase()}`}
            >
              <span className="liquid-lens-caustic" />
            </GlassSurface>

            {MODE_CARDS.map((item) => {
              const active = mode === item.key;
              const toneKey = item.key.toLowerCase();
              const count = item.key === 'EXCEPT' ? exceptIds.length : item.key === 'ONLY' ? onlyIds.length : 0;
              return (
                <button
                  key={item.key}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  data-mode={item.key}
                  title={item.desc}
                  className={`presence-dock-tab tone-${toneKey}`}
                  onClick={() => setMode(item.key)}
                >
                  <span className="presence-dock-ic">
                    {item.key === 'ALL' ? (
                      <Radio size={19} />
                    ) : item.key === 'NONE' ? (
                      <MoonStar size={19} />
                    ) : item.key === 'EXCEPT' ? (
                      <UserX size={19} />
                    ) : (
                      <UserCheck size={19} />
                    )}
                    {count > 0 ? (
                      <span className="presence-badge-float">
                        <GlassBadge count={count} tone="accent" aria-label={`已选 ${count} 人`} />
                      </span>
                    ) : null}
                  </span>
                  <span className="presence-dock-label">{item.title}</span>
                </button>
              );
            })}
          </div>
        </GlassSurface>

        {/* 定向名单选择器 */}
        {needsPicker ? (
          <div className="presence-picker-enter">
          <GroupBox
            title={mode === 'EXCEPT' ? '选择不给看在线状态的好友' : '选择允许看到你在线的好友'}
            description={`已选 ${activeSelectedIds.length} 人`}
            padding={12}
          >
            <div className="dialog-stack" style={{ gap: 8 }}>
              {selectedFriendProfiles.length > 0 ? (
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5 }}>
                  {selectedFriendProfiles.map((u) => (
                    <GlassButton
                      key={u.id}
                      variant="tinted"
                      controlSize="small"
                      trailingIcon={<X size={11} />}
                      onClick={() => toggleUser(u.id)}
                    >
                      {u.nickname}
                    </GlassButton>
                  ))}
                </div>
              ) : null}

              <SearchField
                aria-label="按昵称或账号筛选好友"
                placeholder="按昵称或账号筛选好友..."
                value={friendKeyword}
                onValueChange={setFriendKeyword}
              />

              {loading && friends.length === 0 ? (
                <Text variant="footnote" tone="tertiary" style={{ textAlign: 'center', margin: '10px 0' }}>
                  正在加载好友列表...
                </Text>
              ) : friends.length === 0 ? (
                <Text variant="footnote" tone="tertiary" style={{ textAlign: 'center', margin: '10px 0' }}>
                  暂无好友可选择
                </Text>
              ) : groupedFriends.length === 0 ? (
                <Text variant="footnote" tone="tertiary" style={{ textAlign: 'center', margin: '10px 0' }}>
                  未匹配到好友
                </Text>
              ) : (
                <div style={{ maxHeight: 170, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 6 }}>
                  {groupedFriends.map((grp) => (
                    <div key={grp.letter} style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                      <Text
                        variant="caption2"
                        emphasized
                        tone="tertiary"
                        style={{ margin: '0 0 0 4px', fontFamily: 'var(--font-mono)' }}
                      >
                        {grp.letter}
                      </Text>
                      {grp.items.map((f) => {
                        const checked = activeSelectedIds.includes(String(f.id));
                        return (
                          <div
                            key={f.id}
                            className="contact-row-card"
                            style={{ cursor: 'pointer' }}
                            onClick={() => toggleUser(f.id)}
                          >
                            <div
                              style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}
                              onClick={(e) => e.stopPropagation()}
                            >
                              <GlassCheckbox
                                aria-label={`选择 ${f.nickname}`}
                                checked={checked}
                                onCheckedChange={() => toggleUser(f.id)}
                              />
                              <UserAvatar name={f.nickname} seed={f.username} src={f.avatar} size="sm" />
                              <div className="user-meta" onClick={() => toggleUser(f.id)}>
                                <strong>{f.nickname}</strong>
                                <small>@{f.username}</small>
                              </div>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  ))}
                </div>
              )}
            </div>
          </GroupBox>
          </div>
        ) : null}

        <Banner
          title="隐身已读说明"
          message="隐身生效期间，打开消息阅读不会自动发送已读回执；如需让对方知道你已读，可随时在聊天内或右键菜单点击「手动标为已读」。"
          icon={<ShieldCheck size={15} />}
          tone="info"
        />

        <div className="dialog-actions">
          <GlassButton variant="glass" refraction={16} className="floating-crystal-pill" onClick={onClose}>
            取消
          </GlassButton>
          <GlassButton variant="glassProminent" refraction={18} chroma loading={saving} onClick={() => void handleSave()}>
            应用信号设置
          </GlassButton>
        </div>
      </div>
      </DialogContent>
    </Dialog>
  );
}
