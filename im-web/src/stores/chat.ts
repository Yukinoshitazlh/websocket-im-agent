import { create } from 'zustand';
import type {
  AgentMetrics,
  AgentStreamState,
  ApprovalCardState,
  AuthConfig,
  AuthResponse,
  CaptchaResp,
  ChatMessage,
  Conversation,
  ConversationMember,
  DeviceSessionItem,
  E2eeKeyInfo,
  FileMeta,
  ForwardBundleMeta,
  FriendRequestItem,
  GlobalSearchResult,
  GroupJoinRequestItem,
  InviteMembersResult,
  OutboxItem,
  PinnedMessage,
  PresenceMode,
  PresenceSettings,
  ReactionGroup,
  RtcSignalPayload,
  SendEmailCodeResp,
  UserLlmConfig,
  UserProfile,
  WsPacket,
  WsTicketResp
} from '../types/im';
import {
  apiRequest,
  setRefreshTokenHandler,
  setUnauthorizedHandler,
  uploadFileWithInstantCheck
} from '../utils/api';
import type { ToastOptions, ToastTone } from '../utils/userFeedback';
import {
  cacheConversationMessages,
  clearCachedMessages,
  loadCachedMessages,
  loadUserOutbox,
  removeOutboxItem,
  saveOutboxItem
} from '../utils/db';
import {
  clearE2eeRuntimeCaches,
  decryptE2eeMessage,
  encryptE2eeMessage,
  ensureAndPublishMyE2eeKey,
  fetchPeerE2eeKey,
  isWebCryptoE2eeSupported
} from '../utils/e2ee';
import {
  isDesktopNotificationSupported,
  requestDesktopNotificationPermission,
  showDesktopNotification
} from '../utils/notification';
import {
  clearSecureRefreshToken,
  clearStoredAuthSession,
  closeDesktopWindow,
  emitDesktopEvent,
  getConfiguredCustomWsUrl,
  getConfiguredServerBaseUrl,
  getOrCreateDeviceIdentity,
  getPopoutConversationIdFromUrl,
  isRtcWindowFromUrl,
  isLocalDevTarget,
  isTauriRuntime,
  listenDesktopEvent,
  loadSecureRefreshToken,
  persistAuthToken,
  persistAuthUserRaw,
  persistSecureRefreshToken,
  readLastLoginProfile,
  readStoredToken,
  readStoredUserRaw,
  resolveApiUrl,
  resolveDefaultWsUrl,
  saveLastLoginProfile,
  saveServerEndpoints,
  syncDesktopUnreadCount
} from '../utils/runtime';
import { playMessageChime } from '../utils/sound';
import { syncWebPushSubscription } from '../utils/webpush';

let lastContactsLoadedAt = 0;
let inflightContactsLoad: Promise<void> | null = null;
let sessionEpoch = 0;
let missedPongs = 0;
const terminatedAgentTasks = new Map<string, number>();
const cancelAgentTimers = new Map<string, number>();

function markAgentTaskTerminated(taskId: string) {
  const now = Date.now();
  terminatedAgentTasks.set(taskId, now);
  const timer = cancelAgentTimers.get(taskId);
  if (timer !== undefined) {
    window.clearTimeout(timer);
    cancelAgentTimers.delete(taskId);
  }
  if (terminatedAgentTasks.size > 64) {
    for (const [k, ts] of terminatedAgentTasks.entries()) {
      if (now - ts > 5 * 60_000) {
        terminatedAgentTasks.delete(k);
      }
    }
  }
}

function drainPendingStreamChunks(state: AgentStreamState): string {
  let text = state.text || '';
  const pending = state.pendingChunks;
  if (pending) {
    const seqs = Object.keys(pending)
      .map((k) => Number(k))
      .filter((n) => Number.isFinite(n))
      .sort((a, b) => a - b);
    for (const seq of seqs) {
      text += pending[seq] || '';
    }
  }
  return text;
}

export interface UnreadDigestState {
  conversationId: string;
  afterSeq: number;
  count: number;
}

export interface ConfirmDialogRequest {
  title: string;
  message: string;
  confirmLabel?: string;
  cancelLabel?: string;
  destructive?: boolean;
}

export interface UploadProgressState {
  fileName: string;
  percent: number;
}

type ToastToneType = ToastTone;
type ToastBridgeFn = (text: string, type: ToastToneType, options?: ToastOptions) => void;
type RtcSignalListener = (signal: RtcSignalPayload) => void;

let toastBridge: ToastBridgeFn | null = null;
const queuedToasts: Array<{ text: string; type: ToastToneType; options?: ToastOptions }> = [];
const rtcSignalListeners = new Set<RtcSignalListener>();

export function registerRtcSignalListener(fn: RtcSignalListener): () => void {
  rtcSignalListeners.add(fn);
  return () => rtcSignalListeners.delete(fn);
}

export function registerToastBridge(fn: ToastBridgeFn | null) {
  toastBridge = fn;
  if (fn && queuedToasts.length > 0) {
    while (queuedToasts.length > 0) {
      const next = queuedToasts.shift();
      if (next) fn(next.text, next.type, next.options);
    }
  }
}

let confirmResolver: ((ok: boolean) => void) | null = null;

function formatWsLabel(url: string): string {
  if (url.includes('9002')) return 'gateway-2 :9002';
  if (url.includes('9001')) return 'gateway-1 :9001';
  return '云端安全网关';
}

function safeJsonParse<T>(raw: string | null, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

// Non-reactive runtime handles (timers, socket, ephemeral counters)
let ws: WebSocket | null = null;
let wsConnectNonce = 0;
let wsConnecting = false;
let heartbeatTimer: number | null = null;
let reconnectTimer: number | null = null;
let typingClearTimer: number | null = null;
let highlightTimer: number | null = null;
let lastPingSentAt = 0;
let lastTypingSentAt = 0;
let reconnectAttempt = 0;
let hasConnectedOnce = false;
let changingPassword = false;
let hiddenUnreadCount = 0;

function clearRuntimeTimers() {
  if (heartbeatTimer) window.clearInterval(heartbeatTimer);
  if (reconnectTimer) window.clearTimeout(reconnectTimer);
  if (typingClearTimer) window.clearTimeout(typingClearTimer);
  if (highlightTimer) window.clearTimeout(highlightTimer);
  heartbeatTimer = null;
  reconnectTimer = null;
  typingClearTimer = null;
  highlightTimer = null;
}

function updateDocumentTitle() {
  if (typeof document === 'undefined') return;
  if (!document.hidden) {
    hiddenUnreadCount = 0;
  }
  document.title =
    hiddenUnreadCount > 0
      ? `(${hiddenUnreadCount}) 新消息 - 脉信`
      : '脉信 PulseIM — 即时通信与 AI 协同工作台';
}

function sortMessages(list: ChatMessage[]): ChatMessage[] {
  return [...list].sort((a, b) => {
    if (a.seq > 0 && b.seq > 0) return a.seq - b.seq;
    return a.createdAt - b.createdAt;
  });
}

function extractImageThumbFromMessage(msg?: ChatMessage | null): string | null {
  if (!msg || msg.status === 2 || msg.msgType !== 'IMAGE') return null;
  if (msg.extra) {
    try {
      const parsed = JSON.parse(msg.extra);
      const url = (parsed?.thumbnailUrl || parsed?.url || '').trim();
      if (url) return url;
    } catch {
      // ignore invalid extra
    }
  }
  const content = (msg.content || '').trim();
  return content && content !== '[图片]' ? content : null;
}

function enrichReplyThumbnails(list: ChatMessage[]): ChatMessage[] {
  if (!list.length) return list;
  const byId = new Map<string, ChatMessage>();
  for (const m of list) {
    if (m.id) byId.set(String(m.id), m);
  }
  let changed = false;
  const next = list.map((m) => {
    if (!m.replyToMsgId || m.replyToThumbnailUrl || m.replyToContent === '已撤回一条消息') {
      return m;
    }
    const target = byId.get(String(m.replyToMsgId));
    const thumb = extractImageThumbFromMessage(target);
    if (!thumb) return m;
    changed = true;
    return {
      ...m,
      replyToMsgType: m.replyToMsgType || target?.msgType || 'IMAGE',
      replyToThumbnailUrl: thumb
    };
  });
  return changed ? next : list;
}

function mergeMessageIntoList(list: ChatMessage[], msg: ChatMessage): { next: ChatMessage[]; added: boolean } {
  const preserveReplyThumb = (prev: ChatMessage, incoming: ChatMessage): ChatMessage => {
    const merged: ChatMessage = { ...prev, ...incoming, localStatus: incoming.localStatus || 'sent' };
    if (
      !incoming.replyToThumbnailUrl &&
      prev.replyToThumbnailUrl &&
      incoming.replyToContent !== '已撤回一条消息'
    ) {
      merged.replyToThumbnailUrl = prev.replyToThumbnailUrl;
      merged.replyToMsgType = incoming.replyToMsgType || prev.replyToMsgType;
    }
    return merged;
  };
  if (msg.clientMsgId) {
    const idx = list.findIndex((m) => m.clientMsgId === msg.clientMsgId);
    if (idx >= 0) {
      const next = [...list];
      next[idx] = preserveReplyThumb(next[idx], msg);
      return { next: sortMessages(next), added: false };
    }
  }
  if (msg.seq > 0) {
    const idx = list.findIndex((m) => m.seq === msg.seq);
    if (idx >= 0) {
      const next = [...list];
      next[idx] = preserveReplyThumb(next[idx], msg);
      return { next: sortMessages(next), added: false };
    }
  }
  return { next: sortMessages([...list, msg]), added: true };
}

interface MemoryThreadEntry {
  messages: ChatMessage[];
  hasMoreHistory: boolean;
  pins?: PinnedMessage[];
  members?: ConversationMember[];
}

const MAX_MEMORY_THREAD_CACHE = 4;
const MAX_CACHED_MESSAGES_PER_THREAD = 50;
const MAX_LIVE_MESSAGES_SOFT = 180;
const MAX_LIVE_MESSAGES_KEEP = 130;
const MAX_POPOUT_MESSAGES = 80;
const BACKGROUND_MEMORY_TRIM_DELAY_MS = 60_000;
const memoryThreadCache = new Map<string, MemoryThreadEntry>();
const pendingReadWatermarks = new Map<string, Map<string, number>>();
let backgroundTrimTimer: number | null = null;
let popoutReadRefreshTimer: number | null = null;

function recordReadWatermark(convId: string, userId: string, lastReadSeq: number) {
  const seq = Number(lastReadSeq || 0);
  if (!convId || !userId || seq <= 0) return;
  let byUser = pendingReadWatermarks.get(convId);
  if (!byUser) {
    byUser = new Map<string, number>();
    pendingReadWatermarks.set(convId, byUser);
  }
  const prev = byUser.get(userId) || 0;
  if (seq > prev) {
    byUser.set(userId, seq);
  }
}

function applyReadReceiptToMembers(
  members: ConversationMember[],
  userId: string,
  lastReadSeq: number
): ConversationMember[] {
  const nextSeq = Number(lastReadSeq || 0);
  let changed = false;
  const updated = members.map((m) => {
    if (String(m.userId) !== String(userId)) return m;
    const mergedSeq = Math.max(m.lastReadSeq || 0, nextSeq);
    if (mergedSeq === (m.lastReadSeq || 0) && m.online) return m;
    changed = true;
    return { ...m, lastReadSeq: mergedSeq, online: true };
  });
  return changed ? updated : members;
}

function mergeMembersMonotonic(
  convId: string,
  prevMembers: ConversationMember[] | undefined,
  incoming: ConversationMember[]
): ConversationMember[] {
  const prevByUser = new Map<string, number>();
  if (prevMembers) {
    for (const m of prevMembers) {
      prevByUser.set(String(m.userId), m.lastReadSeq || 0);
    }
  }
  const watermarks = pendingReadWatermarks.get(convId);
  return incoming.map((m) => {
    const uid = String(m.userId);
    const mergedSeq = Math.max(
      m.lastReadSeq || 0,
      prevByUser.get(uid) || 0,
      watermarks?.get(uid) || 0
    );
    return mergedSeq === (m.lastReadSeq || 0) ? m : { ...m, lastReadSeq: mergedSeq };
  });
}

function applyReactionToMessageList(
  list: ChatMessage[],
  data: { msgId: string; userId: string; nickname: string; emoji: string; added: boolean },
  myId: string
): ChatMessage[] {
  const isMe = String(data.userId) === myId;
  let changed = false;
  const next = list.map((m) => {
    if (String(m.id) !== String(data.msgId)) return m;
    changed = true;
    const currentReactions = m.reactions ? [...m.reactions] : [];
    const groupIdx = currentReactions.findIndex((g) => g.emoji === data.emoji);
    if (data.added) {
      if (groupIdx < 0) {
        currentReactions.push({
          emoji: data.emoji,
          count: 1,
          reactedByMe: isMe,
          users: [data.nickname]
        });
      } else {
        const g = currentReactions[groupIdx];
        const users = g.users.includes(data.nickname) ? g.users : [...g.users, data.nickname];
        currentReactions[groupIdx] = {
          ...g,
          users,
          count: users.length,
          reactedByMe: isMe ? true : g.reactedByMe
        };
      }
    } else if (groupIdx >= 0) {
      const g = currentReactions[groupIdx];
      const users = g.users.filter((u) => u !== data.nickname);
      if (users.length <= 0) {
        currentReactions.splice(groupIdx, 1);
      } else {
        currentReactions[groupIdx] = {
          ...g,
          users,
          count: users.length,
          reactedByMe: isMe ? false : g.reactedByMe
        };
      }
    }
    return { ...m, reactions: currentReactions };
  });
  return changed ? next : list;
}

function pruneBackgroundMemory() {
  const cur = useChatStore.getState();
  for (const key of Array.from(memoryThreadCache.keys())) {
    if (key !== cur.activeConvId) {
      memoryThreadCache.delete(key);
    }
  }
  const now = Date.now();
  for (const [taskId, ts] of terminatedAgentTasks.entries()) {
    if (now - ts > 10 * 60_000) {
      terminatedAgentTasks.delete(taskId);
    }
  }

  let streamsChanged = false;
  const nextStreams: Record<string, AgentStreamState> = {};
  for (const [taskId, st] of Object.entries(cur.agentStreams)) {
    const isTerminal = st.stage === 'done' || st.stage === 'aborted' || st.stage === 'error';
    if (isTerminal && now - st.createdAt > 2 * 60_000) {
      streamsChanged = true;
      continue;
    }
    nextStreams[taskId] = st;
  }

  const trimMessages = cur.messages.length > MAX_CACHED_MESSAGES_PER_THREAD;
  if (trimMessages || streamsChanged) {
    useChatStore.setState({
      ...(trimMessages
        ? {
            messages: cur.messages.slice(-MAX_CACHED_MESSAGES_PER_THREAD),
            hasMoreHistory: true
          }
        : {}),
      ...(streamsChanged ? { agentStreams: nextStreams } : {})
    });
  }
}

function trimLiveMessageList(list: ChatMessage[]): { list: ChatMessage[]; trimmed: boolean } {
  if (list.length <= MAX_LIVE_MESSAGES_SOFT) {
    return { list, trimmed: false };
  }
  return { list: list.slice(-MAX_LIVE_MESSAGES_KEEP), trimmed: true };
}

function writeMemoryThreadCache(convId: string, patch: Partial<MemoryThreadEntry>) {
  if (!convId) return;
  const prev = memoryThreadCache.get(convId);
  const rawMsgs = patch.messages ?? prev?.messages ?? [];
  const trimmed = rawMsgs.length > MAX_CACHED_MESSAGES_PER_THREAD;
  const boundedMsgs = trimmed ? rawMsgs.slice(-MAX_CACHED_MESSAGES_PER_THREAD) : rawMsgs;
  memoryThreadCache.delete(convId);
  memoryThreadCache.set(convId, {
    messages: boundedMsgs,
    hasMoreHistory: trimmed ? true : (patch.hasMoreHistory ?? prev?.hasMoreHistory ?? true),
    pins: patch.pins !== undefined ? patch.pins : prev?.pins,
    members: patch.members !== undefined ? patch.members : prev?.members
  });
  while (memoryThreadCache.size > MAX_MEMORY_THREAD_CACHE) {
    const oldestKey = memoryThreadCache.keys().next().value;
    if (!oldestKey) break;
    memoryThreadCache.delete(oldestKey);
  }
}

function areMessageListsEquivalent(a: ChatMessage[], b: ChatMessage[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const x = a[i];
    const y = b[i];
    if (
      x.id !== y.id ||
      x.clientMsgId !== y.clientMsgId ||
      x.seq !== y.seq ||
      x.status !== y.status ||
      x.content !== y.content ||
      x.extra !== y.extra ||
      x.localStatus !== y.localStatus ||
      (x.reactions?.length || 0) !== (y.reactions?.length || 0)
    ) {
      return false;
    }
    if (x.reactions && y.reactions) {
      for (let j = 0; j < x.reactions.length; j++) {
        if (
          x.reactions[j].emoji !== y.reactions[j].emoji ||
          x.reactions[j].count !== y.reactions[j].count ||
          x.reactions[j].reactedByMe !== y.reactions[j].reactedByMe
        ) {
          return false;
        }
      }
    }
  }
  return true;
}

function arePinsEquivalent(a: PinnedMessage[], b: PinnedMessage[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i].msgId !== b[i].msgId || a[i].seq !== b[i].seq || a[i].preview !== b[i].preview) {
      return false;
    }
  }
  return true;
}

function areMembersEquivalent(a: ConversationMember[], b: ConversationMember[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (
      a[i].userId !== b[i].userId ||
      a[i].online !== b[i].online ||
      a[i].role !== b[i].role ||
      a[i].lastReadSeq !== b[i].lastReadSeq ||
      a[i].groupNickname !== b[i].groupNickname ||
      a[i].nickname !== b[i].nickname
    ) {
      return false;
    }
  }
  return true;
}

export interface ChatStoreState {
  token: string;
  currentUser: UserProfile | null;
  serverBaseUrl: string;
  customWsUrl: string;
  wsUrl: string;
  authConfig: AuthConfig;
  theme: 'light' | 'dark';
  demoMode: boolean;
  soundEnabled: boolean;
  hoverActionsEnabled: boolean;
  desktopNotifyEnabled: boolean;
  navTab: 'chats' | 'contacts';
  friends: UserProfile[];
  blockedUsers: UserProfile[];
  friendRequests: FriendRequestItem[];
  userLlmConfig: UserLlmConfig | null;
  presenceSettings: PresenceSettings;
  showPresenceModal: boolean;
  viewingProfile: UserProfile | null;

  wsState: 'disconnected' | 'connecting' | 'connected';
  wsStatusText: string;
  wsRttMs: number | null;
  manualOffline: boolean;
  authNotice: string;

  conversations: Conversation[];
  activeConvId: string | null;
  activeMembers: ConversationMember[];
  activePins: PinnedMessage[];
  activeJoinRequests: GroupJoinRequestItem[];
  messages: ChatMessage[];
  messagesConvId: string | null;
  messagesLoading: boolean;
  hasMoreHistory: boolean;
  loadingOlder: boolean;
  popoutMessagesByConv: Record<string, ChatMessage[]>;
  popoutMembersByConv: Record<string, ConversationMember[]>;
  popoutHasMoreByConv: Record<string, boolean>;
  openPopoutConvIds: string[];

  drafts: Record<string, string>;
  replyTarget: ChatMessage | null;
  typingHint: string;
  agentStreams: Record<string, AgentStreamState>;
  approvalCards: ApprovalCardState[];
  metrics: AgentMetrics | null;
  searchResults: ChatMessage[];
  searchLoading: boolean;

  unreadDigestBanner: UnreadDigestState | null;
  unreadStartSeq: number | null;
  mentionJumpSeq: number | null;
  highlightedSeq: number | null;
  multiSelectMode: boolean;
  selectedMsgIds: string[];
  viewingBundle: ForwardBundleMeta | null;
  readDetailMsg: ChatMessage | null;
  summarizing: boolean;

  syncNotice: string;
  unreadBelowCount: number;
  lightboxUrl: string | null;
  confirmDialog: ConfirmDialogRequest | null;
  devices: DeviceSessionItem[];
  e2eeEnabledConvs: Record<string, boolean>;
  myE2eeFingerprint: string;
  peerE2eeKeys: Record<string, E2eeKeyInfo | null>;
  globalSearchResult: GlobalSearchResult | null;
  globalSearchLoading: boolean;
  uploadProgress: UploadProgressState | null;

