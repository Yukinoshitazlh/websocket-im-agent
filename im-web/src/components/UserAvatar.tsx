import { useEffect, useState } from 'react';
import { Sparkles, Users } from 'lucide-react';
import { avatarColor, avatarInitial } from '../utils/format';

export interface UserAvatarProps {
  name: string;
  seed?: string;
  src?: string | null;
  size?: 'xs' | 'sm' | 'md' | 'lg' | 'xl';
  isAi?: boolean;
  isGroup?: boolean;
  online?: boolean | null;
  clickable?: boolean;
}

export function UserAvatar({
  name,
  seed,
  src,
  size = 'md',
  isAi = false,
  isGroup = false,
  online = null,
  clickable = false
}: UserAvatarProps) {
  const [imgFailed, setImgFailed] = useState(false);

  useEffect(() => {
    setImgFailed(false);
  }, [src]);

  const useFallbackBg = !isAi && (!src || imgFailed);
  const bg = isGroup ? 'linear-gradient(135deg, #109E7A, #0B7A69)' : avatarColor(seed || name);

  return (
    <span
      className={`u-avatar sz-${size}${isAi ? ' is-ai' : ''}${clickable ? ' is-clickable' : ''}`}
      style={useFallbackBg ? { background: bg } : undefined}
    >
      {isAi ? (
        <Sparkles size={size === 'xs' ? 12 : size === 'sm' ? 14 : 18} />
      ) : src && !imgFailed ? (
        <img src={src} alt={name} className="u-avatar-img" onError={() => setImgFailed(true)} />
      ) : isGroup ? (
        <Users size={size === 'sm' ? 14 : 16} />
      ) : (
        <span>{avatarInitial(name)}</span>
      )}

      {online ? <span className="online-dot" title="当前在线" /> : null}
    </span>
  );
}
