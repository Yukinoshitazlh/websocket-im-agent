import './_ts-resolver.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const {
  applyReactionToMessageList,
  compareMessages,
  mergeMessageIntoList,
  sortMessages
} = await import('../src/stores/chatMessageDomain.ts');
const {
  clearChatRuntimeCaches,
  clearSendTimeoutTimer,
  sendTimeoutTimers
} = await import('../src/stores/chatRuntimeState.ts');
const {
  cacheConversationMessages,
  cancelAllPendingCacheWrites,
  getPendingCacheWriteCount
} = await import('../src/utils/db.ts');
const {
  clearE2eeRuntimeCaches,
  decryptE2eeMessage,
  encryptE2eeMessage
} = await import('../src/utils/e2ee.ts');
const { resolveAssetUrl } = await import('../src/utils/runtime.ts');

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const srcRoot = path.resolve(__dirname, '../src');

function createMockLocalStorage() {
  const map = new Map();
  return {
    getItem(k) {
      return map.has(k) ? map.get(k) : null;
    },
    setItem(k, v) {
      map.set(k, String(v));
    },
    removeItem(k) {
      map.delete(k);
    },
    clear() {
      map.clear();
    }
  };
}

test('Phase 5 [V1]: compareMessages is permutation-invariant across mixed confirmed/optimistic messages', () => {
  const msgs = [
    { id: 'm3', clientMsgId: 'c3', seq: 3, createdAt: 100 },
    { id: 'm1', clientMsgId: 'c1', seq: 1, createdAt: 500 },
    { id: 'm2', clientMsgId: 'c2', seq: 2, createdAt: 300 },
    { id: '', clientMsgId: 'opt-b', seq: 0, createdAt: 250 },
    { id: '', clientMsgId: 'opt-a', seq: 0, createdAt: 250 },
    { id: '', clientMsgId: 'opt-c', seq: 0, createdAt: 50 }
  ];
  const expected = ['c1', 'c2', 'c3', 'opt-c', 'opt-a', 'opt-b'];
  const forward = sortMessages(msgs).map((m) => m.clientMsgId);
  const reversed = sortMessages([...msgs].reverse()).map((m) => m.clientMsgId);
  assert.deepEqual(forward, expected);
  assert.deepEqual(reversed, expected);
  for (const a of msgs) {
    assert.equal(compareMessages(a, a), 0);
    for (const b of msgs) {
      const ab = Math.sign(compareMessages(a, b));
      const ba = Math.sign(compareMessages(b, a));
      assert.equal(ab, ba === 0 ? 0 : -ba);
    }
  }
});

