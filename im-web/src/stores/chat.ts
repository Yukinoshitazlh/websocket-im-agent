import { create } from 'zustand';
import type {
  AgentStreamState,
  AuthConfig,
  AuthResponse,
  CaptchaResp,
  ChatMessage,
  Conversation,
  ConversationMember,
  FileMeta,
  OutboxItem,
  RtcSignalPayload,
  SendEmailCodeResp,
  UserProfile,
  WsPacket,
  WsTicketResp
} from '../types/im';
import {
  ApiError,
  apiRequest,
  requestTokenRefresh,
  setRefreshTokenHandler,
  setUnauthorizedHandler,
  uploadFileWithInstantCheck,
  type RefreshTokenResult
} from '../utils/api';
import {
  cacheConversationMessages,
  cancelAllPendingCacheWrites,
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
  fetchPeerE2eeKey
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
  isDesktopChildWindow,
  isRtcWindowFromUrl,
  isLocalDevTarget,
  isTauriRuntime,
  listenDesktopEvent,
  loadSecureRefreshToken,
  persistAuthToken,
  persistAuthUserRaw,
  persistChildWindowSession,
  persistSecureRefreshToken,
  readLastLoginProfile,
  readStoredToken,
  readStoredUserRaw,
  resolveApiUrl,
  resolveDefaultWsUrl,
  saveLastLoginProfile,
  saveServerEndpoints,
  SecureSecretError,
  syncDesktopUnreadCount,
  syncDesktopWindowTheme
} from '../utils/runtime';
import { playMessageChime } from '../utils/sound';
import { clearMarkdownCache } from '../utils/markdown';
import { syncWebPushSubscription } from '../utils/webpush';
import type { ToastOptions, ToastTone } from '../utils/userFeedback';
import {
  applyReactionToMessageList,
  applyReadReceiptToMembers,
  applyRecallToMessageList,
  areMembersEquivalent,
  areMessageListsEquivalent,
  BACKGROUND_MEMORY_TRIM_DELAY_MS,
  drainPendingStreamChunks,
  enrichReplyThumbnails,
  extractImageThumbFromMessage,
  MAX_CACHED_MESSAGES_PER_THREAD,
  MAX_POPOUT_MESSAGES,
  mergeIntoPopoutMap,
  mergeMessageIntoList,
  sortMessages,
  trimLiveMessageList
} from './chatMessageDomain';
import {
  cancelAgentTimers,
  clearChatRuntimeCaches,
  clearSendTimeoutTimer,
  dispatchToast,
  emitRtcSignal,
  formatWsLabel,
  loadE2eeEnabledConvsForUser,
  markAgentTaskTerminated,
  memoryThreadCache,
  mergeMembersMonotonic,
  pendingReadWatermarks,
  recordReadWatermark,
  registerRtcSignalListener,
  registerToastBridge,
  safeJsonParse,
  sendTimeoutTimers,
  terminatedAgentTasks,
  writeMemoryThreadCache,
  type MemoryThreadEntry
} from './chatRuntimeState';
import { createChatGroupSlice } from './chatGroupSlice';
import { createChatSocialSlice, resetContactsLoadState } from './chatSocialSlice';
import type {
  ChatStoreState,
  ConfirmDialogRequest,
  UnreadDigestState,
  UploadProgressState
} from './chatStoreTypes';

export { registerRtcSignalListener, registerToastBridge };
export type {
  ChatStoreState,
  ConfirmDialogRequest,
  UnreadDigestState,
  UploadProgressState
};

let sessionEpoch = 0;
let convLoadEpoch = 0;
let missedPongs = 0;

let confirmResolver: ((ok: boolean) => void) | null = null;

// Non-reactive runtime handles (timers, socket, ephemeral counters)
let ws: WebSocket | null = null;
let closingRtcSocket: WebSocket | null = null;
let closingRtcTimer: number | null = null;
let wsConnectNonce = 0;
let wsConnecting = false;
let heartbeatTimer: number | null = null;
let reconnectTimer: number | null = null;
let typingClearTimer: number | null = null;
let highlightTimer: number | null = null;
let backgroundTrimTimer: number | null = null;
let popoutReadRefreshTimer: number | null = null;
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
  if (backgroundTrimTimer !== null) window.clearTimeout(backgroundTrimTimer);
  if (popoutReadRefreshTimer !== null) window.clearTimeout(popoutReadRefreshTimer);
  heartbeatTimer = null;
  reconnectTimer = null;
  typingClearTimer = null;
  highlightTimer = null;
  backgroundTrimTimer = null;
  popoutReadRefreshTimer = null;
}

function closeDetachedRtcSocket() {
  if (closingRtcTimer !== null) {
    window.clearTimeout(closingRtcTimer);
    closingRtcTimer = null;
  }
  if (closingRtcSocket) {
    const sock = closingRtcSocket;
    closingRtcSocket = null;
    try {
      sock.close();
    } catch {
      // ignore
    }
  }
}

function isAppBackgroundOrUnfocused(): boolean {
  if (typeof document === 'undefined') return false;
  if (document.hidden) return true;
  if (isTauriRuntime() && typeof document.hasFocus === 'function' && !document.hasFocus()) {
    return true;
  }
  return false;
}

function emitDesktopSessionSyncToChildren() {
  if (!isTauriRuntime() || isDesktopChildWindow()) return;
  const st = useChatStore.getState();
  if (!st.token || !st.currentUser) return;
  void emitDesktopEvent('pulseim:session-sync', {
    token: st.token,
    currentUser: st.currentUser,
    theme: st.theme,
    hoverActionsEnabled: st.hoverActionsEnabled,
    e2eeEnabledConvs: st.e2eeEnabledConvs
  });
}

