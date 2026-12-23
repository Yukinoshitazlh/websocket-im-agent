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
  ArrowLeft,
  ArrowUp,
  AtSign,
  Bell,
  ChevronDown,
  FileText,
  Forward,
  Lock,
  LockOpen,
  MoreHorizontal,
  Paperclip,
  Phone,
  Pin,
  Send,
  Smile,
  Sparkles,
  Upload,
  Users,
  Video,
  X
} from 'lucide-react';
import {
  BackdropToneProvider,
  Banner,
  GlassBadge,
  GlassButton,
  GlassIconButton,
  GlassMenu,
  GlassProvider,
  GlassSurface,
  Kbd,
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
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import {
  registerRtcSignalListener,
  selectActiveConversation,
  useChatStore
} from './stores/chat';
import type { ChatMessage, Conversation, RtcSignalPayload } from './types/im';
import { formatDateDivider, formatFileSize } from './utils/format';
import {
  emitDesktopEvent,
  focusDesktopWindow,
  isTauriRuntime,
  listenDesktopEvent,
  openDesktopChatPopout,
  openDesktopRtcWindow,
  resolveAssetUrl,
  setDesktopMainWindowMode,
  syncDesktopUnreadCount
} from './utils/runtime';
import { AuthView } from './components/AuthView';
import { DesktopTitlebar } from './components/DesktopTitlebar';
import type { FloatingWindowItem } from './components/FloatingPopoutManager';
import { NavRail } from './components/NavRail';
import { PearlGlassDock } from './components/PearlGlassDock';
import { openCallPopupWindow, RtcCallModal, type OutgoingCallRequest } from './components/RtcCallModal';
import { SidebarRail, type PopoutDropPosition } from './components/SidebarRail';
import { MessageItem } from './components/MessageItem';
import { AgentStreamCard } from './components/AgentStreamCard';
import { ApprovalCard } from './components/ApprovalCard';
import type { DrawerTab } from './components/InspectorDrawer';
import { StealthHeaderBanner } from './components/StealthHeaderBanner';
import { UserAvatar } from './components/UserAvatar';
import { VoiceRecorderButton } from './components/VoiceRecorderButton';

// 路由/弹窗级代码分割：按需懒加载重型业务面板与弹窗，大幅降低首屏 JS 体积与解析耗时
const DevicesModal = lazy(() => import('./components/DevicesModal').then((m) => ({ default: m.DevicesModal })));
const FloatingPopoutManager = lazy(() =>
  import('./components/FloatingPopoutManager').then((m) => ({ default: m.FloatingPopoutManager }))
);
const ContactsPanel = lazy(() => import('./components/ContactsPanel').then((m) => ({ default: m.ContactsPanel })));
const InspectorDrawer = lazy(() => import('./components/InspectorDrawer').then((m) => ({ default: m.InspectorDrawer })));
const GroupModal = lazy(() => import('./components/GroupModal').then((m) => ({ default: m.GroupModal })));
const ReadDetailModal = lazy(() => import('./components/ReadDetailModal').then((m) => ({ default: m.ReadDetailModal })));
const ForwardModal = lazy(() => import('./components/ForwardModal').then((m) => ({ default: m.ForwardModal })));
const BundleViewerModal = lazy(() =>
  import('./components/BundleViewerModal').then((m) => ({ default: m.BundleViewerModal }))
);
const ProfileModal = lazy(() => import('./components/ProfileModal').then((m) => ({ default: m.ProfileModal })));
const PresenceModal = lazy(() => import('./components/PresenceModal').then((m) => ({ default: m.PresenceModal })));

interface MentionOption {
  id: string;
  label: string;
  insertText: string;
  sub: string;
  isAi?: boolean;
  isAll?: boolean;
  online?: boolean;
}

interface PendingFile {
  id: string;
  file: File;
  isImage: boolean;
  previewUrl?: string;
}

const PICKER_EMOJIS = [
  '😀', '😂', '🤣', '😅', '😊', '😍', '🥰', '😎',
  '🤔', '😮', '😭', '😡', '🥳', '🤯', '😴', '🫡',
  '👍', '👎', '👌', '👏', '🙏', '🤝', '💪', '🎉',
  '🔥', '✨', '❤️', '💯', '🚀', '📌', '✅', '❌',
  '⚡', '💡', '📅', '📝', '💻', '🐛', '☕', '🧋'
];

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

function hasDraggedFiles(dt: DataTransfer | null | undefined): boolean {
  if (!dt) return false;
  if (dt.types && Array.from(dt.types).includes('Files')) return true;
  return Boolean(dt.files && dt.files.length > 0);
}

function isImageFileCandidate(file: File): boolean {
  if (file.type && file.type.startsWith('image/')) return true;
  return /\.(png|jpe?g|gif|webp|bmp|svg|avif|ico)$/i.test(file.name || '');
}

function extractDroppedFiles(dt: DataTransfer | null | undefined): {
  files: File[];
  skippedDirectories: number;
} {
  if (!dt) return { files: [], skippedDirectories: 0 };
  const files: File[] = [];
  let skippedDirectories = 0;

  if (dt.items && dt.items.length > 0) {
    for (const item of Array.from(dt.items)) {
      if (item.kind !== 'file') continue;
      const entry =
        typeof (item as DataTransferItem & { webkitGetAsEntry?: () => { isDirectory?: boolean } | null })
          .webkitGetAsEntry === 'function'
          ? (item as DataTransferItem & { webkitGetAsEntry: () => { isDirectory?: boolean } | null }).webkitGetAsEntry()
          : null;
      if (entry?.isDirectory) {
        skippedDirectories++;
        continue;
      }
      const f = item.getAsFile();
      if (f) files.push(f);
    }
    if (files.length > 0 || skippedDirectories > 0) {
      return { files, skippedDirectories };
    }
  }

  if (dt.files && dt.files.length > 0) {
    for (const f of Array.from(dt.files)) {
      files.push(f);
    }
  }
  return { files, skippedDirectories };
}

function WorkbenchShell() {
  const token = useChatStore((s) => s.token);
  const currentUser = useChatStore((s) => s.currentUser);
  const conversations = useChatStore((s) => s.conversations);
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
  const myE2eeFingerprint = useChatStore((s) => s.myE2eeFingerprint);
  const peerE2eeKeys = useChatStore((s) => s.peerE2eeKeys);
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
  const toggleConvE2ee = useChatStore((s) => s.toggleConvE2ee);
  const selectConversation = useChatStore((s) => s.selectConversation);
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

  useEffect(() => {
    if (navTab === 'contacts') {
      setContactsMounted(true);
    }
  }, [navTab]);

  const isDesktop = isTauriRuntime();
  const isLoggedIn = Boolean(token && currentUser);
  const prevLoggedInRef = useRef<boolean | null>(null);
  useLayoutEffect(() => {
    if (typeof document !== 'undefined') {
      document.documentElement.classList.toggle('is-auth-transparent-window', isDesktop && !isLoggedIn);
    }
    if (!isDesktop) return;
    if (prevLoggedInRef.current === isLoggedIn) return;
    prevLoggedInRef.current = isLoggedIn;
    if (isLoggedIn) {
      void setDesktopMainWindowMode('workbench', { width: 1240, height: 820, recenter: true });
    } else {
      void setDesktopMainWindowMode('auth', { width: 368, height: 508, recenter: true });
    }
  }, [isDesktop, isLoggedIn]);

  useEffect(() => {
    if (!token) {
      setFloatingWindows([]);
      setContactsMounted(false);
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

  // 还原 v2.3 Vue <Transition name="drawer"> 的平滑弹出与收起生命周期
  useEffect(() => {
    if (showInspector) {
      setInspectorMounted(true);
      let raf2 = 0;
      const raf1 = requestAnimationFrame(() => {
        raf2 = requestAnimationFrame(() => {
          setInspectorVisible(true);
        });
      });
      return () => {
        cancelAnimationFrame(raf1);
        cancelAnimationFrame(raf2);
      };
    }
    setInspectorVisible(false);
    const timer = window.setTimeout(() => {
      setInspectorMounted(false);
    }, 340);
    return () => window.clearTimeout(timer);
  }, [showInspector]);

  const [showGroupModal, setShowGroupModal] = useState(false);
  const [showForwardModal, setShowForwardModal] = useState(false);
  const [showDevicesModal, setShowDevicesModal] = useState(false);
  const [searchFocusNonce, setSearchFocusNonce] = useState(0);
  const [outgoingCall, setOutgoingCall] = useState<OutgoingCallRequest | null>(null);
  const clearOutgoingCall = useCallback(() => setOutgoingCall(null), []);
  const [desktopRtcFallback, setDesktopRtcFallback] = useState(false);
  const [desktopRtcOpen, setDesktopRtcOpen] = useState(false);
  const desktopRtcOpenRef = useRef(false);
  desktopRtcOpenRef.current = desktopRtcOpen;
  const pendingDesktopRtcReqRef = useRef<Omit<OutgoingCallRequest, 'popupWindow'> | null>(null);
  const pendingDesktopOfferRef = useRef<RtcSignalPayload | null>(null);
  const desktopRtcReadyRef = useRef(false);
  const pendingDesktopRtcSignalsRef = useRef<RtcSignalPayload[]>([]);

  useEffect(() => {
    if (!isTauriRuntime()) return;
    let active = true;
    const unsubs: Array<() => void> = [];
    const unsubRtcDispatch = registerRtcSignalListener((sig) => {
      const myUserId = useChatStore.getState().currentUser?.id ? String(useChatStore.getState().currentUser?.id) : '';
      const isSelfEcho = Boolean(sig.fromUserId && myUserId && String(sig.fromUserId) === myUserId);

      // 桌面端收到来电 OFFER 且尚未打开独立通话窗时，像微信一样自动弹出 360×540 独立系统小窗
      if (sig.signalType === 'OFFER' && !isSelfEcho && !desktopRtcOpenRef.current) {
        pendingDesktopOfferRef.current = sig;
        setDesktopRtcFallback(false);
        setDesktopRtcOpen(true);
        desktopRtcOpenRef.current = true;
        const callLabel = sig.mediaType === 'VIDEO' || sig.mediaType === 'SCREEN' ? '视频通话' : '语音通话';
        const peerName = sig.fromNickname || '联系人';
        void openDesktopRtcWindow(`${callLabel} · ${peerName} - 脉信 PulseIM`, 360, 540).then((ok) => {
          if (!ok) {
            pendingDesktopOfferRef.current = null;
            pendingDesktopRtcSignalsRef.current = [];
            desktopRtcOpenRef.current = false;
            setDesktopRtcOpen(false);
            setDesktopRtcFallback(true);
            return;
          }
          if (desktopRtcReadyRef.current && pendingDesktopOfferRef.current === sig) {
            pendingDesktopOfferRef.current = null;
            void emitDesktopEvent('pulseim:rtc-incoming-offer', sig);
          }
        });
        return;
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
      const u1 = await listenDesktopEvent<boolean>('pulseim:rtc-window-ready', () => {
        if (!active) return;
        desktopRtcReadyRef.current = true;
        desktopRtcOpenRef.current = true;
        setDesktopRtcOpen(true);
        const pendingOffer = pendingDesktopOfferRef.current;
        if (pendingOffer) {
          pendingDesktopOfferRef.current = null;
          void emitDesktopEvent('pulseim:rtc-incoming-offer', pendingOffer);
        }
        const pending = pendingDesktopRtcReqRef.current;
        if (pending) {
          pendingDesktopRtcReqRef.current = null;
          void emitDesktopEvent('pulseim:rtc-start-call', pending);
        }
        const buffered = pendingDesktopRtcSignalsRef.current;
        if (buffered.length > 0) {
          pendingDesktopRtcSignalsRef.current = [];
          window.setTimeout(() => {
            buffered.forEach((sig) => {
              void emitDesktopEvent('pulseim:rtc-signal-in', sig);
            });
          }, 60);
        }
      });
      const u2 = await listenDesktopEvent<boolean>('pulseim:rtc-window-closed', () => {
        if (!active) return;
        desktopRtcReadyRef.current = false;
        desktopRtcOpenRef.current = false;
        pendingDesktopRtcReqRef.current = null;
        pendingDesktopOfferRef.current = null;
        pendingDesktopRtcSignalsRef.current = [];
        setDesktopRtcOpen(false);
      });
      unsubs.push(u1, u2);
    })();
    return () => {
      active = false;
      unsubRtcDispatch();
      unsubs.forEach((fn) => fn());
    };
  }, []);

  const startRtcCall = useCallback(
    (req: Omit<OutgoingCallRequest, 'popupWindow'>) => {
      const label = req.callType === 'VIDEO' ? '视频通话' : '语音通话';
      const title = `${label} · ${req.peerNickname} - 脉信 PulseIM`;

      // 微信式统一独立系统窗口：语音与视频通话均默认以 360×540 竖版独立小窗停靠主窗右侧弹出
      if (isTauriRuntime()) {
        setDesktopRtcFallback(false);
        pendingDesktopRtcReqRef.current = req;
        desktopRtcOpenRef.current = true;
        setDesktopRtcOpen(true);
        void openDesktopRtcWindow(title, 360, 540).then((ok) => {
          if (!ok) {
            pendingDesktopRtcReqRef.current = null;
            pendingDesktopRtcSignalsRef.current = [];
            desktopRtcOpenRef.current = false;
            setDesktopRtcOpen(false);
            setDesktopRtcFallback(true);
            setOutgoingCall(req);
            return;
          }
          if (desktopRtcReadyRef.current) {
            pendingDesktopRtcReqRef.current = null;
            void emitDesktopEvent('pulseim:rtc-start-call', req);
          }
        });
        return;
      }

      const popupWindow = openCallPopupWindow(title, true, 360, 540);
      setOutgoingCall({ ...req, popupWindow });
    },
    []
  );
  const [pinsOpen, setPinsOpen] = useState(false);
  const [emojiOpen, setEmojiOpen] = useState(false);
  const [aiMenuOpen, setAiMenuOpen] = useState(false);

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
  const [isWrappedMultiline, setIsWrappedMultiline] = useState(false);
  const [voiceRecording, setVoiceRecording] = useState(false);
  const [recordingLockedExpanded, setRecordingLockedExpanded] = useState<boolean | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());

  const msgViewportRef = useRef<HTMLDivElement | null>(null);
  const threadAnimRef = useRef<Animation | null>(null);
  const msgListRef = useRef<HTMLDivElement | null>(null);
  const topOverlayRef = useRef<HTMLDivElement | null>(null);
  const dockLayerRef = useRef<HTMLElement | null>(null);
  const bottomVeilRef = useRef<HTMLDivElement | null>(null);
  const jumpOrbWrapRef = useRef<HTMLDivElement | null>(null);
  const topHeightRef = useRef(60);
  const dockHeightRef = useRef(48);
  const atBottomRef = useRef(atBottom);
  atBottomRef.current = atBottom;
  const fileInputRef = useRef<HTMLInputElement | null>(null);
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
    const timer = window.setInterval(() => setNowMs(Date.now()), 5000);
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
    setPinsOpen(false);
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
  const naturalComposerExpanded = hasComposerExtras || isWrappedMultiline || draft.includes('\n');
  const isComposerExpanded =
    voiceRecording && recordingLockedExpanded !== null
      ? recordingLockedExpanded
      : naturalComposerExpanded;

  const handleVoiceRecordingChange = useCallback(
    (recording: boolean) => {
      setVoiceRecording(recording);
      setRecordingLockedExpanded(recording ? naturalComposerExpanded : null);
    },
    [naturalComposerExpanded]
  );

  // 单 <textarea> 实例自适应高度 + 滞后防抖多行判定（单行分体 ↔ 多行一体液态融合）
  useLayoutEffect(() => {
    const ta = textareaRef.current;
    if (!ta) return;
    ta.style.height = '0px';
    const nextH = Math.max(24, Math.min(168, ta.scrollHeight));
    ta.style.height = `${nextH}px`;
    if (voiceRecording) return;
    setIsWrappedMultiline((prev) => {
      if (draft.includes('\n')) return true;
      if (!draft) return false;
      if (ta.scrollHeight > 34) return true;
      if (prev && ta.scrollHeight <= 28 && draft.length < 24) return false;
      return prev;
    });
  }, [draft, activeConvId, voiceRecording, hasComposerExtras]);

  // 宽度变化时静默重新拟合 textarea 高度（不改动多行锁定态，杜绝展开回弹抖动）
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
        const nextH = Math.max(24, Math.min(168, textareaRef.current.scrollHeight));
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
      setPinsOpen(false);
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
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      void handleSend(false);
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

  const aiQuickMenuItems = useMemo<GlassMenuItem[]>(
    () => [
      {
        key: 'sum',
        label: '总结最近聊天',
        icon: <Sparkles size={14} />,
        onSelect: () => handleQuickAction('@AI 总结一下大家最近聊了什么', true)
      },
      {
        key: 'remind',
        label: '创建定时群提醒',
        icon: <Bell size={14} />,
        onSelect: () => handleQuickAction('@AI 15秒后提醒大家代码评审', true)
      },
      {
        key: 'ask',
        label: '向 @AI 自由提问',
        icon: <AtSign size={14} />,
        onSelect: () => handleQuickAction('@AI ', false)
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
  const activePeerE2eeKey =
    activeConversation?.type === 1 && activeConversation.peerUserId
      ? peerE2eeKeys[activeConversation.peerUserId]
      : null;

  return (
    <>
      {/* 已登录工作台保持流体背景与桌面顶栏；未登录态使用紧凑高透原生登录窗（零外框、零双顶栏） */}
      {isLoggedIn ? (
        <>
          <div className="liquid-bg" aria-hidden="true">
            <div className="blob b1" />
            <div className="blob b2" />
            <div className="blob b3" />
            <div className="blob b4" />
            <div className="grain" />
          </div>
          <DesktopTitlebar loggedIn />
        </>
      ) : null}

      {!token || !currentUser ? (
        <AuthView />
      ) : (
        <div
          className={`workbench${navTab === 'chats' && Boolean(activeConvId) ? ' mobile-in-chat' : ''}${
            isDesktop ? ' has-desktop-titlebar' : ''
          }`}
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
                  <ContactsPanel />
                </Suspense>
              </div>
            ) : null}
          </div>

          {/* 主聊天工作区（iOS 磨砂玻璃内容层 + 浮层液态玻璃控件） */}
          <MaterialView
            thickness="regular"
            radius={24}
            className="pane-surface chat-stage"
            role="main"
            onDragEnter={onDragEnter}
            onDragLeave={onDragLeave}
            onDragOver={onDragOver}
            onDrop={onDrop}
          >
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

            {/* 顶栏 + 置顶栏 + 提醒条：实时毛玻璃穿底浮层（消息上滑穿过顶栏时渐进模糊过渡） */}
            {activeConversation ? (
              <div className="chat-top-overlay">
                <div ref={topOverlayRef} className="chat-top-overlay-content">
                  <header className="chat-header">
                  <div key={activeConversation.id} className="header-left chat-header-enter">
                    <span className="mobile-back-btn">
                      <GlassIconButton
                        aria-label="返回会话列表"
                        variant="glass"
                        controlSize="small"
                        onClick={() => {
                          setActiveConvId(null);
                          setShowInspector(false);
                        }}
                      >
                        <ArrowLeft size={18} />
                      </GlassIconButton>
                    </span>

                    {activeConversation.type === 1 && activeConversation.peerUserId ? (
                      <button
                        type="button"
                        className="peer-title-btn"
                        title="点击查看对方资料名片"
                        onClick={() => void openProfile(activeConversation.peerUserId!)}
                      >
                        <UserAvatar
                          name={activeConversation.title}
                          src={activeConversation.peerAvatar}
                          online={Boolean(activeConversation.peerOnline)}
                          size="xs"
                          clickable
                        />
                        <span className="conv-heading">{activeConversation.title}</span>
                      </button>
                    ) : (
                      <h2 className="conv-heading">
                        {activeConversation.groupRemark || activeConversation.title}
                      </h2>
                    )}

                    {activeConversation.type === 1 ? (
                      <span className={`presence-pill${activeConversation.peerOnline ? ' online' : ''}`}>
                        <span className="dot" />
                        <span>{activeConversation.peerOnline ? '在线' : '离线'}</span>
                      </span>
                    ) : null}

                    {activeConversation.type === 1 && activeConversation.peerStatusText ? (
                      <span className="peer-status-pill">
                        {activeConversation.peerStatusEmoji} {activeConversation.peerStatusText}
                      </span>
                    ) : null}

                    {typingHint ? (
                      <span className="typing-pill">
                        <span className="typing-dots">
                          <i />
                          <i />
                          <i />
                        </span>
                        <span>{typingHint}</span>
                      </span>
                    ) : null}
                  </div>

                  <div className="header-right">
                    <StealthHeaderBanner
                      visible={isStealthNow}
                      hasUnread={hasUnreadForStealth}
                      onMarkRead={() => void markConvAsReadManual(activeConversation.id)}
                      onAdjustStealth={() => setShowPresenceModal(true)}
                    />

                    {syncNotice && (demoMode || syncNotice.includes('补齐')) ? (
                      <GlassBadge tone="neutral">{syncNotice}</GlassBadge>
                    ) : null}

                    {/* 顶栏右侧通透液态玻璃悬浮胶囊（支持悬停跟手 + 可拖拽滑动折射透镜） */}
                    <PearlGlassDock
                      refraction={24}
                      lensRefraction={32}
                      className="header-dock-pill"
                      syncKey={`${activeConversation.id}-${showInspector && currentDrawerTab === 'info' ? 'info' : 'none'}-${activeMembers.length}-${isE2eeActive ? 'e2ee' : 'std'}`}
                      aria-label={activeConversation.type === 2 ? '群聊快捷操作' : '会话快捷操作'}
                    >
                      {activeConversation.type === 1 && activeConversation.peerUserId ? (
                        <>
                          {isE2eeActive ? (
                            <Popover>
                              <Tooltip content="端到端加密已开启（点击核对双方指纹或关闭）">
                                <PopoverTrigger asChild>
                                  <button
                                    type="button"
                                    data-dock-item
                                    className="pearl-dock-icon-btn active"
                                    aria-label="端到端加密已开启，核对指纹或关闭"
                                  >
                                    <Lock size={15} />
                                  </button>
                                </PopoverTrigger>
                              </Tooltip>
                              <PopoverContent align="end" sideOffset={10} className="e2ee-verify-popover">
                                <div className="e2ee-verify-title">
                                  <Lock size={14} /> 端到端私密加密已生效
                                </div>
                                <div className="e2ee-verify-desc">
                                  消息在双方设备本地采用 ECDH-P256 + AES-256-GCM 加密，服务端与 AI 均不可见。请线下核对双方安全指纹以防中间人篡改：
                                </div>
                                <div className="e2ee-fp-row">
                                  <span className="e2ee-fp-label">本机指纹</span>
                                  <code className="e2ee-fp-code">{myE2eeFingerprint || '初始化中...'}</code>
                                </div>
                                <div className="e2ee-fp-row">
                                  <span className="e2ee-fp-label">对方指纹</span>
                                  <code className="e2ee-fp-code">
                                    {peerE2eeKeys[activeConversation.peerUserId]?.fingerprint || '待获取'}
                                  </code>
                                </div>
                                <Button
                                  type="button"
                                  variant="outline"
                                  size="sm"
                                  className="e2ee-disable-btn"
                                  onClick={() => void toggleConvE2ee(activeConversation.id, activeConversation.peerUserId!)}
                                >
                                  关闭本会话端到端加密
                                </Button>
                              </PopoverContent>
                            </Popover>
                          ) : (
                            <Tooltip content="开启单聊端到端私密加密（仅双方设备可解密）">
                              <button
                                type="button"
                                data-dock-item
                                className="pearl-dock-icon-btn"
                                aria-label="开启端到端加密"
                                onClick={() => void toggleConvE2ee(activeConversation.id, activeConversation.peerUserId!)}
                              >
                                <LockOpen size={15} />
                              </button>
                            </Tooltip>
                          )}
                          <Tooltip content="发起 1v1 语音通话">
                            <button
                              type="button"
                              data-dock-item
                              className="pearl-dock-icon-btn"
                              aria-label="发起语音通话"
                              onClick={() =>
                                startRtcCall({
                                  conversationId: activeConversation.id,
                                  peerUserId: activeConversation.peerUserId!,
                                  peerNickname: activeConversation.title,
                                  peerAvatar: activeConversation.peerAvatar || undefined,
                                  callType: 'AUDIO'
                                })
                              }
                            >
                              <Phone size={15} />
                            </button>
                          </Tooltip>
                          <Tooltip content="发起 1v1 视频通话 / 共享屏幕（独立窗口）">
                            <button
                              type="button"
                              data-dock-item
                              className="pearl-dock-icon-btn"
                              aria-label="发起视频通话"
                              onClick={() =>
                                startRtcCall({
                                  conversationId: activeConversation.id,
                                  peerUserId: activeConversation.peerUserId!,
                                  peerNickname: activeConversation.title,
                                  peerAvatar: activeConversation.peerAvatar || undefined,
                                  callType: 'VIDEO'
                                })
                              }
                            >
                              <Video size={16} />
                            </button>
                          </Tooltip>
                        </>
                      ) : null}

                      {activeConversation.type === 2 ? (
                        <Tooltip content="查看群成员与群聊信息">
                          <button
                            type="button"
                            data-dock-item
                            className="pearl-dock-item pearl-dock-compact"
                            aria-label={`群成员 ${activeMembers.length || activeConversation.memberCount || 2} 人`}
                            onClick={() => toggleDrawerTab('info')}
                          >
                            <Users size={13} />
                            <span className="tabular">{activeMembers.length || activeConversation.memberCount || 2}</span>
                          </button>
                        </Tooltip>
                      ) : null}

                      <span className="header-more-wrap">
                        <Tooltip content={activeConversation.type === 2 ? '群聊信息' : '聊天信息'}>
                          <button
                            type="button"
                            data-dock-item
                            data-active={showInspector && currentDrawerTab === 'info' ? 'true' : undefined}
                            className="pearl-dock-icon-btn"
                            aria-label={activeConversation.type === 2 ? '群聊信息' : '聊天信息'}
                            onClick={() => toggleDrawerTab('info')}
                          >
                            <MoreHorizontal size={17} />
                          </button>
                        </Tooltip>
                        {activeConversation.type === 2 && (activeConversation.pendingJoinRequestCount || 0) > 0 ? (
                          <span className="header-more-dot" />
                        ) : null}
                      </span>
                    </PearlGlassDock>
                  </div>
                </header>

                {/* 飞书式群置顶公告栏 */}
                {latestPin ? (
                  <div className="pin-banner">
                    <button type="button" className="pin-main" onClick={() => void jumpToSeq(latestPin.seq)}>
                      <Pin size={13} style={{ color: 'var(--accent)', flexShrink: 0 }} />
                      <Badge variant="primary">置顶</Badge>
                      <strong style={{ flexShrink: 0, fontSize: 12, fontWeight: 600 }}>
                        {latestPin.senderNickname}:
                      </strong>
                      <span className="pin-text">{latestPin.preview}</span>
                    </button>

                    <div className="pin-actions">
                      {activePins.length > 1 ? (
                        <Popover open={pinsOpen} onOpenChange={setPinsOpen}>
                          <PopoverTrigger asChild>
                            <Button variant="outline" size="sm">
                              全部 {activePins.length} 条
                            </Button>
                          </PopoverTrigger>
                          <PopoverContent align="end" className="w-[300px] p-2">
                            <div className="px-2 py-1 text-[12px] font-semibold text-muted-foreground">
                              全部 {activePins.length} 条置顶消息
                            </div>
                            <div className="mt-1 flex max-h-[260px] flex-col gap-1 overflow-y-auto">
                              {activePins.map((p) => (
                                <div
                                  key={p.msgId}
                                  className="flex items-center gap-2 rounded-[10px] px-2 py-1.5 transition-colors hover:bg-secondary"
                                >
                                  <button
                                    type="button"
                                    className="min-w-0 flex-1 cursor-pointer text-left"
                                    onClick={() => {
                                      setPinsOpen(false);
                                      void jumpToSeq(p.seq);
                                    }}
                                  >
                                    <div className="truncate text-[12px] font-semibold text-foreground">
                                      {p.senderNickname}
                                    </div>
                                    <div className="truncate text-[12px] text-muted-foreground">{p.preview}</div>
                                  </button>
                                  <Button
                                    variant="ghost"
                                    size="iconSm"
                                    aria-label="取消置顶"
                                    onClick={() => void unpinMessage(p.msgId)}
                                  >
                                    <X size={13} />
                                  </Button>
                                </div>
                              ))}
                            </div>
                          </PopoverContent>
                        </Popover>
                      ) : null}

                      <Tooltip content="取消置顶">
                        <Button
                          variant="ghost"
                          size="iconSm"
                          aria-label="取消置顶"
                          onClick={() => void unpinMessage(latestPin.msgId)}
                        >
                          <X size={13} />
                        </Button>
                      </Tooltip>
                    </div>
                  </div>
                ) : null}

                {/* 悬浮提醒横幅区（AI 未读省流 / @我定位） */}
                {(unreadDigestBanner && unreadDigestBanner.conversationId === activeConvId) ||
                mentionJumpSeq ? (
                  <div className="stage-banners">
                    {unreadDigestBanner && unreadDigestBanner.conversationId === activeConvId ? (
                      <Banner
                        title={`有 ${unreadDigestBanner.count} 条未读消息`}
                        message="让 AI 3 秒帮你省流总结重点"
                        icon={<Sparkles size={15} />}
                        tone="success"
                        action={{
                          label: summarizing ? '提炼中...' : '一键省流',
                          onSelect: () =>
                            void triggerAiSummary('UNREAD', { afterSeq: unreadDigestBanner.afterSeq })
                        }}
                        onDismiss={() => setUnreadDigestBanner(null)}
                      />
                    ) : null}

                    {mentionJumpSeq ? (
                      <Banner
                        title="有人 @ 了你"
                        icon={<AtSign size={15} />}
                        tone="warning"
                        action={{
                          label: '定位原消息',
                          onSelect: () => void jumpToSeq(mentionJumpSeq)
                        }}
                      />
                    ) : null}
                  </div>
                ) : null}
                </div>
                {/* 顶部渐进式柔化模糊过渡裙边 */}
                <div className="chat-top-veil" aria-hidden="true" />
              </div>
            ) : null}

            {/* 空状态水印 */}
            {!activeConversation ? (
              <div className="empty-stage">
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
                    <footer ref={dockLayerRef} className="floating-dock-layer composer-area">
                      <input ref={fileInputRef} type="file" multiple hidden onChange={handleFileChange} />

                      {/* @某人 联想浮层（自动锚定融合输入舱顶部） */}
                      {mentionOpen && mentionOptions.length > 0 ? (
                        <GlassSurface size="large" radius={20} refraction={22} className="mention-popover">
                          <Text variant="caption2" tone="tertiary" style={{ margin: '2px 8px 6px' }}>
                            选择要提醒的人（↑↓ 切换，Enter 确认）
                          </Text>
                          {mentionOptions.map((opt, idx) => (
                            <button
                              key={opt.id}
                              type="button"
                              className={`mention-item${idx === mentionActiveIdx ? ' active' : ''}`}
                              onMouseDown={(e) => {
                                e.preventDefault();
                                selectMentionOption(opt);
                              }}
                            >
                              <UserAvatar
                                name={opt.label}
                                isAi={Boolean(opt.isAi)}
                                isGroup={Boolean(opt.isAll)}
                                online={opt.online && !opt.isAi && !opt.isAll}
                                size="sm"
                              />
                              <div className="user-meta">
                                <strong>{opt.label}</strong>
                                <small>{opt.sub}</small>
                              </div>
                            </button>
                          ))}
                        </GlassSurface>
                      ) : null}

                      {/* 面试演练模式快捷操作条 */}
                      {demoMode ? (
                        <div className="toolbar-demo" style={{ justifyContent: 'flex-end' }}>
                          <PearlGlassDock
                            refraction={24}
                            lensRefraction={32}
                            className="demo-dock-pill"
                            aria-label="面试演练快捷操作"
                          >
                            <button
                              type="button"
                              data-dock-item
                              className="pearl-dock-item pearl-dock-compact"
                              onClick={() =>
                                handleQuickAction('@AI 用 Markdown 和 Java 代码详细讲解分布式 ID 与幂等设计', true)
                              }
                            >
                              AI 长流式打断
                            </button>
                            <button
                              type="button"
                              data-dock-item
                              className="pearl-dock-item pearl-dock-compact"
                              onClick={() =>
                                handleQuickAction('【幂等演练】同一 clientMsgId 双发去重测试', true, true)
                              }
                            >
                              幂等重发测试
                            </button>
                          </PearlGlassDock>
                        </div>
                      ) : null}

                      {/* 变体 1：三岛对称分体（48px 上下平齐）↔ 多行/引用/贴图一体液态融合玻璃卡（24px） */}
                      <div
                        className="morph-composer-root"
                        data-expanded={isComposerExpanded ? 'true' : 'false'}
                        data-has-content={canSendComposer ? 'true' : 'false'}
                        data-recording={voiceRecording ? 'true' : 'false'}
                      >
                        {/* 左岛：独立语音液态玻璃圆球（保持驻留，展开时向内平滑潜入主玻璃卡，收起时弹性弹出） */}
                        <div className="morph-left-orb-slot" aria-hidden={isComposerExpanded}>
                          <VoiceRecorderButton
                            variant="orb"
                            tabIndex={isComposerExpanded ? -1 : 0}
                            disabled={!activeConversation}
                            onSendAudio={sendAudioMessage}
                            onError={(msg) => pushToast(msg, 'error')}
                            onRecordingChange={handleVoiceRecordingChange}
                          />
                        </div>

                        {/* 中央液态玻璃主壳：renderer="css" 保留指针跟随高光边并彻底消除变形期间 SVG 逐帧重绘卡顿 */}
                        <GlassSurface
                          size="large"
                          material="clear"
                          renderer="css"
                          radius={24}
                          className="morph-center-glass crystal-glass-shell"
                        >
                          <div
                            className="morph-center-inner"
                            onClick={(e) => {
                              const target = e.target as HTMLElement | null;
                              if (!target?.closest('button, a, input, textarea, [role="menu"], [role="dialog"]')) {
                                textareaRef.current?.focus();
                              }
                            }}
                          >
                            {/* 顶部内嵌附加区：引用条 / 贴图托盘 / 大文件上传进度 */}
                            {hasComposerExtras ? (
                              <div className="morph-extras-stack">
                                {replyTarget ? (
                                  (() => {
                                    let replyThumb = '';
                                    if (replyTarget.msgType === 'IMAGE' && replyTarget.status !== 2) {
                                      if (replyTarget.extra) {
                                        try {
                                          const ex = JSON.parse(replyTarget.extra);
                                          replyThumb = (ex?.thumbnailUrl || ex?.url || '').trim();
                                        } catch {
                                          // ignore
                                        }
                                      }
                                      if (!replyThumb && replyTarget.content && replyTarget.content !== '[图片]') {
                                        replyThumb = replyTarget.content.trim();
                                      }
                                    }
                                    return (
                                      <div className="morph-quote-strip">
                                        <div className="reply-preview">
                                          <strong>回复 {replyTarget.senderNickname}：</strong>
                                          {replyThumb ? (
                                            <img
                                              src={resolveAssetUrl(replyThumb)}
                                              alt="引用图片"
                                              className="reply-preview-thumb"
                                            />
                                          ) : (
                                            <span>
                                              {replyTarget.msgType === 'IMAGE' ? '[图片]' : replyTarget.content}
                                            </span>
                                          )}
                                        </div>
                                        <Button
                                          variant="ghost"
                                          size="iconSm"
                                          className="size-6 shrink-0"
                                          aria-label="取消引用"
                                          onClick={() => setReplyTarget(null)}
                                        >
                                          <X size={13} />
                                        </Button>
                                      </div>
                                    );
                                  })()
                                ) : null}

                                {pendingFiles.length > 0 ? (
                                  <div className="morph-staged-strip">
                                    {pendingFiles.map((item) => (
                                      <div key={item.id} className="staged-card">
                                        {item.isImage && item.previewUrl ? (
                                          <img
                                            src={item.previewUrl}
                                            alt={item.file.name}
                                            className="staged-thumb"
                                          />
                                        ) : (
                                          <div className="staged-file-ic">
                                            <FileText size={16} />
                                          </div>
                                        )}
                                        <div className="staged-info">
                                          <div className="staged-name">{item.file.name}</div>
                                          <small className="tabular">{formatFileSize(item.file.size)}</small>
                                        </div>
                                        <span className="staged-rm">
                                          <Button
                                            variant="ghost"
                                            size="iconSm"
                                            className="size-5"
                                            aria-label="移除附件"
                                            onClick={() => removePendingFile(item.id)}
                                          >
                                            <X size={12} />
                                          </Button>
                                        </span>
                                      </div>
                                    ))}
                                    <span className="ml-auto inline-flex items-center gap-1.5 text-[12px] text-muted-foreground">
                                      <span>按</span>
                                      <Kbd keys="Enter" />
                                      <span>发送</span>
                                    </span>
                                  </div>
                                ) : null}

                                {uploadProgress ? (
                                  <div className="morph-upload-strip">
                                    <div className="upload-progress-meta">
                                      <span>正在上传：{uploadProgress.fileName}</span>
                                      <strong className="tabular">{uploadProgress.percent}%</strong>
                                    </div>
                                    <div className="upload-progress-track">
                                      <div
                                        className="upload-progress-fill"
                                        style={{
                                          width: `${Math.max(4, Math.min(100, uploadProgress.percent))}%`
                                        }}
                                      />
                                    </div>
                                  </div>
                                ) : null}
                              </div>
                            ) : null}

                            {/* 核心输入行（同一 <textarea> 永不卸载，保持光标与中文输入法流畅） */}
                            <div className="morph-input-row">
                              <textarea
                                ref={textareaRef}
                                rows={1}
                                aria-label="消息输入框"
                                className="morph-textarea"
                                placeholder={
                                  isE2eeActive
                                    ? '🔒 端到端私密加密已开启（仅双方设备可解密，服务端与 AI 不可见）'
                                    : '发送消息（Enter 发送，Shift+Enter 展开多行，输入 @ 提醒）'
                                }
                                value={draft}
                                onChange={handleComposerChange}
                                onKeyDown={handleComposerKeyDown}
                                onPaste={handlePaste}
                              />

                              {/* 单行态右侧内嵌轻量微工具（展开态平滑收折让出整行编辑宽） */}
                              <div className="morph-inline-tools" aria-hidden={isComposerExpanded}>
                                <Popover
                                  open={!isComposerExpanded && emojiOpen}
                                  onOpenChange={(next) => {
                                    if (!isComposerExpanded) setEmojiOpen(next);
                                  }}
                                >
                                  <PopoverTrigger asChild>
                                    <button
                                      type="button"
                                      className="morph-micro-btn"
                                      aria-label="选择表情"
                                      title="常用表情"
                                      tabIndex={isComposerExpanded ? -1 : 0}
                                    >
                                      <Smile size={17} />
                                    </button>
                                  </PopoverTrigger>
                                  <PopoverContent side="top" align="end" sideOffset={12} className="w-auto p-2.5">
                                    <div className="mb-1.5 text-[12px] font-semibold text-muted-foreground">
                                      常用表情
                                    </div>
                                    <div className="emoji-grid">
                                      {PICKER_EMOJIS.map((emo) => (
                                        <button
                                          key={emo}
                                          type="button"
                                          className="emoji-cell"
                                          onClick={() => insertEmoji(emo)}
                                        >
                                          {emo}
                                        </button>
                                      ))}
                                    </div>
                                  </PopoverContent>
                                </Popover>

                                <Tooltip content="发送图片、视频或大文档（最大 100MB，支持 Ctrl+V 粘贴与拖拽）">
                                  <button
                                    type="button"
                                    className="morph-micro-btn"
                                    aria-label="发送图片或文件"
                                    tabIndex={isComposerExpanded ? -1 : 0}
                                    onClick={() => fileInputRef.current?.click()}
                                  >
                                    <Paperclip size={16} />
                                  </button>
                                </Tooltip>

                                <GlassMenu
                                  open={!isComposerExpanded && aiMenuOpen}
                                  onOpenChange={(next) => {
                                    if (!isComposerExpanded) setAiMenuOpen(next);
                                  }}
                                  aria-label="AI 助手快捷功能"
                                  align="end"
                                  placement="above"
                                  refraction={22}
                                  items={aiQuickMenuItems}
                                  trigger={
                                    <button
                                      type="button"
                                      className="morph-micro-ai"
                                      aria-label="AI 助手"
                                      aria-expanded={!isComposerExpanded && aiMenuOpen}
                                      tabIndex={isComposerExpanded ? -1 : 0}
                                    >
                                      <Sparkles size={13} />
                                      <span>AI</span>
                                    </button>
                                  }
                                />
                              </div>
                            </div>

                            {/* 多行/引用展开态底部内栏（独立裁切层确保折叠态严格 0px 零残留，单行精准 48px 平齐） */}
                            <div className="morph-expanded-bar-wrap" aria-hidden={!isComposerExpanded}>
                              <div className="morph-expanded-bar-clip">
                                <div className="morph-expanded-bar">
                                  <div className="morph-expanded-tools">
                                    <VoiceRecorderButton
                                      variant="pill"
                                      tabIndex={isComposerExpanded ? 0 : -1}
                                      disabled={!activeConversation}
                                      onSendAudio={sendAudioMessage}
                                      onError={(msg) => pushToast(msg, 'error')}
                                      onRecordingChange={handleVoiceRecordingChange}
                                    />

                                    <Popover
                                      open={isComposerExpanded && emojiOpen}
                                      onOpenChange={(next) => {
                                        if (isComposerExpanded) setEmojiOpen(next);
                                      }}
                                    >
                                      <PopoverTrigger asChild>
                                        <button
                                          type="button"
                                          className="morph-expanded-tool"
                                          aria-label="选择表情"
                                          tabIndex={isComposerExpanded ? 0 : -1}
                                        >
                                          <Smile size={15} />
                                          <span>表情</span>
                                        </button>
                                      </PopoverTrigger>
                                      <PopoverContent side="top" align="start" sideOffset={12} className="w-auto p-2.5">
                                        <div className="mb-1.5 text-[12px] font-semibold text-muted-foreground">
                                          常用表情
                                        </div>
                                        <div className="emoji-grid">
                                          {PICKER_EMOJIS.map((emo) => (
                                            <button
                                              key={emo}
                                              type="button"
                                              className="emoji-cell"
                                              onClick={() => insertEmoji(emo)}
                                            >
                                              {emo}
                                            </button>
                                          ))}
                                        </div>
                                      </PopoverContent>
                                    </Popover>

                                    <Tooltip content="发送图片、视频或大文档（最大 100MB，支持 Ctrl+V 粘贴与拖拽）">
                                      <button
                                        type="button"
                                        className="morph-expanded-tool"
                                        aria-label="发送图片或文件"
                                        tabIndex={isComposerExpanded ? 0 : -1}
                                        onClick={() => fileInputRef.current?.click()}
                                      >
                                        <Paperclip size={15} />
                                        <span>附件</span>
                                      </button>
                                    </Tooltip>

                                    <GlassMenu
                                      open={isComposerExpanded && aiMenuOpen}
                                      onOpenChange={(next) => {
                                        if (isComposerExpanded) setAiMenuOpen(next);
                                      }}
                                      aria-label="AI 助手快捷功能"
                                      align="start"
                                      placement="above"
                                      refraction={22}
                                      items={aiQuickMenuItems}
                                      trigger={
                                        <button
                                          type="button"
                                          className="morph-expanded-tool is-ai"
                                          aria-label="AI 助手"
                                          aria-expanded={isComposerExpanded && aiMenuOpen}
                                          tabIndex={isComposerExpanded ? 0 : -1}
                                        >
                                          <Sparkles size={14} />
                                          <span>AI 助手</span>
                                          <ChevronDown
                                            size={12}
                                            className={`dock-chevron${isComposerExpanded && aiMenuOpen ? ' is-open' : ''}`}
                                          />
                                        </button>
                                      }
                                    />
                                  </div>

                                  <div className="morph-expanded-actions">
                                    <span className="morph-shortcut-hint">Enter 发送 · Shift+Enter 换行</span>
                                    <button
                                      type="button"
                                      className="morph-send-cta"
                                      tabIndex={isComposerExpanded ? 0 : -1}
                                      disabled={!canSendComposer}
                                      onClick={() => void handleSend(false)}
                                    >
                                      <Send size={13} />
                                      <span>发送</span>
                                    </button>
                                  </div>
                                </div>
                              </div>
                            </div>
                          </div>
                        </GlassSurface>

                        {/* 右岛：独立发送液态玻璃圆球（空态克制，有输入即弹性点亮为 #2f5bff，展开时向内潜入融合） */}
                        <div className="morph-right-orb-slot" aria-hidden={isComposerExpanded}>
                          <Tooltip content={canSendComposer ? '发送消息 (Enter)' : '输入消息后发送'}>
                            <button
                              type="button"
                              className={`morph-glass-orb morph-send-orb${canSendComposer ? ' is-ready' : ''}`}
                              aria-label="发送消息"
                              tabIndex={isComposerExpanded ? -1 : 0}
                              disabled={!canSendComposer}
                              onClick={() => void handleSend(false)}
                            >
                              <ArrowUp size={19} />
                            </button>
                          </Tooltip>
                        </div>
                      </div>
                    </footer>
                  )}
                </div>
              </>
            )}
          </MaterialView>

          {/* 右侧抽屉（保留最新液态玻璃内容，弹出与关闭动效 1:1 还原 v2.3 drawer 过渡） */}
          {inspectorMounted ? (
            <div className={`inspector-drawer-shell${inspectorVisible ? ' is-open' : ''}`}>
              <Suspense fallback={null}>
                <InspectorDrawer
                  requestedTab={inspectorTabReq}
                  requestNonce={inspectorReqNonce}
                  onJumpToSeq={(seq) => void jumpToSeq(seq)}
                  onOpenGroupModal={() => setShowGroupModal(true)}
                  onEnterMultiSelect={() => enterMultiSelect()}
                  onClose={() => setShowInspector(false)}
                />
              </Suspense>
            </div>
          ) : null}
        </div>
      )}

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
        {viewingProfile ? <ProfileModal profile={viewingProfile} onClose={() => setViewingProfile(null)} /> : null}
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
