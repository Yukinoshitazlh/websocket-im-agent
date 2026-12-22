import { useEffect } from 'react';
import { useDesktopUpdateStore } from '../stores/updater';
import { isTauriRuntime } from '../utils/runtime';
import { UpdateModal } from './UpdateModal';

let startupCheckDone = false;

/**
 * 桌面端主窗口全局更新宿主：
 * 软件启动完成后静默检查新版本，发现新版本时直接弹出更新公告弹窗。
 */
export function DesktopUpdateHost() {
  const availableUpdate = useDesktopUpdateStore((s) => s.availableUpdate);
  const modalOpen = useDesktopUpdateStore((s) => s.modalOpen);
  const closeModal = useDesktopUpdateStore((s) => s.closeModal);

  useEffect(() => {
    if (!isTauriRuntime() || startupCheckDone) return;

    const timer = window.setTimeout(() => {
      if (startupCheckDone) return;
      startupCheckDone = true;
      void useDesktopUpdateStore.getState().checkUpdate({ silent: true });
    }, 1200);

    return () => {
      window.clearTimeout(timer);
    };
  }, []);

  return (
    <UpdateModal
      update={modalOpen ? availableUpdate : null}
      onClose={closeModal}
    />
  );
}
