import { lazy, Suspense, useCallback, useEffect, useState } from 'react';
import { X } from 'lucide-react';
import {
  BackdropToneProvider,
  GlassIconButton,
  GlassProvider,
  type GlassStrings
} from '@ttqtt/liquid-glass-react';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle
} from '@/components/ui/alert-dialog';
import { useChatStore } from '../stores/chat';
import type { Conversation, ConversationMember, UserProfile } from '../types/im';
import {
  closeDesktopWindow,
  emitDesktopEvent,
  listenDesktopWindowMaximized,
  minimizeDesktopWindow,
  resolveAssetUrl,
  setDesktopWindowAlwaysOnTop,
  startDesktopWindowDragging,
  startDesktopWindowResize,
  toggleMaximizeDesktopWindow,
  type DesktopResizeDirection
} from '../utils/runtime';
import { PopoutChatPane } from './PopoutChatPane';

const ReadDetailModal = lazy(() =>
  import('./ReadDetailModal').then((m) => ({ default: m.ReadDetailModal }))
);
const BundleViewerModal = lazy(() =>
  import('./BundleViewerModal').then((m) => ({ default: m.BundleViewerModal }))
);
const ProfileModal = lazy(() =>
  import('./ProfileModal').then((m) => ({ default: m.ProfileModal }))
);

const EMPTY_MEMBERS: ConversationMember[] = [];

const SUBWIN_RESIZE_HANDLES: Array<{ dir: DesktopResizeDirection; cls: string }> = [
  { dir: 'North', cls: 'edge-n' },
  { dir: 'South', cls: 'edge-s' },
  { dir: 'East', cls: 'edge-e' },
  { dir: 'West', cls: 'edge-w' },
  { dir: 'NorthWest', cls: 'corner-nw' },
  { dir: 'NorthEast', cls: 'corner-ne' },
  { dir: 'SouthWest', cls: 'corner-sw' },
  { dir: 'SouthEast', cls: 'corner-se' }
];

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
  const viewingBundle = useChatStore((s) => s.viewingBundle);
  const setViewingBundle = useChatStore((s) => s.setViewingBundle);
  const viewingProfile = useChatStore((s) => s.viewingProfile);
  const setViewingProfile = useChatStore((s) => s.setViewingProfile);
  const confirmDialog = useChatStore((s) => s.confirmDialog);
  const resolveConfirm = useChatStore((s) => s.resolveConfirm);
  const popoutMembers = useChatStore((s) => s.popoutMembersByConv[convId] || EMPTY_MEMBERS);

  // 订阅系统级最大化状态（兼容 Windows 贴边/Win+Up 快捷键与按钮同步）
  useEffect(() => {
    let active = true;
    let unlisten: (() => void) | undefined;
    void listenDesktopWindowMaximized((next) => {
      if (active) setMaximized(next);
    }).then((fn) => {
      if (active) unlisten = fn;
      else fn();
    });
    return () => {
      active = false;
      unlisten?.();
    };
  }, []);

  const handleTogglePin = async () => {
    const next = !pinned;
    const ok = await setDesktopWindowAlwaysOnTop(next);
    if (ok) setPinned(next);
  };

  const handleToggleMax = async () => {
    const next = await toggleMaximizeDesktopWindow();
    setMaximized(next);
  };

  const handleStartCallFromConv = useCallback((conv: Conversation, callType: 'AUDIO' | 'VIDEO') => {
    if (!conv.peerUserId) return;
    void emitDesktopEvent('pulseim:popout-start-call', {
      conversationId: conv.id,
      peerUserId: conv.peerUserId,
      peerNickname: conv.groupRemark || conv.title,
      peerAvatar: conv.peerAvatar || undefined,
      callType
    });
  }, []);

  const handleStartCallFromProfile = useCallback(
    async (friend: UserProfile, callType: 'AUDIO' | 'VIDEO') => {
      void emitDesktopEvent('pulseim:popout-start-call', {
        conversationId: convId,
        peerUserId: friend.id,
        peerNickname: friend.nickname,
        peerAvatar: friend.avatar || undefined,
        callType
      });
    },
    [convId]
  );

  const handleOpenDirectChatFromProfile = useCallback((targetConvId: string) => {
    void emitDesktopEvent('pulseim:focus-conversation', { conversationId: targetConvId });
  }, []);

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
        onStartCall={handleStartCallFromConv}
      />

      {!maximized ? (
        <div className="desktop-subwin-resize-layer" aria-hidden="true">
          {SUBWIN_RESIZE_HANDLES.map((h) => (
            <div
              key={h.dir}
              className={`desktop-subwin-resize-edge ${h.cls}`}
              onMouseDown={(e) => {
                if (e.button !== 0) return;
                e.preventDefault();
                e.stopPropagation();
                void startDesktopWindowResize(h.dir);
              }}
            />
          ))}
        </div>
      ) : null}

      <Suspense fallback={null}>
        {readDetailMsg ? (
          <ReadDetailModal
            message={readDetailMsg}
            members={popoutMembers}
            onClose={() => setReadDetailMsg(null)}
          />
        ) : null}
        {viewingBundle ? (
          <BundleViewerModal bundle={viewingBundle} onClose={() => setViewingBundle(null)} />
        ) : null}
        {viewingProfile ? (
          <ProfileModal
            profile={viewingProfile}
            onClose={() => setViewingProfile(null)}
            onStartCall={handleStartCallFromProfile}
            onOpenDirectChat={handleOpenDirectChatFromProfile}
          />
        ) : null}
      </Suspense>

      <AlertDialog
        open={Boolean(confirmDialog)}
        onOpenChange={(next) => {
          if (!next) resolveConfirm(false);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{confirmDialog?.title || ''}</AlertDialogTitle>
            {confirmDialog?.message ? (
              <AlertDialogDescription>{confirmDialog.message}</AlertDialogDescription>
            ) : null}
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel onClick={() => resolveConfirm(false)}>
              {confirmDialog?.cancelLabel || '取消'}
            </AlertDialogCancel>
            <AlertDialogAction
              destructive={Boolean(confirmDialog?.destructive)}
              onClick={() => resolveConfirm(true)}
            >
              {confirmDialog?.confirmLabel || '确定'}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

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
