import './_ts-resolver.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const {
  downloadFileDirectly,
  exportDiagnosticLogs,
  isDesktopRtcWindowOpen,
  persistChildWindowSession,
  setDesktopMainWindowMode
} = await import('../src/utils/runtime.ts');
const { useDesktopUpdateStore } = await import('../src/stores/updater.ts');
const { useChatStore } = await import('../src/stores/chat.ts');
const { showDesktopNotification } = await import('../src/utils/notification.ts');
const { clearE2eeRuntimeCaches, encryptE2eeMessage } = await import('../src/utils/e2ee.ts');
const { humanizeToast } = await import('../src/utils/userFeedback.ts');

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '../..');

function createMockStorage() {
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

function readRepoFile(rel) {
  return fs.readFileSync(path.join(repoRoot, rel), 'utf8');
}

function withMockTauriEnv(invokeImpl, fn, extra = {}) {
  const origWindow = globalThis.window;
  const origDocument = globalThis.document;
  const origLocalStorage = globalThis.localStorage;
  const origSessionStorage = globalThis.sessionStorage;
  const origFetch = globalThis.fetch;

  const localStorage = extra.localStorage || createMockStorage();
  const sessionStorage = extra.sessionStorage || createMockStorage();
  const callbacks = new Map();
  let nextCbId = 1;

  const docElAttrs = new Map([['data-theme', 'light']]);
  const mockDoc = extra.document || {
    hidden: false,
    documentElement: {
      style: { colorScheme: '' },
      classList: {
        add() {},
        remove() {},
        toggle() {}
      },
      offsetHeight: 0,
      setAttribute(k, v) {
        docElAttrs.set(k, String(v));
      },
      getAttribute(k) {
        return docElAttrs.get(k) ?? null;
      }
    },
    body: {
      appendChild() {},
      removeChild() {}
    },
    createElement() {
      return { style: {}, click() {} };
    }
  };

  const sentNotifications = [];
  class MockNotification {
    static permission = 'granted';
    static async requestPermission() {
      return 'granted';
    }
    constructor(title, options) {
      sentNotifications.push({ title, options });
    }
  }

  const mockWindow = {
    location: {
      protocol: 'http:',
      hostname: 'tauri.localhost',
      origin: 'http://tauri.localhost',
      search: extra.search || ''
    },
    Notification: extra.Notification || MockNotification,
    localStorage,
    sessionStorage,
    crypto: globalThis.crypto,
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
    setInterval: globalThis.setInterval.bind(globalThis),
    clearInterval: globalThis.clearInterval.bind(globalThis),
    __TAURI_INTERNALS__: {
      metadata: {
        currentWindow: { label: extra.windowLabel || 'main' },
        currentWebview: { label: extra.windowLabel || 'main', windowLabel: extra.windowLabel || 'main' }
      },
      transformCallback(cb, once = false) {
        const id = nextCbId++;
        callbacks.set(id, { cb, once });
        return id;
      },
      unregisterCallback(id) {
        callbacks.delete(id);
      },
      invoke(cmd, args, options) {
        return Promise.resolve(invokeImpl(cmd, args, options, { callbacks }));
      }
    }
  };

  globalThis.window = mockWindow;
  globalThis.document = mockDoc;
  globalThis.localStorage = localStorage;
  globalThis.sessionStorage = sessionStorage;
  if (extra.fetch) {
    globalThis.fetch = extra.fetch;
  }

  return Promise.resolve()
    .then(() =>
      fn({ window: mockWindow, document: mockDoc, localStorage, sessionStorage, callbacks, sentNotifications })
    )
    .finally(() => {
      globalThis.window = origWindow;
      globalThis.document = origDocument;
      globalThis.localStorage = origLocalStorage;
      globalThis.sessionStorage = origSessionStorage;
      globalThis.fetch = origFetch;
    });
}

test('Bug #1: persistChildWindowSession & hydrateDesktopChildSession never wipe main localStorage', async () => {
  await withMockTauriEnv(
    () => undefined,
    async ({ localStorage, sessionStorage }) => {
      localStorage.setItem('im_token', 'main-persisted-token');
      localStorage.setItem('im_user', '{"id":"1"}');

      persistChildWindowSession('child-session-token', '{"id":"2","nickname":"Alice"}');
      assert.equal(localStorage.getItem('im_token'), 'main-persisted-token');
      assert.equal(sessionStorage.getItem('im_token'), 'child-session-token');
      assert.equal(sessionStorage.getItem('im_user'), '{"id":"2","nickname":"Alice"}');

      const prevState = useChatStore.getState();
      try {
        useChatStore.setState({ token: '', currentUser: null, hoverActionsEnabled: true });
        useChatStore.getState().hydrateDesktopChildSession({
          token: 'synced-token-99',
          currentUser: { id: '42', username: 'neo', nickname: 'Neo' },
          theme: 'dark',
          hoverActionsEnabled: false
        });
        const after = useChatStore.getState();
        assert.equal(after.token, 'synced-token-99');
        assert.equal(after.currentUser?.id, '42');
        assert.equal(after.hoverActionsEnabled, false);
        assert.equal(localStorage.getItem('im_token'), 'main-persisted-token');
        assert.equal(sessionStorage.getItem('im_token'), 'synced-token-99');
        await new Promise((r) => setTimeout(r, 15));
      } finally {
        useChatStore.setState({
          token: prevState.token,
          currentUser: prevState.currentUser,
          theme: prevState.theme,
          hoverActionsEnabled: prevState.hoverActionsEnabled
        });
      }
    },
    {
      fetch: async () => ({
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ code: 200, message: 'ok', data: [] })
      })
    }
  );

  // Structural check: bootstrapChatStore registers child IPC listeners BEFORE checking store.token
  const chatTs = readRepoFile('im-web/src/stores/chat.ts');
  const syncIdx = chatTs.indexOf("'pulseim:session-sync'");
  const popoutReadyEmitIdx = chatTs.indexOf("emitDesktopEvent('pulseim:popout-ready'");
  const tokenBranchIdx = chatTs.indexOf('if (store.token && store.currentUser)');
  assert.ok(syncIdx > 0 && popoutReadyEmitIdx > 0 && tokenBranchIdx > 0);
  assert.ok(syncIdx < tokenBranchIdx, 'pulseim:session-sync must register before token check');
  assert.ok(popoutReadyEmitIdx < tokenBranchIdx, 'pulseim:popout-ready must emit even when sessionStorage is empty');
});

