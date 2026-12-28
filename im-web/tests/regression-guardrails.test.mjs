import './_ts-resolver.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const { renderMarkdownSafe, sanitizeUrl } = await import('../src/utils/markdown.ts');
const { getInitialLetter, groupByInitial } = await import('../src/utils/pinyin.ts');
const {
  avatarColor,
  avatarInitial,
  formatCallDuration,
  formatCallRecordLabel,
  formatDateDivider,
  formatFileSize,
  formatIsoDateTime,
  formatTimeShort,
  parseCallRecordMeta,
  parseFileMeta,
  parseForwardBundle
} = await import('../src/utils/format.ts');
const {
  checkDesktopUpdate,
  deriveWsUrlFromServerBase,
  normalizeBaseUrl,
  resolveAssetUrl
} = await import('../src/utils/runtime.ts');
const {
  apiRequest
} = await import('../src/utils/api.ts');
const {
  resolveRuntimeIceServers
} = await import('../src/utils/rtcHelpers.ts');
const {
  clearE2eeRuntimeCaches,
  decryptE2eeMessage,
  encryptE2eeMessage
} = await import('../src/utils/e2ee.ts');
const {
  E2EE_CONVS_STORAGE_KEY,
  e2eeConvsStorageKeyForUser,
  loadE2eeEnabledConvsForUser,
  saveE2eeEnabledConvsForUser
} = await import('../src/stores/chatRuntimeState.ts');
const { useChatStore, waitForChildBootstrapReady } = await import('../src/stores/chat.ts');
const { findEditableTarget } = await import('../src/utils/contextMenuGuard.ts');

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '../..');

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

test('Guardrail [XSS/URL]: resolveAssetUrl blocks dangerous schemes and control-char bypasses', () => {
  assert.equal(resolveAssetUrl('javascript:alert(1)'), '');
  assert.equal(resolveAssetUrl('  java\n\tscript:alert(1)'), '');
  assert.equal(resolveAssetUrl('vbscript:msgbox(1)'), '');
  assert.equal(resolveAssetUrl('data:text/html,<script>alert(1)</script>'), '');
  assert.equal(resolveAssetUrl('//evil.example.com/a.png'), '');
  assert.equal(resolveAssetUrl('https://cdn.example.com/pic.png'), 'https://cdn.example.com/pic.png');
  assert.equal(resolveAssetUrl('data:image/png;base64,iVBORw0KGgo='), 'data:image/png;base64,iVBORw0KGgo=');
  assert.equal(resolveAssetUrl('blob:https://app.local/123'), 'blob:https://app.local/123');
  assert.equal(resolveAssetUrl('/uploads/20261224/ok.jpg'), '/uploads/20261224/ok.jpg');
});

test('Guardrail [Markdown]: code blocks escape HTML and links enforce rel=noopener noreferrer', () => {
  const html = renderMarkdownSafe('[docs](https://example.com) and [bad](javascript:alert(1))');
  assert.ok(html.includes('href="https://example.com/"'));
  assert.ok(html.includes('rel="noopener noreferrer"'));
  assert.ok(!html.includes('javascript:'));

  const codeHtml = renderMarkdownSafe('```unknownlang\n<script>x</script>\n```');
  assert.ok(!codeHtml.includes('<script>x</script>'));
  assert.ok(codeHtml.includes('&lt;script&gt;'));
  assert.ok(codeHtml.includes('data-copy-code="1"'));
});

test('Guardrail [E2EE v2]: round-trip, fail-closed, cross-conversation AAD isolation, and TOFU MitM block', async () => {
  const origWindow = globalThis.window;
  const origStorage = globalThis.localStorage;
  const storage = createMockLocalStorage();
  globalThis.localStorage = storage;
  globalThis.window = {
    crypto: globalThis.crypto,
    location: { protocol: 'https:', hostname: 'im.example.com', origin: 'https://im.example.com' }
  };

  try {
    clearE2eeRuntimeCaches();

    // Pre-generate Alice & Bob key pairs via WebCrypto
    const aliceKp = await globalThis.crypto.subtle.generateKey(
      { name: 'ECDH', namedCurve: 'P-256' },
      true,
      ['deriveBits']
    );
    const bobKp = await globalThis.crypto.subtle.generateKey(
      { name: 'ECDH', namedCurve: 'P-256' },
      true,
      ['deriveBits']
    );
    const malloryKp = await globalThis.crypto.subtle.generateKey(
      { name: 'ECDH', namedCurve: 'P-256' },
      true,
      ['deriveBits']
    );

    const alicePub = await globalThis.crypto.subtle.exportKey('jwk', aliceKp.publicKey);
    const alicePriv = await globalThis.crypto.subtle.exportKey('jwk', aliceKp.privateKey);
    const bobPub = await globalThis.crypto.subtle.exportKey('jwk', bobKp.publicKey);
    const bobPriv = await globalThis.crypto.subtle.exportKey('jwk', bobKp.privateKey);
    const malloryPub = await globalThis.crypto.subtle.exportKey('jwk', malloryKp.publicKey);
    const malloryPriv = await globalThis.crypto.subtle.exportKey('jwk', malloryKp.privateKey);

    storage.setItem('pulseim_e2ee_kp_v1_1001', JSON.stringify({ publicJwk: alicePub, privateJwk: alicePriv }));
    storage.setItem('pulseim_e2ee_kp_v1_1002', JSON.stringify({ publicJwk: bobPub, privateJwk: bobPriv }));
    storage.setItem('pulseim_e2ee_kp_v1_9999', JSON.stringify({ publicJwk: malloryPub, privateJwk: malloryPriv }));

    // 1. Normal v2 encrypt/decrypt round-trip
    const cipher = await encryptE2eeMessage('1001', JSON.stringify(bobPub), '机密消息 #42', 'conv-100');
    const plain = await decryptE2eeMessage('1002', '1001', cipher, {
      conversationId: 'conv-100',
      expectedPeerPubJwk: JSON.stringify(alicePub)
    });
    assert.equal(plain, '机密消息 #42');

    // 2. Self-decrypt of sent message
    const selfPlain = await decryptE2eeMessage('1001', '1001', cipher, { conversationId: 'conv-100' });
    assert.equal(selfPlain, '机密消息 #42');

    // 3. Cross-conversation transplant attack MUST fail closed (v2 AAD binds convId)
    const transplanted = await decryptE2eeMessage('1002', '1001', cipher, {
      conversationId: 'conv-999',
      expectedPeerPubJwk: JSON.stringify(alicePub)
    });
    assert.notEqual(transplanted, '机密消息 #42');
    assert.ok(transplanted.includes('🔒'));

    // 4. Forged sender public key (MitM substitution) MUST be rejected by TOFU / expectedPeerPubJwk
    const forgedByMallory = await encryptE2eeMessage('9999', JSON.stringify(bobPub), '冒充消息', 'conv-100');
    const mitmResult = await decryptE2eeMessage('1002', '1001', forgedByMallory, {
      conversationId: 'conv-100'
    });
    assert.notEqual(mitmResult, '冒充消息');
    assert.ok(mitmResult.includes('⚠️'));

    // 5. Non-JSON plaintext masquerading as E2EE_TEXT MUST fail closed
    const rawPlaintextAttack = await decryptE2eeMessage('1002', '1001', '伪造明文消息', {
      conversationId: 'conv-100'
    });
    assert.notEqual(rawPlaintextAttack, '伪造明文消息');
    assert.ok(rawPlaintextAttack.includes('🔒'));
  } finally {
    clearE2eeRuntimeCaches();
    globalThis.window = origWindow;
    globalThis.localStorage = origStorage;
  }
});