test('Phase 5 [V2]: cancelAllPendingCacheWrites clears debounced IDB queue & chat.ts enforces safeCache', async () => {
  await cacheConversationMessages('u1', 'conv-1', [{ id: '1', seq: 1, content: 'hi' }]);
  await cacheConversationMessages('u1', 'conv-2', [{ id: '2', seq: 2, content: 'yo' }]);
  assert.equal(getPendingCacheWriteCount(), 2);
  cancelAllPendingCacheWrites();
  assert.equal(getPendingCacheWriteCount(), 0);

  const chatSrc = fs.readFileSync(path.join(srcRoot, 'stores/chat.ts'), 'utf8');
  const rawCacheCalls = chatSrc.match(/\bcacheConversationMessages\(/g) || [];
  assert.equal(
    rawCacheCalls.length,
    1,
    'Only safeCacheConversationMessages wrapper may invoke cacheConversationMessages directly'
  );
  assert.match(chatSrc, /cancelAllPendingCacheWrites\(\)/);
});

test('Phase 5 [V3]: mergeMessageIntoList deduplicates older history & chat.ts guards convLoadEpoch', () => {
  const existing = [
    { id: 'm10', clientMsgId: 'c10', seq: 10, createdAt: 1000, content: 'ten' },
    { id: '', clientMsgId: 'c9', seq: 0, createdAt: 950, content: 'optimistic nine' }
  ];
  const olderPage = [
    { id: 'm9', clientMsgId: 'c9', seq: 9, createdAt: 900, content: 'confirmed nine' },
    { id: 'm10', clientMsgId: 'c10', seq: 10, createdAt: 1000, content: 'ten' },
    { id: 'm8', clientMsgId: 'c8', seq: 8, createdAt: 800, content: 'eight' }
  ];
  let acc = existing;
  let added = 0;
  for (const m of olderPage) {
    const res = mergeMessageIntoList(acc, m);
    acc = res.next;
    if (res.added) added++;
  }
  assert.equal(added, 1, 'Only seq 8 is genuinely new; seq 9 merges by clientMsgId, seq 10 deduplicates');
  assert.deepEqual(acc.map((m) => m.seq), [8, 9, 10]);

  const chatSrc = fs.readFileSync(path.join(srcRoot, 'stores/chat.ts'), 'utf8');
  assert.match(chatSrc, /let convLoadEpoch = 0/);
  assert.match(chatSrc, /const loadEpoch = \+\+convLoadEpoch/);
  assert.match(chatSrc, /loadEpoch !== convLoadEpoch/);
});

test('Phase 5 [V4 & V5 & V7 & V8]: sessionEpoch, timer teardown, background ACK cache patch, and approval dedup', () => {
  const prevWin = globalThis.window;
  let clearedCount = 0;
  globalThis.window = {
    clearTimeout: () => {
      clearedCount++;
    }
  };
  try {
    sendTimeoutTimers.set('cm-1', 101);
    sendTimeoutTimers.set('cm-2', 102);
    clearSendTimeoutTimer('cm-1');
    assert.equal(sendTimeoutTimers.size, 1);
    clearChatRuntimeCaches();
    assert.equal(sendTimeoutTimers.size, 0);
    assert.equal(clearedCount, 2);
  } finally {
    globalThis.window = prevWin;
  }

  const chatSrc = fs.readFileSync(path.join(srcRoot, 'stores/chat.ts'), 'utf8');
  assert.match(chatSrc, /if \(epochAtStart !== sessionEpoch \|\| !get\(\)\.token\)/);
  assert.match(chatSrc, /if \(backgroundTrimTimer !== null\) window\.clearTimeout\(backgroundTrimTimer\)/);
  assert.match(chatSrc, /if \(popoutReadRefreshTimer !== null\) window\.clearTimeout\(popoutReadRefreshTimer\)/);
  assert.match(chatSrc, /if \(confirmResolver\) \{[\s\S]*?resolver\(false\)/);
  assert.match(chatSrc, /presenceSettings:\s*\{\s*mode:\s*'ALL'/);
  assert.match(chatSrc, /e2eeEnabledConvs:\s*\{\}/);
  assert.match(chatSrc, /const cachedEntry = memoryThreadCache\.get\(convIdStr\);[\s\S]*?patchedCache/);
  assert.match(chatSrc, /s\.approvalCards\.findIndex\(\(c\) => c\.approvalId === approvalId\)/);
});

test('Phase 5 [V6]: applyReactionToMessageList handles duplicate nicknames and renamed self-unreact cleanly', () => {
  const base = [{ id: 'msg-1', seq: 1, content: 'hello', reactions: [] }];

  // Two distinct users with identical nickname "小明"
  const afterU1 = applyReactionToMessageList(
    base,
    { msgId: 'msg-1', userId: 'u1', nickname: '小明', emoji: '👍', added: true },
    'u1'
  );
  const afterU2 = applyReactionToMessageList(
    afterU1,
    { msgId: 'msg-1', userId: 'u2', nickname: '小明', emoji: '👍', added: true },
    'u1'
  );
  assert.equal(afterU2[0].reactions[0].count, 2);
  assert.equal(afterU2[0].reactions[0].reactedByMe, true);

  // u2 removes reaction -> u1 must still remain!
  const afterU2Remove = applyReactionToMessageList(
    afterU2,
    { msgId: 'msg-1', userId: 'u2', nickname: '小明', emoji: '👍', added: false },
    'u1'
  );
  assert.equal(afterU2Remove[0].reactions.length, 1);
  assert.equal(afterU2Remove[0].reactions[0].count, 1);
  assert.equal(afterU2Remove[0].reactions[0].reactedByMe, true);

  // u1 renames nickname to "大明" and removes reaction -> must remove cleanly by userId!
  const afterU1RemoveRenamed = applyReactionToMessageList(
    afterU2Remove,
    { msgId: 'msg-1', userId: 'u1', nickname: '大明', emoji: '👍', added: false },
    'u1'
  );
  assert.equal(afterU1RemoveRenamed[0].reactions.length, 0);

  // Legacy server-hydrated ReactionGroup without userIds: duplicate nicknames + renamed self-unreact
  const legacyMsg = [
    {
      id: 'msg-2',
      seq: 2,
      content: 'legacy',
      reactions: [{ emoji: '🔥', count: 2, reactedByMe: true, users: ['旧昵称', '同名路人'] }]
    }
  ];
  const afterLegacySelfRemove = applyReactionToMessageList(
    legacyMsg,
    { msgId: 'msg-2', userId: 'me', nickname: '新昵称', emoji: '🔥', added: false },
    'me'
  );
  assert.equal(afterLegacySelfRemove[0].reactions[0].count, 1);
  assert.equal(afterLegacySelfRemove[0].reactions[0].reactedByMe, false);
});

test('Phase 5 [V9]: E2EE v2 explicitly rejects convId & senderId mismatch in envelope', async () => {
  const prevWin = globalThis.window;
  const prevLs = globalThis.localStorage;
  globalThis.window = {
    crypto: globalThis.crypto,
    location: { protocol: 'https:', hostname: 'im.local', origin: 'https://im.local' }
  };
  globalThis.localStorage = createMockLocalStorage();
  clearE2eeRuntimeCaches();

  try {
    const bobKp = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
    const bobPub = await crypto.subtle.exportKey('jwk', bobKp.publicKey);
    const bobPriv = await crypto.subtle.exportKey('jwk', bobKp.privateKey);
    globalThis.localStorage.setItem(
      'pulseim_e2ee_kp_v1_bob',
      JSON.stringify({ publicJwk: bobPub, privateJwk: bobPriv })
    );

    const envStr = await encryptE2eeMessage('alice', JSON.stringify(bobPub), 'top secret', 'conv-A');
    const wrongConv = await decryptE2eeMessage('bob', 'alice', envStr, { conversationId: 'conv-B' });
    assert.match(wrongConv, /会话标识不匹配/);

    const wrongSender = await decryptE2eeMessage('bob', 'mallory', envStr, { conversationId: 'conv-A' });
    assert.match(wrongSender, /发送方身份与信封声明不一致/);

    const valid = await decryptE2eeMessage('bob', 'alice', envStr, { conversationId: 'conv-A' });
    assert.equal(valid, 'top secret');
  } finally {
    clearE2eeRuntimeCaches();
    globalThis.window = prevWin;
    globalThis.localStorage = prevLs;
  }
});

test('Phase 5 [V10 & V11 & V12]: XHR abort/timeout handlers, App non-stale ref, and URL sanitizer', () => {
  const apiSrc = fs.readFileSync(path.join(srcRoot, 'utils/api.ts'), 'utf8');
  assert.match(apiSrc, /xhr\.timeout\s*=/);
  assert.match(apiSrc, /xhr\.onabort\s*=/);
  assert.match(apiSrc, /xhr\.ontimeout\s*=/);

  const appSrc = fs.readFileSync(path.join(srcRoot, 'App.tsx'), 'utf8');
  assert.match(appSrc, /handleQuickActionRef\.current\(/);

  assert.equal(resolveAssetUrl('blob:javascript:alert(1)'), '');
  assert.equal(resolveAssetUrl('blob:http://127.0.0.1:5173/abc'), 'blob:http://127.0.0.1:5173/abc');
  assert.equal(resolveAssetUrl('/uploads/pic.webp'), '/uploads/pic.webp');
});
