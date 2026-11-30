/** Alucard's mark: a planet with its ring, in the nebula's colours. */
export function Mark({ size = 28 }: { size?: number }) {
  return (
    <svg viewBox="0 0 64 64" width={size} height={size} aria-hidden="true">
      <defs>
        <linearGradient id="mk-ring" x1="0" x2="1">
          <stop offset="0" stopColor="#ffd3ea" />
          <stop offset="0.5" stopColor="#ef7bb4" />
          <stop offset="1" stopColor="#9277f5" />
        </linearGradient>
        <radialGradient id="mk-body" cx="0.35" cy="0.3" r="0.8">
          <stop offset="0" stopColor="#ffe3f1" />
          <stop offset="0.35" stopColor="#ef7bb4" />
          <stop offset="0.8" stopColor="#6a4fd6" />
        </radialGradient>
      </defs>
      <ellipse cx="32" cy="32" rx="29" ry="9" transform="rotate(-18 32 32)" fill="none" stroke="url(#mk-ring)" strokeWidth="3" opacity="0.55" />
      <circle cx="32" cy="32" r="13" fill="url(#mk-body)" />
      <path d="M8 38 Q32 25 56 26" transform="rotate(-18 32 32)" fill="none" stroke="url(#mk-ring)" strokeWidth="3" strokeLinecap="round" />
    </svg>
  );
}