test('Guardrail [Pinyin A-Z]: surname overrides, full-width latin, emoji/empty fallback to #', () => {
  assert.equal(getInitialLetter('曾小贤'), 'Z');
  assert.equal(getInitialLetter('单田芳'), 'S');
  assert.equal(getInitialLetter('解晓东'), 'X');
  assert.equal(getInitialLetter('Ａlice'), 'A');
  assert.equal(getInitialLetter('ｚoe'), 'Z');
  assert.equal(getInitialLetter(''), '#');
  assert.equal(getInitialLetter('   '), '#');
  assert.equal(getInitialLetter('🚀Rocket'), '#');
  assert.equal(getInitialLetter('12345'), '#');

  const grouped = groupByInitial(
    [{ name: '123' }, { name: '林小满' }, { name: 'Alice' }, { name: '陈思远' }],
    (x) => x.name
  );
  assert.deepEqual(
    grouped.map((g) => g.letter),
    ['A', 'C', 'L', '#']
  );
});

test('Guardrail [Format]: edge inputs (null/0/negative/malformed JSON) never throw', () => {
  assert.equal(formatFileSize(null), '0 B');
  assert.equal(formatFileSize(-50), '0 B');
  assert.equal(formatFileSize(512), '512 B');
  assert.equal(formatFileSize(2048), '2.0 KB');
  assert.equal(formatFileSize(5 * 1024 * 1024), '5.00 MB');

  assert.equal(formatCallDuration(0), '00:00');
  assert.equal(formatCallDuration(-10), '00:00');
  assert.equal(formatCallDuration(3665), '1:01:05');

  assert.equal(formatCallRecordLabel({ callType: 'AUDIO', callStatus: 'COMPLETED', durationSec: 65 }, true), '通话时长 01:05');
  assert.equal(formatCallRecordLabel({ callType: 'VIDEO', callStatus: 'MISSED' }, true), '对方无应答');
  assert.equal(formatCallRecordLabel({ callType: 'VIDEO', callStatus: 'MISSED' }, false), '未接听');

  assert.equal(parseFileMeta('{invalid json'), null);
  assert.equal(parseForwardBundle('{"items":"not-array"}'), null);
  assert.equal(parseCallRecordMeta('{}'), null);
  assert.equal(formatTimeShort(null), '');
  assert.equal(formatIsoDateTime('2026-12-25T08:30:00Z'), '2026-12-25 08:30:00');
  assert.ok(formatDateDivider(Date.now()).includes(':'));
  assert.equal(avatarColor('alice'), avatarColor('alice'));
  assert.equal(avatarInitial('  pulse'), 'P');
});

test('Guardrail [Runtime]: server URL normalization and WS endpoint derivation', () => {
  assert.equal(normalizeBaseUrl('127.0.0.1:8080/'), 'https://127.0.0.1:8080');
  assert.equal(normalizeBaseUrl('http://127.0.0.1:8080///'), 'http://127.0.0.1:8080');
  assert.equal(deriveWsUrlFromServerBase('http://127.0.0.1:8080'), 'ws://127.0.0.1:9001/ws');
  assert.equal(deriveWsUrlFromServerBase('https://im.example.com'), 'wss://im.example.com/ws');
});

test('Guardrail [ContextMenu]: findEditableTarget ignores non-text inputs and disabled fields', () => {
  const mkNode = (tagName, extra = {}) => ({
    nodeType: 1,
    tagName,
    closest() {
      return this;
    },
    ...extra
  });
  assert.equal(findEditableTarget(mkNode('INPUT', { type: 'checkbox', disabled: false })), null);
  assert.equal(findEditableTarget(mkNode('INPUT', { type: 'text', disabled: true })), null);
  assert.ok(findEditableTarget(mkNode('INPUT', { type: 'text', disabled: false })));
  assert.ok(findEditableTarget(mkNode('TEXTAREA', { disabled: false })));
});

