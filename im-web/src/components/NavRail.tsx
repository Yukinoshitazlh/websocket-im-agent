import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent
} from 'react';
import { createPortal } from 'react-dom';
import {
  Bell,
  BellOff,
  ChevronRight,
  DownloadCloud,
  EyeOff,
  FileCode2,
  FlaskConical,
  Laptop,
  LogOut,
  MessageSquare,
  Moon,
  MoonStar,
  Radio,
  Settings,
  SmilePlus,
  Sun,
  User,
  Users,
  Volume2,
  VolumeX
} from 'lucide-react';
import {
  GlassBadge,
  GlassSurface,
  useGlassPolicy,
  useMediaQuery,
  usePull
} from '@ttqtt/liquid-glass-react';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Switch } from '@/components/ui/switch';
import {
  selectPendingFriendRequestCount,
  selectPresenceSummaryText,
  useChatStore
} from '../stores/chat';
import {
  exportDiagnosticLogs,
  getDesktopAppVersion,
  isTauriRuntime
} from '../utils/runtime';
import { useDesktopUpdateStore } from '../stores/updater';
import { BrandLogo } from './BrandLogo';
import { UserAvatar } from './UserAvatar';

type NavTabKey = 'chats' | 'contacts';

interface TabSlotMetrics {
  x: number;
  y: number;
  w: number;
  h: number;
  centerX: number;
  centerY: number;
}

interface CachedDragGeometry {
  axis: 'x' | 'y';
  origin: { x: number; y: number };
  range: { x?: [number, number]; y?: [number, number] };
  lensW: number;
  lensH: number;
  splitCoord: number;
  firstTab: NavTabKey;
  secondTab: NavTabKey;
  slots: Partial<Record<NavTabKey, TabSlotMetrics>>;
}

function clampPair(a: number, b: number): [number, number] {
  return a <= b ? [a, b] : [0, 0];
}

function measureDragGeometry(
  track: HTMLElement | null,
  lens: HTMLElement | null,
  axis: 'x' | 'y'
): CachedDragGeometry | null {
  if (!track || !lens) return null;
  const trackRect = track.getBoundingClientRect();
  const lensRect = lens.getBoundingClientRect();
  if (!trackRect.width || !trackRect.height || !lensRect.width || !lensRect.height) return null;

  const sx = parseFloat(lens.style.getPropertyValue('--lg-shift-x')) || 0;
  const sy = parseFloat(lens.style.getPropertyValue('--lg-shift-y')) || 0;
  const origin = {
    x: lensRect.left + lensRect.width / 2 - sx,
    y: lensRect.top + lensRect.height / 2 - sy
  };
  const lensW = lens.offsetWidth || lensRect.width;
  const lensH = lens.offsetHeight || lensRect.height;

  const range =
    axis === 'y'
      ? { y: clampPair(trackRect.top + lensH / 2 - origin.y, trackRect.bottom - lensH / 2 - origin.y) }
      : { x: clampPair(trackRect.left + lensW / 2 - origin.x, trackRect.right - lensW / 2 - origin.x) };

  const slots: Partial<Record<NavTabKey, TabSlotMetrics>> = {};
  const entries: Array<{ tab: NavTabKey; coord: number }> = [];

  track.querySelectorAll<HTMLElement>('.nav-dock-tab').forEach((el) => {
    const tab = el.dataset.tab as NavTabKey | undefined;
    if (!tab) return;
    const r = el.getBoundingClientRect();
    const centerX = r.left + r.width / 2;
    const centerY = r.top + r.height / 2;
    slots[tab] = {
      x: el.offsetLeft,
      y: el.offsetTop,
      w: el.offsetWidth || r.width,
      h: el.offsetHeight || r.height,
      centerX,
      centerY
    };
    entries.push({ tab, coord: axis === 'y' ? centerY : centerX });
  });

  entries.sort((a, b) => a.coord - b.coord);
  const firstTab: NavTabKey = entries[0]?.tab || 'chats';
  const secondTab: NavTabKey = entries[1]?.tab || 'contacts';
  const splitCoord =
    entries.length >= 2
      ? (entries[0].coord + entries[1].coord) / 2
      : axis === 'y'
        ? trackRect.top + trackRect.height / 2
        : trackRect.left + trackRect.width / 2;

  return {
    axis,
    origin,
    range,
    lensW,
    lensH,
    splitCoord,
    firstTab,
    secondTab,
    slots
  };
}