  // Setters
  setActiveConvId: (id: string | null) => void;
  setUnreadStartSeq: (seq: number | null) => void;
  setMentionJumpSeq: (seq: number | null) => void;
  setUnreadBelowCount: (count: number) => void;
  setUnreadDigestBanner: (banner: UnreadDigestState | null) => void;
  setReplyTarget: (msg: ChatMessage | null) => void;
  setShowPresenceModal: (open: boolean) => void;
  setViewingProfile: (profile: UserProfile | null) => void;
  setViewingBundle: (bundle: ForwardBundleMeta | null) => void;
  setReadDetailMsg: (msg: ChatMessage | null) => void;
  setLightboxUrl: (url: string | null) => void;
  requestConfirm: (req: ConfirmDialogRequest) => Promise<boolean>;
  resolveConfirm: (ok: boolean) => void;

  // Actions
  applyTheme: (next: 'light' | 'dark') => void;
  toggleTheme: () => void;
  toggleDemoMode: () => void;
  toggleSound: () => void;
  toggleHoverActions: () => void;
  toggleDesktopNotify: () => Promise<void>;
  setNavTab: (tab: 'chats' | 'contacts') => void;
  updateServerEndpoints: (serverUrl: string, customWsUrl?: string) => Promise<void>;
  loadAuthConfig: () => Promise<void>;
  fetchCaptcha: () => Promise<CaptchaResp>;
  sendEmailCode: (email: string, captchaId?: string, captchaCode?: string) => Promise<SendEmailCodeResp>;
  sendPasswordResetCode: (email: string, captchaId?: string, captchaCode?: string) => Promise<SendEmailCodeResp>;
  resetPasswordByEmail: (payload: { email: string; emailCode: string; newPassword: string }) => Promise<void>;
  loadFriends: (keyword?: string) => Promise<UserProfile[]>;
  loadContactsData: (opts?: { force?: boolean }) => Promise<void>;
  sendFriendRequest: (targetUserId: string, remark?: string) => Promise<void>;
  acceptFriendRequest: (requestId: string) => Promise<void>;
  rejectFriendRequest: (requestId: string) => Promise<void>;
  deleteFriend: (friendId: string) => Promise<void>;
  blockUser: (targetUserId: string) => Promise<void>;
  unblockUser: (targetUserId: string) => Promise<void>;
  loadMyLlmConfig: () => Promise<UserLlmConfig | null>;
  saveMyLlmConfig: (payload: {
    enabled?: boolean;
    baseUrl?: string;
    model?: string;
    apiKey?: string;
    clearApiKey?: boolean;
  }) => Promise<UserLlmConfig>;
  refreshMyProfile: () => Promise<void>;
  openProfile: (userId?: string) => Promise<void>;
  uploadAvatarFile: (file: File) => Promise<string>;
  updateMyProfile: (payload: {
    nickname: string;
    avatar: string;
    signature: string;
    bio: string;
    statusEmoji: string;
    statusText: string;
  }) => Promise<void>;
  sendBindEmailCode: (email: string) => Promise<SendEmailCodeResp>;
  updateMyEmail: (payload: { email: string; emailCode?: string; currentPassword: string }) => Promise<void>;
  changeMyPassword: (oldPassword: string, newPassword: string) => Promise<void>;
  pushToast: (text: string, type?: ToastToneType, options?: ToastOptions) => void;
  flashHighlightSeq: (seq: number) => void;
  setDraft: (convId: string, text: string) => void;
  getDraft: (convId: string) => string;
  login: (payload: {
    account: string;
    password: string;
    captchaId?: string;
    captchaCode?: string;
    rememberSession?: boolean;
  }) => Promise<void>;
  quickResumeLastAccount: () => Promise<boolean>;
  register: (payload: {
    email: string;
    emailCode?: string;
    username?: string;
    password: string;
    nickname?: string;
    captchaId?: string;
    captchaCode?: string;
    inviteCode?: string;
    rememberSession?: boolean;
  }) => Promise<void>;
  logout: (reason?: string) => void;
  switchGateway: (url: string) => void;
  toggleManualOffline: () => void;
  connectWs: () => Promise<void>;
  loadConversations: () => Promise<void>;
  loadActiveMembers: (convId: string) => Promise<void>;
  loadActivePins: (convId: string) => Promise<void>;
  searchUsers: (keyword: string) => Promise<UserProfile[]>;
  startDirect: (targetUserId: string) => Promise<void>;
  createGroup: (title: string, memberIds: string[]) => Promise<void>;
  updateConvPreferences: (
    convId: string,
    prefs: {
      pinned?: boolean;
      muted?: boolean;
      groupRemark?: string;
      groupNickname?: string;
      showMemberNickname?: boolean;
    }
  ) => Promise<void>;
  updateGroupAnnouncement: (convId: string, announcement: string) => Promise<void>;
  updateGroupSettings: (convId: string, settings: { joinApprovalRequired?: boolean }) => Promise<void>;
  loadActiveJoinRequests: (convId: string) => Promise<void>;
  approveJoinRequest: (convId: string, requestId: string) => Promise<void>;
  rejectJoinRequest: (convId: string, requestId: string) => Promise<void>;
  isStealthForConv: (convId: string) => boolean;
  loadMyPresence: () => Promise<PresenceSettings | null>;
  saveMyPresence: (payload: {
    mode: PresenceMode;
    exceptUserIds?: string[];
    onlyUserIds?: string[];
  }) => Promise<PresenceSettings>;
  markConvAsReadManual: (convId: string) => Promise<void>;
  markConvAsUnreadManual: (convId: string) => Promise<void>;
  deleteConversationForMe: (convId: string) => Promise<void>;
  inviteGroupMembers: (convId: string, memberIds: string[]) => Promise<InviteMembersResult>;
  kickGroupMember: (convId: string, targetUserId: string) => Promise<void>;
  leaveGroup: (convId: string) => Promise<void>;
  renameGroup: (convId: string, title: string) => Promise<void>;
  selectConversation: (convId: string) => Promise<void>;
  loadOlderMessages: () => Promise<number>;
  sendTypingSignal: () => void;
  sendChatMessage: (
    content: string,
    options?: {
      conversationId?: string;
      clientMsgId?: string;
      msgType?: string;
      extra?: string;
      atUserIds?: string[];
      duplicateTest?: boolean;
    }
  ) => boolean;
  sendFileMessage: (
    file: File,
    opts?: {
      durationSec?: number;
      forceMsgType?: 'AUDIO' | 'VIDEO' | 'IMAGE' | 'FILE';
      conversationId?: string;
      transcript?: string;
    }
  ) => Promise<void>;
  sendAudioMessage: (blob: Blob, durationSec: number, transcript?: string, conversationId?: string) => Promise<void>;
  transcribeAudioMessage: (msgId: string) => Promise<string>;
  registerPopoutConv: (convId: string) => void;
  unregisterPopoutConv: (convId: string) => void;
  loadPopoutThread: (convId: string) => Promise<void>;
  loadOlderPopoutMessages: (convId: string) => Promise<number>;
  mergeIncomingForPopout: (msg: ChatMessage) => void;
  applyServerAckForPopout: (ack: { clientMsgId: string; msgId: string; conversationId: string; seq: number }) => void;
  applyRecallForPopout: (convId: string, msgId: string, operatorNickname: string) => void;
  applyReadReceiptForPopout: (convId: string, userId: string, lastReadSeq: number) => void;
  applyMembersSyncForPopout: (convId: string, members: ConversationMember[]) => void;
  applyReactionForPopout: (data: {
    conversationId: string;
    msgId: string;
    userId: string;
    nickname: string;
    emoji: string;
    added: boolean;
  }) => void;
  ackPopoutRead: (convId: string, seq: number) => void;
  retryOutboxMessage: (clientMsgId: string) => Promise<void>;
  loadDevices: () => Promise<void>;
  kickDevice: (deviceId: string, opts?: { silent?: boolean }) => Promise<void>;
  toggleConvE2ee: (convId: string, peerUserId: string) => Promise<void>;
  globalSearch: (keyword: string) => Promise<void>;
  clearGlobalSearch: () => void;
  sendRtcSignal: (payload: RtcSignalPayload) => boolean;
  recallMessage: (msgId: string) => Promise<void>;
  toggleReaction: (msgId: string, emoji: string) => Promise<void>;
  pinMessage: (msgId: string) => Promise<void>;
  unpinMessage: (msgId: string) => Promise<void>;
  enterMultiSelect: (initialMsgId?: string) => void;
  toggleSelectMsg: (msgId: string) => void;
  exitMultiSelect: () => void;
  sendForwardBundle: (targetConvId: string) => boolean;
  triggerAiSummary: (mode: 'UNREAD' | 'SELECTED', opts?: { afterSeq?: number; msgIds?: string[] }) => Promise<void>;
  cancelAgentTask: (taskId: string, convId: string) => void;
  submitApproval: (card: ApprovalCardState, approved: boolean) => void;
  loadAgentMetrics: () => Promise<void>;
  searchConversationHistory: (keyword: string) => Promise<void>;
}

const initialTheme: 'light' | 'dark' =
  typeof localStorage !== 'undefined' && localStorage.getItem('im_theme') === 'dark' ? 'dark' : 'light';

