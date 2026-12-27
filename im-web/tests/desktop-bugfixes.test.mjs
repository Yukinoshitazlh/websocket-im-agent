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
  assert.match(libRs, /async fn finish_download_file\s*\(/);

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
