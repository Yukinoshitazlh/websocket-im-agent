import type {
  AgentStreamState,
  ChatMessage,
  ConversationMember,
  PinnedMessage
} from '../types/im';

export const MAX_MEMORY_THREAD_CACHE = 4;
export const MAX_CACHED_MESSAGES_PER_THREAD = 50;
export const MAX_LIVE_MESSAGES_SOFT = 180;
export const MAX_LIVE_MESSAGES_KEEP = 130;
export const MAX_POPOUT_MESSAGES = 80;
export const BACKGROUND_MEMORY_TRIM_DELAY_MS = 60_000;

export function drainPendingStreamChunks(state: AgentStreamState): string {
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

/**
 * 严格弱序消息比较器（满足自反性、反对称性与传递性）：
 * 1. 已确认消息（seq > 0）严格排在未确认乐观消息（seq <= 0）之前；
 * 2. 已确认消息按 (seq, createdAt, idKey) 升序；
 * 3. 未确认消息按 (createdAt, idKey) 升序。
 */
export function compareMessages(a: ChatMessage, b: ChatMessage): number {
  const aConfirmed = a.seq > 0;
  const bConfirmed = b.seq > 0;
  if (aConfirmed !== bConfirmed) {
    return aConfirmed ? -1 : 1;
  }
  if (aConfirmed && bConfirmed && a.seq !== b.seq) {
    return a.seq - b.seq;
  }
  const timeDiff = (a.createdAt || 0) - (b.createdAt || 0);
  if (timeDiff !== 0) return timeDiff;
  const keyA = String(a.clientMsgId || a.id || '');
  const keyB = String(b.clientMsgId || b.id || '');
  if (keyA === keyB) return 0;
  return keyA < keyB ? -1 : 1;
}

export function sortMessages(list: ChatMessage[]): ChatMessage[] {
  return [...list].sort(compareMessages);
}

export function extractImageThumbFromMessage(msg?: ChatMessage | null): string | null {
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

export function enrichReplyThumbnails(list: ChatMessage[]): ChatMessage[] {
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

function preserveReplyThumb(prev: ChatMessage, incoming: ChatMessage): ChatMessage {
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
}

function binaryInsertIndex(list: ChatMessage[], target: ChatMessage): number {
  let lo = 0;
  let hi = list.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (compareMessages(list[mid], target) <= 0) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }
  return lo;
}

function findConfirmedBySeq(list: ChatMessage[], seq: number): number {
  const len = list.length;
  if (len === 0) return -1;
  // 快路径：多数已确认消息列表按 seq 升序排在前缀区，尾部检查 O(1) 短路
  const last = list[len - 1];
  if (last.seq > 0 && seq > last.seq) {
    return -1;
  }
  // 二分定位 seq（仅当 confirmed 前缀有序时直接命中，兼容未排序调用方）
  let lo = 0;
  let hi = len - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    const midSeq = list[mid].seq;
    if (midSeq === seq) return mid;
    if (midSeq > 0 && midSeq < seq) {
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  // 兜底线性扫描（仅处理外部传入乱序列表的极端情形）
  for (let i = len - 1; i >= 0; i--) {
    if (list[i].seq === seq) return i;
  }
  return -1;
}

export function mergeMessageIntoList(
  list: ChatMessage[],
  msg: ChatMessage
): { next: ChatMessage[]; added: boolean } {
  const len = list.length;
  if (len === 0) {
    return { next: [msg], added: true };
  }

  let cidIdx = -1;
  if (msg.clientMsgId) {
    // 逆序扫描：待确认/最近消息集中于队尾，平均 O(1) 命中
    for (let i = len - 1; i >= 0; i--) {
      if (list[i].clientMsgId === msg.clientMsgId) {
        cidIdx = i;
        break;
      }
    }
  }
  const seqIdx = msg.seq > 0 ? findConfirmedBySeq(list, msg.seq) : -1;

  // 若异常重放或损坏缓存导致 clientMsgId 与 seq 分别命中不同索引，折叠为单条以无条件保持双向唯一性
  if (cidIdx >= 0 && seqIdx >= 0 && cidIdx !== seqIdx) {
    const merged = preserveReplyThumb(preserveReplyThumb(list[seqIdx], list[cidIdx]), msg);
    const filtered: ChatMessage[] = [];
    for (let i = 0; i < len; i++) {
      if (i !== cidIdx && i !== seqIdx) filtered.push(list[i]);
    }
    const insertAt = binaryInsertIndex(filtered, merged);
    const next = new Array<ChatMessage>(filtered.length + 1);
    for (let i = 0; i < insertAt; i++) next[i] = filtered[i];
    next[insertAt] = merged;
    for (let i = insertAt; i < filtered.length; i++) next[i + 1] = filtered[i];
    return { next, added: false };
  }

  const matchIdx = cidIdx >= 0 ? cidIdx : seqIdx;

  if (matchIdx >= 0) {
    const merged = preserveReplyThumb(list[matchIdx], msg);
    const prevOk = matchIdx === 0 || compareMessages(list[matchIdx - 1], merged) <= 0;
    const nextOk = matchIdx === len - 1 || compareMessages(merged, list[matchIdx + 1]) <= 0;
    if (prevOk && nextOk) {
      // 原位序不变：单次浅拷贝，零 TimSort 分配
      const next = list.slice();
      next[matchIdx] = merged;
      return { next, added: false };
    }
    // 位置变动（如乐观 seq:0 确认升级为 seq>0）：移除旧位并二分插入，仅分配一次目标数组
    const without = new Array<ChatMessage>(len - 1);
    for (let i = 0; i < matchIdx; i++) without[i] = list[i];
    for (let i = matchIdx + 1; i < len; i++) without[i - 1] = list[i];
    const insertAt = binaryInsertIndex(without, merged);
    const next = new Array<ChatMessage>(len);
    for (let i = 0; i < insertAt; i++) next[i] = without[i];
    next[insertAt] = merged;
    for (let i = insertAt; i < without.length; i++) next[i + 1] = without[i];
    return { next, added: false };
  }

  // 新增消息快路径：95%+ 实时消息严格递增追加到队尾，单次拷贝零排序
  if (compareMessages(list[len - 1], msg) <= 0) {
    const next = list.slice();
    next.push(msg);
    return { next, added: true };
  }

  // 乱序/历史消息：O(log N) 二分插入，单次目标数组分配
  const insertAt = binaryInsertIndex(list, msg);
  const next = new Array<ChatMessage>(len + 1);
  for (let i = 0; i < insertAt; i++) next[i] = list[i];
  next[insertAt] = msg;
  for (let i = insertAt; i < len; i++) next[i + 1] = list[i];
  return { next, added: true };
}

export function applyReadReceiptToMembers(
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

export function mergeMembersMonotonicWithWatermarks(
  watermarks: Map<string, number> | undefined,
  prevMembers: ConversationMember[] | undefined,
  incoming: ConversationMember[]
): ConversationMember[] {
  const prevByUser = new Map<string, number>();
  if (prevMembers) {
    for (const m of prevMembers) {
      prevByUser.set(String(m.userId), m.lastReadSeq || 0);
    }
  }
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

export function applyReactionToMessageList(
  list: ChatMessage[],
  data: { msgId: string; userId: string; nickname: string; emoji: string; added: boolean },
  myId: string
): ChatMessage[] {
  const actorId = String(data.userId);
  const isMe = actorId === myId;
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
          users: [data.nickname],
          userIds: [actorId]
        });
      } else {
        const g = currentReactions[groupIdx];
        if (Array.isArray(g.userIds) && g.userIds.length === g.users.length) {
          const existingIdx = g.userIds.indexOf(actorId);
          if (existingIdx >= 0) {
            const users = [...g.users];
            users[existingIdx] = data.nickname;
            currentReactions[groupIdx] = {
              ...g,
              users,
              count: g.userIds.length,
              reactedByMe: isMe ? true : g.reactedByMe
            };
          } else {
            const users = [...g.users, data.nickname];
            const userIds = [...g.userIds, actorId];
            currentReactions[groupIdx] = {
              ...g,
              users,
              userIds,
              count: userIds.length,
              reactedByMe: isMe ? true : g.reactedByMe
            };
          }
        } else {
          // 兼容无 userIds 的旧服务端快照：防重（自己重复点）、支持同名不同人
          if (isMe && g.reactedByMe) {
            return m;
          }
          const users = [...g.users, data.nickname];
          currentReactions[groupIdx] = {
            ...g,
            users,
            count: Math.max(g.count + 1, users.length),
            reactedByMe: isMe ? true : g.reactedByMe
          };
        }
      }
    } else if (groupIdx >= 0) {
      const g = currentReactions[groupIdx];
      if (Array.isArray(g.userIds) && g.userIds.length === g.users.length) {
        const idx = g.userIds.indexOf(actorId);
        if (idx >= 0) {
          const users = [...g.users];
          const userIds = [...g.userIds];
          users.splice(idx, 1);
          userIds.splice(idx, 1);
          if (userIds.length <= 0) {
            currentReactions.splice(groupIdx, 1);
          } else {
            currentReactions[groupIdx] = {
              ...g,
              users,
              userIds,
              count: userIds.length,
              reactedByMe: isMe ? false : g.reactedByMe
            };
          }
        }
      } else {
        // 仅移除首个匹配昵称（避免误删同名用户）；若用户改过昵称且为本人，仍安全递减计数
        const users = [...g.users];
        const nickIdx = users.indexOf(data.nickname);
        if (nickIdx >= 0) {
          users.splice(nickIdx, 1);
        } else if (isMe && g.reactedByMe && users.length > 0) {
          users.pop();
        }
        const nextCount = Math.max(0, Math.min(g.count - 1, users.length));
        if (nextCount <= 0) {
          currentReactions.splice(groupIdx, 1);
        } else {
          currentReactions[groupIdx] = {
            ...g,
            users,
            count: nextCount,
            reactedByMe: isMe ? false : g.reactedByMe
          };
        }
      }
    }
    return { ...m, reactions: currentReactions };
  });
  return changed ? next : list;
}