export const useChatStore = create<ChatStoreState>((set, get) => {
  const draftStorageKey = () => `im_drafts_${get().currentUser?.id || 'anon'}`;

  const loadDraftsFromStorage = () => {
    try {
      set({ drafts: safeJsonParse<Record<string, string>>(localStorage.getItem(draftStorageKey()), {}) });
    } catch {
      set({ drafts: {} });
    }
  };

  const getMaxLoadedSeq = () => get().messages.reduce((max, m) => (m.seq > max ? m.seq : max), 0);
  const getMinLoadedSeq = () => {
    const seqs = get().messages.map((m) => m.seq).filter((s) => s > 0);
    return seqs.length > 0 ? Math.min(...seqs) : 0;
  };

  const sendMsgAck = (convId: string, seq: number) => {
    if (!convId || seq <= 0) return;
    if (get().isStealthForConv(convId)) return;
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(
        JSON.stringify({
          type: 'MSG_ACK',
          requestId: 'ack-' + Date.now(),
          timestamp: Date.now(),
          data: { conversationId: convId, seq }
        })
      );
    } else if (get().token) {
      apiRequest(`/api/messages/ack?conversationId=${encodeURIComponent(convId)}&seq=${seq}`, get().token, {
        method: 'POST'
      }).catch(() => {});
    }
  };

  const sendPing = () => {
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    // 连续 2 次心跳未收到 PONG（40s 无响应）判定为半开僵尸连接，主动断开触发重连
    if (missedPongs >= 2) {
      missedPongs = 0;
      try {
        ws.close(4000, 'Heartbeat timeout');
      } catch {
        // ignore
      }
      return;
    }
    missedPongs++;
    lastPingSentAt = performance.now();
    ws.send(
      JSON.stringify({
        type: 'PING',
        requestId: 'hb-' + Date.now(),
        timestamp: Date.now(),
        data: {}
      })
    );
  };

  const syncActiveAfterReconnect = async () => {
    const convId = get().activeConvId;
    const token = get().token;
    if (!convId || !token) return;
    let cursorSeq = getMaxLoadedSeq();
    let totalAdded = 0;
    try {
      // 最多分页拉取 5 批（500 条），避免离线超过 100 条直接发 ACK 造成永久消息空洞
      for (let page = 0; page < 5; page++) {
        const missedRaw = await apiRequest<ChatMessage[]>(
          `/api/messages/sync?conversationId=${encodeURIComponent(convId)}&afterSeq=${cursorSeq}&limit=100`,
          token
        );
        const missed = await decryptListIfNeeded(missedRaw);
        // 异步返回后核验用户是否已切换到其他会话，彻底杜绝跨会话串消息
        if (get().activeConvId !== convId) {
          return;
        }
        let batchAdded = 0;
        set((s) => {
          if (s.activeConvId !== convId) return s;
          let nextMsgs = s.messages;
          for (const m of missed) {
            const res = mergeMessageIntoList(nextMsgs, m);
            nextMsgs = res.next;
            if (res.added) batchAdded++;
          }
          return { messages: nextMsgs };
        });
        totalAdded += batchAdded;
        if (missedRaw.length < 100) {
          break;
        }
        const batchMax = missedRaw.reduce((max, m) => (m.seq > max ? m.seq : max), cursorSeq);
        if (batchMax <= cursorSeq) {
          break;
        }
        cursorSeq = batchMax;
      }
      if (get().activeConvId !== convId) return;
      if (totalAdded > 0) {
        sendMsgAck(convId, getMaxLoadedSeq());
        set({ syncNotice: `重连已补齐 ${totalAdded} 条离线消息` });
        get().pushToast(`断线重连成功，自动增量补齐 ${totalAdded} 条消息`, 'success');
      } else {
        set({ syncNotice: `已同步至最新 #${cursorSeq}` });
      }
    } catch (e) {
      console.error('重连增量同步失败:', e);
    }
  };

  const E2EE_CONVS_STORAGE_KEY = 'pulseim_e2ee_convs';

  const safeCacheConversationMessages = (userId: string, convId: string, list: ChatMessage[]) => {
    // 绝不把已解密的 E2EE_TEXT 明文写入磁盘 IndexedDB，仅缓存普通会话消息
    const cacheable = list.filter((m) => m.msgType !== 'E2EE_TEXT');
    cacheConversationMessages(userId, convId, cacheable);
  };

  const decryptMessageIfNeeded = async (msg: ChatMessage): Promise<ChatMessage> => {
    const uid = get().currentUser?.id;
    if (!uid || msg.msgType !== 'E2EE_TEXT' || msg.status === 2) {
      return msg;
    }
    if (!msg.content || !msg.content.trim().startsWith('{')) {
      return {
        ...msg,
        content: '🔒 端到端加密信封格式异常（已拦截未加密内容）'
      };
    }
    const peerPubJwk =
      String(msg.senderId) === String(uid)
        ? null
        : get().peerE2eeKeys[String(msg.senderId)]?.publicKeyJwk || null;
    const plain = await decryptE2eeMessage(uid, msg.senderId, msg.content, {
      conversationId: msg.conversationId,
      expectedPeerPubJwk: peerPubJwk
    });
    return { ...msg, content: plain };
  };

  const decryptListIfNeeded = async (list: ChatMessage[]): Promise<ChatMessage[]> => {
    const decrypted = list.some((m) => m.msgType === 'E2EE_TEXT' && m.status !== 2)
      ? await Promise.all(list.map((m) => decryptMessageIfNeeded(m)))
      : list;
    return enrichReplyThumbnails(decrypted);
  };

  const flushOutbox = async () => {
    const uid = get().currentUser?.id;
    if (!uid || !ws || ws.readyState !== WebSocket.OPEN) return;
    const pending = await loadUserOutbox(uid);
    if (!pending.length) return;
    for (const item of pending) {
      if (!ws || ws.readyState !== WebSocket.OPEN) break;
      set((s) => ({
        messages: s.messages.map((m) =>
          m.clientMsgId === item.clientMsgId ? { ...m, localStatus: 'sending' as const } : m
        )
      }));
      ws.send(
        JSON.stringify({
          type: 'CHAT_SEND',
          requestId: item.clientMsgId,
          timestamp: Date.now(),
          data: {
            conversationId: item.conversationId,
            clientMsgId: item.clientMsgId,
            msgType: item.msgType,
            content: item.content,
            replyToMsgId: item.replyToMsgId || null,
            extra: item.extra || null,
            atUserIds: item.atUserIds || [],
            mentionAgent: Boolean(item.mentionAgent)
          }
        })
      );
    }
  };

  const onServerAck = (ack: { clientMsgId: string; msgId: string; conversationId: string; seq: number }) => {
    void removeOutboxItem(ack.clientMsgId);
    const convIdStr = String(ack.conversationId);
    set((s) => {
      const updated = s.messages.map((m) =>
        m.clientMsgId === ack.clientMsgId
          ? { ...m, id: String(ack.msgId), seq: ack.seq, localStatus: 'sent' as const }
          : m
      );
      const popoutList = s.popoutMessagesByConv[convIdStr];
      const nextPopout = popoutList
        ? sortMessages(
            popoutList.map((m) =>
              m.clientMsgId === ack.clientMsgId
                ? { ...m, id: String(ack.msgId), seq: ack.seq, localStatus: 'sent' as const }
                : m
            )
          )
        : null;
      return {
        messages: sortMessages(updated),
        ...(nextPopout
          ? { popoutMessagesByConv: { ...s.popoutMessagesByConv, [convIdStr]: nextPopout } }
          : {})
      };
    });
    const { activeConvId, currentUser, messages, openPopoutConvIds } = get();
    if (convIdStr === activeConvId) {
      set({ syncNotice: `最新确认 #${ack.seq}` });
      if (currentUser) {
        safeCacheConversationMessages(currentUser.id, activeConvId, messages);
      }
    }
    if (isTauriRuntime() && !getPopoutConversationIdFromUrl() && openPopoutConvIds.includes(convIdStr)) {
      void emitDesktopEvent('pulseim:ws-server-ack', {
        ...ack,
        conversationId: convIdStr,
        msgId: String(ack.msgId)
      });
    }
  };

  const onChatPush = async (raw: any) => {
    const replyToId = raw.replyToMsgId ? String(raw.replyToMsgId) : null;
    let replyToThumb: string | null = raw.replyToThumbnailUrl || null;
    let replyToType: string | null = raw.replyToMsgType || null;
    if (replyToId && !replyToThumb && raw.replyToContent !== '已撤回一条消息') {
      const curState = get();
      const target =
        curState.messages.find((m) => m.id === replyToId) ||
        (curState.popoutMessagesByConv[String(raw.conversationId)] || []).find((m) => m.id === replyToId);
      const fallbackThumb = extractImageThumbFromMessage(target);
      if (fallbackThumb) {
        replyToThumb = fallbackThumb;
        replyToType = replyToType || target?.msgType || 'IMAGE';
      }
    }
    const baseIncoming: ChatMessage = {
      id: String(raw.msgId),
      conversationId: String(raw.conversationId),
      senderId: String(raw.senderId),
      senderNickname: raw.senderNickname || '用户',
      senderAvatar: raw.senderAvatar || '',
      clientMsgId: raw.clientMsgId,
      seq: Number(raw.seq),
      msgType: raw.msgType || 'TEXT',
      content: raw.content || '',
      replyToMsgId: replyToId,
      replyToSender: raw.replyToSender || null,
      replyToContent: raw.replyToContent || null,
      replyToMsgType: replyToType,
      replyToThumbnailUrl: replyToThumb,
      extra: raw.extra || null,
      atUserIds: Array.isArray(raw.atUserIds) ? raw.atUserIds.map(String) : [],
      reactions: [],
      status: Number(raw.status || 1),
      createdAt: Number(raw.createdAt || Date.now()),
      localStatus: 'sent'
    };
    const incoming = await decryptMessageIfNeeded(baseIncoming);

    const state = get();
    const conv = state.conversations.find((c) => c.id === incoming.conversationId);
    if (incoming.senderId !== state.currentUser?.id && !conv?.muted && incoming.msgType !== 'SYSTEM') {
      if (state.soundEnabled) {
        playMessageChime();
      }
      if (typeof document !== 'undefined' && document.hidden) {
        hiddenUnreadCount++;
        updateDocumentTitle();
        if (state.desktopNotifyEnabled) {
          const bodyPreview =
            incoming.msgType === 'E2EE_TEXT'
              ? '[私密加密消息]'
              : incoming.msgType === 'IMAGE'
                ? '[图片]'
                : incoming.msgType === 'AUDIO'
                  ? '[语音]'
                  : incoming.msgType === 'VIDEO'
                    ? '[视频]'
                    : incoming.msgType === 'FILE'
                  ? `[文件] ${incoming.content}`
                  : incoming.msgType === 'CALL_RECORD'
                    ? `[通话] ${incoming.content}`
                    : incoming.msgType === 'FORWARD_BUNDLE'
                      ? '[合并转发聊天记录]'
                      : incoming.content.slice(0, 80);
          showDesktopNotification({
            title: conv?.type === 2 ? `${conv.title} · ${incoming.senderNickname}` : incoming.senderNickname,
            body: bodyPreview,
            tag: `conv-${incoming.conversationId}`,
            icon: incoming.senderAvatar || undefined,
            onClick: () => {
              get().setNavTab('chats');
              get().selectConversation(incoming.conversationId);
            }
          });
        }
      }
    }

    if (incoming.conversationId === state.activeConvId) {
      const doneAgentTaskId =
        incoming.clientMsgId && incoming.clientMsgId.startsWith('agent-task-')
          ? incoming.clientMsgId.slice('agent-task-'.length)
          : null;
      let wasAdded = false;
      set((s) => {
        const res = mergeMessageIntoList(s.messages, incoming);
        wasAdded = res.added;
        const windowed = trimLiveMessageList(res.next);
        return {
          messages: windowed.list,
          hasMoreHistory: windowed.trimmed ? true : s.hasMoreHistory,
          approvalCards: doneAgentTaskId
            ? s.approvalCards.filter((c) => c.taskId !== doneAgentTaskId)
            : s.approvalCards,
          unreadBelowCount:
            res.added && incoming.senderId !== s.currentUser?.id ? s.unreadBelowCount + 1 : s.unreadBelowCount
        };
      });
      sendMsgAck(state.activeConvId, incoming.seq);
      if (incoming.msgType === 'REMINDER') {
        get().pushToast('收到一条到点群日程提醒！', 'success');
        get().loadAgentMetrics();
      }
      if (state.currentUser) {
        safeCacheConversationMessages(state.currentUser.id, state.activeConvId, get().messages);
      }
      writeMemoryThreadCache(state.activeConvId, {
        messages: get().messages,
        hasMoreHistory: get().hasMoreHistory
      });
      if (get().popoutMessagesByConv[incoming.conversationId]) {
        set((s) => {
          const mergedPopout = mergeMessageIntoList(
            s.popoutMessagesByConv[incoming.conversationId] || [],
            incoming
          ).next;
          const trimmedPopout = mergedPopout.length > MAX_POPOUT_MESSAGES;
          return {
            popoutMessagesByConv: {
              ...s.popoutMessagesByConv,
              [incoming.conversationId]: trimmedPopout
                ? mergedPopout.slice(-MAX_POPOUT_MESSAGES)
                : mergedPopout
            },
            ...(trimmedPopout
              ? { popoutHasMoreByConv: { ...s.popoutHasMoreByConv, [incoming.conversationId]: true } }
              : {})
          };
        });
      }
      if (isTauriRuntime() && !getPopoutConversationIdFromUrl() && get().openPopoutConvIds.length > 0) {
        void emitDesktopEvent('pulseim:ws-chat-push', incoming);
      }
      window.setTimeout(() => get().loadConversations(), 150);
    } else {
      const cachedEntry = memoryThreadCache.get(incoming.conversationId);
      if (cachedEntry) {
        const merged = mergeMessageIntoList(cachedEntry.messages, incoming).next;
        writeMemoryThreadCache(incoming.conversationId, { messages: merged });
      }
      if (get().popoutMessagesByConv[incoming.conversationId]) {
        set((s) => {
          const mergedPopout = mergeMessageIntoList(
            s.popoutMessagesByConv[incoming.conversationId] || [],
            incoming
          ).next;
          const trimmedPopout = mergedPopout.length > MAX_POPOUT_MESSAGES;
          return {
            popoutMessagesByConv: {
              ...s.popoutMessagesByConv,
              [incoming.conversationId]: trimmedPopout
                ? mergedPopout.slice(-MAX_POPOUT_MESSAGES)
                : mergedPopout
            },
            ...(trimmedPopout
              ? { popoutHasMoreByConv: { ...s.popoutHasMoreByConv, [incoming.conversationId]: true } }
              : {})
          };
        });
      }
      if (isTauriRuntime() && !getPopoutConversationIdFromUrl() && get().openPopoutConvIds.length > 0) {
        void emitDesktopEvent('pulseim:ws-chat-push', incoming);
      }
      get().loadConversations();
    }
  };

  const onMsgRecall = (data: { conversationId: string; msgId: string; operatorNickname: string }) => {
    const { activeConvId, currentUser } = get();
    const convIdStr = String(data.conversationId);
    const cachedEntry = memoryThreadCache.get(convIdStr);
    if (cachedEntry) {
      writeMemoryThreadCache(convIdStr, {
        messages: cachedEntry.messages.map((m) =>
          String(m.id) === String(data.msgId)
            ? { ...m, status: 2, content: `${data.operatorNickname || '对方'} 撤回了一条消息` }
            : String(m.replyToMsgId) === String(data.msgId)
              ? { ...m, replyToContent: '已撤回一条消息', replyToMsgType: null, replyToThumbnailUrl: null }
              : m
        )
      });
    }
    if (get().popoutMessagesByConv[convIdStr]) {
      get().applyRecallForPopout(convIdStr, String(data.msgId), data.operatorNickname || '对方');
    }
    if (isTauriRuntime() && !getPopoutConversationIdFromUrl() && get().openPopoutConvIds.length > 0) {
      void emitDesktopEvent('pulseim:ws-msg-recall', data);
    }
    if (convIdStr === activeConvId) {
      set((s) => ({
        messages: s.messages.map((m) =>
          String(m.id) === String(data.msgId)
            ? { ...m, status: 2, content: `${data.operatorNickname || '对方'} 撤回了一条消息` }
            : String(m.replyToMsgId) === String(data.msgId)
              ? { ...m, replyToContent: '已撤回一条消息', replyToMsgType: null, replyToThumbnailUrl: null }
              : m
        )
      }));
      if (currentUser) {
        cacheConversationMessages(currentUser.id, activeConvId, get().messages);
      }
    }
    get().loadConversations();
  };

  const onTypingSignal = (data: { conversationId: string; nickname: string; typing: boolean }) => {
    if (String(data.conversationId) !== get().activeConvId) return;
    if (data.typing) {
      set({ typingHint: `${data.nickname} 正在输入...` });
      if (typingClearTimer) window.clearTimeout(typingClearTimer);
      typingClearTimer = window.setTimeout(() => {
        set({ typingHint: '' });
      }, 3200);
    } else {
      set({ typingHint: '' });
    }
  };

  const onReadReceipt = (data: { conversationId: string; userId: string; lastReadSeq: number }) => {
    const convIdStr = String(data.conversationId);
    const userIdStr = String(data.userId);
    const nextSeq = Number(data.lastReadSeq || 0);
    recordReadWatermark(convIdStr, userIdStr, nextSeq);

    const cachedEntry = memoryThreadCache.get(convIdStr);
    if (cachedEntry?.members) {
      const nextCachedMembers = applyReadReceiptToMembers(cachedEntry.members, userIdStr, nextSeq);
      if (nextCachedMembers !== cachedEntry.members) {
        writeMemoryThreadCache(convIdStr, { members: nextCachedMembers });
      }
    }

    set((s) => {
      const nextActive =
        s.activeConvId === convIdStr
          ? applyReadReceiptToMembers(s.activeMembers, userIdStr, nextSeq)
          : s.activeMembers;
      const prevPopoutMembers = s.popoutMembersByConv[convIdStr];
      const nextPopoutMembers = prevPopoutMembers
        ? applyReadReceiptToMembers(prevPopoutMembers, userIdStr, nextSeq)
        : prevPopoutMembers;
      if (nextActive === s.activeMembers && nextPopoutMembers === prevPopoutMembers) {
        return s;
      }
      return {
        ...(nextActive !== s.activeMembers ? { activeMembers: nextActive } : {}),
        ...(nextPopoutMembers && nextPopoutMembers !== prevPopoutMembers
          ? { popoutMembersByConv: { ...s.popoutMembersByConv, [convIdStr]: nextPopoutMembers } }
          : {})
      };
    });

    if (isTauriRuntime() && !getPopoutConversationIdFromUrl() && get().openPopoutConvIds.includes(convIdStr)) {
      void emitDesktopEvent('pulseim:ws-read-receipt', {
        conversationId: convIdStr,
        userId: userIdStr,
        lastReadSeq: nextSeq
      });
    }
  };

  const onMsgReaction = (data: {
    conversationId: string;
    msgId: string;
    userId: string;
    nickname: string;
    emoji: string;
    added: boolean;
  }) => {
    const convIdStr = String(data.conversationId);
    const myId = String(get().currentUser?.id || '');

    const cachedEntry = memoryThreadCache.get(convIdStr);
    if (cachedEntry) {
      const nextCachedMsgs = applyReactionToMessageList(cachedEntry.messages, data, myId);
      if (nextCachedMsgs !== cachedEntry.messages) {
        writeMemoryThreadCache(convIdStr, { messages: nextCachedMsgs });
      }
    }

    set((s) => {
      const nextActiveMsgs =
        s.activeConvId === convIdStr ? applyReactionToMessageList(s.messages, data, myId) : s.messages;
      const prevPopoutMsgs = s.popoutMessagesByConv[convIdStr];
      const nextPopoutMsgs = prevPopoutMsgs ? applyReactionToMessageList(prevPopoutMsgs, data, myId) : prevPopoutMsgs;
      if (nextActiveMsgs === s.messages && nextPopoutMsgs === prevPopoutMsgs) return s;
      return {
        ...(nextActiveMsgs !== s.messages ? { messages: nextActiveMsgs } : {}),
        ...(nextPopoutMsgs && nextPopoutMsgs !== prevPopoutMsgs
          ? { popoutMessagesByConv: { ...s.popoutMessagesByConv, [convIdStr]: nextPopoutMsgs } }
          : {})
      };
    });

    if (isTauriRuntime() && !getPopoutConversationIdFromUrl() && get().openPopoutConvIds.includes(convIdStr)) {
      void emitDesktopEvent('pulseim:ws-msg-reaction', {
        ...data,
        conversationId: convIdStr,
        msgId: String(data.msgId),
        userId: String(data.userId)
      });
    }
  };

  const onMsgPin = (data: { conversationId: string }) => {
    const activeConvId = get().activeConvId;
    if (String(data.conversationId) === activeConvId && activeConvId) {
      get().loadActivePins(activeConvId);
    }
  };

  const onConvUpdate = (data: { conversationId: string; eventType?: string }) => {
    get().loadConversations();
    const activeConvId = get().activeConvId;
    if (String(data.conversationId) === activeConvId && activeConvId) {
      get().loadActiveMembers(activeConvId);
      if (
        data.eventType === 'JOIN_REQUEST_CREATED' ||
        data.eventType === 'JOIN_REQUEST_REVIEWED' ||
        data.eventType === 'MEMBERS_CHANGED'
      ) {
        get().loadActiveJoinRequests(activeConvId);
      }
    }
  };

  const onAgentStream = (data: any) => {
    const convId = String(data.conversationId);
    const taskId = String(data.taskId);
    const isTerminal = data.stage === 'done' || data.stage === 'aborted' || data.stage === 'error';

    // 已中止或已完成的任务严禁被网络/MQ 迟到的 delta/thinking 帧复活
    if (terminatedAgentTasks.has(taskId)) {
      if ((data.stage === 'done' || data.stage === 'aborted') && convId === get().activeConvId) {
        const finalText = typeof data.fullText === 'string' && data.fullText.length > 0 ? data.fullText : undefined;
        const seqNum = Number(data.seq || 0);
        const msgIdStr = data.msgId ? String(data.msgId) : undefined;
        if (seqNum > 0 || msgIdStr || finalText) {
          set((s) => {
            const clientKey = 'agent-task-' + taskId;
            const hit = s.messages.find((m) => m.clientMsgId === clientKey);
            if (!hit) return s;
            const patched: ChatMessage = {
              ...hit,
              id: msgIdStr || hit.id,
              seq: seqNum > 0 ? seqNum : hit.seq,
              content: finalText || hit.content,
              localStatus: data.stage === 'aborted' ? 'aborted' : 'sent'
            };
            return { messages: mergeMessageIntoList(s.messages, patched).next };
          });
          if (seqNum > 0) {
            sendMsgAck(convId, seqNum);
          }
        }
      }
      return;
    }

    if (convId !== get().activeConvId) {
      if (isTerminal) {
        markAgentTaskTerminated(taskId);
        set((s) => {
          const nextStreams = { ...s.agentStreams };
          delete nextStreams[taskId];
          return {
            agentStreams: nextStreams,
            approvalCards:
              data.stage === 'error'
                ? s.approvalCards.map((c) => (c.taskId === taskId ? { ...c, decided: 'failed' } : c))
                : s.approvalCards.filter((c) => c.taskId !== taskId)
          };
        });
        if (data.stage !== 'error') {
          get().loadConversations();
        }
      }
      return;
    }

    const existing = get().agentStreams[taskId];
    // 已点击「停止生成」进入中止态时，忽略所有在途非终态增量，避免继续吐字与界面抖动
    if (existing?.stopping && !isTerminal) {
      return;
    }

    const baseState: AgentStreamState = existing
      ? { ...existing, pendingChunks: existing.pendingChunks ? { ...existing.pendingChunks } : undefined }
      : {
          taskId,
          conversationId: convId,
          stage: data.stage,
          toolName: data.toolName,
          text: '',
          nextChunkSeq: 1,
          pendingChunks: {},
          createdAt: Date.now()
        };

    baseState.stage = data.stage;
    if (data.toolName) baseState.toolName = data.toolName;

    if (data.stage === 'delta' && data.delta) {
      const chunkSeq = typeof data.chunkSeq === 'number' && data.chunkSeq > 0 ? Math.floor(data.chunkSeq) : null;
      if (chunkSeq !== null) {
        let nextSeq = baseState.nextChunkSeq ?? 1;
        const pending = { ...(baseState.pendingChunks || {}) };
        if (chunkSeq >= nextSeq) {
          pending[chunkSeq] = String(data.delta);
          while (pending[nextSeq] !== undefined) {
            baseState.text += pending[nextSeq];
            delete pending[nextSeq];
            nextSeq++;
          }
        }
        baseState.nextChunkSeq = nextSeq;
        baseState.pendingChunks = pending;
      } else {
        baseState.text += String(data.delta);
      }
      set((s) => ({
        agentStreams: { ...s.agentStreams, [taskId]: baseState }
      }));
    } else if (data.stage === 'done' || data.stage === 'aborted') {
      markAgentTaskTerminated(taskId);
      const drainedText = drainPendingStreamChunks(baseState);
      const authoritativeText =
        typeof data.fullText === 'string' && data.fullText.length > 0 ? data.fullText : drainedText;
      const finalMsg: ChatMessage = {
        id: data.msgId ? String(data.msgId) : undefined,
        conversationId: convId,
        senderId: '10000',
        senderNickname: 'AI 助手',
        clientMsgId: 'agent-task-' + taskId,
        seq: Number(data.seq || 0),
        msgType: 'AGENT_TEXT',
        content: authoritativeText || (data.stage === 'aborted' ? '已停止生成。' : ''),
        reactions: [],
        status: 1,
        createdAt: baseState.createdAt,
        localStatus: data.stage === 'aborted' ? 'aborted' : 'sent'
      };
      set((s) => {
        const nextStreams = { ...s.agentStreams };
        delete nextStreams[taskId];
        const nextMsgs = finalMsg.content ? mergeMessageIntoList(s.messages, finalMsg).next : s.messages;
        return {
          agentStreams: nextStreams,
          approvalCards: s.approvalCards.filter((c) => c.taskId !== taskId),
          messages: nextMsgs
        };
      });
      if (finalMsg.seq > 0) {
        sendMsgAck(convId, finalMsg.seq);
      }
      const user = get().currentUser;
      if (user) {
        cacheConversationMessages(user.id, convId, get().messages);
      }
      window.setTimeout(() => {
        get().loadConversations();
        get().loadAgentMetrics();
      }, 200);
    } else if (data.stage === 'error') {
      markAgentTaskTerminated(taskId);
      const drainedText = drainPendingStreamChunks(baseState);
      const errText = data.errorMessage || 'AI 回复失败，请检查模型配置后重试';
      const failedMsg: ChatMessage = {
        conversationId: convId,
        senderId: '10000',
        senderNickname: 'AI 助手',
        clientMsgId: 'agent-err-' + taskId,
        seq: 0,
        msgType: 'AGENT_TEXT',
        content: drainedText ? `${drainedText}\n\n> ${errText}` : errText,
        reactions: [],
        status: 1,
        createdAt: baseState.createdAt,
        localStatus: 'failed'
      };
      set((s) => {
        const nextStreams = { ...s.agentStreams };
        delete nextStreams[taskId];
        return {
          agentStreams: nextStreams,
          messages: mergeMessageIntoList(s.messages, failedMsg).next,
          approvalCards: s.approvalCards.map((c) => (c.taskId === taskId ? { ...c, decided: 'failed' } : c))
        };
      });
      window.setTimeout(() => get().loadAgentMetrics(), 200);
    } else {
      set((s) => ({
        agentStreams: { ...s.agentStreams, [taskId]: baseState }
      }));
    }
  };

  const onAgentApprovalCard = (card: any) => {
    const convId = String(card.conversationId);
    const taskId = String(card.taskId);
    if (convId !== get().activeConvId) {
      set((s) => {
        if (!s.agentStreams[taskId]) return s;
        const nextStreams = { ...s.agentStreams };
        delete nextStreams[taskId];
        return { agentStreams: nextStreams };
      });
      get().loadConversations();
      return;
    }
    set((s) => {
      const nextStreams = { ...s.agentStreams };
      delete nextStreams[taskId];
      return {
        agentStreams: nextStreams,
        approvalCards: [
          ...s.approvalCards,
          {
            taskId,
            approvalId: String(card.approvalId),
            conversationId: convId,
            actionName: card.actionName,
            summary: card.summary,
            expireAt: Number(card.expireAt)
          }
        ]
      };
    });
    get().loadAgentMetrics();
  };

  const onFriendEvent = (data: {
    eventType?: string;
    fromUserId?: string;
    fromNickname?: string;
    remark?: string;
  }) => {
    get().loadContactsData();
    if (data?.eventType === 'REQUEST_RECEIVED') {
      const text = `${data.fromNickname || '新朋友'} 请求添加你为好友${data.remark ? '：' + data.remark : ''}`;
      get().pushToast(text, 'info');
      if (typeof document !== 'undefined' && document.hidden && get().desktopNotifyEnabled) {
        showDesktopNotification({
          title: '新的好友申请 - 脉信',
          body: text,
          tag: 'friend-request',
          onClick: () => get().setNavTab('contacts')
        });
      }
    } else if (data?.eventType === 'REQUEST_ACCEPTED') {
      get().loadConversations();
      get().pushToast(`${data.fromNickname || '对方'} 已同意你的好友申请`, 'success');
    }
  };

  const handleWsPacket = (pkt: WsPacket<any>) => {
    switch (pkt.type) {
      case 'PONG':
        missedPongs = 0;
        if (lastPingSentAt > 0) {
          set({ wsRttMs: Math.max(1, Math.round(performance.now() - lastPingSentAt)) });
        }
        break;
      case 'SERVER_ACK':
        onServerAck(pkt.data);
        break;
      case 'CHAT_PUSH':
        onChatPush(pkt.data);
        break;
      case 'MSG_RECALL':
        onMsgRecall(pkt.data);
        break;
      case 'TYPING':
        onTypingSignal(pkt.data);
        break;
      case 'READ_RECEIPT':
        onReadReceipt(pkt.data);
        break;
      case 'MSG_REACTION':
        onMsgReaction(pkt.data);
        break;
      case 'MSG_PIN':
        onMsgPin(pkt.data);
        break;
      case 'CONV_UPDATE':
        onConvUpdate(pkt.data);
        break;
      case 'AGENT_STREAM':
        onAgentStream(pkt.data);
        break;
      case 'AGENT_APPROVAL_CARD':
        onAgentApprovalCard(pkt.data);
        break;
      case 'FRIEND_EVENT':
        onFriendEvent(pkt.data);
        break;
      case 'DEVICE_EVENT':
        void get().loadDevices();
        break;
      case 'RTC_SIGNAL':
        if (pkt.data) {
          const sig: RtcSignalPayload = {
            ...pkt.data,
            conversationId: pkt.data.conversationId ? String(pkt.data.conversationId) : '',
            fromUserId: pkt.data.fromUserId ? String(pkt.data.fromUserId) : undefined,
            toUserId: pkt.data.toUserId ? String(pkt.data.toUserId) : ''
          };
          rtcSignalListeners.forEach((fn) => fn(sig));
          if (isTauriRuntime()) {
            void emitDesktopEvent('pulseim:rtc-signal-in', sig);
          }
        }
        break;
      case 'FORCE_LOGOUT':
        if (changingPassword && pkt.data?.reason === 'PASSWORD_CHANGED') {
          break;
        }
        get().logout(pkt.data?.message || '你的账号已在其他设备或页面登录，当前会话已下线');
        break;
      case 'ERROR':
        get().pushToast(pkt.data?.message || '操作失败', 'error');
        break;
    }
  };

  const connectWs = async () => {
    const { token, manualOffline, wsUrl } = get();
    if (!token || manualOffline) return;
    if (reconnectTimer) {
      window.clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
    const myNonce = ++wsConnectNonce;
    wsConnecting = true;

    // 建新连接前静默摘除并关闭旧 socket，防止同设备两条并发连接互相顶号
    if (ws) {
      const stale = ws;
      ws = null;
      stale.onopen = null;
      stale.onclose = null;
      stale.onmessage = null;
      try {
        stale.close();
      } catch {
        // ignore
      }
    }

    const label = formatWsLabel(wsUrl);
    set({ wsState: 'connecting', wsStatusText: `连接中 (${label})` });

    const dev = getOrCreateDeviceIdentity();
    let ticketParam: string;
    try {
      const resp = await apiRequest<WsTicketResp>(
        `/api/auth/ws-ticket?deviceId=${encodeURIComponent(dev.deviceId)}&platform=${encodeURIComponent(dev.platform)}&deviceName=${encodeURIComponent(dev.deviceName)}`,
        token,
        { method: 'POST' }
      );
      ticketParam = `ticket=${encodeURIComponent(resp.ticket)}`;
    } catch (e: any) {
      if (myNonce !== wsConnectNonce) return;
      wsConnecting = false;
      const msg = String(e?.message || '');
      if (msg.includes('Token') || msg.includes('失效') || msg.includes('登录') || msg.includes('禁用')) {
        get().pushToast(msg || '登录状态已失效，请重新登录', 'error');
        get().logout();
        return;
      }
      const baseDelaySec = Math.min(15, Math.pow(2, reconnectAttempt));
      const delayMs = Math.round(baseDelaySec * 1000 * (0.8 + Math.random() * 0.4));
      reconnectAttempt++;
      set({ wsState: 'connecting', wsStatusText: `${Math.max(1, Math.round(delayMs / 1000))}s 后重连` });
      reconnectTimer = window.setTimeout(connectWs, delayMs);
      return;
    }

    if (myNonce !== wsConnectNonce || !get().token || get().manualOffline) {
      if (myNonce === wsConnectNonce) wsConnecting = false;
      return;
    }
    const currentUrl = get().wsUrl;
    const separator = currentUrl.includes('?') ? '&' : '?';
    const socket = new WebSocket(`${currentUrl}${separator}${ticketParam}`);
    ws = socket;

    socket.onopen = async () => {
      if (ws !== socket) return;
      wsConnecting = false;
      missedPongs = 0;
      const isReconnect = hasConnectedOnce;
      hasConnectedOnce = true;
      reconnectAttempt = 0;
      set({ wsState: 'connected', wsStatusText: `在线 (${formatWsLabel(currentUrl)})` });

      sendPing();
      if (heartbeatTimer) window.clearInterval(heartbeatTimer);
      heartbeatTimer = window.setInterval(sendPing, 20000);

      // 自动补发断网期间暂存在 IndexedDB 发件箱的消息
      void flushOutbox();

      if (isReconnect) {
        await syncActiveAfterReconnect();
        await get().loadConversations();
        const cid = get().activeConvId;
        if (cid) {
          get().loadActiveMembers(cid);
          get().loadActivePins(cid);
        }
      }
    };

    socket.onclose = (event) => {
      if (ws !== socket) return;
      ws = null;
      wsConnecting = false;
      missedPongs = 0;
      if (heartbeatTimer) window.clearInterval(heartbeatTimer);
      set({ wsRttMs: null });
      if (get().manualOffline) return;

      if (event.code === 4001) {
        get().logout('当前设备会话已被替换或移出，请重新登录');
        return;
      }

      const baseDelaySec = Math.min(15, Math.pow(2, reconnectAttempt));
      const delayMs = Math.round(baseDelaySec * 1000 * (0.8 + Math.random() * 0.4));
      reconnectAttempt++;
      set({ wsState: 'connecting', wsStatusText: `${Math.max(1, Math.round(delayMs / 1000))}s 后重连` });
      reconnectTimer = window.setTimeout(connectWs, delayMs);
    };

    socket.onmessage = (event) => {
      if (ws !== socket) return;
      try {
        const pkt = JSON.parse(event.data) as WsPacket<any>;
        handleWsPacket(pkt);
      } catch (e) {
        console.error('解析下行帧失败:', e);
      }
    };
  };

  const initSecurityAndPush = (userId: string, token: string) => {
    const dev = getOrCreateDeviceIdentity();
    void ensureAndPublishMyE2eeKey(userId, token).then((info) => {
      if (info?.fingerprint) {
        set({ myE2eeFingerprint: info.fingerprint });
      }
    });
    void syncWebPushSubscription(token, dev.deviceId);
    void get().loadDevices();
  };

  const setAuthSession = (
    data: AuthResponse,
    opts?: { account?: string; rememberSession?: boolean }
  ) => {
    const remember = opts?.rememberSession !== false;
    reconnectAttempt = 0;
    hasConnectedOnce = false;
    persistAuthToken(data.token, remember);
    persistAuthUserRaw(JSON.stringify(data.user), remember);
    if (remember && data.refreshToken) {
      void persistSecureRefreshToken(data.refreshToken);
    } else if (!remember) {
      void clearSecureRefreshToken();
    }
    if (remember && data.user) {
      saveLastLoginProfile({
        account: opts?.account || data.user.email || data.user.username || '',
        nickname: data.user.nickname || data.user.username || '用户',
        username: data.user.username || '',
        avatar: data.user.avatar ?? null,
        rememberSession: true
      });
    }
    set({
      authNotice: '',
      manualOffline: false,
      token: data.token,
      currentUser: data.user
    });
    loadDraftsFromStorage();
    get().loadMyPresence();
    get().loadConversations();
    get().loadContactsData();
    initSecurityAndPush(data.user.id, data.token);
    connectWs();
  };

  return {
    token: readStoredToken(),
    currentUser: safeJsonParse<UserProfile | null>(readStoredUserRaw(), null),
    serverBaseUrl: getConfiguredServerBaseUrl(),
    customWsUrl: getConfiguredCustomWsUrl(),
    wsUrl:
      !isTauriRuntime() && typeof sessionStorage !== 'undefined' && isLocalDevTarget()
        ? sessionStorage.getItem('im_ws_url') || resolveDefaultWsUrl()
        : resolveDefaultWsUrl(),
    authConfig: {
      requireCaptcha: true,
      requireEmailCode: true,
      inviteCodeRequired: false,
      allowDemoQuickLogin: !isTauriRuntime() && isLocalDevTarget(),
      showDemoMode: !isTauriRuntime() && isLocalDevTarget()
    },
    theme: initialTheme,
    demoMode:
      !isTauriRuntime() &&
      typeof localStorage !== 'undefined' &&
      isLocalDevTarget() &&
      localStorage.getItem('im_demo_mode') === '1',
    soundEnabled: typeof localStorage !== 'undefined' ? localStorage.getItem('im_sound') !== '0' : true,
    hoverActionsEnabled:
      typeof localStorage !== 'undefined' ? localStorage.getItem('im_hover_actions') !== '0' : true,
    desktopNotifyEnabled:
      typeof localStorage !== 'undefined' ? localStorage.getItem('im_desktop_notify') === '1' : false,
    navTab: 'chats',
    friends: [],
    blockedUsers: [],
    friendRequests: [],
    userLlmConfig: null,
    presenceSettings: { mode: 'ALL', exceptUserIds: [], onlyUserIds: [] },
    showPresenceModal: false,
    viewingProfile: null,

    wsState: 'disconnected',
    wsStatusText: '未连接',
    wsRttMs: null,
    manualOffline: false,
    authNotice: '',

    conversations: [],
    activeConvId: null,
    activeMembers: [],
    activePins: [],
    activeJoinRequests: [],
    messages: [],
    messagesConvId: null,
    messagesLoading: false,
    hasMoreHistory: true,
    loadingOlder: false,
    popoutMessagesByConv: {},
    popoutMembersByConv: {},
    popoutHasMoreByConv: {},
    openPopoutConvIds: [],

    drafts: {},
    replyTarget: null,
    typingHint: '',
    agentStreams: {},
    approvalCards: [],
    metrics: null,
    searchResults: [],
    searchLoading: false,

    unreadDigestBanner: null,
    unreadStartSeq: null,
    mentionJumpSeq: null,
    highlightedSeq: null,
    multiSelectMode: false,
    selectedMsgIds: [],
    viewingBundle: null,
    readDetailMsg: null,
    summarizing: false,

    syncNotice: '',
    unreadBelowCount: 0,
    lightboxUrl: null,
    confirmDialog: null,
    devices: [],
    e2eeEnabledConvs:
      typeof localStorage !== 'undefined'
        ? safeJsonParse<Record<string, boolean>>(localStorage.getItem(E2EE_CONVS_STORAGE_KEY), {})
        : {},
    myE2eeFingerprint: '',
    peerE2eeKeys: {},
    globalSearchResult: null,
    globalSearchLoading: false,
    uploadProgress: null,

    // Setters
    setActiveConvId: (id) => set({ activeConvId: id }),
    setUnreadStartSeq: (seq) => set({ unreadStartSeq: seq }),
    setMentionJumpSeq: (seq) => set({ mentionJumpSeq: seq }),
    setUnreadBelowCount: (count) => set({ unreadBelowCount: count }),
    setUnreadDigestBanner: (banner) => set({ unreadDigestBanner: banner }),
    setReplyTarget: (msg) => set({ replyTarget: msg }),
    setShowPresenceModal: (open) => set({ showPresenceModal: open }),
    setViewingProfile: (profile) => set({ viewingProfile: profile }),
    setViewingBundle: (bundle) => set({ viewingBundle: bundle }),
    setReadDetailMsg: (msg) => set({ readDetailMsg: msg }),
    setLightboxUrl: (url) => set({ lightboxUrl: url }),

    requestConfirm: (req) =>
      new Promise<boolean>((resolve) => {
        if (confirmResolver) {
          confirmResolver(false);
        }
        confirmResolver = resolve;
        set({ confirmDialog: req });
      }),

    resolveConfirm: (ok) => {
      const resolver = confirmResolver;
      confirmResolver = null;
      set({ confirmDialog: null });
      resolver?.(ok);
    },

    applyTheme: (next) => {
      const prev = get().theme;
      const isSwitching = prev !== next;
      set({ theme: next });
      try {
        localStorage.setItem('im_theme', next);
      } catch {
        // ignore
      }
      if (typeof document !== 'undefined') {
        const root = document.documentElement;
        if (isSwitching) {
          root.classList.add('is-theme-switching');
        }
        root.setAttribute('data-theme', next);
        root.setAttribute('data-lg-theme', next);
        root.style.colorScheme = next;
        if (isSwitching && isTauriRuntime() && !getPopoutConversationIdFromUrl()) {
          void emitDesktopEvent('pulseim:theme-change', next);
        }
        if (isSwitching && typeof requestAnimationFrame === 'function') {
          requestAnimationFrame(() => {
            requestAnimationFrame(() => {
              root.setAttribute('data-theme', next);
              root.setAttribute('data-lg-theme', next);
              void root.offsetHeight;
              root.classList.remove('is-theme-switching');
            });
          });
        }
      }
    },

    toggleTheme: () => {
      get().applyTheme(get().theme === 'light' ? 'dark' : 'light');
    },

    toggleDemoMode: () => {
      if (isTauriRuntime() || !get().authConfig.showDemoMode) {
        set({ demoMode: false });
        localStorage.removeItem('im_demo_mode');
        return;
      }
      const next = !get().demoMode;
      set({ demoMode: next });
      localStorage.setItem('im_demo_mode', next ? '1' : '0');
      get().pushToast(
        next
          ? '已开启面试演练模式：显示双网关、断网模拟、#seq、幂等测试与 AI 观测'
          : '已切回日常纯净模式'
      );
    },

    toggleSound: () => {
      const next = !get().soundEnabled;
      set({ soundEnabled: next });
      localStorage.setItem('im_sound', next ? '1' : '0');
      if (next) {
        playMessageChime();
      }
    },

    toggleHoverActions: () => {
      const next = !get().hoverActionsEnabled;
      set({ hoverActionsEnabled: next });
      try {
        localStorage.setItem('im_hover_actions', next ? '1' : '0');
      } catch {
        // ignore storage errors
      }
      if (isTauriRuntime()) {
        void emitDesktopEvent('pulseim:hover-actions-change', next);
      }
      get().pushToast(
        next ? '已开启消息悬停快捷操作栏' : '已关闭消息悬停快捷操作栏（仍可右键消息操作）'
      );
    },

    toggleDesktopNotify: async () => {
      if (!get().desktopNotifyEnabled) {
        if (!isDesktopNotificationSupported()) {
          get().pushToast('当前浏览器不支持桌面系统通知', 'error');
          return;
        }
        const perm = await requestDesktopNotificationPermission();
        if (perm !== 'granted') {
          get().pushToast('未获得浏览器通知权限，请在地址栏右侧允许通知', 'error');
          set({ desktopNotifyEnabled: false });
          localStorage.setItem('im_desktop_notify', '0');
          return;
        }
        set({ desktopNotifyEnabled: true });
        localStorage.setItem('im_desktop_notify', '1');
        if (get().token) {
          void syncWebPushSubscription(get().token, getOrCreateDeviceIdentity().deviceId);
        }
        get().pushToast(
          isTauriRuntime() ? '已开启系统桌面通知' : '已开启桌面与离线推送通知（切后台时自动提醒）',
          'success'
        );
      } else {
        set({ desktopNotifyEnabled: false });
        localStorage.setItem('im_desktop_notify', '0');
        get().pushToast('已关闭浏览器桌面通知');
      }
    },

    setNavTab: (tab) => {
      if (get().navTab !== tab) {
        set({ navTab: tab });
      }
      if (tab === 'contacts') {
        void get().loadContactsData({ force: false });
      }
    },

    updateServerEndpoints: async (serverUrl, customWsUrl = '') => {
      const saved = saveServerEndpoints(serverUrl, customWsUrl);
      set({
        serverBaseUrl: saved.serverUrl,
        customWsUrl: getConfiguredCustomWsUrl(),
        wsUrl: saved.wsUrl
      });
      const rawCfg = await apiRequest<AuthConfig>('/api/auth/config', '');
      const cfg: AuthConfig = isTauriRuntime()
        ? { ...rawCfg, allowDemoQuickLogin: false, showDemoMode: false }
        : rawCfg;
      set({ authConfig: cfg });
      if (!cfg.showDemoMode) {
        set({ demoMode: false });
        localStorage.removeItem('im_demo_mode');
      }
    },

    loadAuthConfig: async () => {
      try {
        const rawCfg = await apiRequest<AuthConfig>('/api/auth/config', '');
        const cfg: AuthConfig = isTauriRuntime()
          ? { ...rawCfg, allowDemoQuickLogin: false, showDemoMode: false }
          : rawCfg;
        set({ authConfig: cfg });
        if (!cfg.showDemoMode) {
          set({ demoMode: false });
          localStorage.removeItem('im_demo_mode');
        }
      } catch {
        // keep safe defaults
      }
    },

    fetchCaptcha: async () => apiRequest<CaptchaResp>('/api/auth/captcha', ''),

    sendEmailCode: async (email, captchaId, captchaCode) =>
      apiRequest<SendEmailCodeResp>('/api/auth/email-code', '', {
        method: 'POST',
        body: JSON.stringify({ email, captchaId, captchaCode })
      }),

    sendPasswordResetCode: async (email, captchaId, captchaCode) =>
      apiRequest<SendEmailCodeResp>('/api/auth/password-reset/code', '', {
        method: 'POST',
        body: JSON.stringify({ email, captchaId, captchaCode })
      }),

    resetPasswordByEmail: async (payload) => {
      await apiRequest<void>('/api/auth/password-reset/confirm', '', {
        method: 'POST',
        body: JSON.stringify(payload)
      });
    },

    loadFriends: async (keyword = '') => {
      const token = get().token;
      if (!token) return [];
      const qs = keyword.trim() ? `?keyword=${encodeURIComponent(keyword.trim())}` : '';
      const list = await apiRequest<UserProfile[]>(`/api/friends${qs}`, token);
      if (!keyword.trim()) {
        set({ friends: list });
      }
      return list;
    },

    loadContactsData: async (opts) => {
      const token = get().token;
      if (!token) return;
      const force = opts?.force !== false;
      const now = Date.now();
      if (!force && lastContactsLoadedAt > 0 && now - lastContactsLoadedAt < 15_000) {
        return;
      }
      if (inflightContactsLoad) {
        return inflightContactsLoad;
      }
      inflightContactsLoad = (async () => {
        try {
          const [fList, rList, bList] = await Promise.all([
            apiRequest<UserProfile[]>('/api/friends', token),
            apiRequest<FriendRequestItem[]>('/api/friends/requests', token),
            apiRequest<UserProfile[]>('/api/friends/blocked', token)
          ]);
          lastContactsLoadedAt = Date.now();
          set({ friends: fList, friendRequests: rList, blockedUsers: bList });
        } catch {
          // ignore silent contacts load error
        } finally {
          inflightContactsLoad = null;
        }
      })();
      return inflightContactsLoad;
    },

    sendFriendRequest: async (targetUserId, remark = '') => {
      const res = await apiRequest<FriendRequestItem>('/api/friends/requests', get().token, {
        method: 'POST',
        body: JSON.stringify({ targetUserId, remark })
      });
      await get().loadContactsData();
      const vp = get().viewingProfile;
      if (vp && String(vp.id) === String(targetUserId)) {
        await get().openProfile(targetUserId);
      }
      get().pushToast(
        res.status === 'ACCEPTED' ? '双方互相申请，已成为好友！' : '好友申请已发送，等待对方同意',
        'success'
      );
    },

    acceptFriendRequest: async (requestId) => {
      const conv = await apiRequest<Conversation>(
        `/api/friends/requests/${encodeURIComponent(requestId)}/accept`,
        get().token,
        { method: 'POST' }
      );
      await Promise.all([get().loadContactsData(), get().loadConversations()]);
      get().pushToast('已通过好友申请，现在可以开始聊天了', 'success');
      if (conv?.id) {
        set({ navTab: 'chats' });
        await get().selectConversation(conv.id);
      }
    },

    rejectFriendRequest: async (requestId) => {
      await apiRequest<void>(
        `/api/friends/requests/${encodeURIComponent(requestId)}/reject`,
        get().token,
        { method: 'POST' }
      );
      await get().loadContactsData();
      get().pushToast('已拒绝该好友申请');
    },

    deleteFriend: async (friendId) => {
      await apiRequest<void>(`/api/friends/${encodeURIComponent(friendId)}`, get().token, {
        method: 'DELETE'
      });
      await get().loadContactsData();
      const vp = get().viewingProfile;
      if (vp && String(vp.id) === String(friendId)) {
        await get().openProfile(friendId);
      }
      get().pushToast('已解除好友关系');
    },

    blockUser: async (targetUserId) => {
      await apiRequest<void>(`/api/friends/${encodeURIComponent(targetUserId)}/block`, get().token, {
        method: 'POST'
      });
      await get().loadContactsData();
      const vp = get().viewingProfile;
      if (vp && String(vp.id) === String(targetUserId)) {
        await get().openProfile(targetUserId);
      }
      get().pushToast('已加入黑名单，将拒收对方私聊与好友申请');
    },

    unblockUser: async (targetUserId) => {
      await apiRequest<void>(`/api/friends/${encodeURIComponent(targetUserId)}/block`, get().token, {
        method: 'DELETE'
      });
      await get().loadContactsData();
      const vp = get().viewingProfile;
      if (vp && String(vp.id) === String(targetUserId)) {
        await get().openProfile(targetUserId);
      }
      get().pushToast('已移出黑名单', 'success');
    },

    loadMyLlmConfig: async () => {
      const token = get().token;
      if (!token) return null;
      try {
        const cfg = await apiRequest<UserLlmConfig>('/api/users/me/llm-config', token);
        set({ userLlmConfig: cfg });
        return cfg;
      } catch {
        return null;
      }
    },

    saveMyLlmConfig: async (payload) => {
      const cfg = await apiRequest<UserLlmConfig>('/api/users/me/llm-config', get().token, {
        method: 'PUT',
        body: JSON.stringify(payload)
      });
      set({ userLlmConfig: cfg });
      get().pushToast(
        payload.clearApiKey
          ? '已清除自定义 API Key，恢复使用公共 AI 服务'
          : cfg.enabled
            ? '自定义 AI 大模型（BYOK）已保存并启用'
            : 'AI 配置已保存（当前使用公共 AI 服务）',
        'success'
      );
      return cfg;
    },

    refreshMyProfile: async () => {
      const token = get().token;
      if (!token) return;
      try {
        const fresh = await apiRequest<UserProfile>('/api/users/me', token);
        persistAuthUserRaw(JSON.stringify(fresh));
        set((s) => ({
          currentUser: fresh,
          viewingProfile:
            s.viewingProfile && String(s.viewingProfile.id) === String(fresh.id) ? fresh : s.viewingProfile
        }));
      } catch {
        // ignore silent refresh failure
      }
    },

    openProfile: async (userId) => {
      const currentUser = get().currentUser;
      if (!currentUser) return;
      const isMe = !userId || String(userId) === String(currentUser.id);
      if (isMe) {
        set({ viewingProfile: { ...currentUser } });
        get().refreshMyProfile();
        return;
      }
      try {
        const profile = await apiRequest<UserProfile>(
          `/api/users/${encodeURIComponent(userId)}`,
          get().token
        );
        set({ viewingProfile: profile });
      } catch (e: any) {
        get().pushToast(e.message || '加载用户资料失败', 'error');
      }
    },

    uploadAvatarFile: async (file) => {
      if (file.size > 10 * 1024 * 1024) {
        throw new Error('头像图片不能超过 10MB');
      }
      const uploaded = await uploadFileWithInstantCheck(file, get().token);
      return uploaded.url;
    },

    updateMyProfile: async (payload) => {
      const updated = await apiRequest<UserProfile>('/api/users/me', get().token, {
        method: 'PUT',
        body: JSON.stringify(payload)
      });
      persistAuthUserRaw(JSON.stringify(updated));
      set((s) => ({
        currentUser: updated,
        viewingProfile:
          s.viewingProfile && String(s.viewingProfile.id) === String(updated.id) ? updated : s.viewingProfile,
        messages: s.messages.map((m) =>
          String(m.senderId) === String(updated.id)
            ? { ...m, senderNickname: updated.nickname, senderAvatar: updated.avatar }
            : m
        )
      }));
      const cid = get().activeConvId;
      if (cid) {
        get().loadActiveMembers(cid);
      }
      get().loadConversations();
      get().pushToast('个人资料已保存', 'success');
    },

    sendBindEmailCode: async (email) =>
      apiRequest<SendEmailCodeResp>('/api/users/me/email/code', get().token, {
        method: 'POST',
        body: JSON.stringify({ email })
      }),

    updateMyEmail: async (payload) => {
      const updated = await apiRequest<UserProfile>('/api/users/me/email', get().token, {
        method: 'PUT',
        body: JSON.stringify(payload)
      });
      persistAuthUserRaw(JSON.stringify(updated));
      set((s) => ({
        currentUser: updated,
        viewingProfile:
          s.viewingProfile && String(s.viewingProfile.id) === String(updated.id) ? updated : s.viewingProfile
      }));
      get().pushToast('绑定邮箱已更新', 'success');
    },

    changeMyPassword: async (oldPassword, newPassword) => {
      changingPassword = true;
      try {
        const refreshed = await apiRequest<AuthResponse>('/api/users/me/password', get().token, {
          method: 'PUT',
          body: JSON.stringify({ oldPassword, newPassword })
        });
        if (refreshed?.token) {
          persistAuthToken(refreshed.token);
          persistAuthUserRaw(JSON.stringify(refreshed.user));
          if (refreshed.refreshToken) {
            void persistSecureRefreshToken(refreshed.refreshToken);
          }
          set({ token: refreshed.token, currentUser: refreshed.user, manualOffline: false });
          clearRuntimeTimers();
          const prev = ws;
          ws = null;
          prev?.close();
          reconnectAttempt = 0;
          connectWs();
        }
        get().pushToast('登录密码已更新，其他设备旧会话已自动失效', 'success');
      } finally {
        window.setTimeout(() => {
          changingPassword = false;
        }, 1500);
      }
    },

    pushToast: (text, type = 'info', options) => {
      if (toastBridge) {
        toastBridge(text, type, options);
      } else {
        queuedToasts.push({ text, type, options });
      }
    },

    flashHighlightSeq: (seq) => {
      set({ highlightedSeq: seq });
      if (highlightTimer) window.clearTimeout(highlightTimer);
      highlightTimer = window.setTimeout(() => {
        set({ highlightedSeq: null });
      }, 2200);
    },

    setDraft: (convId, text) => {
      if (!convId) return;
      const next = { ...get().drafts };
      if (text.trim()) {
        next[convId] = text;
      } else {
        delete next[convId];
      }
      set({ drafts: next });
      try {
        localStorage.setItem(draftStorageKey(), JSON.stringify(next));
      } catch {
        // ignore storage quota errors
      }
    },

    getDraft: (convId) => get().drafts[convId] || '',

    login: async (payload) => {
      const dev = getOrCreateDeviceIdentity();
      const data = await apiRequest<AuthResponse>('/api/auth/login', '', {
        method: 'POST',
        body: JSON.stringify({
          account: payload.account,
          username: payload.account,
          password: payload.password,
          captchaId: payload.captchaId,
          captchaCode: payload.captchaCode,
          deviceId: dev.deviceId,
          platform: dev.platform,
          deviceName: dev.deviceName
        })
      });
      setAuthSession(data, {
        account: payload.account,
        rememberSession: payload.rememberSession !== false
      });
    },

    quickResumeLastAccount: async () => {
      try {
        const refreshToken = await loadSecureRefreshToken();
        if (!refreshToken) return false;
        const dev = getOrCreateDeviceIdentity();
        const data = await apiRequest<AuthResponse>('/api/auth/refresh', '', {
          method: 'POST',
          body: JSON.stringify({
            deviceId: dev.deviceId,
            refreshToken
          })
        });
        if (!data?.token || !data?.user) return false;
        setAuthSession(data, { rememberSession: true });
        return true;
      } catch {
        return false;
      }
    },

    register: async (payload) => {
      const dev = getOrCreateDeviceIdentity();
      const data = await apiRequest<AuthResponse>('/api/auth/register', '', {
        method: 'POST',
        body: JSON.stringify({
          ...payload,
          deviceId: dev.deviceId,
          platform: dev.platform,
          deviceName: dev.deviceName
        })
      });
      setAuthSession(data, {
        account: payload.email || payload.username,
        rememberSession: payload.rememberSession !== false
      });
    },

    logout: (reason) => {
      const prevToken = get().token;
      const prevUser = get().currentUser;
      const isForcedLogout = Boolean(reason && reason.trim());
      if (!isForcedLogout && prevUser) {
        const existingProfile = readLastLoginProfile();
        if (!existingProfile || existingProfile.username === prevUser.username) {
          saveLastLoginProfile({
            account: existingProfile?.account || prevUser.email || prevUser.username || '',
            nickname: prevUser.nickname || prevUser.username || '用户',
            username: prevUser.username || '',
            avatar: prevUser.avatar ?? null,
            rememberSession: existingProfile?.rememberSession !== false
          });
        }
      }
      const keepRefreshForQuickEnter =
        !isForcedLogout && readLastLoginProfile()?.rememberSession !== false;
      // 登出前尽力解绑当前浏览器的 Web Push 订阅，防止同机换号后仍收到上一个账号的离线推送
      if (prevToken && !isTauriRuntime() && typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
        void navigator.serviceWorker.getRegistration().then(async (reg) => {
          const sub = await reg?.pushManager?.getSubscription();
          if (sub) {
            const endpoint = sub.endpoint;
            await sub.unsubscribe().catch(() => {});
            await fetch(resolveApiUrl('/api/push/unsubscribe'), {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                Authorization: 'Bearer ' + prevToken
              },
              body: JSON.stringify({ endpoint })
            }).catch(() => {});
          }
        }).catch(() => {});
      }
      sessionEpoch++;
      missedPongs = 0;
      lastContactsLoadedAt = 0;
      inflightContactsLoad = null;
      if (isTauriRuntime()) {
        void emitDesktopEvent('pulseim:logout', true);
      }
      memoryThreadCache.clear();
      pendingReadWatermarks.clear();
      terminatedAgentTasks.clear();
      for (const t of cancelAgentTimers.values()) {
        window.clearTimeout(t);
      }
      cancelAgentTimers.clear();
      wsConnectNonce++;
      wsConnecting = false;
      clearRuntimeTimers();
      const currentSocket = ws;
      ws = null;
      if (currentSocket) {
        currentSocket.onopen = null;
        currentSocket.onclose = null;
        currentSocket.onmessage = null;
        currentSocket.close();
      }
      clearStoredAuthSession({ keepRefreshToken: keepRefreshForQuickEnter });
      clearE2eeRuntimeCaches();
      void syncDesktopUnreadCount(0);
      memoryThreadCache.clear();
      pendingReadWatermarks.clear();
      set({
        manualOffline: true,
        token: '',
        currentUser: null,
        navTab: 'chats',
        friends: [],
        blockedUsers: [],
        friendRequests: [],
        userLlmConfig: null,
        wsState: 'disconnected',
        wsStatusText: '未连接',
        wsRttMs: null,
        conversations: [],
        messages: [],
        messagesConvId: null,
        messagesLoading: false,
        activeConvId: null,
        activeMembers: [],
        activePins: [],
        activeJoinRequests: [],
        multiSelectMode: false,
        selectedMsgIds: [],
        viewingProfile: null,
        showPresenceModal: false,
        viewingBundle: null,
        readDetailMsg: null,
        lightboxUrl: null,
        devices: [],
        myE2eeFingerprint: '',
        peerE2eeKeys: {},
        agentStreams: {},
        approvalCards: [],
        popoutMessagesByConv: {},
        popoutMembersByConv: {},
        openPopoutConvIds: [],
        globalSearchResult: null,
        uploadProgress: null,
        authNotice: reason || ''
      });
      if (reason) {
        get().pushToast(reason, 'error');
      }
    },

    switchGateway: (url) => {
      sessionStorage.setItem('im_ws_url', url);
      set({ wsUrl: url, manualOffline: false });
      reconnectAttempt = 0;
      clearRuntimeTimers();
      ws?.close();
      connectWs();
      get().pushToast('已切换网关：' + (url.includes('9002') ? 'gateway-2 (:9002)' : 'gateway-1 (:9001)'));
    },

    toggleManualOffline: () => {
      if (!get().manualOffline) {
        clearRuntimeTimers();
        ws?.close();
        set({
          manualOffline: true,
          wsState: 'disconnected',
          wsStatusText: '已手动断网',
          wsRttMs: null
        });
        get().pushToast('已模拟断网，对方发消息后点「恢复联网」即可验证增量同步');
      } else {
        set({ manualOffline: false });
        reconnectAttempt = 0;
        connectWs();
      }
    },

    connectWs,

    loadConversations: async () => {
      const token = get().token;
      if (!token) return;
      try {
        const list = await apiRequest<Conversation[]>('/api/conversations', token);
        set({ conversations: list });
      } catch (e) {
        console.error('加载会话失败:', e);
      }
    },

    loadActiveMembers: async (convId) => {
      const token = get().token;
      if (!token) return;
      try {
        const fetched = await apiRequest<ConversationMember[]>(
          `/api/conversations/${encodeURIComponent(convId)}/members`,
          token
        );
        const cur = get();
        const prev = cur.activeConvId === convId ? cur.activeMembers : cur.popoutMembersByConv[convId];
        const list = mergeMembersMonotonic(convId, prev, fetched);
        if (memoryThreadCache.has(convId)) {
          writeMemoryThreadCache(convId, { members: list });
        }
        const updateActive = cur.activeConvId === convId && !areMembersEquivalent(cur.activeMembers, list);
        const hasPopout = Boolean(cur.popoutMembersByConv[convId]);
        const updatePopout = hasPopout && !areMembersEquivalent(cur.popoutMembersByConv[convId] || [], list);
        if (updateActive || updatePopout) {
          set((s) => ({
            ...(updateActive ? { activeMembers: list } : {}),
            ...(updatePopout ? { popoutMembersByConv: { ...s.popoutMembersByConv, [convId]: list } } : {})
          }));
        }
        if (isTauriRuntime() && !getPopoutConversationIdFromUrl() && cur.openPopoutConvIds.includes(convId)) {
          void emitDesktopEvent('pulseim:ws-members-sync', { conversationId: convId, members: list });
        }
      } catch (e) {
        console.error('加载成员列表失败:', e);
      }
    },

    loadActivePins: async (convId) => {
      const token = get().token;
      if (!token) return;
      try {
        const list = await apiRequest<PinnedMessage[]>(
          `/api/conversations/${encodeURIComponent(convId)}/pins`,
          token
        );
        if (memoryThreadCache.has(convId)) {
          writeMemoryThreadCache(convId, { pins: list });
        }
        const cur = get();
        if (cur.activeConvId === convId && !arePinsEquivalent(cur.activePins, list)) {
          set({ activePins: list });
        }
      } catch (e) {
        console.error('加载置顶消息失败:', e);
      }
    },

    searchUsers: async (keyword) =>
      apiRequest<UserProfile[]>(`/api/users/search?keyword=${encodeURIComponent(keyword)}`, get().token),

    startDirect: async (targetUserId) => {
      const conv = await apiRequest<Conversation>('/api/conversations/direct', get().token, {
        method: 'POST',
        body: JSON.stringify({ targetUserId })
      });
      await get().loadConversations();
      await get().selectConversation(conv.id);
    },

    createGroup: async (title, memberIds) => {
      const conv = await apiRequest<Conversation>('/api/conversations/group', get().token, {
        method: 'POST',
        body: JSON.stringify({ title, memberIds })
      });
      await get().loadConversations();
      await get().selectConversation(conv.id);
      get().pushToast('群聊创建成功', 'success');
    },

    updateConvPreferences: async (convId, prefs) => {
      await apiRequest<void>(`/api/conversations/${encodeURIComponent(convId)}/preferences`, get().token, {
        method: 'POST',
        body: JSON.stringify(prefs)
      });
      await get().loadConversations();
      if (prefs.groupNickname !== undefined && get().activeConvId === convId) {
        await get().loadActiveMembers(convId);
      }
      if (prefs.pinned !== undefined) {
        get().pushToast(prefs.pinned ? '已置顶会话' : '已取消置顶', 'success');
      } else if (prefs.muted !== undefined) {
        get().pushToast(prefs.muted ? '已开启消息免打扰' : '已关闭消息免打扰', 'success');
      } else if (prefs.groupRemark !== undefined) {
        get().pushToast(prefs.groupRemark.trim() ? '群聊备注已保存（仅自己可见）' : '已清空群聊备注', 'success');
      } else if (prefs.groupNickname !== undefined) {
        get().pushToast(prefs.groupNickname.trim() ? '本群昵称已更新' : '已恢复默认昵称', 'success');
      } else if (prefs.showMemberNickname !== undefined) {
        get().pushToast(prefs.showMemberNickname ? '已开启显示群成员昵称' : '已隐藏群成员昵称');
      }
    },

    updateGroupAnnouncement: async (convId, announcement) => {
      await apiRequest<void>(`/api/conversations/${encodeURIComponent(convId)}/announcement`, get().token, {
        method: 'PUT',
        body: JSON.stringify({ announcement })
      });
      await get().loadConversations();
      get().pushToast(announcement.trim() ? '群公告已发布并通知全群成员' : '群公告已清空', 'success');
    },

    updateGroupSettings: async (convId, settings) => {
      await apiRequest<void>(`/api/conversations/${encodeURIComponent(convId)}/settings`, get().token, {
        method: 'PUT',
        body: JSON.stringify(settings)
      });
      await get().loadConversations();
      if (settings.joinApprovalRequired !== undefined) {
        get().pushToast(
          settings.joinApprovalRequired ? '已开启「进群需要群主/群管理员确认」' : '已关闭进群确认',
          'success'
        );
      }
    },

    loadActiveJoinRequests: async (convId) => {
      const token = get().token;
      if (!token) return;
      try {
        const list = await apiRequest<GroupJoinRequestItem[]>(
          `/api/conversations/${encodeURIComponent(convId)}/join-requests`,
          token
        );
        if (get().activeConvId === convId) {
          set({ activeJoinRequests: list });
        }
      } catch {
        if (get().activeConvId === convId) {
          set({ activeJoinRequests: [] });
        }
      }
    },

    approveJoinRequest: async (convId, requestId) => {
      await apiRequest<void>(
        `/api/conversations/${encodeURIComponent(convId)}/join-requests/${encodeURIComponent(requestId)}/approve`,
        get().token,
        { method: 'POST' }
      );
      await Promise.all([
        get().loadActiveJoinRequests(convId),
        get().loadActiveMembers(convId),
        get().loadConversations()
      ]);
      get().pushToast('已同意入群申请', 'success');
    },

    rejectJoinRequest: async (convId, requestId) => {
      await apiRequest<void>(
        `/api/conversations/${encodeURIComponent(convId)}/join-requests/${encodeURIComponent(requestId)}/reject`,
        get().token,
        { method: 'POST' }
      );
      await Promise.all([get().loadActiveJoinRequests(convId), get().loadConversations()]);
      get().pushToast('已拒绝入群申请');
    },

    isStealthForConv: (convId) => {
      const { presenceSettings, conversations } = get();
      if (presenceSettings.mode === 'NONE') return true;
      const conv = conversations.find((c) => c.id === convId);
      if (conv && typeof conv.stealthActive === 'boolean') {
        return conv.stealthActive;
      }
      if (conv && conv.type === 1 && conv.peerUserId) {
        if (presenceSettings.mode === 'EXCEPT') {
          return presenceSettings.exceptUserIds.includes(String(conv.peerUserId));
        }
        if (presenceSettings.mode === 'ONLY') {
          return !presenceSettings.onlyUserIds.includes(String(conv.peerUserId));
        }
      }
      return false;
    },

    loadMyPresence: async () => {
      const token = get().token;
      if (!token) return null;
      try {
        const cfg = await apiRequest<PresenceSettings>('/api/users/me/presence', token);
        const normalized: PresenceSettings = {
          mode: cfg.mode || 'ALL',
          exceptUserIds: (cfg.exceptUserIds || []).map(String),
          onlyUserIds: (cfg.onlyUserIds || []).map(String)
        };
        set({ presenceSettings: normalized });
        return normalized;
      } catch {
        return null;
      }
    },

    saveMyPresence: async (payload) => {
      const saved = await apiRequest<PresenceSettings>('/api/users/me/presence', get().token, {
        method: 'PUT',
        body: JSON.stringify(payload)
      });
      const normalized: PresenceSettings = {
        mode: saved.mode || 'ALL',
        exceptUserIds: (saved.exceptUserIds || []).map(String),
        onlyUserIds: (saved.onlyUserIds || []).map(String)
      };
      set({ presenceSettings: normalized });
      await get().loadConversations();
      const label =
        normalized.mode === 'NONE'
          ? '已切换为「全员隐身」，查看消息不会触发已读'
          : normalized.mode === 'EXCEPT'
            ? `已保存「不给谁看」（已屏蔽 ${normalized.exceptUserIds.length} 人）`
            : normalized.mode === 'ONLY'
              ? `已保存「部分可见」（仅 ${normalized.onlyUserIds.length} 人可见在线）`
              : '已开启在线状态（所有人可见）';
      get().pushToast(label, 'success');
      return normalized;
    },

    markConvAsReadManual: async (convId) => {
      try {
        const wasStealth = get().isStealthForConv(convId);
        await apiRequest<void>(`/api/conversations/${encodeURIComponent(convId)}/read`, get().token, {
          method: 'POST'
        });
        await get().loadConversations();
        get().pushToast(wasStealth ? '已手动标为已读（对方已收到已读状态）' : '已标为已读', 'success');
      } catch (e: any) {
        get().pushToast(e.message || '标为已读失败', 'error');
      }
    },

    markConvAsUnreadManual: async (convId) => {
      try {
        await apiRequest<void>(`/api/conversations/${encodeURIComponent(convId)}/unread`, get().token, {
          method: 'POST'
        });
        await get().loadConversations();
        get().pushToast('已标为未读');
      } catch (e: any) {
        get().pushToast(e.message || '标为未读失败', 'error');
      }
    },

    deleteConversationForMe: async (convId) => {
      try {
        await apiRequest<void>(`/api/conversations/${encodeURIComponent(convId)}`, get().token, {
          method: 'DELETE'
        });
        const user = get().currentUser;
        if (user) {
          await clearCachedMessages(user.id, convId);
        }
        get().setDraft(convId, '');
        memoryThreadCache.delete(convId);
        set((s) => {
          const isCurrent = s.activeConvId === convId;
          return {
            conversations: s.conversations.filter((c) => c.id !== convId),
            ...(isCurrent
              ? {
                  activeConvId: null,
                  messages: [],
                  messagesConvId: null,
                  messagesLoading: false,
                  activeMembers: [],
                  activePins: [],
                  activeJoinRequests: [],
                  replyTarget: null,
                  unreadDigestBanner: null,
                  mentionJumpSeq: null
                }
              : {})
          };
        });
        await get().loadConversations();
        get().pushToast('已删除该聊天');
      } catch (e: any) {
        get().pushToast(e.message || '删除聊天失败', 'error');
      }
    },

    inviteGroupMembers: async (convId, memberIds) => {
      const res = await apiRequest<InviteMembersResult>(
        `/api/conversations/${encodeURIComponent(convId)}/members`,
        get().token,
        {
          method: 'POST',
          body: JSON.stringify({ memberIds })
        }
      );
      await get().loadActiveMembers(convId);
      await get().loadConversations();
      if (res?.pendingApprovalCount > 0 && res.joinedCount === 0) {
        get().pushToast(res.message || '已提交入群申请，等待群主或群管理员确认', 'info');
      } else {
        get().pushToast(res?.message || '已邀请新成员入群', 'success');
      }
      return res;
    },

    kickGroupMember: async (convId, targetUserId) => {
      await apiRequest<void>(
        `/api/conversations/${encodeURIComponent(convId)}/members/${encodeURIComponent(targetUserId)}`,
        get().token,
        { method: 'DELETE' }
      );
      await get().loadActiveMembers(convId);
      await get().loadConversations();
      get().pushToast('已移出该群成员');
    },

    leaveGroup: async (convId) => {
      await apiRequest<void>(`/api/conversations/${encodeURIComponent(convId)}/leave`, get().token, {
        method: 'POST'
      });
      memoryThreadCache.delete(convId);
      if (get().activeConvId === convId) {
        set({
          activeConvId: null,
          messages: [],
          messagesConvId: null,
          messagesLoading: false,
          activeMembers: [],
          activePins: []
        });
      }
      await get().loadConversations();
      get().pushToast('已退出群聊');
    },

    renameGroup: async (convId, title) => {
      await apiRequest<void>(`/api/conversations/${encodeURIComponent(convId)}/title`, get().token, {
        method: 'PUT',
        body: JSON.stringify({ title })
      });
      await get().loadConversations();
      get().pushToast('群名称已更新', 'success');
    },

    selectConversation: async (convId) => {
      const prevState = get();
      if (prevState.activeConvId && prevState.messagesConvId === prevState.activeConvId) {
        writeMemoryThreadCache(prevState.activeConvId, {
          messages: prevState.messages,
          hasMoreHistory: prevState.hasMoreHistory,
          pins: prevState.activePins,
          members: prevState.activeMembers
        });
      }

      const targetConv = prevState.conversations.find((c) => c.id === convId);
      const unreadStartSeq = targetConv && targetConv.unreadCount > 0 ? targetConv.lastReadSeq || 0 : null;
      const unreadDigestBanner =
        targetConv && targetConv.unreadCount >= 3
          ? {
              conversationId: convId,
              afterSeq: targetConv.lastReadSeq || 0,
              count: targetConv.unreadCount
            }
          : null;

      const memHit: MemoryThreadEntry | undefined =
        prevState.activeConvId === convId && prevState.messagesConvId === convId
          ? {
              messages: prevState.messages,
              hasMoreHistory: prevState.hasMoreHistory,
              pins: prevState.activePins,
              members: prevState.activeMembers
            }
          : memoryThreadCache.get(convId);

      set({
        unreadStartSeq,
        unreadDigestBanner,
        mentionJumpSeq: targetConv?.mentionSeq || null,
        activeConvId: convId,
        messages: memHit ? memHit.messages : [],
        messagesConvId: memHit ? convId : null,
        messagesLoading: !memHit,
        replyTarget: null,
        typingHint: '',
        unreadBelowCount: 0,
        hasMoreHistory: memHit ? memHit.hasMoreHistory : true,
        searchResults: [],
        syncNotice: '',
        activeMembers: memHit?.members ? memHit.members : [],
        activePins: memHit?.pins ? memHit.pins : [],
        activeJoinRequests: [],
        multiSelectMode: false,
        selectedMsgIds: []
      });

      get().loadActiveMembers(convId);
      get().loadActivePins(convId);

      const user = get().currentUser;
      const loadOutboxForConv = async (): Promise<ChatMessage[]> => {
        if (!user) return [];
        const allOutbox = await loadUserOutbox(user.id);
        const convPending = allOutbox.filter((o) => o.conversationId === convId);
        if (!convPending.length) return [];
        const mapped: ChatMessage[] = convPending.map((o) => ({
          conversationId: o.conversationId,
          senderId: user.id,
          senderNickname: user.nickname,
          senderAvatar: user.avatar || '',
          clientMsgId: o.clientMsgId,
          seq: 0,
          msgType: o.msgType,
          content: o.content,
          replyToMsgId: o.replyToMsgId || null,
          extra: o.extra || null,
          atUserIds: o.atUserIds || [],
          reactions: [],
          status: 1,
          createdAt: o.createdAt,
          localStatus: 'failed'
        }));
        return decryptListIfNeeded(mapped);
      };

      // 仅在内存热缓存未命中时读取 IndexedDB，避免已就绪会话在过渡中途被本地缓存二次覆写
      if (user && !memHit) {
        const cachedRaw = await loadCachedMessages(user.id, convId);
        const cached = await decryptListIfNeeded(cachedRaw);
        const pending = await loadOutboxForConv();
        if (get().activeConvId === convId) {
          let merged = cached;
          for (const p of pending) {
            merged = mergeMessageIntoList(merged, p).next;
          }
          if (merged.length > 0) {
            const cachedHasMore = cached.length >= 30;
            writeMemoryThreadCache(convId, { messages: merged, hasMoreHistory: cachedHasMore });
            set({
              messages: merged,
              messagesConvId: convId,
              messagesLoading: false,
              hasMoreHistory: cachedHasMore
            });
          }
        }
      }

      if (targetConv?.type === 1 && targetConv.peerUserId && get().token) {
        void fetchPeerE2eeKey(targetConv.peerUserId, get().token).then((info) => {
          set((s) => ({ peerE2eeKeys: { ...s.peerE2eeKeys, [targetConv.peerUserId!]: info } }));
        });
      }

      try {
        const remoteRaw = await apiRequest<ChatMessage[]>(
          `/api/messages/history?conversationId=${encodeURIComponent(convId)}&limit=30`,
          get().token
        );
        const remote = await decryptListIfNeeded(remoteRaw);
        const pending = await loadOutboxForConv();
        if (get().activeConvId !== convId) return;
        let combined = remote;
        for (const p of pending) {
          combined = mergeMessageIntoList(combined, p).next;
        }
        const nextHasMore = remote.length >= 30;
        const curState = get();
        writeMemoryThreadCache(convId, {
          messages: combined,
          hasMoreHistory: nextHasMore,
          pins: curState.activePins,
          members: curState.activeMembers
        });
        const needsUpdate =
          curState.messagesConvId !== convId ||
          curState.messagesLoading ||
          curState.hasMoreHistory !== nextHasMore ||
          !areMessageListsEquivalent(curState.messages, combined);
        if (needsUpdate) {
          set({
            messages: combined,
            messagesConvId: convId,
            messagesLoading: false,
            hasMoreHistory: nextHasMore
          });
        }
        if (user) {
          safeCacheConversationMessages(user.id, convId, remote);
        }
        if (!get().isStealthForConv(convId)) {
          const maxSeq = getMaxLoadedSeq();
          if (maxSeq > 0) {
            sendMsgAck(convId, maxSeq);
          } else if (targetConv && targetConv.unreadCount > 0) {
            await apiRequest<void>(`/api/conversations/${encodeURIComponent(convId)}/read`, get().token, {
              method: 'POST'
            }).catch(() => {});
          }
        }
        window.setTimeout(() => get().loadConversations(), 150);
        get().loadAgentMetrics();
      } catch (e: any) {
        if (get().activeConvId === convId) {
          set({ messagesConvId: convId, messagesLoading: false });
        }
        get().pushToast('加载消息失败：' + e.message, 'error');
      }
    },

    loadOlderMessages: async () => {
      const { activeConvId, loadingOlder, hasMoreHistory, token, currentUser } = get();
      if (!activeConvId || loadingOlder || !hasMoreHistory) return 0;
      const cursor = getMinLoadedSeq();
      if (cursor <= 1) {
        set({ hasMoreHistory: false });
        return 0;
      }
      set({ loadingOlder: true });
      try {
        const olderRaw = await apiRequest<ChatMessage[]>(
          `/api/messages/history?conversationId=${encodeURIComponent(activeConvId)}&beforeSeq=${cursor}&limit=30`,
          token
        );
        const older = await decryptListIfNeeded(olderRaw);
        if (get().activeConvId !== activeConvId) return 0;
        if (older.length < 30) {
          set({ hasMoreHistory: false });
        }
        if (older.length > 0) {
          let addedCount = 0;
          set((s) => {
            const existingSeqs = new Set(s.messages.map((m) => m.seq));
            const uniqueOlder = older.filter((m) => !existingSeqs.has(m.seq));
            addedCount = uniqueOlder.length;
            return { messages: [...uniqueOlder, ...s.messages] };
          });
          if (currentUser) {
            cacheConversationMessages(currentUser.id, activeConvId, get().messages);
          }
          return addedCount;
        }
        return 0;
      } catch (e: any) {
        get().pushToast('加载更早历史失败：' + e.message, 'error');
        return 0;
      } finally {
        set({ loadingOlder: false });
      }
    },

    sendTypingSignal: () => {
      const activeConvId = get().activeConvId;
      if (!activeConvId || !ws || ws.readyState !== WebSocket.OPEN) return;
      const now = Date.now();
      if (now - lastTypingSentAt < 2000) return;
      lastTypingSentAt = now;
      ws.send(
        JSON.stringify({
          type: 'TYPING',
          requestId: 'typ-' + now,
          timestamp: now,
          data: { conversationId: activeConvId, typing: true }
        })
      );
    },

    sendChatMessage: (content, options) => {
      const { activeConvId, currentUser, replyTarget, conversations, e2eeEnabledConvs, token } = get();
      const targetConvId = options?.conversationId || activeConvId;
      if (!targetConvId || !currentUser) {
        get().pushToast('请先选择一个会话', 'error');
        return false;
      }

      const rawMsgType = options?.msgType || 'TEXT';
      const targetConv = conversations.find((c) => c.id === targetConvId);
      const useE2ee =
        rawMsgType === 'TEXT' &&
        targetConv?.type === 1 &&
        Boolean(targetConv.peerUserId) &&
        Boolean(e2eeEnabledConvs[targetConvId]);
      const finalMsgType = useE2ee ? 'E2EE_TEXT' : rawMsgType;

      const clientMsgId =
        options?.clientMsgId || 'c-' + Date.now() + '-' + Math.random().toString(36).slice(2, 7);
      const mentionAgent = finalMsgType === 'TEXT' && content.toLowerCase().includes('@ai');
      const isCurrentConv = targetConvId === activeConvId;
      const reply = isCurrentConv ? replyTarget : null;
      const isWsOpen = Boolean(ws && ws.readyState === WebSocket.OPEN);
      const createdAt = Date.now();

      const replyPreview = reply
        ? reply.msgType === 'E2EE_TEXT'
          ? '[私密加密消息]'
          : reply.msgType === 'IMAGE'
            ? '[图片]'
            : reply.msgType === 'AUDIO'
              ? '[语音]'
              : reply.msgType === 'VIDEO'
                ? '[视频]'
                : reply.content.slice(0, 50)
        : null;
      const replyThumb = extractImageThumbFromMessage(reply);
      const replyType = reply && reply.status !== 2 ? reply.msgType : null;

      // 若当前处于 Tauri 独立子窗（复用主窗 WebSocket），经事件总线转交主窗发送
      const isPopoutChildWindow = isTauriRuntime() && Boolean(getPopoutConversationIdFromUrl());
      if (isPopoutChildWindow && (!ws || ws.readyState !== WebSocket.OPEN)) {
        const optimistic: ChatMessage = {
          conversationId: targetConvId,
          senderId: currentUser.id,
          senderNickname: currentUser.nickname,
          senderAvatar: currentUser.avatar || '',
          clientMsgId,
          seq: 0,
          msgType: finalMsgType,
          content,
          replyToMsgId: reply?.id || null,
          replyToSender: reply?.senderNickname || null,
          replyToContent: replyPreview,
          replyToMsgType: replyType,
          replyToThumbnailUrl: replyThumb,
          extra: options?.extra || null,
          atUserIds: options?.atUserIds || [],
          reactions: [],
          status: 1,
          createdAt,
          localStatus: 'sending'
        };
        set((s) => ({
          popoutMessagesByConv: {
            ...s.popoutMessagesByConv,
            [targetConvId]: [...(s.popoutMessagesByConv[targetConvId] || []), optimistic]
          }
        }));
        void emitDesktopEvent('pulseim:popout-send', {
          conversationId: targetConvId,
          clientMsgId,
          content,
          msgType: rawMsgType,
          extra: options?.extra,
          atUserIds: options?.atUserIds
        });
        return true;
      }

      if (isCurrentConv || get().popoutMessagesByConv[targetConvId]) {
        const optimistic: ChatMessage = {
          conversationId: targetConvId,
          senderId: currentUser.id,
          senderNickname: currentUser.nickname,
          senderAvatar: currentUser.avatar || '',
          clientMsgId,
          seq: 0,
          msgType: finalMsgType,
          content,
          replyToMsgId: reply?.id || null,
          replyToSender: reply?.senderNickname || null,
          replyToContent: replyPreview,
          replyToMsgType: replyType,
          replyToThumbnailUrl: replyThumb,
          extra: options?.extra || null,
          atUserIds: options?.atUserIds || [],
          reactions: [],
          status: 1,
          createdAt,
          localStatus: isWsOpen ? 'sending' : 'failed'
        };
        set((s) => {
          const nextCurrent = isCurrentConv ? trimLiveMessageList([...s.messages, optimistic]) : null;
          const prevPopout = s.popoutMessagesByConv[targetConvId];
          const nextPopout = prevPopout ? [...prevPopout, optimistic] : null;
          const trimmedPopout = Boolean(nextPopout && nextPopout.length > MAX_POPOUT_MESSAGES);
          return {
            ...(nextCurrent
              ? {
                  messages: nextCurrent.list,
                  ...(nextCurrent.trimmed ? { hasMoreHistory: true } : {})
                }
              : {}),
            ...(nextPopout
              ? {
                  popoutMessagesByConv: {
                    ...s.popoutMessagesByConv,
                    [targetConvId]: trimmedPopout ? nextPopout.slice(-MAX_POPOUT_MESSAGES) : nextPopout
                  },
                  ...(trimmedPopout
                    ? { popoutHasMoreByConv: { ...s.popoutHasMoreByConv, [targetConvId]: true } }
                    : {})
                }
              : {})
          };
        });
        if (isCurrentConv) {
          set({ replyTarget: null });
        }
        get().setDraft(targetConvId, '');
      }

      const dispatchFrame = (wireContent: string, wireMsgType: string, wireMentionAgent: boolean) => {
        const outboxItem: OutboxItem = {
          clientMsgId,
          userId: currentUser.id,
          conversationId: targetConvId,
          msgType: wireMsgType,
          content: wireContent,
          replyToMsgId: reply?.id || null,
          extra: options?.extra || undefined,
          atUserIds: options?.atUserIds || [],
          mentionAgent: wireMentionAgent,
          createdAt
        };
        void saveOutboxItem(outboxItem);

        if (ws && ws.readyState === WebSocket.OPEN) {
          const pkt = {
            type: 'CHAT_SEND',
            requestId: clientMsgId,
            timestamp: Date.now(),
            data: {
              conversationId: targetConvId,
              clientMsgId,
              msgType: wireMsgType,
              content: wireContent,
              replyToMsgId: reply?.id || null,
              extra: options?.extra || null,
              atUserIds: options?.atUserIds || [],
              mentionAgent: wireMentionAgent
            }
          };
          ws.send(JSON.stringify(pkt));
          if (options?.duplicateTest) {
            ws.send(JSON.stringify(pkt));
            get().pushToast('已使用同一 clientMsgId 连发 2 次，验证服务端双重幂等去重');
          }
          // 10 秒未收到 SERVER_ACK 自动降级为发送失败，用户可点击重发或等待重连自动补发
          window.setTimeout(() => {
            set((s) => ({
              messages: s.messages.map((m) =>
                m.clientMsgId === clientMsgId && m.localStatus === 'sending'
                  ? { ...m, localStatus: 'failed' as const }
                  : m
              )
            }));
          }, 10000);
        } else {
          set((s) => ({
            messages: s.messages.map((m) =>
              m.clientMsgId === clientMsgId ? { ...m, localStatus: 'failed' as const } : m
            )
          }));
          get().pushToast('当前网络离线，消息已写入本地发件箱，恢复联网后将自动重发', 'info');
        }
      };

      if (useE2ee && targetConv?.peerUserId) {
        const peerId = targetConv.peerUserId;
        void (async () => {
          try {
            let peerKey = get().peerE2eeKeys[peerId];
            if (!peerKey && token) {
              peerKey = await fetchPeerE2eeKey(peerId, token, true);
              set((s) => ({ peerE2eeKeys: { ...s.peerE2eeKeys, [peerId]: peerKey } }));
            }
            if (!peerKey?.publicKeyJwk) {
              set((s) => ({
                messages: s.messages.map((m) =>
                  m.clientMsgId === clientMsgId ? { ...m, localStatus: 'failed' as const } : m
                )
              }));
              get().pushToast('对方尚未登录新版客户端生成端到端公钥，请先关闭私密加密或提醒对方上线', 'error');
              return;
            }
            const cipherEnvelope = await encryptE2eeMessage(
              currentUser.id,
              peerKey.publicKeyJwk,
              content,
              targetConvId
            );
            dispatchFrame(cipherEnvelope, 'E2EE_TEXT', false);
          } catch (err: any) {
            set((s) => ({
              messages: s.messages.map((m) =>
                m.clientMsgId === clientMsgId ? { ...m, localStatus: 'failed' as const } : m
              )
            }));
            get().pushToast('端到端加密失败：' + (err?.message || '未知错误'), 'error');
          }
        })();
        return true;
      }

      dispatchFrame(content, finalMsgType, mentionAgent);
      return true;
    },

    sendFileMessage: async (file, opts) => {
      const targetConvId = opts?.conversationId || get().activeConvId;
      if (!targetConvId) {
        get().pushToast('请先选择一个会话再发送媒体或文件', 'error');
        return;
      }
      if (file.size > 100 * 1024 * 1024) {
        get().pushToast('单个文件不能超过 100MB', 'error');
        return;
      }
      try {
        set({ uploadProgress: { fileName: file.name, percent: 1 } });
        const uploaded = await uploadFileWithInstantCheck(file, get().token, {
          durationSec: opts?.durationSec,
          onProgress: (percent) => {
            set({ uploadProgress: { fileName: file.name, percent } });
          }
        });
        const ct = (uploaded.contentType || file.type || '').toLowerCase();
        const detectedType: 'IMAGE' | 'AUDIO' | 'VIDEO' | 'FILE' =
          opts?.forceMsgType ||
          (ct.startsWith('image/')
            ? 'IMAGE'
            : ct.startsWith('audio/')
              ? 'AUDIO'
              : ct.startsWith('video/')
                ? 'VIDEO'
                : 'FILE');

        const meta: FileMeta = {
          url: uploaded.url,
          thumbnailUrl: uploaded.thumbnailUrl,
          fileName: uploaded.fileName,
          fileSize: uploaded.fileSize,
          contentType: uploaded.contentType,
          storageType: uploaded.storageType,
          instantHit: uploaded.instantHit,
          durationSec: uploaded.durationSec ?? opts?.durationSec,
          transcript: opts?.transcript?.trim() || undefined
        };

        const bodyContent =
          detectedType === 'IMAGE'
            ? uploaded.url
            : detectedType === 'AUDIO'
              ? `[语音] ${meta.durationSec ? `${meta.durationSec}"` : ''}`.trim()
              : detectedType === 'VIDEO'
                ? uploaded.fileName
                : uploaded.fileName;

        get().sendChatMessage(bodyContent, {
          conversationId: targetConvId,
          msgType: detectedType,
          extra: JSON.stringify(meta)
        });
        if (uploaded.instantHit) {
          get().pushToast(`命中 SHA-256 秒传（${uploaded.storageType}），零流量极速发送`, 'success');
        } else if (detectedType !== 'AUDIO') {
          get().pushToast(`上传成功（${uploaded.storageType}）`, 'success');
        }
      } catch (e: any) {
        get().pushToast('上传失败：' + e.message, 'error');
      } finally {
        set({ uploadProgress: null });
      }
    },

    sendAudioMessage: async (blob, durationSec, transcript, conversationId) => {
      const ext = blob.type.includes('ogg') ? 'ogg' : blob.type.includes('mp4') ? 'm4a' : 'webm';
      const file = new File([blob], `voice-${Date.now()}.${ext}`, {
        type: blob.type || 'audio/webm'
      });
      await get().sendFileMessage(file, {
        durationSec: Math.max(1, Math.round(durationSec)),
        forceMsgType: 'AUDIO',
        conversationId,
        transcript
      });
    },

    transcribeAudioMessage: async (msgId) => {
      const resp = await apiRequest<{ transcript: string }>(
        `/api/messages/${encodeURIComponent(msgId)}/transcribe`,
        get().token,
        { method: 'POST' }
      );
      const transcript = (resp?.transcript || '').trim();
      if (!transcript) {
        throw new Error('未能识别出有效语音内容');
      }
      // 同步回填本地消息 extra 缓存，后续再次展开零延迟
      const patchMsg = (m: ChatMessage): ChatMessage => {
        if (String(m.id) !== String(msgId)) return m;
        try {
          const parsed = m.extra ? JSON.parse(m.extra) : {};
          return { ...m, extra: JSON.stringify({ ...parsed, transcript }) };
        } catch {
          return m;
        }
      };
      set((s) => {
        const nextPopouts: Record<string, ChatMessage[]> = {};
        for (const [cid, list] of Object.entries(s.popoutMessagesByConv)) {
          nextPopouts[cid] = list.map(patchMsg);
        }
        return {
          messages: s.messages.map(patchMsg),
          popoutMessagesByConv: nextPopouts
        };
      });
      return transcript;
    },

    registerPopoutConv: (convId) => {
      if (!convId) return;
      set((s) => ({
        openPopoutConvIds: s.openPopoutConvIds.includes(convId)
          ? s.openPopoutConvIds
          : [...s.openPopoutConvIds, convId]
      }));
    },

    unregisterPopoutConv: (convId) => {
      if (!convId) return;
      set((s) => {
        const nextMsgs = { ...s.popoutMessagesByConv };
        const nextMembers = { ...s.popoutMembersByConv };
        const nextMore = { ...s.popoutHasMoreByConv };
        delete nextMsgs[convId];
        delete nextMembers[convId];
        delete nextMore[convId];
        return {
          openPopoutConvIds: s.openPopoutConvIds.filter((id) => id !== convId),
          popoutMessagesByConv: nextMsgs,
          popoutMembersByConv: nextMembers,
          popoutHasMoreByConv: nextMore
        };
      });
    },

    loadPopoutThread: async (convId) => {
      if (!convId) return;
      const cur = get();
      const mem =
        cur.activeConvId === convId && cur.messagesConvId === convId
          ? { messages: cur.messages, hasMoreHistory: cur.hasMoreHistory, members: cur.activeMembers }
          : memoryThreadCache.get(convId);

      if (mem) {
        set((s) => ({
          popoutMessagesByConv: { ...s.popoutMessagesByConv, [convId]: mem.messages },
          popoutHasMoreByConv: { ...s.popoutHasMoreByConv, [convId]: mem.hasMoreHistory },
          ...(mem.members
            ? { popoutMembersByConv: { ...s.popoutMembersByConv, [convId]: mem.members } }
            : {})
        }));
      } else {
        set((s) => ({
          popoutMessagesByConv: { ...s.popoutMessagesByConv, [convId]: s.popoutMessagesByConv[convId] || [] }
        }));
      }

      const token = get().token;
      if (!token) return;

      void apiRequest<ConversationMember[]>(
        `/api/conversations/${encodeURIComponent(convId)}/members`,
        token
      )
        .then((fetched) => {
          set((s) => {
            const basePrev =
              s.popoutMembersByConv[convId] || (s.activeConvId === convId ? s.activeMembers : undefined);
            const merged = mergeMembersMonotonic(convId, basePrev, fetched);
            if (memoryThreadCache.has(convId)) {
              writeMemoryThreadCache(convId, { members: merged });
            }
            const syncActive = s.activeConvId === convId && !areMembersEquivalent(s.activeMembers, merged);
            return {
              popoutMembersByConv: { ...s.popoutMembersByConv, [convId]: merged },
              ...(syncActive ? { activeMembers: merged } : {})
            };
          });
        })
        .catch(() => {});

      try {
        const remoteRaw = await apiRequest<ChatMessage[]>(
          `/api/messages/history?conversationId=${encodeURIComponent(convId)}&limit=30`,
          token
        );
        const remote = await decryptListIfNeeded(remoteRaw);
        const nextHasMore = remote.length >= 30;
        writeMemoryThreadCache(convId, { messages: remote, hasMoreHistory: nextHasMore });
        set((s) => ({
          popoutMessagesByConv: { ...s.popoutMessagesByConv, [convId]: remote },
          popoutHasMoreByConv: { ...s.popoutHasMoreByConv, [convId]: nextHasMore }
        }));
        const user = get().currentUser;
        if (user) {
          safeCacheConversationMessages(user.id, convId, remote);
        }
      } catch (e: any) {
        get().pushToast('加载小窗历史消息失败：' + (e?.message || '未知错误'), 'error');
      }
    },

    loadOlderPopoutMessages: async (convId) => {
      const token = get().token;
      const list = get().popoutMessagesByConv[convId] || [];
      if (!token || !convId || get().popoutHasMoreByConv[convId] === false) return 0;
      const minSeq = list.reduce((min, m) => (m.seq > 0 && (min === 0 || m.seq < min) ? m.seq : min), 0);
      if (minSeq <= 1) {
        set((s) => ({ popoutHasMoreByConv: { ...s.popoutHasMoreByConv, [convId]: false } }));
        return 0;
      }
      try {
        const olderRaw = await apiRequest<ChatMessage[]>(
          `/api/messages/history?conversationId=${encodeURIComponent(convId)}&beforeSeq=${minSeq}&limit=30`,
          token
        );
        const older = await decryptListIfNeeded(olderRaw);
        let addedCount = 0;
        set((s) => {
          const prev = s.popoutMessagesByConv[convId] || [];
          const existingSeqs = new Set(prev.map((m) => m.seq));
          const uniqueOlder = older.filter((m) => !existingSeqs.has(m.seq));
          addedCount = uniqueOlder.length;
          return {
            popoutMessagesByConv: { ...s.popoutMessagesByConv, [convId]: [...uniqueOlder, ...prev] },
            popoutHasMoreByConv: { ...s.popoutHasMoreByConv, [convId]: older.length >= 30 }
          };
        });
        return addedCount;
      } catch {
        return 0;
      }
    },

    mergeIncomingForPopout: (msg) => {
      if (!msg?.conversationId) return;
      set((s) => {
        const merged = mergeMessageIntoList(
          s.popoutMessagesByConv[msg.conversationId] || [],
          msg
        ).next;
        const trimmed = merged.length > MAX_POPOUT_MESSAGES;
        return {
          popoutMessagesByConv: {
            ...s.popoutMessagesByConv,
            [msg.conversationId]: trimmed ? merged.slice(-MAX_POPOUT_MESSAGES) : merged
          },
          ...(trimmed
            ? { popoutHasMoreByConv: { ...s.popoutHasMoreByConv, [msg.conversationId]: true } }
            : {})
        };
      });
    },

    applyServerAckForPopout: (ack) => {
      const convId = String(ack.conversationId);
      set((s) => {
        const list = s.popoutMessagesByConv[convId];
        if (!list) return s;
        return {
          popoutMessagesByConv: {
            ...s.popoutMessagesByConv,
            [convId]: sortMessages(
              list.map((m) =>
                m.clientMsgId === ack.clientMsgId
                  ? { ...m, id: String(ack.msgId), seq: Number(ack.seq), localStatus: 'sent' as const }
                  : m
              )
            )
          }
        };
      });
    },

    applyRecallForPopout: (convId, msgId, operatorNickname) => {
      set((s) => ({
        popoutMessagesByConv: {
          ...s.popoutMessagesByConv,
          [convId]: (s.popoutMessagesByConv[convId] || []).map((m) =>
            String(m.id) === String(msgId)
              ? { ...m, status: 2, content: `${operatorNickname || '对方'} 撤回了一条消息` }
              : String(m.replyToMsgId) === String(msgId)
                ? { ...m, replyToContent: '已撤回一条消息', replyToMsgType: null, replyToThumbnailUrl: null }
                : m
          )
        }
      }));
    },

    applyReadReceiptForPopout: (convId, userId, lastReadSeq) => {
      const convIdStr = String(convId);
      const userIdStr = String(userId);
      const nextSeq = Number(lastReadSeq || 0);
      recordReadWatermark(convIdStr, userIdStr, nextSeq);
      set((s) => {
        const prev = s.popoutMembersByConv[convIdStr];
        if (!prev || prev.length === 0) return s;
        const next = applyReadReceiptToMembers(prev, userIdStr, nextSeq);
        if (next === prev) return s;
        return {
          popoutMembersByConv: { ...s.popoutMembersByConv, [convIdStr]: next }
        };
      });
    },

    applyMembersSyncForPopout: (convId, members) => {
      const convIdStr = String(convId);
      if (!convIdStr || !Array.isArray(members) || members.length === 0) return;
      set((s) => {
        const merged = mergeMembersMonotonic(convIdStr, s.popoutMembersByConv[convIdStr], members);
        if (areMembersEquivalent(s.popoutMembersByConv[convIdStr] || [], merged)) return s;
        return {
          popoutMembersByConv: { ...s.popoutMembersByConv, [convIdStr]: merged }
        };
      });
    },

    applyReactionForPopout: (data) => {
      const convIdStr = String(data.conversationId);
      const myId = String(get().currentUser?.id || '');
      set((s) => {
        const prev = s.popoutMessagesByConv[convIdStr];
        if (!prev) return s;
        const next = applyReactionToMessageList(prev, data, myId);
        if (next === prev) return s;
        return {
          popoutMessagesByConv: { ...s.popoutMessagesByConv, [convIdStr]: next }
        };
      });
    },

    ackPopoutRead: (convId, seq) => {
      if (!convId || seq <= 0) return;
      const isPopoutChildWindow = isTauriRuntime() && Boolean(getPopoutConversationIdFromUrl());
      if (isPopoutChildWindow) {
        void emitDesktopEvent('pulseim:popout-read', { conversationId: convId, seq });
        return;
      }
      if (get().isStealthForConv(convId)) return;
      sendMsgAck(convId, seq);
      if (typeof window !== 'undefined') {
        if (popoutReadRefreshTimer !== null) window.clearTimeout(popoutReadRefreshTimer);
        popoutReadRefreshTimer = window.setTimeout(() => {
          popoutReadRefreshTimer = null;
          void get().loadConversations();
        }, 150);
      }
    },

    retryOutboxMessage: async (clientMsgId) => {
      const uid = get().currentUser?.id;
      if (!uid) return;
      if (!ws || ws.readyState !== WebSocket.OPEN) {
        if (get().manualOffline) {
          get().pushToast('当前处于手动断网状态，请先恢复联网后再重发', 'error');
        } else {
          reconnectAttempt = 0;
          void connectWs();
          get().pushToast('正在恢复连接，联网后将自动重发该消息', 'info');
        }
        return;
      }
      const list = await loadUserOutbox(uid);
      const item = list.find((o) => o.clientMsgId === clientMsgId);
      if (item) {
        set((s) => ({
          messages: s.messages.map((m) =>
            m.clientMsgId === clientMsgId ? { ...m, localStatus: 'sending' as const } : m
          )
        }));
        ws.send(
          JSON.stringify({
            type: 'CHAT_SEND',
            requestId: item.clientMsgId,
            timestamp: Date.now(),
            data: {
              conversationId: item.conversationId,
              clientMsgId: item.clientMsgId,
              msgType: item.msgType,
              content: item.content,
              replyToMsgId: item.replyToMsgId || null,
              extra: item.extra || null,
              atUserIds: item.atUserIds || [],
              mentionAgent: Boolean(item.mentionAgent)
            }
          })
        );
        return;
      }
      const fallback = get().messages.find((m) => m.clientMsgId === clientMsgId);
      if (fallback && fallback.msgType !== 'E2EE_TEXT') {
        set((s) => ({
          messages: s.messages.map((m) =>
            m.clientMsgId === clientMsgId ? { ...m, localStatus: 'sending' as const } : m
          )
        }));
        ws.send(
          JSON.stringify({
            type: 'CHAT_SEND',
            requestId: clientMsgId,
            timestamp: Date.now(),
            data: {
              conversationId: fallback.conversationId,
              clientMsgId,
              msgType: fallback.msgType,
              content: fallback.content,
              replyToMsgId: fallback.replyToMsgId || null,
              extra: fallback.extra || null,
              atUserIds: fallback.atUserIds || [],
              mentionAgent: fallback.msgType === 'TEXT' && fallback.content.toLowerCase().includes('@ai')
            }
          })
        );
      }
    },

    loadDevices: async () => {
      const token = get().token;
      if (!token) return;
      try {
        const list = await apiRequest<DeviceSessionItem[]>('/api/devices', token);
        set({ devices: Array.isArray(list) ? list : [] });
      } catch {
        // ignore silent failure
      }
    },

    kickDevice: async (deviceId, opts) => {
      await apiRequest<void>(`/api/devices/${encodeURIComponent(deviceId)}`, get().token, {
        method: 'DELETE'
      });
      if (!opts?.silent) {
        await get().loadDevices();
        get().pushToast('已退出该设备', 'success');
      }
    },

    toggleConvE2ee: async (convId, peerUserId) => {
      const current = Boolean(get().e2eeEnabledConvs[convId]);
      if (!current) {
        if (!isWebCryptoE2eeSupported()) {
          get().pushToast('当前浏览器环境不支持 WebCrypto，无法启用端到端加密（需 HTTPS 或本地桌面端）', 'error');
          return;
        }
        const token = get().token;
        const uid = get().currentUser?.id;
        if (uid && token) {
          const mine = await ensureAndPublishMyE2eeKey(uid, token);
          if (mine?.fingerprint) {
            set({ myE2eeFingerprint: mine.fingerprint });
          }
        }
        const peerKey = await fetchPeerE2eeKey(peerUserId, token, true);
        set((s) => ({ peerE2eeKeys: { ...s.peerE2eeKeys, [peerUserId]: peerKey } }));
        if (!peerKey?.publicKeyJwk) {
          get().pushToast('对方尚未登录客户端上传加密公钥，待对方上线后即可开启私密加密', 'error');
          return;
        }
      }
      const nextMap = { ...get().e2eeEnabledConvs, [convId]: !current };
      if (!nextMap[convId]) {
        delete nextMap[convId];
      }
      set({ e2eeEnabledConvs: nextMap });
      try {
        localStorage.setItem(E2EE_CONVS_STORAGE_KEY, JSON.stringify(nextMap));
      } catch {
        // ignore
      }
      get().pushToast(
        !current
          ? '已开启端到端私密加密（消息仅双方设备可解密，服务端与 AI 均不可见）'
          : '已关闭端到端私密加密（恢复默认服务端静态加密）',
        'success'
      );
    },

    globalSearch: async (keyword) => {
      const q = keyword.trim();
      if (!q) {
        set({ globalSearchResult: null, globalSearchLoading: false });
        return;
      }
      set({ globalSearchLoading: true });
      try {
        const res = await apiRequest<GlobalSearchResult>(
          `/api/messages/global-search?keyword=${encodeURIComponent(q)}&limit=20`,
          get().token
        );
        set({ globalSearchResult: res });
      } catch (e: any) {
        get().pushToast('全局搜索失败：' + e.message, 'error');
      } finally {
        set({ globalSearchLoading: false });
      }
    },

    clearGlobalSearch: () => {
      set({ globalSearchResult: null, globalSearchLoading: false });
    },

    sendRtcSignal: (payload) => {
      if (isTauriRuntime() && isRtcWindowFromUrl()) {
        void emitDesktopEvent('pulseim:rtc-signal-out', payload);
        return true;
      }
      if (!ws || ws.readyState !== WebSocket.OPEN) {
        get().pushToast('当前网络未连接，无法发送音视频通话信令', 'error');
        return false;
      }
      ws.send(
        JSON.stringify({
          type: 'RTC_SIGNAL',
          requestId: 'rtc-' + Date.now() + '-' + Math.random().toString(36).slice(2, 6),
          timestamp: Date.now(),
          data: payload
        })
      );
      return true;
    },

    recallMessage: async (msgId) => {
      try {
        await apiRequest<void>(`/api/messages/${encodeURIComponent(msgId)}/recall`, get().token, {
          method: 'POST'
        });
        get().pushToast('消息已撤回');
      } catch (e: any) {
        get().pushToast(e.message || '撤回失败', 'error');
      }
    },

    toggleReaction: async (msgId, emoji) => {
      try {
        const updated = await apiRequest<ReactionGroup[]>(
          `/api/messages/${encodeURIComponent(msgId)}/reactions`,
          get().token,
          {
            method: 'POST',
            body: JSON.stringify({ emoji })
          }
        );
        set((s) => ({
          messages: s.messages.map((m) => (String(m.id) === String(msgId) ? { ...m, reactions: updated } : m))
        }));
      } catch (e: any) {
        get().pushToast(e.message || '表态失败', 'error');
      }
    },

    pinMessage: async (msgId) => {
      const convId = get().activeConvId;
      if (!convId) return;
      try {
        await apiRequest<PinnedMessage>(
          `/api/conversations/${encodeURIComponent(convId)}/pins/${encodeURIComponent(msgId)}`,
          get().token,
          { method: 'POST' }
        );
        await get().loadActivePins(convId);
        get().pushToast('已置顶到会话公告栏', 'success');
      } catch (e: any) {
        get().pushToast(e.message || '置顶失败', 'error');
      }
    },

    unpinMessage: async (msgId) => {
      const convId = get().activeConvId;
      if (!convId) return;
      try {
        await apiRequest<void>(
          `/api/conversations/${encodeURIComponent(convId)}/pins/${encodeURIComponent(msgId)}`,
          get().token,
          { method: 'DELETE' }
        );
        set((s) => ({ activePins: s.activePins.filter((p) => p.msgId !== msgId) }));
        get().pushToast('已取消置顶');
      } catch (e: any) {
        get().pushToast(e.message || '取消置顶失败', 'error');
      }
    },

    enterMultiSelect: (initialMsgId) => {
      set({ multiSelectMode: true, selectedMsgIds: initialMsgId ? [initialMsgId] : [] });
    },

    toggleSelectMsg: (msgId) => {
      set((s) => ({
        selectedMsgIds: s.selectedMsgIds.includes(msgId)
          ? s.selectedMsgIds.filter((id) => id !== msgId)
          : [...s.selectedMsgIds, msgId]
      }));
    },

    exitMultiSelect: () => {
      set({ multiSelectMode: false, selectedMsgIds: [] });
    },

    sendForwardBundle: (targetConvId) => {
      const { messages, selectedMsgIds, conversations, activeConvId } = get();
      const picked = messages
        .filter((m) => m.id && selectedMsgIds.includes(m.id))
        .sort((a, b) => a.seq - b.seq);
      if (picked.length === 0) {
        get().pushToast('请至少勾选一条消息', 'error');
        return false;
      }
      const activeConv = conversations.find((c) => c.id === activeConvId);
      const convTitle = activeConv?.title || '聊天';
      const bundleTitle = `${convTitle}的聊天记录`;
      const meta: ForwardBundleMeta = {
        title: bundleTitle,
        items: picked.map((m) => ({
          senderNickname: m.senderNickname,
          msgType: m.msgType,
          content:
            m.msgType === 'E2EE_TEXT'
              ? '[私密加密消息]'
              : m.msgType === 'IMAGE'
                ? '[图片]'
                : m.msgType === 'AUDIO'
                  ? '[语音]'
                  : m.msgType === 'VIDEO'
                    ? `[视频] ${m.content}`
                    : m.msgType === 'FILE'
                      ? `[文件] ${m.content}`
                      : m.content.slice(0, 300),
          createdAt: m.createdAt
        }))
      };
      const ok = get().sendChatMessage(bundleTitle, {
        conversationId: targetConvId,
        msgType: 'FORWARD_BUNDLE',
        extra: JSON.stringify(meta)
      });
      if (ok) {
        get().exitMultiSelect();
        get().pushToast(`已合并转发 ${picked.length} 条消息`, 'success');
      }
      return ok;
    },

    triggerAiSummary: async (mode, opts) => {
      const convId = get().activeConvId;
      if (!convId) return;
      set({ summarizing: true });
      try {
        await apiRequest<string>('/api/agent/summarize', get().token, {
          method: 'POST',
          body: JSON.stringify({
            conversationId: convId,
            mode,
            afterSeq: opts?.afterSeq ?? null,
            msgIds: opts?.msgIds ?? null
          })
        });
        if (mode === 'UNREAD') {
          set({ unreadDigestBanner: null });
          get().pushToast('AI 正在为你省流总结未读消息...', 'success');
        } else {
          get().exitMultiSelect();
          get().pushToast('已将选中消息交给 AI 提炼纪要...', 'success');
        }
      } catch (e: any) {
        get().pushToast(e.message || '触发 AI 总结失败', 'error');
      } finally {
        set({ summarizing: false });
      }
    },

    cancelAgentTask: (taskId, convId) => {
      set((s) => {
        const target = s.agentStreams[taskId];
        if (!target) return s;
        return { agentStreams: { ...s.agentStreams, [taskId]: { ...target, stopping: true } } };
      });

      const finalizeLocalCancel = () => {
        markAgentTaskTerminated(taskId);
        set((s) => {
          const still = s.agentStreams[taskId];
          if (!still) return s;
          const nextStreams = { ...s.agentStreams };
          delete nextStreams[taskId];
          const drained = drainPendingStreamChunks(still);
          const partialContent = drained ? `${drained}\n\n*（已停止）*` : '已停止生成。';
          let nextMsgs = s.messages;
          if (s.activeConvId === still.conversationId) {
            const fallbackMsg: ChatMessage = {
              conversationId: still.conversationId,
              senderId: '10000',
              senderNickname: 'AI 助手',
              clientMsgId: 'agent-task-' + taskId,
              seq: 0,
              msgType: 'AGENT_TEXT',
              content: partialContent,
              reactions: [],
              status: 1,
              createdAt: still.createdAt,
              localStatus: 'aborted'
            };
            nextMsgs = mergeMessageIntoList(s.messages, fallbackMsg).next;
          }
          return {
            agentStreams: nextStreams,
            messages: nextMsgs
          };
        });
        if (get().activeConvId === convId) {
          void get().loadConversations();
        }
      };

      const prevTimer = cancelAgentTimers.get(taskId);
      if (prevTimer !== undefined) {
        window.clearTimeout(prevTimer);
        cancelAgentTimers.delete(taskId);
      }

      if (ws && ws.readyState === WebSocket.OPEN) {
        ws.send(
          JSON.stringify({
            type: 'AGENT_CANCEL',
            requestId: 'cancel-' + Date.now(),
            timestamp: Date.now(),
            data: { taskId, conversationId: convId }
          })
        );
        // 1.2 秒快速兜底：后端正常在 <150ms 内回推 aborted；若网络抖动或旧版 Worker 延迟则立即收口并禁止迟到分片复活
        const timerId = window.setTimeout(() => {
          cancelAgentTimers.delete(taskId);
          const cur = get().agentStreams[taskId];
          if (!cur || !cur.stopping) return;
          finalizeLocalCancel();
        }, 1200);
        cancelAgentTimers.set(taskId, timerId);
      } else {
        finalizeLocalCancel();
      }
    },

    submitApproval: (card, approved) => {
      if (!ws || ws.readyState !== WebSocket.OPEN) {
        get().pushToast('WebSocket 未连接', 'error');
        return;
      }
      set((s) => ({
        approvalCards: s.approvalCards.map((c) =>
          c.approvalId === card.approvalId ? { ...c, decided: approved ? 'approved' : 'rejected' } : c
        )
      }));
      ws.send(
        JSON.stringify({
          type: 'AGENT_APPROVAL',
          requestId: 'appr-' + Date.now(),
          timestamp: Date.now(),
          data: {
            taskId: card.taskId,
            approvalId: card.approvalId,
            approved,
            comment: approved ? '工作台审批通过' : '工作台审批拒绝'
          }
        })
      );
    },

    loadAgentMetrics: async () => {
      const { activeConvId, token } = get();
      if (!activeConvId || !token) return;
      try {
        const metrics = await apiRequest<AgentMetrics>(
          `/api/agent/metrics?conversationId=${encodeURIComponent(activeConvId)}`,
          token
        );
        set({ metrics });
      } catch (e) {
        console.error('加载观测数据失败:', e);
      }
    },

    searchConversationHistory: async (keyword) => {
      const { activeConvId, token } = get();
      if (!activeConvId || !keyword.trim()) {
        set({ searchResults: [] });
        return;
      }
      set({ searchLoading: true });
      try {
        const list = await apiRequest<ChatMessage[]>(
          `/api/messages/search?conversationId=${encodeURIComponent(activeConvId)}&keyword=${encodeURIComponent(keyword.trim())}&limit=30`,
          token
        );
        set({ searchResults: list });
      } catch (e: any) {
        get().pushToast('搜索历史失败：' + e.message, 'error');
      } finally {
        set({ searchLoading: false });
      }
    }
  };
});

