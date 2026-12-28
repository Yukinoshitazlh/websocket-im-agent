import { useId } from 'react';

interface BrandLogoProps {
  size?: number;
}

/**
 * 脉信 PulseIM 品牌标识：渐变圆角方块 + 对话气泡 + 心电脉冲线 + 在线光点。
 */
export function BrandLogo({ size = 40 }: BrandLogoProps) {
  const uid = useId().replace(/:/g, '');
  const bgId = `bl-bg-${uid}`;
  const glossId = `bl-gloss-${uid}`;
  const dotId = `bl-dot-${uid}`;

  return (
    <svg
      className="brand-logo-svg pointer-events-none"
      width={size}
      height={size}
      viewBox="0 0 512 512"
      role="img"
      aria-label="脉信 PulseIM"
      style={{ pointerEvents: 'none' }}
    >
      <defs>
        <linearGradient id={bgId} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#3A6BFF" />
          <stop offset="1" stopColor="#7A5CFF" />
        </linearGradient>
        <linearGradient id={glossId} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#FFFFFF" stopOpacity="0.32" />
          <stop offset="0.55" stopColor="#FFFFFF" stopOpacity="0" />
        </linearGradient>
        <radialGradient id={dotId} cx="0.5" cy="0.5" r="0.5">
          <stop offset="0" stopColor="#E9FDFF" />
          <stop offset="1" stopColor="#5FE3FF" />
        </radialGradient>
      </defs>
      <rect width="512" height="512" rx="120" fill={`url(#${bgId})`} />
      <rect width="512" height="512" rx="120" fill={`url(#${glossId})`} />
      <path
        d="M180 132H332A64 64 0 0 1 396 196V284A64 64 0 0 1 332 348H226L164 398V348A48 48 0 0 1 116 300V196A64 64 0 0 1 180 132Z"
        fill="#FFFFFF"
        fillOpacity="0.12"
        stroke="#FFFFFF"
        strokeWidth="26"
        strokeLinejoin="round"
      />
      <path
        className="brand-pulse"
        d="M140 240H190L212 200L242 290L272 176L294 240H326"
        fill="none"
        stroke="#FFFFFF"
        strokeWidth="24"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <circle className="brand-dot" cx="352" cy="240" r="17" fill={`url(#${dotId})`} />
    </svg>
  );
}
