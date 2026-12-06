import { memo, useEffect, useState } from 'react';
import {
  getAuthorAvatarInfo,
  hasAvatarLoadFailed,
  markAvatarLoadFailed,
} from '../utils/avatar';

interface AuthorAvatarProps {
  name: string;
  email?: string;
  size: number;
  ringColor?: string;
  ringWidth?: number;
  rounded?: 'full' | 'md';
  className?: string;
}

export const AuthorAvatar = memo(function AuthorAvatar({
  name,
  email,
  size,
  ringColor,
  ringWidth = 2,
  rounded = 'full',
  className = '',
}: AuthorAvatarProps) {
  const { remoteUrl, fallbackDataUri, alt } = getAuthorAvatarInfo(email, name);
  const [failed, setFailed] = useState<boolean>(() =>
    remoteUrl ? hasAvatarLoadFailed(remoteUrl) : true,
  );

  useEffect(() => {
    setFailed(remoteUrl ? hasAvatarLoadFailed(remoteUrl) : true);
  }, [remoteUrl]);

  const showRemote = Boolean(remoteUrl) && !failed;

  return (
    <span
      title={email ? `${alt} <${email}>` : alt}
      style={{
        width: size,
        height: size,
        backgroundImage: `url("${fallbackDataUri}")`,
        backgroundSize: 'cover',
        backgroundPosition: 'center',
        borderColor: ringColor,
        borderWidth: ringColor ? ringWidth : undefined,
        borderStyle: ringColor ? 'solid' : undefined,
      }}
      className={`relative inline-block overflow-hidden shrink-0 select-none bg-[#f3f6f4] ${
        rounded === 'full' ? 'rounded-full' : 'rounded-md'
      } ${className}`}
    >
      {showRemote && remoteUrl && (
        <img
          src={remoteUrl}
          alt={alt}
          loading="lazy"
          decoding="async"
          referrerPolicy="no-referrer"
          onError={() => {
            markAvatarLoadFailed(remoteUrl);
            setFailed(true);
          }}
          className="w-full h-full object-cover block"
        />
      )}
    </span>
  );
});