// Derived selectors
export function selectActiveConversation(s: ChatStoreState): Conversation | null {
  return s.conversations.find((c) => c.id === s.activeConvId) || null;
}

export function selectPendingFriendRequestCount(s: ChatStoreState): number {
  return s.friendRequests.filter((r) => r.direction === 'INCOMING' && r.status === 'PENDING').length;
}

export function selectPresenceSummaryText(s: ChatStoreState): string {
  const p = s.presenceSettings;
  if (p.mode === 'NONE') return '全员隐身';
  if (p.mode === 'EXCEPT') {
    return p.exceptUserIds.length > 0 ? `不给 ${p.exceptUserIds.length} 人看` : '不给谁看';
  }
  if (p.mode === 'ONLY') {
    return p.onlyUserIds.length > 0 ? `仅 ${p.onlyUserIds.length} 人可见` : '部分可见';
  }
  return '在线可见';
}

// Bootstrap global listeners and initial session restoration
setRefreshTokenHandler(async () => {
  const epochAtStart = sessionEpoch;
  try {
    const refreshToken = await loadSecureRefreshToken();
    if (!refreshToken || epochAtStart !== sessionEpoch) return null;
    const dev = getOrCreateDeviceIdentity();
    const data = await apiRequest<AuthResponse>('/api/auth/refresh', '', {
      method: 'POST',
      body: JSON.stringify({
        deviceId: dev.deviceId,
        refreshToken
      })
    });
    // 若刷新期间用户已主动登出，丢弃本次返回绝不复活已退出会话
    if (!data?.token || epochAtStart !== sessionEpoch) return null;
    persistAuthToken(data.token);
    if (data.user) {
      persistAuthUserRaw(JSON.stringify(data.user));
    }
    if (data.refreshToken) {
      await persistSecureRefreshToken(data.refreshToken);
    }
    if (epochAtStart !== sessionEpoch) return null;
    useChatStore.setState((s) => ({
      token: data.token,
      currentUser: data.user || s.currentUser
    }));
    return data.token;
  } catch {
    return null;
  }
});

