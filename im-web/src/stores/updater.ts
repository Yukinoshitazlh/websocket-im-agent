import { create } from 'zustand';
import {
  checkDesktopUpdate,
  isTauriRuntime,
  type DesktopUpdateProgress,
  type DesktopUpdateResult
} from '../utils/runtime';
import { useChatStore } from './chat';

export type DesktopInstallStage = 'ready' | 'downloading' | 'installing' | 'failed';

const INITIAL_PROGRESS: DesktopUpdateProgress = {
  percent: 0,
  downloaded: 0,
  total: 0
};

interface DesktopUpdateStoreState {
  availableUpdate: DesktopUpdateResult | null;
  modalOpen: boolean;
  checking: boolean;
  installStage: DesktopInstallStage;
  progress: DesktopUpdateProgress;
  errorText: string;
  checkUpdate: (opts?: { silent?: boolean }) => Promise<void>;
  startInstall: () => Promise<void>;
  openModal: () => void;
  closeModal: () => void;
}

export const useDesktopUpdateStore = create<DesktopUpdateStoreState>((set, get) => ({
  availableUpdate: null,
  modalOpen: false,
  checking: false,
  installStage: 'ready',
  progress: INITIAL_PROGRESS,
  errorText: '',

  checkUpdate: async (opts) => {
    const silent = Boolean(opts?.silent);
    if (!isTauriRuntime()) return;
    const { checking, installStage } = get();
    // 后台正在下载或安装时禁止重入覆盖 availableUpdate，非静默点击时直接恢复展示当前进度弹窗
    if (installStage === 'downloading' || installStage === 'installing') {
      if (!silent) {
        set({ modalOpen: true });
      }
      return;
    }
    if (checking) return;

    set({ checking: true });
    try {
      const res = await checkDesktopUpdate();
      if (!res.available) {
        set({
          availableUpdate: null,
          modalOpen: false,
          installStage: 'ready',
          progress: INITIAL_PROGRESS,
          errorText: ''
        });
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
        modalOpen: true,
        installStage: 'ready',
        progress: INITIAL_PROGRESS,
        errorText: ''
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

  startInstall: async () => {
    const { availableUpdate, installStage } = get();
    if (!availableUpdate?.install || installStage === 'downloading' || installStage === 'installing') {
      return;
    }
    set({
      installStage: 'downloading',
      errorText: '',
      progress: INITIAL_PROGRESS
    });
    try {
      await availableUpdate.install((next) => {
        set((s) => ({
          progress: next,
          installStage: next.percent >= 100 ? 'installing' : s.installStage
        }));
      });
    } catch {
      set({
        installStage: 'failed',
        errorText: '网络波动导致下载未能完成，请重试'
      });
      useChatStore.getState().pushToast('更新下载中断', 'error', {
        description: '请检查网络后重新尝试更新'
      });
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