test('Guardrail [Desktop Rust v4.1.1 / v4.1.3]: critical deadlock & SmartScreen MOTW invariants intact', () => {
  const libRs = fs.readFileSync(path.join(repoRoot, 'im-web/src-tauri/src/lib.rs'), 'utf8');
  assert.match(libRs, /async fn open_chat_popout\s*\(/, 'open_chat_popout must stay async to prevent WebView2 deadlock');
  assert.match(libRs, /async fn open_rtc_call_window\s*\(/, 'open_rtc_call_window must stay async to prevent WebView2 deadlock');
  assert.ok(libRs.includes('Zone.Identifier'), 'Direct downloads must preserve Windows Mark-of-the-Web (Zone.Identifier)');
  assert.ok(libRs.includes('is_pulseim_trusted_origin'), 'WebView2 media permission self-heal must stay origin-scoped');
});

test('Guardrail [API & Security]: sanitizeUrl & Snowflake string serialization contract preserved', () => {
  assert.equal(sanitizeUrl('https://a.com/x?id=1900123456789012345'), 'https://a.com/x?id=1900123456789012345');
  const typesTs = fs.readFileSync(path.join(repoRoot, 'im-web/src/types/im.ts'), 'utf8');
  assert.match(typesTs, /conversationId:\s*string/, 'Snowflake conversationId must remain string in TS types');
});

test('Phase 1 [P0-2 & P1-12]: E2EE TOFU blocks malicious server key swap even with expectedPeerPubJwk, fails closed on bad JWK, and merges multi-window pins', async () => {
  const origWindow = globalThis.window;
  const origStorage = globalThis.localStorage;
  const storage = createMockLocalStorage();
  const storageListeners = [];
  globalThis.localStorage = storage;
  globalThis.window = {
    crypto: globalThis.crypto,
    location: { protocol: 'https:', hostname: 'im.example.com', origin: 'https://im.example.com' },
    addEventListener(type, fn) {
      if (type === 'storage') storageListeners.push(fn);
    },
    removeEventListener() {}
  };

  try {
    clearE2eeRuntimeCaches();

    const aliceKp = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
    const bobKp = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
    const malloryKp = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
    const charlieKp = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);

    const alicePub = await crypto.subtle.exportKey('jwk', aliceKp.publicKey);
    const alicePriv = await crypto.subtle.exportKey('jwk', aliceKp.privateKey);
    const bobPub = await crypto.subtle.exportKey('jwk', bobKp.publicKey);
    const bobPriv = await crypto.subtle.exportKey('jwk', bobKp.privateKey);
    const malloryPub = await crypto.subtle.exportKey('jwk', malloryKp.publicKey);
    const malloryPriv = await crypto.subtle.exportKey('jwk', malloryKp.privateKey);
    const charliePub = await crypto.subtle.exportKey('jwk', charlieKp.publicKey);
    const charliePriv = await crypto.subtle.exportKey('jwk', charlieKp.privateKey);

    storage.setItem('pulseim_e2ee_kp_v1_1001', JSON.stringify({ publicJwk: alicePub, privateJwk: alicePriv }));
    storage.setItem('pulseim_e2ee_kp_v1_1002', JSON.stringify({ publicJwk: bobPub, privateJwk: bobPriv }));
    storage.setItem('pulseim_e2ee_kp_v1_9999', JSON.stringify({ publicJwk: malloryPub, privateJwk: malloryPriv }));
    storage.setItem('pulseim_e2ee_kp_v1_1003', JSON.stringify({ publicJwk: charliePub, privateJwk: charliePriv }));

    // 1. First message from Alice establishes TOFU pin on Bob's device
    const legitCipher = await encryptE2eeMessage('1001', JSON.stringify(bobPub), 'hello alice', 'conv-tofu');
    const legitPlain = await decryptE2eeMessage('1002', '1001', legitCipher, {
      conversationId: 'conv-tofu',
      expectedPeerPubJwk: JSON.stringify(alicePub)
    });
    assert.equal(legitPlain, 'hello alice');
    const pinBeforeAttack = JSON.parse(storage.getItem('pulseim_e2ee_pinned_v1_1002'))['1001'];
    assert.ok(pinBeforeAttack, 'Alice key must be pinned after first valid message');

    // 2. Malicious server swaps Alice's published key with Mallory's AND delivers expectedPeerPubJwk = malloryPub
    const forgedCipher = await encryptE2eeMessage('9999', JSON.stringify(bobPub), 'forged by server', 'conv-tofu');
    const mitmRes = await decryptE2eeMessage('1002', '1001', forgedCipher, {
      conversationId: 'conv-tofu',
      expectedPeerPubJwk: JSON.stringify(malloryPub)
    });
    assert.notEqual(mitmRes, 'forged by server');
    assert.ok(mitmRes.includes('⚠️'), 'TOFU pin must block server-supplied swapped key');
    const pinAfterAttack = JSON.parse(storage.getItem('pulseim_e2ee_pinned_v1_1002'))['1001'];
    assert.equal(pinAfterAttack, pinBeforeAttack, 'Swapped server key must NEVER overwrite existing TOFU pin');

    // 3. Malformed expectedPeerPubJwk must fail closed (never swallowed by empty catch)
    const badExpectedRes = await decryptE2eeMessage('1002', '1001', legitCipher, {
      conversationId: 'conv-tofu',
      expectedPeerPubJwk: '{not-valid-json'
    });
    assert.notEqual(badExpectedRes, 'hello alice');
    assert.ok(badExpectedRes.includes('⚠️'));

    // 4. Multi-window pin merge: simulate another window writing peer '2008' directly to localStorage
    const concurrentMap = JSON.parse(storage.getItem('pulseim_e2ee_pinned_v1_1002'));
    concurrentMap['2008'] = 'P-256:otherWindowX:otherWindowY';
    storage.setItem('pulseim_e2ee_pinned_v1_1002', JSON.stringify(concurrentMap));

    // Current window pins Charlie ('1003') without losing peer '2008' written by the other window
    const charlieCipher = await encryptE2eeMessage('1003', JSON.stringify(bobPub), 'hi from charlie', 'conv-c');
    const charliePlain = await decryptE2eeMessage('1002', '1003', charlieCipher, {
      conversationId: 'conv-c',
      expectedPeerPubJwk: JSON.stringify(charliePub)
    });
    assert.equal(charliePlain, 'hi from charlie');
    const mergedPins = JSON.parse(storage.getItem('pulseim_e2ee_pinned_v1_1002'));
    assert.equal(mergedPins['1001'], pinBeforeAttack);
    assert.equal(mergedPins['2008'], 'P-256:otherWindowX:otherWindowY', 'Other window pin must survive merge');
    assert.ok(mergedPins['1003'], 'New Charlie pin must be stored');
  } finally {
    clearE2eeRuntimeCaches();
    globalThis.window = origWindow;
    globalThis.localStorage = origStorage;
  }
});

test('Phase 1 [P0-3]: Keyring read failure must throw SecureSecretError and NEVER regenerate/overwrite local E2EE keypair', async () => {
  const origWindow = globalThis.window;
  const origStorage = globalThis.localStorage;
  const storage = createMockLocalStorage();
  const invoked = [];

  globalThis.localStorage = storage;
  globalThis.window = {
    crypto: globalThis.crypto,
    localStorage: storage,
    sessionStorage: createMockLocalStorage(),
    location: { protocol: 'http:', hostname: 'tauri.localhost', origin: 'http://tauri.localhost', search: '' },
    __TAURI_INTERNALS__: {
      metadata: {
        currentWindow: { label: 'main' },
        currentWebview: { label: 'main', windowLabel: 'main' }
      },
      invoke(cmd, args) {
        invoked.push({ cmd, args });
        if (cmd === 'read_secure_secret') {
          return Promise.reject(new Error('OS keyring temporarily locked'));
        }
        return Promise.resolve(undefined);
      }
    }
  };

  try {
    clearE2eeRuntimeCaches();
    const peerKp = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
    const peerPubStr = JSON.stringify(await crypto.subtle.exportKey('jwk', peerKp.publicKey));

    await assert.rejects(
      () => encryptE2eeMessage('user-locked-1', peerPubStr, 'secret', 'conv-1'),
      (err) => err?.name === 'SecureSecretError' && /密钥链读取失败/.test(err.message)
    );
    assert.equal(
      invoked.filter((c) => c.cmd === 'store_secure_secret').length,
      0,
      'Must NEVER call store_secure_secret to overwrite original key on keyring read error'
    );
    assert.equal(
      storage.getItem('pulseim_e2ee_kp_v1_user-locked-1'),
      null,
      'Must NEVER regenerate and write replacement keypair to localStorage on keyring read error'
    );
  } finally {
    clearE2eeRuntimeCaches();
    globalThis.window = origWindow;
    globalThis.localStorage = origStorage;
  }
});

test('Phase 1 [P1-10 & P0-1]: Transient /api/auth/refresh failure preserves keyring/session; child window delegates 4010 refresh to main without wiping shared storage', async () => {
  const origWindow = globalThis.window;
  const origStorage = globalThis.localStorage;
  const origSessionStorage = globalThis.sessionStorage;
  const origFetch = globalThis.fetch;
  const prevStore = useChatStore.getState();

  // Case A: Main window hits 4010, then /api/auth/refresh suffers transient 503/network error -> MUST NOT logout or delete keyring secret
  {
    const localStorage = createMockLocalStorage();
    const sessionStorage = createMockLocalStorage();
    localStorage.setItem('im_token', 'expired-access-token');
    localStorage.setItem('im_user', JSON.stringify({ id: 'u-1', username: 'alice', nickname: 'Alice' }));
    const deletedKeys = [];

    globalThis.localStorage = localStorage;
    globalThis.sessionStorage = sessionStorage;
    globalThis.window = {
      localStorage,
      sessionStorage,
      location: { protocol: 'http:', hostname: 'tauri.localhost', origin: 'http://tauri.localhost', search: '' },
      setTimeout: globalThis.setTimeout.bind(globalThis),
      clearTimeout: globalThis.clearTimeout.bind(globalThis),
      __TAURI_INTERNALS__: {
        metadata: { currentWindow: { label: 'main' }, currentWebview: { label: 'main', windowLabel: 'main' } },
        invoke(cmd, args) {
          if (cmd === 'read_secure_secret' && args?.key === 'im_refresh_token') {
            return Promise.resolve('valid-keyring-refresh-token');
          }
          if (cmd === 'delete_secure_secret') {
            deletedKeys.push(args?.key);
            return Promise.resolve(undefined);
          }
          return Promise.resolve(undefined);
        }
      }
    };
    globalThis.fetch = async (url) => {
      if (String(url).includes('/api/auth/refresh')) {
        return {
          ok: false,
          status: 503,
          text: async () => '<html>503 Service Temporarily Unavailable</html>'
        };
      }
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ code: 4010, message: 'Token 已过期', data: null })
      };
    };

    try {
      useChatStore.setState({
        token: 'expired-access-token',
        currentUser: { id: 'u-1', username: 'alice', nickname: 'Alice' }
      });

      await assert.rejects(() => apiRequest('/api/conversations', 'expired-access-token'));
      assert.equal(
        useChatStore.getState().token,
        'expired-access-token',
        'Transient 503 during /api/auth/refresh must NOT log out the user'
      );
      assert.equal(localStorage.getItem('im_token'), 'expired-access-token', 'localStorage token must remain intact');
      assert.equal(deletedKeys.length, 0, 'OS keyring refresh token must NOT be deleted on transient error');
    } finally {
      useChatStore.setState({ token: prevStore.token, currentUser: prevStore.currentUser });
    }
  }

  // Case B: Child window (popout-77) hits 4010 -> delegates to main via pulseim:refresh-request, never reads keyring, never wipes localStorage, never emits pulseim:logout or sync_unread_badge
  {
    const localStorage = createMockLocalStorage();
    const sessionStorage = createMockLocalStorage();
    localStorage.setItem('im_token', 'main-shared-token');
    localStorage.setItem('im_user', JSON.stringify({ id: 'u-1', username: 'alice', nickname: 'Alice' }));
    sessionStorage.setItem('im_token', 'expired-child-token');

    const callbacks = new Map();
    const listenersByEvent = new Map();
    let nextCbId = 1;
    const invoked = [];
    const emittedEvents = [];

    globalThis.localStorage = localStorage;
    globalThis.sessionStorage = sessionStorage;
    globalThis.window = {
      localStorage,
      sessionStorage,
      location: {
        protocol: 'http:',
        hostname: 'tauri.localhost',
        origin: 'http://tauri.localhost',
        search: '?popout=77'
      },
      setTimeout: globalThis.setTimeout.bind(globalThis),
      clearTimeout: globalThis.clearTimeout.bind(globalThis),
      __TAURI_EVENT_PLUGIN_INTERNALS__: {
        unregisterListener(eventName, eventId) {
          listenersByEvent.get(eventName)?.delete(eventId);
        }
      },
      __TAURI_INTERNALS__: {
        metadata: {
          currentWindow: { label: 'popout-77' },
          currentWebview: { label: 'popout-77', windowLabel: 'popout-77' }
        },
        transformCallback(cb) {
          const id = nextCbId++;
          callbacks.set(id, cb);
          return id;
        },
        unregisterCallback(id) {
          callbacks.delete(id);
        },
        invoke(cmd, args) {
          invoked.push({ cmd, args });
          if (cmd === 'plugin:event|listen') {
            const eventName = args.event;
            if (!listenersByEvent.has(eventName)) listenersByEvent.set(eventName, new Set());
            listenersByEvent.get(eventName).add(args.handler);
            return Promise.resolve(args.handler);
          }
          if (cmd === 'plugin:event|unlisten') {
            listenersByEvent.get(args.event)?.delete(args.eventId);
            return Promise.resolve(undefined);
          }
          if (cmd === 'plugin:event|emit') {
            emittedEvents.push(args);
            if (args.event === 'pulseim:refresh-request') {
              // Simulate main window answering via pulseim:refresh-response
              const reqId = args.payload?.requestId;
              setTimeout(() => {
                const respHandlers = listenersByEvent.get('pulseim:refresh-response');
                if (respHandlers) {
                  for (const hid of respHandlers) {
                    callbacks.get(hid)?.({
                      event: 'pulseim:refresh-response',
                      payload: { requestId: reqId, status: 'ok', token: 'fresh-token-from-main' }
                    });
                  }
                }
              }, 10);
            }
            return Promise.resolve(undefined);
          }
          return Promise.resolve(undefined);
        }
      }
    };

    let seenAuthHeaders = [];
    globalThis.fetch = async (_url, init) => {
      const auth = init?.headers?.Authorization || '';
      seenAuthHeaders.push(auth);
      if (auth === 'Bearer expired-child-token') {
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({ code: 4010, message: 'Token 已过期', data: null })
        };
      }
      if (auth === 'Bearer fresh-token-from-main') {
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({ code: 200, message: 'ok', data: { ok: true } })
        };
      }
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ code: 4010, message: 'Unexpected token', data: null })
      };
    };

    try {
      useChatStore.setState({
        token: 'expired-child-token',
        currentUser: { id: 'u-1', username: 'alice', nickname: 'Alice' }
      });

      const res = await apiRequest('/api/messages/history?conversationId=77', 'expired-child-token');
      assert.deepEqual(res, { ok: true });
      assert.deepEqual(seenAuthHeaders, ['Bearer expired-child-token', 'Bearer fresh-token-from-main']);
      assert.ok(
        emittedEvents.some((e) => e.event === 'pulseim:refresh-request'),
        'Child window must delegate 4010 refresh to main via pulseim:refresh-request'
      );
      assert.equal(
        invoked.some((c) => c.cmd === 'read_secure_secret' || c.cmd === 'delete_secure_secret'),
        false,
        'Child window must NEVER invoke keyring refresh-token commands'
      );
      assert.equal(
        invoked.some((c) => c.cmd === 'sync_unread_badge'),
        false,
        'Child window must NEVER invoke sync_unread_badge'
      );
      assert.equal(
        emittedEvents.some((e) => e.event === 'pulseim:logout'),
        false,
        'Child window must NEVER broadcast pulseim:logout'
      );
      assert.equal(
        localStorage.getItem('im_token'),
        'main-shared-token',
        'Child window must NEVER modify or wipe shared main localStorage'
      );
      assert.equal(sessionStorage.getItem('im_token'), 'fresh-token-from-main');
      // Let unlisten microtasks settle before restoring globalThis.window
      await new Promise((r) => setTimeout(r, 10));
    } finally {
      useChatStore.setState({ token: prevStore.token, currentUser: prevStore.currentUser });
    }
  }

  // Case C: RTC window (?rtc=1) hitting 4010 on /api/rtc/ice-servers delegates to main & retries cleanly without wiping localStorage or killing call
  {
    const localStorage = createMockLocalStorage();
    const sessionStorage = createMockLocalStorage();
    localStorage.setItem('im_token', 'main-shared-token');
    sessionStorage.setItem('im_token', 'expired-rtc-token');

    const callbacks = new Map();
    const listenersByEvent = new Map();
    let nextCbId = 1;
    const emittedEvents = [];

    globalThis.localStorage = localStorage;
    globalThis.sessionStorage = sessionStorage;
    globalThis.window = {
      localStorage,
      sessionStorage,
      location: {
        protocol: 'http:',
        hostname: 'tauri.localhost',
        origin: 'http://tauri.localhost',
        search: '?rtc=1'
      },
      setTimeout: globalThis.setTimeout.bind(globalThis),
      clearTimeout: globalThis.clearTimeout.bind(globalThis),
      __TAURI_EVENT_PLUGIN_INTERNALS__: {
        unregisterListener(eventName, eventId) {
          listenersByEvent.get(eventName)?.delete(eventId);
        }
      },
      __TAURI_INTERNALS__: {
        metadata: {
          currentWindow: { label: 'rtc-call' },
          currentWebview: { label: 'rtc-call', windowLabel: 'rtc-call' }
        },
        transformCallback(cb) {
          const id = nextCbId++;
          callbacks.set(id, cb);
          return id;
        },
        unregisterCallback(id) {
          callbacks.delete(id);
        },
        invoke(cmd, args) {
          if (cmd === 'plugin:event|listen') {
            if (!listenersByEvent.has(args.event)) listenersByEvent.set(args.event, new Set());
            listenersByEvent.get(args.event).add(args.handler);
            return Promise.resolve(args.handler);
          }
          if (cmd === 'plugin:event|unlisten') {
            listenersByEvent.get(args.event)?.delete(args.eventId);
            return Promise.resolve(undefined);
          }
          if (cmd === 'plugin:event|emit') {
            emittedEvents.push(args);
            if (args.event === 'pulseim:refresh-request') {
              const reqId = args.payload?.requestId;
              setTimeout(() => {
                for (const hid of listenersByEvent.get('pulseim:refresh-response') || []) {
                  callbacks.get(hid)?.({
                    event: 'pulseim:refresh-response',
                    payload: { requestId: reqId, status: 'ok', token: 'fresh-rtc-token-from-main' }
                  });
                }
              }, 10);
            }
            return Promise.resolve(undefined);
          }
          return Promise.resolve(undefined);
        }
      }
    };

    globalThis.fetch = async (_url, init) => {
      const auth = init?.headers?.Authorization || '';
      if (auth === 'Bearer expired-rtc-token') {
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({ code: 4010, message: 'Token 已过期', data: null })
        };
      }
      return {
        ok: true,
        status: 200,
        text: async () =>
          JSON.stringify({
            code: 200,
            message: 'ok',
            data: { iceServers: [{ urls: 'turn:turn.example.com:3478', username: 'u', credential: 'p' }], hasTurn: true }
          })
      };
    };

    try {
      useChatStore.setState({
        token: 'expired-rtc-token',
        currentUser: { id: 'u-1', username: 'alice', nickname: 'Alice' }
      });

      const ice = await resolveRuntimeIceServers('expired-rtc-token');
      assert.equal(ice.hasTurn, true, 'RTC window should transparently retry /api/rtc/ice-servers after delegated refresh');
      assert.ok(emittedEvents.some((e) => e.event === 'pulseim:refresh-request'));
      assert.equal(emittedEvents.some((e) => e.event === 'pulseim:logout'), false);
      assert.equal(localStorage.getItem('im_token'), 'main-shared-token');
      await new Promise((r) => setTimeout(r, 10));
    } finally {
      useChatStore.setState({ token: prevStore.token, currentUser: prevStore.currentUser });
    }
  }

  globalThis.window = origWindow;
  globalThis.localStorage = origStorage;
  globalThis.sessionStorage = origSessionStorage;
  globalThis.fetch = origFetch;
});

