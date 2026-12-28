import './_ts-resolver.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const { useDesktopUpdateStore } = await import('../src/stores/updater.ts');

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '../..');

function readRepoFile(rel) {
  return fs.readFileSync(path.join(repoRoot, rel), 'utf8');
}

function withMockTauriEnv(invokeImpl, fn) {
  const origWindow = globalThis.window;
  const origDocument = globalThis.document;
  const origLocalStorage = globalThis.localStorage;
  const origSessionStorage = globalThis.sessionStorage;

  const callbacks = new Map();
  let nextCbId = 1;

  const storeMap = new Map();
  const mockStorage = {
    getItem: (k) => (storeMap.has(k) ? storeMap.get(k) : null),
    setItem: (k, v) => storeMap.set(k, String(v)),
    removeItem: (k) => storeMap.delete(k),
    clear: () => storeMap.clear()
  };

  const mockWindow = {
    location: {
      protocol: 'http:',
      hostname: 'tauri.localhost',
      origin: 'http://tauri.localhost',
      search: ''
    },
    localStorage: mockStorage,
    sessionStorage: mockStorage,
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
    __TAURI_INTERNALS__: {
      metadata: {
        currentWindow: { label: 'main' },
        currentWebview: { label: 'main', windowLabel: 'main' }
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
  globalThis.document = {
    hidden: false,
    documentElement: {
      style: {},
      classList: { add() {}, remove() {}, toggle() {} },
      setAttribute() {},
      getAttribute: () => 'light'
    }
  };
  globalThis.localStorage = mockStorage;
  globalThis.sessionStorage = mockStorage;

  return Promise.resolve()
    .then(() => fn({ callbacks }))
    .finally(() => {
      globalThis.window = origWindow;
      globalThis.document = origDocument;
      globalThis.localStorage = origLocalStorage;
      globalThis.sessionStorage = origSessionStorage;
    });
}

function resetUpdaterStore() {
  useDesktopUpdateStore.setState({
    availableUpdate: null,
    modalOpen: false,
    checking: false,
    installStage: 'ready',
    progress: { percent: 0, downloaded: 0, total: 0 },
    errorText: ''
  });
}

test('Phase 2 [P1-2]: Rust open_chat_popout & open_rtc_call_window enforce per-label creation lock and WebviewLabelAlreadyExists recovery', () => {
  const libRs = readRepoFile('im-web/src-tauri/src/lib.rs');

  assert.ok(libRs.includes('struct WindowLifecycleState'), 'WindowLifecycleState must be defined');
  assert.ok(libRs.includes('.manage(WindowLifecycleState::default())'), 'WindowLifecycleState must be managed by Tauri');
  assert.ok(libRs.includes('fn lock_for_label(&self, label: &str)'), 'Per-label mutex helper must exist');

  const popoutBody = libRs.slice(
    libRs.indexOf('async fn open_chat_popout'),
    libRs.indexOf('async fn open_rtc_call_window')
  );
  const rtcBody = libRs.slice(
    libRs.indexOf('async fn open_rtc_call_window'),
    libRs.indexOf('fn is_rtc_window_open')
  );

  for (const [name, body] of [
    ['open_chat_popout', popoutBody],
    ['open_rtc_call_window', rtcBody]
  ]) {
    assert.ok(body.includes('lifecycle: State<\'_, WindowLifecycleState>'), `${name} must inject WindowLifecycleState`);
    assert.ok(body.includes('lifecycle.lock_for_label('), `${name} must acquire per-label creation lock`);
    assert.ok(body.includes('tauri::async_runtime::spawn_blocking'), `${name} must build window inside spawn_blocking`);
    assert.ok(
      body.includes('Err(tauri::Error::WebviewLabelAlreadyExists(_))'),
      `${name} must catch WebviewLabelAlreadyExists and refocus existing window`
    );
  }
});

test('Phase 2 [P1-5]: Rust emits closed events solely in WindowEvent::Destroyed with monotonic epoch, arms 1.2s RTC close fallback, and cleans .part files on tray quit', () => {
  const libRs = readRepoFile('im-web/src-tauri/src/lib.rs');

  // 1. Single-point emit for rtc-window-closed & popout-closed
  const rtcClosedEmits = libRs.match(/emit\(\s*"pulseim:rtc-window-closed"/g) || [];
  const popoutClosedEmits = libRs.match(/emit\(\s*"pulseim:popout-closed"/g) || [];
  assert.equal(rtcClosedEmits.length, 1, 'pulseim:rtc-window-closed must be emitted at exactly one site (Destroyed)');
  assert.equal(popoutClosedEmits.length, 1, 'pulseim:popout-closed must be emitted at exactly one site (Destroyed)');

  // force_close_rtc_window must only destroy, never duplicate-emit
  const forceCloseBody = libRs.slice(
    libRs.indexOf('fn force_close_rtc_window'),
    libRs.indexOf('pub fn run()')
  );
  assert.ok(!forceCloseBody.includes('pulseim:rtc-window-closed'), 'force_close_rtc_window must not duplicate emit');
  assert.ok(forceCloseBody.includes('window.destroy()'), 'force_close_rtc_window must destroy window');

  // Structured epoch payloads
  assert.ok(libRs.includes('static WINDOW_INSTANCE_EPOCH: AtomicU64'));
  assert.ok(libRs.includes('RtcWindowEventPayload { epoch }'));
  assert.ok(libRs.includes('PopoutWindowEventPayload {'));

  // 2. 1.2s Rust fallback destroy gated by current instance epoch
  assert.ok(libRs.includes('RTC_CLOSE_FALLBACK_TIMEOUT: Duration = Duration::from_millis(1200)'));
  assert.ok(libRs.includes('is_current_epoch("rtc-call", epoch)'));
  assert.ok(libRs.includes('fallback_armed.swap(true, Ordering::SeqCst)'));

  // 3. Tray quit waits with WS flush grace and cleans all active downloads before exit(0)
  const quitSection = libRs.slice(
    libRs.indexOf('"quit" =>'),
    libRs.indexOf('.on_tray_icon_event(')
  );
  assert.ok(quitSection.includes('TRAY_QUIT_RTC_WAIT_TICKS'), 'Tray quit must wait for rtc-call shutdown');
  assert.ok(quitSection.includes('TRAY_QUIT_WS_FLUSH_GRACE'), 'Tray quit must leave WS flush grace period');
  const cleanupCallsInQuit = quitSection.match(/cleanup_all_downloads_sync\(&handle\)/g) || [];
  assert.equal(cleanupCallsInQuit.length, 2, 'Tray quit must clean .part files in both rtc-open and rtc-closed branches');
});

test('Phase 2 [P1-16]: All 5 Rust download commands are async + spawn_blocking with per-download lock, owner_label checks, and high-entropy IDs', () => {
  const libRs = readRepoFile('im-web/src-tauri/src/lib.rs');

  for (const fnName of [
    'begin_download_file',
    'append_download_chunk',
    'finish_download_file',
    'abort_download_file',
    'save_file_to_downloads'
  ]) {
    assert.match(libRs, new RegExp(`async fn ${fnName}\\s*\\(`), `${fnName} must be async fn`);
  }

  // Independent per-download Arc<Mutex<ActiveDownload>> wrapped with owner_label
  assert.ok(libRs.includes('struct DownloadEntry'));
  assert.ok(libRs.includes('active: Arc<Mutex<ActiveDownload>>'));

  // Owner label checks in append/finish/abort
  const appendBody = libRs.slice(libRs.indexOf('async fn append_download_chunk'), libRs.indexOf('async fn finish_download_file'));
  const finishBody = libRs.slice(libRs.indexOf('async fn finish_download_file'), libRs.indexOf('async fn abort_download_file'));
  const abortBody = libRs.slice(libRs.indexOf('async fn abort_download_file'), libRs.indexOf('async fn save_file_to_downloads'));

  for (const [name, body] of [
    ['append_download_chunk', appendBody],
    ['finish_download_file', finishBody],
    ['abort_download_file', abortBody]
  ]) {
    assert.ok(body.includes('window: WebviewWindow'), `${name} must accept WebviewWindow for ownership verification`);
    assert.ok(body.includes('entry.owner_label'), `${name} must verify entry.owner_label == caller_label`);
    assert.ok(body.includes('spawn_blocking'), `${name} must perform file I/O inside spawn_blocking`);
  }

  // Non-sequential unpredictable download ID using RandomState
  assert.ok(libRs.includes('fn generate_download_id() -> String'));
  assert.ok(libRs.includes('RandomState::new().build_hasher()'));
  assert.ok(!libRs.includes('format!("dl-{}-{seq}", std::process::id())'), 'Sequential predictable download_id must be removed');
});

test('Phase 2 [P1-17a]: checkUpdate supports force/manual re-check, disposes replaced handles, and never clobbers in-flight startInstall', async () => {
  resetUpdaterStore();
  let checkCall = 0;
  const closedRids = [];
  let resolveSlowCheck;
  let markSlowCheckEntered;
  const slowCheckEntered = new Promise((resolve) => {
    markSlowCheckEntered = resolve;
  });

  await withMockTauriEnv(
    (cmd, args) => {
      if (cmd === 'plugin:app|version') return '4.3.4';
      if (cmd === 'plugin:updater|check') {
        checkCall++;
        if (checkCall === 1) {
          return { rid: 101, currentVersion: '4.3.4', version: '4.4.0', body: '- first', rawJson: {} };
        }
        if (checkCall === 2) {
          return { rid: 102, currentVersion: '4.3.4', version: '4.4.1', body: '- second', rawJson: {} };
        }
        if (checkCall === 3) {
          return new Promise((resolve) => {
            resolveSlowCheck = () =>
              resolve({ rid: 103, currentVersion: '4.3.4', version: '4.4.2', body: '- slow', rawJson: {} });
            markSlowCheckEntered();
          });
        }
        return null;
      }
      if (cmd === 'plugin:resources|close') {
        closedRids.push(args?.rid);
        return undefined;
      }
      return undefined;
    },
    async () => {
      // 1. Initial silent check discovers v4.4.0 (rid 101)
      await useDesktopUpdateStore.getState().checkUpdate({ silent: true });
      assert.equal(useDesktopUpdateStore.getState().availableUpdate?.version, '4.4.0');

      // 2. Manual force re-check discovers v4.4.1 (rid 102) and disposes stale rid 101
      await useDesktopUpdateStore.getState().checkUpdate({ manual: true, force: true });
      assert.equal(useDesktopUpdateStore.getState().availableUpdate?.version, '4.4.1');
      await new Promise((r) => setTimeout(r, 15));
      assert.ok(closedRids.includes(101), 'Replaced Update rid 101 must be disposed');

      // 3. Slow checkUpdate races with startInstall -> slow check must NOT overwrite downloading state
      let resolveInstall;
      let installDisposeCount = 0;
      const slowCheckPromise = useDesktopUpdateStore.getState().checkUpdate({ manual: true, force: true });
      await slowCheckEntered;

      useDesktopUpdateStore.setState({
        availableUpdate: {
          available: true,
          currentVersion: '4.3.4',
          version: '4.4.1',
          body: '- active',
          dispose: async () => {
            installDisposeCount++;
          },
          install: (onProgress) => {
            onProgress?.({ percent: 35, downloaded: 350, total: 1000 });
            return new Promise((resolve) => {
              resolveInstall = resolve;
            });
          }
        }
      });

      const installPromise = useDesktopUpdateStore.getState().startInstall();
      assert.equal(useDesktopUpdateStore.getState().installStage, 'downloading');
      assert.equal(useDesktopUpdateStore.getState().progress.percent, 35);

      resolveSlowCheck();
      await slowCheckPromise;
      await new Promise((r) => setTimeout(r, 15));

      assert.equal(useDesktopUpdateStore.getState().installStage, 'downloading', 'Slow check must not reset downloading stage');
      assert.equal(useDesktopUpdateStore.getState().progress.percent, 35, 'Slow check must not wipe download progress');
      assert.equal(useDesktopUpdateStore.getState().availableUpdate?.version, '4.4.1');
      assert.ok(closedRids.includes(103), 'Superseded slow check rid 103 must be disposed immediately');

      resolveInstall();
      await installPromise;
      assert.equal(installDisposeCount, 1, 'Completed non-exiting install must dispose handle');

      // 4. Subsequent check returning null clears availableUpdate and disposes previous handle
      await useDesktopUpdateStore.getState().checkUpdate({ manual: true, force: true });
      assert.equal(useDesktopUpdateStore.getState().availableUpdate, null);
      assert.equal(useDesktopUpdateStore.getState().modalOpen, false);
    }
  );
  resetUpdaterStore();
});

test('Phase 2 [P1-17b]: Failed retry refreshes Update handle instead of reusing stale handle, and non-exiting Windows install recovers out of installing state', async () => {
  resetUpdaterStore();
  let staleDisposeCalls = 0;
  let staleInstallCalls = 0;
  let freshCheckCalls = 0;
  const closedRids = [];
  let downloadCalls = 0;

  await withMockTauriEnv(
    (cmd, args, _opts, { callbacks }) => {
      if (cmd === 'plugin:app|version') return '4.3.4';
      if (cmd === 'plugin:updater|check') {
        freshCheckCalls++;
        return { rid: 201, currentVersion: '4.3.4', version: '4.5.0', body: '- fresh', rawJson: {} };
      }
      if (cmd === 'plugin:updater|download_and_install') {
        downloadCalls++;
        const chId = args?.onEvent?.id;
        const cb = chId ? callbacks.get(chId)?.cb : null;
        cb?.({ index: 0, message: { event: 'Started', data: { contentLength: 1000 } } });
        cb?.({ index: 1, message: { event: 'Progress', data: { chunkLength: 1000 } } });
        cb?.({ index: 2, message: { event: 'Finished' } });
        // Simulate Windows UAC cancel: downloadAndInstall resolves without exiting process
        return undefined;
      }
      if (cmd === 'plugin:process|restart') {
        return undefined;
      }
      if (cmd === 'plugin:resources|close') {
        closedRids.push(args?.rid);
        return undefined;
      }
      return undefined;
    },
    async () => {
      // Seed an update whose first install fails
      useDesktopUpdateStore.setState({
        availableUpdate: {
          available: true,
          currentVersion: '4.3.4',
          version: '4.5.0',
          body: '- stale',
          dispose: async () => {
            staleDisposeCalls++;
          },
          install: async () => {
            staleInstallCalls++;
            throw new Error('network interrupted');
          }
        },
        modalOpen: true,
        installStage: 'ready'
      });

      await useDesktopUpdateStore.getState().startInstall();
      assert.equal(useDesktopUpdateStore.getState().installStage, 'failed');
      assert.equal(staleInstallCalls, 1);
      assert.equal(staleDisposeCalls, 1, 'Failed install must dispose failed handle');

      // Retry from failed state MUST call checkDesktopUpdate() for a fresh handle, NOT reuse stale handle
      await useDesktopUpdateStore.getState().startInstall();
      assert.equal(staleInstallCalls, 1, 'Retry after failure must never reuse stale failed Update handle');
      assert.equal(freshCheckCalls, 1, 'Retry after failure must re-check for a fresh Update handle');
      assert.equal(downloadCalls, 1, 'Retry must invoke download_and_install on fresh handle');

      // Because process did not exit (e.g. Windows UAC cancel), store MUST recover out of 'installing'
      await new Promise((r) => setTimeout(r, 15));
      assert.ok(closedRids.includes(201), 'Recovered non-exiting install must dispose fresh handle rid 201');
      assert.equal(
        useDesktopUpdateStore.getState().installStage,
        'failed',
        'Non-exiting install must recover out of installing so user can close modal or retry'
      );
      assert.ok(useDesktopUpdateStore.getState().errorText.length > 0);
      useDesktopUpdateStore.getState().closeModal();
      assert.equal(useDesktopUpdateStore.getState().modalOpen, false, 'Modal must be closable after recovery');
    }
  );

  // Structural check on UpdateModal.tsx
  const updateModal = readRepoFile('im-web/src/components/UpdateModal.tsx');
  assert.ok(!updateModal.includes('已通过安全签名校验'), 'UpdateModal must not falsely claim signature already passed before download/after failure');
  assert.ok(updateModal.includes("stage !== 'installing'"), 'UpdateModal must unlock Escape and backdrop close when not installing');
  resetUpdaterStore();
});
