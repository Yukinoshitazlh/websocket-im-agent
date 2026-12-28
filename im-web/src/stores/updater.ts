import { create } from 'zustand';
import {
  checkDesktopUpdate,
  isTauriRuntime,
  type DesktopUpdateProgress,
  type DesktopUpdateResult
} from '../utils/runtime';
import { useChatStore } from './chat';

export type DesktopInstallStage = 'ready' | 'downloading' | 'installing' | 'failed';

export interface CheckUpdateOptions {
  silent?: boolean;
  manual?: boolean;
  force?: boolean;
}

const INITIAL_PROGRESS: DesktopUpdateProgress = {
  percent: 0,
  downloaded: 0,
  total: 0
};

let latestCheckSeq = 0;

function disposeUpdateHandle(update: DesktopUpdateResult | null | undefined): void {
  if (!update?.dispose) return;
  try {
    void Promise.resolve(update.dispose()).catch(() => {});
  } catch {
    // ignore dispose errors
  }
}

interface DesktopUpdateStoreState {
  availableUpdate: DesktopUpdateResult | null;
  modalOpen: boolean;
  checking: boolean;
  installStage: DesktopInstallStage;
  progress: DesktopUpdateProgress;
  errorText: string;
  checkUpdate: (opts?: CheckUpdateOptions) => Promise<void>;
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
    const manual = Boolean(opts?.manual);
    const silent = manual ? false : Boolean(opts?.silent);
    const force = Boolean(opts?.force || manual);
    if (!isTauriRuntime()) return;
    const { checking, installStage } = get();
    // 后台正在下载或安装时禁止重入覆盖 availableUpdate，非静默点击时直接恢复展示当前进度弹窗
    if (installStage === 'downloading' || installStage === 'installing') {
      if (!silent) {
        set({ modalOpen: true });
      }
      return;
    }
    if (checking && !force) return;

    const seq = ++latestCheckSeq;
    set({ checking: true });
    try {
      const res = await checkDesktopUpdate();
      const current = get();
      // 二次校验：若等待期间已被更新的检查超越或已开始下载/安装，立即释放本次原生句柄且不覆写状态
      if (
        seq !== latestCheckSeq ||
        current.installStage === 'downloading' ||
        current.installStage === 'installing'
      ) {
        disposeUpdateHandle(res);
        return;
      }

      if (!res.available) {
        if (current.availableUpdate && current.availableUpdate !== res) {
          disposeUpdateHandle(current.availableUpdate);
        }
        disposeUpdateHandle(res);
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

      if (current.availableUpdate && current.availableUpdate !== res) {
        disposeUpdateHandle(current.availableUpdate);
      }

      set({
        availableUpdate: res,
        modalOpen: true,
        installStage: 'ready',
        progress: INITIAL_PROGRESS,
        errorText: ''
      });
    } catch {
      if (seq === latestCheckSeq && !silent) {
        useChatStore.getState().pushToast('暂时无法获取更新信息', 'error', {
          description: '请检查当前网络或稍后再试',
          action: {
            label: '重试',
            onClick: () => {
              void get().checkUpdate({ manual: true, force: true });
            }
          }
        });
      }
    } finally {
      if (seq === latestCheckSeq) {
        set({ checking: false });
      }
    }
  },

  startInstall: async () => {
    const initial = get();
    if (
      !initial.availableUpdate ||
      initial.installStage === 'downloading' ||
      initial.installStage === 'installing'
    ) {
      return;
    }
    const needFreshHandle = initial.installStage === 'failed' || !initial.availableUpdate.install;
    let targetUpdate = initial.availableUpdate;

    // 废止所有在途旧 checkUpdate，避免检查结果回写冲毁正在进行的下载/安装
    latestCheckSeq++;

    if (needFreshHandle) {
      if (targetUpdate) {
        disposeUpdateHandle(targetUpdate);
      }
      set({
        installStage: 'downloading',
        errorText: '',
        progress: INITIAL_PROGRESS
      });
      try {
        const refreshed = await checkDesktopUpdate();
        if (!refreshed.available || !refreshed.install) {
          disposeUpdateHandle(refreshed);
          set({
            availableUpdate: null,
            modalOpen: false,
            installStage: 'ready',
            progress: INITIAL_PROGRESS,
            errorText: ''
          });
          const curVer = (refreshed.currentVersion || '').replace(/-web$/, '');
          useChatStore.getState().pushToast('当前已是最新版本', 'success', {
            description: curVer ? `脉信 v${curVer} 正在运行` : undefined
          });
          return;
        }
        targetUpdate = refreshed;
        set({ availableUpdate: refreshed });
      } catch {
        set({
          installStage: 'failed',
          errorText: '重新获取更新信息失败，请检查网络后重试'
        });
        useChatStore.getState().pushToast('更新下载中断', 'error', {
          description: '请检查网络后重新尝试更新'
        });
        return;
      }
    } else {
      set({
        installStage: 'downloading',
        errorText: '',
        progress: INITIAL_PROGRESS
      });
    }

    if (!targetUpdate?.install) {
      set({
        installStage: 'failed',
        errorText: '更新安装包信息不可用，请重试'
      });
      return;
    }

    try {
      await targetUpdate.install((next) => {
        set((s) => ({
          progress: next,
          installStage: next.percent >= 100 ? 'installing' : s.installStage
        }));
      });

      // 若 install() 正常返回但应用进程未退出（如 Windows UAC 取消或安装向导中止），
      // 立即释放旧句柄并退出 'installing' 态，恢复关闭与重新下载交互避免弹窗永久卡死
      disposeUpdateHandle(targetUpdate);
      const after = get();
      if (after.installStage === 'installing' || after.installStage === 'downloading') {
        set({
          installStage: 'failed',
          progress: INITIAL_PROGRESS,
          errorText: '安装未完成或已取消，可点击重新下载再次安装'
        });
        if (!after.modalOpen) {
          useChatStore.getState().pushToast('更新安装未完成', 'info', {
            description: '如已取消安装，可在设置中重新发起更新'
          });
        }
      }
    } catch {
      disposeUpdateHandle(targetUpdate);
      set({
        installStage: 'failed',
        errorText: '网络波动或安装被中断，请重试'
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
