import { useLocation } from 'react-router-dom'

const RONAPPS_URL = 'https://ronaldacedillo-coder.github.io/ronapps/#next'

// RonApps mark: three ascending teal squares, the same mark the MBT Pipeline
// app uses, so every RonApps product carries one consistent credit.
export function RonAppsMark({ size = 15 }) {
  return (
    <svg viewBox="0 0 100 100" width={size} height={size} aria-hidden="true" className="flex-shrink-0">
      <rect x="20" y="65" width="20" height="20" fill="#14B8A6" />
      <rect x="45" y="45" width="20" height="20" fill="#14B8A6" opacity="0.72" />
      <rect x="70" y="25" width="20" height="20" fill="#14B8A6" opacity="0.45" />
    </svg>
  )
}

// Developer credit, styled to match the MBT Pipeline badge (navy pill at 85%,
// 82% opacity until hovered). Opens the RonApps site in a new tab. On FCR form
// pages it sits above the sticky Save / Email / Viber bar so it never covers
// an action button.
export function RonAppsBadge() {
  const { pathname } = useLocation()
  const onFcrForm = /^\/fcr\/(?!approvals$)[^/]+$/.test(pathname)
  return (
    <a
      href={RONAPPS_URL}
      target="_blank"
      rel="noopener noreferrer"
      title="About RonApps"
      aria-label="RonApps (opens in a new tab)"
      style={{
        bottom: `calc(${onFcrForm ? 74 : 14}px + env(safe-area-inset-bottom, 0px))`,
        background: 'rgba(13,31,60,.85)',
        boxShadow: '0 2px 8px rgba(0,0,0,.18)',
      }}
      className="fixed right-[14px] z-20 print:hidden flex items-center gap-1.5 py-1.5 px-[11px] rounded-full
                 text-white text-[11px] font-bold tracking-[.3px] leading-none opacity-[.82]
                 transition-[opacity,transform] duration-150 hover:opacity-100 hover:-translate-y-px focus-visible:opacity-100"
    >
      <RonAppsMark />
      RonApps
    </a>
  )
}
