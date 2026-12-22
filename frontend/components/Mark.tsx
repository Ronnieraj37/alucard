/** Alucard's mark: a crescent moon whose ring is your price range, with the price (pink) on the ring. */
const TILT = "rotate(-18 32 32)";
const FRONT = "M59 32 A27 8.5 0 0 1 5 32";

export function Mark({ size = 28 }: { size?: number }) {
  return (
    <svg viewBox="0 0 64 64" width={size} height={size} aria-hidden="true">
      <defs>
        <mask id="alucard-moon">
          <rect width="64" height="64" fill="#fff" />
          <circle cx="39" cy="26" r="13" fill="#000" />
          <path d={FRONT} transform={TILT} fill="none" stroke="#000" strokeWidth="7" />
        </mask>
        <mask id="alucard-ring">
          <rect width="64" height="64" fill="#fff" />
          <circle cx="48.6" cy="38.7" r="6.6" transform={TILT} fill="#000" />
        </mask>
      </defs>
      <path d="M5 32 A27 8.5 0 0 1 59 32" transform={TILT} fill="none" stroke="#c9bbff" strokeWidth="3.5" strokeLinecap="round" />
      <circle cx="32" cy="32" r="14" fill="#9277f5" mask="url(#alucard-moon)" />
      <g mask="url(#alucard-ring)">
        <path d={FRONT} transform={TILT} fill="none" stroke="#c9bbff" strokeWidth="3.5" strokeLinecap="round" />
      </g>
      <circle cx="48.6" cy="38.7" r="4.8" transform={TILT} fill="#ef7bb4" />
    </svg>
  );
}