setUnauthorizedHandler((message) => {
  if (useChatStore.getState().token) {
    useChatStore.getState().logout(message || '你的账号已在其他设备或页面登录，当前会话已下线');
  }
});

function triggerImmediateReconnectIfNeeded(forceCloseStale = false) {
  const s = useChatStore.getState();
  if (!s.token || s.manualOffline) return;
  if (!forceCloseStale && wsConnecting) return;
  if (forceCloseStale && ws) {
    const prev = ws;
    ws = null;
    prev.onopen = null;
    prev.onclose = null;
    prev.onmessage = null;
    try {
      prev.close();
    } catch {
      // ignore
    }
  }
  if (!ws || ws.readyState === WebSocket.CLOSED || ws.readyState === WebSocket.CLOSING) {
    clearRuntimeTimers();
    reconnectAttempt = 0;
    void s.connectWs();
  }
}

let bootstrapped = false;
export function bootstrapChatStore(opts?: { popoutConvId?: string | null; isRtcWindow?: boolean }) {
  if (bootstrapped) return;
  bootstrapped = true;
  const popoutConvId = opts?.popoutConvId ?? getPopoutConversationIdFromUrl();
  const isRtcWindow = opts?.isRtcWindow ?? isRtcWindowFromUrl();
  const isPopoutChild = Boolean(popoutConvId) || isRtcWindow;
  const store = useChatStore.getState();
  if (typeof document !== 'undefined') {
    store.applyTheme(store.theme);

    const syncInactiveClass = () => {
      const inactive = document.hidden || (typeof document.hasFocus === 'function' && !document.hasFocus());
      document.documentElement.classList.toggle('is-window-inactive', inactive);
    };

    document.addEventListener('visibilitychange', () => {
      syncInactiveClass();
      if (document.hidden) {
        if (!isPopoutChild && typeof window !== 'undefined') {
          if (backgroundTrimTimer !== null) window.clearTimeout(backgroundTrimTimer);
          backgroundTrimTimer = window.setTimeout(() => {
            backgroundTrimTimer = null;
            if (document.hidden) {
              pruneBackgroundMemory();
            }
          }, BACKGROUND_MEMORY_TRIM_DELAY_MS);
        }
      } else {
        if (backgroundTrimTimer !== null && typeof window !== 'undefined') {
          window.clearTimeout(backgroundTrimTimer);
          backgroundTrimTimer = null;
        }
        if (!isPopoutChild) {
          hiddenUnreadCount = 0;
          updateDocumentTitle();
          triggerImmediateReconnectIfNeeded(false);
        }
      }
    });

    if (typeof window !== 'undefined') {
      window.addEventListener('blur', syncInactiveClass);
      window.addEventListener('focus', () => {
        syncInactiveClass();
        if (!isPopoutChild) {
          hiddenUnreadCount = 0;
          updateDocumentTitle();
          triggerImmediateReconnectIfNeeded(false);
        }
      });
      if (!isPopoutChild) {
        // 网络切回在线（Wi-Fi / 热点切换）立即重连
        window.addEventListener('online', () => {
          triggerImmediateReconnectIfNeeded(true);
        });
        // 系统休眠唤醒时钟漂移检测（每 5 秒检测一次，若跃迁 > 12 秒说明发生过系统挂起/休眠）
        let lastWakeCheck = Date.now();
        window.setInterval(() => {
          const now = Date.now();
          const drift = now - lastWakeCheck;
          lastWakeCheck = now;
          if (drift > 12000) {
            triggerImmediateReconnectIfNeeded(true);
          }
        }, 5000);
      }
    }

    // 监听 Service Worker 推送通知点击跳转指定会话
    if (!isPopoutChild && typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
      navigator.serviceWorker.addEventListener('message', (event) => {
        const payload = event.data;
        if (payload?.type === 'OPEN_CONVERSATION' && payload.conversationId) {
          const cur = useChatStore.getState();
          cur.setNavTab('chats');
          void cur.selectConversation(String(payload.conversationId));
        }
      });
    }
  }
  store.loadAuthConfig();

  // Tauri 主窗无论启动时是否已登录，均提前注册独立小窗/独立视频通话窗的事件桥接，避免新登录后视频通话信令失联
  if (!isPopoutChild && isTauriRuntime()) {
    void listenDesktopEvent<{
      conversationId: string;
      clientMsgId?: string;
      content: string;
      msgType?: string;
      extra?: string;
      atUserIds?: string[];
    }>('pulseim:popout-send', (payload) => {
      if (!payload?.conversationId || !payload?.content) return;
      useChatStore.getState().sendChatMessage(payload.content, {
        conversationId: payload.conversationId,
        clientMsgId: payload.clientMsgId,
        msgType: payload.msgType,
        extra: payload.extra,
        atUserIds: payload.atUserIds
      });
    });
    void listenDesktopEvent<string>('pulseim:popout-ready', (convId) => {
      const cid = String(convId || '');
      if (!cid) return;
      const st = useChatStore.getState();
      st.registerPopoutConv(cid);
      const knownMembers =
        st.activeConvId === cid && st.activeMembers.length > 0
          ? st.activeMembers
          : memoryThreadCache.get(cid)?.members;
      if (knownMembers && knownMembers.length > 0) {
        void emitDesktopEvent('pulseim:ws-members-sync', {
          conversationId: cid,
          members: mergeMembersMonotonic(cid, knownMembers, knownMembers)
        });
      }
      const wm = pendingReadWatermarks.get(cid);
      if (wm) {
        for (const [uid, seq] of wm.entries()) {
          void emitDesktopEvent('pulseim:ws-read-receipt', {
            conversationId: cid,
            userId: uid,
            lastReadSeq: seq
          });
        }
      }
    });
    void listenDesktopEvent<{ conversationId: string; seq: number }>('pulseim:popout-read', (payload) => {
      const cid = String(payload?.conversationId || '');
      const seq = Number(payload?.seq || 0);
      if (!cid || seq <= 0) return;
      useChatStore.getState().ackPopoutRead(cid, seq);
    });
    void listenDesktopEvent<string>('pulseim:popout-closed', (label) => {
      if (typeof label === 'string' && label.startsWith('popout-')) {
        const cid = label.slice('popout-'.length);
        useChatStore.getState().unregisterPopoutConv(cid);
      }
    });
    void listenDesktopEvent<RtcSignalPayload>('pulseim:rtc-signal-out', (sig) => {
      if (!sig?.signalType) return;
      useChatStore.getState().sendRtcSignal(sig);
    });
    // 主窗隐藏到系统托盘时立即裁剪后台会话内存缓存，显著降低常驻内存
    void listenDesktopEvent<boolean>('pulseim:window-hidden', () => {
      if (backgroundTrimTimer !== null && typeof window !== 'undefined') {
        window.clearTimeout(backgroundTrimTimer);
        backgroundTrimTimer = null;
      }
      pruneBackgroundMemory();
    });
  }

  // 独立子窗（小窗/通话窗）监听主窗登出事件，退出账号时自动销毁子窗防止私密内容残留
  if (isPopoutChild && isTauriRuntime()) {
    void listenDesktopEvent<boolean>('pulseim:logout', () => {
      void closeDesktopWindow();
    });
  }

  if (store.token && store.currentUser) {
    try {
      const drafts = safeJsonParse<Record<string, string>>(
        localStorage.getItem(`im_drafts_${store.currentUser.id}`),
        {}
      );
      useChatStore.setState({ drafts });
    } catch {
      // ignore
    }
    const uid = store.currentUser.id;
    const tok = store.token;
    const dev = getOrCreateDeviceIdentity();
    store.refreshMyProfile();
    store.loadConversations();
    if (!isPopoutChild) {
      store.loadMyPresence();
      store.loadContactsData();
      store.loadDevices();
      void ensureAndPublishMyE2eeKey(uid, tok).then((info) => {
        if (info?.fingerprint) {
          useChatStore.setState({ myE2eeFingerprint: info.fingerprint });
        }
      });
      void syncWebPushSubscription(tok, dev.deviceId);
      store.connectWs();
    } else if (isRtcWindow) {
      if (isTauriRuntime()) {
        void listenDesktopEvent<RtcSignalPayload>('pulseim:rtc-signal-in', (sig) => {
          if (!sig?.signalType) return;
          rtcSignalListeners.forEach((fn) => fn(sig));
        });
        void listenDesktopEvent<'light' | 'dark'>('pulseim:theme-change', (nextTheme) => {
          if (nextTheme === 'light' || nextTheme === 'dark') {
            useChatStore.getState().applyTheme(nextTheme);
          }
        });
      }
    } else if (popoutConvId) {
      void store.loadPopoutThread(popoutConvId);
      if (isTauriRuntime()) {
        const listenersReady = Promise.all([
          listenDesktopEvent<ChatMessage>('pulseim:ws-chat-push', (msg) => {
            if (msg?.conversationId === popoutConvId) {
              useChatStore.getState().mergeIncomingForPopout(msg);
            }
          }),
          listenDesktopEvent<{ clientMsgId: string; msgId: string; conversationId: string; seq: number }>(
            'pulseim:ws-server-ack',
            (ack) => {
              if (String(ack?.conversationId) === popoutConvId) {
                useChatStore.getState().applyServerAckForPopout(ack);
              }
            }
          ),
          listenDesktopEvent<{ conversationId: string; userId: string; lastReadSeq: number }>(
            'pulseim:ws-read-receipt',
            (data) => {
              if (String(data?.conversationId) === popoutConvId) {
                useChatStore.getState().applyReadReceiptForPopout(
                  popoutConvId,
                  String(data.userId),
                  Number(data.lastReadSeq || 0)
                );
              }
            }
          ),
          listenDesktopEvent<{ conversationId: string; members: ConversationMember[] }>(
            'pulseim:ws-members-sync',
            (data) => {
              if (String(data?.conversationId) === popoutConvId && Array.isArray(data?.members)) {
                useChatStore.getState().applyMembersSyncForPopout(popoutConvId, data.members);
              }
            }
          ),
          listenDesktopEvent<{ conversationId: string; msgId: string; operatorNickname: string }>(
            'pulseim:ws-msg-recall',
            (data) => {
              if (String(data?.conversationId) === popoutConvId) {
                useChatStore.getState().applyRecallForPopout(
                  popoutConvId,
                  String(data.msgId),
                  data.operatorNickname || '对方'
                );
              }
            }
          ),
          listenDesktopEvent<{
            conversationId: string;
            msgId: string;
            userId: string;
            nickname: string;
            emoji: string;
            added: boolean;
          }>('pulseim:ws-msg-reaction', (data) => {
            if (String(data?.conversationId) === popoutConvId) {
              useChatStore.getState().applyReactionForPopout(data);
            }
          }),
          listenDesktopEvent<'light' | 'dark'>('pulseim:theme-change', (nextTheme) => {
            if (nextTheme === 'light' || nextTheme === 'dark') {
              useChatStore.getState().applyTheme(nextTheme);
            }
          }),
          listenDesktopEvent<boolean>('pulseim:hover-actions-change', (enabled) => {
            if (typeof enabled === 'boolean') {
              useChatStore.setState({ hoverActionsEnabled: enabled });
            }
          })
        ]);
        void listenersReady.then(() => {
          void emitDesktopEvent('pulseim:popout-ready', popoutConvId);
        });
      }
    }
  }
}
