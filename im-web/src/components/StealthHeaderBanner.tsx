import { EyeOff } from 'lucide-react';
import { Banner } from '@ttqtt/liquid-glass-react';

export interface StealthHeaderBannerProps {
  visible: boolean;
  hasUnread: boolean;
  onMarkRead: () => void;
  onAdjustStealth: () => void;
}

/**
 * 会话顶栏隐身提示组件：直接复用 @ttqtt/liquid-glass-react 的 <Banner>
 * 以紧凑通透液态玻璃胶囊形态嵌入对话顶部栏，不额外占用消息列表高度。
 */
export function StealthHeaderBanner({
  visible,
  hasUnread,
  onMarkRead,
  onAdjustStealth
}: StealthHeaderBannerProps) {
  if (!visible) return null;

  return (
    <Banner
      size="small"
      radius="pill"
      refraction={20}
      tone="info"
      icon={<EyeOff size={14} />}
      title="隐身查看中 · 对方看不到已读"
      className="floating-crystal-pill header-stealth-banner"
      action={
        hasUnread
          ? {
              label: '手动标为已读',
              onSelect: onMarkRead
            }
          : {
              label: '调整隐身',
              onSelect: onAdjustStealth
            }
      }
    />
  );
}
