import {
  useCallback,
  useEffect,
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
  Divider,
  GlassAlert,
  GlassBadge,
  GlassButton,
  GlassIconButton,
  GlassMenu,
  GlassPopover,
  GlassProvider,
  GlassSurface,
  Kbd,
  List,
  ListRow,
  ListSection,
  MaterialView,
  ScrollEdge,
  Text,
  TextField,
  ToastProvider,
  Tooltip,
  useToast,
  type GlassMenuItem,
  type GlassStrings
} from '@ttqtt/liquid-glass-react';
import {
  registerToastBridge,
  selectActiveConversation,
  useChatStore
} from './stores/chat';
import type { ChatMessage } from './types/im';
import { formatDateDivider, formatFileSize } from './utils/format';
import { isTauriRuntime, resolveAssetUrl, syncDesktopUnreadCount } from './utils/runtime';
import { AuthView } from './components/AuthView';
import { DesktopTitlebar } from './components/DesktopTitlebar';
import { DevicesModal } from './components/DevicesModal';
import { GlobalSearchModal } from './components/GlobalSearchModal';
import { NavRail } from './components/NavRail';
import { PearlGlassDock } from './components/PearlGlassDock';
import { RtcCallModal, type OutgoingCallRequest } from './components/RtcCallModal';
import { SidebarRail } from './components/SidebarRail';
import { ContactsPanel } from './components/ContactsPanel';
import { MessageItem } from './components/MessageItem';
import { AgentStreamCard } from './components/AgentStreamCard';
import { ApprovalCard } from './components/ApprovalCard';
import { InspectorDrawer, type DrawerTab } from './components/InspectorDrawer';
import { GroupModal } from './components/GroupModal';
import { ReadDetailModal } from './components/ReadDetailModal';
import { ForwardModal } from './components/ForwardModal';
import { BundleViewerModal } from './components/BundleViewerModal';
import { ProfileModal } from './components/ProfileModal';
import { PresenceModal } from './components/PresenceModal';
import { StealthHeaderBanner } from './components/StealthHeaderBanner';
import { UserAvatar } from './components/UserAvatar';
import { VoiceRecorderButton } from './components/VoiceRecorderButton';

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

