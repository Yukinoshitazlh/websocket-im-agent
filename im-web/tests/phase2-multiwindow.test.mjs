import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '../..');

function readRepoFile(rel) {
  return fs.readFileSync(path.join(repoRoot, rel), 'utf8');
}

function extractJsxOpeningTag(src, marker) {
  const start = src.indexOf(marker);
  assert.ok(start >= 0, `Could not find marker: ${marker}`);
  const openIdx = src.lastIndexOf('<', start);
  assert.ok(openIdx >= 0, `Could not find opening '<' before: ${marker}`);
  let braceDepth = 0;
  let quote = null;
  for (let i = openIdx; i < src.length; i++) {
    const ch = src[i];
    if (quote) {
      if (ch === '\\') {
        i++;
      } else if (ch === quote) {
        quote = null;
      }
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      quote = ch;
    } else if (ch === '{') {
      braceDepth++;
    } else if (ch === '}') {
      braceDepth = Math.max(0, braceDepth - 1);
    } else if (ch === '>' && braceDepth === 0) {
      return src.slice(openIdx, i + 1);
    }
  }
  assert.fail(`Unterminated JSX opening tag for: ${marker}`);
}

test('Phase 2 [P1-3]: App.tsx fallback RTC passes initialOfferSignal, resets fallback on onCallIdle, and suppresses competing dispatch', () => {
  const appSrc = readRepoFile('im-web/src/App.tsx');
  const modalSrc = readRepoFile('im-web/src/components/RtcCallModal.tsx');

  // App.tsx defines fallbackOffer + desktopRtcFallbackRef + handleFallbackCallIdle
  assert.match(appSrc, /const \[fallbackOffer,\s*setFallbackOffer\]\s*=\s*useState<RtcSignalPayload \| null>\(null\);/);
  assert.match(appSrc, /const desktopRtcFallbackRef\s*=\s*useRef\(false\);/);
  assert.match(
    appSrc,
    /const handleFallbackCallIdle\s*=\s*useCallback\(\(\)\s*=>\s*\{\s*desktopRtcFallbackRef\.current\s*=\s*false;\s*setDesktopRtcFallback\(false\);/
  );

  // Incoming window failure must hand the OFFER directly to main window fallback <RtcCallModal>
  const incomingIdx = appSrc.indexOf('const openIncomingRtcWindow =');
  const dispatchIdx = appSrc.indexOf('const unsubRtcDispatch =');
  assert.ok(incomingIdx > 0 && dispatchIdx > incomingIdx);
  const incomingBlock = appSrc.slice(incomingIdx, dispatchIdx);
  assert.match(incomingBlock, /if \(!ok\)[\s\S]*?desktopRtcFallbackRef\.current\s*=\s*true;[\s\S]*?setDesktopRtcFallback\(true\);[\s\S]*?setFallbackOffer\(sig\);/);

  // Active fallback state must guard unsubRtcDispatch so main window does not re-spawn standalone rtc-call
  const readyIdx = appSrc.indexOf("'pulseim:rtc-window-ready'");
  assert.ok(readyIdx > dispatchIdx);
  const dispatchBlock = appSrc.slice(dispatchIdx, readyIdx);
  assert.match(dispatchBlock, /if\s*\(desktopRtcFallbackRef\.current\)\s*\{\s*return;\s*\}/);

  // Main window <RtcCallModal> receives initialOfferSignal, onClearInitialOffer, and onCallIdle
  const rtcModalTag = extractJsxOpeningTag(appSrc, 'onCallIdle={handleFallbackCallIdle}');
  assert.match(rtcModalTag, /initialOfferSignal=\{fallbackOffer\}/);
  assert.match(rtcModalTag, /onClearInitialOffer=\{clearFallbackOffer\}/);
  assert.match(rtcModalTag, /onCallIdle=\{handleFallbackCallIdle\}/);
  assert.match(rtcModalTag, /suspended=\{isTauriRuntime\(\)\s*\?\s*!desktopRtcFallback\s*:\s*desktopRtcOpen\}/);

  // RtcCallModal invokes onCallIdleRef on teardown so desktopRtcFallback always resets cleanly
  assert.match(modalSrc, /onCallIdle\?:\s*\(\)\s*=>\s*void;/);
  assert.match(modalSrc, /onCallIdleRef\.current\?\.\(\);/);
});

test('Phase 2 [P1-4]: RtcCallWindowApp awaits child bootstrap, gates props on currentUser, cleans up async listeners, and App.tsx avoids dual start+offer collision', () => {
  const winSrc = readRepoFile('im-web/src/components/RtcCallWindowApp.tsx');
  const appSrc = readRepoFile('im-web/src/App.tsx');

  // RtcCallWindowApp imports waitForChildBootstrapReady and awaits it BEFORE emitting pulseim:rtc-window-ready
  assert.match(winSrc, /import\s*\{[^}]*waitForChildBootstrapReady[^}]*\}\s*from\s*'\.\.\/stores\/chat';/);
  const waitIdx = winSrc.indexOf('waitForChildBootstrapReady()');
  const readyEmitIdx = winSrc.indexOf("emitDesktopEvent('pulseim:rtc-window-ready'");
  assert.ok(waitIdx > 0 && readyEmitIdx > waitIdx, 'waitForChildBootstrapReady must complete before emitting pulseim:rtc-window-ready');

  // Async listenDesktopEvent registration must unlisten immediately when unmounted mid-await
  assert.match(
    winSrc,
    /const unlisten = await listenDesktopEvent<T>\(event,\s*handler\);\s*if \(!active\)\s*\{\s*unlisten\(\);/
  );

  // Outgoing/incoming props must wait until currentUser is hydrated by session-sync
  assert.match(winSrc, /const currentUser\s*=\s*useChatStore\(\(s\)\s*=>\s*s\.currentUser\);/);
  const modalTag = extractJsxOpeningTag(winSrc, 'standaloneMode="desktop"');
  assert.match(modalTag, /outgoingRequest=\{currentUser\s*\?\s*outgoingCall\s*:\s*null\}/);
  assert.match(modalTag, /initialOfferSignal=\{currentUser\s*\?\s*initialOffer\s*:\s*null\}/);

  // Close fallback timer is stored in a ref and cleared on close/unmount with single-flight destroy guard
  assert.match(winSrc, /closeFallbackTimerRef\s*=\s*useRef<number \| null>\(null\)/);
  assert.match(winSrc, /destroyingRef\s*=\s*useRef\(false\)/);
  assert.match(winSrc, /window\.clearTimeout\(closeFallbackTimerRef\.current\)/);

  // App.tsx pulseim:rtc-window-ready avoids simultaneously emitting both start-call and incoming-offer
  const readyStart = appSrc.indexOf("'pulseim:rtc-window-ready'");
  const closedStart = appSrc.indexOf("'pulseim:rtc-window-closed'");
  assert.ok(readyStart > 0 && closedStart > readyStart);
  const readyBlock = appSrc.slice(readyStart, closedStart);
  assert.match(
    readyBlock,
    /if\s*\(pending\)\s*\{\s*void emitDesktopEvent\('pulseim:rtc-start-call',\s*pending\);\s*if\s*\(pendingOffer\)\s*\{\s*buffered\.unshift\(pendingOffer\);\s*\}\s*\}\s*else if\s*\(pendingOffer\)\s*\{\s*void emitDesktopEvent\('pulseim:rtc-incoming-offer',\s*pendingOffer\);\s*\}/
  );
});

test('Phase 2 [P1-5]: RtcCallModal flushes terminal signal/toast/fullscreen before closing, ignores stale idle signals, and App.tsx guards rtc-window-closed by epoch without duplicate forward-toast listener', () => {
  const modalSrc = readRepoFile('im-web/src/components/RtcCallModal.tsx');
  const appSrc = readRepoFile('im-web/src/App.tsx');

  // teardownCall captures signal & forwarded toast promises and awaits them + fullscreen exit before onStandaloneClose
  const teardownIdx = modalSrc.indexOf('const teardownCall = useCallback');
  const closeWebIdx = modalSrc.indexOf('const closeWebPopupWindow = useCallback');
  assert.ok(teardownIdx > 0 && closeWebIdx > teardownIdx);
  const teardownBlock = modalSrc.slice(teardownIdx, closeWebIdx);
  assert.match(teardownBlock, /emitDesktopEvent\('pulseim:forward-toast'/);
  assert.match(teardownBlock, /setDesktopWindowFullscreen\(false\)/);
  assert.match(teardownBlock, /Promise\.race\(\[\s*Promise\.allSettled\(waits\)/);
  assert.match(teardownBlock, /onStandaloneCloseRef\.current\?\.\(\);/);
  assert.match(teardownBlock, /closingStandaloneRef\.current\s*=\s*true;/);

  // Stale HANGUP/REJECT/BUSY/MEDIA_STATE when idle must be ignored before triggering teardown/toast
  const listenerIdx = modalSrc.indexOf('return registerRtcSignalListener((sig) => {');
  const answerBranchIdx = modalSrc.indexOf("if (sig.signalType === 'ANSWER' && pcRef.current && sig.sdp)", listenerIdx);
  assert.ok(listenerIdx > 0 && answerBranchIdx > listenerIdx);
  const signalGuardBlock = modalSrc.slice(listenerIdx, answerBranchIdx);
  assert.match(
    signalGuardBlock,
    /if\s*\(\s*\(statusRef\.current\s*===\s*'idle'\s*\|\|\s*!callIdRef\.current\)\s*&&\s*\([\s\S]*?'HANGUP'[\s\S]*?'REJECT'[\s\S]*?'BUSY'[\s\S]*?'MEDIA_STATE'[\s\S]*?\)\s*\)\s*\{\s*return;\s*\}/
  );

  // App.tsx tracks pulseim:rtc-window-opened epoch and drops stale closed events
  assert.match(appSrc, /const rtcWindowEpochRef\s*=\s*useRef\(0\);/);
  assert.match(appSrc, /'pulseim:rtc-window-opened'/);
  const closedStart = appSrc.indexOf("'pulseim:rtc-window-closed'");
  const popoutCallStart = appSrc.indexOf("'pulseim:popout-start-call'");
  assert.ok(closedStart > 0 && popoutCallStart > closedStart);
  const closedBlock = appSrc.slice(closedStart, popoutCallStart);
  assert.match(closedBlock, /closedEpoch\s*<\s*rtcWindowEpochRef\.current/);

  // App.tsx must NOT add a duplicate pulseim:forward-toast listener (owned exclusively by chat.ts)
  assert.ok(
    !appSrc.includes('pulseim:forward-toast'),
    'App.tsx must not listen to pulseim:forward-toast because chat.ts already handles it'
  );

  // App.tsx async desktop listener registration must clean up if unmounted mid-await
  assert.match(
    appSrc,
    /const registerDesktopListener\s*=\s*async[\s\S]*?const unlisten = await listenDesktopEvent<T>\(event,\s*handler\);\s*if\s*\(!active\)\s*\{\s*unlisten\(\);/
  );
});

test('Phase 2 [P1-6]: Glare auto-merge marks pendingMediaPromiseRef.adopted so outgoing IIFE never stops shared tracks', () => {
  const modalSrc = readRepoFile('im-web/src/components/RtcCallModal.tsx');

  // Pending media promise ref carries adopted boolean flag
  assert.match(modalSrc, /pendingMediaPromiseRef\s*=\s*useRef<\{[\s\S]*?adopted:\s*boolean;[\s\S]*?\}\s*\|\s*null>\(null\);/);

  // Outgoing call checks !mediaEntry.adopted before stopping tracks on callId mismatch
  const outgoingIdx = modalSrc.indexOf('const mediaEntry = {');
  const initOfferIdx = modalSrc.indexOf('if (!initialOfferSignal) return;');
  assert.ok(outgoingIdx > 0 && initOfferIdx > outgoingIdx);
  const outgoingBlock = modalSrc.slice(outgoingIdx, initOfferIdx);
  assert.match(outgoingBlock, /adopted:\s*false/);
  assert.match(outgoingBlock, /!mediaEntry\.adopted/);

  // acceptIncomingOffer marks pendingMediaPromiseRef.current.adopted = true when autoMerged reuses the pending media promise
  const acceptIdx = modalSrc.indexOf('const acceptIncomingOffer = useCallback');
  const toggleMuteIdx = modalSrc.indexOf('const toggleMute = () =>');
  assert.ok(acceptIdx > 0 && toggleMuteIdx > acceptIdx);
  const acceptBlock = modalSrc.slice(acceptIdx, toggleMuteIdx);
  assert.match(acceptBlock, /pendingMediaPromiseRef\.current\.adopted\s*=\s*true;/);
});

test('Phase 2 [P1-7]: Device hot-switch & screen share guard signalingState/callId/seq, clean up stale tracks, skip same-device reacquire, and retry Windows NotReadableError', () => {
  const modalSrc = readRepoFile('im-web/src/components/RtcCallModal.tsx');

  // canRenegotiateNow enforces connected + stable
  assert.match(
    modalSrc,
    /const canRenegotiateNow\s*=\s*useCallback\(\(pc:\s*RTCPeerConnection \| null\):\s*boolean\s*=>\s*\{\s*return Boolean\(pc && pcRef\.current === pc && statusRef\.current === 'connected' && pc\.signalingState === 'stable'\);\s*\},\s*\[\]\);/
  );

  // renegotiateWithPeer itself checks pc.signalingState !== 'stable' and connected unless iceRestart
  const renegIdx = modalSrc.indexOf('const renegotiateWithPeer = useCallback');
  const watchdogIdx = modalSrc.indexOf('const armConnectingWatchdog = useCallback');
  assert.ok(renegIdx > 0 && watchdogIdx > renegIdx);
  const renegBlock = modalSrc.slice(renegIdx, watchdogIdx);
  assert.match(renegBlock, /if\s*\(pc\.signalingState\s*!==\s*'stable'\)\s*return;/);
  assert.match(renegBlock, /if\s*\(!iceRestart && statusRef\.current !== 'connected'\)\s*return;/);

  // Operation sequence / in-flight guards exist
  assert.match(modalSrc, /micSwitchSeqRef\s*=\s*useRef\(0\)/);
  assert.match(modalSrc, /camSwitchSeqRef\s*=\s*useRef\(0\)/);
  assert.match(modalSrc, /screenSharePendingRef\s*=\s*useRef\(false\)/);

  // toggleCamera avoids overwriting active screen share track
  const toggleCamIdx = modalSrc.indexOf('const toggleCamera = () =>');
  const stopScreenIdx = modalSrc.indexOf('const stopScreenShare = useCallback');
  assert.ok(toggleCamIdx > 0 && stopScreenIdx > toggleCamIdx);
  const toggleCamBlock = modalSrc.slice(toggleCamIdx, stopScreenIdx);
  assert.match(toggleCamBlock, /if\s*\(pc && !screenSharingRef\.current\)/);
  assert.match(toggleCamBlock, /canRenegotiateNow\(pc\)/);

  // switchAudioInput & switchVideoInput handle same-device skip, NotReadableError/TrackStartError retry, seq guard, and persist only after success
  const switchAudioIdx = modalSrc.indexOf('const switchAudioInput = async');
  const switchOutputIdx = modalSrc.indexOf('const switchAudioOutput = async');
  const switchVideoIdx = modalSrc.indexOf('const switchVideoInput = async');
  const afterSwitchVideoIdx = modalSrc.indexOf('const handleToggleLocalMain', switchVideoIdx);
  assert.ok(switchAudioIdx > 0 && switchOutputIdx > switchAudioIdx && switchVideoIdx > switchOutputIdx);
  const audioBlock = modalSrc.slice(switchAudioIdx, switchOutputIdx);
  const videoBlock = modalSrc.slice(switchVideoIdx, afterSwitchVideoIdx > switchVideoIdx ? afterSwitchVideoIdx : switchVideoIdx + 4500);

  for (const [label, block, seqRef] of [
    ['switchAudioInput', audioBlock, 'micSwitchSeqRef'],
    ['switchVideoInput', videoBlock, 'camSwitchSeqRef']
  ]) {
    assert.match(block, /NotReadableError/, `${label} must handle Windows NotReadableError`);
    assert.match(block, /TrackStartError/, `${label} must handle TrackStartError`);
    assert.match(block, new RegExp(`opSeq\\s*!==\\s*${seqRef}\\.current`), `${label} must discard stale concurrent switch via ${seqRef}`);
    assert.match(block, /canRenegotiateNow\(pc\)/, `${label} must gate renegotiation on canRenegotiateNow`);
    assert.match(block, /saveDeviceId\(/, `${label} must persist deviceId after successful switch`);
    const gUMPos = block.indexOf('getUserMedia');
    const lastSavePos = block.lastIndexOf('saveDeviceId(');
    assert.ok(lastSavePos > gUMPos, `${label} must persist selected deviceId after getUserMedia succeeds`);
  }
});

test('Phase 2 [P1-8]: RtcCallModal desktop standalone supports fullscreen toggle button, Escape exit, and auto-exit when video stage closes', () => {
  const modalSrc = readRepoFile('im-web/src/components/RtcCallModal.tsx');

  // Escape key exits fullscreen in desktop standalone mode
  assert.match(
    modalSrc,
    /if\s*\(!isDesktopStandalone \|\| !isFullscreen\)\s*return;[\s\S]*?e\.key === 'Escape'[\s\S]*?setDesktopWindowFullscreen\(false\)/
  );

  // Auto-exit OS fullscreen when leaving video stage
  assert.match(
    modalSrc,
    /if\s*\(!isDesktopStandalone \|\| !isFullscreen \|\| showVideoStageActive\)\s*return;[\s\S]*?setDesktopWindowFullscreen\(false\)/
  );

  // Desktop standalone header renders explicit fullscreen toggle/exit control when video stage is active or currently fullscreen
  const actionsIdx = modalSrc.indexOf('const headerActions = (');
  const desktopBranchEnd = modalSrc.indexOf(') : isPoppedOut ? (', actionsIdx);
  assert.ok(actionsIdx > 0 && desktopBranchEnd > actionsIdx);
  const actionsBlock = modalSrc.slice(actionsIdx, desktopBranchEnd);
  assert.match(actionsBlock, /isFullscreen \|\| showVideoStage/);
  assert.match(actionsBlock, /退出全屏/);
  assert.match(actionsBlock, /全屏显示/);
});

test('Phase 2 [P1-14]: PopoutChatPane tracks tail message key so reconnect sync and 80-message cap still auto-scroll to bottom', () => {
  const paneSrc = readRepoFile('im-web/src/components/PopoutChatPane.tsx');

  assert.match(paneSrc, /const prevLastMsgKeyRef\s*=\s*useRef\(''\);/);
  assert.match(paneSrc, /const lastMsgKey\s*=/);
  assert.match(
    paneSrc,
    /const tailChanged\s*=\s*Boolean\(lastMsgKey && lastMsgKey !== prevLastMsgKeyRef\.current\);/
  );
  assert.match(
    paneSrc,
    /if\s*\(\(messages\.length > prevLenRef\.current \|\| tailChanged\) && atBottomRef\.current\)/
  );

  // Verify the cap-at-80 invariant behaviorally
  const shouldScroll = (prevLen, nextLen, prevKey, nextKey, atBottom) => {
    const tailChanged = Boolean(nextKey && nextKey !== prevKey);
    return (nextLen > prevLen || tailChanged) && atBottom;
  };
  assert.equal(shouldScroll(80, 80, '80:msg-80', '81:msg-81', true), true, 'Capped at 80 with new tail should scroll');
  assert.equal(shouldScroll(80, 80, '80:msg-80', '81:msg-81', false), false, 'Scrolled up user should not be yanked');
  assert.equal(shouldScroll(10, 10, '10:msg-10', '10:msg-10', true), false, 'Unchanged tail should not force scroll');
});

test('Phase 2 [P1-15]: PopoutWindowApp hosts AlertDialog and routes ProfileModal direct chat to main window via pulseim:focus-conversation', () => {
  const popoutSrc = readRepoFile('im-web/src/components/PopoutWindowApp.tsx');
  const profileSrc = readRepoFile('im-web/src/components/ProfileModal.tsx');
  const appSrc = readRepoFile('im-web/src/App.tsx');

  // PopoutWindowApp binds AlertDialog to useChatStore confirmDialog/resolveConfirm
  assert.match(popoutSrc, /const confirmDialog\s*=\s*useChatStore\(\(s\)\s*=>\s*s\.confirmDialog\);/);
  assert.match(popoutSrc, /const resolveConfirm\s*=\s*useChatStore\(\(s\)\s*=>\s*s\.resolveConfirm\);/);
  assert.match(popoutSrc, /<AlertDialog[\s\S]*?open=\{Boolean\(confirmDialog\)\}[\s\S]*?resolveConfirm\(false\)[\s\S]*?resolveConfirm\(true\)/);

  // PopoutWindowApp emits pulseim:focus-conversation when opening direct chat from ProfileModal
  assert.match(
    popoutSrc,
    /emitDesktopEvent\('pulseim:focus-conversation',\s*\{\s*conversationId:\s*targetConvId\s*\}\)/
  );
  const profileTag = extractJsxOpeningTag(popoutSrc, 'onOpenDirectChat={handleOpenDirectChatFromProfile}');
  assert.match(profileTag, /<ProfileModal\b/);

  // ProfileModal exposes onOpenDirectChat and invokes it in startDirectChat & handleAcceptFriendReq
  assert.match(profileSrc, /onOpenDirectChat\?:\s*\(convId:\s*string\)\s*=>\s*void;/);
  const acceptIdx = profileSrc.indexOf('const handleAcceptFriendReq = async');
  const deleteIdx = profileSrc.indexOf('const handleDeleteFriend = async');
  const directIdx = profileSrc.indexOf('const startDirectChat = async');
  const callUserIdx = profileSrc.indexOf('const handleCallUser = async');
  assert.ok(acceptIdx > 0 && deleteIdx > acceptIdx && directIdx > deleteIdx && callUserIdx > directIdx);
  assert.match(profileSrc.slice(acceptIdx, deleteIdx), /onOpenDirectChat\(nextConvId\)/);
  assert.match(profileSrc.slice(directIdx, callUserIdx), /onOpenDirectChat\(targetConvId\)/);

  // App.tsx handles pulseim:focus-conversation by switching to chats tab, loading if missing, selecting, and focusing window
  const focusIdx = appSrc.indexOf("'pulseim:focus-conversation'");
  assert.ok(focusIdx > 0, 'App.tsx must register pulseim:focus-conversation listener');
  const focusBlock = appSrc.slice(focusIdx, focusIdx + 650);
  assert.match(focusBlock, /st\.setNavTab\('chats'\);/);
  assert.match(focusBlock, /await st\.loadConversations\(\);/);
  assert.match(focusBlock, /await st\.selectConversation\(cid\);/);
  assert.match(focusBlock, /await focusDesktopWindow\(\);/);
});