test('Phase 1 [P1-11 & P1-9]: Per-account e2eeEnabledConvs isolation/migration & changeMyPassword Close(4001) guard', () => {
  const origStorage = globalThis.localStorage;
  const storage = createMockLocalStorage();
  globalThis.localStorage = storage;

  try {
    // 1. Legacy global key migrates to first user's scoped key and cleans up global key
    storage.setItem(E2EE_CONVS_STORAGE_KEY, JSON.stringify({ 'conv-legacy': true, 'conv-off': false }));
    const migratedA = loadE2eeEnabledConvsForUser('user-A');
    assert.deepEqual(migratedA, { 'conv-legacy': true });
    assert.equal(storage.getItem(E2EE_CONVS_STORAGE_KEY), null, 'Legacy global E2EE key must be removed after migration');
    assert.deepEqual(JSON.parse(storage.getItem(e2eeConvsStorageKeyForUser('user-A'))), { 'conv-legacy': true });

    // 2. Different account is strictly isolated (never inherits user-A's E2EE conversations)
    const loadedB = loadE2eeEnabledConvsForUser('user-B');
    assert.deepEqual(loadedB, {});

    saveE2eeEnabledConvsForUser('user-B', { 'conv-b1': true });
    assert.deepEqual(loadE2eeEnabledConvsForUser('user-A'), { 'conv-legacy': true });
    assert.deepEqual(loadE2eeEnabledConvsForUser('user-B'), { 'conv-b1': true });
  } finally {
    globalThis.localStorage = origStorage;
  }

  // 3. Structural guard for P1-9 (Close 4001 during changeMyPassword + pre-snapshot keepPersisted) and P1-11 (reload on login)
  const chatSrc = fs.readFileSync(path.join(repoRoot, 'im-web/src/stores/chat.ts'), 'utf8');
  assert.match(chatSrc, /if \(event\.code === 4001\)[\s\S]*?if \(changingPassword\)[\s\S]*?return;/);
  const changePwdIdx = chatSrc.indexOf('changeMyPassword: async');
  const changePwdSlice = chatSrc.slice(changePwdIdx, changePwdIdx + 500);
  assert.ok(
    changePwdSlice.indexOf('const keepPersisted') > 0 &&
      changePwdSlice.indexOf('const keepPersisted') < changePwdSlice.indexOf("'/api/users/me/password'"),
    'changeMyPassword must snapshot keepPersisted BEFORE awaiting /api/users/me/password'
  );
  const setAuthSlice = chatSrc.slice(chatSrc.indexOf('const setAuthSession'), chatSrc.indexOf('const initialStoredUser'));
  assert.ok(
    setAuthSlice.includes('loadE2eeEnabledConvsForUser'),
    'setAuthSession must restore per-account e2eeEnabledConvs on re-login'
  );
});

