import { lazy, Suspense, useState } from 'react';
import { X } from 'lucide-react';
import {
  BackdropToneProvider,
  GlassIconButton,
  GlassProvider,
  type GlassStrings
} from '@ttqtt/liquid-glass-react';
import { useChatStore } from '../stores/chat';
import type { ConversationMember } from '../types/im';
import {
  closeDesktopWindow,
  minimizeDesktopWindow,
  resolveAssetUrl,
  setDesktopWindowAlwaysOnTop,
  startDesktopWindowDragging,
  toggleMaximizeDesktopWindow
} from '../utils/runtime';
import { PopoutChatPane } from './PopoutChatPane';

const ReadDetailModal = lazy(() =>
  import('./ReadDetailModal').then((m) => ({ default: m.ReadDetailModal }))
);

const EMPTY_MEMBERS: ConversationMember[] = [];

const ZH_STRINGS: Partial<GlassStrings> = {
  close: '关闭',
  cancel: '取消',
  back: '返回'
};

function PopoutWindowShell({ convId }: { convId: string }) {
  const [pinned, setPinned] = useState(false);
  const [maximized, setMaximized] = useState(false);
  const lightboxUrl = useChatStore((s) => s.lightboxUrl);
  const setLightboxUrl = useChatStore((s) => s.setLightboxUrl);
  const readDetailMsg = useChatStore((s) => s.readDetailMsg);
  const setReadDetailMsg = useChatStore((s) => s.setReadDetailMsg);
  const popoutMembers = useChatStore((s) => s.popoutMembersByConv[convId] || EMPTY_MEMBERS);

  const handleTogglePin = async () => {
    const next = !pinned;
    const ok = await setDesktopWindowAlwaysOnTop(next);
    if (ok) setPinned(next);
  };

  const handleToggleMax = async () => {
    const next = await toggleMaximizeDesktopWindow();
    setMaximized(next);
  };

  return (
    <div className="desktop-popout-root">
      <PopoutChatPane
        convId={convId}
        mode="desktop"
        pinned={pinned}
        maximized={maximized}
        onTogglePin={() => void handleTogglePin()}
        onMinimize={() => void minimizeDesktopWindow()}
        onToggleMaximize={() => void handleToggleMax()}
        onClose={() => void closeDesktopWindow()}
        onHeaderPointerDown={() => void startDesktopWindowDragging()}
      />

      {readDetailMsg ? (
        <Suspense fallback={null}>
          <ReadDetailModal
            message={readDetailMsg}
            members={popoutMembers}
            onClose={() => setReadDetailMsg(null)}
          />
        </Suspense>
      ) : null}

      {lightboxUrl ? (
        <div className="lightbox" onClick={() => setLightboxUrl(null)}>
          <span className="lightbox-close" onClick={(e) => e.stopPropagation()}>
            <GlassIconButton aria-label="关闭大图预览" variant="glass" chroma onClick={() => setLightboxUrl(null)}>
              <X size={18} />
            </GlassIconButton>
          </span>
          <img
            src={resolveAssetUrl(lightboxUrl)}
            alt="大图预览"
            className="lightbox-img"
            onClick={(e) => e.stopPropagation()}
          />
        </div>
      ) : null}
    </div>
  );
}

export function PopoutWindowApp({ convId }: { convId: string }) {
  const theme = useChatStore((s) => s.theme);
  return (
    <GlassProvider
      theme={theme}
      renderer="css"
      quality="balanced"
      platform="auto"
      strings={ZH_STRINGS}
    >
      <BackdropToneProvider tone={theme}>
        <PopoutWindowShell convId={convId} />
      </BackdropToneProvider>
    </GlassProvider>
  );
}