export function applyRecallToMessageList(
  list: ChatMessage[],
  msgId: string,
  operatorNickname: string
): ChatMessage[] {
  const idStr = String(msgId);
  const label = `${operatorNickname || '对方'} 撤回了一条消息`;
  let changed = false;
  const next = list.map((m) => {
    if (String(m.id) === idStr) {
      changed = true;
      return { ...m, status: 2, content: label };
    }
    if (String(m.replyToMsgId) === idStr) {
      changed = true;
      return { ...m, replyToContent: '已撤回一条消息', replyToMsgType: null, replyToThumbnailUrl: null };
    }
    return m;
  });
  return changed ? next : list;
}

export function mergeIntoPopoutMap(
  state: {
    popoutMessagesByConv: Record<string, ChatMessage[]>;
    popoutHasMoreByConv: Record<string, boolean>;
  },
  convId: string,
  incoming: ChatMessage
) {
  const mergedPopout = mergeMessageIntoList(state.popoutMessagesByConv[convId] || [], incoming).next;
  const trimmedPopout = mergedPopout.length > MAX_POPOUT_MESSAGES;
  return {
    popoutMessagesByConv: {
      ...state.popoutMessagesByConv,
      [convId]: trimmedPopout ? mergedPopout.slice(-MAX_POPOUT_MESSAGES) : mergedPopout
    },
    ...(trimmedPopout
      ? { popoutHasMoreByConv: { ...state.popoutHasMoreByConv, [convId]: true } }
      : {})
  };
}

export function trimLiveMessageList(list: ChatMessage[]): { list: ChatMessage[]; trimmed: boolean } {
  if (list.length <= MAX_LIVE_MESSAGES_SOFT) {
    return { list, trimmed: false };
  }
  return { list: list.slice(-MAX_LIVE_MESSAGES_KEEP), trimmed: true };
}

export function areMessageListsEquivalent(a: ChatMessage[], b: ChatMessage[]): boolean {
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

export function arePinsEquivalent(a: PinnedMessage[], b: PinnedMessage[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i].msgId !== b[i].msgId || a[i].seq !== b[i].seq || a[i].preview !== b[i].preview) {
      return false;
    }
  }
  return true;
}

export function areMembersEquivalent(a: ConversationMember[], b: ConversationMember[]): boolean {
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
