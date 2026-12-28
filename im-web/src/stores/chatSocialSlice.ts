import type {
  Conversation,
  DeviceSessionItem,
  FriendRequestItem,
  PresenceSettings,
  SendEmailCodeResp,
  UserLlmConfig,
  UserProfile
} from '../types/im';
import { apiRequest, uploadFileWithInstantCheck } from '../utils/api';
import { persistAuthUserRaw } from '../utils/runtime';
import type { ChatStoreGet, ChatStoreSet, ChatStoreState } from './chatStoreTypes';

let lastContactsLoadedAt = 0;
let inflightContactsLoad: Promise<void> | null = null;

export function resetContactsLoadState(): void {
  lastContactsLoadedAt = 0;
  inflightContactsLoad = null;
}

type SocialSliceKeys =
  | 'loadFriends'
  | 'loadContactsData'
  | 'sendFriendRequest'
  | 'acceptFriendRequest'
  | 'rejectFriendRequest'
  | 'deleteFriend'
  | 'blockUser'
  | 'unblockUser'
  | 'loadMyLlmConfig'
  | 'saveMyLlmConfig'
  | 'refreshMyProfile'
  | 'openProfile'
  | 'uploadAvatarFile'
  | 'updateMyProfile'
  | 'sendBindEmailCode'
  | 'updateMyEmail'
  | 'searchUsers'
  | 'isStealthForConv'
  | 'loadMyPresence'
  | 'saveMyPresence'
  | 'loadDevices'
  | 'kickDevice';

export function createChatSocialSlice(
  set: ChatStoreSet,
  get: ChatStoreGet
): Pick<ChatStoreState, SocialSliceKeys> {
  return {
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
        if (!force) {
          return inflightContactsLoad;
        }
        await inflightContactsLoad;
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
      await get().loadContactsData({ force: true });
      const vp = get().viewingProfile;
      if (vp && String(vp.id) === String(targetUserId)) {
        await get().openProfile(targetUserId);
      }
      const restored = get().friends.some((f) => String(f.id) === String(targetUserId));
      get().pushToast(restored ? '已解除拉黑，好友已恢复至通讯录' : '已移出黑名单', 'success');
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
        persistAuthUserRaw(JSON.stringify(fresh), get().rememberSession);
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
      persistAuthUserRaw(JSON.stringify(updated), get().rememberSession);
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
      persistAuthUserRaw(JSON.stringify(updated), get().rememberSession);
      set((s) => ({
        currentUser: updated,
        viewingProfile:
          s.viewingProfile && String(s.viewingProfile.id) === String(updated.id) ? updated : s.viewingProfile
      }));
      get().pushToast('绑定邮箱已更新', 'success');
    },

    searchUsers: async (keyword) =>
      apiRequest<UserProfile[]>(`/api/users/search?keyword=${encodeURIComponent(keyword)}`, get().token),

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
    }
  };
}