function ToastBridge() {
  const toast = useToast();
  useEffect(() => {
    registerToastBridge((text, type) => {
      toast({
        message: text,
        tone: type === 'info' ? 'neutral' : type,
        duration: 3500
      });
    });
    return () => registerToastBridge(null);
  }, [toast]);
  return null;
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
  const viewingBundle = useChatStore((s) => s.viewingBundle);
  const lightboxUrl = useChatStore((s) => s.lightboxUrl);
  const confirmDialog = useChatStore((s) => s.confirmDialog);
  const presenceSettings = useChatStore((s) => s.presenceSettings);
  const agentStreams = useChatStore((s) => s.agentStreams);
  const approvalCards = useChatStore((s) => s.approvalCards);
  const e2eeEnabledConvs = useChatStore((s) => s.e2eeEnabledConvs);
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
    }, 460);
    return () => window.clearTimeout(timer);
  }, [showInspector]);

  const [showGroupModal, setShowGroupModal] = useState(false);
  const [showForwardModal, setShowForwardModal] = useState(false);
  const [showDevicesModal, setShowDevicesModal] = useState(false);
  const [showGlobalSearchModal, setShowGlobalSearchModal] = useState(false);
  const [outgoingCall, setOutgoingCall] = useState<OutgoingCallRequest | null>(null);
  const clearOutgoingCall = useCallback(() => setOutgoingCall(null), []);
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
  const [nowMs, setNowMs] = useState(() => Date.now());

  const msgListRef = useRef<HTMLDivElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const dragDepthRef = useRef(0);
  const prevConvIdRef = useRef<string | null>(null);
  const draftRef = useRef(draft);
  draftRef.current = draft;
  const pendingFilesRef = useRef(pendingFiles);
  pendingFilesRef.current = pendingFiles;
  const prevMsgLenRef = useRef(0);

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

  // 定时刷新当前时间戳用于 2 分钟可撤回校验 & Ctrl+K / Esc 快捷键处理
  useEffect(() => {
    const timer = window.setInterval(() => setNowMs(Date.now()), 5000);
    const onKeyDown = (e: globalThis.KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        if (useChatStore.getState().token) {
          e.preventDefault();
          setShowGlobalSearchModal((open) => !open);
        }
        return;
      }
      if (e.key === 'Escape') {
        if (useChatStore.getState().lightboxUrl) setLightboxUrl(null);
        else if (mentionOpen) setMentionOpen(false);
        else if (useChatStore.getState().multiSelectMode) exitMultiSelect();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('keydown', onKeyDown);
      clearPendingFiles();
    };
  }, [clearPendingFiles, exitMultiSelect, mentionOpen, setLightboxUrl]);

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

  // 切换会话：保存旧草稿 -> 恢复新草稿 -> 自动聚焦输入框
  useEffect(() => {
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
    prevMsgLenRef.current = 0;

    requestAnimationFrame(() => {
      if (activeConvId) textareaRef.current?.focus();
    });
    scrollToBottom(false);
  }, [activeConvId, clearPendingFiles, getDraftStore, scrollToBottom, setDraftStore]);

  // 新消息到来自动滚到底部
  useEffect(() => {
    if (messages.length > prevMsgLenRef.current && atBottom) {
      scrollToBottom(prevMsgLenRef.current > 0);
    }
    prevMsgLenRef.current = messages.length;
  }, [messages.length, atBottom, scrollToBottom]);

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
    if (!el) return;
    const distFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    const nextAtBottom = distFromBottom < 72;
    setAtBottom(nextAtBottom);
    if (nextAtBottom) {
      setUnreadBelowCount(0);
    }
    if (el.scrollTop < 36 && hasMoreHistory && !loadingOlder) {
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
      const isImage = file.type.startsWith('image/');
      staged.push({
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        file,
        isImage,
        previewUrl: isImage ? URL.createObjectURL(file) : undefined
      });
    }
    if (staged.length > 0) {
      setPendingFiles((prev) => [...prev, ...staged]);
      requestAnimationFrame(() => textareaRef.current?.focus());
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
    e.preventDefault();
    dragDepthRef.current++;
    setDragActive(true);
  };
  const onDragLeave = (e: DragEvent) => {
    e.preventDefault();
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) setDragActive(false);
  };
  const onDragOver = (e: DragEvent) => e.preventDefault();
  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    dragDepthRef.current = 0;
    setDragActive(false);
    const files = e.dataTransfer?.files;
    if (files?.length) stageFilesForConfirm(Array.from(files));
  };

  const handleReply = useCallback(
    (msg: ChatMessage) => {
      setReplyTarget(msg);
      textareaRef.current?.focus();
    },
    [setReplyTarget]
  );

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

  const isDesktop = isTauriRuntime();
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
      {/* 保留动态流体背景，让 Liquid Glass 折射出柔美环境光 */}
      <div className="liquid-bg" aria-hidden="true">
        <div className="blob b1" />
        <div className="blob b2" />
        <div className="blob b3" />
        <div className="blob b4" />
        <div className="grain" />
      </div>

      {/* 桌面客户端原生液态玻璃无边框标题栏 */}
      <DesktopTitlebar
        loggedIn={Boolean(token && currentUser)}
        onOpenGlobalSearch={() => setShowGlobalSearchModal(true)}
      />

      {!token || !currentUser ? (
        <div className={isDesktop ? 'desktop-auth-offset' : undefined}>
          <AuthView />
        </div>
      ) : (
        <div
          className={`workbench${navTab === 'chats' && Boolean(activeConvId) ? ' mobile-in-chat' : ''}${
            isDesktop ? ' has-desktop-titlebar' : ''
          }`}
        >
          <NavRail onOpenDevicesModal={() => setShowDevicesModal(true)} />
          {navTab === 'chats' ? (
            <SidebarRail
              onOpenGroupModal={() => setShowGroupModal(true)}
              onOpenGlobalSearch={() => setShowGlobalSearchModal(true)}
            />
          ) : (
            <ContactsPanel />
          )}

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
                  <div>释放文件加入待发送区</div>
                  <Text variant="footnote" tone="secondary" style={{ margin: 0 }}>
                    支持图片、音频、视频与大文档（最大 100MB 分片上传，按 Enter 发送）
                  </Text>
                </div>
              </div>
            ) : null}

            {/* 顶栏 */}
            {activeConversation ? (
              <>
                <header className="chat-header">
                  <div className="header-left">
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
                          <Tooltip
                            content={
                              isE2eeActive
                                ? `私密端到端加密已开启${activePeerE2eeKey?.fingerprint ? ` · 对方指纹 ${activePeerE2eeKey.fingerprint.slice(0, 14)}` : ''}（点击关闭）`
                                : '开启单聊端到端私密加密（服务端与 AI 不可见）'
                            }
                          >
                            <button
                              type="button"
                              data-dock-item
                              data-active={isE2eeActive ? 'true' : undefined}
                              className={`pearl-dock-icon-btn${isE2eeActive ? ' e2ee-active-btn' : ''}`}
                              aria-label={isE2eeActive ? '关闭端到端加密' : '开启端到端加密'}
                              onClick={() => void toggleConvE2ee(activeConversation.id, activeConversation.peerUserId!)}
                            >
                              {isE2eeActive ? <Lock size={15} /> : <LockOpen size={15} />}
                            </button>
                          </Tooltip>
                          <Tooltip content="发起 1v1 语音通话">
                            <button
                              type="button"
                              data-dock-item
                              className="pearl-dock-icon-btn"
                              aria-label="发起语音通话"
                              onClick={() =>
                                setOutgoingCall({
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
                          <Tooltip content="发起 1v1 视频通话 / 共享屏幕">
                            <button
                              type="button"
                              data-dock-item
                              className="pearl-dock-icon-btn"
                              aria-label="发起视频通话"
                              onClick={() =>
                                setOutgoingCall({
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
                <Divider />
              </>
            ) : null}

            {/* 飞书式群置顶公告栏 */}
            {activeConversation && latestPin ? (
              <>
                <div className="pin-banner">
                  <button type="button" className="pin-main" onClick={() => void jumpToSeq(latestPin.seq)}>
                    <Pin size={13} style={{ color: 'var(--accent)', flexShrink: 0 }} />
                    <GlassBadge tone="accent">置顶</GlassBadge>
                    <strong style={{ flexShrink: 0, fontSize: 12 }}>{latestPin.senderNickname}:</strong>
                    <span className="pin-text">{latestPin.preview}</span>
                  </button>

                  <div className="pin-actions">
                    {activePins.length > 1 ? (
                      <GlassPopover
                        open={pinsOpen}
                        onOpenChange={setPinsOpen}
                        title={`全部 ${activePins.length} 条置顶消息`}
                        align="end"
                        placement="below"
                        refraction={22}
                        className="crystal-popover"
                        trigger={
                          <GlassButton variant="glass" refraction={16} className="floating-crystal-pill" controlSize="small">
                            全部 {activePins.length} 条
                          </GlassButton>
                        }
                      >
                        <List variant="insetGrouped" className="glass-options-list">
                          <ListSection>
                            {activePins.map((p) => (
                              <ListRow
                                key={p.msgId}
                                label={p.senderNickname}
                                secondaryLabel={p.preview}
                                onSelect={() => void jumpToSeq(p.seq)}
                                accessory={
                                  <GlassIconButton
                                    aria-label="取消置顶"
                                    variant="plain"
                                    controlSize="small"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      void unpinMessage(p.msgId);
                                    }}
                                  >
                                    <X size={13} />
                                  </GlassIconButton>
                                }
                              />
                            ))}
                          </ListSection>
                        </List>
                      </GlassPopover>
                    ) : null}

                    <Tooltip content="取消置顶">
                      <GlassIconButton
                        aria-label="取消置顶"
                        variant="glass"
                        refraction={16}
                        className="floating-crystal-pill"
                        controlSize="small"
                        onClick={() => void unpinMessage(latestPin.msgId)}
                      >
                        <X size={13} />
                      </GlassIconButton>
                    </Tooltip>
                  </div>
                </div>
                <Divider />
              </>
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

                {/* 消息滚动区（消息可平滑滑入底部悬浮液态玻璃工具条与输入胶囊下方，产生实时折射） */}
                <div className={`msg-area-wrap${replyTarget || pendingFiles.length > 0 ? ' has-extra-dock' : ''}`}>
                  <ScrollEdge targetRef={msgListRef} edge="top" variant="soft" height={28} />
                  <ScrollEdge targetRef={msgListRef} edge="bottom" variant="soft" height={42} />
                  <div
                    key={activeConversation.id}
                    ref={msgListRef}
                    className="msg-scroll chat-thread-enter"
                    onScroll={() => void handleScroll()}
                  >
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

                    {messages.map((msg, idx) => (
                      <div key={msg.clientMsgId || msg.id || `${msg.seq}-${idx}`}>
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
                          onReact={(id, emo) => void toggleReaction(id, emo)}
                          onCopy={(m) => void copyMessageContent(m)}
                          onPin={(id) => void pinMessage(id)}
                          onEnterMultiSelect={enterMultiSelect}
                          onRecall={(id) => void recallMessage(id)}
                          onToggleSelect={toggleSelectMsg}
                          onOpenReadDetail={setReadDetailMsg}
                          onOpenBundle={setViewingBundle}
                          onOpenProfile={(uid) => void openProfile(uid)}
                          onJumpToMsgId={(mid) => void jumpToMsgId(mid)}
                          onPreviewImage={setLightboxUrl}
                          onCopiedToast={(t) => pushToast(t)}
                          onRetryOutbox={(cid) => void retryOutboxMessage(cid)}
                          onRedialCall={
                            activeConversation.type === 1 && activeConversation.peerUserId
                              ? (callType) =>
                                  setOutgoingCall({
                                    conversationId: activeConversation.id,
                                    peerUserId: activeConversation.peerUserId!,
                                    peerNickname: activeConversation.title,
                                    peerAvatar: activeConversation.peerAvatar || undefined,
                                    callType
                                  })
                              : undefined
                          }
                        />
                      </div>
                    ))}

                    {activeStreamsList.map((stream) => (
                      <AgentStreamCard key={stream.taskId} stream={stream} onCancel={cancelAgentTask} />
                    ))}

                    {activeApprovalCards.map((card) => (
                      <ApprovalCard key={card.approvalId} card={card} onDecide={submitApproval} />
                    ))}
                  </div>

                  {!atBottom && unreadBelowCount > 0 ? (
                    <div className="jump-bottom-wrap">
                      <GlassButton
                        variant="glassProminent"
                        chroma
                        refraction={18}
                        controlSize="small"
                        icon={<ArrowDown size={14} />}
                        onClick={() => scrollToBottom(true)}
                      >
                        {unreadBelowCount} 条新消息
                      </GlassButton>
                    </div>
                  ) : null}

                  {/* 底部悬浮液态玻璃层：多选悬浮胶囊 或 悬浮工具胶囊 + 悬浮输入胶囊 */}
                  {multiSelectMode ? (
                    <footer className="floating-dock-layer">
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
                    <footer className="floating-dock-layer composer-area">
                      {/* @某人 联想浮层 */}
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

                      {/* 引用条（悬浮磨砂条） */}
                      {replyTarget ? (
                        <GlassSurface size="small" radius={16} refraction={16} className="reply-bar">
                          <div className="reply-preview">
                            <strong>回复 {replyTarget.senderNickname}：</strong>
                            <span>{replyTarget.msgType === 'IMAGE' ? '[图片]' : replyTarget.content}</span>
                          </div>
                          <GlassIconButton
                            aria-label="取消引用"
                            variant="plain"
                            controlSize="small"
                            onClick={() => setReplyTarget(null)}
                          >
                            <X size={13} />
                          </GlassIconButton>
                        </GlassSurface>
                      ) : null}

                      {/* 待发贴图 / 文件预览托盘 */}
                      {pendingFiles.length > 0 ? (
                        <GlassSurface size="small" radius={18} refraction={16} className="staged-tray">
                          {pendingFiles.map((item) => (
                            <div key={item.id} className="staged-card">
                              {item.isImage && item.previewUrl ? (
                                <img src={item.previewUrl} alt={item.file.name} className="staged-thumb" />
                              ) : (
                                <div className="staged-file-ic">
                                  <FileText size={18} />
                                </div>
                              )}
                              <div className="staged-info">
                                <div className="staged-name">{item.file.name}</div>
                                <small className="tabular">{formatFileSize(item.file.size)}</small>
                              </div>
                              <span className="staged-rm">
                                <GlassIconButton
                                  aria-label="移除附件"
                                  variant="plain"
                                  controlSize="small"
                                  onClick={() => removePendingFile(item.id)}
                                >
                                  <X size={12} />
                                </GlassIconButton>
                              </span>
                            </div>
                          ))}
                          <span style={{ marginLeft: 'auto', display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 11.5, color: 'var(--ink-muted)' }}>
                            <span>按</span>
                            <Kbd keys="Enter" />
                            <span>确认发送</span>
                          </span>
                        </GlassSurface>
                      ) : null}

                      {/* 大文件分片上传实时进度条 */}
                      {uploadProgress ? (
                        <GlassSurface size="small" radius={14} refraction={16} className="upload-progress-bar">
                          <div className="upload-progress-meta">
                            <span>正在上传：{uploadProgress.fileName}</span>
                            <strong className="tabular">{uploadProgress.percent}%</strong>
                          </div>
                          <div className="upload-progress-track">
                            <div
                              className="upload-progress-fill"
                              style={{ width: `${Math.max(4, Math.min(100, uploadProgress.percent))}%` }}
                            />
                          </div>
                        </GlassSurface>
                      ) : null}

                      {/* 图二同款升级：通透液态玻璃悬浮工具胶囊 + 可拖拽滑动光学折射透镜 */}
                      <div className="composer-toolbar">
                        <div className="toolbar-left">
                          <PearlGlassDock
                            refraction={24}
                            lensRefraction={34}
                            className="composer-dock-pill"
                            syncKey={`${emojiOpen}-${aiMenuOpen}`}
                            aria-label="快捷输入工具"
                          >
                            <GlassPopover
                              open={emojiOpen}
                              onOpenChange={setEmojiOpen}
                              title="常用表情"
                              align="start"
                              placement="above"
                              refraction={22}
                              className="crystal-popover"
                              trigger={
                                <button
                                  type="button"
                                  data-dock-item
                                  data-active={emojiOpen ? 'true' : undefined}
                                  className="pearl-dock-item"
                                  aria-label="选择表情"
                                  aria-pressed={emojiOpen}
                                >
                                  <Smile size={16} />
                                  <span>表情</span>
                                </button>
                              }
                            >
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
                            </GlassPopover>

                            <Tooltip content="发送图片、视频或大文档（最大 100MB，支持 Ctrl+V 粘贴与拖拽）">
                              <button
                                type="button"
                                data-dock-item
                                className="pearl-dock-item"
                                aria-label="发送图片或文件"
                                onClick={() => fileInputRef.current?.click()}
                              >
                                <Paperclip size={16} />
                                <span>附件</span>
                              </button>
                            </Tooltip>

                            <VoiceRecorderButton
                              disabled={!activeConversation}
                              onSendAudio={sendAudioMessage}
                              onError={(msg) => pushToast(msg, 'error')}
                            />

                            <GlassMenu
                              open={aiMenuOpen}
                              onOpenChange={setAiMenuOpen}
                              aria-label="AI 助手快捷功能"
                              align="start"
                              placement="above"
                              refraction={22}
                              items={aiQuickMenuItems}
                              trigger={
                                <button
                                  type="button"
                                  data-dock-item
                                  data-default-lens="true"
                                  data-active={aiMenuOpen ? 'true' : undefined}
                                  className="pearl-dock-item pearl-dock-ai"
                                  aria-label="AI 助手"
                                  aria-expanded={aiMenuOpen}
                                >
                                  <Sparkles size={15} />
                                  <span>AI 助手</span>
                                  <ChevronDown size={13} className={`dock-chevron${aiMenuOpen ? ' is-open' : ''}`} />
                                </button>
                              }
                            />
                          </PearlGlassDock>

                          <input ref={fileInputRef} type="file" multiple hidden onChange={handleFileChange} />
                        </div>

                        {demoMode ? (
                          <div className="toolbar-demo">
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
                      </div>

                      {/* 底部悬浮一体式通透液态玻璃输入胶囊 + 色散发送主按钮 */}
                      <GlassSurface
                        size="large"
                        material="clear"
                        radius={28}
                        refraction={24}
                        className="floating-composer-pill crystal-glass-shell"
                      >
                        <div className="composer-box">
                          <div className="composer-field">
                            <TextField
                              ref={textareaRef}
                              multiline
                              rows="auto"
                              label="消息输入框"
                              labelHidden
                              placeholder={
                                isE2eeActive
                                  ? '🔒 端到端私密加密已开启（仅双方设备可解密，服务端与 AI 不可见）'
                                  : '发送消息（Enter 发送，Shift+Enter 换行，输入 @ 提醒成员）'
                              }
                              value={draft}
                              onChange={handleComposerChange}
                              onKeyDown={handleComposerKeyDown}
                              onPaste={handlePaste}
                            />
                          </div>
                          <GlassButton
                            variant="glassProminent"
                            chroma
                            refraction={18}
                            icon={<Send size={15} />}
                            disabled={!canSendComposer}
                            onClick={() => void handleSend(false)}
                          >
                            发送
                          </GlassButton>
                        </div>
                      </GlassSurface>
                    </footer>
                  )}
                </div>
              </>
            )}
          </MaterialView>

          {/* 右侧抽屉（保留最新液态玻璃内容，弹出与关闭动效 1:1 还原 v2.3 drawer 过渡） */}
          {inspectorMounted ? (
            <div className={`inspector-drawer-shell${inspectorVisible ? ' is-open' : ''}`}>
              <InspectorDrawer
                requestedTab={inspectorTabReq}
                requestNonce={inspectorReqNonce}
                onJumpToSeq={(seq) => void jumpToSeq(seq)}
                onOpenGroupModal={() => setShowGroupModal(true)}
                onEnterMultiSelect={() => enterMultiSelect()}
                onClose={() => setShowInspector(false)}
              />
            </div>
          ) : null}
        </div>
      )}

      {/* 全部业务弹窗（统一复用 GlassDialog） */}
      <GroupModal open={showGroupModal} onClose={() => setShowGroupModal(false)} />
      <ProfileModal profile={viewingProfile} onClose={() => setViewingProfile(null)} />
      <PresenceModal open={showPresenceModal} onClose={() => setShowPresenceModal(false)} />
      <DevicesModal open={showDevicesModal} onClose={() => setShowDevicesModal(false)} />
      <GlobalSearchModal
        open={showGlobalSearchModal}
        onClose={() => setShowGlobalSearchModal(false)}
        onJumpToConversationSeq={(cid, seq) => void handleJumpToConversationSeq(cid, seq)}
      />
      <ReadDetailModal message={readDetailMsg} members={activeMembers} onClose={() => setReadDetailMsg(null)} />
      <ForwardModal open={showForwardModal} onClose={() => setShowForwardModal(false)} />
      <BundleViewerModal bundle={viewingBundle} onClose={() => setViewingBundle(null)} />
      <RtcCallModal outgoingRequest={outgoingCall} onClearOutgoing={clearOutgoingCall} />

      {/* 全局二次确认弹窗（替代浏览器原生 window.confirm，使用 Liquid Glass GlassAlert） */}
      <GlassAlert
        open={Boolean(confirmDialog)}
        onOpenChange={(next) => {
          if (!next) resolveConfirm(false);
        }}
        title={confirmDialog?.title || ''}
        message={confirmDialog?.message}
        actions={[
          {
            key: 'cancel',
            label: confirmDialog?.cancelLabel || '取消',
            role: 'cancel',
            onSelect: () => resolveConfirm(false)
          },
          {
            key: 'confirm',
            label: confirmDialog?.confirmLabel || '确定',
            role: confirmDialog?.destructive ? 'destructive' : 'default',
            onSelect: () => resolveConfirm(true)
          }
        ]}
      />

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
      renderer="auto"
      enableSvgAuto
      quality="high"
      platform="auto"
      strings={ZH_GLASS_STRINGS}
    >
      <BackdropToneProvider tone={theme}>
        <ToastProvider limit={3}>
          <ToastBridge />
          <WorkbenchShell />
        </ToastProvider>
      </BackdropToneProvider>
    </GlassProvider>
  );
}