test('Bug #2: isDesktopRtcWindowOpen queries Rust and WindowEvent::Destroyed cleans up orphan windows', async () => {
  const calls = [];
  await withMockTauriEnv(
    (cmd) => {
      calls.push(cmd);
      return cmd === 'is_rtc_window_open';
    },
    async () => {
      assert.equal(await isDesktopRtcWindowOpen(), true);
      assert.ok(calls.includes('is_rtc_window_open'));
    }
  );

  const libRs = readRepoFile('im-web/src-tauri/src/lib.rs');
  assert.ok(libRs.includes('WindowEvent::Destroyed'), 'lib.rs must handle WindowEvent::Destroyed');
  assert.ok(libRs.includes('fn is_rtc_window_open'), 'lib.rs must expose is_rtc_window_open');
  const appTsx = readRepoFile('im-web/src/App.tsx');
  assert.ok(appTsx.includes('isDesktopRtcWindowOpen'), 'App.tsx must verify RTC window liveness');
});

test('Bug #3: Popout send failure feedback, retry wiring, modals, call bridge, and 8-way resize capabilities', () => {
  const prevState = useChatStore.getState();
  try {
    const convId = 'conv-pop-1';
    useChatStore.setState({
      popoutMessagesByConv: {
        [convId]: [
          {
            conversationId: convId,
            senderId: '1',
            senderNickname: 'Me',
            clientMsgId: 'c-fail-1',
            seq: 0,
            msgType: 'TEXT',
            content: 'hello',
            reactions: [],
            status: 1,
            createdAt: Date.now(),
            localStatus: 'sending'
          },
          {
            conversationId: convId,
            senderId: '1',
            senderNickname: 'Me',
            clientMsgId: 'c-sent-2',
            seq: 12,
            msgType: 'TEXT',
            content: 'already sent',
            reactions: [],
            status: 1,
            createdAt: Date.now(),
            localStatus: 'sent'
          }
        ]
      }
    });

    useChatStore.getState().markPopoutSendFailed(convId, 'c-fail-1');
    useChatStore.getState().markPopoutSendFailed(convId, 'c-sent-2');
    const msgs = useChatStore.getState().popoutMessagesByConv[convId];
    assert.equal(msgs[0].localStatus, 'failed');
    assert.equal(msgs[1].localStatus, 'sent');
  } finally {
    useChatStore.setState({ popoutMessagesByConv: prevState.popoutMessagesByConv });
  }

  const secondaryCap = JSON.parse(readRepoFile('im-web/src-tauri/capabilities/secondary.json'));
  assert.ok(secondaryCap.permissions.includes('core:window:allow-start-resize-dragging'));
  assert.ok(secondaryCap.permissions.includes('core:window:allow-set-theme'));

  const popoutApp = readRepoFile('im-web/src/components/PopoutWindowApp.tsx');
  assert.ok(popoutApp.includes('BundleViewerModal'));
  assert.ok(popoutApp.includes('ProfileModal'));
  assert.ok(popoutApp.includes('pulseim:popout-start-call'));
  assert.ok(popoutApp.includes('startDesktopWindowResize'));

  const popoutPane = readRepoFile('im-web/src/components/PopoutChatPane.tsx');
  assert.ok(popoutPane.includes('retryOutboxMessage'));
  assert.ok(popoutPane.includes('onRetryOutbox'));

  const appTsx = readRepoFile('im-web/src/App.tsx');
  assert.ok(appTsx.includes("'pulseim:popout-start-call'"));
});

