import { create } from 'zustand';
import { checkDesktopUpdate, isTauriRuntime, type DesktopUpdateResult } from '../utils/runtime';
import { useChatStore } from './chat';

interface DesktopUpdateStoreState {
  availableUpdate: DesktopUpdateResult | null;
  modalOpen: boolean;
  checking: boolean;
  checkUpdate: (opts?: { silent?: boolean }) => Promise<void>;
  openModal: () => void;
  closeModal: () => void;
}

export const useDesktopUpdateStore = create<DesktopUpdateStoreState>((set, get) => ({
  availableUpdate: null,
  modalOpen: false,
  checking: false,

  checkUpdate: async (opts) => {
    const silent = Boolean(opts?.silent);
    if (!isTauriRuntime()) return;
    if (get().checking) return;

    set({ checking: true });
    try {
      const res = await checkDesktopUpdate();
      if (!res.available) {
        set({ availableUpdate: null, modalOpen: false });
        if (!silent) {
          const curVer = (res.currentVersion || '').replace(/-web$/, '');
          useChatStore.getState().pushToast('当前已是最新版本', 'success', {
            description: curVer ? `脉信 v${curVer} 正在运行` : undefined
          });
        }
        return;
      }

      set({
        availableUpdate: res,
        modalOpen: true
      });
    } catch {
      if (!silent) {
        useChatStore.getState().pushToast('暂时无法获取更新信息', 'error', {
          description: '请检查当前网络或稍后再试',
          action: {
            label: '重试',
            onClick: () => {
              void get().checkUpdate({ silent: false });
            }
          }
        });
      }
    } finally {
      set({ checking: false });
    }
  },

  openModal: () => {
    const cur = get().availableUpdate;
    if (cur?.available) {
      set({ modalOpen: true });
    }
  },

  closeModal: () => {
    set({ modalOpen: false });
  }
}));
