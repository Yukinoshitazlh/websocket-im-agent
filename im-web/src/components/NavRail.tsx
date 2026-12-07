import {
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent
} from 'react';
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
  Sun,
  User,
  Users,
  Volume2,
  VolumeX
} from 'lucide-react';
import {
  elementAt,
  GlassBadge,
  GlassSurface,
  useFusion,
  useGlassPolicy,
  useMediaQuery,
  usePull
} from '@ttqtt/liquid-glass-react';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Separator } from '@/components/ui/separator';
import { Switch } from '@/components/ui/switch';
import {
  selectPendingFriendRequestCount,
  selectPresenceSummaryText,
  useChatStore
} from '../stores/chat';
import {
  checkDesktopUpdate,
  exportDiagnosticLogs,
  isTauriRuntime
} from '../utils/runtime';
import { UserAvatar } from './UserAvatar';

function getLensOrigin(lens: HTMLElement | null) {
  if (!lens) return null;
  const r = lens.getBoundingClientRect();
  if (!r.width || !r.height) return null;
  const sx = parseFloat(lens.style.getPropertyValue('--lg-shift-x')) || 0;
  const sy = parseFloat(lens.style.getPropertyValue('--lg-shift-y')) || 0;
  return { x: r.left + r.width / 2 - sx, y: r.top + r.height / 2 - sy };
}

function getTrackSpan(track: HTMLElement | null, lens: HTMLElement | null, axis: 'x' | 'y') {
  const origin = getLensOrigin(lens);
  if (!track || !lens || !origin) return null;
  const rect = track.getBoundingClientRect();
  if (!rect.width || !rect.height) return null;
  const clampPair = (a: number, b: number): [number, number] => (a <= b ? [a, b] : [0, 0]);
  if (axis === 'y') {
    const half = lens.offsetHeight / 2;
    return { y: clampPair(rect.top + half - origin.y, rect.bottom - half - origin.y) };
  }
  const half = lens.offsetWidth / 2;
  return { x: clampPair(rect.left + half - origin.x, rect.right - half - origin.x) };
}