function updateDocumentTitle() {
  if (typeof document === 'undefined') return;
  // Tauri 桌面端主窗标题与未读数由 Rust `sync_unread_badge` 维护，避免前端覆盖闪烁
  if (isTauriRuntime()) return;
  if (!document.hidden) {
    hiddenUnreadCount = 0;
  }
  document.title =
    hiddenUnreadCount > 0
      ? `(${hiddenUnreadCount}) 新消息 - 脉信`
      : '脉信 PulseIM — 即时通信与 AI 协同工作台';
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

const initialTheme: 'light' | 'dark' =
  typeof localStorage !== 'undefined' && localStorage.getItem('im_theme') === 'dark' ? 'dark' : 'light';

function inferInitialRememberSession(): boolean {
  if (typeof window === 'undefined') return true;
  if (isDesktopChildWindow()) return false;
  if (isTauriRuntime()) {
    try {
      const hasLocalToken = Boolean(window.localStorage.getItem('im_token'));
      const hasSessionToken = Boolean(window.sessionStorage.getItem('im_token'));
      if (hasLocalToken) return true;
      if (hasSessionToken) return false;
    } catch {
      // ignore storage errors
    }
  }
  return readLastLoginProfile()?.rememberSession !== false;
}

function isPopoutConvMetaChanged(prev: Conversation | undefined, next: Conversation | undefined): boolean {
  if (!prev && !next) return false;
  if (!prev || !next) return true;
  return (
    prev.title !== next.title ||
    prev.groupRemark !== next.groupRemark ||
    prev.peerOnline !== next.peerOnline ||
    prev.peerAvatar !== next.peerAvatar ||
    prev.memberCount !== next.memberCount ||
    prev.showMemberNickname !== next.showMemberNickname ||
    prev.announcement !== next.announcement ||
    prev.muted !== next.muted ||
    prev.pinned !== next.pinned ||
    prev.unreadCount !== next.unreadCount ||
    prev.lastReadSeq !== next.lastReadSeq ||
    prev.joinApprovalRequired !== next.joinApprovalRequired
  );
}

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
          const prevPopout = s.popoutMessagesByConv[convId];
          let nextPopout: ChatMessage[] | null = null;
          let trimmedPopout = false;
          if (prevPopout) {
            let acc = prevPopout;
            for (const m of missed) {
              acc = mergeMessageIntoList(acc, m).next;
            }
            trimmedPopout = acc.length > MAX_POPOUT_MESSAGES;
            nextPopout = trimmedPopout ? acc.slice(-MAX_POPOUT_MESSAGES) : acc;
          }
          return {
            messages: nextMsgs,
            ...(nextPopout
              ? {
                  popoutMessagesByConv: { ...s.popoutMessagesByConv, [convId]: nextPopout },
                  ...(trimmedPopout
                    ? { popoutHasMoreByConv: { ...s.popoutHasMoreByConv, [convId]: true } }
                    : {})
                }
              : {})
          };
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
        const afterMsgs = get().messages;
        writeMemoryThreadCache(convId, { messages: afterMsgs, hasMoreHistory: get().hasMoreHistory });
        const user = get().currentUser;
        if (user) {
          safeCacheConversationMessages(user.id, convId, afterMsgs);
        }
        set({ syncNotice: `重连已补齐 ${totalAdded} 条离线消息` });
        get().pushToast(`断线重连成功，自动增量补齐 ${totalAdded} 条消息`, 'success');
      } else {
        set({ syncNotice: `已同步至最新 #${cursorSeq}` });
      }
    } catch (e) {
      console.error('重连增量同步失败:', e);
    }
  };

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
    clearSendTimeoutTimer(ack.clientMsgId);
    void removeOutboxItem(ack.clientMsgId);
    const convIdStr = String(ack.conversationId);
    const msgIdStr = String(ack.msgId);

    const cachedEntry = memoryThreadCache.get(convIdStr);
    if (cachedEntry && cachedEntry.messages.some((m) => m.clientMsgId === ack.clientMsgId)) {
      const patchedCache = sortMessages(
        cachedEntry.messages.map((m) =>
          m.clientMsgId === ack.clientMsgId
            ? { ...m, id: msgIdStr, seq: ack.seq, localStatus: 'sent' as const }
            : m
        )
      );
      writeMemoryThreadCache(convIdStr, { messages: patchedCache });
    }

    set((s) => {
      const isTargetActive = s.activeConvId === convIdStr;
      const hasActiveMatch =
        isTargetActive && s.messages.some((m) => m.clientMsgId === ack.clientMsgId);
      const nextActiveMsgs = hasActiveMatch
        ? sortMessages(
            s.messages.map((m) =>
              m.clientMsgId === ack.clientMsgId
                ? { ...m, id: msgIdStr, seq: ack.seq, localStatus: 'sent' as const }
                : m
            )
          )
        : null;
      const popoutList = s.popoutMessagesByConv[convIdStr];
      const nextPopout =
        popoutList && popoutList.some((m) => m.clientMsgId === ack.clientMsgId)
          ? sortMessages(
              popoutList.map((m) =>
                m.clientMsgId === ack.clientMsgId
                  ? { ...m, id: msgIdStr, seq: ack.seq, localStatus: 'sent' as const }
                  : m
              )
            )
          : null;
      if (!nextActiveMsgs && !nextPopout) return s;
      return {
        ...(nextActiveMsgs ? { messages: nextActiveMsgs } : {}),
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
        msgId: msgIdStr
      });
    }
  };

  const onChatPush = async (raw: any) => {
    const epochAtStart = sessionEpoch;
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
    // 若解密等待期间已登出或切号，立即丢弃防止串号状态污染与误发已读 ACK
    if (epochAtStart !== sessionEpoch || !get().token) {
      return;
    }

    const state = get();
    const conv = state.conversations.find((c) => c.id === incoming.conversationId);
    if (incoming.senderId !== state.currentUser?.id && !conv?.muted && incoming.msgType !== 'SYSTEM') {
      if (state.soundEnabled) {
        playMessageChime();
      }
      if (!isTauriRuntime() && typeof document !== 'undefined' && document.hidden) {
        hiddenUnreadCount++;
        updateDocumentTitle();
      }
      if (state.desktopNotifyEnabled && isAppBackgroundOrUnfocused()) {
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

    if (incoming.conversationId === state.activeConvId) {
      const doneAgentTaskId =
        incoming.clientMsgId && incoming.clientMsgId.startsWith('agent-task-')
          ? incoming.clientMsgId.slice('agent-task-'.length)
          : null;
      set((s) => {
        if (s.activeConvId !== incoming.conversationId) return s;
        const res = mergeMessageIntoList(s.messages, incoming);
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
      const freshAfter = get();
      if (freshAfter.activeConvId === incoming.conversationId) {
        sendMsgAck(incoming.conversationId, incoming.seq);
        if (incoming.msgType === 'REMINDER') {
          get().pushToast('收到一条到点群日程提醒！', 'success');
          get().loadAgentMetrics();
        }
        if (freshAfter.currentUser) {
          safeCacheConversationMessages(freshAfter.currentUser.id, incoming.conversationId, freshAfter.messages);
        }
        writeMemoryThreadCache(incoming.conversationId, {
          messages: freshAfter.messages,
          hasMoreHistory: freshAfter.hasMoreHistory
        });
      }
      if (get().popoutMessagesByConv[incoming.conversationId]) {
        set((s) => mergeIntoPopoutMap(s, incoming.conversationId, incoming));
      }
      if (isTauriRuntime() && !getPopoutConversationIdFromUrl() && get().openPopoutConvIds.length > 0) {
        void emitDesktopEvent('pulseim:ws-chat-push', incoming);
      }
      window.setTimeout(() => {
        if (epochAtStart === sessionEpoch) get().loadConversations();
      }, 150);
    } else {
      const cachedEntry = memoryThreadCache.get(incoming.conversationId);
      if (cachedEntry) {
        const merged = mergeMessageIntoList(cachedEntry.messages, incoming).next;
        writeMemoryThreadCache(incoming.conversationId, { messages: merged });
      }
      if (get().popoutMessagesByConv[incoming.conversationId]) {
        set((s) => mergeIntoPopoutMap(s, incoming.conversationId, incoming));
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
        messages: applyRecallToMessageList(cachedEntry.messages, String(data.msgId), data.operatorNickname)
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
        messages: applyRecallToMessageList(s.messages, String(data.msgId), data.operatorNickname)
      }));
      if (currentUser) {
        safeCacheConversationMessages(currentUser.id, activeConvId, get().messages);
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
    const convIdStr = String(data.conversationId || '');
    get().loadConversations();
    const activeConvId = get().activeConvId;
    if (convIdStr && convIdStr === activeConvId) {
      get().loadActiveMembers(convIdStr);
      if (
        data.eventType === 'JOIN_REQUEST_CREATED' ||
        data.eventType === 'JOIN_REQUEST_REVIEWED' ||
        data.eventType === 'MEMBERS_CHANGED'
      ) {
        get().loadActiveJoinRequests(convIdStr);
      }
    } else if (convIdStr && get().openPopoutConvIds.includes(convIdStr)) {
      // 同步刷新非当前激活但已开独立小窗的会话成员与群昵称状态
      get().loadActiveMembers(convIdStr);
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
        safeCacheConversationMessages(user.id, convId, get().messages);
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
    const approvalId = String(card.approvalId);
    set((s) => {
      const nextStreams = { ...s.agentStreams };
      delete nextStreams[taskId];
      const existingIdx = s.approvalCards.findIndex((c) => c.approvalId === approvalId);
      const nextCard = {
        taskId,
        approvalId,
        conversationId: convId,
        actionName: card.actionName,
        summary: card.summary,
        expireAt: Number(card.expireAt)
      };
      const nextCards =
        existingIdx >= 0
          ? s.approvalCards.map((c, idx) => (idx === existingIdx ? { ...c, ...nextCard } : c))
          : [...s.approvalCards, nextCard];
      return {
        agentStreams: nextStreams,
        approvalCards: nextCards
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
      if (isAppBackgroundOrUnfocused() && get().desktopNotifyEnabled) {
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
          emitRtcSignal(sig);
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
      case 'ERROR': {
        const errMsg = pkt.data?.message || '操作失败';
        const reqId = pkt.requestId ? String(pkt.requestId) : '';
        if (reqId) {
          clearSendTimeoutTimer(reqId);
          void removeOutboxItem(reqId);
          for (const [cid, entry] of memoryThreadCache.entries()) {
            if (entry.messages.some((m) => m.clientMsgId === reqId && m.localStatus === 'sending')) {
              writeMemoryThreadCache(cid, {
                messages: entry.messages.map((m) =>
                  m.clientMsgId === reqId && m.localStatus === 'sending'
                    ? { ...m, localStatus: 'failed' as const }
                    : m
                )
              });
            }
          }
          set((s) => {
            const hasActive = s.messages.some((m) => m.clientMsgId === reqId && m.localStatus === 'sending');
            let popoutChanged = false;
            const nextPopouts: Record<string, ChatMessage[]> = { ...s.popoutMessagesByConv };
            for (const [cid, list] of Object.entries(s.popoutMessagesByConv)) {
              if (list.some((m) => m.clientMsgId === reqId && m.localStatus === 'sending')) {
                popoutChanged = true;
                nextPopouts[cid] = list.map((m) =>
                  m.clientMsgId === reqId && m.localStatus === 'sending'
                    ? { ...m, localStatus: 'failed' as const }
                    : m
                );
              }
            }
            if (!hasActive && !popoutChanged) return s;
            return {
              ...(hasActive
                ? {
                    messages: s.messages.map((m) =>
                      m.clientMsgId === reqId && m.localStatus === 'sending'
                        ? { ...m, localStatus: 'failed' as const }
                        : m
                    )
                  }
                : {}),
              ...(popoutChanged ? { popoutMessagesByConv: nextPopouts } : {})
            };
          });
          if (isTauriRuntime() && !getPopoutConversationIdFromUrl() && !isRtcWindowFromUrl()) {
            for (const cid of get().openPopoutConvIds) {
              void emitDesktopEvent('pulseim:ws-send-failed', {
                conversationId: cid,
                clientMsgId: reqId,
                reason: errMsg
              });
            }
          }
        }
        get().pushToast(errMsg, 'error');
        break;
      }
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
    closeDetachedRtcSocket();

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
        // 断线/休眠唤醒重连后，通知所有桌面独立小窗按各自 maxLoadedSeq 增量补拉离线消息，并刷新成员状态
        const openPopouts = get().openPopoutConvIds;
        if (isTauriRuntime() && !isDesktopChildWindow()) {
          void emitDesktopEvent('pulseim:ws-reconnected', { timestamp: Date.now() });
          for (const popId of openPopouts) {
            if (popId !== cid) {
              void get().loadActiveMembers(popId);
            }
          }
        } else {
          for (const popId of openPopouts) {
            if (popId !== cid) {
              void get().syncPopoutAfterReconnect(popId);
              void get().loadActiveMembers(popId);
            }
          }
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
        // 主动改密期间旧连接必然收到网关 4001 踢出帧，禁止误判为异地顶号触发 logout 清空新会话
        if (changingPassword) {
          return;
        }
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
      rememberSession: remember,
      token: data.token,
      currentUser: data.user,
      e2eeEnabledConvs: loadE2eeEnabledConvsForUser(data.user?.id)
    });
    loadDraftsFromStorage();
    emitDesktopSessionSyncToChildren();
    get().loadMyPresence();
    get().loadConversations();
    get().loadContactsData();
    initSecurityAndPush(data.user.id, data.token);
    connectWs();
  };

  const initialStoredUser = safeJsonParse<UserProfile | null>(readStoredUserRaw(), null);

  return {
    token: readStoredToken(),
    currentUser: initialStoredUser,
    rememberSession: inferInitialRememberSession(),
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
    e2eeEnabledConvs: loadE2eeEnabledConvsForUser(initialStoredUser?.id),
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
        const isMainDesktopWindow =
          isTauriRuntime() && !getPopoutConversationIdFromUrl() && !isRtcWindowFromUrl();
        // 透明桌面主窗不在 html 根元素上写 color-scheme: dark，避免 Chromium/WebView2 在透明圆角外填充不透明暗黑画布底色
        root.style.colorScheme = isMainDesktopWindow ? '' : next;
        if (isTauriRuntime()) {
          void syncDesktopWindowTheme(next);
          if (isMainDesktopWindow && isSwitching) {
            void emitDesktopEvent('pulseim:theme-change', next);
          }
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

    ...createChatSocialSlice(set, get),
    ...createChatGroupSlice(set, get),

    changeMyPassword: async (oldPassword, newPassword) => {
      // 提前快照持久化标志，避免改密期间任何并发异步事件影响持久化判断
      const keepPersisted =
        !isTauriRuntime() ||
        (get().rememberSession &&
          typeof window !== 'undefined' &&
          Boolean(window.localStorage.getItem('im_token')));
      changingPassword = true;
      try {
        const refreshed = await apiRequest<AuthResponse>('/api/users/me/password', get().token, {
          method: 'PUT',
          body: JSON.stringify({ oldPassword, newPassword })
        });
        if (refreshed?.token) {
          persistAuthToken(refreshed.token, keepPersisted);
          persistAuthUserRaw(JSON.stringify(refreshed.user), keepPersisted);
          if (keepPersisted && refreshed.refreshToken) {
            await persistSecureRefreshToken(refreshed.refreshToken);
          }
          set({ token: refreshed.token, currentUser: refreshed.user, manualOffline: false });
          emitDesktopSessionSyncToChildren();
          clearRuntimeTimers();
          const prev = ws;
          ws = null;
          if (prev) {
            prev.onopen = null;
            prev.onclose = null;
            prev.onmessage = null;
            try {
              prev.close();
            } catch {
              // ignore
            }
          }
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
      dispatchToast(text, type, options);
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
      const currentRemember = get().rememberSession;
      const isChildWindow = isDesktopChildWindow();
      const isForcedLogout = Boolean(reason && reason.trim());
      if (!isChildWindow && !isForcedLogout && prevUser && currentRemember) {
        const existingProfile = readLastLoginProfile();
        if (!existingProfile || existingProfile.username === prevUser.username) {
          saveLastLoginProfile({
            account: existingProfile?.account || prevUser.email || prevUser.username || '',
            nickname: prevUser.nickname || prevUser.username || '用户',
            username: prevUser.username || '',
            avatar: prevUser.avatar ?? null,
            rememberSession: true
          });
        }
      }
      const keepRefreshForQuickEnter = !isChildWindow && !isForcedLogout && currentRemember;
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
      convLoadEpoch++;
      missedPongs = 0;
      hiddenUnreadCount = 0;
      updateDocumentTitle();
      resetContactsLoadState();
      cancelAllPendingCacheWrites();
      if (confirmResolver) {
        const resolver = confirmResolver;
        confirmResolver = null;
        resolver(false);
      }
      clearChatRuntimeCaches();
      wsConnectNonce++;
      wsConnecting = false;
      clearRuntimeTimers();
      closeDetachedRtcSocket();
      const currentSocket = ws;
      ws = null;
      if (currentSocket) {
        currentSocket.onopen = null;
        currentSocket.onclose = null;
        currentSocket.onmessage = null;
      }
      const isMainDesktopWithOpenWs =
        isTauriRuntime() &&
        !getPopoutConversationIdFromUrl() &&
        !isRtcWindowFromUrl() &&
        Boolean(currentSocket && currentSocket.readyState === WebSocket.OPEN);
      if (isMainDesktopWithOpenWs && currentSocket) {
        // 预留 280ms 宽限期，让独立通话窗收到 pulseim:logout 后可通过该连接发送 HANGUP/REJECT 再关闭底层 WS
        closingRtcSocket = currentSocket;
        closingRtcTimer = window.setTimeout(() => {
          closeDetachedRtcSocket();
        }, 280);
      } else if (currentSocket) {
        currentSocket.close();
      }
      if (isTauriRuntime() && !isChildWindow) {
        void emitDesktopEvent('pulseim:logout', true);
      }
      clearStoredAuthSession({ keepRefreshToken: keepRefreshForQuickEnter });
      clearE2eeRuntimeCaches();
      clearMarkdownCache();
      if (!isChildWindow) {
        void syncDesktopUnreadCount(0);
      }
      set({
        manualOffline: true,
        rememberSession: false,
        token: '',
        currentUser: null,
        navTab: 'chats',
        friends: [],
        blockedUsers: [],
        friendRequests: [],
        userLlmConfig: null,
        presenceSettings: { mode: 'ALL', exceptUserIds: [], onlyUserIds: [] },
        wsState: 'disconnected',
        wsStatusText: '未连接',
        wsRttMs: null,
        conversations: [],
        messages: [],
        messagesConvId: null,
        messagesLoading: false,
        hasMoreHistory: true,
        loadingOlder: false,
        activeConvId: null,
        activeMembers: [],
        activePins: [],
        activeJoinRequests: [],
        drafts: {},
        replyTarget: null,
        typingHint: '',
        unreadDigestBanner: null,
        unreadStartSeq: null,
        mentionJumpSeq: null,
        highlightedSeq: null,
        unreadBelowCount: 0,
        syncNotice: '',
        searchResults: [],
        searchLoading: false,
        metrics: null,
        summarizing: false,
        multiSelectMode: false,
        selectedMsgIds: [],
        viewingProfile: null,
        showPresenceModal: false,
        viewingBundle: null,
        readDetailMsg: null,
        lightboxUrl: null,
        confirmDialog: null,
        devices: [],
        e2eeEnabledConvs: {},
        myE2eeFingerprint: '',
        peerE2eeKeys: {},
        agentStreams: {},
        approvalCards: [],
        popoutMessagesByConv: {},
        popoutMembersByConv: {},
        popoutHasMoreByConv: {},
        openPopoutConvIds: [],
        globalSearchResult: null,
        globalSearchLoading: false,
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

    selectConversation: async (convId) => {
      const loadEpoch = ++convLoadEpoch;
      const sessionAtStart = sessionEpoch;
      const isStaleLoad = () =>
        loadEpoch !== convLoadEpoch || sessionAtStart !== sessionEpoch || get().activeConvId !== convId;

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
        loadingOlder: false,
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
        if (isStaleLoad()) return;
        const cached = await decryptListIfNeeded(cachedRaw);
        if (isStaleLoad()) return;
        const pending = await loadOutboxForConv();
        if (!isStaleLoad()) {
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
          if (sessionAtStart !== sessionEpoch) return;
          set((s) => ({ peerE2eeKeys: { ...s.peerE2eeKeys, [targetConv.peerUserId!]: info } }));
        });
      }

      try {
        const remoteRaw = await apiRequest<ChatMessage[]>(
          `/api/messages/history?conversationId=${encodeURIComponent(convId)}&limit=30`,
          get().token
        );
        if (isStaleLoad()) return;
        const remote = await decryptListIfNeeded(remoteRaw);
        if (isStaleLoad()) return;
        const pending = await loadOutboxForConv();
        if (isStaleLoad()) return;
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
        window.setTimeout(() => {
          if (sessionAtStart === sessionEpoch) get().loadConversations();
        }, 150);
        if (!isStaleLoad()) {
          get().loadAgentMetrics();
        }
      } catch (e: any) {
        if (!isStaleLoad()) {
          set({ messagesConvId: convId, messagesLoading: false });
          get().pushToast('加载消息失败：' + e.message, 'error');
        }
      }
    },

    loadOlderMessages: async () => {
      const { activeConvId, loadingOlder, hasMoreHistory, token, currentUser } = get();
      if (!activeConvId || loadingOlder || !hasMoreHistory) return 0;
      const targetConvId = activeConvId;
      const loadEpoch = convLoadEpoch;
      const sessionAtStart = sessionEpoch;
      const isStaleLoad = () =>
        loadEpoch !== convLoadEpoch || sessionAtStart !== sessionEpoch || get().activeConvId !== targetConvId;

      const cursor = getMinLoadedSeq();
      if (cursor <= 1) {
        set({ hasMoreHistory: false });
        return 0;
      }
      set({ loadingOlder: true });
      try {
        const olderRaw = await apiRequest<ChatMessage[]>(
          `/api/messages/history?conversationId=${encodeURIComponent(targetConvId)}&beforeSeq=${cursor}&limit=30`,
          token
        );
        if (isStaleLoad()) return 0;
        const older = await decryptListIfNeeded(olderRaw);
        if (isStaleLoad()) return 0;
        if (older.length < 30) {
          set({ hasMoreHistory: false });
        }
        if (older.length > 0) {
          let addedCount = 0;
          set((s) => {
            if (s.activeConvId !== targetConvId) return s;
            let nextList = s.messages;
            for (const msg of older) {
              const res = mergeMessageIntoList(nextList, msg);
              nextList = res.next;
              if (res.added) addedCount++;
            }
            return { messages: nextList };
          });
          if (currentUser && !isStaleLoad()) {
            safeCacheConversationMessages(currentUser.id, targetConvId, get().messages);
          }
          return addedCount;
        }
        return 0;
      } catch (e: any) {
        if (!isStaleLoad()) {
          get().pushToast('加载更早历史失败：' + e.message, 'error');
        }
        return 0;
      } finally {
        if (!isStaleLoad()) {
          set({ loadingOlder: false });
        }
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
        // 兜底 12 秒发送超时，避免主窗离线或异常丢包时小窗消息永远停在「发送中」
        clearSendTimeoutTimer(clientMsgId);
        const childEpochAtSend = sessionEpoch;
        const childTimeoutId = window.setTimeout(() => {
          sendTimeoutTimers.delete(clientMsgId);
          if (childEpochAtSend !== sessionEpoch) return;
          get().markPopoutSendFailed(targetConvId, clientMsgId, '消息发送超时，请点击重试');
        }, 12000);
        sendTimeoutTimers.set(clientMsgId, childTimeoutId);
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

      const notifyPopoutSendFailed = (convId: string, msgClientId: string, reason?: string) => {
        const cid = String(convId);
        set((s) => {
          const list = s.popoutMessagesByConv[cid];
          if (!list || !list.some((m) => m.clientMsgId === msgClientId && m.localStatus === 'sending')) {
            return s;
          }
          return {
            popoutMessagesByConv: {
              ...s.popoutMessagesByConv,
              [cid]: list.map((m) =>
                m.clientMsgId === msgClientId && m.localStatus === 'sending'
                  ? { ...m, localStatus: 'failed' as const }
                  : m
              )
            }
          };
        });
        if (
          isTauriRuntime() &&
          !getPopoutConversationIdFromUrl() &&
          !isRtcWindowFromUrl() &&
          get().openPopoutConvIds.includes(cid)
        ) {
          void emitDesktopEvent('pulseim:ws-send-failed', {
            conversationId: cid,
            clientMsgId: msgClientId,
            reason
          });
        }
      };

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
          clearSendTimeoutTimer(clientMsgId);
          const sendEpochAtDispatch = sessionEpoch;
          const timeoutId = window.setTimeout(() => {
            sendTimeoutTimers.delete(clientMsgId);
            if (sendEpochAtDispatch !== sessionEpoch) return;
            const cached = memoryThreadCache.get(targetConvId);
            if (cached && cached.messages.some((m) => m.clientMsgId === clientMsgId && m.localStatus === 'sending')) {
              writeMemoryThreadCache(targetConvId, {
                messages: cached.messages.map((m) =>
                  m.clientMsgId === clientMsgId && m.localStatus === 'sending'
                    ? { ...m, localStatus: 'failed' as const }
                    : m
                )
              });
            }
            set((s) => {
              if (!s.messages.some((m) => m.clientMsgId === clientMsgId && m.localStatus === 'sending')) {
                return s;
              }
              return {
                messages: s.messages.map((m) =>
                  m.clientMsgId === clientMsgId && m.localStatus === 'sending'
                    ? { ...m, localStatus: 'failed' as const }
                    : m
                )
              };
            });
            notifyPopoutSendFailed(targetConvId, clientMsgId, '消息发送超时，请点击重试');
          }, 10000);
          sendTimeoutTimers.set(clientMsgId, timeoutId);
        } else {
          set((s) => ({
            messages: s.messages.map((m) =>
              m.clientMsgId === clientMsgId ? { ...m, localStatus: 'failed' as const } : m
            )
          }));
          notifyPopoutSendFailed(
            targetConvId,
            clientMsgId,
            '当前网络离线，消息已写入本地发件箱，恢复联网后将自动重发'
          );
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
              const reason = '对方尚未登录新版客户端生成端到端公钥，请先关闭私密加密或提醒对方上线';
              notifyPopoutSendFailed(targetConvId, clientMsgId, reason);
              get().pushToast(reason, 'error');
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
            const reason = '端到端加密失败：' + (err?.message || '未知错误');
            notifyPopoutSendFailed(targetConvId, clientMsgId, reason);
            get().pushToast(reason, 'error');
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

    sendAudioMessage: async (blob, durationSec, transcript, targetConvId) => {
      const resolvedConvId = (targetConvId || get().activeConvId || '').trim();
      if (!resolvedConvId) {
        get().pushToast('请先选择一个会话再发送语音', 'error');
        return;
      }
      const { conversations, blockedUsers, friends } = get();
      const targetConv = conversations.find((c) => c.id === resolvedConvId);
      if (!targetConv) {
        get().pushToast('目标会话已不存在或已退出，语音未发送', 'error');
        return;
      }
      if (targetConv.type === 1 && targetConv.peerUserId) {
        const peerIdStr = String(targetConv.peerUserId);
        if (blockedUsers.some((u) => String(u.id) === peerIdStr)) {
          get().pushToast('已将对方加入黑名单，无法发送语音消息', 'error');
          return;
        }
        if (
          friends.length > 0 &&
          peerIdStr !== '10000' &&
          !friends.some((f) => String(f.id) === peerIdStr)
        ) {
          get().pushToast('对方已不是你的好友，无法发送语音消息', 'error');
          return;
        }
      }
      const ext = blob.type.includes('ogg') ? 'ogg' : blob.type.includes('mp4') ? 'm4a' : 'webm';
      const file = new File([blob], `voice-${Date.now()}.${ext}`, {
        type: blob.type || 'audio/webm'
      });
      await get().sendFileMessage(file, {
        durationSec: Math.max(1, Math.round(durationSec)),
        forceMsgType: 'AUDIO',
        conversationId: resolvedConvId,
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

    syncPopoutAfterReconnect: async (convId) => {
      const cid = String(convId || '');
      const token = get().token;
      if (!cid || !token) return 0;
      const sessionAtStart = sessionEpoch;
      const currentList = get().popoutMessagesByConv[cid] || [];
      let cursorSeq = currentList.reduce((max, m) => (m.seq > max ? m.seq : max), 0);
      if (cursorSeq <= 0) {
        await get().loadPopoutThread(cid);
        return (get().popoutMessagesByConv[cid] || []).length;
      }
      let totalAdded = 0;
      try {
        for (let page = 0; page < 5; page++) {
          const missedRaw = await apiRequest<ChatMessage[]>(
            `/api/messages/sync?conversationId=${encodeURIComponent(cid)}&afterSeq=${cursorSeq}&limit=100`,
            token
          );
          if (sessionAtStart !== sessionEpoch || !get().token) return totalAdded;
          const missed = await decryptListIfNeeded(missedRaw);
          if (sessionAtStart !== sessionEpoch || !get().token) return totalAdded;
          let batchAdded = 0;
          if (missed.length > 0) {
            set((s) => {
              let nextList = s.popoutMessagesByConv[cid] || [];
              for (const m of missed) {
                const res = mergeMessageIntoList(nextList, m);
                nextList = res.next;
                if (res.added) batchAdded++;
              }
              const trimmed = nextList.length > MAX_POPOUT_MESSAGES;
              return {
                popoutMessagesByConv: {
                  ...s.popoutMessagesByConv,
                  [cid]: trimmed ? nextList.slice(-MAX_POPOUT_MESSAGES) : nextList
                },
                ...(trimmed
                  ? { popoutHasMoreByConv: { ...s.popoutHasMoreByConv, [cid]: true } }
                  : {})
              };
            });
            totalAdded += batchAdded;
          }
          if (missedRaw.length < 100) break;
          const batchMax = missedRaw.reduce((max, m) => (m.seq > max ? m.seq : max), cursorSeq);
          if (batchMax <= cursorSeq) break;
          cursorSeq = batchMax;
        }
        const latestMsgs = get().popoutMessagesByConv[cid];
        if (latestMsgs && latestMsgs.length > 0 && totalAdded > 0) {
          writeMemoryThreadCache(cid, { messages: latestMsgs });
          const user = get().currentUser;
          if (user) {
            safeCacheConversationMessages(user.id, cid, latestMsgs);
          }
        }
        void get().loadConversations();
      } catch (e) {
        console.error('独立小窗重连增量同步失败:', e);
      }
      return totalAdded;
    },

    applyPopoutConvSync: (payload) => {
      const cid = String(payload?.conversationId || '');
      if (!cid) return;
      if (payload.removed || !payload.conversation) {
        const existed = get().conversations.some((c) => c.id === cid);
        set((s) => ({
          conversations: s.conversations.filter((c) => c.id !== cid)
        }));
        if (existed) {
          get().pushToast('该会话已被删除或你已离开该群聊', 'info');
        }
        return;
      }
      const incomingConv = payload.conversation;
      set((s) => {
        const idx = s.conversations.findIndex((c) => c.id === cid);
        const nextConvs =
          idx >= 0
            ? s.conversations.map((c, i) => (i === idx ? { ...c, ...incomingConv } : c))
            : [incomingConv, ...s.conversations];
        return { conversations: nextConvs };
      });
      if (Array.isArray(payload.members) && payload.members.length > 0) {
        get().applyMembersSyncForPopout(cid, payload.members);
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
      clearSendTimeoutTimer(ack.clientMsgId);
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

    markPopoutSendFailed: (convId, clientMsgId, reason) => {
      clearSendTimeoutTimer(clientMsgId);
      const convIdStr = String(convId);
      let changed = false;
      set((s) => {
        const list = s.popoutMessagesByConv[convIdStr];
        if (!list || !list.some((m) => m.clientMsgId === clientMsgId && m.localStatus === 'sending')) {
          return s;
        }
        changed = true;
        return {
          popoutMessagesByConv: {
            ...s.popoutMessagesByConv,
            [convIdStr]: list.map((m) =>
              m.clientMsgId === clientMsgId && m.localStatus === 'sending'
                ? { ...m, localStatus: 'failed' as const }
                : m
            )
          }
        };
      });
      if (changed && reason) {
        get().pushToast(reason, 'error');
      }
    },

    hydrateDesktopChildSession: (payload) => {
      if (!payload?.token || !payload?.currentUser) return;
      const prevToken = get().token;
      const prevUserId = get().currentUser?.id;
      // 仅写入当前子窗 sessionStorage，绝不删改 localStorage，兼顾 rememberSession=false 不落盘与 rememberSession=true 持久态
      persistChildWindowSession(payload.token, JSON.stringify(payload.currentUser));
      const isInitialHydration = !prevToken || prevUserId !== payload.currentUser.id;
      set({
        token: payload.token,
        currentUser: payload.currentUser,
        ...(isInitialHydration
          ? { e2eeEnabledConvs: loadE2eeEnabledConvsForUser(payload.currentUser.id) }
          : {}),
        ...(typeof payload.hoverActionsEnabled === 'boolean'
          ? { hoverActionsEnabled: payload.hoverActionsEnabled }
          : {})
      });
      if (payload.theme === 'light' || payload.theme === 'dark') {
        get().applyTheme(payload.theme);
      }
      if (isInitialHydration) {
        void get().loadConversations();
        if (payload.popoutConvId) {
          void get().loadPopoutThread(payload.popoutConvId);
        }
      }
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
      const popoutChildConvId = isTauriRuntime() ? getPopoutConversationIdFromUrl() : null;
      if (popoutChildConvId) {
        const list = get().popoutMessagesByConv[popoutChildConvId] || [];
        const failedMsg = list.find((m) => m.clientMsgId === clientMsgId);
        if (!failedMsg) return;
        set((s) => ({
          popoutMessagesByConv: {
            ...s.popoutMessagesByConv,
            [popoutChildConvId]: (s.popoutMessagesByConv[popoutChildConvId] || []).map((m) =>
              m.clientMsgId === clientMsgId ? { ...m, localStatus: 'sending' as const } : m
            )
          }
        }));
        clearSendTimeoutTimer(clientMsgId);
        const retryEpoch = sessionEpoch;
        const timeoutId = window.setTimeout(() => {
          sendTimeoutTimers.delete(clientMsgId);
          if (retryEpoch !== sessionEpoch) return;
          get().markPopoutSendFailed(popoutChildConvId, clientMsgId, '消息发送超时，请点击重试');
        }, 12000);
        sendTimeoutTimers.set(clientMsgId, timeoutId);
        void emitDesktopEvent('pulseim:popout-send', {
          conversationId: popoutChildConvId,
          clientMsgId,
          content: failedMsg.content,
          msgType: failedMsg.msgType === 'E2EE_TEXT' ? 'TEXT' : failedMsg.msgType,
          extra: failedMsg.extra || undefined,
          atUserIds: failedMsg.atUserIds || []
        });
        return;
      }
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
      const markSendingEverywhere = (convId: string) => {
        set((s) => {
          const nextMsgs = s.messages.map((m) =>
            m.clientMsgId === clientMsgId ? { ...m, localStatus: 'sending' as const } : m
          );
          const popList = s.popoutMessagesByConv[convId];
          return {
            messages: nextMsgs,
            ...(popList
              ? {
                  popoutMessagesByConv: {
                    ...s.popoutMessagesByConv,
                    [convId]: popList.map((m) =>
                      m.clientMsgId === clientMsgId ? { ...m, localStatus: 'sending' as const } : m
                    )
                  }
                }
              : {})
          };
        });
      };
      const list = await loadUserOutbox(uid);
      const item = list.find((o) => o.clientMsgId === clientMsgId);
      if (item) {
        markSendingEverywhere(item.conversationId);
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
      const fallback =
        get().messages.find((m) => m.clientMsgId === clientMsgId) ||
        Object.values(get().popoutMessagesByConv)
          .flat()
          .find((m) => m.clientMsgId === clientMsgId);
      if (fallback && fallback.msgType !== 'E2EE_TEXT') {
        markSendingEverywhere(fallback.conversationId);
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

    sendRtcSignal: async (payload) => {
      if (isTauriRuntime() && isRtcWindowFromUrl()) {
        await emitDesktopEvent('pulseim:rtc-signal-out', payload);
        return true;
      }
      const isTerminal = payload.signalType === 'HANGUP' || payload.signalType === 'REJECT';
      const targetSocket =
        ws && ws.readyState === WebSocket.OPEN
          ? ws
          : isTerminal && closingRtcSocket && closingRtcSocket.readyState === WebSocket.OPEN
            ? closingRtcSocket
            : null;
      if (!targetSocket) {
        if (!isTerminal || get().token) {
          get().pushToast('当前网络未连接，无法发送音视频通话信令', 'error');
        }
        return false;
      }
      targetSocket.send(
        JSON.stringify({
          type: 'RTC_SIGNAL',
          requestId: 'rtc-' + Date.now() + '-' + Math.random().toString(36).slice(2, 6),
          timestamp: Date.now(),
          data: payload
        })
      );
      return true;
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

const CHILD_DELEGATED_REFRESH_TIMEOUT_MS = 8000;

/**
 * 桌面端子窗（popout-* / rtc-call）4010 续期委托协议：
 * 严禁子窗直接读 OS 密钥链或自行登出；通过 `pulseim:refresh-request` 委托主窗执行单飞续期，
 * 等待 `pulseim:refresh-response` / `pulseim:session-sync` / `pulseim:logout`（含超时与监听清理）。
 */
async function delegateRefreshToDesktopMain(failedToken?: string): Promise<RefreshTokenResult> {
  const latest = readStoredToken();
  if (failedToken && latest && latest !== failedToken) {
    useChatStore.setState({ token: latest });
    return { status: 'ok', token: latest };
  }

  const requestId = `ref-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

  return new Promise<RefreshTokenResult>((resolve) => {
    let settled = false;
    let timeoutId: ReturnType<typeof setTimeout> | null = null;
    const unlisteners: Array<() => void> = [];

    const cleanup = () => {
      if (timeoutId !== null) {
        clearTimeout(timeoutId);
        timeoutId = null;
      }
      while (unlisteners.length > 0) {
        const fn = unlisteners.pop();
        try {
          void Promise.resolve(fn?.()).catch(() => {});
        } catch {
          // ignore
        }
      }
    };

    const finish = (result: RefreshTokenResult) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(result);
    };

    timeoutId = setTimeout(() => {
      finish({ status: 'transient_error', message: '主窗口登录续期超时，请稍后重试' });
    }, CHILD_DELEGATED_REFRESH_TIMEOUT_MS);

    void Promise.all([
      listenDesktopEvent<{
        requestId?: string;
        status?: 'ok' | 'revoked' | 'transient_error';
        token?: string;
        message?: string;
      }>('pulseim:refresh-response', (payload) => {
        if (!payload || payload.requestId !== requestId) return;
        if (payload.status === 'ok' && payload.token) {
          persistAuthToken(payload.token, false);
          useChatStore.setState({ token: payload.token });
          finish({ status: 'ok', token: payload.token });
        } else if (payload.status === 'revoked') {
          finish({ status: 'revoked', message: payload.message || '登录状态已失效，请重新登录' });
        } else {
          finish({
            status: 'transient_error',
            message: payload.message || '主窗口登录续期暂时不可用，请稍后重试'
          });
        }
      }),
      listenDesktopEvent<{ token?: string; currentUser?: UserProfile }>(
        'pulseim:session-sync',
        (payload) => {
          if (payload?.token && (!failedToken || payload.token !== failedToken)) {
            persistAuthToken(payload.token, false);
            useChatStore.setState((s) => ({
              token: payload.token!,
              currentUser: payload.currentUser || s.currentUser
            }));
            finish({ status: 'ok', token: payload.token });
          }
        }
      ),
      listenDesktopEvent<boolean>('pulseim:logout', () => {
        finish({ status: 'revoked', message: '登录状态已失效，请重新登录' });
      })
    ])
      .then((fns) => {
        if (settled) {
          fns.forEach((fn) => fn());
          return;
        }
        unlisteners.push(...fns);
        return emitDesktopEvent('pulseim:refresh-request', {
          requestId,
          failedToken
        });
      })
      .catch(() => {
        finish({ status: 'transient_error', message: '无法连接主窗口完成登录续期，请稍后重试' });
      });
  });
}

// Bootstrap global listeners and initial session restoration
setRefreshTokenHandler(async (failedToken): Promise<RefreshTokenResult> => {
  if (isDesktopChildWindow()) {
    return delegateRefreshToDesktopMain(failedToken);
  }
  const epochAtStart = sessionEpoch;
  try {
    const refreshToken = await loadSecureRefreshToken();
    if (epochAtStart !== sessionEpoch) {
      return { status: 'revoked' };
    }
    if (!refreshToken) {
      return { status: 'revoked', message: '登录状态已失效，请重新登录' };
    }
    const dev = getOrCreateDeviceIdentity();
    const data = await apiRequest<AuthResponse>('/api/auth/refresh', '', {
      method: 'POST',
      body: JSON.stringify({
        deviceId: dev.deviceId,
        refreshToken
      })
    });
    // 若刷新期间用户已主动登出，丢弃本次返回绝不复活已退出会话
    if (epochAtStart !== sessionEpoch) {
      return { status: 'revoked' };
    }
    if (!data?.token) {
      return { status: 'revoked', message: '登录状态已失效，请重新登录' };
    }
    const keepPersisted =
      !isTauriRuntime() ||
      (useChatStore.getState().rememberSession &&
        typeof window !== 'undefined' &&
        Boolean(window.localStorage.getItem('im_token')));
    persistAuthToken(data.token, keepPersisted);
    if (data.user) {
      persistAuthUserRaw(JSON.stringify(data.user), keepPersisted);
    }
    if (keepPersisted && data.refreshToken) {
      await persistSecureRefreshToken(data.refreshToken);
    }
    if (epochAtStart !== sessionEpoch) {
      return { status: 'revoked' };
    }
    useChatStore.setState((s) => ({
      token: data.token,
      currentUser: data.user || s.currentUser
    }));
    emitDesktopSessionSyncToChildren();
    return { status: 'ok', token: data.token };
  } catch (err) {
    if (epochAtStart !== sessionEpoch) {
      return { status: 'revoked' };
    }
    // 严格区分「服务端明确拒绝/吊销（4010/401/403）」与「网络/5xx/超时/密钥链瞬时故障」：
    // 瞬时故障返回 transient_error，绝不触发 logout 或清空 OS 密钥链中的有效 Refresh Token。
    if (err instanceof SecureSecretError) {
      return { status: 'transient_error', message: err.message };
    }
    if (err instanceof ApiError) {
      if (
        !err.isNetworkError &&
        (err.code === 4010 || err.httpStatus === 401 || err.httpStatus === 403)
      ) {
        return { status: 'revoked', message: err.message || '登录状态已失效，请重新登录' };
      }
      return {
        status: 'transient_error',
        message: err.message || '网络波动导致登录续期暂未完成，请稍后重试'
      };
    }
    const msg =
      err instanceof Error && err.message
        ? err.message
        : '网络波动导致登录续期暂未完成，请稍后重试';
    return { status: 'transient_error', message: msg };
  }
});

setUnauthorizedHandler((message) => {
  // 桌面端子窗严禁自行登出、广播 pulseim:logout 或清理共享 localStorage；仅由主窗统一确认后广播退场
  if (isDesktopChildWindow()) {
    return;
  }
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
let childBootstrapReadyPromise: Promise<void> = Promise.resolve();
const popoutEpochByLabel = new Map<string, number>();

/**
 * 供桌面独立子窗（如 RtcCallWindowApp）在发射 `pulseim:rtc-window-ready` 前 await，
 * 确保 `bootstrapChatStore` 中的 `pulseim:session-sync` 与 `pulseim:rtc-signal-in` 监听已全部挂载完成。
 */
export function waitForChildBootstrapReady(): Promise<void> {
  return childBootstrapReadyPromise;
}

export function bootstrapChatStore(opts?: { popoutConvId?: string | null; isRtcWindow?: boolean }): Promise<void> {
  if (bootstrapped) return childBootstrapReadyPromise;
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
        // 系统休眠唤醒时钟漂移检测（每 15 秒检测一次，跃迁 > 25 秒说明发生过系统挂起/休眠，大幅降低后台唤醒频率）
        let lastWakeCheck = Date.now();
        window.setInterval(() => {
          const now = Date.now();
          const drift = now - lastWakeCheck;
          lastWakeCheck = now;
          if (drift > 25_000) {
            triggerImmediateReconnectIfNeeded(true);
          }
        }, 15_000);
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
    // 处理来自独立子窗（popout-* / rtc-call）的 4010 委托续期请求：经主窗单飞锁统一刷新并回传结果，防并发风暴
    void listenDesktopEvent<{ requestId?: string; failedToken?: string }>(
      'pulseim:refresh-request',
      async (payload) => {
        const requestId = String(payload?.requestId || '');
        const failedToken = typeof payload?.failedToken === 'string' ? payload.failedToken : undefined;
        const respond = (res: RefreshTokenResult) => {
          if (!requestId) return;
          void emitDesktopEvent('pulseim:refresh-response', {
            requestId,
            ...res
          });
        };

        const st = useChatStore.getState();
        if (!st.token || !st.currentUser) {
          respond({ status: 'revoked', message: '登录状态已失效，请重新登录' });
          void emitDesktopEvent('pulseim:logout', true);
          return;
        }
        // 主窗已持有更新的 token 时直接回传并同步，绝不重复消费一次性 Refresh Token
        if (failedToken && st.token !== failedToken) {
          emitDesktopSessionSyncToChildren();
          respond({ status: 'ok', token: st.token });
          return;
        }

        const result = await requestTokenRefresh(failedToken || st.token);
        if (result.status === 'ok' && result.token) {
          emitDesktopSessionSyncToChildren();
          respond(result);
          return;
        }
        if (result.status === 'revoked') {
          const msg = result.message || '登录状态已失效，请重新登录';
          respond({ status: 'revoked', message: msg });
          if (useChatStore.getState().token) {
            useChatStore.getState().logout(msg);
          }
          return;
        }
        // 瞬时故障保留主窗会话与密钥链，仅通知子窗暂缓重试
        respond(result);
      }
    );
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
      // 无论是否勾选“记住登录态”，均向就绪子窗同步当前内存态 Token/用户信息，解决 sessionStorage 跨窗隔离问题
      emitDesktopSessionSyncToChildren();
      const convSnapshot = st.conversations.find((c) => c.id === cid) || null;
      const knownMembers =
        st.activeConvId === cid && st.activeMembers.length > 0
          ? st.activeMembers
          : memoryThreadCache.get(cid)?.members;
      if (convSnapshot) {
        void emitDesktopEvent('pulseim:popout-conv-sync', {
          conversationId: cid,
          conversation: convSnapshot,
          removed: false,
          members: knownMembers && knownMembers.length > 0 ? knownMembers : undefined
        });
      }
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
    void listenDesktopEvent<boolean>('pulseim:rtc-window-ready', () => {
      emitDesktopSessionSyncToChildren();
    });
    void listenDesktopEvent<{ conversationId: string; seq: number }>('pulseim:popout-read', (payload) => {
      const cid = String(payload?.conversationId || '');
      const seq = Number(payload?.seq || 0);
      if (!cid || seq <= 0) return;
      useChatStore.getState().ackPopoutRead(cid, seq);
    });
    void listenDesktopEvent<{ label?: string; epoch?: number }>('pulseim:popout-opened', (payload) => {
      const label = typeof payload?.label === 'string' ? payload.label : '';
      const epoch = typeof payload?.epoch === 'number' ? payload.epoch : 0;
      if (label && epoch > 0) {
        const prev = popoutEpochByLabel.get(label) || 0;
        if (epoch > prev) popoutEpochByLabel.set(label, epoch);
      }
    });
    void listenDesktopEvent<string | { label?: string; epoch?: number }>('pulseim:popout-closed', (payload) => {
      const rawLabel = typeof payload === 'string' ? payload : payload?.label;
      if (typeof rawLabel !== 'string' || !rawLabel.startsWith('popout-')) return;
      if (typeof payload === 'object' && payload !== null && typeof payload.epoch === 'number') {
        const latestEpoch = popoutEpochByLabel.get(rawLabel) || 0;
        if (payload.epoch < latestEpoch) {
          return;
        }
      }
      const cid = rawLabel.slice('popout-'.length);
      useChatStore.getState().unregisterPopoutConv(cid);
    });
    void listenDesktopEvent<{
      text?: string;
      type?: ToastTone;
      options?: ToastOptions;
    }>('pulseim:forward-toast', (payload) => {
      if (!payload?.text) return;
      useChatStore.getState().pushToast(payload.text, payload.type || 'info', payload.options);
    });
    void listenDesktopEvent<RtcSignalPayload>('pulseim:rtc-signal-out', (sig) => {
      if (!sig?.signalType) return;
      void useChatStore.getState().sendRtcSignal(sig);
    });
    // 主窗会话列表元信息变动（上下线/群改名/备注/成员数/删除退群）实时同步至所有已开桌面独立小窗
    useChatStore.subscribe((state, prevState) => {
      if (state.conversations === prevState.conversations) return;
      if (!state.token || state.openPopoutConvIds.length === 0) return;
      for (const cid of state.openPopoutConvIds) {
        const prevConv = prevState.conversations.find((c) => c.id === cid);
        const nextConv = state.conversations.find((c) => c.id === cid);
        if (isPopoutConvMetaChanged(prevConv, nextConv)) {
          void emitDesktopEvent('pulseim:popout-conv-sync', {
            conversationId: cid,
            conversation: nextConv || null,
            removed: Boolean(prevConv && !nextConv)
          });
        }
      }
    });
    // 主窗隐藏到系统托盘时立即切入低功耗静止态并裁剪后台会话内存缓存，显著降低常驻 CPU 与内存
    void listenDesktopEvent<boolean>('pulseim:window-hidden', () => {
      if (typeof document !== 'undefined') {
        document.documentElement.classList.add('is-window-inactive');
      }
      if (backgroundTrimTimer !== null && typeof window !== 'undefined') {
        window.clearTimeout(backgroundTrimTimer);
        backgroundTrimTimer = null;
      }
      pruneBackgroundMemory();
    });
  }

  // 独立子窗（小窗/通话窗）在判断 token 前即无条件注册全部跨窗事件桥接，
  // 彻底解决 rememberSession=false 时子窗 sessionStorage 为空导致监听器未注册、白屏或信令失联的问题
  if (isPopoutChild && isTauriRuntime()) {
    const logoutListener = !isRtcWindow
      ? [
          // 独立通话窗由 RtcCallWindowApp 自行处理 pulseim:logout（先发 HANGUP/REJECT 再销毁），避免提前强关
          listenDesktopEvent<boolean>('pulseim:logout', () => {
            void closeDesktopWindow();
          })
        ]
      : [];
    const baseChildListeners = [
      ...logoutListener,
      listenDesktopEvent<{
        token: string;
        currentUser: UserProfile;
        theme?: 'light' | 'dark';
        hoverActionsEnabled?: boolean;
        e2eeEnabledConvs?: Record<string, boolean>;
      }>('pulseim:session-sync', (payload) => {
        if (!payload?.token || !payload?.currentUser) return;
        useChatStore.getState().hydrateDesktopChildSession({
          ...payload,
          popoutConvId
        });
        if (payload.e2eeEnabledConvs && typeof payload.e2eeEnabledConvs === 'object') {
          useChatStore.setState({ e2eeEnabledConvs: payload.e2eeEnabledConvs });
        }
      }),
      listenDesktopEvent<{ userId?: string; e2eeEnabledConvs?: Record<string, boolean> }>(
        'pulseim:e2ee-convs-change',
        (payload) => {
          if (!payload?.e2eeEnabledConvs || typeof payload.e2eeEnabledConvs !== 'object') return;
          const myId = useChatStore.getState().currentUser?.id;
          if (payload.userId && myId && String(payload.userId) !== String(myId)) return;
          useChatStore.setState({ e2eeEnabledConvs: payload.e2eeEnabledConvs });
        }
      ),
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
    ];

    if (isRtcWindow) {
      childBootstrapReadyPromise = Promise.all([
        ...baseChildListeners,
        listenDesktopEvent<RtcSignalPayload>('pulseim:rtc-signal-in', (sig) => {
          if (!sig?.signalType) return;
          emitRtcSignal(sig);
        })
      ]).then(
        () => undefined,
        () => undefined
      );
    } else if (popoutConvId) {
      const listenersReady = Promise.all([
        ...baseChildListeners,
        listenDesktopEvent<{ timestamp?: number }>('pulseim:ws-reconnected', () => {
          void useChatStore.getState().syncPopoutAfterReconnect(popoutConvId);
        }),
        listenDesktopEvent<{
          conversationId: string;
          conversation: Conversation | null;
          removed?: boolean;
          members?: ConversationMember[];
        }>('pulseim:popout-conv-sync', (payload) => {
          if (String(payload?.conversationId) === popoutConvId) {
            useChatStore.getState().applyPopoutConvSync(payload);
          }
        }),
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
        listenDesktopEvent<{ conversationId: string; clientMsgId: string; reason?: string }>(
          'pulseim:ws-send-failed',
          (data) => {
            if (String(data?.conversationId) === popoutConvId && data?.clientMsgId) {
              useChatStore.getState().markPopoutSendFailed(
                popoutConvId,
                String(data.clientMsgId),
                data.reason
              );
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
        })
      ]);
      childBootstrapReadyPromise = listenersReady.then(
        () => undefined,
        () => undefined
      );
      void childBootstrapReadyPromise.then(() => {
        void emitDesktopEvent('pulseim:popout-ready', popoutConvId);
      });
    }
  }

  if (store.token && store.currentUser) {
    try {
      const drafts = safeJsonParse<Record<string, string>>(
        localStorage.getItem(`im_drafts_${store.currentUser.id}`),
        {}
      );
      const e2eeEnabledConvs = loadE2eeEnabledConvsForUser(store.currentUser.id);
      useChatStore.setState({ drafts, e2eeEnabledConvs });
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
    } else if (popoutConvId) {
      void store.loadPopoutThread(popoutConvId);
    }
  }
  return childBootstrapReadyPromise;
}
