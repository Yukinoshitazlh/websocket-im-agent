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

/**
 * Extracts a JSX opening tag (handling nested `{...}` arrow functions like `=>` safely).
 */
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

test('Phase 1 [P1-1]: RtcCallModal forces all <video> elements muted so remoteAudioRef is the sole audio sink', () => {
  const src = readRepoFile('im-web/src/components/RtcCallModal.tsx');

  // Every <video ...> tag in RtcCallModal must be unconditionally muted (no dynamic muted={...} that can turn false)
  const videoTags = src.match(/<video\b[\s\S]*?\/>/g) || [];
  assert.ok(videoTags.length >= 4, `Expected at least 4 <video> elements in RtcCallModal, found ${videoTags.length}`);
  for (const tag of videoTags) {
    assert.match(
      tag,
      /\bmuted(?=\s|\/?>)/,
      `Every <video> in RtcCallModal must unconditionally declare boolean muted attribute:\n${tag}`
    );
    assert.doesNotMatch(
      tag,
      /\bmuted=\{/,
      `<video> in RtcCallModal must not conditionally unmute (audio must flow solely through remoteAudioRef):\n${tag}`
    );
  }

  // attachStreams must explicitly enforce remoteVideoRef.current.muted = true and localVideoRef.current.muted = true
  const attachIdx = src.indexOf('const attachStreams = useCallback');
  const teardownIdx = src.indexOf('const teardownCall = useCallback');
  assert.ok(attachIdx > 0 && teardownIdx > attachIdx, 'Could not locate attachStreams block');
  const attachBlock = src.slice(attachIdx, teardownIdx);
  assert.match(
    attachBlock,
    /remoteVideoRef\.current\.muted\s*=\s*true\s*;/,
    'attachStreams must explicitly set remoteVideoRef.current.muted = true'
  );
  assert.match(
    attachBlock,
    /localVideoRef\.current\.muted\s*=\s*true\s*;/,
    'attachStreams must explicitly set localVideoRef.current.muted = true'
  );

  // Permanent root <audio ref={remoteAudioRef} ... /> must remain mounted for single-sink speaker mute & setSinkId
  assert.match(src, /<audio\b[\s\S]*?ref=\{remoteAudioRef\}[\s\S]*?\/>/);
});

test('Phase 1 [P1-19]: RtcCallModal desktop drag uses onMouseDown(detail===1), skips PointerEvent.detail, and filters interactive double-clicks', () => {
  const src = readRepoFile('im-web/src/components/RtcCallModal.tsx');

  // Desktop standalone drag must run in handleDragMouseDown (MouseEvent.detail === 1), never via PointerEvent.detail
  const mouseDownIdx = src.indexOf('const handleDragMouseDown =');
  const dragStartIdx = src.indexOf('const handleDragPointerDown =');
  const dragMoveIdx = src.indexOf('const handleDragPointerMove =');
  assert.ok(mouseDownIdx > 0 && dragStartIdx > mouseDownIdx && dragMoveIdx > dragStartIdx);

  const mouseDownBlock = src.slice(mouseDownIdx, dragStartIdx);
  assert.match(mouseDownBlock, /ReactMouseEvent/);
  assert.match(mouseDownBlock, /!isDesktopStandalone\s*\|\|\s*isFullscreen/);
  assert.match(mouseDownBlock, /e\.button\s*!==\s*0\s*\|\|\s*e\.detail\s*!==\s*1/);
  assert.match(mouseDownBlock, /closest\(['"][^'"]*button[^'"]*\[role="button"\][^'"]*['"]\)/);
  assert.match(mouseDownBlock, /startDesktopWindowDragging\(\)/);

  const pointerDownBlock = src.slice(dragStartIdx, dragMoveIdx);
  assert.match(pointerDownBlock, /if\s*\(isDesktopStandalone\s*\|\|\s*isPoppedOut\)\s*return;/);
  assert.ok(
    !pointerDownBlock.includes('startDesktopWindowDragging'),
    'handleDragPointerDown must not invoke startDesktopWindowDragging (PointerEvent.detail is always 0)'
  );
  assert.ok(
    !pointerDownBlock.includes('e.detail'),
    'handleDragPointerDown must not rely on PointerEvent.detail'
  );

  // .rtc-float-header must wire onMouseDown={handleDragMouseDown}, avoid data-tauri-drag-region, and ignore interactive controls in onDoubleClick
  const headerTag = extractJsxOpeningTag(src, 'className="rtc-float-header"');
  assert.ok(
    !headerTag.includes('data-tauri-drag-region'),
    '.rtc-float-header uses manual drag + onDoubleClick and must not stack data-tauri-drag-region'
  );
  assert.match(headerTag, /onMouseDown=\{handleDragMouseDown\}/);
  assert.match(
    headerTag,
    /onDoubleClick=\{\(e\)\s*=>\s*\{[\s\S]*?closest\(['"][^'"]*button[^'"]*\[role="button"\][^'"]*['"]\)[\s\S]*?return;/,
    '.rtc-float-header onDoubleClick must ignore clicks inside buttons and interactive controls'
  );

  // .rtc-header-actions must stop onDoubleClick propagation
  assert.match(
    src,
    /<div\s+className="rtc-header-actions"\s+onDoubleClick=\{\(e\)\s*=>\s*e\.stopPropagation\(\)\}>/,
    '.rtc-header-actions must stop onDoubleClick propagation'
  );
});

test('Phase 1 [P1-19]: PopoutChatPane desktop drag uses onMouseDown(detail===1) and keeps onPointerDown for Web without stacking data-tauri-drag-region', () => {
  const src = readRepoFile('im-web/src/components/PopoutChatPane.tsx');
  const headerTag = extractJsxOpeningTag(src, 'className="popout-header"');

  assert.ok(
    !headerTag.includes('data-tauri-drag-region'),
    'PopoutChatPane header uses manual onHeaderPointerDown + onToggleMaximize and must not stack data-tauri-drag-region'
  );
  assert.match(
    headerTag,
    /onMouseDown=\{\(e\)\s*=>\s*\{[\s\S]*?mode\s*!==\s*'desktop'[\s\S]*?e\.button\s*!==\s*0\s*\|\|\s*e\.detail\s*!==\s*1[\s\S]*?closest\(['"][^'"]*button[^'"]*\[role="button"\][^'"]*['"]\)[\s\S]*?onHeaderPointerDown\?\.\(/,
    'PopoutChatPane desktop drag must use MouseEvent onMouseDown with e.button === 0 && e.detail === 1'
  );
  assert.match(
    headerTag,
    /onPointerDown=\{\(e\)\s*=>\s*\{[\s\S]*?mode\s*===\s*'desktop'\s*\|\|\s*e\.button\s*!==\s*0[\s\S]*?closest\(['"][^'"]*button[^'"]*\[role="button"\][^'"]*['"]\)[\s\S]*?onHeaderPointerDown\?\.\(e\)/,
    'PopoutChatPane onPointerDown must skip desktop mode and preserve real PointerEvent for Web floating popouts'
  );
  assert.doesNotMatch(
    headerTag,
    /onPointerDown=\{\(e\)\s*=>\s*\{[^}]*e\.detail/,
    'PopoutChatPane onPointerDown must not rely on PointerEvent.detail'
  );
  assert.match(
    headerTag,
    /onDoubleClick=\{\(e\)\s*=>\s*\{[\s\S]*?closest\(['"][^'"]*button[^'"]*\[role="button"\][^'"]*['"]\)[\s\S]*?onToggleMaximize\?\.\(\)/,
    'PopoutChatPane onDoubleClick must ignore interactive elements before toggling maximize'
  );
});

test('Phase 1 [P1-19]: App.tsx empty-stage header relies solely on data-tauri-drag-region without duplicate onDoubleClick', () => {
  const src = readRepoFile('im-web/src/App.tsx');
  const bareHeaderMatch = src.match(/<header\s+className="sc-stage-bare-header"[\s\S]*?<\/header>/);
  assert.ok(bareHeaderMatch, 'Could not find .sc-stage-bare-header block in App.tsx');
  const bareHeader = bareHeaderMatch[0];

  assert.ok(
    bareHeader.includes('data-tauri-drag-region'),
    'Empty-stage header must keep data-tauri-drag-region for native drag & double-click maximize'
  );
  assert.ok(
    !bareHeader.includes('onDoubleClick'),
    'Empty-stage header must NOT bind duplicate onDoubleClick alongside data-tauri-drag-region'
  );
  assert.ok(
    !bareHeader.includes('toggleMaximizeDesktopWindow'),
    'Empty-stage header must not manually call toggleMaximizeDesktopWindow'
  );
  assert.match(
    bareHeader,
    /<header[\s\S]*?>\s*<WindowControls\s*\/>\s*<\/header>/,
    'Empty-stage header should only contain <WindowControls /> so no decorative child blocks dragging'
  );
});