function syncLensLight(lens: HTMLElement | null, clientX: number, clientY: number) {
  if (!lens) return;
  const r = lens.getBoundingClientRect();
  if (!r.width || !r.height) return;
  const lx = Math.max(0, Math.min(100, ((clientX - r.left) / r.width) * 100));
  const ly = Math.max(0, Math.min(100, ((clientY - r.top) / r.height) * 100));
  const angle = 90 + (Math.atan2(clientY - (r.top + r.height / 2), clientX - (r.left + r.width / 2)) * 180) / Math.PI;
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
  const toggleDesktopNotify = useChatStore((s) => s.toggleDesktopNotify);
  const toggleDemoMode = useChatStore((s) => s.toggleDemoMode);
  const requestConfirm = useChatStore((s) => s.requestConfirm);
  const pushToast = useChatStore((s) => s.pushToast);
  const logout = useChatStore((s) => s.logout);

  const [settingsOpen, setSettingsOpen] = useState(false);
  const [checkingUpdate, setCheckingUpdate] = useState(false);

  const handleCheckUpdate = async () => {
    if (checkingUpdate) return;
    setCheckingUpdate(true);
    try {
      const res = await checkDesktopUpdate();
      if (!res.available) {
        pushToast('当前已是最新版本', 'success');
        return;
      }
      const ok = await requestConfirm({
        title: `发现新版本 v${res.version}`,
        message: res.body
          ? `${res.body.slice(0, 260)}\n\n是否立即下载并安装更新？完成后将自动重启客户端。`
          : `发现 PulseIM 新版本 v${res.version}，是否立即下载并安装更新？`,
        confirmLabel: '立即更新并重启'
      });
      if (!ok || !res.install) return;
      pushToast('正在下载更新安装包，请稍候...', 'info');
      await res.install((pct) => {
        if (pct === 100) {
          pushToast('下载完成，正在安装并重启客户端...', 'success');
        }
      });
    } catch (e: any) {
      pushToast('检查更新失败：' + (e?.message || '请确认网络连接或发布仓库配置'), 'error');
    } finally {
      setCheckingUpdate(false);
    }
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
      pushToast(`诊断日志已导出：${filename}`, 'success');
    } catch (e: any) {
      pushToast('导出日志失败：' + (e?.message || '未知错误'), 'error');
    }
  };

  const policy = useGlassPolicy();
  const isCompact = useMediaQuery('(max-width: 768px)');
  const axis: 'x' | 'y' = isCompact ? 'x' : 'y';

  const trackRef = useRef<HTMLDivElement | null>(null);
  const lensRef = useRef<HTMLDivElement | null>(null);
  const lensBodyRef = useRef<HTMLSpanElement | null>(null);
  const prevSlotRef = useRef<{ x: number; y: number } | null>(null);
  const prevTabRef = useRef(navTab);
  const navTabRef = useRef(navTab);
  navTabRef.current = navTab;
  const initializedRef = useRef(false);
  const draggedRef = useRef(false);
  const suppressClickRef = useRef(false);

  const totalUnread = useMemo(
    () => conversations.reduce((sum, c) => (c.muted ? sum : sum + (c.unreadCount || 0)), 0),
    [conversations]
  );

  // 实时同步滑动水晶折射透镜的槽位与水滴沿运动轴弹性形变
  useLayoutEffect(() => {
    const track = trackRef.current;
    const lens = lensRef.current;
    if (!track || !lens) return;

    const place = () => {
      const activeEl = track.querySelector<HTMLElement>('.nav-dock-tab[aria-current="page"]');
      const firstPaint = !initializedRef.current;
      if (firstPaint) lens.style.transition = 'none';
      if (activeEl) {
        const nx = activeEl.offsetLeft;
        const ny = activeEl.offsetTop;
        if (lens.getAttribute('data-pulling') === 'true' && prevSlotRef.current) {
          const sx = parseFloat(lens.style.getPropertyValue('--lg-shift-x')) || 0;
          const sy = parseFloat(lens.style.getPropertyValue('--lg-shift-y')) || 0;
          lens.style.setProperty('--lg-shift-x', `${(sx - (nx - prevSlotRef.current.x)).toFixed(2)}px`);
          lens.style.setProperty('--lg-shift-y', `${(sy - (ny - prevSlotRef.current.y)).toFixed(2)}px`);
        }
        prevSlotRef.current = { x: nx, y: ny };
        lens.style.width = `${activeEl.offsetWidth}px`;
        lens.style.height = `${activeEl.offsetHeight}px`;
        lens.style.setProperty('--lg-slot-x', `${nx}px`);
        lens.style.setProperty('--lg-slot-y', `${ny}px`);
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

    // 点击切换 Tab 时触发通透液态水滴沿运动轴拉伸 -> 落位弹性回弹
    if (prevTabRef.current !== navTab && !policy.reduceMotion && lens.getAttribute('data-pulling') !== 'true') {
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

  // 复用组件库原生液态尾迹融合（useFusion）与按住任意 Tab 可拖拽划选（usePull）
  const fusionLayer = useFusion(trackRef, {
    itemSelector: '.nav-dock-tab',
    lensSelector: '.lg-selection-lens'
  });

  usePull(
    trackRef,
    {
      axis,
      limit: 20,
      stretch: 0.96,
      threshold: 5,
      targets: () => (lensRef.current ? [lensRef.current] : []),
      origin: () => getLensOrigin(lensRef.current),
      range: () => getTrackSpan(trackRef.current, lensRef.current, axis),
      grab: (ev) => Boolean((ev.target as HTMLElement | null)?.closest('.nav-dock-tab')),
      onPress: (ev) => {
        draggedRef.current = false;
        syncLensLight(lensRef.current, ev.clientX, ev.clientY);
        const tabEl = (ev.target as HTMLElement | null)?.closest<HTMLElement>('.nav-dock-tab');
        const pressedTab = tabEl?.dataset.tab as 'chats' | 'contacts' | undefined;
        if (pressedTab && pressedTab !== navTabRef.current) {
          setNavTab(pressedTab);
        }
      },
      onMove: (ev) => {
        draggedRef.current = true;
        syncLensLight(lensRef.current, ev.clientX, ev.clientY);
        const hit = elementAt(ev, '.nav-dock-tab');
        const nextTab = hit?.dataset.tab as 'chats' | 'contacts' | undefined;
        if (nextTab && nextTab !== navTabRef.current) {
          setNavTab(nextTab);
        }
      },
      onRelease: () => {
        if (!draggedRef.current) return;
        draggedRef.current = false;
        suppressClickRef.current = true;
        window.setTimeout(() => {
          suppressClickRef.current = false;
        }, 0);
      }
    },
    !policy.reduceMotion
  );

  const handleTrackPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    syncLensLight(lensRef.current, e.clientX, e.clientY);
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
      renderer={theme === 'dark' ? 'css' : 'auto'}
      refraction={theme === 'dark' ? 0 : 34}
      chroma={theme !== 'dark'}
      className="pane-surface nav-rail nav-rail-crystal crystal-glass-shell"
      role="navigation"
      aria-label="主导航"
    >
      <div className="nav-rail-inner">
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

        {/* 全高一体式液态玻璃竖栏内的可拖拽滑动折射透镜（点击水滴拉伸 + 按住拖拽透亮放大折射 + 色散边缘） */}
        <div
          ref={trackRef}
          className="nav-dock-track"
          onPointerMove={handleTrackPointerMove}
          onClickCapture={handleTrackClickCapture}
        >
          {fusionLayer}
          <GlassSurface
            ref={lensRef}
            material="clear"
            size="small"
            radius="pill"
            renderer={theme === 'dark' ? 'css' : 'auto'}
            refraction={theme === 'dark' ? 0 : 34}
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

        {/* 底部设置入口（shadcn Popover + Switch，极简清晰且不改交互） */}
        <div className="nav-bottom">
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
                  </span>
                  <span className="nav-dock-label">设置</span>
                </button>
              </PopoverTrigger>
              <PopoverContent side="right" align="end" sideOffset={12} className="w-[268px] p-2">
                <div className="px-2.5 py-1.5 text-[12px] font-semibold text-muted-foreground">
                  设置与偏好
                </div>

                <div className="flex flex-col gap-0.5">
                  <button
                    type="button"
                    className="flex w-full cursor-pointer items-center gap-2.5 rounded-[10px] px-2.5 py-2 text-left text-[14px] text-foreground transition-colors hover:bg-secondary"
                    onClick={() => {
                      setSettingsOpen(false);
                      openProfile();
                    }}
                  >
                    <User size={15} className="text-muted-foreground" />
                    <span className="flex-1 truncate">个人资料与状态</span>
                    <ChevronRight size={14} className="text-muted-foreground" />
                  </button>

                  <button
                    type="button"
                    className="flex w-full cursor-pointer items-center gap-2.5 rounded-[10px] px-2.5 py-2 text-left text-[14px] text-foreground transition-colors hover:bg-secondary"
                    onClick={() => {
                      setSettingsOpen(false);
                      setShowPresenceModal(true);
                    }}
                  >
                    {presenceSettings.mode === 'NONE' ? (
                      <MoonStar size={15} className="text-muted-foreground" />
                    ) : presenceSettings.mode !== 'ALL' ? (
                      <EyeOff size={15} className="text-muted-foreground" />
                    ) : (
                      <Radio size={15} className="text-muted-foreground" />
                    )}
                    <span className="flex-1 truncate">在线状态与隐身</span>
                    <span className="max-w-[78px] truncate text-[12px] text-muted-foreground">
                      {presenceSummaryText}
                    </span>
                    <ChevronRight size={14} className="text-muted-foreground" />
                  </button>

                  {onOpenDevicesModal ? (
                    <button
                      type="button"
                      className="flex w-full cursor-pointer items-center gap-2.5 rounded-[10px] px-2.5 py-2 text-left text-[14px] text-foreground transition-colors hover:bg-secondary"
                      onClick={() => {
                        setSettingsOpen(false);
                        onOpenDevicesModal();
                      }}
                    >
                      <Laptop size={15} className="text-muted-foreground" />
                      <span className="flex-1 truncate">登录设备与安全</span>
                      {devices.length > 0 ? (
                        <span className="tabular text-[12px] text-muted-foreground">{devices.length} 台</span>
                      ) : null}
                      <ChevronRight size={14} className="text-muted-foreground" />
                    </button>
                  ) : null}
                </div>

                <Separator className="my-1.5" />

                <div className="flex flex-col gap-0.5">
                  <div className="flex items-center justify-between gap-2.5 rounded-[10px] px-2.5 py-2 text-[14px] text-foreground">
                    <span className="inline-flex items-center gap-2.5">
                      {theme === 'dark' ? (
                        <Moon size={15} className="text-muted-foreground" />
                      ) : (
                        <Sun size={15} className="text-muted-foreground" />
                      )}
                      <span>深色外观</span>
                    </span>
                    <Switch
                      aria-label="深色外观"
                      checked={theme === 'dark'}
                      onCheckedChange={() => toggleTheme()}
                    />
                  </div>

                  <div className="flex items-center justify-between gap-2.5 rounded-[10px] px-2.5 py-2 text-[14px] text-foreground">
                    <span className="inline-flex items-center gap-2.5">
                      {soundEnabled ? (
                        <Volume2 size={15} className="text-muted-foreground" />
                      ) : (
                        <VolumeX size={15} className="text-muted-foreground" />
                      )}
                      <span>新消息提示音</span>
                    </span>
                    <Switch
                      aria-label="新消息提示音"
                      checked={soundEnabled}
                      onCheckedChange={() => toggleSound()}
                    />
                  </div>

                  <div className="flex items-center justify-between gap-2.5 rounded-[10px] px-2.5 py-2 text-[14px] text-foreground">
                    <span className="inline-flex items-center gap-2.5">
                      {desktopNotifyEnabled ? (
                        <Bell size={15} className="text-muted-foreground" />
                      ) : (
                        <BellOff size={15} className="text-muted-foreground" />
                      )}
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
                    <div className="flex items-center justify-between gap-2.5 rounded-[10px] px-2.5 py-2 text-[14px] text-foreground">
                      <span className="inline-flex items-center gap-2.5">
                        <FlaskConical size={15} className="text-muted-foreground" />
                        <span>面试演练模式</span>
                      </span>
                      <Switch
                        aria-label="面试演练模式"
                        checked={demoMode}
                        onCheckedChange={() => toggleDemoMode()}
                      />
                    </div>
                  ) : null}
                </div>

                <Separator className="my-1.5" />

                <div className="flex flex-col gap-0.5">
                  {isTauriRuntime() ? (
                    <button
                      type="button"
                      className="flex w-full cursor-pointer items-center gap-2.5 rounded-[10px] px-2.5 py-2 text-left text-[14px] text-foreground transition-colors hover:bg-secondary"
                      onClick={() => {
                        setSettingsOpen(false);
                        void handleCheckUpdate();
                      }}
                    >
                      <DownloadCloud size={15} className="text-muted-foreground" />
                      <span className="flex-1 truncate">
                        {checkingUpdate ? '正在检查更新...' : '检查客户端更新'}
                      </span>
                      <ChevronRight size={14} className="text-muted-foreground" />
                    </button>
                  ) : null}

                  <button
                    type="button"
                    className="flex w-full cursor-pointer items-center gap-2.5 rounded-[10px] px-2.5 py-2 text-left text-[14px] text-foreground transition-colors hover:bg-secondary"
                    onClick={() => {
                      setSettingsOpen(false);
                      void handleExportLogs();
                    }}
                  >
                    <FileCode2 size={15} className="text-muted-foreground" />
                    <span className="flex-1 truncate">导出诊断日志</span>
                    <ChevronRight size={14} className="text-muted-foreground" />
                  </button>

                  <button
                    type="button"
                    className="flex w-full cursor-pointer items-center gap-2.5 rounded-[10px] px-2.5 py-2 text-left text-[14px] font-semibold text-destructive-ink transition-colors hover:bg-destructive-subtle"
                    onClick={() => {
                      setSettingsOpen(false);
                      logout();
                    }}
                  >
                    <LogOut size={15} />
                    <span className="flex-1 truncate">退出登录</span>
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
