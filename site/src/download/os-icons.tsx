// Real inline SVG platform icons (macOS Apple, Windows 4-pane, Linux Tux)
// using currentColor and site theme tokens.

import type { Os } from './platform.ts'

export function AppleIcon({ size = 20, className }: { size?: number; className?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" className={className} aria-hidden>
      <path d="M18.71 19.5c-.83 1.24-1.71 2.45-3.05 2.47-1.34.03-1.77-.79-3.29-.79-1.53 0-2 .77-3.27.82-1.31.05-2.3-1.32-3.14-2.53C4.25 17 2.94 12.45 4.7 9.39c.87-1.52 2.43-2.48 4.12-2.51 1.28-.02 2.5.87 3.29.87.78 0 2.26-1.07 3.81-.91.65.03 2.47.26 3.64 1.98-.09.06-2.17 1.28-2.15 3.81.03 3.02 2.65 4.03 2.68 4.04-.03.07-.42 1.44-1.38 2.83M15.97 6.33c.64-.78 1.08-1.86.96-2.94-.93.04-2.06.62-2.72 1.4-.58.68-1.1 1.78-.96 2.84 1.04.08 2.09-.52 2.72-1.3z" />
    </svg>
  )
}

export function WindowsIcon({ size = 20, className }: { size?: number; className?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" className={className} aria-hidden>
      <rect x="3" y="3" width="8.25" height="8.25" rx="0.6" />
      <rect x="12.75" y="3" width="8.25" height="8.25" rx="0.6" />
      <rect x="3" y="12.75" width="8.25" height="8.25" rx="0.6" />
      <rect x="12.75" y="12.75" width="8.25" height="8.25" rx="0.6" />
    </svg>
  )
}

export function LinuxIcon({ size = 20, className }: { size?: number; className?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" className={className} aria-hidden>
      {/* Tux head and body */}
      <path
        fill="currentColor"
        d="M12 2.2c-2.65 0-4.4 1.95-4.4 4.7 0 1.25.25 2.25.05 3.15-.25 1.1-1.9 2.75-2.35 4.85-.35 1.65.1 3.15 1.1 3.9.4.3.9.25 1.15-.1.35-.5.8-.75 1.45-.75h6c.65 0 1.1.25 1.45.75.25.35.75.4 1.15.1 1-.75 1.45-2.25 1.1-3.9-.45-2.1-2.1-3.75-2.35-4.85-.2-.9.05-1.9.05-3.15 0-2.75-1.75-4.7-4.4-4.7z"
      />
      {/* Belly */}
      <ellipse cx="12" cy="14.2" rx="3.4" ry="4.1" fill="var(--bg)" />
      {/* Eyes */}
      <ellipse cx="10.45" cy="6.6" rx="0.95" ry="1.2" fill="var(--bg)" />
      <ellipse cx="13.55" cy="6.6" rx="0.95" ry="1.2" fill="var(--bg)" />
      <circle cx="10.7" cy="6.75" r="0.45" fill="currentColor" />
      <circle cx="13.3" cy="6.75" r="0.45" fill="currentColor" />
      {/* Beak */}
      <path fill="var(--bg)" d="M10.1 8.45c.55-.45 3.25-.45 3.8 0 .35.3.15.95-.55 1.35-.65.38-2.05.38-2.7 0-.7-.4-.9-1.05-.55-1.35z" />
      {/* Feet */}
      <path
        fill="currentColor"
        d="M6.4 19.35c-1.15.25-1.95 1-1.75 1.7.2.7 1.35.95 2.75.75 1.1-.15 2.15-.6 2.35-1.25.2-.65-.55-1.15-1.6-1.25-.6-.06-1.25-.06-1.75.05zm11.2 0c1.15.25 1.95 1 1.75 1.7-.2.7-1.35.95-2.75.75-1.1-.15-2.15-.6-2.35-1.25-.2-.65.55-1.15 1.6-1.25.6-.06 1.25-.06 1.75.05z"
      />
    </svg>
  )
}

export function OsIcon({ os, size = 20, className }: { os: Exclude<Os, 'unknown'>; size?: number; className?: string }) {
  if (os === 'macos') return <AppleIcon size={size} className={className} />
  if (os === 'windows') return <WindowsIcon size={size} className={className} />
  return <LinuxIcon size={size} className={className} />
}
