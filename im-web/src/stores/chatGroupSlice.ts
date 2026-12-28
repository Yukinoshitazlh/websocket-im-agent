import type {
  AgentMetrics,
  ChatMessage,
  Conversation,
  ConversationMember,
  ForwardBundleMeta,
  GlobalSearchResult,
  GroupJoinRequestItem,
  InviteMembersResult,
  PinnedMessage,
  ReactionGroup
} from '../types/im';
import { apiRequest } from '../utils/api';
import { clearCachedMessages } from '../utils/db';
import {
  ensureAndPublishMyE2eeKey,
  fetchPeerE2eeKey,
  isWebCryptoE2eeSupported
} from '../utils/e2ee';
import {
  emitDesktopEvent,
  getPopoutConversationIdFromUrl,
  isTauriRuntime
} from '../utils/runtime';
import { areMembersEquivalent, arePinsEquivalent } from './chatMessageDomain';
import {
  memoryThreadCache,
  mergeMembersMonotonic,
  saveE2eeEnabledConvsForUser,
  writeMemoryThreadCache
} from './chatRuntimeState';
import type { ChatStoreGet, ChatStoreSet, ChatStoreState } from './chatStoreTypes';

type GroupSliceKeys =
  | 'loadConversations'
  | 'loadActiveMembers'
  | 'loadActivePins'
  | 'startDirect'
  | 'createGroup'
  | 'updateConvPreferences'
  | 'updateGroupAnnouncement'
  | 'updateGroupSettings'
  | 'loadActiveJoinRequests'
  | 'approveJoinRequest'
  | 'rejectJoinRequest'
  | 'markConvAsReadManual'
  | 'markConvAsUnreadManual'
  | 'deleteConversationForMe'
  | 'inviteGroupMembers'
  | 'kickGroupMember'
  | 'leaveGroup'
  | 'renameGroup'
  | 'toggleConvE2ee'
  | 'globalSearch'
  | 'clearGlobalSearch'
  | 'recallMessage'
  | 'toggleReaction'
  | 'pinMessage'
  | 'unpinMessage'
  | 'enterMultiSelect'
  | 'toggleSelectMsg'
  | 'exitMultiSelect'
  | 'sendForwardBundle'
  | 'triggerAiSummary'
  | 'loadAgentMetrics'
  | 'searchConversationHistory';

export function createChatGroupSlice(
  set: ChatStoreSet,
  get: ChatStoreGet
): Pick<ChatStoreState, GroupSliceKeys> {
  return {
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
      const uid = get().currentUser?.id;
      saveE2eeEnabledConvsForUser(uid, nextMap);
      if (isTauriRuntime() && !getPopoutConversationIdFromUrl()) {
        void emitDesktopEvent('pulseim:e2ee-convs-change', {
          userId: uid || '',
          e2eeEnabledConvs: nextMap
        });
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
}