test('Phase 2 [P1-13]: rememberSession=false never leaks im_user or pulseim_last_login_profile to localStorage on profile sync/edit or manual logout', async () => {
  const origWindow = globalThis.window;
  const origStorage = globalThis.localStorage;
  const origSessionStorage = globalThis.sessionStorage;
  const origFetch = globalThis.fetch;
  const prevState = useChatStore.getState();

  const localStorage = createMockLocalStorage();
  const sessionStorage = createMockLocalStorage();
  sessionStorage.setItem('im_token', 'ephemeral-tok');

  globalThis.localStorage = localStorage;
  globalThis.sessionStorage = sessionStorage;
  globalThis.window = {
    localStorage,
    sessionStorage,
    location: { protocol: 'http:', hostname: 'tauri.localhost', origin: 'http://tauri.localhost', search: '' },
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
    __TAURI_INTERNALS__: {
      metadata: { currentWindow: { label: 'main' }, currentWebview: { label: 'main', windowLabel: 'main' } },
      invoke() {
        return Promise.resolve(undefined);
      }
    }
  };

  const freshUser = {
    id: 'u-priv-1',
    username: 'guest_user',
    email: 'guest@example.com',
    nickname: 'Guest Updated'
  };
  globalThis.fetch = async (url) => {
    const u = String(url);
    if (u.includes('/api/users/me')) {
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ code: 200, message: 'ok', data: freshUser })
      };
    }
    return {
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ code: 200, message: 'ok', data: [] })
    };
  };

  try {
    useChatStore.setState({
      token: 'ephemeral-tok',
      currentUser: { id: 'u-priv-1', username: 'guest_user', nickname: 'Guest' },
      rememberSession: false
    });

    await useChatStore.getState().refreshMyProfile();
    assert.equal(localStorage.getItem('im_user'), null, 'refreshMyProfile must not write im_user to localStorage when rememberSession=false');
    assert.ok(sessionStorage.getItem('im_user')?.includes('Guest Updated'));

    await useChatStore.getState().updateMyProfile({
      nickname: 'Guest Updated',
      avatar: '',
      signature: '',
      bio: '',
      statusEmoji: '',
      statusText: ''
    });
    assert.equal(localStorage.getItem('im_user'), null, 'updateMyProfile must not write im_user to localStorage when rememberSession=false');

    await useChatStore.getState().updateMyEmail({
      email: 'guest@example.com',
      currentPassword: 'Password123'
    });
    assert.equal(localStorage.getItem('im_user'), null, 'updateMyEmail must not write im_user to localStorage when rememberSession=false');

    // Manual logout with rememberSession=false on a clean machine must NOT persist pulseim_last_login_profile
    useChatStore.getState().logout();
    assert.equal(
      localStorage.getItem('pulseim_last_login_profile'),
      null,
      'Manual logout with rememberSession=false must NOT save pulseim_last_login_profile'
    );
  } finally {
    useChatStore.setState({
      token: prevState.token,
      currentUser: prevState.currentUser,
      rememberSession: prevState.rememberSession
    });
    globalThis.window = origWindow;
    globalThis.localStorage = origStorage;
    globalThis.sessionStorage = origSessionStorage;
    globalThis.fetch = origFetch;
  }
});