function syncLensLightFast(
  lens: HTMLElement | null,
  centerX: number,
  centerY: number,
  width: number,
  height: number,
  clientX: number,
  clientY: number
) {
  if (!lens || !width || !height) return;
  const left = centerX - width / 2;
  const top = centerY - height / 2;
  const lx = Math.max(0, Math.min(100, ((clientX - left) / width) * 100));
  const ly = Math.max(0, Math.min(100, ((clientY - top) / height) * 100));
  const angle = 90 + (Math.atan2(clientY - centerY, clientX - centerX) * 180) / Math.PI;
  lens.style.setProperty('--lg-light-x', `${lx.toFixed(1)}%`);
  lens.style.setProperty('--lg-light-y', `${ly.toFixed(1)}%`);
  lens.style.setProperty('--lg-light-angle', `${angle.toFixed(1)}deg`);
}

interface NavRailProps {
  onOpenDevicesModal?: () => void;
}

export function NavRail({ onOpenDevicesModal }: NavRailProps) {
  const currentUser = useChatStore((s) => s.currentUser);
  const conversations = useChatStore((s) => s.conversations);
  const devices = useChatStore((s) => s.devices);
  const navTab = useChatStore((s) => s.navTab);
  const wsState = useChatStore((s) => s.wsState);
  const wsStatusText = useChatStore((s) => s.wsStatusText);
  const theme = useChatStore((s) => s.theme);
  const demoMode = useChatStore((s) => s.demoMode);
  const soundEnabled = useChatStore((s) => s.soundEnabled);
  const hoverActionsEnabled = useChatStore((s) => s.hoverActionsEnabled);
  const desktopNotifyEnabled = useChatStore((s) => s.desktopNotifyEnabled);
  const authConfig = useChatStore((s) => s.authConfig);
  const presenceSettings = useChatStore((s) => s.presenceSettings);
  const pendingFriendRequestCount = useChatStore(selectPendingFriendRequestCount);
  const presenceSummaryText = useChatStore(selectPresenceSummaryText);

  const setNavTab = useChatStore((s) => s.setNavTab);
  const openProfile = useChatStore((s) => s.openProfile);
  const setShowPresenceModal = useChatStore((s) => s.setShowPresenceModal);
  const toggleTheme = useChatStore((s) => s.toggleTheme);
  const toggleSound = useChatStore((s) => s.toggleSound);
  const toggleHoverActions = useChatStore((s) => s.toggleHoverActions);
  const toggleDesktopNotify = useChatStore((s) => s.toggleDesktopNotify);
  const toggleDemoMode = useChatStore((s) => s.toggleDemoMode);
  const pushToast = useChatStore((s) => s.pushToast);
  const logout = useChatStore((s) => s.logout);

  const [settingsOpen, setSettingsOpen] = useState(false);
  const [appVersion, setAppVersion] = useState('');
  const [brandTipPos, setBrandTipPos] = useState<{ left: number; top: number } | null>(null);
  const availableUpdate = useDesktopUpdateStore((s) => s.availableUpdate);
  const checkingUpdate = useDesktopUpdateStore((s) => s.checking);
  const checkDesktopUpdateNow = useDesktopUpdateStore((s) => s.checkUpdate);
  const openDesktopUpdateModal = useDesktopUpdateStore((s) => s.openModal);

  const handleCheckUpdate = async () => {
    if (availableUpdate?.available) {
      openDesktopUpdateModal();
      return;
    }
    await checkDesktopUpdateNow({ silent: false });
  };

  const handleExportLogs = async () => {
    try {
      const filename = await exportDiagnosticLogs({
        userId: currentUser?.id,
        wsState,
        wsStatusText,
        conversationCount: conversations.length,
        deviceCount: devices.length
      });
      pushToast('诊断日志已导出', 'success', { description: filename });
    } catch {
      pushToast('导出诊断日志失败', 'error', { description: '请稍后重试' });
    }
  };

  const policy = useGlassPolicy();
  const isCompact = useMediaQuery('(max-width: 768px)');
  const axis: 'x' | 'y' = isCompact ? 'x' : 'y';

  const trackRef = useRef<HTMLDivElement | null>(null);
  const lensRef = useRef<HTMLDivElement | null>(null);
  const lensBodyRef = useRef<HTMLSpanElement | null>(null);
  const prevTabRef = useRef(navTab);
  const navTabRef = useRef(navTab);
  navTabRef.current = navTab;
  const initializedRef = useRef(false);
  const draggedRef = useRef(false);
  const draggingActiveRef = useRef(false);
  const justReleasedDragRef = useRef(false);
  const suppressClickRef = useRef(false);
  const dragGeomRef = useRef<CachedDragGeometry | null>(null);
  const dragPreviewTabRef = useRef<NavTabKey>(navTab);
  const dwellTimerRef = useRef<number | null>(null);
  const hoverLightRafRef = useRef<number>(0);
  const lastMoveRef = useRef<{ pos: number; time: number; velocity: number }>({
    pos: 0,
    time: 0,
    velocity: 0
  });

  const clearDwellTimer = () => {
    if (dwellTimerRef.current !== null) {
      window.clearTimeout(dwellTimerRef.current);
      dwellTimerRef.current = null;
    }
  };

  useEffect(() => {
    let active = true;
    void getDesktopAppVersion().then((raw) => {
      if (!active || !raw) return;
      const clean = raw.replace(/-web$/i, '');
      setAppVersion(raw.endsWith('-web') ? `v${clean} Web` : `v${clean}`);
    });
    return () => {
      active = false;
      clearDwellTimer();
      if (hoverLightRafRef.current) cancelAnimationFrame(hoverLightRafRef.current);
    };
  }, []);

  const totalUnread = useMemo(
    () => conversations.reduce((sum, c) => (c.muted ? sum : sum + (c.unreadCount || 0)), 0),
    [conversations]
  );

  // 同步滑动水晶折射透镜的槽位；拖拽进行中不改写 --lg-slot-*，彻底杜绝布局抖动与透镜跳变
  useLayoutEffect(() => {
    const track = trackRef.current;
    const lens = lensRef.current;
    if (!track || !lens) return;

    const place = () => {
      if (draggingActiveRef.current) return;
      const activeEl = track.querySelector<HTMLElement>('.nav-dock-tab[aria-current="page"]');
      const firstPaint = !initializedRef.current;
      if (firstPaint) lens.style.transition = 'none';
      if (activeEl) {
        lens.style.width = `${activeEl.offsetWidth}px`;
        lens.style.height = `${activeEl.offsetHeight}px`;
        lens.style.setProperty('--lg-slot-x', `${activeEl.offsetLeft}px`);
        lens.style.setProperty('--lg-slot-y', `${activeEl.offsetTop}px`);
        lens.style.setProperty('--lg-lens-shown', '1');
        initializedRef.current = true;
      } else {
        lens.style.setProperty('--lg-lens-shown', '0');
      }
      if (firstPaint) {
        void lens.offsetWidth;
        lens.style.transition = '';
      }
    };

    place();

    // 仅在点击切换 Tab 时触发水滴拉伸；高速拖拽松手由弹簧位置过渡自然落位，避免二次重排
    const fromDragRelease = justReleasedDragRef.current;
    justReleasedDragRef.current = false;
    if (
      prevTabRef.current !== navTab &&
      !policy.reduceMotion &&
      !draggingActiveRef.current &&
      !fromDragRelease
    ) {
      const body = lensBodyRef.current;
      if (body) {
        const cls = isCompact ? 'is-gliding-x' : 'is-gliding-y';
        body.classList.remove('is-gliding-x', 'is-gliding-y');
        void body.offsetWidth;
        body.classList.add(cls);
      }
    }
    prevTabRef.current = navTab;

    const ro = new ResizeObserver(place);
    ro.observe(track);
    return () => ro.disconnect();
  }, [navTab, isCompact, policy.reduceMotion]);

  const setVisualDragTarget = (tab: NavTabKey | null) => {
    const track = trackRef.current;
    if (!track) return;
    if (!tab) {
      track.removeAttribute('data-dragging-tabs');
      track.querySelectorAll<HTMLElement>('.nav-dock-tab[data-drag-active]').forEach((el) => {
        el.removeAttribute('data-drag-active');
      });
      return;
    }
    track.setAttribute('data-dragging-tabs', 'true');
    track.querySelectorAll<HTMLElement>('.nav-dock-tab').forEach((el) => {
      if (el.dataset.tab === tab) el.setAttribute('data-drag-active', 'true');
      else el.removeAttribute('data-drag-active');
    });
  };

  // 高速拖拽优化版 usePull：按下一次性缓存几何数据，拖动过程 0 次 getBoundingClientRect / elementFromPoint / React 重渲染
  usePull(
    trackRef,
    {
      axis,
      limit: 18,
      stretch: 0.92,
      threshold: 4,
      targets: () => (lensRef.current ? [lensRef.current] : []),
      origin: () => dragGeomRef.current?.origin ?? null,
      range: () => dragGeomRef.current?.range ?? null,
      grab: (ev) => Boolean((ev.target as HTMLElement | null)?.closest('.nav-dock-tab')),
      onPress: (ev) => {
        clearDwellTimer();
        draggedRef.current = false;
        draggingActiveRef.current = true;

        const tabEl = (ev.target as HTMLElement | null)?.closest<HTMLElement>('.nav-dock-tab');
        const pressedTab = tabEl?.dataset.tab as NavTabKey | undefined;
        const lens = lensRef.current;

        // 若直接按在非激活 Tab 上，先同步把透镜槽位放到按下的 Tab 下再缓存几何，保证 1:1 跟手
        if (pressedTab && pressedTab !== navTabRef.current && tabEl && lens) {
          lens.style.width = `${tabEl.offsetWidth}px`;
          lens.style.height = `${tabEl.offsetHeight}px`;
          lens.style.setProperty('--lg-slot-x', `${tabEl.offsetLeft}px`);
          lens.style.setProperty('--lg-slot-y', `${tabEl.offsetTop}px`);
          setNavTab(pressedTab);
        }

        const geom = measureDragGeometry(trackRef.current, lensRef.current, axis);
        dragGeomRef.current = geom;
        dragPreviewTabRef.current = pressedTab || navTabRef.current;

        const startPos = axis === 'y' ? ev.clientY : ev.clientX;
        lastMoveRef.current = { pos: startPos, time: performance.now(), velocity: 0 };

        if (geom) {
          syncLensLightFast(
            lens,
            geom.origin.x,
            geom.origin.y,
            geom.lensW,
            geom.lensH,
            ev.clientX,
            ev.clientY
          );
        }
      },
      onMove: (ev) => {
        draggedRef.current = true;
        const geom = dragGeomRef.current;
        if (!geom) return;

        const pos = geom.axis === 'y' ? ev.clientY : ev.clientX;
        const now = performance.now();
        const dt = Math.max(4, now - lastMoveRef.current.time);
        const instantVel = (pos - lastMoveRef.current.pos) / dt;
        const smoothVel = lastMoveRef.current.velocity * 0.55 + instantVel * 0.45;
        lastMoveRef.current = { pos, time: now, velocity: smoothVel };

        // 纯算术估算当前透镜中心，零布局回流更新高光方向
        const lens = lensRef.current;
        if (lens) {
          const rangePair = geom.axis === 'y' ? geom.range.y : geom.range.x;
          const rawDelta = pos - (geom.axis === 'y' ? geom.origin.y : geom.origin.x);
          const clampedDelta = rangePair
            ? Math.max(rangePair[0], Math.min(rangePair[1], rawDelta))
            : 0;
          const curCx = geom.axis === 'x' ? geom.origin.x + clampedDelta : geom.origin.x;
          const curCy = geom.axis === 'y' ? geom.origin.y + clampedDelta : geom.origin.y;
          syncLensLightFast(lens, curCx, curCy, geom.lensW, geom.lensH, ev.clientX, ev.clientY);
        }

        const nextTab: NavTabKey = pos < geom.splitCoord ? geom.firstTab : geom.secondTab;
        if (nextTab !== dragPreviewTabRef.current) {
          dragPreviewTabRef.current = nextTab;
          setVisualDragTarget(nextTab);
          clearDwellTimer();
          // 短暂驻留（65ms）才同步切换面板；高速来回划动时零 React 切换开销，保持满帧丝滑
          dwellTimerRef.current = window.setTimeout(() => {
            dwellTimerRef.current = null;
            if (draggingActiveRef.current && dragPreviewTabRef.current === nextTab && nextTab !== navTabRef.current) {
              setNavTab(nextTab);
            }
          }, 65);
        } else {
          setVisualDragTarget(nextTab);
        }
      },
      onRelease: ({ dx, dy, cancelled, event }) => {
        clearDwellTimer();
        const wasDragged = draggedRef.current;
        const geom = dragGeomRef.current;
        const vel = lastMoveRef.current.velocity;

        draggedRef.current = false;
        draggingActiveRef.current = false;
        dragGeomRef.current = null;
        setVisualDragTarget(null);

        if (!wasDragged) return;

        suppressClickRef.current = true;
        window.setTimeout(() => {
          suppressClickRef.current = false;
        }, 0);

        let finalTab: NavTabKey = navTabRef.current;
        if (!cancelled && geom) {
          const axisDelta = geom.axis === 'y' ? dy : dx;
          const pos = geom.axis === 'y' ? event.clientY : event.clientX;
          if (Math.abs(vel) > 0.32 && Math.abs(axisDelta) > 10) {
            // 高速轻甩手势直接顺势落入目标 Tab
            finalTab = vel > 0 ? geom.secondTab : geom.firstTab;
          } else {
            finalTab = pos < geom.splitCoord ? geom.firstTab : geom.secondTab;
          }
        }

        // 在同一帧直接写入落点槽位，让透镜从松手位置直接弹簧落位，不回弹闪烁
        const lens = lensRef.current;
        const targetSlot = geom?.slots[finalTab];
        if (lens && targetSlot) {
          lens.style.width = `${targetSlot.w}px`;
          lens.style.height = `${targetSlot.h}px`;
          lens.style.setProperty('--lg-slot-x', `${targetSlot.x}px`);
          lens.style.setProperty('--lg-slot-y', `${targetSlot.y}px`);
        }

        if (finalTab !== navTabRef.current) {
          justReleasedDragRef.current = true;
          setNavTab(finalTab);
        }
      }
    },
    !policy.reduceMotion
  );

  const handleTrackPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (draggingActiveRef.current) return;
    const cx = e.clientX;
    const cy = e.clientY;
    if (hoverLightRafRef.current) cancelAnimationFrame(hoverLightRafRef.current);
    hoverLightRafRef.current = requestAnimationFrame(() => {
      hoverLightRafRef.current = 0;
      const lens = lensRef.current;
      if (!lens || draggingActiveRef.current) return;
      const r = lens.getBoundingClientRect();
      if (!r.width || !r.height) return;
      syncLensLightFast(lens, r.left + r.width / 2, r.top + r.height / 2, r.width, r.height, cx, cy);
    });
  };

  const handleTrackClickCapture = (e: ReactMouseEvent<HTMLDivElement>) => {
    if (suppressClickRef.current) {
      suppressClickRef.current = false;
      e.preventDefault();
      e.stopPropagation();
    }
  };

  return (
    <GlassSurface
      size="large"
      material="clear"
      radius="pill"
      renderer="css"
      refraction={0}
      chroma={false}
      className="pane-surface nav-rail nav-rail-crystal crystal-glass-shell"
      role="navigation"
      aria-label="主导航"
    >
      <div className="nav-rail-inner">
        {/* 顶部脉信品牌标识（替代原顶部标题栏，支持桌面拖拽窗口；悬停在右侧弹出冰川玻璃版本胶囊并触发单次心电脉动） */}
        <div
          className="nav-brand-badge"
          data-tauri-drag-region
          aria-label={appVersion ? `脉信 PulseIM ${appVersion}` : '脉信 PulseIM'}
          onMouseEnter={(e) => {
            const rect = e.currentTarget.getBoundingClientRect();
            setBrandTipPos({ left: rect.right + 12, top: rect.top + rect.height / 2 });
          }}
          onMouseLeave={() => setBrandTipPos(null)}
          onMouseDown={() => setBrandTipPos(null)}
        >
          <BrandLogo size={30} />
        </div>
        {brandTipPos && typeof document !== 'undefined'
          ? createPortal(
              <div
                className="sc-brand-ver-tip"
                role="tooltip"
                style={{ left: `${brandTipPos.left}px`, top: `${brandTipPos.top}px` }}
              >
                <span className="sc-brand-ver-name">脉信 PulseIM</span>
                {appVersion ? <span className="sc-brand-ver-pill tabular">{appVersion}</span> : null}
              </div>,
              document.body
            )
          : null}

        {/* 顶部用户头像 */}
        <button
          type="button"
          className="nav-avatar-btn"
          title={`${currentUser?.nickname || ''} (@${currentUser?.username || ''}) | 点击编辑个人资料`}
          onClick={() => openProfile()}
        >
          <UserAvatar
            name={currentUser?.nickname || 'U'}
            seed={currentUser?.username || 'u'}
            src={currentUser?.avatar}
            size="md"
            clickable
          />
          {presenceSettings.mode === 'NONE' ? (
            <span
              className="nav-stealth-badge stealth-none"
              title="当前全员隐身中 · 点击调整在线状态"
              onClick={(e) => {
                e.stopPropagation();
                setShowPresenceModal(true);
              }}
            >
              <MoonStar size={10} />
            </span>
          ) : presenceSettings.mode === 'EXCEPT' || presenceSettings.mode === 'ONLY' ? (
            <span
              className="nav-stealth-badge stealth-partial"
              title={`${presenceSummaryText} · 点击调整在线状态`}
              onClick={(e) => {
                e.stopPropagation();
                setShowPresenceModal(true);
              }}
            >
              <EyeOff size={10} />
            </span>
          ) : currentUser?.statusEmoji ? (
            <span className="nav-status-emoji" title={currentUser.statusText || '当前状态'}>
              {currentUser.statusEmoji}
            </span>
          ) : (
            <span className={`ws-dot ${wsState}`} />
          )}
        </button>

        {/* 全高一体式液态玻璃竖栏内的可拖拽滑动折射透镜（纯 GPU CSS 合成 + 零回流高速跟手） */}
        <div
          ref={trackRef}
          className="nav-dock-track"
          onPointerMove={handleTrackPointerMove}
          onClickCapture={handleTrackClickCapture}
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
            className="lg-selection-lens nav-dock-lens liquid-crystal-lens"
          >
            <span
              ref={lensBodyRef}
              className="liquid-lens-caustic nav-dock-lens-body"
              onAnimationEnd={(e) => {
                e.currentTarget.classList.remove('is-gliding-x', 'is-gliding-y');
              }}
            />
          </GlassSurface>

          <button
            type="button"
            data-tab="chats"
            className="nav-dock-tab"
            aria-current={navTab === 'chats' ? 'page' : undefined}
            aria-label="消息"
            onClick={() => setNavTab('chats')}
          >
            <span className="nav-dock-ic">
              <MessageSquare size={19} />
              {totalUnread > 0 ? (
                <span className="nav-badge-float">
                  <GlassBadge count={totalUnread} max={99} tone="notification" aria-label={`${totalUnread} 条未读消息`} />
                </span>
              ) : null}
            </span>
            <span className="nav-dock-label">消息</span>
          </button>

          <button
            type="button"
            data-tab="contacts"
            className="nav-dock-tab"
            aria-current={navTab === 'contacts' ? 'page' : undefined}
            aria-label="通讯录与好友申请"
            onClick={() => setNavTab('contacts')}
          >
            <span className="nav-dock-ic">
              <Users size={19} />
              {pendingFriendRequestCount > 0 ? (
                <span className="nav-badge-float">
                  <GlassBadge
                    count={pendingFriendRequestCount}
                    max={99}
                    tone="notification"
                    aria-label={`${pendingFriendRequestCount} 条待处理好友申请`}
                  />
                </span>
              ) : null}
            </span>
            <span className="nav-dock-label">通讯录</span>
          </button>
        </div>

        {/* 底部快捷主题切换与设置入口 */}
        <div className="nav-bottom">
          <button
            type="button"
            className="nav-theme-btn"
            aria-label={theme === 'dark' ? '切换浅色外观' : '切换深色外观'}
            title={theme === 'dark' ? '切换浅色外观' : '切换深色外观'}
            onClick={() => toggleTheme()}
          >
            {theme === 'dark' ? <Sun size={17} /> : <Moon size={17} />}
          </button>

          <div className="nav-btn-wrap">
            <Popover open={settingsOpen} onOpenChange={setSettingsOpen}>
              <PopoverTrigger asChild>
                <button
                  type="button"
                  aria-label="设置与偏好"
                  aria-pressed={settingsOpen}
                  className={`nav-settings-btn${settingsOpen ? ' is-open' : ''}`}
                >
                  <span className="nav-dock-ic">
                    <Settings size={19} className="nav-settings-gear" />
                    {isTauriRuntime() && availableUpdate?.available ? (
                      <span className="nav-update-dot" aria-label="发现新版本" />
                    ) : null}
                  </span>
                  <span className="nav-dock-label">设置</span>
                </button>
              </PopoverTrigger>
              <PopoverContent side="right" align="end" sideOffset={14} className="sc-settings-popover">
                <div className="sc-pop-caption">设置与偏好</div>

                <div className="sc-pop-card">
                  <button
                    type="button"
                    className="sc-pop-row"
                    onClick={() => {
                      setSettingsOpen(false);
                      openProfile();
                    }}
                  >
                    <span className="sc-pop-row-left">
                      <span className="sc-pop-row-ic">
                        <User size={14} />
                      </span>
                      <span className="truncate">个人资料与状态</span>
                    </span>
                    <ChevronRight size={14} className="shrink-0 text-muted-foreground" />
                  </button>

                  <div className="sc-pop-sep" />

                  <button
                    type="button"
                    className="sc-pop-row"
                    onClick={() => {
                      setSettingsOpen(false);
                      setShowPresenceModal(true);
                    }}
                  >
                    <span className="sc-pop-row-left">
                      <span className="sc-pop-row-ic">
                        {presenceSettings.mode === 'NONE' ? (
                          <MoonStar size={14} />
                        ) : presenceSettings.mode !== 'ALL' ? (
                          <EyeOff size={14} />
                        ) : (
                          <Radio size={14} />
                        )}
                      </span>
                      <span className="truncate">在线状态与隐身</span>
                    </span>
                    <span className="inline-flex shrink-0 items-center gap-1 text-[12px] text-muted-foreground">
                      <span className="max-w-[74px] truncate">{presenceSummaryText}</span>
                      <ChevronRight size={14} />
                    </span>
                  </button>

                  {onOpenDevicesModal ? (
                    <>
                      <div className="sc-pop-sep" />
                      <button
                        type="button"
                        className="sc-pop-row"
                        onClick={() => {
                          setSettingsOpen(false);
                          onOpenDevicesModal();
                        }}
                      >
                        <span className="sc-pop-row-left">
                          <span className="sc-pop-row-ic">
                            <Laptop size={14} />
                          </span>
                          <span className="truncate">登录设备</span>
                        </span>
                        <span className="inline-flex shrink-0 items-center gap-1 text-[12px] text-muted-foreground">
                          {devices.length > 0 ? <span className="tabular">{devices.length} 台</span> : null}
                          <ChevronRight size={14} />
                        </span>
                      </button>
                    </>
                  ) : null}
                </div>

                <div className="sc-pop-card">
                  <div className="sc-pop-row is-static">
                    <span className="sc-pop-row-left">
                      <span className="sc-pop-row-ic">
                        {theme === 'dark' ? <Moon size={14} /> : <Sun size={14} />}
                      </span>
                      <span>深色外观</span>
                    </span>
                    <Switch
                      aria-label="深色外观"
                      checked={theme === 'dark'}
                      onCheckedChange={() => toggleTheme()}
                    />
                  </div>

                  <div className="sc-pop-sep" />

                  <div className="sc-pop-row is-static">
                    <span className="sc-pop-row-left">
                      <span className="sc-pop-row-ic">
                        {soundEnabled ? <Volume2 size={14} /> : <VolumeX size={14} />}
                      </span>
                      <span>新消息提示音</span>
                    </span>
                    <Switch
                      aria-label="新消息提示音"
                      checked={soundEnabled}
                      onCheckedChange={() => toggleSound()}
                    />
                  </div>

                  <div className="sc-pop-sep" />

                  <div className="sc-pop-row is-static">
                    <span className="sc-pop-row-left">
                      <span className="sc-pop-row-ic">
                        <SmilePlus size={14} />
                      </span>
                      <span>消息悬停表态栏</span>
                    </span>
                    <Switch
                      aria-label="消息悬停表态栏"
                      checked={hoverActionsEnabled}
                      onCheckedChange={() => toggleHoverActions()}
                    />
                  </div>

                  <div className="sc-pop-sep" />

                  <div className="sc-pop-row is-static">
                    <span className="sc-pop-row-left">
                      <span className="sc-pop-row-ic">
                        {desktopNotifyEnabled ? <Bell size={14} /> : <BellOff size={14} />}
                      </span>
                      <span>{isTauriRuntime() ? '系统桌面通知' : '浏览器桌面通知'}</span>
                    </span>
                    <Switch
                      aria-label={isTauriRuntime() ? '系统桌面通知' : '浏览器桌面通知'}
                      checked={desktopNotifyEnabled}
                      onCheckedChange={() => {
                        void toggleDesktopNotify();
                      }}
                    />
                  </div>

                  {!isTauriRuntime() && authConfig.showDemoMode ? (
                    <>
                      <div className="sc-pop-sep" />
                      <div className="sc-pop-row is-static">
                        <span className="sc-pop-row-left">
                          <span className="sc-pop-row-ic">
                            <FlaskConical size={14} />
                          </span>
                          <span>面试演练模式</span>
                        </span>
                        <Switch
                          aria-label="面试演练模式"
                          checked={demoMode}
                          onCheckedChange={() => toggleDemoMode()}
                        />
                      </div>
                    </>
                  ) : null}
                </div>

                <div className="sc-pop-card">
                  {isTauriRuntime() ? (
                    <>
                      <button
                        type="button"
                        className="sc-pop-row"
                        onClick={() => {
                          setSettingsOpen(false);
                          void handleCheckUpdate();
                        }}
                      >
                        <span className="sc-pop-row-left">
                          <span className="sc-pop-row-ic">
                            <DownloadCloud size={14} />
                          </span>
                          <span className="truncate">
                            {checkingUpdate
                              ? '正在检查更新...'
                              : availableUpdate?.available
                                ? '发现新版本'
                                : '检查客户端更新'}
                          </span>
                        </span>
                        <span className="inline-flex shrink-0 items-center gap-1">
                          {availableUpdate?.available && availableUpdate.version ? (
                            <span className="nav-update-pill tabular">v{availableUpdate.version}</span>
                          ) : null}
                          <ChevronRight size={14} className="text-muted-foreground" />
                        </span>
                      </button>
                      <div className="sc-pop-sep" />
                    </>
                  ) : null}

                  <button
                    type="button"
                    className="sc-pop-row"
                    onClick={() => {
                      setSettingsOpen(false);
                      void handleExportLogs();
                    }}
                  >
                    <span className="sc-pop-row-left">
                      <span className="sc-pop-row-ic">
                        <FileCode2 size={14} />
                      </span>
                      <span className="truncate">导出诊断日志</span>
                    </span>
                    <ChevronRight size={14} className="shrink-0 text-muted-foreground" />
                  </button>

                  <div className="sc-pop-sep" />

                  <button
                    type="button"
                    className="sc-pop-row is-danger"
                    onClick={() => {
                      setSettingsOpen(false);
                      logout();
                    }}
                  >
                    <span className="sc-pop-row-left">
                      <span className="sc-pop-row-ic">
                        <LogOut size={14} />
                      </span>
                      <span className="truncate">退出登录</span>
                    </span>
                  </button>
                </div>
              </PopoverContent>
            </Popover>
            {!isTauriRuntime() && demoMode ? <span className="demo-dot" title="当前处于面试演练模式" /> : null}
          </div>
        </div>
      </div>
    </GlassSurface>
  );
}