test('Bug #4 & #5: Async non-blocking Rust commands & single-instance registered before WebView2 heal', () => {
  const libRs = readRepoFile('im-web/src-tauri/src/lib.rs');
  assert.match(libRs, /async fn store_secure_secret\s*\(/);
  assert.match(libRs, /async fn read_secure_secret\s*\(/);
  assert.match(libRs, /async fn delete_secure_secret\s*\(/);
  assert.match(libRs, /async fn collect_diagnostic_logs\s*\(/);
  assert.match(libRs, /async fn begin_download_file\s*\(/);
  assert.match(libRs, /async fn append_download_chunk\s*\(/);
  assert.match(libRs, /async fn finish_download_file\s*\(/);
  assert.match(libRs, /async fn abort_download_file\s*\(/);
  assert.match(libRs, /async fn save_file_to_downloads\s*\(/);

  const singleIdx = libRs.indexOf('tauri_plugin_single_instance::init');
  const healPluginIdx = libRs.indexOf('pulseim-media-heal');
  const builderIdx = libRs.indexOf('tauri::Builder::default()');
  assert.ok(builderIdx > 0 && singleIdx > builderIdx && healPluginIdx > singleIdx);
  const beforeBuilder = libRs.slice(libRs.indexOf('pub fn run()'), builderIdx);
  assert.ok(
    !beforeBuilder.includes('heal_windows_webview2_media_permissions'),
    'WebView2 Preferences self-heal must never execute before single-instance check'
  );
});

test('Bug #6: Tauri notifications pass id/group/autoCancel and route onAction clicks to focus + onClick', async () => {
  const invoked = [];
  let actionChannelId = null;

  await withMockTauriEnv(
    (cmd, args) => {
      invoked.push({ cmd, args });
      if (cmd === 'plugin:notification|is_permission_granted') return true;
      if (cmd === 'plugin:notification|register_listener') {
        actionChannelId = args?.handler?.id ?? null;
        return { channelId: actionChannelId };
      }
      return undefined;
    },
    async ({ callbacks, sentNotifications }) => {
      let clicked = false;
      showDesktopNotification({
        title: 'Alice',
        body: 'Hello from desktop',
        tag: 'conv-77',
        onClick: () => {
          clicked = true;
        }
      });

      await new Promise((r) => setTimeout(r, 30));

      assert.equal(sentNotifications.length, 1, 'sendNotification should dispatch OS notification');
      const sentOpts = sentNotifications[0].options;
      assert.equal(sentNotifications[0].title, 'Alice');
      assert.equal(sentOpts.body, 'Hello from desktop');
      assert.equal(sentOpts.group, 'conv-77');
      assert.equal(sentOpts.autoCancel, true);
      assert.ok(Number.isInteger(sentOpts.id) && sentOpts.id > 0);

      // Simulate OS notification click callback through Tauri Channel
      const listenerEntry = actionChannelId ? callbacks.get(actionChannelId) : null;
      assert.ok(listenerEntry, 'onAction listener must be registered via register_listener');
      listenerEntry.cb({
        index: 0,
        message: { actionId: 'tap', notification: { id: sentOpts.id } }
      });
      await new Promise((r) => setTimeout(r, 15));
      assert.equal(clicked, true, 'Clicking native desktop notification must invoke onClick');
      assert.ok(
        invoked.some((c) => c.cmd === 'plugin:window|set_focus'),
        'Clicking notification must also focus the desktop window'
      );
    }
  );

  const chatTs = readRepoFile('im-web/src/stores/chat.ts');
  assert.ok(chatTs.includes('isAppBackgroundOrUnfocused'));
  assert.ok(chatTs.includes('!document.hasFocus()'));
  assert.match(chatTs, /function updateDocumentTitle\(\)\s*\{[\s\S]*?if \(isTauriRuntime\(\)\) return;/);
});

test('Bug #7: useDesktopUpdateStore persists background download progress and enforces single-flight', async () => {
  let installInvocations = 0;
  let resolveInstall;
  let capturedOnProgress;

  await withMockTauriEnv(
    () => undefined,
    async () => {
      useDesktopUpdateStore.setState({
        availableUpdate: {
          available: true,
          currentVersion: '4.3.3',
          version: '4.4.0',
          body: '- perf fix',
          install: (onProgress) => {
            installInvocations++;
            capturedOnProgress = onProgress;
            return new Promise((resolve) => {
              resolveInstall = resolve;
            });
          }
        },
        modalOpen: true,
        checking: false,
        installStage: 'ready',
        progress: { percent: 0, downloaded: 0, total: 0 },
        errorText: ''
      });

      const p1 = useDesktopUpdateStore.getState().startInstall();
      // Background the modal and re-open it — stage & progress MUST survive
      useDesktopUpdateStore.getState().closeModal();
      assert.equal(useDesktopUpdateStore.getState().modalOpen, false);
      assert.equal(useDesktopUpdateStore.getState().installStage, 'downloading');

      capturedOnProgress({ percent: 45, downloaded: 450, total: 1000 });
      assert.equal(useDesktopUpdateStore.getState().progress.percent, 45);

      // Concurrent startInstall MUST be ignored (single-flight)
      await useDesktopUpdateStore.getState().startInstall();
      assert.equal(installInvocations, 1);

      // Non-silent checkUpdate while downloading MUST NOT overwrite availableUpdate, and MUST reopen modal
      await useDesktopUpdateStore.getState().checkUpdate({ silent: false });
      assert.equal(useDesktopUpdateStore.getState().modalOpen, true);
      assert.equal(useDesktopUpdateStore.getState().installStage, 'downloading');
      assert.equal(useDesktopUpdateStore.getState().progress.percent, 45);

      capturedOnProgress({ percent: 100, downloaded: 1000, total: 1000 });
      assert.equal(useDesktopUpdateStore.getState().installStage, 'installing');

      resolveInstall();
      await p1;
    }
  );
});

test('Bug #8: downloadFileDirectly streams in chunks, aborts & propagates real errors, and exportDiagnosticLogs saves natively', async () => {
  // 8a. Streaming download success
  const appendedChunks = [];
  const commands = [];
  const chunkA = new Uint8Array(300 * 1024).fill(0x41);
  const chunkB = new Uint8Array(300 * 1024).fill(0x42);

  await withMockTauriEnv(
    (cmd, args, options) => {
      commands.push(cmd);
      if (cmd === 'begin_download_file') return 'dl-test-1';
      if (cmd === 'append_download_chunk') {
        assert.equal(options?.headers?.['x-download-id'], 'dl-test-1');
        appendedChunks.push(args.byteLength);
        return undefined;
      }
      if (cmd === 'finish_download_file') {
        assert.equal(args.downloadId, 'dl-test-1');
        return 'C:\\Users\\Test\\Downloads\\big.bin';
      }
      if (cmd === 'collect_diagnostic_logs') return 'native log tail';
      if (cmd === 'save_file_to_downloads') {
        return 'C:\\Users\\Test\\Downloads\\pulseim-diagnostic.log';
      }
      return undefined;
    },
    async () => {
      const progressEvents = [];
      const res = await downloadFileDirectly('https://files.example.com/big.bin', 'big.bin', (p) =>
        progressEvents.push(p)
      );
      assert.equal(res.savedPath, 'C:\\Users\\Test\\Downloads\\big.bin');
      assert.deepEqual(commands.slice(0, 3), ['begin_download_file', 'append_download_chunk', 'finish_download_file']);
      assert.equal(
        appendedChunks.reduce((a, b) => a + b, 0),
        chunkA.byteLength + chunkB.byteLength
      );
      assert.equal(progressEvents[progressEvents.length - 1], 100);

      // 8c. Native diagnostic export returns saved path without needing <a download>
      const diagPath = await exportDiagnosticLogs({ wsState: 'connected' });
      assert.equal(diagPath, 'C:\\Users\\Test\\Downloads\\pulseim-diagnostic.log');
    },
    {
      fetch: async () => ({
        ok: true,
        status: 200,
        headers: new Headers({ 'Content-Length': String(chunkA.byteLength + chunkB.byteLength) }),
        body: new ReadableStream({
          start(controller) {
            controller.enqueue(chunkA);
            controller.enqueue(chunkB);
            controller.close();
          }
        })
      })
    }
  );

  // 8b. Real Rust error (e.g. >100MB limit) MUST call abort_download_file and rethrow (NOT silently fallback)
  let abortedId = null;
  await withMockTauriEnv(
    (cmd, args) => {
      if (cmd === 'begin_download_file') return 'dl-fail-2';
      if (cmd === 'append_download_chunk') throw new Error('文件超过桌面直存 100MB 上限');
      if (cmd === 'abort_download_file') {
        abortedId = args.downloadId;
        return undefined;
      }
      return undefined;
    },
    async () => {
      await assert.rejects(
        () => downloadFileDirectly('https://files.example.com/huge.bin', 'huge.bin'),
        /100MB/
      );
      assert.equal(abortedId, 'dl-fail-2');
    },
    {
      fetch: async () => ({
        ok: true,
        status: 200,
        headers: new Headers({ 'Content-Length': '1048576' }),
        body: new ReadableStream({
          start(controller) {
            controller.enqueue(new Uint8Array(600 * 1024));
            controller.close();
          }
        })
      })
    }
  );

  const libRs = readRepoFile('im-web/src-tauri/src/lib.rs');
  assert.ok(libRs.includes('create_new(true)'), 'Rust downloads must use atomic create_new(true)');
  assert.ok(libRs.includes('publish_part_to_unique_download'));
  assert.ok(libRs.includes('format_fallback_unique_name'));
});

test('Bug #9: Tray quit and desktop logout allow graceful RTC HANGUP/REJECT before closing', () => {
  const libRs = readRepoFile('im-web/src-tauri/src/lib.rs');
  assert.match(libRs, /"quit"\s*=>\s*\{[\s\S]*?pulseim:rtc-request-close[\s\S]*?handle\.exit\(0\)/);

  const rtcWin = readRepoFile('im-web/src/components/RtcCallWindowApp.tsx');
  assert.ok(rtcWin.includes("pulseim:logout"));
  assert.ok(rtcWin.includes("pulseim:rtc-window-force-hangup"));

  const chatTs = readRepoFile('im-web/src/stores/chat.ts');
  assert.ok(chatTs.includes('closingRtcSocket'));
});

test('Bug #10: rtc-call window applyTheme sets colorScheme and syncs window theme without echoing pulseim:theme-change', async () => {
  const emittedEvents = [];
  const windowThemeCalls = [];

  await withMockTauriEnv(
    (cmd, args) => {
      if (cmd === 'plugin:event|emit') emittedEvents.push(args);
      if (cmd === 'plugin:window|set_theme') windowThemeCalls.push(args);
      return undefined;
    },
    async ({ document }) => {
      const prevTheme = useChatStore.getState().theme;
      try {
        useChatStore.setState({ theme: 'light' });
        useChatStore.getState().applyTheme('dark');
        await new Promise((r) => setTimeout(r, 20));
        assert.equal(document.documentElement.style.colorScheme, 'dark');
        assert.ok(windowThemeCalls.length >= 1, 'rtc-call should sync native window theme');
        assert.equal(
          emittedEvents.filter((e) => e?.event === 'pulseim:theme-change').length,
          0,
          'rtc-call must NOT echo pulseim:theme-change back to main window'
        );
      } finally {
        useChatStore.setState({ theme: prevTheme });
      }
    },
    { search: '?rtc=1', windowLabel: 'rtc-call' }
  );
});

test('Bug #11: setDesktopMainWindowMode strictly serializes concurrent auth resizes and child windows sync maximize', async () => {
  const sizeOrder = [];
  let firstSizeDelayDone = false;

  await withMockTauriEnv(
    async (cmd, args) => {
      if (cmd === 'plugin:window|is_maximized') return false;
      if (cmd === 'plugin:window|set_size') {
        const serialized =
          typeof args?.value?.toJSON === 'function' ? args.value.toJSON() : args?.value;
        const h = serialized?.Logical?.height ?? args?.value?.size?.height;
        if (h === 532) {
          // 508 + 24 halo: artificially slow down call 1 to prove call 2 waits for it
          await new Promise((r) => setTimeout(r, 40));
          firstSizeDelayDone = true;
        } else if (h === 598) {
          // 574 + 24 halo: must only run AFTER call 1 finished
          assert.equal(firstSizeDelayDone, true, 'Second resize must wait for first resize to complete');
        }
        sizeOrder.push(h);
      }
      return undefined;
    },
    async () => {
      await Promise.all([
        setDesktopMainWindowMode('auth', { width: 368, height: 508, recenter: true }),
        setDesktopMainWindowMode('auth', { width: 368, height: 574, recenter: false })
      ]);
      assert.deepEqual(sizeOrder, [532, 598]);
    }
  );

  assert.ok(readRepoFile('im-web/src/components/PopoutWindowApp.tsx').includes('listenDesktopWindowMaximized'));
  assert.ok(readRepoFile('im-web/src/components/RtcCallWindowApp.tsx').includes('listenDesktopWindowMaximized'));
  assert.ok(readRepoFile('im-web/src/components/RtcCallModal.tsx').includes('listenDesktopWindowMaximized'));
});

test('Bug #12: Multi-monitor popout coordinates allow negative bounds and E2EE keygen serializes via Web Locks', async () => {
  const libRs = readRepoFile('im-web/src-tauri/src/lib.rs');
  assert.ok(libRs.includes('clamp_popout_position'));
  assert.ok(libRs.includes('available_monitors'));
  assert.ok(!libRs.includes('px.max(20.0)'), 'Hardcoded +20 clamp must be removed');

  // Test concurrent E2EE keygen uses Web Locks and produces a single consistent public key
  const origNav = globalThis.navigator;
  const lockCalls = [];
  let lockTail = Promise.resolve();
  const mockLocks = {
    request(name, cb) {
      lockCalls.push(name);
      const next = lockTail.then(() => cb());
      lockTail = next.catch(() => {});
      return next;
    }
  };
  Object.defineProperty(globalThis, 'navigator', {
    value: { ...(origNav || {}), locks: mockLocks },
    configurable: true
  });

  try {
    await withMockTauriEnv(
      (cmd) => {
        if (cmd === 'read_secure_secret') return null;
        if (cmd === 'store_secure_secret') return undefined;
        return undefined;
      },
      async () => {
        clearE2eeRuntimeCaches();
        const peerKp = await globalThis.crypto.subtle.generateKey(
          { name: 'ECDH', namedCurve: 'P-256' },
          true,
          ['deriveBits']
        );
        const peerPubStr = JSON.stringify(await globalThis.crypto.subtle.exportKey('jwk', peerKp.publicKey));

        const [env1, env2] = await Promise.all([
          encryptE2eeMessage('race-user-1', peerPubStr, 'msg-1', 'c1'),
          encryptE2eeMessage('race-user-1', peerPubStr, 'msg-2', 'c1')
        ]);
        const pub1 = JSON.parse(env1).senderPub;
        const pub2 = JSON.parse(env2).senderPub;
        assert.deepEqual(pub1, pub2, 'Concurrent E2EE keygen must yield identical local key pair');
        assert.equal(lockCalls.length, 1);
        assert.equal(lockCalls[0], 'pulseim_e2ee_kp_race-user-1');
      }
    );
  } finally {
    clearE2eeRuntimeCaches();
    Object.defineProperty(globalThis, 'navigator', {
      value: origNav,
      configurable: true
    });
  }
});

test('Bug #13: No modal mixes Top-Layer GlassDialog with AlertDialog requestConfirm (prevents total-app freeze)', () => {
  const componentsDir = path.join(repoRoot, 'im-web/src/components');
  const tsxFiles = fs.readdirSync(componentsDir).filter((f) => f.endsWith('.tsx'));

  for (const file of tsxFiles) {
    const src = fs.readFileSync(path.join(componentsDir, file), 'utf8');
    const usesGlassDialog = /<\s*GlassDialog\b/.test(src);
    const usesRequestConfirm = /\brequestConfirm\s*\(/.test(src);
    assert.equal(
      usesGlassDialog && usesRequestConfirm,
      false,
      `${file} must not combine Top-Layer <GlassDialog> (showModal) with Radix AlertDialog requestConfirm()`
    );
  }

  const devicesModal = readRepoFile('im-web/src/components/DevicesModal.tsx');
  assert.ok(!devicesModal.includes('GlassDialog'), 'DevicesModal must not use native Top-Layer GlassDialog');
  assert.ok(!devicesModal.includes('requestConfirm'), 'DevicesModal must use inline two-step confirm instead of nested AlertDialog');
  assert.ok(devicesModal.includes("from '@/components/ui/dialog'"), 'DevicesModal must use Radix Dialog');
  assert.ok(devicesModal.includes('confirmingId'), 'DevicesModal must support inline per-device confirmation');
  assert.ok(devicesModal.includes('confirmingAll'), 'DevicesModal must support inline kick-all confirmation');
  assert.ok(devicesModal.includes('onEscapeKeyDown'), 'DevicesModal must handle Esc for layered cancel/back/close');
});

test('Phase 1 [P1-20]: Windows file download success toast preserves saved path instead of misclassifying as network error', () => {
  const winPath = 'C:\\Users\\Lenovo\\Downloads\\需求文档.pdf';
  const asciiPath = 'C:\\Users\\Administrator\\Downloads\\architecture-design-v2.pdf';

  // Legacy single-string format with tone='success' must NOT be replaced by network error fallback
  const r1 = humanizeToast(`已下载至：${winPath}`, 'success');
  assert.equal(r1.tone, 'success');
  assert.equal(r1.title, '已下载至');
  assert.equal(r1.description, winPath);
  assert.ok(!r1.description?.includes('请检查网络'));

  const r2 = humanizeToast(`已下载至：${asciiPath}`, 'success');
  assert.equal(r2.tone, 'success');
  assert.equal(r2.description, asciiPath);

  // Explicit description format used by FileMessageCard
  const r3 = humanizeToast('文件已下载', 'success', winPath);
  assert.equal(r3.tone, 'success');
  assert.equal(r3.title, '文件已下载');
  assert.equal(r3.description, winPath);

  // English technical error with tone='error' still maps cleanly to friendly Chinese
  const errToast = humanizeToast('下载失败：ECONNRESET socket hang up upstream', 'error');
  assert.equal(errToast.tone, 'error');
  assert.equal(errToast.title, '下载失败');
  assert.equal(errToast.description, '请检查网络或稍后再试');

  const fileCardSrc = readRepoFile('im-web/src/components/FileMessageCard.tsx');
  assert.match(fileCardSrc, /pushToast\(\s*result\.savedPath\s*\?\s*'文件已下载'\s*:\s*'已开始下载',\s*'success',\s*\{\s*description:/);
});

test('Phase 1 [P1-18]: Global overlays remain interactive over Radix Dialogs and PresenceModal uses Radix Dialog (no Top-Layer GlassDialog)', () => {
  const styleCss = readRepoFile('im-web/src/style.css');
  assert.match(styleCss, /\.lightbox\s*\{[^}]*pointer-events:\s*auto;/);
  assert.match(styleCss, /\.global-text-ctx-menu\s*\{[^}]*pointer-events:\s*auto;/);
  assert.match(styleCss, /\.global-text-ctx-menu\s*\{[^}]*inset:\s*auto;/);
  assert.match(styleCss, /\.update-modal-backdrop\s*\{[^}]*pointer-events:\s*auto;/);

  const ctxMenuSrc = readRepoFile('im-web/src/components/GlobalTextContextMenu.tsx');
  assert.ok(ctxMenuSrc.includes('showPopover'), 'GlobalTextContextMenu must promote to Top Layer via Popover API when supported');
  assert.ok(ctxMenuSrc.includes("'manual'"), 'GlobalTextContextMenu must use popover="manual"');

  const dialogUiSrc = readRepoFile('im-web/src/components/ui/dialog.tsx');
  assert.ok(dialogUiSrc.includes('.global-text-ctx-menu'), 'DialogContent must ignore global text context menu outside events');
  assert.ok(dialogUiSrc.includes('.lightbox'), 'DialogContent must ignore lightbox outside events');
  assert.ok(dialogUiSrc.includes('.update-modal-backdrop'), 'DialogContent must ignore update modal outside events');
  assert.ok(dialogUiSrc.includes('onPointerDownOutside'));
  assert.ok(dialogUiSrc.includes('onInteractOutside'));
  assert.ok(dialogUiSrc.includes('onEscapeKeyDown'));

  const profileModalSrc = readRepoFile('im-web/src/components/ProfileModal.tsx');
  assert.match(profileModalSrc, /onEscapeKeyDown[\s\S]*lightboxUrl[\s\S]*setLightboxUrl\(null\)/);

  const presenceModalSrc = readRepoFile('im-web/src/components/PresenceModal.tsx');
  assert.ok(!/<\s*GlassDialog\b/.test(presenceModalSrc), 'PresenceModal must not use native Top-Layer GlassDialog');
  assert.ok(presenceModalSrc.includes("from '@/components/ui/dialog'"), 'PresenceModal must use unified Radix Dialog');
  assert.ok(presenceModalSrc.includes('trackNode'), 'PresenceModal must sync sliding lens & usePull after Radix Portal mounts');
});

test('Phase 1 [P1-19]: Main window frameless headers avoid duplicate double-click maximize and keep display elements drag-transparent', () => {
  const headerFiles = [
    'im-web/src/components/ChatStageHeader.tsx',
    'im-web/src/components/ContactDetailStage.tsx',
    'im-web/src/components/InspectorDrawer.tsx'
  ];
  for (const rel of headerFiles) {
    const src = readRepoFile(rel);
    assert.ok(src.includes('data-tauri-drag-region'), `${rel} must retain native data-tauri-drag-region`);
    assert.ok(
      !src.includes('toggleMaximizeDesktopWindow'),
      `${rel} must not bind duplicate onDoubleClick(toggleMaximizeDesktopWindow) alongside data-tauri-drag-region`
    );
  }

  const chatHeaderSrc = readRepoFile('im-web/src/components/ChatStageHeader.tsx');
  assert.match(chatHeaderSrc, /conv-heading pointer-events-none/);
  assert.match(chatHeaderSrc, /presence-pill pointer-events-none/);
  assert.match(chatHeaderSrc, /peer-status-pill pointer-events-none/);
  assert.match(chatHeaderSrc, /typing-pill pointer-events-none/);

  const brandLogoSrc = readRepoFile('im-web/src/components/BrandLogo.tsx');
  assert.ok(
    brandLogoSrc.includes('pointer-events-none') || brandLogoSrc.includes("pointerEvents: 'none'"),
    'BrandLogo SVG must not swallow mousedown intended for nav-brand-badge data-tauri-drag-region'
  );
  const styleCss = readRepoFile('im-web/src/style.css');
  assert.match(styleCss, /\.brand-logo-svg\s*\{[^}]*pointer-events:\s*none;/);
});

test('Phase 2 [P1-21]: Narrow desktop viewport switches inspector drawer to overlay and prevents toolbar/header/card overflow', () => {
  const schemeC = readRepoFile('im-web/src/styles/scheme-c.css');
  assert.match(
    schemeC,
    /@media\s*\(min-width:\s*769px\)\s*and\s*\(max-width:\s*1180px\)\s*\{[\s\S]*?\.sc-glass-chassis\s+\.inspector-drawer-shell\s*\{[\s\S]*?position:\s*absolute\s*!important;[\s\S]*?z-index:\s*32\s*!important;/
  );
  assert.match(
    schemeC,
    /@media\s*\(min-width:\s*769px\)\s*and\s*\(max-width:\s*1180px\)\s*\{[\s\S]*?\.sc-glass-chassis\s+\.inspector-drawer-shell\.is-open\s*\{[\s\S]*?transform:\s*translate3d\(0,\s*0,\s*0\)\s*!important;/
  );
  assert.match(schemeC, /\.sc-composer-toolbar\s*\{[^}]*min-height:\s*42px;[^}]*flex-wrap:\s*wrap;/);
  assert.match(schemeC, /\.sc-toolbar-right\s*\{[^}]*flex-wrap:\s*wrap;/);

  const schemeA = readRepoFile('im-web/src/styles/scheme-a.css');
  assert.match(schemeA, /\.voice-bubble-player\s*\{[^}]*min-width:\s*min\(220px,\s*100%\);/);
  assert.match(schemeA, /\.file-doc-card\s*\{[^}]*width:\s*min\(274px,\s*100%\);/);

  const styleCss = readRepoFile('im-web/src/style.css');
  assert.match(styleCss, /\.header-left\s*\{[^}]*flex:\s*1\s+1\s+auto;[^}]*min-width:\s*0;[^}]*overflow:\s*hidden;/);
  assert.match(styleCss, /\.header-right\s*\{[^}]*flex-shrink:\s*1;[^}]*min-width:\s*0;/);
});

test('Phase 2 [P1-22]: VoiceRecorderButton guards re-entrancy, locks/cancels on conversation switch, handles mic interruption, and guards 60s auto-stop', () => {
  const voiceRecSrc = readRepoFile('im-web/src/components/VoiceRecorderButton.tsx');
  assert.ok(voiceRecSrc.includes('startingRef'), 'VoiceRecorderButton must guard getUserMedia re-entrancy');
  assert.ok(voiceRecSrc.includes('recordingActiveRef'), 'VoiceRecorderButton must track active recording ref');
  assert.ok(voiceRecSrc.includes('lockedConvIdRef'), 'VoiceRecorderButton must lock target conversationId at record start');
  assert.match(voiceRecSrc, /useEffect\(\(\)\s*=>\s*\{[\s\S]*?prevConvIdRef[\s\S]*?cancelledRef\.current\s*=\s*true;[\s\S]*?\},\s*\[conversationId\]\)/);
  assert.match(voiceRecSrc, /conversationIdRef\.current\s*\|\|\s*undefined\)\s*!==\s*lockedConvId/);
  assert.ok(voiceRecSrc.includes('recorder.onerror ='), 'VoiceRecorderButton must handle MediaRecorder error events');
  assert.ok(voiceRecSrc.includes('track.onended ='), 'VoiceRecorderButton must handle audio track disconnection');
  assert.match(
    voiceRecSrc,
    /elapsed\s*>=\s*MAX_RECORD_SECONDS[\s\S]*?window\.clearInterval\(timerRef\.current\)[\s\S]*?recorder\.state\s*===\s*'recording'/
  );
  assert.match(voiceRecSrc, /onSendAudioRef\.current\(blob,\s*durationSec,\s*capturedTranscript\s*\|\|\s*undefined,\s*targetConvId\)/);

  const composerSrc = readRepoFile('im-web/src/components/ChatComposer.tsx');
  assert.match(
    composerSrc,
    /<VoiceRecorderButton[\s\S]*?conversationId=\{activeConversation\?\.id\}[\s\S]*?targetConvId\s*\?\?\s*activeConversation\?\.id/
  );
});

test('Phase 2 [P1-23]: VoiceMessageBubble falls back to durationSec when WebM/Opus audio.duration is Infinity', () => {
  const voiceBubbleSrc = readRepoFile('im-web/src/components/VoiceMessageBubble.tsx');
  assert.match(
    voiceBubbleSrc,
    /const\s+resolveSeekDuration\s*=\s*\(audio:\s*HTMLAudioElement\):\s*number\s*=>\s*\{[\s\S]*?Number\.isFinite\(audio\.duration\)[\s\S]*?effectiveDuration/
  );
  assert.match(voiceBubbleSrc, /const\s+applySeekToAudio\s*=[\s\S]*?resolveSeekDuration\(audio\)[\s\S]*?audio\.readyState\s*<\s*1/);
  assert.match(voiceBubbleSrc, /onLoadedMetadata=\{[\s\S]*?applySeekToAudio\(audio,\s*ratio\)/);
  assert.match(voiceBubbleSrc, /onCanPlay=\{[\s\S]*?applySeekToAudio\(audio,\s*ratio\)/);
  assert.match(voiceBubbleSrc, /onDurationChange=\{[\s\S]*?Number\.isFinite\(dur\)/);
  assert.match(voiceBubbleSrc, /onTimeUpdate=\{[\s\S]*?if\s*\(pendingSeekRatioRef\.current\s*!==\s*null\)\s*return;/);
});

test('Phase 2 [P1-24]: GlobalTextContextMenu image paste only short-circuits text fallback when target calls preventDefault', () => {
  const ctxMenuSrc = readRepoFile('im-web/src/components/GlobalTextContextMenu.tsx');
  assert.match(
    ctxMenuSrc,
    /function\s+dispatchClipboardImagesIfAny[\s\S]*?target\.dispatchEvent\(evt\);\s*return\s+evt\.defaultPrevented;/
  );
});

test('Phase 2 [P1-17 NavRail]: Manual check-update in NavRail always re-checks with force instead of reusing stale modal', () => {
  const navRailSrc = readRepoFile('im-web/src/components/NavRail.tsx');
  assert.match(
    navRailSrc,
    /const\s+handleCheckUpdate\s*=\s*async\s*\(\)\s*=>\s*\{\s*await\s+checkDesktopUpdateNow\(\{\s*silent:\s*false,\s*manual:\s*true,\s*force:\s*true\s*\}\);\s*\};/
  );
  assert.ok(
    !navRailSrc.includes('openDesktopUpdateModal'),
    'NavRail must not short-circuit manual update checks by reopening stale cached update modal'
  );
});