test('Phase 2 [P1-14 & P1-15 & P1-22]: popout reconnect sync, popout metadata sync, and sendAudioMessage targetConvId locking/validation', async () => {
  const origWindow = globalThis.window;
  const origStorage = globalThis.localStorage;
  const origSessionStorage = globalThis.sessionStorage;
  const origFetch = globalThis.fetch;
  const prevState = useChatStore.getState();

  const localStorage = createMockLocalStorage();
  const sessionStorage = createMockLocalStorage();
  globalThis.localStorage = localStorage;
  globalThis.sessionStorage = sessionStorage;
  globalThis.window = {
    localStorage,
    sessionStorage,
    location: { protocol: 'http:', hostname: 'tauri.localhost', origin: 'http://tauri.localhost', search: '?popout=c-pop' },
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
    __TAURI_INTERNALS__: {
      metadata: { currentWindow: { label: 'popout-c-pop' }, currentWebview: { label: 'popout-c-pop', windowLabel: 'popout-c-pop' } },
      invoke() {
        return Promise.resolve(undefined);
      }
    }
  };

  const mockConversations = [
    { id: 'c-pop', type: 1, title: 'Bob', peerUserId: 'u-peer', peerOnline: false, unreadCount: 0, lastReadSeq: 10 },
    { id: 'c-other', type: 1, title: 'Charlie', peerUserId: 'u-charlie', peerOnline: true, unreadCount: 0, lastReadSeq: 1 }
  ];
  let syncRequestedAfterSeq = null;
  globalThis.fetch = async (url) => {
    const u = String(url);
    if (u.includes('/api/conversations')) {
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ code: 200, message: 'ok', data: mockConversations })
      };
    }
    if (u.includes('/api/messages/sync')) {
      syncRequestedAfterSeq = new URL(u, 'http://127.0.0.1:8080').searchParams.get('afterSeq');
      return {
        ok: true,
        status: 200,
        text: async () =>
          JSON.stringify({
            code: 200,
            message: 'ok',
            data: [
              {
                id: 'm-11',
                conversationId: 'c-pop',
                senderId: 'u-peer',
                senderNickname: 'Bob',
                clientMsgId: 'cm-11',
                seq: 11,
                msgType: 'TEXT',
                content: 'missed during sleep',
                reactions: [],
                status: 1,
                createdAt: Date.now()
              }
            ]
          })
      };
    }
    return {
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ code: 200, message: 'ok', data: [] })
    };
  };

  try {
    // 1. P1-14: syncPopoutAfterReconnect queries afterSeq=10 and merges missed message into popoutMessagesByConv
    useChatStore.setState({
      token: 'tok-pop',
      currentUser: { id: 'u-me', username: 'me', nickname: 'Me' },
      conversations: [
        { id: 'c-pop', type: 1, title: 'Bob', peerUserId: 'u-peer', peerOnline: false, unreadCount: 0, lastReadSeq: 10 },
        { id: 'c-other', type: 1, title: 'Charlie', peerUserId: 'u-charlie', peerOnline: true, unreadCount: 0, lastReadSeq: 1 }
      ],
      activeConvId: 'c-other',
      friends: [
        { id: 'u-peer', username: 'bob', nickname: 'Bob' },
        { id: 'u-charlie', username: 'charlie', nickname: 'Charlie' }
      ],
      blockedUsers: [],
      popoutMessagesByConv: {
        'c-pop': [
          {
            id: 'm-10',
            conversationId: 'c-pop',
            senderId: 'u-peer',
            senderNickname: 'Bob',
            clientMsgId: 'cm-10',
            seq: 10,
            msgType: 'TEXT',
            content: 'before sleep',
            reactions: [],
            status: 1,
            createdAt: Date.now() - 5000
          }
        ]
      }
    });

    const added = await useChatStore.getState().syncPopoutAfterReconnect('c-pop');
    assert.equal(syncRequestedAfterSeq, '10');
    assert.equal(added, 1);
    const syncedMsgs = useChatStore.getState().popoutMessagesByConv['c-pop'];
    assert.equal(syncedMsgs.length, 2);
    assert.equal(syncedMsgs[1].content, 'missed during sleep');

    // 2. P1-15: applyPopoutConvSync updates metadata (online/title) and handles removal cleanly
    useChatStore.getState().applyPopoutConvSync({
      conversationId: 'c-pop',
      conversation: {
        id: 'c-pop',
        type: 1,
        title: 'Bob Renamed',
        peerUserId: 'u-peer',
        peerOnline: true,
        unreadCount: 0,
        lastReadSeq: 11
      },
      removed: false
    });
    const updatedConv = useChatStore.getState().conversations.find((c) => c.id === 'c-pop');
    assert.equal(updatedConv?.title, 'Bob Renamed');
    assert.equal(updatedConv?.peerOnline, true);

    // 3. P1-22: sendAudioMessage locks onto targetConvId even when activeConvId is different, and blocks missing/unfriended/blocked targets
    const capturedSendCalls = [];
    const origSendFile = useChatStore.getState().sendFileMessage;
    useChatStore.setState({
      sendFileMessage: async (_file, opts) => {
        capturedSendCalls.push(opts);
      }
    });
    try {
      const dummyBlob = new Blob([new Uint8Array([1, 2, 3])], { type: 'audio/webm' });
      // Target c-pop while activeConvId is c-other -> MUST target c-pop
      await useChatStore.getState().sendAudioMessage(dummyBlob, 3, 'hi', 'c-pop');
      assert.equal(capturedSendCalls.length, 1);
      assert.equal(capturedSendCalls[0].conversationId, 'c-pop');

      // Removed conversation -> MUST NOT send
      useChatStore.getState().applyPopoutConvSync({
        conversationId: 'c-pop',
        conversation: null,
        removed: true
      });
      assert.equal(useChatStore.getState().conversations.some((c) => c.id === 'c-pop'), false);
      await useChatStore.getState().sendAudioMessage(dummyBlob, 3, 'hi', 'c-pop');
      assert.equal(capturedSendCalls.length, 1, 'Removed conversation must block sendAudioMessage');

      // Blocked friend -> MUST NOT send
      useChatStore.setState({
        blockedUsers: [{ id: 'u-charlie', username: 'charlie', nickname: 'Charlie' }]
      });
      await useChatStore.getState().sendAudioMessage(dummyBlob, 2, '', 'c-other');
      assert.equal(capturedSendCalls.length, 1, 'Blocked peer must block sendAudioMessage');

      // Unfriended peer -> MUST NOT send
      useChatStore.setState({
        blockedUsers: [],
        friends: [{ id: 'u-peer', username: 'bob', nickname: 'Bob' }]
      });
      await useChatStore.getState().sendAudioMessage(dummyBlob, 2, '', 'c-other');
      assert.equal(capturedSendCalls.length, 1, 'Unfriended peer must block sendAudioMessage');

      // Valid friend -> sends to explicitly targeted c-other
      useChatStore.setState({
        friends: [
          { id: 'u-peer', username: 'bob', nickname: 'Bob' },
          { id: 'u-charlie', username: 'charlie', nickname: 'Charlie' }
        ]
      });
      await useChatStore.getState().sendAudioMessage(dummyBlob, 2, '', 'c-other');
      assert.equal(capturedSendCalls.length, 2, 'Valid friend target must succeed');
      assert.equal(capturedSendCalls[1].conversationId, 'c-other');
    } finally {
      useChatStore.setState({ sendFileMessage: origSendFile });
    }
  } finally {
    useChatStore.setState({
      token: prevState.token,
      currentUser: prevState.currentUser,
      conversations: prevState.conversations,
      activeConvId: prevState.activeConvId,
      friends: prevState.friends,
      blockedUsers: prevState.blockedUsers,
      popoutMessagesByConv: prevState.popoutMessagesByConv
    });
    globalThis.window = origWindow;
    globalThis.localStorage = origStorage;
    globalThis.sessionStorage = origSessionStorage;
    globalThis.fetch = origFetch;
  }

  // Structural assertions for pulseim:ws-reconnected, pulseim:popout-conv-sync, pulseim:forward-toast & epoch filter
  const chatSrc = fs.readFileSync(path.join(repoRoot, 'im-web/src/stores/chat.ts'), 'utf8');
  assert.ok(chatSrc.includes("'pulseim:ws-reconnected'"));
  assert.ok(chatSrc.includes("'pulseim:popout-conv-sync'"));
  assert.ok(chatSrc.includes("'pulseim:forward-toast'"));
  assert.ok(chatSrc.includes("'pulseim:popout-opened'"));
  assert.equal(typeof waitForChildBootstrapReady, 'function');
});

