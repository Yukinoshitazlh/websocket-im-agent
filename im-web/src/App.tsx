import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type ClipboardEvent,
  type DragEvent,
  type KeyboardEvent
} from 'react';
import {
  ArrowDown,
  AtSign,
  Bell,
  Forward,
  Sparkles,
  Upload,
  X
} from 'lucide-react';
import {
  BackdropToneProvider,
  GlassButton,
  GlassIconButton,
  GlassProvider,
  GlassSurface,
  MaterialView,
  Text,
  Tooltip,
  type GlassMenuItem,
  type GlassStrings
} from '@ttqtt/liquid-glass-react';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle
} from '@/components/ui/alert-dialog';
import {
  registerRtcSignalListener,
  selectActiveConversation,
  useChatStore
} from './stores/chat';
import type { ChatMessage, Conversation, RtcSignalPayload, UserProfile } from './types/im';
import {
  extractDroppedFiles,
  hasDraggedFiles,
  isImageFileCandidate,
  type PendingFile
} from './utils/fileDrop';
import { formatDateDivider } from './utils/format';
import {
  emitDesktopEvent,
  focusDesktopWindow,
  isDesktopRtcWindowOpen,
  isTauriRuntime,
  listenDesktopEvent,
  listenDesktopWindowMaximized,
  openDesktopChatPopout,
  openDesktopRtcWindow,
  resolveAssetUrl,
  setDesktopMainWindowMode,
  startDesktopWindowResize,
  syncDesktopUnreadCount,
  type DesktopResizeDirection
} from './utils/runtime';
import { AuthView } from './components/AuthView';
import { ChatComposer, type MentionOption } from './components/ChatComposer';
import { ChatStageHeader } from './components/ChatStageHeader';
import { ContactDetailStage } from './components/ContactDetailStage';
import type { FloatingWindowItem } from './components/FloatingPopoutManager';
import { NavRail } from './components/NavRail';
import { openCallPopupWindow, RtcCallModal, type OutgoingCallRequest } from './components/RtcCallModal';
import { SidebarRail, type PopoutDropPosition } from './components/SidebarRail';
import { MessageItem } from './components/MessageItem';
import { AgentStreamCard } from './components/AgentStreamCard';
import { ApprovalCard } from './components/ApprovalCard';
import { InspectorDrawer, type DrawerTab } from './components/InspectorDrawer';
import { WindowControls } from './components/WindowControls';

// 路由/弹窗级代码分割：按需懒加载重型业务面板与弹窗，大幅降低首屏 JS 体积与解析耗时
const DevicesModal = lazy(() => import('./components/DevicesModal').then((m) => ({ default: m.DevicesModal })));
const FloatingPopoutManager = lazy(() =>
  import('./components/FloatingPopoutManager').then((m) => ({ default: m.FloatingPopoutManager }))
);
const ContactsPanel = lazy(() => import('./components/ContactsPanel').then((m) => ({ default: m.ContactsPanel })));
const GroupModal = lazy(() => import('./components/GroupModal').then((m) => ({ default: m.GroupModal })));
const ReadDetailModal = lazy(() => import('./components/ReadDetailModal').then((m) => ({ default: m.ReadDetailModal })));
const ForwardModal = lazy(() => import('./components/ForwardModal').then((m) => ({ default: m.ForwardModal })));
const BundleViewerModal = lazy(() =>
  import('./components/BundleViewerModal').then((m) => ({ default: m.BundleViewerModal }))
);
const ProfileModal = lazy(() => import('./components/ProfileModal').then((m) => ({ default: m.ProfileModal })));
const PresenceModal = lazy(() => import('./components/PresenceModal').then((m) => ({ default: m.PresenceModal })));

const ZH_GLASS_STRINGS: Partial<GlassStrings> = {
  close: '关闭',
  cancel: '取消',
  decrease: '减少',
  increase: '增加',
  clearSearch: '清除搜索',
  searchCommands: '搜索指令',
  noResults: '无匹配结果',
  back: '返回',
  resizeSidebar: '调整侧边栏宽度',
  morePathLevels: '更多路径层级',
  moreToolbarItems: '更多工具项'
};

const DESKTOP_RESIZE_HANDLES: Array<{ dir: DesktopResizeDirection; cls: string }> = [
  { dir: 'North', cls: 'edge-n' },
  { dir: 'South', cls: 'edge-s' },
  { dir: 'East', cls: 'edge-e' },
  { dir: 'West', cls: 'edge-w' },
  { dir: 'NorthWest', cls: 'corner-nw' },
  { dir: 'NorthEast', cls: 'corner-ne' },
  { dir: 'SouthWest', cls: 'corner-sw' },
  { dir: 'SouthEast', cls: 'corner-se' }
];

