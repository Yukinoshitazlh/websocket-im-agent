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
  deriveWsUrlFromServerBase,
  normalizeBaseUrl,
  resolveAssetUrl
} = await import('../src/utils/runtime.ts');
const {
  clearE2eeRuntimeCaches,
  decryptE2eeMessage,
  encryptE2eeMessage
} = await import('../src/utils/e2ee.ts');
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