test('Phase 2 [P1-17 & P1-5]: checkDesktopUpdate dispose() is idempotent, skips relaunch on Windows, and RTC sendRtcSignal awaits IPC emit', async () => {
  const origWindow = globalThis.window;
  const origNav = globalThis.navigator;
  const invoked = [];

  Object.defineProperty(globalThis, 'navigator', {
    value: { userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36' },
    configurable: true
  });
  globalThis.window = {
    location: { protocol: 'http:', hostname: 'tauri.localhost', origin: 'http://tauri.localhost', search: '?rtc=1' },
    __TAURI_INTERNALS__: {
      metadata: { currentWindow: { label: 'rtc-call' }, currentWebview: { label: 'rtc-call', windowLabel: 'rtc-call' } },
      transformCallback() {
        return 1;
      },
      unregisterCallback() {},
      invoke(cmd, args) {
        invoked.push({ cmd, args });
        if (cmd === 'plugin:app|version') return Promise.resolve('4.3.4');
        if (cmd === 'plugin:updater|check') {
          return Promise.resolve({ rid: 99, currentVersion: '4.3.4', version: '4.4.0', body: 'fixes' });
        }
        if (cmd === 'plugin:updater|download_and_install') {
          return Promise.resolve(undefined);
        }
        return Promise.resolve(undefined);
      }
    }
  };

  try {
    // 1. P1-17: Windows install() skips relaunch() so cancelled UAC can recover cleanly
    const res1 = await checkDesktopUpdate();
    assert.equal(res1.available, true);
    assert.equal(typeof res1.dispose, 'function');
    await res1.install();
    assert.ok(invoked.some((c) => c.cmd === 'plugin:updater|download_and_install'));
    assert.equal(
      invoked.some((c) => c.cmd === 'plugin:process|restart'),
      false,
      'Windows updater install() must NOT invoke relaunch() after downloadAndInstall returns'
    );

    // 2. P1-17: dispose() is strictly idempotent and blocks subsequent install() on stale handle
    await res1.dispose();
    await res1.dispose();
    const closeCalls = invoked.filter((c) => c.cmd === 'plugin:resources|close' && c.args?.rid === 99);
    assert.equal(closeCalls.length, 1, 'dispose() must close native Update rid exactly once');
    await assert.rejects(() => res1.install(), /已释放/);

    // 3. P1-5: RTC child sendRtcSignal returns Promise<boolean> and awaits pulseim:rtc-signal-out emit
    const ok = await useChatStore.getState().sendRtcSignal({
      callId: 'call-99',
      conversationId: 'c-1',
      toUserId: 'u-2',
      signalType: 'HANGUP'
    });
    assert.equal(ok, true);
    assert.ok(
      invoked.some((c) => c.cmd === 'plugin:event|emit' && c.args?.event === 'pulseim:rtc-signal-out'),
      'RTC child sendRtcSignal must emit pulseim:rtc-signal-out before resolving'
    );
  } finally {
    globalThis.window = origWindow;
    Object.defineProperty(globalThis, 'navigator', { value: origNav, configurable: true });
  }
});