function WorkbenchShell() {
  const token = useChatStore((s) => s.token);
  const currentUser = useChatStore((s) => s.currentUser);
  const conversations = useChatStore((s) => s.conversations);
  const friends = useChatStore((s) => s.friends);
  const friendRequests = useChatStore((s) => s.friendRequests);
  const navTab = useChatStore((s) => s.navTab);
  const activeConvId = useChatStore((s) => s.activeConvId);
  const activeConversation = useChatStore(selectActiveConversation);
  const activeMembers = useChatStore((s) => s.activeMembers);
  const activePins = useChatStore((s) => s.activePins);
  const messages = useChatStore((s) => s.messages);
  const messagesConvId = useChatStore((s) => s.messagesConvId);
  const hasMoreHistory = useChatStore((s) => s.hasMoreHistory);
  const loadingOlder = useChatStore((s) => s.loadingOlder);
  const demoMode = useChatStore((s) => s.demoMode);
  const typingHint = useChatStore((s) => s.typingHint);
  const syncNotice = useChatStore((s) => s.syncNotice);
  const unreadDigestBanner = useChatStore((s) => s.unreadDigestBanner);
  const unreadStartSeq = useChatStore((s) => s.unreadStartSeq);
  const mentionJumpSeq = useChatStore((s) => s.mentionJumpSeq);
  const highlightedSeq = useChatStore((s) => s.highlightedSeq);
  const multiSelectMode = useChatStore((s) => s.multiSelectMode);
  const selectedMsgIds = useChatStore((s) => s.selectedMsgIds);
  const replyTarget = useChatStore((s) => s.replyTarget);
  const summarizing = useChatStore((s) => s.summarizing);
  const unreadBelowCount = useChatStore((s) => s.unreadBelowCount);
  const viewingProfile = useChatStore((s) => s.viewingProfile);
  const showPresenceModal = useChatStore((s) => s.showPresenceModal);
  const readDetailMsg = useChatStore((s) => s.readDetailMsg);
  const popoutMembersByConv = useChatStore((s) => s.popoutMembersByConv);
  const viewingBundle = useChatStore((s) => s.viewingBundle);
  const lightboxUrl = useChatStore((s) => s.lightboxUrl);
  const confirmDialog = useChatStore((s) => s.confirmDialog);
  const presenceSettings = useChatStore((s) => s.presenceSettings);
  const agentStreams = useChatStore((s) => s.agentStreams);
  const approvalCards = useChatStore((s) => s.approvalCards);
  const e2eeEnabledConvs = useChatStore((s) => s.e2eeEnabledConvs);
  const uploadProgress = useChatStore((s) => s.uploadProgress);

  const activeStreamsList = useMemo(
    () =>
      Object.values(agentStreams)
        .filter((st) => st.conversationId === activeConvId)
        .sort((a, b) => a.createdAt - b.createdAt),
    [agentStreams, activeConvId]
  );
  const activeApprovalCards = useMemo(
    () => approvalCards.filter((c) => c.conversationId === activeConvId),
    [approvalCards, activeConvId]
  );

  const setActiveConvId = useChatStore((s) => s.setActiveConvId);
  const setUnreadStartSeq = useChatStore((s) => s.setUnreadStartSeq);
  const setMentionJumpSeq = useChatStore((s) => s.setMentionJumpSeq);
  const setUnreadBelowCount = useChatStore((s) => s.setUnreadBelowCount);
  const setUnreadDigestBanner = useChatStore((s) => s.setUnreadDigestBanner);
  const setReplyTarget = useChatStore((s) => s.setReplyTarget);
  const setShowPresenceModal = useChatStore((s) => s.setShowPresenceModal);
  const setViewingProfile = useChatStore((s) => s.setViewingProfile);
  const setViewingBundle = useChatStore((s) => s.setViewingBundle);
  const setReadDetailMsg = useChatStore((s) => s.setReadDetailMsg);
  const setLightboxUrl = useChatStore((s) => s.setLightboxUrl);
  const resolveConfirm = useChatStore((s) => s.resolveConfirm);

  const openProfile = useChatStore((s) => s.openProfile);
  const enterMultiSelect = useChatStore((s) => s.enterMultiSelect);
  const exitMultiSelect = useChatStore((s) => s.exitMultiSelect);
  const toggleSelectMsg = useChatStore((s) => s.toggleSelectMsg);
  const pinMessage = useChatStore((s) => s.pinMessage);
  const unpinMessage = useChatStore((s) => s.unpinMessage);
  const recallMessage = useChatStore((s) => s.recallMessage);
  const toggleReaction = useChatStore((s) => s.toggleReaction);
  const markConvAsReadManual = useChatStore((s) => s.markConvAsReadManual);
  const triggerAiSummary = useChatStore((s) => s.triggerAiSummary);
  const loadOlderMessages = useChatStore((s) => s.loadOlderMessages);
  const flashHighlightSeq = useChatStore((s) => s.flashHighlightSeq);
  const sendTypingSignal = useChatStore((s) => s.sendTypingSignal);
  const sendChatMessage = useChatStore((s) => s.sendChatMessage);
  const sendFileMessage = useChatStore((s) => s.sendFileMessage);
  const sendAudioMessage = useChatStore((s) => s.sendAudioMessage);
  const retryOutboxMessage = useChatStore((s) => s.retryOutboxMessage);
  const selectConversation = useChatStore((s) => s.selectConversation);
  const startDirect = useChatStore((s) => s.startDirect);
  const cancelAgentTask = useChatStore((s) => s.cancelAgentTask);
  const submitApproval = useChatStore((s) => s.submitApproval);
  const setDraftStore = useChatStore((s) => s.setDraft);
  const getDraftStore = useChatStore((s) => s.getDraft);
  const isStealthForConv = useChatStore((s) => s.isStealthForConv);
  const pushToast = useChatStore((s) => s.pushToast);
  const registerPopoutConv = useChatStore((s) => s.registerPopoutConv);
  const unregisterPopoutConv = useChatStore((s) => s.unregisterPopoutConv);

  const [floatingWindows, setFloatingWindows] = useState<FloatingWindowItem[]>([]);
  const popoutZRef = useRef(1);

  const handleOpenPopout = useCallback(
    (conv: Conversation, pos: PopoutDropPosition) => {
      const title = conv.groupRemark || conv.title;
      if (isTauriRuntime()) {
        registerPopoutConv(conv.id);
        void openDesktopChatPopout(conv.id, title, pos.screenX - 228, pos.screenY - 36);
        return;
      }
      registerPopoutConv(conv.id);
      setFloatingWindows((prev) => {
        const nextZ = ++popoutZRef.current;
        const existing = prev.find((w) => w.convId === conv.id);
        if (existing) {
          return prev.map((w) =>
            w.convId === conv.id
              ? { ...w, minimized: false, zIndex: nextZ, pulseNonce: w.pulseNonce + 1 }
              : w
          );
        }
        const defaultW = Math.min(444, Math.max(344, window.innerWidth - 40));
        const defaultH = Math.min(540, Math.max(380, window.innerHeight - 60));
        const cascadeOffset = (prev.length % 4) * 22;
        const rawX = pos.clientX - defaultW * 0.5 + cascadeOffset;
        const rawY = pos.clientY - 28 + cascadeOffset;
        const x = Math.max(16, Math.min(window.innerWidth - defaultW - 16, rawX));
        const y = Math.max(16, Math.min(window.innerHeight - defaultH - 16, rawY));
        return [
          ...prev,
          {
            convId: conv.id,
            x,
            y,
            width: defaultW,
            height: defaultH,
            zIndex: nextZ,
            pinned: false,
            minimized: false,
            pulseNonce: 0
          }
        ];
      });
    },
    [registerPopoutConv]
  );

  const handleFocusFloating = useCallback((convId: string) => {
    const nextZ = ++popoutZRef.current;
    setFloatingWindows((prev) =>
      prev.map((w) => (w.convId === convId ? { ...w, zIndex: nextZ } : w))
    );
  }, []);

  const handleMoveFloating = useCallback((convId: string, x: number, y: number) => {
    setFloatingWindows((prev) =>
      prev.map((w) => (w.convId === convId ? { ...w, x, y } : w))
    );
  }, []);

  const handleResizeFloating = useCallback((convId: string, width: number, height: number) => {
    setFloatingWindows((prev) =>
      prev.map((w) => (w.convId === convId ? { ...w, width, height } : w))
    );
  }, []);

  const handleTogglePinFloating = useCallback((convId: string) => {
    const nextZ = ++popoutZRef.current;
    setFloatingWindows((prev) =>
      prev.map((w) => (w.convId === convId ? { ...w, pinned: !w.pinned, zIndex: nextZ } : w))
    );
  }, []);

  const handleMinimizeFloating = useCallback((convId: string) => {
    setFloatingWindows((prev) =>
      prev.map((w) => (w.convId === convId ? { ...w, minimized: true } : w))
    );
  }, []);

  const handleRestoreFloating = useCallback((convId: string) => {
    const nextZ = ++popoutZRef.current;
    setFloatingWindows((prev) =>
      prev.map((w) => (w.convId === convId ? { ...w, minimized: false, zIndex: nextZ } : w))
    );
  }, []);

  const handleCloseFloating = useCallback(
    (convId: string) => {
      setFloatingWindows((prev) => prev.filter((w) => w.convId !== convId));
      unregisterPopoutConv(convId);
    },
    [unregisterPopoutConv]
  );

  const [contactsMounted, setContactsMounted] = useState(() => navTab === 'contacts');
  const [selectedContactId, setSelectedContactId] = useState<string | null>(null);
  const [isDesktopMaximized, setIsDesktopMaximized] = useState(false);

  useEffect(() => {
    if (navTab === 'contacts') {
      setContactsMounted(true);
      setShowInspector(false);
    }
  }, [navTab]);

  const selectedContact = useMemo<UserProfile | null>(() => {
    if (friends.length === 0) return null;
    if (selectedContactId) {
      const found = friends.find((f) => String(f.id) === String(selectedContactId));
      if (found) return found;
    }
    return friends[0];
  }, [friends, selectedContactId]);

  const isDesktop = isTauriRuntime();
  const isLoggedIn = Boolean(token && currentUser);
  const prevLoggedInRef = useRef<boolean | null>(null);

  useEffect(() => {
    if (!isDesktop) return;
    let active = true;
    let unlisten: (() => void) | undefined;
    void listenDesktopWindowMaximized((next) => {
      if (active) setIsDesktopMaximized(next);
    }).then((fn) => {
      if (active) unlisten = fn;
      else fn();
    });
    return () => {
      active = false;
      unlisten?.();
    };
  }, [isDesktop]);

  useLayoutEffect(() => {
    if (typeof document !== 'undefined') {
      document.documentElement.classList.toggle('is-desktop-maximized', isDesktop && isDesktopMaximized);
    }
  }, [isDesktop, isDesktopMaximized]);

  useLayoutEffect(() => {
    if (typeof document !== 'undefined') {
      document.documentElement.classList.toggle('is-auth-transparent-window', isDesktop && !isLoggedIn);
      document.documentElement.classList.toggle('is-desktop-glass-window', isDesktop && isLoggedIn);
    }
    if (!isDesktop) return;
    if (prevLoggedInRef.current === isLoggedIn) return;
    prevLoggedInRef.current = isLoggedIn;
    if (isLoggedIn) {
      void setDesktopMainWindowMode('workbench', { width: 1260, height: 820, recenter: true });
    } else {
      void setDesktopMainWindowMode('auth', { width: 368, height: 508, recenter: true });
    }
  }, [isDesktop, isLoggedIn]);

  useEffect(() => {
    if (!token) {
      setFloatingWindows([]);
      setContactsMounted(false);
      setSelectedContactId(null);
    }
  }, [token]);

  const [showInspector, setShowInspector] = useState(false);
  const [inspectorMounted, setInspectorMounted] = useState(false);
  const [inspectorVisible, setInspectorVisible] = useState(false);
  const [currentDrawerTab, setCurrentDrawerTab] = useState<DrawerTab>('metrics');
  const [inspectorTabReq, setInspectorTabReq] = useState<DrawerTab | undefined>(undefined);
  const [inspectorReqNonce, setInspectorReqNonce] = useState(0);

  useEffect(() => {
    if (!token) {
      void syncDesktopUnreadCount(0);
      return;
    }
    const convUnread = conversations.reduce((sum, c) => sum + (c.muted ? 0 : Math.max(0, c.unreadCount || 0)), 0);
    const reqUnread = friendRequests.filter((r) => r.direction === 'INCOMING' && r.status === 'PENDING').length;
    void syncDesktopUnreadCount(convUnread + reqUnread);
  }, [token, conversations, friendRequests]);

  // 第 4 模块平滑弹出与收起生命周期（使用 16ms 定时触发，避免双层 rAF 在低帧率/后台被节流导致停留在初始宽）
  useEffect(() => {
    if (showInspector) {
      setInspectorMounted(true);
      const timer = window.setTimeout(() => {
        setInspectorVisible(true);
      }, 16);
      return () => {
        window.clearTimeout(timer);
      };
    }
    setInspectorVisible(false);
    const timer = window.setTimeout(() => {
      setInspectorMounted(false);
    }, 300);
    return () => window.clearTimeout(timer);
  }, [showInspector]);

  const [showGroupModal, setShowGroupModal] = useState(false);
  const [showForwardModal, setShowForwardModal] = useState(false);
  const [showDevicesModal, setShowDevicesModal] = useState(false);
  const [searchFocusNonce, setSearchFocusNonce] = useState(0);
  const [outgoingCall, setOutgoingCall] = useState<OutgoingCallRequest | null>(null);
  const clearOutgoingCall = useCallback(() => setOutgoingCall(null), []);
  const [fallbackOffer, setFallbackOffer] = useState<RtcSignalPayload | null>(null);
  const clearFallbackOffer = useCallback(() => setFallbackOffer(null), []);
  const [desktopRtcFallback, setDesktopRtcFallback] = useState(false);
  const desktopRtcFallbackRef = useRef(false);
  desktopRtcFallbackRef.current = desktopRtcFallback;
  const handleFallbackCallIdle = useCallback(() => {
    desktopRtcFallbackRef.current = false;
    setDesktopRtcFallback(false);
  }, []);
  const [desktopRtcOpen, setDesktopRtcOpen] = useState(false);
  const desktopRtcOpenRef = useRef(false);
  desktopRtcOpenRef.current = desktopRtcOpen;
  const pendingDesktopRtcReqRef = useRef<Omit<OutgoingCallRequest, 'popupWindow'> | null>(null);
  const pendingDesktopOfferRef = useRef<RtcSignalPayload | null>(null);
  const desktopRtcReadyRef = useRef(false);
  const pendingDesktopRtcSignalsRef = useRef<RtcSignalPayload[]>([]);
  const rtcWindowEpochRef = useRef(0);

  const startRtcCall = useCallback(
    (req: Omit<OutgoingCallRequest, 'popupWindow'>) => {
      const label = req.callType === 'VIDEO' ? '视频通话' : '语音通话';
      const title = `${label} · ${req.peerNickname} - 脉信 PulseIM`;

      // 微信式统一独立系统窗口：语音与视频通话均默认以 360×540 竖版独立小窗停靠主窗右侧弹出
      if (isTauriRuntime()) {
        desktopRtcFallbackRef.current = false;
        setDesktopRtcFallback(false);
        setFallbackOffer(null);
        pendingDesktopRtcReqRef.current = req;
        desktopRtcOpenRef.current = true;
        setDesktopRtcOpen(true);
        void (async () => {
          // 启动前核验独立通话窗真实存活，防止上次异常崩溃导致 readyRef 陈旧
          const alreadyAlive = await isDesktopRtcWindowOpen();
          if (!alreadyAlive) {
            desktopRtcReadyRef.current = false;
          }
          const ok = await openDesktopRtcWindow(title, 360, 540);
          if (!ok) {
            pendingDesktopRtcReqRef.current = null;
            pendingDesktopRtcSignalsRef.current = [];
            desktopRtcReadyRef.current = false;
            desktopRtcOpenRef.current = false;
            setDesktopRtcOpen(false);
            desktopRtcFallbackRef.current = true;
            setDesktopRtcFallback(true);
            setOutgoingCall(req);
            return;
          }
          if (desktopRtcReadyRef.current && pendingDesktopRtcReqRef.current === req) {
            pendingDesktopRtcReqRef.current = null;
            const st = useChatStore.getState();
            if (st.token && st.currentUser) {
              await emitDesktopEvent('pulseim:session-sync', {
                token: st.token,
                currentUser: st.currentUser,
                theme: st.theme,
                hoverActionsEnabled: st.hoverActionsEnabled
              });
            }
            void emitDesktopEvent('pulseim:rtc-start-call', req);
          }
        })();
        return;
      }

      const popupWindow = openCallPopupWindow(title, true, 360, 540);
      setOutgoingCall({ ...req, popupWindow });
    },
    []
  );

  useEffect(() => {
    if (!isTauriRuntime()) return;
    let active = true;
    const unsubs: Array<() => void> = [];

    const registerDesktopListener = async <T,>(
      event: string,
      handler: (payload: T) => void
    ): Promise<boolean> => {
      const unlisten = await listenDesktopEvent<T>(event, handler);
      if (!active) {
        unlisten();
        return false;
      }
      unsubs.push(unlisten);
      return true;
    };

    const openIncomingRtcWindow = (sig: RtcSignalPayload) => {
      pendingDesktopOfferRef.current = sig;
      desktopRtcFallbackRef.current = false;
      setDesktopRtcFallback(false);
      setDesktopRtcOpen(true);
      desktopRtcOpenRef.current = true;
      const callLabel = sig.mediaType === 'VIDEO' || sig.mediaType === 'SCREEN' ? '视频通话' : '语音通话';
      const peerName = sig.fromNickname || '联系人';
      void openDesktopRtcWindow(`${callLabel} · ${peerName} - 脉信 PulseIM`, 360, 540).then(async (ok) => {
        if (!ok) {
          pendingDesktopOfferRef.current = null;
          pendingDesktopRtcSignalsRef.current = [];
          desktopRtcReadyRef.current = false;
          desktopRtcOpenRef.current = false;
          setDesktopRtcOpen(false);
          desktopRtcFallbackRef.current = true;
          setDesktopRtcFallback(true);
          setFallbackOffer(sig);
          return;
        }
        if (desktopRtcReadyRef.current && pendingDesktopOfferRef.current === sig) {
          pendingDesktopOfferRef.current = null;
          const st = useChatStore.getState();
          if (st.token && st.currentUser) {
            await emitDesktopEvent('pulseim:session-sync', {
              token: st.token,
              currentUser: st.currentUser,
              theme: st.theme,
              hoverActionsEnabled: st.hoverActionsEnabled
            });
          }
          if (pendingDesktopRtcReqRef.current) {
            void emitDesktopEvent('pulseim:rtc-signal-in', sig);
          } else {
            void emitDesktopEvent('pulseim:rtc-incoming-offer', sig);
          }
        }
      });
    };

    const unsubRtcDispatch = registerRtcSignalListener((sig) => {
      const myUserId = useChatStore.getState().currentUser?.id ? String(useChatStore.getState().currentUser?.id) : '';
      const isSelfEcho = Boolean(sig.fromUserId && myUserId && String(sig.fromUserId) === myUserId);

      // 主窗处于独立通话窗建窗失败后的降级态时，直接交由主窗内嵌 RtcCallModal 处理信令，不再重复拉起独立窗
      if (desktopRtcFallbackRef.current) {
        return;
      }

      // 桌面端收到来电 OFFER 且尚未打开独立通话窗时，像微信一样自动弹出 360×540 独立系统小窗
      if (sig.signalType === 'OFFER' && !isSelfEcho) {
        if (!desktopRtcOpenRef.current) {
          desktopRtcReadyRef.current = false;
          openIncomingRtcWindow(sig);
          return;
        }
        // 防御性自愈：若上次通话窗被系统强杀导致状态陈旧，立即核验窗口存活并自动重置拉起
        void isDesktopRtcWindowOpen().then((alive) => {
          if (!active || alive || !desktopRtcOpenRef.current || desktopRtcFallbackRef.current) return;
          desktopRtcReadyRef.current = false;
          desktopRtcOpenRef.current = false;
          pendingDesktopRtcReqRef.current = null;
          pendingDesktopRtcSignalsRef.current = [];
          openIncomingRtcWindow(sig);
        });
      }

      if (desktopRtcOpenRef.current && !desktopRtcReadyRef.current) {
        const isTerminal =
          sig.signalType === 'HANGUP' || sig.signalType === 'REJECT' || sig.signalType === 'BUSY';
        if (pendingDesktopRtcSignalsRef.current.length < 64 || isTerminal) {
          pendingDesktopRtcSignalsRef.current.push(sig);
        }
      }
    });
    void (async () => {
      const okOpened = await registerDesktopListener<{ epoch?: number }>(
        'pulseim:rtc-window-opened',
        (payload) => {
          if (!active) return;
          if (typeof payload?.epoch === 'number' && payload.epoch > rtcWindowEpochRef.current) {
            rtcWindowEpochRef.current = payload.epoch;
          }
        }
      );
      if (!okOpened) return;

      const okReady = await registerDesktopListener<boolean>('pulseim:rtc-window-ready', async () => {
        if (!active) return;
        desktopRtcReadyRef.current = true;
        desktopRtcOpenRef.current = true;
        setDesktopRtcOpen(true);
        const st = useChatStore.getState();
        if (st.token && st.currentUser) {
          await emitDesktopEvent('pulseim:session-sync', {
            token: st.token,
            currentUser: st.currentUser,
            theme: st.theme,
            hoverActionsEnabled: st.hoverActionsEnabled
          });
        }
        const pendingOffer = pendingDesktopOfferRef.current;
        const pending = pendingDesktopRtcReqRef.current;
        pendingDesktopOfferRef.current = null;
        pendingDesktopRtcReqRef.current = null;
        const buffered = pendingDesktopRtcSignalsRef.current.slice();
        pendingDesktopRtcSignalsRef.current = [];
        // 同时存在待发呼叫与待收来电时互斥下发：先发呼叫请求，再将来电 OFFER 并入信令队列以走完整 glare 合并/忙线裁决
        if (pending) {
          void emitDesktopEvent('pulseim:rtc-start-call', pending);
          if (pendingOffer) {
            buffered.unshift(pendingOffer);
          }
        } else if (pendingOffer) {
          void emitDesktopEvent('pulseim:rtc-incoming-offer', pendingOffer);
        }
        if (buffered.length > 0) {
          window.setTimeout(() => {
            buffered.forEach((sig) => {
              void emitDesktopEvent('pulseim:rtc-signal-in', sig);
            });
          }, 60);
        }
      });
      if (!okReady) return;

      const okClosed = await registerDesktopListener<boolean | { epoch?: number }>(
        'pulseim:rtc-window-closed',
        (payload) => {
          if (!active) return;
          const closedEpoch =
            payload && typeof payload === 'object' && typeof payload.epoch === 'number'
              ? payload.epoch
              : undefined;
          // 忽略旧世代通话窗延迟到达的关闭事件，避免误清空新拉起通话窗的 ready/open 状态
          if (
            typeof closedEpoch === 'number' &&
            rtcWindowEpochRef.current > 0 &&
            closedEpoch < rtcWindowEpochRef.current
          ) {
            return;
          }
          desktopRtcReadyRef.current = false;
          desktopRtcOpenRef.current = false;
          pendingDesktopRtcReqRef.current = null;
          pendingDesktopOfferRef.current = null;
          pendingDesktopRtcSignalsRef.current = [];
          setDesktopRtcOpen(false);
        }
      );
      if (!okClosed) return;

      const okPopoutCall = await registerDesktopListener<Omit<OutgoingCallRequest, 'popupWindow'>>(
        'pulseim:popout-start-call',
        async (req) => {
          if (!active || !req?.peerUserId) return;
          const st = useChatStore.getState();
          const directConv = st.conversations.find(
            (c) => c.type === 1 && String(c.peerUserId) === String(req.peerUserId)
          );
          let convId =
            directConv?.id ||
            (req.conversationId &&
            st.conversations.find((c) => c.id === req.conversationId && c.type === 1)
              ? req.conversationId
              : null);
          if (!convId) {
            await st.startDirect(req.peerUserId);
            convId = useChatStore.getState().activeConvId;
          }
          if (!convId || !active) return;
          startRtcCall({
            ...req,
            conversationId: convId
          });
        }
      );
      if (!okPopoutCall) return;

      await registerDesktopListener<string | { conversationId?: string }>(
        'pulseim:focus-conversation',
        async (payload) => {
          if (!active) return;
          const cid = typeof payload === 'string' ? payload : payload?.conversationId;
          if (!cid) return;
          const st = useChatStore.getState();
          st.setNavTab('chats');
          if (!st.conversations.some((c) => c.id === cid)) {
            await st.loadConversations();
          }
          if (!active) return;
          await st.selectConversation(cid);
          await focusDesktopWindow();
        }
      );
    })();
    return () => {
      active = false;
      unsubRtcDispatch();
      unsubs.forEach((fn) => fn());
    };
  }, [startRtcCall]);
  const [emojiOpen, setEmojiOpen] = useState(false);
  const [aiMenuOpen, setAiMenuOpen] = useState(false);
  const [sendModeOpen, setSendModeOpen] = useState(false);
  const [sendKeyMode, setSendKeyMode] = useState<'enter' | 'ctrlEnter'>(() => {
    try {
      return localStorage.getItem('pulseim_send_key_mode') === 'ctrlEnter' ? 'ctrlEnter' : 'enter';
    } catch {
      return 'enter';
    }
  });

  const updateSendKeyMode = useCallback((mode: 'enter' | 'ctrlEnter') => {
    setSendKeyMode(mode);
    setSendModeOpen(false);
    try {
      localStorage.setItem('pulseim_send_key_mode', mode);
    } catch {
      // ignore
    }
  }, []);

  const handleStartCallForFriend = useCallback(
    async (friend: UserProfile, callType: 'AUDIO' | 'VIDEO') => {
      const existing = useChatStore
        .getState()
        .conversations.find((c) => c.type === 1 && String(c.peerUserId) === String(friend.id));
      let convId = existing?.id || null;
      if (!convId) {
        await startDirect(friend.id);
        convId = useChatStore.getState().activeConvId;
      }
      if (!convId) return;
      startRtcCall({
        conversationId: convId,
        peerUserId: friend.id,
        peerNickname: friend.nickname,
        peerAvatar: friend.avatar || undefined,
        callType
      });
    },
    [startDirect, startRtcCall]
  );

  const [draft, setDraft] = useState('');
  const [pendingFiles, setPendingFiles] = useState<PendingFile[]>([]);
  const [pendingAtIds, setPendingAtIds] = useState<string[]>([]);
  const [mentionOpen, setMentionOpen] = useState(false);
  const [mentionFilter, setMentionFilter] = useState('');
  const [mentionActiveIdx, setMentionActiveIdx] = useState(0);
  const [mentionAnchorPos, setMentionAnchorPos] = useState(0);

  const [dragActive, setDragActive] = useState(false);
  const [atBottom, setAtBottom] = useState(true);
  const [scrolledUpFar, setScrolledUpFar] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());

  const msgViewportRef = useRef<HTMLDivElement | null>(null);
  const threadAnimRef = useRef<Animation | null>(null);
  const msgListRef = useRef<HTMLDivElement | null>(null);
  const topOverlayRef = useRef<HTMLDivElement | null>(null);
  const dockLayerRef = useRef<HTMLElement | null>(null);
  const bottomVeilRef = useRef<HTMLDivElement | null>(null);
  const jumpOrbWrapRef = useRef<HTMLDivElement | null>(null);
  const topHeightRef = useRef(60);
  const dockHeightRef = useRef(152);
  const atBottomRef = useRef(atBottom);
  atBottomRef.current = atBottom;
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const imageInputRef = useRef<HTMLInputElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const dragDepthRef = useRef(0);
  const prevConvIdRef = useRef<string | null>(null);
  const draftRef = useRef(draft);
  draftRef.current = draft;
  const pendingFilesRef = useRef(pendingFiles);
  pendingFilesRef.current = pendingFiles;
  const prevMsgLenRef = useRef(0);
  const hydratedConvBaselineRef = useRef<{ convId: string | null; maxSeq: number }>({
    convId: null,
    maxSeq: 0
  });
  const isThreadReady = Boolean(activeConvId && messagesConvId === activeConvId);

  const clearPendingFiles = useCallback(() => {
    for (const item of pendingFilesRef.current) {
      if (item.previewUrl) URL.revokeObjectURL(item.previewUrl);
    }
    setPendingFiles([]);
  }, []);

  const openDrawerTab = useCallback((tab: DrawerTab) => {
    setCurrentDrawerTab(tab);
    setShowInspector(true);
    setInspectorTabReq(tab);
    setInspectorReqNonce((n) => n + 1);
  }, []);

  const toggleDrawerTab = useCallback(
    (tab: DrawerTab) => {
      if (showInspector && currentDrawerTab === tab) {
        setShowInspector(false);
        return;
      }
      openDrawerTab(tab);
    },
    [showInspector, currentDrawerTab, openDrawerTab]
  );

  // 演练模式联动 AI 观测面板
  useEffect(() => {
    if (demoMode && activeConversation) {
      openDrawerTab('metrics');
    } else if (!demoMode && currentDrawerTab === 'metrics') {
      setShowInspector(false);
    }
  }, [demoMode, activeConversation?.id]);

  // 仅当存在 2 分钟内的己方消息时才开启撤回倒计时定时器，空闲时零定时器零重渲染
  const hasRecallableOwnMessage = useMemo(() => {
    if (!currentUser) return false;
    return messages.some(
      (m) =>
        m.id &&
        String(m.senderId) === String(currentUser.id) &&
        m.status !== 2 &&
        m.msgType !== 'REMINDER' &&
        m.msgType !== 'SYSTEM' &&
        nowMs - m.createdAt < 125_000
    );
  }, [currentUser, messages, nowMs]);

  useEffect(() => {
    if (!hasRecallableOwnMessage) return;
    const timer = window.setInterval(() => setNowMs(Date.now()), 15_000);
    return () => window.clearInterval(timer);
  }, [hasRecallableOwnMessage]);

  const mentionOpenRef = useRef(mentionOpen);
  mentionOpenRef.current = mentionOpen;

  // 仅在组件真正卸载时清理待发文件 ObjectURL，避免开关 @ 提及浮层时误清空附件
  useEffect(() => {
    return () => {
      clearPendingFiles();
    };
  }, [clearPendingFiles]);

  // Ctrl+K / Esc 快捷键 & 全局防文件拖放跳转处理
  useEffect(() => {
    const onKeyDown = (e: globalThis.KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        if (useChatStore.getState().token) {
          e.preventDefault();
          useChatStore.getState().setNavTab('chats');
          if (window.matchMedia('(max-width: 768px)').matches) {
            setActiveConvId(null);
          }
          setSearchFocusNonce((n) => n + 1);
        }
        return;
      }
      if (e.key === 'Escape') {
        if (useChatStore.getState().lightboxUrl) setLightboxUrl(null);
        else if (mentionOpenRef.current) setMentionOpen(false);
        else if (useChatStore.getState().multiSelectMode) exitMultiSelect();
      }
    };
    window.addEventListener('keydown', onKeyDown);

    // 防止在窗口边缘或聊天区外误松手拖入桌面文件导致 WebView/浏览器跳转到 file:// 页面
    const preventWindowFileDrop = (e: globalThis.DragEvent) => {
      if (!hasDraggedFiles(e.dataTransfer)) return;
      e.preventDefault();
    };
    const resetDragOverlay = () => {
      dragDepthRef.current = 0;
      setDragActive(false);
    };
    window.addEventListener('dragover', preventWindowFileDrop);
    window.addEventListener('drop', preventWindowFileDrop);
    window.addEventListener('drop', resetDragOverlay);
    window.addEventListener('dragend', resetDragOverlay);

    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('dragover', preventWindowFileDrop);
      window.removeEventListener('drop', preventWindowFileDrop);
      window.removeEventListener('drop', resetDragOverlay);
      window.removeEventListener('dragend', resetDragOverlay);
    };
  }, [exitMultiSelect, setLightboxUrl]);

  const scrollToBottom = useCallback(
    (smooth = false) => {
      requestAnimationFrame(() => {
        const el = msgListRef.current;
        if (!el) return;
        el.scrollTo({ top: el.scrollHeight, behavior: smooth ? 'smooth' : 'auto' });
        setAtBottom(true);
        setUnreadBelowCount(0);
      });
    },
    [setUnreadBelowCount]
  );

  // 切换会话：在绘制前同步切换草稿与浮层状态，避免旧草稿闪现一帧并杜绝 focus 引发滚动偏移
  useLayoutEffect(() => {
    const prevId = prevConvIdRef.current;
    if (prevId && prevId !== activeConvId) {
      setDraftStore(prevId, draftRef.current);
    }
    prevConvIdRef.current = activeConvId;
    setDraft(activeConvId ? getDraftStore(activeConvId) : '');
    clearPendingFiles();
    setPendingAtIds([]);
    setMentionOpen(false);
    setEmojiOpen(false);
    setAiMenuOpen(false);
    setAtBottom(true);
    setScrolledUpFar(false);

    if (activeConvId) {
      requestAnimationFrame(() => {
        textareaRef.current?.focus({ preventScroll: true });
      });
    }
  }, [activeConvId, clearPendingFiles, getDraftStore, setDraftStore]);

  // 新消息到来自动滚到底部
  useEffect(() => {
    if (!isThreadReady) return;
    if (messages.length > prevMsgLenRef.current && atBottom) {
      scrollToBottom(prevMsgLenRef.current > 0);
    }
    prevMsgLenRef.current = messages.length;
  }, [isThreadReady, messages.length, atBottom, scrollToBottom]);

  // 流式输出 / 审批卡片增长时保持在底部
  const streamSignature = activeStreamsList.map((s) => s.text.length).join(',');
  useEffect(() => {
    if (atBottom && (activeStreamsList.length > 0 || activeApprovalCards.length > 0)) {
      scrollToBottom(false);
    }
  }, [streamSignature, activeApprovalCards.length, atBottom, activeStreamsList.length, scrollToBottom]);

  const latestPin = activePins[0] || null;

  const firstUnreadIndex = useMemo(() => {
    if (unreadStartSeq === null) return -1;
    return messages.findIndex((m) => m.seq > unreadStartSeq);
  }, [unreadStartSeq, messages]);

  const canSendComposer = draft.trim().length > 0 || pendingFiles.length > 0;
  const hasComposerExtras = Boolean(replyTarget || pendingFiles.length > 0 || uploadProgress);

  // 卡片式大输入框自适应高度（基础舒适编辑高 54px，长文自动延展至 164px）
  useLayoutEffect(() => {
    const ta = textareaRef.current;
    if (!ta) return;
    ta.style.height = '0px';
    const nextH = Math.max(54, Math.min(164, ta.scrollHeight));
    ta.style.height = `${nextH}px`;
  }, [draft, activeConvId, hasComposerExtras]);

  // 宽度变化时静默重新拟合 textarea 高度
  useEffect(() => {
    const ta = textareaRef.current;
    if (!ta || typeof ResizeObserver === 'undefined') return;
    let lastWidth = Math.round(ta.getBoundingClientRect().width);
    let rafId = 0;
    const ro = new ResizeObserver(() => {
      const nextWidth = Math.round(ta.getBoundingClientRect().width);
      if (Math.abs(nextWidth - lastWidth) < 2) return;
      lastWidth = nextWidth;
      cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(() => {
        if (!textareaRef.current) return;
        textareaRef.current.style.height = '0px';
        const nextH = Math.max(54, Math.min(164, textareaRef.current.scrollHeight));
        textareaRef.current.style.height = `${nextH}px`;
      });
    });
    ro.observe(ta);
    return () => {
      ro.disconnect();
      cancelAnimationFrame(rafId);
    };
  }, [activeConvId]);

  // 零 React 重渲染的直写式高度跟踪：脏检查防抖写样，驱动顶/底渐变遮罩、消息留白与悬浮未读球 1:1 避让
  const syncChromeGeometry = useCallback((keepPinned = false) => {
    const topEl = topOverlayRef.current;
    const dockEl = dockLayerRef.current;
    const prevTop = topHeightRef.current;
    const prevDock = dockHeightRef.current;
    const nextTop = topEl ? Math.max(56, Math.round(topEl.getBoundingClientRect().height)) : topHeightRef.current;
    const nextDock = dockEl ? Math.max(48, Math.round(dockEl.getBoundingClientRect().height)) : dockHeightRef.current;
    topHeightRef.current = nextTop;
    dockHeightRef.current = nextDock;

    const nextPadTop = `${nextTop + 14}px`;
    const nextPadBottom = `${nextDock + 40}px`;
    const scrollEl = msgListRef.current;
    if (scrollEl) {
      if (scrollEl.style.paddingTop !== nextPadTop) {
        scrollEl.style.paddingTop = nextPadTop;
      }
      if (scrollEl.style.paddingBottom !== nextPadBottom) {
        scrollEl.style.paddingBottom = nextPadBottom;
      }
      if (keepPinned && atBottomRef.current && (nextDock > prevDock || nextTop !== prevTop)) {
        scrollEl.scrollTop = scrollEl.scrollHeight;
      }
    }
    const nextVeilHeight = `${nextDock + 64}px`;
    if (bottomVeilRef.current && bottomVeilRef.current.style.height !== nextVeilHeight) {
      bottomVeilRef.current.style.height = nextVeilHeight;
    }
    const nextOrbTransform = `translate3d(0, -${nextDock + 28}px, 0)`;
    if (jumpOrbWrapRef.current && jumpOrbWrapRef.current.style.transform !== nextOrbTransform) {
      jumpOrbWrapRef.current.style.transform = nextOrbTransform;
    }
  }, []);

  // 会话首次就绪时在浏览器绘制前同步落底，并通过外层视口 WAAPI 播放纯 GPU 丝滑浮入（零 scrollHeight 抖动）
  useLayoutEffect(() => {
    if (!activeConvId) {
      hydratedConvBaselineRef.current = { convId: null, maxSeq: 0 };
      prevMsgLenRef.current = 0;
      threadAnimRef.current?.cancel();
      threadAnimRef.current = null;
      return;
    }
    if (!isThreadReady) {
      prevMsgLenRef.current = 0;
      return;
    }
    if (hydratedConvBaselineRef.current.convId === activeConvId) return;
    const maxSeq = messages.reduce((acc, m) => (m.seq > acc ? m.seq : acc), 0);
    hydratedConvBaselineRef.current = { convId: activeConvId, maxSeq };
    prevMsgLenRef.current = messages.length;
    syncChromeGeometry(false);
    const scrollEl = msgListRef.current;
    if (scrollEl) {
      scrollEl.scrollTop = scrollEl.scrollHeight;
    }
    setAtBottom(true);
    setScrolledUpFar(false);

    const viewportEl = msgViewportRef.current;
    if (viewportEl && typeof viewportEl.animate === 'function') {
      threadAnimRef.current?.cancel();
      const reduceMotion =
        typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      threadAnimRef.current = viewportEl.animate(
        reduceMotion
          ? [{ opacity: 0 }, { opacity: 1 }]
          : [
              { opacity: 0, transform: 'translate3d(0, 8px, 0)' },
              { opacity: 1, transform: 'translate3d(0, 0, 0)' }
            ],
        {
          duration: reduceMotion ? 140 : 280,
          easing: reduceMotion ? 'ease-out' : 'cubic-bezier(0.22, 1, 0.36, 1)',
          fill: 'none'
        }
      );
    }
  }, [activeConvId, isThreadReady, messages, syncChromeGeometry]);

  useLayoutEffect(() => {
    syncChromeGeometry(false);
    const topEl = topOverlayRef.current;
    const dockEl = dockLayerRef.current;
    if (typeof ResizeObserver === 'undefined') return;
    let rafId = 0;
    const scheduleSync = () => {
      cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(() => syncChromeGeometry(true));
    };
    const ro = new ResizeObserver(scheduleSync);
    if (topEl) ro.observe(topEl);
    if (dockEl) ro.observe(dockEl);
    return () => {
      ro.disconnect();
      cancelAnimationFrame(rafId);
    };
  }, [
    activeConvId,
    multiSelectMode,
    Boolean(activePins.length),
    Boolean(unreadDigestBanner),
    Boolean(mentionJumpSeq),
    syncChromeGeometry
  ]);

  const mentionOptions = useMemo<MentionOption[]>(() => {
    const list: MentionOption[] = [
      {
        id: 'AI',
        label: 'AI 助手',
        insertText: '@AI ',
        sub: '智能总结 / 定时提醒 / 问答',
        isAi: true,
        online: true
      }
    ];
    if (activeConversation?.type === 2) {
      list.push({
        id: 'ALL',
        label: '所有人',
        insertText: '@所有人 ',
        sub: `提醒全群 ${activeMembers.length} 位成员`,
        isAll: true,
        online: true
      });
    }
    for (const m of activeMembers) {
      if (String(m.userId) === String(currentUser?.id)) continue;
      const displayName = (m.groupNickname && m.groupNickname.trim()) || m.nickname;
      list.push({
        id: String(m.userId),
        label: displayName,
        insertText: `@${displayName} `,
        sub: `@${m.username}`,
        online: m.online
      });
    }
    const kw = mentionFilter.trim().toLowerCase();
    if (!kw) return list;
    return list.filter(
      (item) => item.label.toLowerCase().includes(kw) || item.sub.toLowerCase().includes(kw)
    );
  }, [activeConversation?.type, activeMembers, currentUser?.id, mentionFilter]);

  const canRecallMsg = useCallback(
    (msg: ChatMessage) => {
      if (!currentUser || !msg.id) return false;
      if (String(msg.senderId) !== String(currentUser.id)) return false;
      if (msg.status === 2 || msg.msgType === 'REMINDER' || msg.msgType === 'SYSTEM') return false;
      return nowMs - msg.createdAt < 120_000;
    },
    [currentUser, nowMs]
  );

  const copyMessageContent = useCallback(
    async (msg: ChatMessage) => {
      try {
        await navigator.clipboard.writeText(msg.content);
        pushToast('已复制到剪贴板');
      } catch {
        pushToast('复制失败，请检查剪贴板权限', 'error');
      }
    },
    [pushToast]
  );

  const shouldShowDivider = (index: number) => {
    if (index === 0) return true;
    return messages[index].createdAt - messages[index - 1].createdAt > 5 * 60 * 1000;
  };

  const isGroupedMessage = (index: number) => {
    if (index === 0) return false;
    const prev = messages[index - 1];
    const curr = messages[index];
    if (prev.status === 2 || curr.status === 2) return false;
    if (prev.msgType === 'REMINDER' || curr.msgType === 'REMINDER') return false;
    if (prev.msgType === 'SYSTEM' || curr.msgType === 'SYSTEM') return false;
    if (prev.senderId !== curr.senderId) return false;
    return curr.createdAt - prev.createdAt < 2 * 60 * 1000;
  };

  const jumpToSeq = useCallback(
    async (seq: number) => {
      if (!seq || seq <= 0) return;
      for (let i = 0; i < 3; i++) {
        const exists = useChatStore.getState().messages.some((m) => m.seq === seq);
        if (exists || !useChatStore.getState().hasMoreHistory) break;
        await loadOlderMessages();
      }
      requestAnimationFrame(() => {
        const container = msgListRef.current;
        const targetEl = container?.querySelector(`[data-msg-seq="${seq}"]`) as HTMLElement | null;
        if (targetEl) {
          targetEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
          flashHighlightSeq(seq);
          if (useChatStore.getState().mentionJumpSeq === seq) {
            setMentionJumpSeq(null);
          }
        } else {
          pushToast('目标消息较早，请继续向上滚动加载历史');
        }
      });
    },
    [flashHighlightSeq, loadOlderMessages, pushToast, setMentionJumpSeq]
  );

  const jumpToMsgId = useCallback(
    async (msgId: string) => {
      if (!msgId) return;
      for (let i = 0; i < 3; i++) {
        const found = useChatStore.getState().messages.find((m) => String(m.id) === String(msgId));
        if (found) {
          await jumpToSeq(found.seq);
          return;
        }
        if (!useChatStore.getState().hasMoreHistory) break;
        await loadOlderMessages();
      }
      pushToast('被引用的原消息较早，请向上滚动加载更多历史');
    },
    [jumpToSeq, loadOlderMessages, pushToast]
  );

  const handleJumpToConversationSeq = useCallback(
    async (conversationId: string, seq: number) => {
      if (useChatStore.getState().activeConvId !== conversationId) {
        await selectConversation(conversationId);
      }
      if (seq > 0) {
        window.setTimeout(() => {
          void jumpToSeq(seq);
        }, 180);
      }
    },
    [jumpToSeq, selectConversation]
  );

  const triggerLoadOlder = async () => {
    const el = msgListRef.current;
    const prevHeight = el ? el.scrollHeight : 0;
    const added = await loadOlderMessages();
    if (added > 0 && el) {
      requestAnimationFrame(() => {
        el.scrollTop = el.scrollHeight - prevHeight;
      });
    }
  };

  const handleScroll = async () => {
    const el = msgListRef.current;
    if (!el || !isThreadReady) return;
    const distFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    const nextAtBottom = distFromBottom < 72;
    if (atBottomRef.current !== nextAtBottom) {
      setAtBottom(nextAtBottom);
    }
    setScrolledUpFar(distFromBottom > 240);
    if (nextAtBottom) {
      setUnreadBelowCount(0);
    }
    if (el.scrollHeight > el.clientHeight + 24 && el.scrollTop < 36 && hasMoreHistory && !loadingOlder) {
      await triggerLoadOlder();
    }
  };

  const updateMentionTrigger = (nextValue: string, cursorPos: number) => {
    const before = nextValue.slice(0, cursorPos);
    const atIdx = before.lastIndexOf('@');
    if (atIdx >= 0) {
      const prevChar = atIdx === 0 ? ' ' : before[atIdx - 1];
      const query = before.slice(atIdx + 1);
      if ((prevChar === ' ' || prevChar === '\n') && !query.includes(' ') && query.length <= 20) {
        setMentionAnchorPos(atIdx);
        setMentionFilter(query);
        setMentionActiveIdx(0);
        setMentionOpen(true);
        return;
      }
    }
    setMentionOpen(false);
  };

  const selectMentionOption = (opt: MentionOption) => {
    const el = textareaRef.current;
    const cursor = el ? el.selectionStart : draft.length;
    const before = draft.slice(0, mentionAnchorPos);
    const after = draft.slice(cursor);
    const nextText = before + opt.insertText + after;
    setDraft(nextText);
    if (!opt.isAi) {
      setPendingAtIds((prev) => (prev.includes(opt.id) ? prev : [...prev, opt.id]));
    }
    setMentionOpen(false);
    if (activeConvId) setDraftStore(activeConvId, nextText);
    requestAnimationFrame(() => {
      const pos = before.length + opt.insertText.length;
      el?.focus();
      el?.setSelectionRange(pos, pos);
    });
  };

  const insertEmoji = (emoji: string) => {
    const el = textareaRef.current;
    const start = el ? el.selectionStart : draft.length;
    const end = el ? el.selectionEnd : draft.length;
    const nextText = draft.slice(0, start) + emoji + draft.slice(end);
    setDraft(nextText);
    if (activeConvId) setDraftStore(activeConvId, nextText);
    setEmojiOpen(false);
    requestAnimationFrame(() => {
      const pos = start + emoji.length;
      el?.focus();
      el?.setSelectionRange(pos, pos);
    });
  };

  const stageFilesForConfirm = (files: File[]) => {
    const staged: PendingFile[] = [];
    for (const file of files) {
      if (file.size > 100 * 1024 * 1024) {
        pushToast(`「${file.name}」超过 100MB 限制`, 'error');
        continue;
      }
      const isImage = isImageFileCandidate(file);
      staged.push({
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        file,
        isImage,
        previewUrl: isImage ? URL.createObjectURL(file) : undefined
      });
    }
    if (staged.length > 0) {
      setPendingFiles((prev) => [...prev, ...staged]);
      requestAnimationFrame(() => textareaRef.current?.focus({ preventScroll: true }));
    }
  };

  const removePendingFile = (id: string) => {
    setPendingFiles((prev) => {
      const target = prev.find((f) => f.id === id);
      if (target?.previewUrl) URL.revokeObjectURL(target.previewUrl);
      return prev.filter((f) => f.id !== id);
    });
  };

  const handleComposerChange = (e: ChangeEvent<HTMLTextAreaElement>) => {
    const val = e.target.value;
    setDraft(val);
    updateMentionTrigger(val, e.target.selectionStart || 0);
    if (activeConvId) setDraftStore(activeConvId, val);
    if (val.trim()) sendTypingSignal();
  };

  const handleSend = async (duplicateTest = false, overrideText?: string) => {
    const filesToSend = [...pendingFilesRef.current];
    const text = (overrideText ?? draftRef.current).trim();
    if (filesToSend.length === 0 && !text) return;

    if (filesToSend.length > 0) {
      clearPendingFiles();
      for (const item of filesToSend) {
        await sendFileMessage(item.file);
      }
    }

    if (text) {
      const atIds = [...pendingAtIds];
      if (text.includes('@所有人') && !atIds.includes('ALL')) {
        atIds.push('ALL');
      }
      const ok = sendChatMessage(text, { atUserIds: atIds, duplicateTest });
      if (ok) {
        setDraft('');
        setPendingAtIds([]);
        setMentionOpen(false);
      }
    }
    setUnreadStartSeq(null);
    scrollToBottom(true);
  };

  const handleComposerKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (mentionOpen && mentionOptions.length > 0) {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setMentionActiveIdx((i) => (i + 1) % mentionOptions.length);
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        setMentionActiveIdx((i) => (i - 1 + mentionOptions.length) % mentionOptions.length);
        return;
      }
      if (e.key === 'Enter' || e.key === 'Tab') {
        e.preventDefault();
        selectMentionOption(mentionOptions[mentionActiveIdx]);
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        setMentionOpen(false);
        return;
      }
    }
    if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
      if (sendKeyMode === 'enter' && !e.shiftKey && !e.ctrlKey && !e.metaKey) {
        e.preventDefault();
        void handleSend(false);
      } else if (sendKeyMode === 'ctrlEnter' && (e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        void handleSend(false);
      }
    }
  };

  const handleQuickAction = (preset: string, sendNow = false, duplicateTest = false) => {
    if (sendNow) {
      void handleSend(duplicateTest, preset);
    } else {
      setDraft(preset);
      requestAnimationFrame(() => textareaRef.current?.focus());
    }
  };

  const handleFileChange = (e: ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (!files?.length) return;
    stageFilesForConfirm(Array.from(files));
    e.target.value = '';
  };

  const handlePaste = (e: ClipboardEvent<HTMLTextAreaElement>) => {
    const items = e.clipboardData?.items;
    if (!items) return;
    const pastedFiles: File[] = [];
    for (const item of Array.from(items)) {
      if (item.kind === 'file') {
        const file = item.getAsFile();
        if (file) pastedFiles.push(file);
      }
    }
    if (pastedFiles.length > 0) {
      e.preventDefault();
      stageFilesForConfirm(pastedFiles);
    }
  };

  const onDragEnter = (e: DragEvent) => {
    if (!hasDraggedFiles(e.dataTransfer)) return;
    e.preventDefault();
    dragDepthRef.current++;
    setDragActive(true);
  };
  const onDragLeave = (e: DragEvent) => {
    if (!hasDraggedFiles(e.dataTransfer)) return;
    e.preventDefault();
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    const nextTarget = e.relatedTarget as Node | null;
    if (dragDepthRef.current === 0 || !nextTarget || !e.currentTarget.contains(nextTarget)) {
      dragDepthRef.current = 0;
      setDragActive(false);
    }
  };
  const onDragOver = (e: DragEvent) => {
    if (!hasDraggedFiles(e.dataTransfer)) return;
    e.preventDefault();
    if (e.dataTransfer) {
      e.dataTransfer.dropEffect = activeConvId ? 'copy' : 'none';
    }
    if (!dragActive) setDragActive(true);
  };
  const onDrop = (e: DragEvent) => {
    if (!hasDraggedFiles(e.dataTransfer)) return;
    e.preventDefault();
    e.stopPropagation();
    dragDepthRef.current = 0;
    setDragActive(false);
    if (!activeConvId) {
      pushToast('请先选择一个会话再拖入文件', 'info');
      return;
    }
    const { files, skippedDirectories } = extractDroppedFiles(e.dataTransfer);
    if (skippedDirectories > 0) {
      pushToast('暂不支持直接拖入文件夹，请压缩或选择文件', 'info');
    }
    if (files.length > 0) {
      void focusDesktopWindow();
      stageFilesForConfirm(files);
    }
  };

  const handleReply = useCallback(
    (msg: ChatMessage) => {
      setReplyTarget(msg);
      textareaRef.current?.focus();
    },
    [setReplyTarget]
  );

  const handleReactMsg = useCallback(
    (id: string, emo: string) => {
      void toggleReaction(id, emo);
    },
    [toggleReaction]
  );

  const handleCopyMsg = useCallback(
    (m: ChatMessage) => {
      void copyMessageContent(m);
    },
    [copyMessageContent]
  );

  const handlePinMsg = useCallback(
    (id: string) => {
      void pinMessage(id);
    },
    [pinMessage]
  );

  const handleRecallMsg = useCallback(
    (id: string) => {
      void recallMessage(id);
    },
    [recallMessage]
  );

  const handleOpenProfileMsg = useCallback(
    (uid: string) => {
      void openProfile(uid);
    },
    [openProfile]
  );

  const handleJumpToMsgIdStable = useCallback(
    (mid: string) => {
      void jumpToMsgId(mid);
    },
    [jumpToMsgId]
  );

  const handleCopiedToast = useCallback(
    (t: string) => {
      pushToast(t);
    },
    [pushToast]
  );

  const handleRetryOutboxMsg = useCallback(
    (cid: string) => {
      void retryOutboxMessage(cid);
    },
    [retryOutboxMessage]
  );

  const handleRedialCallMsg = useMemo(() => {
    if (activeConversation?.type !== 1 || !activeConversation.peerUserId) {
      return undefined;
    }
    const convId = activeConversation.id;
    const peerUid = activeConversation.peerUserId;
    const peerTitle = activeConversation.title;
    const peerAvatar = activeConversation.peerAvatar || undefined;
    return (callType: 'AUDIO' | 'VIDEO') => {
      startRtcCall({
        conversationId: convId,
        peerUserId: peerUid,
        peerNickname: peerTitle,
        peerAvatar,
        callType
      });
    };
  }, [
    activeConversation?.id,
    activeConversation?.type,
    activeConversation?.peerUserId,
    activeConversation?.title,
    activeConversation?.peerAvatar,
    startRtcCall
  ]);

  const handleAiSummarizeSelected = () => {
    if (selectedMsgIds.length === 0) {
      pushToast('请先勾选至少一条消息', 'error');
      return;
    }
    void triggerAiSummary('SELECTED', { msgIds: selectedMsgIds });
  };

  const handleQuickActionRef = useRef(handleQuickAction);
  handleQuickActionRef.current = handleQuickAction;

  const aiQuickMenuItems = useMemo<GlassMenuItem[]>(
    () => [
      {
        key: 'sum',
        label: '总结最近聊天',
        icon: <Sparkles size={14} />,
        onSelect: () => handleQuickActionRef.current('@AI 总结一下大家最近聊了什么', true)
      },
      {
        key: 'remind',
        label: '创建定时群提醒',
        icon: <Bell size={14} />,
        onSelect: () => handleQuickActionRef.current('@AI 15秒后提醒大家代码评审', true)
      },
      {
        key: 'ask',
        label: '向 @AI 自由提问',
        icon: <AtSign size={14} />,
        onSelect: () => handleQuickActionRef.current('@AI ', false)
      }
    ],
    []
  );

  // Re-evaluate stealth status whenever presenceSettings or activeConversation changes
  const isStealthNow = useMemo(() => {
    if (!activeConversation) return false;
    void presenceSettings;
    return isStealthForConv(activeConversation.id);
  }, [activeConversation, presenceSettings, isStealthForConv]);

  const hasUnreadForStealth =
    Boolean(activeConversation) &&
    (activeConversation!.unreadCount > 0 ||
      (activeConversation!.currentSeq || 0) > (activeConversation!.lastReadSeq || 0));

  const isE2eeActive = Boolean(
    activeConversation?.type === 1 &&
      activeConversation.peerUserId &&
      e2eeEnabledConvs[activeConversation.id]
  );

  const showContactsStage = navTab === 'contacts';
  const showFourthModule = inspectorMounted && navTab === 'chats' && Boolean(activeConversation);
  const windowControlsOnChatHeader = !(showFourthModule && inspectorVisible);

  return (
    <>
      {/* Web 端渲染冰川大气底衬，Tauri 桌面端完全透出原生亚克力/壁纸毛玻璃 */}
      {isLoggedIn && !isDesktop ? (
        <div className="liquid-bg" aria-hidden="true">
          <div className="blob b1" />
          <div className="blob b2" />
        </div>
      ) : null}

      {!token || !currentUser ? (
        <AuthView />
      ) : (
        <div
          className={`workbench sc-glass-chassis${navTab === 'chats' && Boolean(activeConvId) ? ' mobile-in-chat' : ''}${
            isDesktopMaximized ? ' is-maximized' : ''
          }`}
          data-tauri-drag-region
        >
          <NavRail onOpenDevicesModal={() => setShowDevicesModal(true)} />
          <div className="nav-panel-slot">
            <div className={`nav-panel-item${navTab === 'chats' ? '' : ' is-hidden'}`} aria-hidden={navTab !== 'chats'}>
              <SidebarRail
                onOpenGroupModal={() => setShowGroupModal(true)}
                onJumpToConversationSeq={(cid, seq) => void handleJumpToConversationSeq(cid, seq)}
                onOpenPopout={handleOpenPopout}
                searchFocusNonce={searchFocusNonce}
              />
            </div>
            {contactsMounted ? (
              <div
                className={`nav-panel-item${navTab === 'contacts' ? '' : ' is-hidden'}`}
                aria-hidden={navTab !== 'contacts'}
              >
                <Suspense fallback={null}>
                  <ContactsPanel
                    selectedFriendId={selectedContact?.id ?? null}
                    onSelectFriend={(f) => setSelectedContactId(f.id)}
                  />
                </Suspense>
              </div>
            ) : null}
          </div>

          {/* 主工作舞台（模块 3）：通讯录模式显示极简好友资料卡，消息模式显示聊天舞台 */}
          <MaterialView
            thickness="regular"
            radius={20}
            className="pane-surface chat-stage"
            role="main"
            onDragEnter={showContactsStage ? undefined : onDragEnter}
            onDragLeave={showContactsStage ? undefined : onDragLeave}
            onDragOver={showContactsStage ? undefined : onDragOver}
            onDrop={showContactsStage ? undefined : onDrop}
          >
            {showContactsStage ? (
              <ContactDetailStage
                friend={selectedContact}
                onStartCall={handleStartCallForFriend}
                onCleared={() => setSelectedContactId(null)}
              />
            ) : (
              <>
                {dragActive ? (
                  <div className="drop-overlay">
                    <div className="drop-box">
                      <Upload size={34} className="drop-icon" />
                      <div>
                        {activeConversation
                          ? '释放文件到聊天框即可发送'
                          : '请先在左侧选择一个会话'}
                      </div>
                      <Text variant="footnote" tone="secondary" style={{ margin: 0 }}>
                        {activeConversation
                          ? '支持拖拽桌面图片、音频、视频与大文档（最大 100MB，按 Enter 立即发送）'
                          : '选中任意好友或群聊后即可拖拽本地文件发送'}
                      </Text>
                    </div>
                  </div>
                ) : null}

                {/* 顶栏 + 置顶栏 + 提醒条 */}
                {activeConversation ? (
                  <ChatStageHeader
                    topOverlayRef={topOverlayRef}
                    activeConversation={activeConversation}
                    activeConvId={activeConvId}
                    activeMembers={activeMembers}
                    activePins={activePins}
                    latestPin={latestPin}
                    typingHint={typingHint}
                    syncNotice={syncNotice}
                    demoMode={demoMode}
                    isStealthNow={isStealthNow}
                    hasUnreadForStealth={hasUnreadForStealth}
                    showInspector={showInspector}
                    isDesktop={isDesktop}
                    windowControlsOnChatHeader={windowControlsOnChatHeader}
                    unreadDigestBanner={unreadDigestBanner}
                    mentionJumpSeq={mentionJumpSeq}
                    summarizing={summarizing}
                    onBackMobile={() => {
                      setActiveConvId(null);
                      setShowInspector(false);
                    }}
                    onOpenProfile={(uid) => void openProfile(uid)}
                    onToggleDrawerTab={toggleDrawerTab}
                    onMarkReadManual={(cid) => void markConvAsReadManual(cid)}
                    onOpenPresenceModal={() => setShowPresenceModal(true)}
                    onJumpToSeq={(seq) => void jumpToSeq(seq)}
                    onUnpinMessage={(msgId) => void unpinMessage(msgId)}
                    onSummarizeUnread={(afterSeq) => void triggerAiSummary('UNREAD', { afterSeq })}
                    onDismissUnreadDigest={() => setUnreadDigestBanner(null)}
                  />
                ) : null}

            {/* 空状态水印（含 60px 透明拖拽头与右上角内嵌窗口控制按钮） */}
            {!activeConversation ? (
              <div className="empty-stage">
                <header
                  className="sc-stage-bare-header"
                  data-tauri-drag-region
                >
                  <WindowControls />
                </header>
                <div className="sc-empty-center">
                  <div className="empty-watermark">
                    <svg width="86" height="86" viewBox="0 0 512 512" fill="none" aria-hidden="true">
                      <path
                        d="M156 112H356A72 72 0 0 1 428 184V290A72 72 0 0 1 356 362H224L148 420V362A56 56 0 0 1 84 306V184A72 72 0 0 1 156 112Z"
                        fill="currentColor"
                        fillOpacity="0.06"
                        stroke="currentColor"
                        strokeWidth="22"
                        strokeLinejoin="round"
                      />
                      <path
                        d="M138 238H196L222 192L254 294L286 168L310 238H374"
                        stroke="currentColor"
                        strokeWidth="22"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      />
                    </svg>
                    <span className="empty-brand-label">脉信</span>
                  </div>
                </div>
              </div>
            ) : (
              <>
                {/* 消息滚动区（外层视口 WAAPI 纯 GPU 浮入 + 内层常驻滚动容器，彻底消除 scrollHeight 回弹抽搐） */}
                <div className="msg-area-wrap">
                  <div ref={msgViewportRef} className="msg-viewport-layer">
                    <div
                      ref={msgListRef}
                      className="msg-scroll"
                      onScroll={() => void handleScroll()}
                      onLoadCapture={(e) => {
                        if (e.target instanceof HTMLImageElement && atBottomRef.current && msgListRef.current) {
                          msgListRef.current.scrollTop = msgListRef.current.scrollHeight;
                        }
                      }}
                    >
                      {!isThreadReady ? (
                        <div className="thread-loading-skeleton" aria-hidden="true">
                          <div className="thread-skel-row">
                            <span className="thread-skel-avatar" />
                            <span className="thread-skel-bubble w-[42%]" />
                          </div>
                          <div className="thread-skel-row is-mine">
                            <span className="thread-skel-bubble w-[34%]" />
                          </div>
                          <div className="thread-skel-row">
                            <span className="thread-skel-avatar" />
                            <span className="thread-skel-bubble w-[56%]" />
                          </div>
                        </div>
                      ) : (
                        <div key={activeConversation.id} className="msg-stream-stage">
                        <div className="history-top">
                          {hasMoreHistory ? (
                            <GlassButton
                              variant="glass"
                              refraction={16}
                              className="floating-crystal-pill"
                              controlSize="small"
                              loading={loadingOlder}
                              onClick={() => void triggerLoadOlder()}
                            >
                              查看更多历史消息
                            </GlassButton>
                          ) : (
                            <Text variant="caption1" tone="tertiary" style={{ margin: 0 }}>
                              已显示全部消息
                            </Text>
                          )}
                        </div>

                        {messages.map((msg, idx) => {
                          const baseline = hydratedConvBaselineRef.current;
                          const isLiveEnter =
                            baseline.convId === activeConversation.id &&
                            (msg.localStatus === 'sending' || (msg.seq > 0 && msg.seq > baseline.maxSeq));
                          return (
                            <div
                              key={msg.clientMsgId || msg.id || `${msg.seq}-${idx}`}
                              className="msg-item-wrap"
                              data-live-enter={isLiveEnter ? 'true' : undefined}
                            >
                              {idx === firstUnreadIndex ? (
                                <div className="unread-divider">
                                  <span>以下是新消息</span>
                                </div>
                              ) : null}

                              {shouldShowDivider(idx) ? (
                                <div className="time-divider">
                                  <span>{formatDateDivider(msg.createdAt)}</span>
                                </div>
                              ) : null}

                              <MessageItem
                                message={msg}
                                isMine={msg.senderId === currentUser.id}
                                isGroup={activeConversation.type === 2}
                                showMemberNickname={activeConversation.showMemberNickname !== false}
                                demoMode={demoMode}
                                grouped={!shouldShowDivider(idx) && idx !== firstUnreadIndex && isGroupedMessage(idx)}
                                members={activeMembers}
                                multiSelect={multiSelectMode}
                                selected={Boolean(msg.id && selectedMsgIds.includes(msg.id))}
                                highlighted={Boolean(msg.seq > 0 && highlightedSeq === msg.seq)}
                                canRecall={canRecallMsg(msg)}
                                onReply={handleReply}
                                onReact={handleReactMsg}
                                onCopy={handleCopyMsg}
                                onPin={handlePinMsg}
                                onEnterMultiSelect={enterMultiSelect}
                                onRecall={handleRecallMsg}
                                onToggleSelect={toggleSelectMsg}
                                onOpenReadDetail={setReadDetailMsg}
                                onOpenBundle={setViewingBundle}
                                onOpenProfile={handleOpenProfileMsg}
                                onJumpToMsgId={handleJumpToMsgIdStable}
                                onPreviewImage={setLightboxUrl}
                                onCopiedToast={handleCopiedToast}
                                onRetryOutbox={handleRetryOutboxMsg}
                                onRedialCall={handleRedialCallMsg}
                              />
                            </div>
                          );
                        })}

                        {activeStreamsList.map((stream) => (
                          <AgentStreamCard key={stream.taskId} stream={stream} onCancel={cancelAgentTask} />
                        ))}

                        {activeApprovalCards.map((card) => (
                          <ApprovalCard key={card.approvalId} card={card} onDecide={submitApproval} />
                        ))}
                      </div>
                    )}
                    </div>
                  </div>

                  {/* 底部渐进式穿底柔化遮罩（随融合输入舱高度 1:1 同步动态伸缩） */}
                  <div ref={bottomVeilRef} className="chat-bottom-veil" aria-hidden="true" />

                  {/* 右下悬浮圆形未读 / 回底液态玻璃球（带未读数字角标，与右侧发送球同轴对齐并 1:1 避让） */}
                  {!atBottom && (unreadBelowCount > 0 || scrolledUpFar) ? (
                    <div
                      ref={jumpOrbWrapRef}
                      className="jump-orb-wrap"
                      style={{ transform: `translate3d(0, -${dockHeightRef.current + 28}px, 0)` }}
                    >
                      <div className="jump-orb-inner">
                        <Tooltip content={unreadBelowCount > 0 ? `查看底部 ${unreadBelowCount} 条新消息` : '回到底部'}>
                          <button
                            type="button"
                            className="morph-glass-orb jump-orb-btn"
                            aria-label={unreadBelowCount > 0 ? `${unreadBelowCount} 条新消息，回到底部` : '回到底部'}
                            onClick={() => scrollToBottom(true)}
                          >
                            <ArrowDown size={18} />
                            {unreadBelowCount > 0 ? (
                              <span className="jump-orb-badge tabular">
                                {unreadBelowCount > 99 ? '99+' : unreadBelowCount}
                              </span>
                            ) : null}
                          </button>
                        </Tooltip>
                      </div>
                    </div>
                  ) : null}

                  {/* 底部悬浮液态玻璃层：多选悬浮胶囊 或 变体 1 液态融合自适应输入框 */}
                  {multiSelectMode ? (
                    <footer ref={dockLayerRef} className="floating-dock-layer">
                      <GlassSurface
                        size="small"
                        radius="pill"
                        refraction={20}
                        className="floating-multiselect-pill"
                      >
                        <Text variant="footnote" tone="secondary" style={{ margin: 0, paddingInline: '6px 4px' }}>
                          已勾选 <strong>{selectedMsgIds.length}</strong> 条消息
                        </Text>
                        <div className="ms-actions">
                          <GlassButton
                            variant="glass"
                            refraction={16}
                            className="floating-crystal-pill"
                            controlSize="small"
                            icon={<Forward size={14} />}
                            disabled={selectedMsgIds.length === 0}
                            onClick={() => setShowForwardModal(true)}
                          >
                            合并转发
                          </GlassButton>
                          <GlassButton
                            variant="glassProminent"
                            chroma
                            refraction={18}
                            controlSize="small"
                            icon={<Sparkles size={14} />}
                            disabled={selectedMsgIds.length === 0}
                            loading={summarizing}
                            onClick={handleAiSummarizeSelected}
                          >
                            AI 提炼纪要
                          </GlassButton>
                          <GlassButton variant="plain" controlSize="small" onClick={exitMultiSelect}>
                            取消
                          </GlassButton>
                        </div>
                      </GlassSurface>
                    </footer>
                  ) : (
                    <ChatComposer
                      dockLayerRef={dockLayerRef}
                      fileInputRef={fileInputRef}
                      imageInputRef={imageInputRef}
                      textareaRef={textareaRef}
                      activeConversation={activeConversation}
                      draft={draft}
                      isE2eeActive={isE2eeActive}
                      demoMode={demoMode}
                      hasComposerExtras={hasComposerExtras}
                      replyTarget={replyTarget}
                      pendingFiles={pendingFiles}
                      uploadProgress={uploadProgress}
                      mentionOpen={mentionOpen}
                      mentionOptions={mentionOptions}
                      mentionActiveIdx={mentionActiveIdx}
                      emojiOpen={emojiOpen}
                      aiMenuOpen={aiMenuOpen}
                      aiQuickMenuItems={aiQuickMenuItems}
                      canSendComposer={canSendComposer}
                      sendModeOpen={sendModeOpen}
                      sendKeyMode={sendKeyMode}
                      onFileChange={handleFileChange}
                      onSelectMentionOption={selectMentionOption}
                      onQuickAction={handleQuickAction}
                      onClearReplyTarget={() => setReplyTarget(null)}
                      onRemovePendingFile={removePendingFile}
                      onEmojiOpenChange={setEmojiOpen}
                      onInsertEmoji={insertEmoji}
                      onSendAudioMessage={sendAudioMessage}
                      onAudioError={(msg) => pushToast(msg, 'error')}
                      onAiMenuOpenChange={setAiMenuOpen}
                      onStartRtcCall={startRtcCall}
                      onComposerChange={handleComposerChange}
                      onComposerKeyDown={handleComposerKeyDown}
                      onPaste={handlePaste}
                      onSend={(dup) => void handleSend(dup)}
                      onSendModeOpenChange={setSendModeOpen}
                      onUpdateSendKeyMode={updateSendKeyMode}
                    />
                  )}
                </div>
              </>
            )}
              </>
            )}
          </MaterialView>

          {/* 右侧第 4 块独立磨砂玻璃模块（行为 A：窗口总宽保持稳定，模块 3 平滑让宽，窗口控制齐平衔接至模块 4 右上角） */}
          {showFourthModule ? (
            <div className={`inspector-drawer-shell${inspectorVisible ? ' is-open' : ''}`}>
              <InspectorDrawer
                requestedTab={inspectorTabReq}
                requestNonce={inspectorReqNonce}
                onJumpToSeq={(seq) => void jumpToSeq(seq)}
                onEnterMultiSelect={() => enterMultiSelect()}
                onClose={() => setShowInspector(false)}
              />
            </div>
          ) : null}
        </div>
      )}

      {/* Tauri 无边框透明窗口八方向边缘缩放热区（最大化时自动隐藏） */}
      {token && currentUser && isDesktop && !isDesktopMaximized ? (
        <div className="sc-win-resize-layer" aria-hidden="true">
          {DESKTOP_RESIZE_HANDLES.map((h) => (
            <div
              key={h.dir}
              className={`sc-win-resize-edge ${h.cls}`}
              onMouseDown={(e) => {
                if (e.button !== 0) return;
                e.preventDefault();
                e.stopPropagation();
                void startDesktopWindowResize(h.dir);
              }}
            />
          ))}
        </div>
      ) : null}

      {/* Web 端多会话悬浮小窗与右下角最小化胶囊坞（Tauri 桌面端自动走原生系统独立子窗） */}
      {token && currentUser && !isDesktop && floatingWindows.length > 0 ? (
        <Suspense fallback={null}>
          <FloatingPopoutManager
            windows={floatingWindows}
            onFocus={handleFocusFloating}
            onMove={handleMoveFloating}
            onResize={handleResizeFloating}
            onTogglePin={handleTogglePinFloating}
            onMinimize={handleMinimizeFloating}
            onRestore={handleRestoreFloating}
            onClose={handleCloseFloating}
            onStartCall={(conv, callType) => {
              if (!conv.peerUserId) return;
              startRtcCall({
                conversationId: conv.id,
                peerUserId: conv.peerUserId,
                peerNickname: conv.title,
                peerAvatar: conv.peerAvatar || undefined,
                callType
              });
            }}
          />
        </Suspense>
      ) : null}

      {/* 全部业务弹窗（按需懒加载） */}
      <Suspense fallback={null}>
        {showGroupModal ? <GroupModal open={showGroupModal} onClose={() => setShowGroupModal(false)} /> : null}
        {viewingProfile ? (
          <ProfileModal
            profile={viewingProfile}
            onClose={() => setViewingProfile(null)}
            onStartCall={handleStartCallForFriend}
          />
        ) : null}
        {showPresenceModal ? <PresenceModal open={showPresenceModal} onClose={() => setShowPresenceModal(false)} /> : null}
        {showDevicesModal ? <DevicesModal open={showDevicesModal} onClose={() => setShowDevicesModal(false)} /> : null}
        {readDetailMsg ? (
          <ReadDetailModal
            message={readDetailMsg}
            members={
              readDetailMsg.conversationId === activeConvId
                ? activeMembers
                : popoutMembersByConv[readDetailMsg.conversationId] || activeMembers
            }
            onClose={() => setReadDetailMsg(null)}
          />
        ) : null}
        {showForwardModal ? <ForwardModal open={showForwardModal} onClose={() => setShowForwardModal(false)} /> : null}
        {viewingBundle ? <BundleViewerModal bundle={viewingBundle} onClose={() => setViewingBundle(null)} /> : null}
      </Suspense>
      <RtcCallModal
        outgoingRequest={outgoingCall}
        onClearOutgoing={clearOutgoingCall}
        initialOfferSignal={fallbackOffer}
        onClearInitialOffer={clearFallbackOffer}
        onCallIdle={handleFallbackCallIdle}
        suspended={isTauriRuntime() ? !desktopRtcFallback : desktopRtcOpen}
      />

      {/* 全局二次确认弹窗（shadcn AlertDialog，严格遵循动作金字塔与危险动作升格规范） */}
      <AlertDialog
        open={Boolean(confirmDialog)}
        onOpenChange={(next) => {
          if (!next) resolveConfirm(false);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{confirmDialog?.title || ''}</AlertDialogTitle>
            {confirmDialog?.message ? (
              <AlertDialogDescription>{confirmDialog.message}</AlertDialogDescription>
            ) : null}
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel onClick={() => resolveConfirm(false)}>
              {confirmDialog?.cancelLabel || '取消'}
            </AlertDialogCancel>
            <AlertDialogAction
              destructive={Boolean(confirmDialog?.destructive)}
              onClick={() => resolveConfirm(true)}
            >
              {confirmDialog?.confirmLabel || '确定'}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* 图片大图灯箱 */}
      {lightboxUrl ? (
        <div className="lightbox" onClick={() => setLightboxUrl(null)}>
          <span className="lightbox-close" onClick={(e) => e.stopPropagation()}>
            <GlassIconButton aria-label="关闭大图预览" variant="glass" chroma onClick={() => setLightboxUrl(null)}>
              <X size={18} />
            </GlassIconButton>
          </span>
          <img
            src={resolveAssetUrl(lightboxUrl)}
            alt="大图预览"
            className="lightbox-img"
            onClick={(e) => e.stopPropagation()}
          />
        </div>
      ) : null}
    </>
  );
}

export default function App() {
  const theme = useChatStore((s) => s.theme);
  return (
    <GlassProvider
      theme={theme}
      renderer="css"
      quality="balanced"
      platform="auto"
      strings={ZH_GLASS_STRINGS}
    >
      <BackdropToneProvider tone={theme}>
        <WorkbenchShell />
      </BackdropToneProvider>
    </GlassProvider>
  );
}
