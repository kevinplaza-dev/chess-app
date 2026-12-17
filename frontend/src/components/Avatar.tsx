import { useEffect, useState } from "react";

type AvatarProps = {
  username: string;
  avatarKey: string | null | undefined;
  size: "sm" | "md" | "lg" | "xl";
  /** True when the name is shown right beside the avatar, so screen readers skip the picture. */
  decorative?: boolean;
};

const pixels = { sm: 24, md: 32, lg: 52, xl: 112 } as const;

/**
 * A player's round picture. Uses the uploaded avatar when there is one (the key in the URL busts caches
 * when it changes) and otherwise, or if the image fails to load, the first letter of the username.
 * The letter sits on the theme accent colour, whose text pairing is checked for contrast in every theme.
 */
export function Avatar({ username, avatarKey, size, decorative = false }: AvatarProps) {
  const [failed, setFailed] = useState(false);
  // A new key is a new picture, so give it another chance to load.
  useEffect(() => { setFailed(false); }, [avatarKey]);
  const label = `${username}'s avatar`;
  const className = `avatar avatar-${size}`;

  if (avatarKey && !failed) {
    return <span className={className}>
      <img src={`/api/v1/users/${encodeURIComponent(username)}/avatar?v=${encodeURIComponent(avatarKey)}`}
        alt={decorative ? "" : label} width={pixels[size]} height={pixels[size]} loading="lazy"
        onError={() => { setFailed(true); }} />
    </span>;
  }
  return <span className={className} role={decorative ? undefined : "img"}
    aria-label={decorative ? undefined : label} aria-hidden={decorative ? true : undefined}>
    {username.slice(0, 1).toUpperCase()}
  </span>;
}
