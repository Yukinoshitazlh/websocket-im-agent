import type { StoreApi } from 'zustand';
import type {
  AgentMetrics,
  AgentStreamState,
  ApprovalCardState,
  AuthConfig,
  CaptchaResp,
  ChatMessage,
  Conversation,
  ConversationMember,
  DeviceSessionItem,
  E2eeKeyInfo,
  ForwardBundleMeta,
  FriendRequestItem,
  GlobalSearchResult,
  GroupJoinRequestItem,
  InviteMembersResult,
  PinnedMessage,
  PresenceMode,
  PresenceSettings,
  RtcSignalPayload,
  SendEmailCodeResp,
  UserLlmConfig,
  UserProfile
} from '../types/im';
import type { ToastOptions, ToastTone } from '../utils/userFeedback';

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

export interface ChatStoreState {
  token: string;
  currentUser: UserProfile | null;
  rememberSession: boolean;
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
  pushToast: (text: string, type?: ToastTone, options?: ToastOptions) => void;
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
  sendAudioMessage: (blob: Blob, durationSec: number, transcript?: string, targetConvId?: string) => Promise<void>;
  transcribeAudioMessage: (msgId: string) => Promise<string>;
  registerPopoutConv: (convId: string) => void;
  unregisterPopoutConv: (convId: string) => void;
  loadPopoutThread: (convId: string) => Promise<void>;
  syncPopoutAfterReconnect: (convId: string) => Promise<number>;
  applyPopoutConvSync: (payload: {
    conversationId: string;
    conversation: Conversation | null;
    removed?: boolean;
    members?: ConversationMember[];
  }) => void;
  loadOlderPopoutMessages: (convId: string) => Promise<number>;
  mergeIncomingForPopout: (msg: ChatMessage) => void;
  applyServerAckForPopout: (ack: { clientMsgId: string; msgId: string; conversationId: string; seq: number }) => void;
  markPopoutSendFailed: (convId: string, clientMsgId: string, reason?: string) => void;
  hydrateDesktopChildSession: (payload: {
    token: string;
    currentUser: UserProfile;
    theme?: 'light' | 'dark';
    hoverActionsEnabled?: boolean;
    popoutConvId?: string | null;
  }) => void;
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
  sendRtcSignal: (payload: RtcSignalPayload) => Promise<boolean>;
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

export type ChatStoreSet = StoreApi<ChatStoreState>['setState'];
export type ChatStoreGet = StoreApi<ChatStoreState>['getState'];
